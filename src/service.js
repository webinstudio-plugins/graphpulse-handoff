import { analyzeContinuity, knowledgeSilos, simulateAbsence } from "./engine.js";
import { validateKey } from "./atlassian.js";

const text = value => ({ type: "text", text: String(value) });
const paragraph = value => ({ type: "paragraph", content: [text(value)] });
const bullet = value => ({ type: "listItem", content: [paragraph(value)] });

function focused(report) {
  const item = report.issues.find(issue => issue.key === report.focusKey);
  if (!item) throw new Error("The issue is no longer visible. Refresh Jira.");
  return item;
}

// The comment may have a wider audience than the author. Omit other tickets,
// account IDs, restricted page titles, excerpts, URLs and the cause of absence.
export function buildBrief(report) {
  const item = focused(report);
  const owner = report.people.find(p => p.id === item.ownerId)?.name || "Unassigned";
  const backup = !item.backup ? "No eligible reviewer found. Nominate a backup."
    : `${item.backup.name} (${item.backup.overlap ? "shared context" : "project only, verify suitability"}). Confirm availability.`;
  const docs = item.docs.length ? `${item.docs.length} visible Confluence page(s). Verify that the runbook is current.`
    : item.docStatus === "unknown" ? "Documentation check incomplete. Verify access and locate the runbook."
    : "No linked Confluence page found. Add the runbook before transfer.";
  const risk = item.done ? "Work is complete." : !item.ownerId ? "Work needs an owner."
    : item.singlePoint ? "Single point of failure. No other visible participant has direct context."
    : `${item.direct} other participant(s) have direct context.`;
  return {
    version: 1, type: "doc", content: [
      { type: "heading", attrs: { level: 3 }, content: [text(`Continuity Handoff Brief · ${item.key}`)] },
      paragraph(`${owner} · ${item.priority} priority · ${item.status}`),
      paragraph(risk),
      { type: "bulletList", content: [
        bullet(`Suggested reviewer — ${backup}`),
        bullet(`Documentation — ${docs}`),
        bullet(`Dependencies — review ${item.blocks.length} downstream and ${item.blockedBy.length} upstream item(s) in the scan.`),
        bullet("Agree on the next action, escalation contact and return checkpoint."),
      ] },
      paragraph("GraphPulse Handoff · Suggested coverage only. Jira ownership is unchanged."),
    ],
  };
}

function overview(report) {
  return { projectKey: report.projectKey, capturedAt: report.capturedAt, graphStatus: report.graphStatus };
}

export function createService({ reader, store, currentActor }) {
  const assess = async input => analyzeContinuity(await reader.read(input));
  const project = (key, context) => assess({ projectKey: validateKey(key), context });
  const issue = (key, context) => assess({ issueKey: validateKey(key, "issue"), context });

  // Jira extension context is supplied by Forge, never by the Custom UI payload.
  const ui = {
    async getContinuityMap({ context }) {
      return store.decorate(await project(context.extension?.project?.key, context));
    },
    async getIssueContext({ context }) {
      return store.decorate(await issue(context.extension?.issue?.key, context));
    },
    async recordContinuityHandoff({ context, payload }) {
      const report = await project(context.extension?.project?.key, context);
      const item = report.owners.find(owner => owner.id === payload.ownerId);
      return store.save(report, item, payload.revision, context.accountId);
    },
    async assignHandoffWatch({ context, payload }) {
      const report = await issue(context.extension?.issue?.key, context);
      return store.save(report, focused(report), payload.revision, context.accountId, true);
    },
  };

  const actions = {
    async analyzeBusFactor(payload, context) {
      const report = await project(payload.projectKey, context);
      return {
        ...overview(report), ...report.summary, scale: "0–100, higher means more continuity. Null means no active work.",
        owners: report.owners.map(({ id, name, count, share, exposure, singlePoints, backup }) => (
          { id, name, count, share, exposure, singlePoints, suggestedBackup: backup?.name || null, overlap: backup?.overlap || 0 }
        )),
        singlePointOwners: report.owners.filter(owner => owner.singlePoints.length).map(owner => owner.name),
      };
    },
    async simulateAbsenceBlast(payload, context) {
      const report = await project(payload.projectKey, context);
      const absence = simulateAbsence(report, payload.assignee);
      return {
        ...overview(report), ...absence, score: report.summary.score,
        signals: "pages = writes a linked page, original = issue creator/reporter/updater, adjacent = owns related work, shared = shares a page. Zero overlap means project only.",
      };
    },
    async findKnowledgeSilos(payload, context) {
      const report = await project(payload.projectKey, context);
      return { ...overview(report), ...knowledgeSilos(report) };
    },
    async publishHandoffBrief(payload, context) {
      const report = await issue(payload.issueKey, context);
      const actor = context?.principal?.accountId || context?.accountId || await currentActor();
      return store.publish({
        issueKey: report.focusKey, actor, body: buildBrief(report), postComment: reader.postComment,
      });
    },
  };
  return { ui, actions };
}

// Return actionable failures to Rovo instead of an invocation stack trace.
export function asAction(run) {
  return async (payload = {}, context = {}) => {
    try {
      return await run(payload || {}, context || {});
    } catch (error) {
      if (error?.name === "NEEDS_AUTHENTICATION_ERR") throw error;
      return { ok: false, error: error.message };
    }
  };
}
