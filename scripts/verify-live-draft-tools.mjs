// Exercise the async GPT-Live tool loop without opening a microphone or calling a provider.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  absWorkingDir: root, stdin: {
    contents: `
      export { DraftTool } from "./components/live-discovery/draftTool";
      export { COMPANY_OPENING, WORKFLOW_FIELDS, emptyLiveDraft, nextCompanyQuestion, nextCompanyTurn, reportFromDiscoveryNotes } from "./lib/live-discovery";
      export { discoveryLiveConfiguration } from "./lib/server/discovery-live-configuration";
    `,
    resolveDir: root,
  }, bundle: true, write: false, platform: "node", format: "esm",
});
const source = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { COMPANY_OPENING, WORKFLOW_FIELDS, DraftTool, emptyLiveDraft, nextCompanyQuestion, nextCompanyTurn, reportFromDiscoveryNotes, discoveryLiveConfiguration } = await import("data:text/javascript;base64," + source);

// Walk through a fresh call and a reconnect at every stage using the same state the tool returns.
const intake = emptyLiveDraft();
assert.ok(discoveryLiveConfiguration(intake, "presentation").client.data_channel.allowed_client_events.includes("session.commentary.append"));
assert.ok(!discoveryLiveConfiguration(intake).client.data_channel.allowed_client_events.includes("session.commentary.append"));
const opening = draft => discoveryLiveConfiguration(draft).input[0].content[0].text;
assert.equal(COMPANY_OPENING, "Tell us briefly about your business.");
assert.equal(nextCompanyQuestion(intake), COMPANY_OPENING);
assert.ok(opening(intake).includes('"' + COMPANY_OPENING + '"'));
for (const [answers, next] of [
  [{ company_name: "Harborline", company_intro: "We manage commercial buildings." }, /on your own or with a team/],
  [{ organization_shape: "A team" }, /Who will build/],
  [{ setup_builder: "Leah" }, /one task, focus on one business area/],
  [{ automation_scope: "One task" }, /Which part of the business/],
  [{ business_area: "Finance" }, /Which specific task/],
  [{ repetitive_task: "Checking contractor invoices" }, /How do you handle that task today/],
  [{ workflow_steps: "Check the work order, then route the invoice to finance." }, /What usually starts/],
]) {
  Object.assign(intake.fields, answers);
  assert.match(nextCompanyQuestion(intake), next);
  assert.match(opening(intake), next);
}
assert.ok(reportFromDiscoveryNotes(intake).facts.some(({ k, v }) => k === "Focus area" && v === "Finance"));
const earlierFields = Object.fromEntries(WORKFLOW_FIELDS.map(field => [field, intake.fields[field]]));
const resumed = emptyLiveDraft({ revision: 8, fields: earlierFields });
assert.equal(resumed.revision, 8);
assert.equal(resumed.fields.business_area, "");
assert.match(opening(resumed), /What usually starts this work/);
for (const key of Object.keys(intake.fields)) intake.fields[key] ||= "Already supplied";
assert.equal(nextCompanyQuestion(intake), null);
assert.match(opening(intake), /review the company brief/);

let saved = emptyLiveDraft();
let writes = 0;
const events = [];
let displayedTurn;
const protocol = new DraftTool(saved, {
  send: event => events.push(event), publish(draft) { displayedTurn = nextCompanyTurn(draft); }, warn() {},
  async write(revision, id, changes) {
    if (revision !== saved.revision) return { status: 409, draft: saved };
    writes++;
    saved = { revision: revision + 1, fields: { ...saved.fields, ...changes } };
    return { status: 200, draft: saved };
  },
});

function begin(id) {
  protocol.receive({ type: "session.delegation.created", delegation: { id } });
  nested(id, { type: "response.created", response: { id: "r-" + id } });
}
function nested(id, event) { protocol.receive({ type: "response.event", delegation_id: id, event }); }
function item(id, callId, changes, name = "update_discovery_draft") {
  nested(id, { type: "response.output_item.done", item: {
    type: "function_call", call_id: callId, name, arguments: JSON.stringify({ changes }),
  } });
}
async function complete(id) {
  nested(id, { type: "response.completed", response: { id: "r-" + id, output: [] } });
  await protocol.drain();
}
const field = (key, value) => ({ field: key, value });

begin("original");
begin("correction");
item("correction", "call_new", [field("human_decisions", "Duty manager approves")]);
await complete("correction");
item("original", "call_old", [field("human_decisions", "Coordinator approves"), field("handoffs", "Coordinator sends")]);
await complete("original");
assert.equal(saved.fields.human_decisions, "Duty manager approves");
assert.equal(saved.fields.handoffs, "Coordinator sends");
assert.equal(writes, 2);
const result = id => JSON.parse(events.find(e => e.item?.call_id === id).item.output);
assert.deepEqual(result("call_old").conflicts, ["human_decisions"]);
assert.equal(result("call_old").nextQuestion, COMPANY_OPENING);

// The earlier call can instead commit first while the correction is in flight.
begin("first");
begin("second");
item("first", "early", [field("company_name", "North")]);
await complete("first");
item("second", "later", [field("company_name", "South")]);
await complete("second");
assert.equal(saved.fields.company_name, "South");

// Another tab edited the role after delegation began; stale model output preserves it.
begin("manual");
saved = { revision: saved.revision + 1, fields: { ...saved.fields, human_decisions: "Owner approves" } };
item("manual", "stale", [field("human_decisions", "Old role"), field("team_size", "Eight")]);
await complete("manual");
assert.equal(saved.fields.human_decisions, "Owner approves");
assert.equal(saved.fields.team_size, "Eight");
assert.deepEqual(result("stale").conflicts, ["human_decisions"]);

// Redelivering a completed function call doesn't write again or submit duplicate output.
const before = { writes, events: events.length };
item("second", "later", [field("company_name", "South")]);
await complete("second");
assert.deepEqual({ writes, events: events.length }, before);

// Multiple pending outputs are returned before the single continuation.
begin("batch");
item("batch", "bad-tool", [], "approve_report");
item("batch", "bad-field", [field("approved", "yes")]);
item("batch", "good", [field("workflow_trigger", "Booking request")]);
await complete("batch");
assert.equal(result("bad-tool").status, "unsaved");
assert.equal(result("bad-field").status, "unsaved");
assert.equal(saved.fields.workflow_trigger, "Booking request");
assert.deepEqual(events.slice(-4).map(e => e.type), ["response.item.create", "response.item.create", "response.item.create", "response.create"]);

// The owner can volunteer a future drafting or approval rule while choosing a task.
// Check the UI's next turn against the continuation returned on that same delegation.
begin("focus");
item("focus", "focus-facts", [
  field("company_name", "Harborline"), field("company_intro", "We manage commercial properties."),
  field("organization_shape", "Team"), field("setup_builder", "Leah"),
  field("automation_scope", "One task"), field("business_area", "Finance"),
]);
await complete("focus");
assert.deepEqual(displayedTurn, { field: "repetitive_task", phase: "Focus", question: result("focus-facts").nextQuestion });
begin("mixed-answer");
item("mixed-answer", "task-and-policy", [
  field("repetitive_task", "Reviewing contractor invoices"),
  field("proposed_work", "Prepare any discrepancies for me to review."),
  field("human_decisions", "I review the discrepancies before anyone contacts the contractor."),
]);
await complete("mixed-answer");
assert.deepEqual(displayedTurn, { field: "workflow_steps", phase: "Workflow", question: "How do you handle that task today, from start to finish?" });
assert.equal(result("task-and-policy").nextQuestion, displayedTurn.question);
console.log("Verified company-first intake, resumed interviews, correction ordering, concurrent edits, duplicate delivery, field validation and grouped tool continuations.");
