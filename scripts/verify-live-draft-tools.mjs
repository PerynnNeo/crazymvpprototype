// Exercise the async GPT-Live tool loop without opening a microphone or calling a provider.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  absWorkingDir: root, stdin: {
    contents: 'export { DraftTool } from "./components/live-discovery/draftTool"; export { emptyLiveDraft } from "./lib/live-discovery";',
    resolveDir: root,
  }, bundle: true, write: false, platform: "node", format: "esm",
});
const source = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { DraftTool, emptyLiveDraft } = await import("data:text/javascript;base64," + source);
let saved = emptyLiveDraft();
let writes = 0;
const events = [];
const protocol = new DraftTool(saved, {
  send: event => events.push(event), publish() {}, warn() {},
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
console.log("Verified correction ordering, concurrent edits, duplicate delivery, field validation and grouped tool continuations.");
