import { avatar, evidence, h, header, icon, issueLink, plural, saveControl, warnings } from "./common.js";
import { mapMarkup } from "./map.js";
import { duringAbsence } from "../src/engine.js";

function metrics({ summary: s, owners }) {
  const percentage = s.active ? Math.round(s.documented * 100 / s.active) : 0;
  const risk = s.score === null ? "" : s.score >= 80 ? "good" : s.score >= 50 ? "watch" : "bad";
  return `<section class="metrics card" aria-label="Project continuity metrics">
    <div class="score metric ${risk}">
      <div class="gauge">
        <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="27"/><circle class="arc" cx="32" cy="32" r="27" pathLength="100" stroke-dasharray="${s.score ?? 0} 100"/></svg>
        <strong>${s.score ?? "–"}</strong>
      </div><div>
        <button class="metric-label" data-action="score" aria-haspopup="dialog">Bus Factor Score ${icon("info", 14)}</button>
        <p>${s.active ? "Out of 100 · Higher is safer" : "No active work"}</p>
      </div>
    </div>
    <div class="metric"><div>
      <span class="metric-label">Active issues</span><strong>${s.active}</strong>
      <p>${plural(owners.length, "owner")}${s.unassigned.length ? ` · ${s.unassigned.length} unassigned` : ""}</p>
    </div></div>
    <div class="metric"><div>
      <span class="metric-label">Single points of failure</span><strong class="${s.singlePoints ? "danger" : ""}">${s.singlePoints}</strong>
      <p>Issues with no direct backup</p>
    </div></div>
    <div class="metric"><div>
      <span class="metric-label">Documentation</span><strong>${s.active && !s.unchecked ? percentage + "%" : "–"}</strong>
      <p>${s.unchecked ? `${s.documented} confirmed · ${s.unchecked} unchecked` : `${s.documented} of ${s.active} with a visible page`}</p>
    </div></div>
  </section>`;
}

function roster(report) {
  const [first, ...others] = report.owners;
  if (!first) return `<div class="no-owner">${icon("people", 30)}<h2>No active owner</h2>
    <p>Assign this work in Jira to simulate an absence.</p></div>`;
  return `<h2>Absence simulator</h2>
    <p class="muted">Choose an owner to see what would lose coverage.</p>
    <section class="featured">
      <div class="eyebrow">Most exposed owner</div>
      <div class="person-line">${avatar(first.name)}
        <div class="identity"><b>${h(first.name)}</b><span>${plural(first.count, "issue")} · ${first.share}% of active work</span></div>
      </div>
      <div class="exposure-facts"><span>${first.singlePoints.length} without backup</span><span>${first.blockers.length} blocking others</span></div>
      <button class="primary full" data-owner="${h(first.id)}">${icon("play", 17)} Simulate absence</button>
    </section>
    ${others.length ? `<h3 class="other-title">Other owners <span>${others.length}</span></h3>
      <div class="roster">${others.map((owner, i) => `<button class="owner-row" data-owner="${h(owner.id)}">
        <span class="sr-only">Simulate absence of </span>
        ${avatar(owner.name, i + 1)}
        <span class="identity"><b>${h(owner.name)}</b><span>${plural(owner.count, "issue")} · ${owner.share}% of work</span></span>
        ${icon("chevron")}</button>`).join("")}</div>` : ""}
    <p class="aside-hint">${icon("info", 14)} Simulations never change Jira.</p>`;
}

function simulation(report, owner, saving) {
  const backup = owner.backup;
  const index = report.owners.findIndex(o => o.id === owner.id);
  return `<div class="split"><h2>Absence simulation</h2><button class="link reset" data-action="reset">Reset</button></div>
    <div class="picker">
      ${avatar(owner.name, index)}
      <select aria-label="Simulated absent owner" data-control="owner">${report.owners.map(person => `<option value="${h(person.id)}" ${owner.id === person.id ? "selected" : ""}>${h(person.name)}</option>`).join("")}</select>
    </div>
    <div class="blast-counts">
      <div><b class="danger">${owner.count}</b>Orphaned</div>
      <div><b>${owner.blockers.length}</b>Blockers</div>
      <div><b>${owner.downstream.length}</b>Downstream</div>
    </div>
    <p class="blast-detail">${owner.critical.length} high priority · ${owner.undocumented.length} without pages${owner.unchecked.length ? ` · ${owner.unchecked.length} unchecked` : ""}</p>
    <button class="link review" data-action="review">Review ${plural(owner.count + owner.downstream.length, "affected issue")} ${icon("down")}</button>
    <div class="recommendation">
      <div class="eyebrow">Suggested backup owner</div>
      ${backup ? `<div class="person-line">${avatar(backup.name, 1)}
        <div class="identity"><b>${h(backup.name)}</b><span>Context on ${backup.overlap} of ${owner.count} issues</span></div></div>` : ""}
      <p class="reason">${h(evidence(backup))}</p>
      ${owner.backups.length > 1 ? `<button class="link" data-action="ranking">Compare ${owner.backups.length} candidates ${icon("arrow", 14)}</button>` : ""}
    </div>
    ${!backup ? '<p class="muted">This record will flag the need for a backup.</p>' : ""}
    ${saveControl(owner, false, saving)}`;
}

export function rankingDialog(owner) {
  return `<h2 id="dialog-title">Backup owners for ${h(owner.name)}</h2>
    <p>Ranked by shared context across ${plural(owner.count, "issue")}.</p>
    <ol class="ranking">${owner.backups.map(candidate => `<li>
      <div class="split"><b>${h(candidate.name)}</b><span>${candidate.affinity} points</span></div>
      <p>${candidate.overlap} shared · ${candidate.load} assigned · ${h(evidence(candidate))}</p>
    </li>`).join("")}</ol>
    <p class="muted">1 point for project participation. For each affected issue, add 4 for editing its page, 3 for contributing to the issue, 2 for owning related work and 2 for sharing a page. Verify access and availability.</p>`;
}

function issueFlags(item, selected) {
  const flags = [];
  const badge = (name, label) => `<span class="tag ${name}">${label}</span>`;
  if (selected) flags.push(selected.orphaned.includes(item.key) ? badge("risk", "Orphaned") : badge("caution", "Downstream"));
  if (item.singlePoint) flags.push(badge("risk", "Single point"));
  if (!item.ownerId) flags.push(badge("risk", "Unassigned"));
  if (item.high) flags.push(badge("caution", "High priority"));
  if (item.blocks.length) flags.push(badge("caution", `Blocks ${item.blocks.length}`));
  if (item.soleAuthorId) flags.push(badge("caution", "One author"));
  return flags.length ? flags.join("") : badge("neutral", "Covered");
}

export function workRows(state) {
  const { report, selected, filter, search } = state;
  const active = report.issues.filter(item => !item.done).map(item => duringAbsence(item, selected?.id));
  const owners = new Map(report.owners.map(owner => [owner.id, owner.name]));
  const affected = selected ? new Set([...selected.orphaned, ...selected.downstream]) : null;
  const items = active.filter(item => {
    if (affected && !affected.has(item.key)) return false;
    if (filter === "orphaned" && !selected?.orphaned.includes(item.key)) return false;
    if (filter === "downstream" && !selected?.downstream.includes(item.key)) return false;
    if (filter === "gaps" && item.docStatus === "linked" && !item.soleAuthorId) return false;
    if (filter === "risk" && !item.singlePoint && item.ownerId) return false;
    if (filter === "critical" && !item.high && !item.blocks.length) return false;
    return `${item.key} ${item.summary} ${owners.get(item.ownerId) || ""}`.toLowerCase().includes(search.trim().toLowerCase());
  });
  if (!items.length) return '<p class="empty-results">No issues match these filters.</p>';
  return `<table><thead><tr><th>Jira issue</th><th>Owner</th><th>Continuity</th><th>Confluence</th><th>Suggested backup</th></tr></thead>
    <tbody>${items.map(item => `<tr>
      <td><div class="issue-cell">${issueLink(item.key)}
        <button class="text-button" data-inspect="${h(item.key)}">${h(item.summary)}</button></div></td>
      <td data-label="Owner">${h(owners.get(item.ownerId) || "Unassigned")}</td>
      <td data-label="Continuity"><div class="flags">${issueFlags(item, selected)}</div></td>
      <td data-label="Confluence">${item.docs.length ? `<button class="link" data-inspect="${h(item.key)}">${icon("page", 15)} ${plural(item.docs.length, "page")}</button>`
        : item.docsChecked ? '<span class="danger">No page</span>' : '<span class="muted">Unchecked</span>'}</td>
      <td data-label="Backup"><div>${h(item.backup?.name || "Not found")}${item.backup && !item.backup.overlap ? '<span class="small-line">Project only</span>' : ""}</div></td>
    </tr>`).join("")}</tbody></table>`;
}

function table(state) {
  const { report, selected, filter } = state;
  const filters = [["all", "All issues"], ...(selected ? [["orphaned", "Orphaned"], ["downstream", "Downstream"]] : []),
    ["risk", "No backup"], ["critical", "High priority or blocker"], ["gaps", "Review documentation"]];
  return `<section id="work" class="work card" tabindex="-1">
    <div class="work-heading">
      <h2>${selected ? "Affected work" : "Active work"} <span class="count">${selected ? selected.count + selected.downstream.length : report.summary.active}</span></h2>
      <div class="work-tools">
        <label class="search">${icon("search")}<input type="search" data-control="search" aria-label="Find issue or owner" placeholder="Find issue or owner" value="${h(state.search)}"></label>
        <select data-control="filter" aria-label="Filter issues">${filters.map(([value, label]) => `<option value="${value}" ${filter === value ? "selected" : ""}>${label}</option>`).join("")}</select>
      </div>
    </div>
    <div class="table-scroll">${workRows(state)}</div>
  </section>`;
}

export function renderProject(state) {
  const { report, selected, graphOnly, map, saving } = state;
  return `<div class="project">
    ${header(report)}
    <div class="page-title"><h1>Continuity map</h1>
      ${selected ? `<span class="simulation-tag">Simulating ${h(selected.name)}’s absence</span>` : ""}
    </div>
    ${warnings(report)}${metrics(report)}
    ${!report.summary.active ? `<section class="empty card">${icon("check", 30)}
       <h2>No visible active issues</h2><p>Open work in ${h(report.projectKey)} will appear here as soon as you can view it.</p>
       <button class="plain" data-action="reload">Refresh</button></section>`
      : `<div class="workspace">
        <section class="graph-card card ${graphOnly ? "graph-only" : ""}">${mapMarkup(report, selected, graphOnly, map)}</section>
        <aside class="sidebar card">${selected ? simulation(report, selected, saving) : roster(report)}</aside>
      </div>
      ${table(state)}`}
    </div>`;
}
