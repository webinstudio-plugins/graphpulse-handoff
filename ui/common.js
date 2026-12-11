const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const h = value => String(value ?? "").replace(/[&<>"']/g, char => escapes[char]);
export const plural = (number, word, many = word + "s") => `${number} ${number === 1 ? word : many}`;
export const initials = name => {
  const words = String(name).trim().split(/\s+/);
  return Array.from(words.length > 1 ? words[0][0] + words.at(-1)[0] : words[0]).slice(0, 2).join("").toUpperCase();
};
export const avatar = (name, index = 0) => `<span class="avatar hue-${index % 6}" aria-hidden="true">${h(initials(name))}</span>`;
export const clockTime = time => new Date(time).toLocaleString(undefined,
  { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

const paths = {
  refresh: "M20 11a8 8 0 1 0-2.4 6M20 4v7h-7",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  open: "M13 5h6v6m0-6-9 9m0-9H5v14h14v-5",
  plus: "M12 5v14M5 12h14", minus: "M5 12h14",
  fit: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
  close: "m6 6 12 12M6 18 18 6",
  play: "M7 4v16l13-8Z",
  info: "M12 11v5m0-9v.5M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0Z",
  check: "m5 12 4.5 5L20 6",
  shield: "M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Zm-4 9 3 3 5-6",
  page: "M6 3h8l4 4v14H6Zm8 0v5h4M9 12h6m-6 4h4",
  people: "M4 20v-2c0-3 2-5 5-5s5 2 5 5v2M9 4a3 3 0 1 0 .01 0M16 5a3 3 0 0 1 0 6m1 3c2 0 4 2 4 5",
  issue: "M5 4h14v16H5Zm3 8 3 3 5-6",
  warning: "M12 4 2 20h20Zm0 6v4m0 3v.1",
  graph: "M5 6a2.5 2.5 0 1 0 .01 0M18 3a2.5 2.5 0 1 0 .01 0M15 16a2.5 2.5 0 1 0 .01 0M8 8l7-2m-8 5 6 6m3-2 2-7",
  search: "M10 3a7 7 0 1 0 .01 0m5 12 6 6",
  chevron: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Zm10-3a3 3 0 1 0 .01 0",
  handoff: "M3 8h16m-5-5 5 5-5 5M21 16H5m5-5-5 5 5 5",
};

export const icon = (name, size = 16) => `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const modes = { live: "Live", partial: "Partial", empty: "No matches", "probe-only": "Probe only", unavailable: "Unavailable" };

export function header(report, panel = false) {
  const s = report.graphStatus;
  return `<header class="topbar">
    <div class="brand"><img src="./graphpulse.svg" width="32" height="32" alt="">
      <span>GraphPulse <span class="secondary">${panel ? "Context" : "Handoff"}</span></span>
      <span class="project-key">${h(report.focusKey || report.projectKey)}</span>
    </div>
    <div class="top-actions">
      <button class="source-badge" data-action="sources" aria-haspopup="dialog" title="Inspect data sources">
        <span class="status-dot mode-${h(s.twgMode)}"></span>Teamwork Graph · ${h(modes[s.twgMode])}
        <span class="totals">Merged · ${plural(s.graphNodes, "node")} · ${plural(s.graphEdges, "edge")}</span>
        ${icon("down", 13)}
      </button>
      <button class="square reload" data-action="reload" aria-label="Refresh data" title="Refresh data">${icon("refresh", 17)}</button>
    </div>
  </header>`;
}

export function warnings({ graphStatus: s, summary }) {
  const alerts = [];
  if (s.searchFailed) alerts.push("Project search failed. Only this issue is available.");
  if (s.truncated) alerts.push(`Limited to ${s.issueLimit} visible issues, ordered by priority and recent updates.`);
  if (summary.unchecked) alerts.push(`Documentation unverified on ${plural(summary.unchecked, "issue")}.`);
  if (s.storagePartial) alerts.push("Saved records could not all be read.");
  return alerts.length ? `<div class="notice">${icon("info")}<span>${alerts.join(" ")}</span><button class="link" data-action="sources">Details</button></div>` : "";
}

export function sourcesDialog(report) {
  const s = report.graphStatus;
  const descriptions = {
    live: "Curated queries returned relationships in this project.",
    partial: "Some graph fields failed. Valid results remain in the map.",
    empty: "Queries returned no matching edges for this scan.",
    "probe-only": "The endpoint responded. No usable traversal was returned.",
    unavailable: "The graph did not return data. Available Jira and Confluence evidence is shown.",
  };
  const rows = [
    ["Merged graph", `${s.graphNodes} nodes · ${s.graphEdges} edges`],
    ["Teamwork Graph edges", `${s.twgEdges} across ${s.twgNodes} nodes`],
    ["GraphQL batches with data", `${s.successful} of ${s.traversals}`],
    ["Request ID", s.twgRequestId || "Not returned"],
    ["Jira search", s.searchFailed ? "Issue only" : s.truncated ? "Limited scan" : "Visible work"],
    ["Confluence", s.confluence + (s.docsLimited ? " · results limited" : "")],
    ["Checked", clockTime(report.capturedAt)],
  ];
  if (s.failed?.length) rows.push(["Partial or failed", s.failed.join(", ")]);
  if (s.limited?.length) rows.push(["First 25 results per subject", s.limited.join(", ")]);
  if (s.missingSite) rows.push(["Site ID", "Unavailable for scoped joins"]);
  if (s.rateLimited) rows.push(["Jira", "Remote links rate limited"]);
  if (s.candidatesLimited) rows.push(["Page contributors", "Assignable-user check incomplete"]);
  return `<h2 id="dialog-title">Data sources</h2>
    <p>${h(descriptions[s.twgMode])}</p>
    <dl>${rows.map(([title, value]) => `<div><dt>${h(title)}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>
    ${s.twgEdges ? '<button class="link trace" data-action="trace">Inspect Teamwork Graph evidence →</button>' : ""}
    <p class="muted">Only work visible to you is included. Merged totals count distinct people, issues, pages and relationships. The map groups work by assignee. Unavailable evidence earns no score credit.</p>`;
}

export function scoreDialog(report) {
  const s = report.summary;
  return `<h2 id="dialog-title">Bus Factor Score</h2>
    <p>How much weighted work stays covered if the most exposed owner is away? A higher score means better continuity.</p>
    <ul><li>High-priority work and active blockers weigh 3. Other open issues weigh 1.</li>
    <li>A visible page covers 25%. A person with direct context covers 50%, and a second covers another 25%.</li>
    <li>Unassigned work always counts as exposed. People who only share the project add no coverage.</li></ul>
    <div class="formula">${s.score === null ? "No active work to score." : `(${s.totalWeight} − ${s.unassignedWeight} unassigned − ${s.worstExposure} exposed) ÷ ${s.totalWeight} = ${s.score}%`}</div>
    <p class="muted">The score is a planning estimate based on visible relationships. Verify access and availability before making a transfer.</p>`;
}

export function evidence(backup) {
  if (!backup) return "No eligible project participant found.";
  if (!backup.overlap) return "Project only. Confirm that this person has the context to cover.";
  const { pages, original, adjacent, shared } = backup.reasons;
  return [pages && "wrote or edited linked docs", original && "contributed to work", adjacent && "owns related work", shared && "shares a page"]
    .filter(Boolean).join(" · ");
}

export function saveControl(item, watching, busy) {
  const saved = item.record?.current;
  const label = busy ? "Saving…" : saved ? (watching ? "Watch assigned" : "Handoff recorded")
    : watching ? "Assign handoff watch" : "Record continuity handoff";
  return `<div class="save-line">
    <button class="primary full ${saved ? "saved" : ""}" data-action="save" ${saved || busy ? "disabled" : ""}>
      ${icon(saved ? "check" : watching ? "eye" : "handoff", 18)} ${label}</button>
    <p class="save-hint">${item.record ? (saved ? `Saved in Forge · ${h(clockTime(item.record.at))}` : "Evidence changed since the last record. Review before saving.")
      : "Saved in Forge. Jira ownership stays unchanged."}</p>
  </div>`;
}

export const issueLink = key => `<button class="link issue-link" data-open-issue="${h(key)}">${h(key)} ${icon("open", 13)}</button>`;
export const pageLink = page => `<button class="link page-link" data-open-page="${h(page.id)}">${icon("page", 16)}<span>${h(page.title)}</span>${icon("open", 13)}</button>`;
