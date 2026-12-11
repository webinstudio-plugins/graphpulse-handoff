// Keep identity, direction and provenance separate. One fact can have several sources.
export const personNode = id => `p/${id}`;
export const issueNode = key => `i/${key}`;
export const pageNode = id => `d/${id}`;
export const valueOf = node => node.slice(2);

export function isHighPriority(name = "") {
  return /^(blocker|critical|highest|high|urgent|major|p[01]|sev[01]|긴급|가장 높음|높음)(?:$|\s|[-:])/i.test(name.trim());
}

export class WorkGraph {
  issues = new Map();
  people = new Map();
  jiraUsers = new Set();
  pages = new Map();
  edges = new Map();

  person(user, fromJira = false) {
    if (!user?.accountId) return null;
    const id = String(user.accountId);
    const prior = this.people.get(id);
    const knownJiraUser = this.jiraUsers.has(id);
    if (fromJira) this.jiraUsers.add(id);
    // Only users observed in Jira can be proposed as reviewers. A page contributor
    // can still be useful evidence without having access to the project.
    const eligible = fromJira
      ? (!knownJiraUser || prior.eligible) && user.active !== false && (!user.accountType || user.accountType === "atlassian")
      : prior?.eligible ?? false;
    this.people.set(id, {
      id, name: String(user.displayName || prior?.name || user.name || "Atlassian user").slice(0, 120),
      eligible,
    });
    return id;
  }

  connect(kind, from, to, source) {
    if (!from || !to || from === to) return;
    if (kind === "relates" && from > to) [from, to] = [to, from];
    const key = JSON.stringify([kind, from, to]);
    const edge = this.edges.get(key) || { kind, from, to, sources: [] };
    if (!edge.sources.includes(source)) edge.sources.push(source);
    this.edges.set(key, edge);
  }

  addIssue(raw) {
    const { key, fields = {} } = raw;
    if (!key || this.issues.has(key)) return;
    const ownerId = this.person(fields.assignee, true);
    this.issues.set(key, {
      id: String(raw.id || ""), key,
      summary: String(fields.summary || key).slice(0, 300),
      status: fields.status?.name || "Unknown",
      done: fields.status?.statusCategory?.key === "done",
      priority: fields.priority?.name || "Unspecified",
      high: isHighPriority(fields.priority?.name),
      ownerId, docsChecked: false,
    });
    if (ownerId) this.connect("owns", personNode(ownerId), issueNode(key), "jira");
    for (const user of [fields.reporter, fields.creator]) {
      const id = this.person(user, true);
      if (id && id !== ownerId) this.connect("contributes", personNode(id), issueNode(key), "jira");
    }
  }

  addLinks(raw) {
    for (const link of raw.fields?.issuelinks || []) {
      const other = link.outwardIssue || link.inwardIssue;
      if (!this.issues.has(other?.key)) continue;
      const forward = link.outwardIssue ? [raw.key, other.key] : [other.key, raw.key];
      const blocks = /^blocks?$/i.test(link.type?.name) || /^blocks?$/i.test(link.type?.outward);
      this.connect(blocks ? "blocks" : "relates", ...forward.map(issueNode), "jira");
    }
    const parent = raw.fields?.parent?.key;
    if (this.issues.has(parent)) this.connect("relates", issueNode(raw.key), issueNode(parent), "jira");
  }

  addPage({ id, title, author, editor }, keys, source) {
    id = String(id);
    if (!/^\d+$/.test(id) || !keys.length) return;
    const authorId = this.person(author);
    const editorId = this.person(editor);
    const prior = this.pages.get(id);
    this.pages.set(id, {
      id, title: String(title || prior?.title || `Page ${id}`).slice(0, 240),
      authorId: authorId || prior?.authorId || null,
    });
    for (const who of [authorId, editorId]) {
      if (who) this.connect("writes", personNode(who), pageNode(id), "cql");
    }
    for (const key of keys) {
      if (this.issues.has(key)) this.connect("documents", issueNode(key), pageNode(id), source);
    }
  }

  snapshot() {
    const edges = [...this.edges.values()].map(edge => ({ ...edge, sources: edge.sources.toSorted() }));
    const twg = edges.filter(edge => edge.sources.includes("twg"));
    return {
      issues: [...this.issues.values()], people: [...this.people.values()], pages: [...this.pages.values()],
      edges, graphNodes: this.issues.size + this.people.size + this.pages.size, graphEdges: edges.length,
      twgNodes: new Set(twg.flatMap(edge => [edge.from, edge.to])).size, twgEdges: twg.length,
    };
  }
}
