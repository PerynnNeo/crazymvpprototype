import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const {outputFiles} = await build({ stdin: {resolveDir: root, contents:
  'export * from "./lib/demo/harborline"; export * from "./lib/demo/brightpath-client";' },
  bundle: true, write: false, format: "esm", platform: "node" });
const {startBrightPathRehearsal, endBrightPathRehearsal, rehearsalFetch, rehearsalHref, HARBORLINE_AGENT_KEY,
  HARBORLINE_COMPANY, HARBORLINE_COMPANY_RULE, suggestMissingTicketAction} =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const saved = new Map();
const storage = {getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key)};
globalThis.window = {sessionStorage: storage, location: {origin: "http://localhost"}};
globalThis.sessionStorage = storage;
globalThis.fetch = () => {throw new Error("Unexpected operational request from invoice walkthrough");};

async function request(path, method = "GET", body, expected = 200) {
  const response = await rehearsalFetch("/api/" + path, {method, body: JSON.stringify(body)});
  const data = await response.json();
  assert.equal(response.status, expected, data.error ?? path);
  return data;
}
startBrightPathRehearsal("harborline");
assert.equal(rehearsalHref("/app/discovery"), "/app/onboarding?demo=harborline");
await request("planner/context", "GET", undefined, 409);
await request("onboarding/live/draft", "PATCH", {baseRevision: 0, changes: {
  company_name: HARBORLINE_COMPANY, repetitive_task: "Review maintenance bills before Friday.", workflow_steps: "Find the invoice, ticket and payment.",
  human_decisions: HARBORLINE_COMPANY_RULE,
}});
await request("onboarding/live/report", "POST", {action: "prepare", revision: 1});
const {report} = await request("onboarding/live/report", "POST", {action: "approve", revision: 1});
assert.equal(report.approvedBy, "Leah");
const {agents, plan, templates} = await request("planner/context");
assert.deepEqual(agents.map(agent => agent.agent_key), ["invoice-intake", HARBORLINE_AGENT_KEY]);
assert.equal(templates[0].name, "Invoice Intake");
const reviewer = agents.find(agent => agent.agent_type === "custom");
assert.deepEqual(reviewer.required_tools, ["Gmail", "Google Drive", "Finance payment ledger"]);
assert.equal(reviewer.config.companyApprovalRule, HARBORLINE_COMPANY_RULE);
const base = "planner/agent/" + reviewer.id;
const {sessionId, questions} = await request(base + "/design-call/start", "POST");
assert.deepEqual(questions.map(item => item.id), ["objective", "trigger", "inputs", "forbidden", "escalation", "success"]);
await request(base + "/configure", "POST", {spec: {}}, 409);
for (const question of questions) {
  await request(base + "/design-call/turn", "POST", {sessionId, questionId: question.id, answer: question.demoAnswer, source: "voice"});
}
const answered = (await request(base + "/design-call/start", "POST")).answers;
assert.equal(suggestMissingTicketAction(answered), "ask_site_manager");
await request(base + "/design-call/turn", "POST", {sessionId, questionId: "escalation", previousAnswer: answered.escalation,
  answer: "If the ticket is missing, ask me for it.", source: "voice"});
const {agent: draft} = await request(base + "/design-call/clarify", "POST", {sessionId});
assert.equal(draft.config.spec.tools, "Gmail, Google Drive, Finance payment ledger");
assert.equal(suggestMissingTicketAction(draft.config.spec), "ask_leah");
const policy = {requireTicketAndCharge: true, missingTicket: "ask_leah", vendorReply: "leah_approves", payments: "finance_only"};
for (const invalid of [undefined, {...policy, payments: "automatic"}, {...policy, missingTicket: "vendor"}, {...policy, requireTicketAndCharge: false}]) {
  await request(base + "/configure", "POST", {spec: draft.config.spec, invoicePolicy: invalid}, 422);
}
await request("planner/" + plan.id + "/approve", "POST", {}, 409);
await request(base + "/configure", "POST", {spec: draft.config.spec, invoicePolicy: policy});
await request("planner/" + plan.id + "/approve", "POST", {});
for (const stage of ["integrations", "build", "sandbox", "deploy"]) {
  assert.equal(rehearsalHref("/app/" + stage), "/app/" + stage);
}
for (const page of ["/app/workspace", "/app/workspace/agents", "/app/workspace/approvals"]) {
  assert.equal(rehearsalHref(page), page + "?live=1&demo=harborline");
}
assert.equal(rehearsalHref("/app/workspace?tab=activity#today"), "/app/workspace?tab=activity&live=1&demo=harborline#today");
const connections = "integrations/" + plan.organization_id;
const { tools } = await request(connections);
assert.deepEqual(tools.map(t => t.toolKey), ["gmail", "google-drive"]);
assert.deepEqual(tools.map(t => t.status), ["not_connected", "connected"]);
for (const tool of tools) {
  assert.deepEqual(tool.neededByAgents, ["Invoice Intake", "Contractor Invoice Reviewer"]);
  await request(connections + "/" + tool.toolKey + "/connect", "POST", {});
}
assert.ok((await request(connections)).tools.every(tool => tool.status === "connected"));
const final = await request("planner/context");
assert.deepEqual(final.agents.find(agent => agent.id === reviewer.id).config.invoicePolicy, policy);
assert.equal(final.plan.status, "approved");
await request(base + "/configure", "POST", {spec: draft.config.spec, invoicePolicy: policy}, 409);
startBrightPathRehearsal("bakehouse");
await request("planner/context", "GET", undefined, 409);
startBrightPathRehearsal("harborline");
assert.equal((await request("planner/context")).sessionId, final.sessionId);
assert.ok((await request(connections)).tools.every(tool => tool.status === "connected"));
storage.setItem("oriant-harborline-runtime-v1", "personal workspace run history");
endBrightPathRehearsal();
assert.equal(saved.has("oriant-harborline-v1"), false);
assert.equal(saved.has("oriant-harborline-runtime-v1"), false);
startBrightPathRehearsal("harborline");
await request("planner/context", "GET", undefined, 409);
console.log("Verified company approval, six-question agent interview, corrected escalation, workforce approval, scoped connections, native workspace navigation, reset and company isolation.");
