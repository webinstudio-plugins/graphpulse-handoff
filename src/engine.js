import { valueOf } from "./graph.js";

const byName = (a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en");
const byImpact = (a, b) => Number(b.high) - Number(a.high) || b.blocks.length - a.blocks.length
  || Number(b.singlePoint) - Number(a.singlePoint) || a.key.localeCompare(b.key, "en", { numeric: true });

function indexEdges(edges) {
  const index = { contributors: new Map(), writes: new Map(), docs: new Map(), documented: new Map(),
    neighbors: new Map(), blocks: new Map(), blockedBy: new Map() };
  function link(map, key, id) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(id);
  }
  for (const edge of edges) {
    const from = valueOf(edge.from);
    const to = valueOf(edge.to);
    if (edge.kind === "contributes") link(index.contributors, to, from);
    if (edge.kind === "writes") link(index.writes, to, from);
    if (edge.kind === "documents") {
      link(index.docs, from, to);
      link(index.documented, to, from);
    }
    if (edge.kind === "blocks" || edge.kind === "relates") {
      link(index.neighbors, from, to);
      link(index.neighbors, to, from);
    }
    if (edge.kind === "blocks") {
      link(index.blocks, from, to);
      link(index.blockedBy, to, from);
    }
  }
  return index;
}

function signals(issue, ix, issues) {
  const evidence = { original: ix.contributors.get(issue.key) || new Set(), pages: new Set(),
    adjacent: new Set(), shared: new Set() };
  for (const neighbor of ix.neighbors.get(issue.key) || []) {
    const work = issues.get(neighbor);
    if (work && !work.done && work.ownerId) evidence.adjacent.add(work.ownerId);
  }
  for (const pageId of ix.docs.get(issue.key) || []) {
    for (const id of ix.writes.get(pageId) || []) evidence.pages.add(id);
    for (const other of ix.documented.get(pageId) || []) {
      const work = issues.get(other);
      if (work && !work.done && work.ownerId) evidence.shared.add(work.ownerId);
    }
  }
  return evidence;
}

// Count each kind at most once per issue. Project participation alone provides
// zero resilience credit and is labeled explicitly.
const POINTS = { pages: 4, original: 3, adjacent: 2, shared: 2 };
function rankBackups(ownerId, work, candidates, evidence, load) {
  const ranked = [];
  for (const person of candidates) {
    if (person.id === ownerId || !person.eligible) continue;
    const reasons = { pages: 0, original: 0, adjacent: 0, shared: 0 };
    let affinity = 1;
    let overlap = 0;
    for (const item of work) {
      let matched = false;
      for (const [reason, points] of Object.entries(POINTS)) {
        if (!evidence.get(item.key)[reason].has(person.id)) continue;
        affinity += points;
        reasons[reason]++;
        matched = true;
      }
      if (matched) overlap++;
    }
    ranked.push({ id: person.id, name: person.name, affinity, overlap, reasons, load: load.get(person.id) || 0 });
  }
  return ranked.sort((a, b) => b.affinity - a.affinity || b.overlap - a.overlap || a.load - b.load || byName(a, b));
}

function downstream(work, byKey) {
  // The queue may contain cycles and diamonds. Start with all direct orphans
  // visited so none can also be counted as indirectly affected.
  const queue = work.map(item => item.key);
  const seen = new Set(queue);
  const affected = [];
  for (let i = 0; i < queue.length; i++) {
    for (const key of byKey.get(queue[i]).blocks) {
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(key);
      affected.push(key);
    }
  }
  return affected;
}

function coverageFor(docs, direct) {
  return (docs.length ? 25 : 0) + (direct ? 50 : 0) + (direct >= 2 ? 25 : 0);
}

// A downstream owner may have relied on the very person who is stepping away.
// Removing one person requires only the best two candidates per issue.
export function duringAbsence(item, absentId) {
  if (!absentId || item.ownerId === absentId) return item;
  const backup = item.backup?.id === absentId ? item.alternateBackup : item.backup;
  const direct = item.direct - Number(item.directIds.includes(absentId));
  return { ...item, backup, direct, coverage: coverageFor(item.docs, direct),
    singlePoint: Boolean(item.ownerId && !direct && !item.done) };
}

export function analyzeContinuity(snapshot) {
  const ix = indexEdges(snapshot.edges);
  const raw = new Map(snapshot.issues.map(item => [item.key, item]));
  const people = new Map(snapshot.people.map(person => [person.id, person]));
  const pages = new Map(snapshot.pages.map(page => [page.id, page]));
  const load = new Map();
  const evidence = new Map();
  for (const issue of snapshot.issues) {
    evidence.set(issue.key, signals(issue, ix, raw));
    if (!issue.done && issue.ownerId) load.set(issue.ownerId, (load.get(issue.ownerId) || 0) + 1);
  }

  function openKeys(set) {
    return [...(set || [])].filter(key => raw.has(key) && !raw.get(key).done).sort();
  }

  const issues = snapshot.issues.map(item => {
    const candidates = rankBackups(item.ownerId, [item], snapshot.people, evidence, load);
    const directIds = candidates.filter(candidate => candidate.overlap > 0).map(person => person.id);
    const direct = directIds.length;
    const docs = [...(ix.docs.get(item.key) || [])].sort();
    const authors = evidence.get(item.key).pages;
    const soleAuthorId = authors.size === 1 && docs.every(id => pages.get(id)?.authorId)
      ? [...authors][0] : null;
    const blocks = openKeys(ix.blocks.get(item.key));
    const weight = item.high || blocks.length ? 3 : 1;
    const coverage = coverageFor(docs, direct);
    return {
      ...item, weight, coverage, blocks, blockedBy: openKeys(ix.blockedBy.get(item.key)),
      related: openKeys(ix.neighbors.get(item.key)), docs, soleAuthorId,
      docStatus: docs.length ? "linked" : item.docsChecked ? "missing" : "unknown",
      singlePoint: !item.done && Boolean(item.ownerId) && !direct,
      backup: candidates[0] || null, alternateBackup: candidates[1] || null, direct, directIds,
    };
  }).sort(byImpact);
  const active = issues.filter(item => !item.done);
  const byKey = new Map(issues.map(item => [item.key, item]));
  const sum = (array, get) => array.reduce((total, item) => total + get(item), 0);
  const totalWeight = sum(active, item => item.weight);
  const unassigned = active.filter(item => !item.ownerId);
  const unassignedWeight = sum(unassigned, item => item.weight);
  const owners = [...load.entries()].map(([id, count]) => {
    const work = active.filter(item => item.ownerId === id);
    const keysWhere = predicate => work.filter(predicate).map(item => item.key);
    const exposure = sum(work, item => item.weight * (100 - item.coverage) / 100);
    const orphaned = work.map(item => item.key);
    const affected = downstream(work, byKey);
    const downstreamWithoutBackup = affected.filter(key => !duringAbsence(byKey.get(key), id).direct);
    const backups = rankBackups(id, work, snapshot.people, evidence, load).slice(0, 3);
    return {
      id, name: people.get(id).name, count, share: Math.round(count * 100 / active.length),
      exposure, orphaned, downstream: affected, critical: keysWhere(item => item.high),
      blockers: keysWhere(item => item.blocks.length), criticalBlockers: keysWhere(item => item.high && item.blocks.length),
      singlePoints: keysWhere(item => item.singlePoint), downstreamWithoutBackup,
      undocumented: keysWhere(item => item.docStatus === "missing"),
      unchecked: keysWhere(item => item.docStatus === "unknown"),
      soleAuthored: keysWhere(item => item.soleAuthorId === id),
      backups, backup: backups[0] || null,
    };
  }).sort((a, b) => b.exposure - a.exposure || b.count - a.count || byName(a, b));
  const worst = owners[0]?.exposure || 0;
  const score = totalWeight ? Math.round(100 * (totalWeight - unassignedWeight - worst) / totalWeight) : null;
  return {
    ...snapshot, issues, owners,
    summary: {
      score, active: active.length, unassigned: unassigned.map(item => item.key), totalWeight, unassignedWeight,
      worstExposure: worst, singlePoints: active.filter(item => item.singlePoint).length,
      critical: active.filter(item => item.high).length,
      documented: active.filter(item => item.docs.length).length,
      missing: active.filter(item => item.docStatus === "missing").length,
      unchecked: active.filter(item => item.docStatus === "unknown").length,
    },
  };
}

export function simulateAbsence(report, assignee) {
  const input = typeof assignee === "string" ? assignee.trim() : "";
  if (!input) throw new Error("Provide an assignee name or account ID.");
  const exact = report.owners.find(owner => owner.id === input);
  if (exact) return exact;
  const matches = report.owners.filter(owner => owner.name.toLowerCase() === input.toLowerCase());
  if (!matches.length) throw new Error("No active owner matches that assignee in the current scan.");
  if (matches.length > 1) throw new Error("Multiple owners have that name. Specify an Atlassian account ID.");
  return matches[0];
}

export function knowledgeSilos(report) {
  const high = report.issues.filter(item => item.high && !item.done);
  const name = id => report.people.find(person => person.id === id)?.name || null;
  return {
    silos: high.filter(item => item.docStatus === "missing" || item.soleAuthorId).map(item => ({
      key: item.key, priority: item.priority, ownerId: item.ownerId, owner: name(item.ownerId),
      reason: item.soleAuthorId ? "One observed page author" : "No linked page found",
      authorId: item.soleAuthorId, author: name(item.soleAuthorId), pageIds: item.docs, partial: !item.docsChecked,
    })),
    unchecked: high.filter(item => item.docStatus === "unknown").map(item => item.key),
  };
}
