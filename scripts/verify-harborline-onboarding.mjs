import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const {outputFiles} = await build({ stdin: {resolveDir: root, contents:
  'export * from "./lib/demo/harborline"; export * from "./lib/demo/brightpath-client"; export { nextCompanyTurn } from "./lib/live-discovery";' },
  bundle: true, write: false, format: "esm", platform: "node" });
const {startBrightPathRehearsal, endBrightPathRehearsal, rehearsalFetch, rehearsalHref, HARBORLINE_AGENT_KEY,
  HARBORLINE_BRIEF, HARBORLINE_COMPANY_RULE, nextCompanyTurn, suggestMissingTicketAction} =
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
const draftPath = "onboarding/live/draft";
const fieldsInOrder = [
  "company_intro", "company_name", "organization_shape", "setup_builder", "automation_scope", "business_area",
  "repetitive_task", "workflow_steps", "workflow_trigger", "selected_tools", "handoffs", "workflow_data_inputs",
  "human_decisions", "proposed_work", "workflow_success",
];
const customIntro = "Leah manages twelve commercial buildings with our property team.";
let discovery = (await request(draftPath)).draft;
for (const field of fieldsInOrder) {
  const turn = nextCompanyTurn(discovery);
  assert.equal(turn?.field, field);
  const answer = HARBORLINE_BRIEF[turn.field];
  assert.ok(answer?.trim(), `Missing Harborline answer for ${field}`);
  const before = discovery;
  discovery = (await request(draftPath, "PATCH", {baseRevision: before.revision, changes: {[turn.field]: answer}})).draft;
  assert.equal(discovery.revision, before.revision + 1);
  assert.deepEqual(discovery.fields, {...before.fields, [field]: answer});

  if (field === "company_intro") {
    const sampleRevision = discovery.revision;
    discovery = (await request(draftPath, "PATCH", {baseRevision: sampleRevision, changes: {company_intro: customIntro}})).draft;
    const stale = await request(draftPath, "PATCH", {baseRevision: sampleRevision, changes: {company_intro: answer}}, 409);
    assert.deepEqual(stale.draft, discovery);
  }
  if (field === "repetitive_task") {
    const restored = (await request(draftPath)).draft;
    assert.deepEqual(restored, discovery);
    assert.equal(restored.fields.company_intro, customIntro);
    discovery = restored;
  }
}
assert.equal(nextCompanyTurn(discovery), null);
assert.equal(discovery.fields.company_intro, customIntro);
const revision = discovery.revision;
const prepared = await request("onboarding/live/report", "POST", {action: "prepare", revision});
assert.ok(prepared.report.exec.includes(customIntro));
await request("planner/context", "GET", undefined, 409);
const {report} = await request("onboarding/live/report", "POST", {action: "approve", revision});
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
console.log("Verified all 15 discovery answers, resumed draft, preserved edits, company approval, six-question agent interview, corrected escalation, workforce approval, scoped connections, native workspace navigation, reset and company isolation.");
