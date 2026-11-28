// Guard against filming a preconfigured custom agent or losing the owner's edits at handoff.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({ absWorkingDir: root, entryPoints: ["lib/demo/brightpath-client.ts"],
  bundle: true, write: false, format: "esm", platform: "node" });
const source = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { startBrightPathRehearsal, endBrightPathRehearsal, rehearsalFetch } = await import("data:text/javascript;base64," + source);
const tab = new Map();
const storage = { getItem: key => tab.get(key) ?? null, setItem: (key, value) => tab.set(key, value), removeItem: key => tab.delete(key) };
globalThis.window = { sessionStorage: storage, location: { origin: "https://oriant.example" } };
globalThis.sessionStorage = storage;
globalThis.fetch = () => { throw new Error("A rehearsal attempted a live request."); };
async function request(url, method = "GET", body, expectedStatus = 200) {
  const res = await rehearsalFetch("/api/" + url, { method, body: JSON.stringify(body) });
  const result = await res.json();
  assert.equal(res.status, expectedStatus, result.error || url);
  return result;
}

storage.setItem("oriant-demo-journey", "discovery");
startBrightPathRehearsal();
await request("planner/context", "GET", undefined, 409);
const approvalRule = "Sarah approves every customer-facing remedy.";
const {draft} = await request("onboarding/live/draft", "PATCH", { baseRevision: 0, changes: {
  company_name: "BrightPath", repetitive_task: "Review complaints", workflow_steps: "Gather, draft, review", human_decisions: approvalRule,
} });
for (const action of ["prepare", "approve"]) {
  const { report } = await request("onboarding/live/report", "POST", { action, revision: draft.revision });
  assert.deepEqual(report.constraints, [approvalRule]);
}
const { plan, agents, organizationId } = await request("planner/context");
assert.equal(agents.filter(a => a.agent_type === "preset" && a.status === "configured").length, 3);
const agent = agents.find(a => a.agent_type === "custom");
assert.equal(agent.status, "needs_information");
assert.equal(agent.config.companyApprovalRule, approvalRule);
const configUrl = "planner/agent/" + agent.id;
const designUrl = configUrl + "/design-call/";
const approvePlan = "planner/" + plan.id + "/approve";
await request(approvePlan, "POST", {}, 409);
const { questions, sessionId } = await request(designUrl + "start", "POST", {});
assert.equal(questions.length, 6);
for (const q of questions) {
  assert.ok(q.demoAnswer);
  await request(designUrl + "turn", "POST", { questionId: q.id, sessionId, answer: q.demoAnswer });
}
const resumed = await request(designUrl + "start", "POST", {});
assert.equal(Object.keys(resumed.answers).length, 6);
const completed = await request(designUrl + "clarify", "POST", { sessionId });
assert.equal(completed.agent.status, "needs_configuration");
await request(approvePlan, "POST", {}, 409);
const spec = { ...completed.agent.config.spec, success: "A complete case within three hours." };
await request(configUrl + "/configure", "POST", { spec });
await request(approvePlan, "POST", {});
assert.deepEqual((await request("planner/context")).agents.find(a => a.id === agent.id).config.spec, spec);
const connections = "integrations/" + organizationId;
assert.equal((await request(connections)).tools.find(t => t.toolKey === "gmail").status, "not_connected");
await request(connections + "/gmail/connect", "POST", {});
assert.ok((await request(connections)).tools.every(t => t.status === "connected"));
endBrightPathRehearsal();
assert.deepEqual([...tab], [["oriant-demo-journey", "discovery"]]);
console.log("Verified the report handoff, six custom design answers, both approvals, saved edits, sample connections and rehearsal isolation.");
