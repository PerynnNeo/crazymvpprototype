"use client";

import { useEffect, useState } from "react";
import { endBrightPathRehearsal, isBrightPathRehearsal, startBrightPathRehearsal } from "@/lib/demo/brightpath-client";
import DiscoveryCall from "./DiscoveryCall";

export default function DiscoveryEntry({ rehearsal }: { rehearsal: boolean }) {
  const [ready, setReady] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    try {
      if (rehearsal) startBrightPathRehearsal();
      else if (isBrightPathRehearsal()) endBrightPathRehearsal();
      setReady(rehearsal);
      setFailed(false);
    } catch {
      setFailed(rehearsal);
      if (!rehearsal) setReady(false);
    }
  }, [rehearsal]);
  if (failed && rehearsal) return <main className="oa-page"><p role="alert">Allow session storage in this tab to start the BrightPath rehearsal.</p></main>;
  if (ready !== rehearsal) return <main className="oa-page" aria-busy="true">Opening discovery…</main>;
  return <DiscoveryCall key={String(rehearsal)} rehearsal={rehearsal} />;
}
