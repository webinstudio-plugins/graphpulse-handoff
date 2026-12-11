import { issueNode, pageNode, personNode } from "./graph.js";
import { chunks, pool, within } from "./limits.js";

export const PROBE = "query webin_teamworkSchemaProbe { __typename }";

// The only interpolated values are catalog entries and numeric aliases. All ARIs
// travel in GraphQL variables. Isolate each preview field in its own operation.
const CATALOG = {
  assigned: ["webin_userAssignedWork", "atlassianUserAssignedJiraWorkItems", "userId", "", "JiraWorkItem", "id"],
  updated: ["webin_sharedWork", "atlassianUserWorkItems", "userId", ', roles: [UPDATED], since: "P90D"', "JiraWorkItem", "id"],
  blocks: ["webin_linkedContext", "jiraWorkItemHierarchy", "id", ", kinds: [BLOCKS]", "JiraWorkItem", "id"],
  linked: ["webin_relatedWork", "jiraWorkItemHierarchy", "id", ", kinds: [LINKED, PARENT, CHILD]", "JiraWorkItem", "id"],
  authors: ["webin_pageContributors", "confluencePageContributors", "id", "", "AtlassianUser", "id accountId name"],
};

export function validQueryName(query) {
  // Require exactly one named query. The generated documents use no fragments
  // outside the operation. Parsing / validating each document is also tested.
  const text = String(query).trim();
  if (!/^query\s+[A-Za-z][A-Za-z0-9]{2,}_[A-Za-z][A-Za-z0-9]{3,}\s*(?:\([^{}]*\)\s*)?\{\s*\S/.test(text)) return false;
  let depth = 0;
  for (let i = text.indexOf("{"); i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return i === text.length - 1 && text[i - 1] !== "{";
  }
  return false;
}

export function makeQuery(kind, count) {
  if (!Object.hasOwn(CATALOG, kind) || !Number.isInteger(count) || count < 1 || count > 5) {
    throw new Error("Invalid traversal batch");
  }
  const [name, field, arg, filter, type, fields] = CATALOG[kind];
  const indices = Array.from({ length: count }, (_, i) => i);
  const args = indices.map(i => `$id${i}: ID!`).join(", ");
  const selections = indices.map(i => `
    n${i}: ${field}(${arg}: $id${i}${filter}, first: 25) {
      edges { node { ... on ${type} { ${fields} } } }
      pageInfo { hasNextPage }
    }`).join("\n");
  return `query ${name}(${args}) {${selections}\n}`;
}

function requestId(response, body) {
  const header = name => response?.headers?.get?.(name);
  const identifier = ext => ext?.gateway?.request_id || ext?.gateway?.requestId || ext?.requestId || ext?.request_id;
  const id = identifier(body?.extensions) || identifier(body?.errors?.[0]?.extensions)
    || header("x-request-id") || header("x-arequestid") || header("atl-traceid") || header("x-trace-id");
  return typeof id === "string" ? id.slice(0, 160) : null;
}

export async function requestGraph(api, query, variables = {}, deadline = Date.now() + 4000) {
  if (!validQueryName(query)) throw new Error("Expected a named company_operation query.");
  try {
    return await within(deadline, async () => {
      const response = await api.asUser().requestTeamworkGraph(query, variables);
      // Forge backend returns Response. Accept an already-parsed GraphQL envelope
      // as well, keeping usable data beside field-level errors.
      const body = typeof response?.json === "function" ? await response.json().catch(() => null) : response;
      const data = response?.ok === false ? null : body?.data;
      return {
        data: data || null, requestId: requestId(response, body),
        error: !data || Boolean(body?.errors?.length), status: response?.status || null,
      };
    });
  } catch {
    // Never return raw GraphQL error strings, variables or permission details to clients.
    return { data: null, requestId: null, error: true, status: null };
  }
}

function attach(graph, issueIds, cloudId, kind, subject, node) {
  if (kind === "authors") {
    const id = node.accountId || node.id?.match(/^ari:cloud:identity::user\/(.+)$/)?.[1];
    if (!id) return false;
    const user = graph.person({ accountId: id, name: node.name });
    graph.connect("writes", personNode(user), pageNode(subject), "twg");
    return true;
  }
  // Same numeric issue IDs can exist on different Jira sites. Never join on
  // a bare number, key or title from an unscoped user traversal.
  const match = /^ari:cloud:jira:([^:]+):issue\/(\d+)$/.exec(node.id);
  if (!match || match[1] !== cloudId) return false;
  const issue = issueIds.get(match[2]);
  if (!issue) return false;
  if (kind === "assigned") {
    // Jira is authoritative if the search index and the graph disagree.
    if (issue.ownerId !== subject) return false;
    graph.connect("owns", personNode(subject), issueNode(issue.key), "twg");
  } else if (kind === "updated") {
    if (issue.ownerId === subject) return false;
    graph.connect("contributes", personNode(subject), issueNode(issue.key), "twg");
  } else {
    graph.connect(kind === "blocks" ? "blocks" : "relates", issueNode(subject), issueNode(issue.key), "twg");
  }
  return true;
}

export function teamworkSession(api, graph, cloudId, deadline) {
  const reports = [];
  const issueIds = new Map([...graph.issues.values()].map(issue => [issue.id, issue]));
  const aris = {
    user: id => `ari:cloud:identity::user/${id}`,
    issue: issue => `ari:cloud:jira:${cloudId}:issue/${issue.id}`,
    page: page => `ari:cloud:confluence:${cloudId}:page/${page.id}`,
  };

  async function probe() {
    const response = await requestGraph(api, PROBE, {}, deadline);
    const valid = Boolean(response.data?.__typename);
    reports.push({ kind: "probe", valid, error: response.error || !valid, id: response.requestId });
  }

  async function runBatch({ kind, subjects }) {
    const variables = Object.fromEntries(subjects.map(({ ari }, i) => [`id${i}`, ari]));
    const response = await requestGraph(api, makeQuery(kind, subjects.length), variables, deadline);
    let valid = false;
    let error = response.error;
    let capped = false;
    subjects.forEach(({ key }, i) => {
      const connection = response.data?.[`n${i}`];
      if (!Array.isArray(connection?.edges)) {
        error = true;
        return;
      }
      valid = true;
      capped ||= Boolean(connection.pageInfo?.hasNextPage);
      for (const edge of connection.edges) {
        if (typeof edge?.node?.id !== "string" || !edge.node.id) {
          error = true;
          continue;
        }
        attach(graph, issueIds, cloudId, kind, key, edge.node);
      }
    });
    reports.push({ kind, valid, error, capped, id: response.requestId, http: response.status });
  }

  function batches(kinds, subjects) {
    return chunks(subjects, 5).flatMap(group => kinds.map(kind => ({ kind, subjects: group })));
  }

  async function work() {
    if (!cloudId) return;
    const issues = [...graph.issues.values()].filter(issue => /^\d+$/.test(issue.id));
    const people = [...new Set(issues.map(issue => issue.ownerId).filter(Boolean))];
    const owners = people.map(key => ({ key, ari: aris.user(key) }));
    const items = issues.map(issue => ({ key: issue.key, ari: aris.issue(issue) }));
    await pool([...batches(["assigned", "updated"], owners), ...batches(["blocks", "linked"], items)], 4, runBatch);
  }

  async function pages() {
    if (!cloudId) return;
    const docs = [...graph.pages.values()].map(page => ({ key: page.id, ari: aris.page(page) }));
    await pool(batches(["authors"], docs), 3, runBatch);
  }

  function status({ graphNodes, graphEdges, twgNodes, twgEdges }) {
    const calls = reports.filter(report => report.kind !== "probe");
    const readable = calls.some(report => report.valid);
    const twgAvailable = reports.some(report => report.valid);
    const failed = [...new Set(reports.filter(report => report.error).map(report => report.kind))].sort();
    const limited = [...new Set(calls.filter(report => report.capped).map(report => report.kind))].sort();
    const twgMode = !twgAvailable ? "unavailable"
      : !readable ? "probe-only"
      : !twgEdges ? "empty"
      : failed.length ? "partial" : "live";
    return {
      twgAvailable, twgMode, twgRequestId: calls.find(r => r.valid && r.id)?.id || reports.find(r => r.id)?.id || null,
      graphNodes, graphEdges, twgNodes, twgEdges, failed, limited,
      traversals: calls.length, successful: calls.filter(r => r.valid).length,
      missingSite: !cloudId,
    };
  }

  return { probe, work, pages, status };
}
