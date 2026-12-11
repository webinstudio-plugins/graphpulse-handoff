import { WorkGraph } from "./graph.js";
import { chunks, ISSUE_LIMIT, PAGE_LIMIT, pool, within } from "./limits.js";
import { teamworkSession } from "./teamwork-graph.js";

const FIELDS = ["project", "summary", "status", "assignee", "creator", "reporter", "priority", "issuelinks", "parent"];
const JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };
const PROJECT = /^[A-Z][A-Z0-9_]{0,49}$/;
const ISSUE = /^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,15}$/;

export function validateKey(value, type = "project") {
  const key = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(type === "issue" ? ISSUE : PROJECT).test(key)) {
    throw new Error(type === "issue" ? "Provide a Jira issue key such as OPS-42." : "Provide a Jira project key such as OPS.");
  }
  return key;
}

export function siteId(context = {}, installation) {
  const ari = String(context.installContext || "");
  return context.cloudId || ari.match(/^ari:cloud:(?:jira|confluence):([^:]+):/)?.[1]
    || (context.installation || installation)?.contexts?.find(c => c.cloudId)?.cloudId || null;
}

async function requiredJira(call, deadline, message) {
  try {
    return await within(deadline, async () => {
      const res = await call();
      if (!res.ok) throw new Error();
      return res.json();
    }, 6500);
  } catch (error) {
    if (error?.name === "NEEDS_AUTHENTICATION_ERR") throw error;
    throw new Error(message);
  }
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}

// Match only page identifiers on this Jira site's Confluence host. No request
// is made to any URL supplied by a link, even if it looks like an Atlassian URL.
export function remotePageId(link, origin) {
  try {
    const url = new URL(link.object.url, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/wiki/")) return null;
    const id = url.pathname.match(/\/pages\/(\d+)(?:\/|$)/)?.[1] || url.searchParams.get("pageId");
    return /^\d+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function pageMentions(page, keys) {
  // CQL tokenizes hyphens. Verify a complete key against the returned content
  // so OPS-1 can never be inferred from a hit on OPS-10 or another search term.
  const text = `${page.title || ""}\n${page.body?.storage?.value || ""}`.toUpperCase();
  const mentions = new Set(text.match(/\b[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,15}\b/g) || []);
  return keys.filter(key => mentions.has(key));
}

async function readDocuments(api, route, graph, origin, deadline) {
  const issues = [...graph.issues.values()];
  const remote = new Map();
  let limited = false;
  let confluenceChecks = 0;
  let remoteChecks = 0;
  let confluenceDenied = false;
  let rateLimited = false;

  await pool(issues, 6, async issue => {
    if (rateLimited) return;
    try {
      // Reserve time for CQL even if Jira remote links are slow.
      const result = await within(deadline - 5200, async () => {
        const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/remotelink`);
        if (res.status === 429) rateLimited = true;
        if (!res.ok) throw new Error();
        return res.json();
      }, 2400);
      if (!Array.isArray(result)) return;
      const ids = result.map(link => remotePageId(link, origin)).filter(Boolean);
      if (ids.length > 8) limited = true;
      remote.set(issue.key, { ids: ids.slice(0, 8), complete: ids.length <= 8 && (Boolean(origin) || !result.length) });
      remoteChecks++;
    } catch { /* Partial results are explicit in docsChecked and graphStatus. */ }
  });

  // Small OR batches and page caps bound both expanded body size and request count.
  const groups = chunks(issues, 8);
  const searches = await pool(groups, 3, async group => {
    const ids = [...new Set(group.flatMap(issue => remote.get(issue.key)?.ids || []))];
    const terms = group.map(({ key }) => `text ~ "\\"${key}\\""`);
    if (ids.length) terms.unshift(`id IN (${ids.join(",")})`);
    const cql = `type = page AND (${terms.join(" OR ")}) ORDER BY lastmodified DESC`;
    const expand = "history,version,body.storage";
    try {
      const data = await within(deadline, async () => {
        const res = await api.asUser().requestConfluence(
          route`/wiki/rest/api/content/search?cql=${cql}&limit=12&expand=${expand}`,
          { headers: { Accept: "application/json" } },
        );
        if (!res.ok) {
          if ([401, 403].includes(res.status)) confluenceDenied = true;
          throw new Error();
        }
        return res.json();
      });
      if (!Array.isArray(data.results)) return null;
      const keys = group.map(issue => issue.key);
      const pages = data.results.flatMap(page => {
        if (!page?.id || (page.type && page.type !== "page")) return [];
        const id = String(page.id);
        const links = keys.filter(key => remote.get(key)?.ids.includes(id));
        const mentions = pageMentions(page, keys);
        return [{ id, title: page.title, author: page.history?.createdBy, editor: page.version?.by, links, mentions }];
      });
      // Drop page bodies here. Only relationship evidence and display metadata survive.
      return {
        pages, more: Boolean(data._links?.next || data.nextCursor),
        unknown: data.results.some(page => typeof page?.body?.storage?.value !== "string"),
      };
    } catch {
      return null;
    }
  });

  searches.forEach((result, i) => {
    if (!result) return;
    confluenceChecks++;
    if (result.more) limited = true;
    let overflow = false;
    for (const page of result.pages) {
      if (graph.pages.size >= PAGE_LIMIT && !graph.pages.has(page.id)) {
        overflow = limited = true;
        continue;
      }
      if (page.links.length) graph.addPage(page, page.links, "jira");
      if (page.mentions.length) graph.addPage(page, page.mentions, "cql");
    }
    for (const issue of groups[i]) {
      const refs = remote.get(issue.key);
      const missing = refs?.ids.some(id => !graph.pages.has(id));
      issue.docsChecked = Boolean(refs?.complete && !result.more && !overflow && !result.unknown && !missing);
    }
  });
  return {
    confluence: !issues.length ? "idle" : confluenceDenied && !confluenceChecks ? "denied"
      : !confluenceChecks ? "unavailable" : issues.every(i => i.docsChecked) ? "checked" : "partial",
    remoteChecks, confluenceChecks, docsLimited: limited, rateLimited,
  };
}

// A page editor may never have owned an issue in the scan. Only promote such
// a contributor if Jira confirms an active, assignable human account. Never
// enumerate the site's users or include a project outsider on a guess.
async function confirmContributors(api, route, project, graph, deadline) {
  const counts = new Map();
  for (const edge of graph.edges.values()) {
    if (edge.kind !== "writes") continue;
    const id = edge.from.slice(2);
    if (!graph.jiraUsers.has(id)) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const ids = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  let incomplete = ids.length > 5;
  await pool(ids.slice(0, 5), 3, async id => {
    try {
      const users = await within(deadline, async () => {
        const res = await api.asUser().requestJira(
          route`/rest/api/3/user/assignable/search?project=${project}&accountId=${id}&maxResults=1`,
        );
        if (!res.ok) throw new Error();
        return res.json();
      }, 1500);
      const person = users.find(user => user.accountId === id && user.active === true && user.accountType === "atlassian");
      if (person) graph.person(person, true);
    } catch {
      incomplete = true;
    }
  });
  return incomplete;
}

export function atlassianReader({ api, route, installation = () => undefined }) {
  async function read({ projectKey, issueKey, context = {} }) {
    const deadline = Date.now() + 16500;
    const graph = new WorkGraph();
    let focus;
    if (issueKey !== undefined) {
      issueKey = validateKey(issueKey, "issue");
      focus = await requiredJira(
        () => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${FIELDS.join(",")}`),
        deadline, "Could not read this issue. Check Jira access and try again.",
      );
      if (!ISSUE.test(focus?.key) || !focus?.fields?.project?.key) throw new Error("Jira returned an incomplete issue.");
      projectKey = focus.fields.project.key;
    }
    projectKey = validateKey(projectKey);
    const jql = `project = "${projectKey}" AND statusCategory != Done ORDER BY priority DESC, updated DESC, key ASC`;
    const byKey = new Map();
    if (focus) byKey.set(focus.key, focus);
    let truncated = false;
    let searchFailed = false;
    let nextPageToken;
    for (let page = 0; page < 3; page++) {
      let response;
      try {
        response = await requiredJira(
          () => api.asUser().requestJira(route`/rest/api/3/search/jql`, {
            method: "POST", headers: JSON_HEADERS,
            body: JSON.stringify({ jql, fields: FIELDS, maxResults: ISSUE_LIMIT + 1, nextPageToken }),
          }),
          deadline, "Could not read active work. Check your project key and Jira access, then retry.",
        );
        if (!Array.isArray(response?.issues)) throw new Error("Jira returned an incomplete search response.");
      } catch (error) {
        if (!byKey.size || error?.name === "NEEDS_AUTHENTICATION_ERR") throw error;
        searchFailed = true;
        break;
      }
      for (const item of response.issues) {
        if (!ISSUE.test(item?.key) || !item.key.startsWith(`${projectKey}-`) || byKey.has(item.key)
          || item.fields?.status?.statusCategory?.key === "done") continue;
        if (byKey.size >= ISSUE_LIMIT) { truncated = true; break; }
        byKey.set(item.key, item);
      }
      nextPageToken = response.nextPageToken;
      if (!nextPageToken || truncated || byKey.size >= ISSUE_LIMIT) break;
    }
    truncated ||= Boolean(nextPageToken);
    const issues = [...byKey.values()];
    for (const item of issues) graph.addIssue(item);
    for (const item of issues) graph.addLinks(item);

    const cloudId = siteId(context) || siteId({}, installation());
    const origin = originOf(context.siteUrl) || originOf(issues[0]?.self);
    const twg = teamworkSession(api, graph, cloudId, deadline);
    const [docStatus] = await Promise.all([
      readDocuments(api, route, graph, origin, deadline).then(async status => {
        await twg.pages();
        return status;
      }),
      twg.probe(), twg.work(),
    ]);
    const candidatesLimited = docStatus.rateLimited || await confirmContributors(api, route, projectKey, graph, deadline);
    const snapshot = graph.snapshot();
    return {
      projectKey, focusKey: focus?.key || null, capturedAt: new Date().toISOString(),
      issues: snapshot.issues, people: snapshot.people, pages: snapshot.pages, edges: snapshot.edges,
      graphStatus: { ...twg.status(snapshot), ...docStatus, truncated, searchFailed, candidatesLimited, issueLimit: ISSUE_LIMIT },
    };
  }

  async function postComment(key, adf) {
    const issueKey = validateKey(key, "issue");
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ body: adf }),
    });
    if (!res.ok) throw new Error(`Jira rejected the comment (HTTP ${res.status}).`);
    return (await res.json().catch(() => ({}))).id || null;
  }
  return { read, postComment };
}
