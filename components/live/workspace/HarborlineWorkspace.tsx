"use client";

import { useMemo } from "react";
import { harborlinePlan } from "@/lib/demo/harborline-plan";
import { harborlineApproval } from "@/lib/demo/harborline-runtime-client";
import { planFacts } from "./plan-facts";
import LiveWorkspace from "./LiveWorkspace";

export default function HarborlineWorkspace() {
  const { approvedAt, missingTicket } = harborlineApproval() ?? {};
  const plan = useMemo(() => approvedAt && missingTicket
    ? planFacts(harborlinePlan(missingTicket, approvedAt)) : null, [missingTicket, approvedAt]);
  return plan ? <LiveWorkspace plan={plan} live /> : null;
}
