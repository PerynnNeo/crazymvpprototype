import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({ stdin: { resolveDir: root, contents: 'export { POST } from "./app/api/demo/harborline/runtime/route";' },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const compiled = { exports: {} };
new Function("module", "require", bundle.outputFiles[0].text)(compiled, createRequire(import.meta.url));
const journal = [];
const approvedAt = new Date().toISOString();
async function exercise(path, method = "GET", body, keep = false, status = 200) {
  const request = { path: "/api/runtime/" + path, method, body };
  const response = await compiled.exports.POST(new Request("http://localhost/api/demo/harborline/runtime", {
    method: "POST", body: JSON.stringify({ approvedAt, missingTicket: "ask_site_manager", journal, request }),
  }));
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  if (keep) journal.push(request);
  return result;
}

function independent(plan, history, request) {
  return compiled.exports.POST(new Request("http://localhost/api/demo/harborline/runtime", {
    method: "POST", body: JSON.stringify({ approvedAt, missingTicket: plan, journal: history, request }),
  }));
}

assert.equal((await exercise("build", "POST", {}, true)).built, 2);
await exercise("activation", "POST", { activatedBy: "Leah" }, false, 409);
const single = await exercise("sandbox", "POST", { scenarioId: "harborline-friday" });
assert.equal(single.result.passed, true, JSON.stringify(single.result.failures));
assert.equal(single.result.finalStatus, "awaiting_approval");
assert.equal(single.result.operationsCalled.includes("gmail.messages.send"), false);
const missingCase = { path: "/api/runtime/sandbox", method: "POST", body: { scenarioId: "harborline-missing" } };
const [toLeah, toManager] = await Promise.all([
  independent("ask_leah", journal, missingCase), independent("ask_site_manager", journal, missingCase),
]);
assert.match(JSON.stringify((await toLeah.json()).result.events), /Request the document from Leah/);
assert.match(JSON.stringify((await toManager.json()).result.events), /Request the document from the building manager/);
const suite = await exercise("sandbox", "POST", { stress: true }, true);
assert.equal(suite.ready, true, JSON.stringify({ blockers: suite.blockers, results: suite.results.filter(r => !r.passed), stress: suite.stress?.cases.filter(c => !c.passed) }));
assert.equal(suite.passed, 5);
assert.ok(suite.stress.total > 0);
const deployment = await exercise("activation", "POST", { activatedBy: "Leah" }, true);
assert.equal(deployment.outcome, "activated");
assert.equal(deployment.agents.length, 2);
const before = await exercise("run");
assert.deepEqual(before.runs.map(r => r.status).sort(), ["awaiting_approval", "completed", "completed"]);
const [pending] = (await exercise("approvals")).pending;
assert.ok(pending && JSON.stringify(pending).includes("INV-2048"));
const agentId = "invoice-intake";
await exercise("agents", "POST", { action: "pause", agentId, by: "Leah" }, true);
assert.ok(JSON.stringify(await exercise("agents")).includes('"paused"'));
await exercise("agents", "POST", { action: "resume", agentId, by: "Leah" }, true);
await exercise("approvals", "POST", { approvalId: pending.approvalId, decision: "approved", decidedBy: "Leah" }, true);
assert.equal((await exercise("approvals")).pending.length, 0);
assert.deepEqual((await exercise("run")).runs.map(r => r.status), ["completed", "completed", "completed"]);
const cold = await independent("ask_leah", [], { path: "/api/runtime/run", method: "GET" });
assert.deepEqual((await cold.json()).runs, []);
const read = { path: "/api/runtime/agents", method: "GET" };
const fullJournal = [...journal];
const repeatSuite = { path: "/api/runtime/sandbox", method: "POST", body: { stress: true } };
while (fullJournal.length < 96) fullJournal.push(repeatSuite);
assert.equal((await independent("ask_site_manager", fullJournal, read)).status, 200);
assert.equal((await independent("ask_site_manager", fullJournal, repeatSuite)).status, 409);
assert.equal((await independent("ask_site_manager", [], { path: "/api/runtime/scheduler", method: "POST" })).status, 404);
console.log(`2 agent packages built, 5 scenarios and ${suite.stress.passed} stress checks passed, owner activated, agent paused and resumed, approval completed its run.`);
