"use client";

import { useEffect, useState } from "react";
import { endBrightPathRehearsal, isBrightPathRehearsal, startBrightPathRehearsal, type RehearsalCompany } from "@/lib/demo/brightpath-client";
import DiscoveryCall from "./DiscoveryCall";

export default function DiscoveryEntry({ company }: { company: RehearsalCompany | null }) {
  const [ready, setReady] = useState<RehearsalCompany | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    try {
      if (company) startBrightPathRehearsal(company);
      else if (isBrightPathRehearsal()) endBrightPathRehearsal();
      setReady(company);
      setFailed(false);
    } catch {
      setFailed(Boolean(company));
      if (!company) setReady(null);
    }
  }, [company]);
  if (failed && company) return <main className="oa-page"><p role="alert">Allow session storage in this tab to start company discovery.</p></main>;
  if (ready !== company) return <main className="oa-page" aria-busy="true">Opening discovery…</main>;
  return <DiscoveryCall key={company ?? "live"} rehearsal={company === "brightpath"} bakehouse={company === "bakehouse"} />;
}
