import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  stdin: { resolveDir: root, contents: 'export * from "./lib/demo/harborline";' },
  bundle: true, write: false, format: "esm", platform: "node",
});
const { correctionRequest, invoiceEvidence, isInvoicePolicy, reviewInvoice, suggestMissingTicketAction, HARBORLINE_QUESTIONS } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const policy = { requireTicketAndCharge: true, missingTicket: "ask_site_manager", vendorReply: "leah_approves", payments: "finance_only" };
assert.ok(isInvoicePolicy(policy));
for (const field of Object.keys(policy)) {
  assert.equal(isInvoicePolicy({ ...policy, [field]: false }), false);
}
const escalation = HARBORLINE_QUESTIONS.find(q => q.id === "escalation").demoAnswer;
assert.equal(suggestMissingTicketAction({ notes: { escalation } }), "ask_site_manager");
assert.equal(suggestMissingTicketAction({ escalation: "Bring the missing ticket to me." }), "ask_leah");
assert.equal(suggestMissingTicketAction({ escalation: "Ask Leah or the site manager." }), null);
assert.equal(suggestMissingTicketAction({ escalation: "Do not contact the building manager." }), null);
assert.equal(suggestMissingTicketAction({ escalation: "Gather more information." }), null);
assert.equal(suggestMissingTicketAction({ other: "Ask Leah" }), null);

const bill = invoiceEvidence("friday");
assert.notEqual(bill.invoice, bill.priorInvoice);
const held = reviewInvoice(bill, policy);
assert.deepEqual(held, { decision: "hold", due: 4800, uncredited: 1200, correctedBalance: 3600, missingTicket: "ask_site_manager" });
assert.match(correctionRequest(bill, held.uncredited, held.correctedBalance), /\$1,200.*ticket 771.*\$3,600/);

for (const field of ["vendor", "property", "ticket", "charge", "amount"]) {
  const different = structuredClone(bill);
  different.previous[field] = field === "amount" ? 600 : "different";
  assert.equal(reviewInvoice(different, policy).decision, "finance", field);
}
assert.equal(reviewInvoice({ ...bill, priorPaid: false }, policy).decision, "finance");
const partlyCredited = reviewInvoice({ ...bill, invoiceCredit: 400 }, policy);
assert.deepEqual([partlyCredited.due, partlyCredited.uncredited, partlyCredited.correctedBalance], [4400, 800, 3600]);
const complete = reviewInvoice(invoiceEvidence("credited"), policy);
assert.deepEqual([complete.decision, complete.due, complete.uncredited], ["finance", 3600, 0]);
assert.equal(reviewInvoice(invoiceEvidence("separate"), policy).decision, "finance");
const missing = invoiceEvidence("missing");
assert.equal(reviewInvoice(missing, policy).decision, "missing");
const changedPolicy = { ...policy, missingTicket: "ask_leah" };
assert.ok(isInvoicePolicy(changedPolicy));
assert.equal(reviewInvoice(missing, changedPolicy).missingTicket, "ask_leah");
assert.equal(reviewInvoice({ ...bill, previous: { ...bill.previous, ticket: null } }, policy).decision, "missing");
console.log("Verified Leah’s policy, two signed invoice lines, the missing $1,200 credit, corrected balance, separate visits, missing evidence and prior credits.");
