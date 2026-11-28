import { APP } from "../mock/fixtures/ids";
import { INTEGRATIONS } from "../mock/fixtures/integrations";
import type { IntegrationDef } from "../mock/types";

export const harborlineConnections: Record<string, IntegrationDef> = {
  ...INTEGRATIONS,
  [APP.gmail]: {
    ...INTEGRATIONS[APP.gmail], account: "Harborline accounts inbox", category: "Accounts payable",
    purpose: "Collect contractor invoices and prepare questions for Leah to review.",
    reads: ["Incoming contractor invoices", "Written approvals for extra work"],
    actions: ["Prepare a contractor query for Leah"],
    permissionSummary: ["Read the accounts inbox and invoice attachments.", "Leah reviews the wording of each contractor query."],
  },
  [APP.googleDrive]: {
    ...INTEGRATIONS[APP.googleDrive], account: "Harborline operations folder", category: "Job and payment records",
    purpose: "Read signed service tickets and the copy of the paid-invoice ledger shared by Finance.",
    reads: ["Signed work tickets", "Approved job records", "Paid-invoice ledger export"],
    actions: ["Attach records to the invoice review"],
    permissionSummary: ["Read files in the selected operations folder.", "Finance retains control of the ledger and all payments."],
  },
};
