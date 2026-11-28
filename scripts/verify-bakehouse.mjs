import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({ stdin: { resolveDir: root, contents: 'export * from "./lib/demo/bakehouse"; export * from "./lib/demo/brightpath-client";' },
  bundle: true, write: false, format: "esm", platform: "node" });
const { startBrightPathRehearsal, endBrightPathRehearsal, rehearsalFetch, BAKEHOUSE_COMPANY_RULE, suggestWalkInReserve, allocateRushOrder } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const tab = new Map();
const storage = { getItem: k => tab.get(k) ?? null, setItem: (k,v) => tab.set(k,v), removeItem: k => tab.delete(k) };
globalThis.window = { sessionStorage: storage, location: { origin: "http://localhost" } };
globalThis.sessionStorage = storage;
globalThis.fetch = () => { throw new Error("Unexpected request from order sandbox"); };
async function req(path, method = "GET", body, code = 200) {
  const res = await rehearsalFetch("/api/" + path, { method, body: JSON.stringify(body) });
  const data = await res.json();
  assert.equal(res.status, code, data.error || path);
  return data;
}
assert.equal(suggestWalkInReserve({ rules: "Keep ten boxes back for walk-ins." }), 10);
assert.equal(suggestWalkInReserve({ rules: "Actually, hold twenty for walk-ins." }), 20);
assert.equal(suggestWalkInReserve({ rules: "Hold five boxes for walk-ins. Keep ten boxes for walk-ins." }), null);
assert.equal(suggestWalkInReserve({ rules: "Reserve some for walk-ins." }), null);
assert.equal(suggestWalkInReserve({ rules: "Hold 2.5 boxes for walk-ins." }), null);
assert.equal(suggestWalkInReserve({ rules: "Hold 8–10 boxes for walk-ins." }), null);
startBrightPathRehearsal("bakehouse");
await req("planner/context", "GET", undefined, 409);
await req("onboarding/live/draft", "PATCH", { baseRevision: 0, changes: { company_name: "Sunrise Bakehouse", repetitive_task: "Triage rush orders",
  workflow_steps: "Read the order and check the board and ledger.", human_decisions: BAKEHOUSE_COMPANY_RULE } });
for (const action of ["prepare","approve"]) await req("onboarding/live/report", "POST", { action, revision: 1 });
const { plan, agents } = await req("planner/context");
const custom = agents.find(a => a.agent_type === "custom");
assert.equal(custom.agent_key, "rush-order-coordinator");
assert.equal(custom.config.companyApprovalRule, BAKEHOUSE_COMPANY_RULE);
const base = "planner/agent/" + custom.id;
const {sessionId, questions} = await req(base + "/design-call/start","POST",{});
for (const q of questions) await req(base + "/design-call/turn", "POST", { sessionId, questionId: q.id, answer: q.demoAnswer, source: "voice" });
const { agent } = await req(base + "/design-call/clarify", "POST", { sessionId });
assert.equal(suggestWalkInReserve(agent.config.spec), 10);
await req(base + "/configure", "POST", { spec: agent.config.spec }, 422);
await req("planner/" + plan.id + "/approve", "POST", {}, 409);
await req(base + "/configure", "POST", {spec: agent.config.spec, orderPolicy: { walkInReserve: 20, ownerApprovesSplit: true }});
await req("planner/" + plan.id + "/approve", "POST", {});
const approved = (await req("planner/context")).agents.find(a => a.id === custom.id);
assert.equal(approved.config.orderPolicy.walkInReserve, 20);
assert.deepEqual(allocateRushOrder(150,60,10,120,60), {first:80, second:40, missing:0, free:80});
assert.deepEqual(allocateRushOrder(150,60,approved.config.orderPolicy.walkInReserve,120,60), {first:70, second:50, missing:0, free:70});
assert.deepEqual(allocateRushOrder(150,60,10,170,60), {first:80, second:60, missing:30, free:80});
assert.deepEqual(allocateRushOrder(150,60,10,40,60), {first:40, second:0, missing:0, free:80});
endBrightPathRehearsal();
assert.equal(tab.size, 0);
console.log("Verified bakery report handoff, six interview turns, explicit reserve and plan approval, both delivery batches, capacity shortfall and early orders.");
