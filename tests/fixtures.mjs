// Tests only. Neither Custom UI entry point imports this module.
import { WorkGraph, issueNode, personNode, pageNode } from "../src/graph.js";
import { analyzeContinuity } from "../src/engine.js";
import { revision } from "../src/storage.js";

export const user = (id, name = id, extra = {}) => ({ accountId: id, displayName: name, active: true, ...extra });
export const ada = user("a", "Ada Park");
export const ben = user("b", "Ben Kim");
export const cy = user("c", "Cy Chen");
export const dee = user("d", "Dee Singh");

export function issue(n, assignee, fields = {}) {
  return {
    key: `OPS-${n}`, id: String(1000 + n), self: `https://unit.atlassian.net/rest/api/3/issue/${1000 + n}`,
    fields: {
      project: { key: "OPS" }, summary: `Work item ${n}`, priority: { name: "Medium" },
      status: { name: "In progress", statusCategory: { key: "indeterminate" } },
      assignee, reporter: assignee, issuelinks: [], ...fields,
    },
  };
}
export const high = { priority: { name: "High" } };
export const done = { status: { name: "Done", statusCategory: { key: "done" } } };
export const blocks = n => ({ type: { name: "Blocks", outward: "blocks" }, outwardIssue: { key: `OPS-${n}` } });
export function page(id, title, author, value = "", editor = author) {
  return { id: String(id), title, type: "page", body: { storage: { value } },
    history: { createdBy: author }, version: { by: editor } };
}

export function makeGraph(items, docs = []) {
  const graph = new WorkGraph();
  for (const item of items) graph.addIssue(item);
  for (const item of items) graph.addLinks(item);
  for (const item of graph.issues.values()) item.docsChecked = true;
  for (const [id, title, author, keys, editor] of docs) {
    graph.addPage({ id, title, author, editor }, keys, "cql");
  }
  return graph;
}

export function snapshot(graph, focusKey = null) {
  const { issues, people, edges, pages, ...counts } = graph.snapshot();
  return { projectKey: "OPS", focusKey, issues, people, edges, pages, capturedAt: "2026-12-11T11:03:00Z",
    graphStatus: { ...counts, twgAvailable: true, twgRequestId: null,
      twgMode: counts.twgEdges ? "live" : "empty", limited: [], failed: [],
      issueLimit: 40, traversals: 6, successful: 6, confluence: "checked" } };
}

export function scenario(focusKey = null) {
  const graph = makeGraph([
    issue(41, ada, { ...high, summary: "Rotate production signing keys", issuelinks: [blocks(55)] }),
    issue(42, ada, { ...high, summary: "Rehearse database failover" }),
    issue(43, ada, { summary: "Review the deployment checklist", reporter: ben }),
    issue(44, ada, { summary: "Tune paging thresholds" }),
    issue(55, ben, { ...high, summary: "Ship the new billing gateway", issuelinks: [blocks(63)] }),
    issue(56, ben, { summary: "Review checkout retries", reporter: cy }),
    issue(57, ben, { summary: "Verify recovery metrics", reporter: dee }),
    issue(63, cy, { summary: "Release the mobile client", reporter: ben }),
    issue(64, cy, { summary: "Close the SDK migration", reporter: dee }),
    issue(70, dee, { ...high, summary: "Test failover in staging", reporter: ada }),
    issue(71, dee, { summary: "Publish the operations guide", reporter: ben }),
  ], [
    [701, "Key rotation runbook", ben, ["OPS-41", "OPS-55"]],
    [702, "Launch checklist", ada, ["OPS-43"]],
    [703, "Gateway recovery plan", cy, ["OPS-56", "OPS-57"]],
    [704, "Client release spec", dee, ["OPS-63", "OPS-64"]],
    [705, "Disaster recovery playbook", ada, ["OPS-70", "OPS-71"], dee],
  ]);
  for (const item of graph.issues.values()) {
    graph.connect("owns", personNode(item.ownerId), issueNode(item.key), "twg");
  }
  graph.connect("writes", personNode("c"), pageNode("701"), "twg");
  graph.connect("contributes", personNode("b"), issueNode("OPS-71"), "twg");
  graph.connect("blocks", issueNode("OPS-41"), issueNode("OPS-55"), "twg");
  const report = analyzeContinuity(snapshot(graph, focusKey));
  for (const item of [...report.owners, ...report.issues]) item.revision = revision(item);
  return report;
}

export function memoryKvs() {
  const rows = new Map();
  return {
    rows,
    async get(key) { return rows.get(key); },
    async set(key, value, options) {
      if (options?.keyPolicy === "FAIL_IF_EXISTS" && rows.has(key)) throw new Error("conflict");
      rows.set(key, structuredClone(value));
    },
    async delete(key) { rows.delete(key); },
    async batchGet(items) {
      return { successfulKeys: items.filter(item => rows.has(item.key)).map(({ key }) => ({ key, value: rows.get(key) })), failedKeys: [] };
    },
  };
}
