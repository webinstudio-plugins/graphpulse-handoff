import { avatar, evidence, h, header, icon, issueLink, pageLink, plural, saveControl, warnings } from "./common.js";
import { duringAbsence } from "../src/engine.js";

const who = (report, id) => report.people.find(user => user.id === id)?.name;
const sourceNames = { jira: "Jira", cql: "Confluence", twg: "Teamwork Graph" };
const sources = edge => (edge?.sources || []).map(source => sourceNames[source]).join(" + ");

export function graphEvidence(report) {
  const verbs = { owns: "assigned to", contributes: "updated", writes: "contributed to",
    blocks: "blocks", relates: "linked to" };
  const edges = report.edges.filter(edge => edge.sources.includes("twg"));
  const node = value => {
    const id = value.slice(2);
    if (value.startsWith("p/")) return `<b>${h(who(report, id))}</b>`;
    if (value.startsWith("i/")) return issueLink(id);
    return pageLink(report.pages.find(page => page.id === id));
  };
  const groups = Object.entries(verbs).map(([kind, verb]) => {
    const items = edges.filter(edge => edge.kind === kind);
    if (!items.length) return "";
    return `<section class="detail-section"><h3>${h({ owns: "Assigned work", contributes: "Recent updates",
      writes: "Page contributors", blocks: "Blocking work", relates: "Related work" }[kind])} <span class="count">${items.length}</span></h3>
      ${items.map(edge => `<div class="edge-evidence">${node(edge.from)} <span>${verb}</span> ${node(edge.to)}</div>`).join("")}</section>`;
  }).join("");
  return `<h2 id="dialog-title">Teamwork Graph evidence</h2>
    <p class="muted">These relationships came from GraphQL and matched this scan. People without assigned work are included here.</p>${groups}`;
}

function documents(report, item) {
  const pages = report.pages.filter(page => item.docs.includes(page.id));
  return `<section class="detail-section">
    <h3>Confluence pages <span class="count">${pages.length}</span></h3>
    ${!pages.length ? `<p class="muted">${item.docStatus === "unknown"
      ? "Page lookup incomplete. Check Confluence access before assuming a runbook is missing."
      : "No linked page found. Link a runbook in Jira or include the full issue key on a Confluence page."}</p>`
      : `<div class="doc-list">${pages.map(page => {
        const edge = report.edges.find(e => e.kind === "documents" && e.from === `i/${item.key}` && e.to === `d/${page.id}`);
        const reason = edge?.sources.includes("jira") ? "Jira link" : "Issue key mention";
        return `<div>${pageLink(page)}<span class="small-line">${reason}${page.authorId ? ` · ${h(who(report, page.authorId))}` : ""}</span></div>`;
      }).join("")}</div>`}
    ${item.soleAuthorId ? `<p class="author-warning">${icon("warning", 15)} One observed author · ${h(who(report, item.soleAuthorId))}</p>` : ""}
    ${pages.length && !item.docsChecked ? '<p class="muted">Additional pages may be missing from this scan.</p>' : ""}
  </section>`;
}

function neighborhood(report, item) {
  const linked = item.related.filter(key => !item.blocks.includes(key) && !item.blockedBy.includes(key));
  const groups = [["Blocks", item.blocks], ["Blocked by", item.blockedBy], ["Related", linked]].filter(([, keys]) => keys.length);
  const graphCount = report.edges.filter(edge => edge.sources.includes("twg") &&
    [edge.from, edge.to].includes(`i/${item.key}`)).length;
  return `<section class="detail-section">
    <h3>Issue neighborhood <span class="count">${item.related.length}</span></h3>
    ${groups.length ? groups.map(([label, keys]) => `<div class="neighbor-row"><span>${label}</span><div>${keys.map(issueLink).join("")}</div></div>`).join("")
      : '<p class="muted">No other active work linked in this scan.</p>'}
    <p class="small-line">${plural(graphCount, "direct Teamwork Graph edge")} · ${plural(item.direct, "participant")} with shared context</p>
  </section>`;
}

function ownerCard(report, item) {
  const owner = report.owners.find(o => o.id === item.ownerId);
  const name = who(report, item.ownerId) || "Unassigned";
  const exposure = item.done ? "Complete" : !item.ownerId ? "Needs an owner"
    : item.singlePoint ? "Single point of failure" : owner?.share >= 50 ? "Concentrated ownership" : "Shared context";
  const severity = item.done ? "neutral" : !item.ownerId || item.singlePoint ? "risk" : owner?.share >= 50 ? "caution" : "safe";
  return `<div class="owner-context">
    <div class="person-line">${avatar(name)}
      <div class="identity"><b>${h(name)}</b><span>${owner && !report.graphStatus.searchFailed
        ? `Owns ${owner.count} of ${report.summary.active} active issues (${owner.share}%)` : item.done ? "Issue complete" : owner ? "Project share unavailable" : "No current assignee"}</span></div>
    </div>
    <span class="tag ${severity}">${exposure}</span>
  </div>`;
}

export function issueDialog(report, key, absentId) {
  const issue = duringAbsence(report.issues.find(item => item.key === key), absentId);
  const ownerEdge = report.edges.find(edge => edge.kind === "owns" && edge.to === `i/${issue.key}`);
  return `<div class="dialog-key">${issueLink(key)} · ${h(issue.priority)} priority · ${h(issue.status)}</div>
    <h2 id="dialog-title">${h(issue.summary)}</h2>
    ${ownerCard(report, issue)}
    ${ownerEdge ? `<span class="small-line">Ownership evidence · ${h(sources(ownerEdge))}</span>` : ""}
    ${neighborhood(report, issue)}${documents(report, issue)}
    <div class="detail-section"><h3>Suggested backup reviewer</h3>
    <p>${issue.backup ? `<b>${h(issue.backup.name)}</b> · ` : ""}${h(evidence(issue.backup))}</p></div>
    ${issue.ownerId ? `<button class="primary full" data-owner="${h(issue.ownerId)}">${icon("play")} Simulate absence</button>` : ""}`;
}

export function pageDialog(report, id) {
  const page = report.pages.find(item => item.id === id);
  const writers = report.edges.filter(edge => edge.kind === "writes" && edge.to === `d/${id}`);
  return `<h2 id="dialog-title">Confluence page</h2>${pageLink(page)}
    <section class="detail-section"><h3>Linked work</h3>
      <div class="key-row">${report.issues.filter(i => i.docs.includes(id)).map(i => issueLink(i.key)).join("")}</div>
    </section>
    <section class="detail-section"><h3>Observed authors and editors</h3>
    ${writers.length ? writers.map(edge => `<div class="split writer">
      <b>${h(who(report, edge.from.slice(2)))}</b><span class="muted">${h(sources(edge))}</span></div>`).join("") : '<p class="muted">No visible contributors returned.</p>'}
    </section>`;
}

export function renderPanel({ report, saving }) {
  const item = report.issues.find(issue => issue.key === report.focusKey);
  return `<div class="panel">
    ${header(report, true)}
    ${warnings(report)}
    ${ownerCard(report, item)}
    <div class="panel-sections">${neighborhood(report, item)}${documents(report, item)}</div>
    <section class="panel-backup">
      <div class="eyebrow">Suggested backup reviewer</div>
      <div class="recommendation-content">
        <div class="person-line">
          ${item.backup ? avatar(item.backup.name, 1) : icon("people", 25)}
          <div class="identity">
            <b>${h(item.backup?.name || "No candidate yet")}</b>
            <span class="reason">${h(evidence(item.backup))}</span>
          </div>
        </div>
        ${item.backup && !item.done ? saveControl(item, true, saving) : ""}
      </div>
      ${!item.done && !item.backup ? '<p class="muted">Add a human collaborator in Jira to enable a handoff watch.</p>' : ""}
    </section>
  </div>`;
}
