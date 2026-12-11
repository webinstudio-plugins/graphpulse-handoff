import * as ForgeApiPkg from "@forge/api";
import * as ResolverPkg from "@forge/resolver";
import * as ForgeKvsPkg from "@forge/kvs";
import { atlassianReader } from "./atlassian.js";
import { continuityStore } from "./storage.js";
import { asAction, createService } from "./service.js";

const api = ForgeApiPkg?.default?.asUser
  ? ForgeApiPkg.default
  : ForgeApiPkg?.default?.default?.asUser
    ? ForgeApiPkg.default.default
    : ForgeApiPkg;
const Resolver = ResolverPkg?.default?.default || ResolverPkg?.default || ResolverPkg;
const route = ForgeApiPkg?.route || ForgeApiPkg?.default?.route;
const kvs = ForgeKvsPkg?.kvs || ForgeKvsPkg?.default?.kvs || ForgeKvsPkg?.default;
const getAppContext = ForgeApiPkg?.getAppContext || ForgeApiPkg?.default?.getAppContext;

const reader = atlassianReader({ api, route, installation: () => getAppContext?.()?.installation });
const store = continuityStore(kvs);

async function currentActor() {
  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/myself`);
    if (response.ok) return (await response.json()).accountId;
  } catch { /* No write without a verified actor. */ }
  return null;
}

const { ui, actions } = createService({ reader, store, currentActor });
const resolver = new Resolver();
for (const [name, run] of Object.entries(ui)) resolver.define(name, run);

export const handler = resolver.getDefinitions();
export const analyzeBusFactor = asAction(actions.analyzeBusFactor);
export const simulateAbsenceBlast = asAction(actions.simulateAbsenceBlast);
export const findKnowledgeSilos = asAction(actions.findKnowledgeSilos);
export const publishHandoffBrief = asAction(actions.publishHandoffBrief);
