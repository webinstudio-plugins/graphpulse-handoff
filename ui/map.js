import { h, initials, icon, plural } from "./common.js";

// Layout is deterministic for a given scan. Simulating an absence changes only
// emphasis, so people can follow the same paths as they switch owners.
const toPoint = (x, y, w, h, info) => ({ x: Math.round(x), y: Math.round(y), w, h, ...info });
const overlaps = (a, b, gap = 5) => Math.abs(a.x - b.x) < a.w + b.w + gap && Math.abs(a.y - b.y) < a.h + b.h + gap;
const issueWidth = key => Math.min(74, Math.max(34, 12 + key.length * 3.5));

function cluster(work) {
  const n = work.length;
  const angles = {
    1: [0.1], 2: [-0.48, Math.PI - 0.48],
    3: [-2.6, -0.44, 1.08], 4: [-2.55, -0.59, 0.59, 2.55],
  };
  const owner = toPoint(n === 1 ? -53 : 0, 6, 51, 42, { kind: "owner" });
  const items = [owner];
  let offset = 0;
  let ring = 0;
  while (offset < n) {
    const count = Math.min(6 + 4 * ring, n - offset);
    const values = (ring === 0 && angles[count]) || Array.from({ length: count }, (_, i) => Math.PI * 2 * i / count - 0.41);
    let radius = 1 + ring * 0.87;
    let next;
    for (let attempt = 0; attempt < 80; attempt++) {
      next = values.map((angle, i) => {
        const issue = work[offset + i];
        return toPoint(owner.x + 119 * radius * Math.cos(angle), owner.y - 6 + 82 * radius * Math.sin(angle),
          issueWidth(issue.key), 13, { kind: "issue", key: issue.key });
      });
      if (next.every((p, i) => ![...items, ...next.slice(0, i)].some(other => overlaps(p, other, 8)))) break;
      radius += 0.07;
    }
    items.push(...next);
    offset += count;
    ring++;
  }
  const extent = (pos, size) => Math.max(...items.map(point => Math.abs(point[pos]) + point[size]));
  return { items, width: Math.max(350, extent("x", "w") * 2 + 54), height: Math.max(222, extent("y", "h") * 2 + 72) };
}

function attachDoc(points, id, keys, width, height) {
  const targets = keys.map(key => points.get(`i/${key}`)).filter(Boolean);
  if (!targets.length) return;
  const cx = targets.reduce((sum, p) => sum + p.x, 0) / targets.length;
  const cy = targets.reduce((sum, p) => sum + p.y, 0) / targets.length;
  let best;
  let score = Infinity;
  // Look for a free location near the connected issues, avoiding all labels.
  for (let ring = 0; ring < 65; ring++) {
    for (let j = 0; j < Math.max(1, ring * 6); j++) {
      const angle = j * Math.PI * 2 / (ring * 6 || 1) + 0.2;
      const p = toPoint(cx + Math.cos(angle) * ring * 12, cy + Math.sin(angle) * ring * 12, 13, 13, { kind: "page", id });
      if (p.x < 17 || p.y < 17 || p.x > width - 17 || p.y > height - 17) continue;
      const cost = Math.abs(ring * 12 - (targets.length > 1 ? 0 : 48)) + Math.abs(cy - p.y) * 0.05;
      if (cost >= score || [...points.values()].some(other => overlaps(p, other))) continue;
      best = p;
      score = cost;
    }
    if (best && ring >= 4) break;
  }
  if (best) points.set(`d/${id}`, best);
}

export function layout(report) {
  const groups = report.owners.map(owner => ({ owner, work: report.issues.filter(item => item.ownerId === owner.id) }));
  const unassigned = report.issues.filter(item => !item.ownerId);
  if (unassigned.length) groups.push({ owner: null, work: unassigned });
  const points = new Map();
  const clusters = groups.map(group => ({ ...group, ...cluster(group.work) }));
  const columns = Math.max(1, Math.round(Math.sqrt(groups.length * 1.3)));
  const rows = Math.max(1, Math.ceil(groups.length / columns));
  const cellWidth = Math.max(350, ...clusters.map(group => group.width));
  const cellHeight = Math.max(224, ...clusters.map(group => group.height));
  const width = columns * cellWidth;
  const height = rows * cellHeight;
  clusters.forEach(({ owner, items }, i) => {
    const row = Math.floor(i / columns);
    const inRow = Math.min(columns, groups.length - row * columns);
    const x = cellWidth * (i % columns + 0.5 + (columns - inRow) * 0.5);
    const y = cellHeight * (row + 0.5);
    for (const item of items) {
      const key = item.kind === "issue" ? `i/${item.key}` : owner ? `p/${owner.id}` : "unassigned";
      points.set(key, { ...item, x: x + item.x, y: y + item.y, index: i, owner });
    }
  });
  for (const page of report.pages) {
    const keys = report.issues.filter(item => item.docs.includes(page.id)).map(item => item.key);
    attachDoc(points, page.id, keys, width, height);
  }
  return { points, width, height };
}

// Choose a shallow curve that clears other labels. For a crowded graph,
// prefer the route crossing the fewest nodes and draw it behind the chips.
function control(a, b, map) {
  const samples = Math.min(32, Math.max(6, Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 15)));
  let best, minimum = Infinity;
  for (const bend of [0.08, -0.08, 0.22, -0.22, 0.4, -0.4, 0.63, -0.63, 0.95, -0.95]) {
    const cx = Math.max(4, Math.min(map.width - 4, (a.x + b.x) / 2 - (b.y - a.y) * bend));
    const cy = Math.max(4, Math.min(map.height - 4, (a.y + b.y) / 2 + (b.x - a.x) * bend));
    let collisions = 0;
    for (let i = 1; i < samples && collisions < minimum; i++) {
      const t = i / samples, u = 1 - t;
      const x = u * u * a.x + 2 * u * t * cx + t * t * b.x;
      const y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
      for (const p of map.points.values()) {
        if (p === a || p === b) continue;
        if (Math.abs(p.x - x) < p.w + 3 && Math.abs(p.y - y) < p.h + 3) collisions++;
      }
    }
    if (collisions < minimum) { best = { cx, cy }; minimum = collisions; }
    if (!minimum) break;
  }
  return best;
}

function wire(a, b, edge, focus, map) {
  const { cx, cy } = control(a, b, map);
  let ex = b.x, ey = b.y;
  if (edge.kind === "blocks") {
    const scale = Math.max(Math.abs(b.x - cx) / (b.w + 4), Math.abs(b.y - cy) / (b.h + 4));
    ex -= (b.x - cx) / scale;
    ey -= (b.y - cy) / scale;
  }
  const fromGraph = edge.sources.includes("twg") ? "from-graph" : "";
  return `<path class="wire ${edge.kind} ${focus} ${fromGraph} hue-${a.index % 6}" d="M${a.x} ${a.y}Q${cx} ${cy} ${ex} ${ey}" ${edge.kind === "blocks" ? 'marker-end="url(#tip)"' : ""}/>`;
}

function person(p, focus) {
  const { owner } = p;
  const name = owner?.name || "Unassigned";
  const label = name.length > 16 ? `${name.slice(0, 15)}…` : name;
  const action = owner ? `tabindex="0" role="button" data-owner="${h(owner.id)}" aria-label="${h(initials(name))} ${h(label)} · Simulate absence${name === label ? "" : " of " + h(name)}"` : "";
  return `<g class="node owner ${focus} hue-${p.index % 6}" transform="translate(${p.x} ${p.y})" ${action}>
    <title>${h(name)}${owner ? ` · ${plural(owner.count, "issue")} · Click to simulate absence` : ""}</title>
    <circle class="halo" cy="-7" r="34"/><circle class="ring" cy="-7" r="27"/><circle class="core" cy="-7" r="22"/>
    <text class="initials" y="-2">${owner ? h(initials(name)) : "?"}</text>
    <text class="owner-label" y="37">${h(label)}</text>
  </g>`;
}

function ticket(p, item, focus) {
  const label = item.key.length > 16 ? `${item.key.slice(0, 10)}…${item.key.slice(-4)}` : item.key;
  return `<g class="node ticket ${focus} hue-${p.index % 6} ${item.high ? "high" : ""}" transform="translate(${p.x} ${p.y})"
    tabindex="0" role="button" aria-label="Inspect ${h(item.key)} · ${h(item.summary)}" data-inspect="${h(item.key)}">
    <title>${h(item.key)} · ${h(item.summary)} · ${h(item.priority)} priority</title>
    <rect class="chip" x="-${p.w}" y="-13" width="${p.w * 2}" height="26" rx="7"/>
    <circle class="key-dot" cx="${10 - p.w}" r="3"/>
    <text x="5" y="4">${h(label)}</text>
    ${item.docStatus === "missing" ? `<circle class="gap-dot" cx="${p.w - 2}" cy="-11" r="4"/>` : ""}
  </g>`;
}

function doc(p, page, focus) {
  return `<g class="node doc ${focus}" transform="translate(${p.x} ${p.y})" tabindex="0" role="button"
    data-inspect-page="${h(page.id)}" aria-label="Inspect Confluence page ${h(page.title)}">
    <title>${h(page.title)}</title><rect x="-13" y="-13" width="26" height="26" rx="7"/>
    <path d="M-5-8H1L6-3V8H-5Z M1-8V-3H6 M-2 0H3M-2 4H2"/>
  </g>`;
}

export function mapMarkup(report, selection, graphOnly, map) {
  const affected = new Set(selection?.orphaned.map(key => `i/${key}`));
  const after = new Set(selection?.downstream.map(key => `i/${key}`));
  const docs = new Set(report.issues.filter(item => affected.has(`i/${item.key}`)).flatMap(item => item.docs));
  const graphNodes = new Set(report.edges.filter(e => e.sources.includes("twg")).flatMap(e => [e.from, e.to]));
  function emphasis(id) {
    if (graphOnly && !graphNodes.has(id)) return "faint";
    if (!selection) return "";
    if (affected.has(id) || id === `p/${selection.id}`) return "exposed";
    if (after.has(id)) return "downstream";
    if (id === `p/${selection.backup?.id}` || (id.startsWith("d/") && docs.has(id.slice(2)))) return "backup";
    return "dim";
  }

  const wires = report.edges.map(edge => {
    const a = map.points.get(edge.from), b = map.points.get(edge.to);
    if (!a || !b || (graphOnly && !edge.sources.includes("twg"))) return "";
    const context = ["contributes", "writes"].includes(edge.kind);
    if (context && !graphOnly && !(selection && (affected.has(edge.to) || docs.has(edge.to.slice(2))))) return "";
    const focus = !selection ? "" : affected.has(edge.from) || affected.has(edge.to) ? "strong"
      : after.has(edge.to) ? "downstream" : emphasis(edge.to) === "backup" ? "backup" : "dim";
    return wire(a, b, edge, focus, map);
  }).join("");
  const nodes = [...map.points].map(([id, p]) => {
    const focus = emphasis(id);
    if (p.kind === "owner") return person(p, focus);
    if (p.kind === "issue") return ticket(p, report.issues.find(item => item.key === p.key), focus);
    return doc(p, report.pages.find(page => page.id === p.id), focus);
  }).join("");
  return `<div class="map-tools">
      <div class="segment" aria-label="Relationship filter">
        <button data-action="all-links" aria-pressed="${!graphOnly}">All links</button>
        <button data-action="graph-links" aria-pressed="${graphOnly}" ${report.graphStatus.twgEdges ? "" : "disabled"}>${icon("graph", 14)} Graph only</button>
      </div>
      <div class="zoom">
        <button data-action="zoom-out" aria-label="Zoom out">${icon("minus")}</button>
        <button data-action="zoom-in" aria-label="Zoom in">${icon("plus")}</button>
        <button data-action="fit" aria-label="Fit all nodes">${icon("fit")}</button>
      </div>
    </div>
    <div class="canvas">
      <svg id="network" role="group" aria-label="Continuity network. Select a person to simulate an absence, or an issue or page to inspect it." viewBox="0 0 ${map.width} ${map.height}">
        <defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z"/></marker></defs>
        <g class="wires">${wires}</g>${nodes}
      </svg>
    </div>
    <div class="legend">${selection
      ? '<span><i class="red"></i>Orphaned</span><span><i class="yellow"></i>Downstream</span><span><i class="green"></i>Backup</span>'
      : '<span><i class="blue"></i>Owner</span><span><i class="ticket-key"></i>Jira issue</span><span><i class="green"></i>Confluence</span>'}
      <span><i class="arrow-key">→</i>Blocks</span><span><i class="gap-key"></i>No page</span>
      ${graphOnly ? `<button class="link" data-action="trace">Inspect ${plural(report.graphStatus.twgEdges, "graph edge")} →</button>` : ""}
    </div>`;
}
