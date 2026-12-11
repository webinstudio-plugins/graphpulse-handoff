import { createHash, randomUUID } from "node:crypto";
import { chunks, within } from "./limits.js";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const handoffKey = (project, owner) => `gp:v1:handoff:${project}:${hash(owner)}`;
const watchKey = issue => `gp:v1:watch:${issue.id || issue.key}`;

// Only the server generates the revision. Do not accept a candidate, actor,
// issue list or score from the browser as a source of truth.
export function revision(item) {
  return hash({
    owner: item.ownerId || item.id, backup: item.backup?.id || null,
    overlap: item.backup?.overlap, issue: item.key, done: item.done, work: item.orphaned,
    downstream: item.downstream, exposedDownstream: item.downstreamWithoutBackup,
    missing: item.undocumented, unknown: item.unchecked,
    docs: item.docs, docStatus: item.docStatus, critical: item.critical, blockers: item.blockers,
    singlePoints: item.singlePoints,
  });
}

function publicRecord(record, item) {
  return record ? { at: record.at, current: record.revision === revision(item) } : null;
}

export function continuityStore(kvs, now = () => new Date().toISOString()) {
  async function decorate(report) {
    const focus = report.issues.find(issue => issue.key === report.focusKey);
    const entries = focus ? [[watchKey(focus), focus]]
      : report.owners.map(owner => [handoffKey(report.projectKey, owner.id), owner]);
    for (const [, item] of entries) {
      item.revision = revision(item);
      item.record = null;
    }
    const deadline = Date.now() + 2200;
    try {
      if (focus) {
        focus.record = publicRecord(await within(deadline, () => kvs.get(entries[0][0])), focus);
      } else {
        await Promise.all(chunks(entries, 20).map(async batch => {
          const keys = new Map(batch);
          const result = await within(deadline, () => kvs.batchGet(batch.map(([key]) => ({ key }))));
          for (const { key, value } of result.successfulKeys) {
            const item = keys.get(key);
            if (item) item.record = publicRecord(value, item);
          }
          if (result.failedKeys?.length) report.graphStatus.storagePartial = true;
        }));
      }
    } catch {
      report.graphStatus.storagePartial = true;
    }
    return report;
  }

  async function save(report, item, expected, actor, watch = false) {
    if (!actor) throw new Error("A signed-in Jira user is required.");
    if (!item || revision(item) !== expected) throw new Error("The handoff changed. Refresh the map and review the new evidence.");
    if (watch && (item.done || !item.backup)) throw new Error("An open issue and a suggested reviewer are required.");
    const key = watch ? watchKey(item) : handoffKey(report.projectKey, item.id);
    const record = {
      kind: watch ? "watch" : "handoff", at: now(), actor,
      projectKey: report.projectKey, ownerId: watch ? item.ownerId : item.id,
      backupId: item.backup?.id || null, issueKeys: watch ? [item.key] : item.orphaned,
      revision: expected,
    };
    try {
      await kvs.set(key, record);
    } catch {
      throw new Error("Could not save in Forge storage. Refresh and retry.");
    }
    return publicRecord(record, item);
  }

  async function publish({ issueKey, actor, body, postComment }) {
    if (!actor) throw new Error("A signed-in Jira user is required.");
    const token = hash([actor, issueKey, body]);
    const guard = `gp:v1:brief-lock:${token}`;
    const audit = `gp:v1:brief:${issueKey}:${randomUUID()}`;
    const ttl = { value: 5, unit: "MINUTES" };
    const start = { issueKey, actor, at: now(), state: "pending" };
    try {
      await kvs.set(guard, start, { keyPolicy: "FAIL_IF_EXISTS", ttl });
    } catch {
      const prior = await kvs.get(guard).catch(() => null);
      if (prior?.state === "posted") return { ...prior.result, duplicate: true };
      if (prior) throw new Error("A matching publication was attempted recently. Check Jira before retrying.");
      throw new Error("Cannot reserve the audit record. No comment was sent.");
    }
    try {
      await kvs.set(audit, start);
    } catch {
      await kvs.delete(guard).catch(() => {});
      throw new Error("Cannot write the audit record. No comment was sent.");
    }

    let commentId;
    try {
      commentId = await postComment(issueKey, body);
    } catch {
      await kvs.set(audit, { ...start, state: "unconfirmed" }).catch(() => {});
      throw new Error("Publication could not be confirmed. Check Jira before retrying.");
    }
    const result = { ok: true, issueKey, commentId, auditSaved: true, duplicate: false };
    try {
      await kvs.set(audit, { ...start, state: "posted", commentId, postedAt: now() });
    } catch {
      // A post cannot be safely rolled back. Report it as posted, never encourage a duplicate.
      result.auditSaved = false;
      result.warning = "Jira accepted the comment, but the audit update failed. Do not repost.";
    }
    await kvs.set(guard, { state: "posted", result }, { ttl }).catch(() => {});
    return result;
  }

  return { decorate, save, publish };
}
