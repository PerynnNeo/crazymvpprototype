"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, Box, Check, ShieldCheck } from "lucide-react";
import { isBrightPathRehearsal, rehearsalFetch } from "@/lib/demo/brightpath-client";
import { AGENT_LIBRARY } from "@/lib/mock/fixtures/agent-library";
import { BUILD_FIXTURES } from "@/lib/mock/fixtures/build-artifacts";
import { AGENT, SCENARIO } from "@/lib/mock/fixtures/ids";
import { atLeast } from "@/lib/mock/state-machine";
import { useDemoStore } from "@/lib/mock/store";
import type { SandboxRunState } from "@/lib/mock/types";
import type { AgentConfigExt } from "@/lib/server/planner/types";
import CodeViewer from "@/components/mock/ui/CodeViewer";
import SandboxScreen from "./SandboxScreen";
import styles from "./validation.module.css";

type Stage = "build" | "sandbox" | "activation";
type Checkpoint = { built: boolean; complaintPassed: boolean; activated: boolean; sandbox?: SandboxRunState };
const STORAGE = "oriant-brightpath-validation-v1";
const initial: Checkpoint = { built: false, complaintPassed: false, activated: false };

export default function BrightPathValidation({ stage }: { stage: Stage }) {
  const [agents, setAgents] = useState<AgentConfigExt[] | null>(null);
  const [blocked, setBlocked] = useState<{ text: string; href: string; label: string } | null>(null);
  const [progress, setProgress] = useState<Checkpoint>(initial);
  const [openPackage, setOpenPackage] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    async function load() {
      if (!isBrightPathRehearsal()) {
        setBlocked({ text: "Start the BrightPath rehearsal to build its sample workforce.", href: "/app/onboarding?demo=brightpath", label: "Start company discovery" });
        return;
      }
      const response = await rehearsalFetch("/api/planner/context");
      const context = await response.json();
      if (cancelled) return;
      if (!response.ok || context.plan?.status !== "approved") {
        const hasReport = Boolean(context.roleBHandoffId);
        setBlocked({ text: "Approve the company report and workforce before building.", href: hasReport ? "/app/planner" : "/app/onboarding?demo=brightpath", label: hasReport ? "Open Planner" : "Review company discovery" });
        return;
      }
      const toolsResponse = await rehearsalFetch(`/api/integrations/${context.organizationId}`);
      const tools = await toolsResponse.json();
      if (cancelled) return;
      if (!toolsResponse.ok || !tools.tools?.length || tools.tools.some((tool: { status: string }) => tool.status !== "connected")) {
        setBlocked({ text: "Finish the sample tool connections before building.", href: "/app/integrations", label: "Review connections" });
        return;
      }
      const checkpoint: Checkpoint = { ...initial, ...JSON.parse(sessionStorage.getItem(STORAGE) ?? "{}") };
      useDemoStore.getState().syncPlanFromServer({ organizationId: context.organizationId, plan: context.plan, agents: context.agents, templates: context.templates });
      if (checkpoint.sandbox) useDemoStore.setState({ sandbox: checkpoint.sandbox });
      const min = checkpoint.activated ? "active_workspace" : checkpoint.complaintPassed ? "validation_review" : checkpoint.built ? "sandbox_ready" : "plan_approved";
      if (!atLeast(useDemoStore.getState().journey, min)) useDemoStore.getState().setJourney(min);
      setProgress(checkpoint);
      setAgents(context.agents);
      unsubscribe = useDemoStore.subscribe((state, previous) => {
        if (state.sandbox === previous.sandbox) return;
        const saved: Checkpoint = JSON.parse(sessionStorage.getItem(STORAGE) ?? "{}");
        const passed = state.sandbox.scenarioId === SCENARIO.complaint && state.sandbox.phase === "completed" && Boolean(state.sandbox.approvedAt);
        const next = { ...saved, sandbox: state.sandbox, complaintPassed: Boolean(saved.complaintPassed || passed) };
        sessionStorage.setItem(STORAGE, JSON.stringify(next));
        setProgress(next);
      });
    }
    void load().catch(() => { if (!cancelled) setBlocked({ text: "The rehearsal could not load its saved progress.", href: "/app/onboarding?demo=brightpath", label: "Return to discovery" }); });
    return () => { cancelled = true; unsubscribe?.(); };
  }, []);

  function save(changes: Partial<Checkpoint>) {
    const next = { ...progress, ...changes };
    sessionStorage.setItem(STORAGE, JSON.stringify(next));
    setProgress(next);
  }
  const gate = blocked ?? (agents && stage !== "build" && !progress.built ? { text: "Build the approved workforce to unlock its tests.", href: "/app/brightpath/build", label: "Open Agent Factory" } :
    agents && stage === "activation" && !progress.complaintPassed ? { text: "Run the complaint scenario and review the customer remedy first.", href: "/app/brightpath/sandbox", label: "Open sandbox" } : null);
  if (gate) return <main className="oa-page oa-page--narrow oa-stack"><h1 className="oa-h2">BrightPath rehearsal</h1><p>{gate.text}</p><Link className="oa-btn oa-btn--primary" href={gate.href}>{gate.label}</Link></main>;
  if (!agents) return <main className="oa-page" aria-busy="true">Loading the approved workforce…</main>;

  const recovery = agents.find(agent => agent.agent_key === AGENT.recovery);
  const selected = agents.find(agent => agent.agent_key === openPackage);
  const selectedFixture = openPackage ? BUILD_FIXTURES[openPackage] : null;
  if (stage === "sandbox") return <>
    {recovery && <details className={styles.knowledge}><summary><ShieldCheck size={17} /> Approved Service Recovery design</summary>
      <p>Sarah’s saved instructions accompany this prepared BrightPath test.</p>
      <CodeViewer files={[{ name: "approved-design.json", language: "json", content: JSON.stringify(recovery.config?.spec, null, 2) }]} /></details>}
    <SandboxScreen activationHref="/app/brightpath/activation" approvalRequired complaintPassed={progress.complaintPassed} />
  </>;
  if (stage === "activation") return <main className="oa-page oa-page--narrow oa-stack">
    <p className="oa-eyebrow">BrightPath rehearsal · Activation</p><h1 className="oa-h1">{progress.activated ? "Workforce activated" : "Review the sandbox result"}</h1>
    <section className={`oa-card ${styles.panel}`}><ShieldCheck size={22} /><h2 className="oa-h2">Customer contact waited for Sarah</h2>
      <p>The coordinator assembled Mrs Wong’s case and paused for an owner decision. The simulated customer response resumed after approval.</p>
      {!progress.activated && <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I reviewed the complaint checkpoint and the approved design.</label>}
    </section>
    {progress.activated ? <Link href="/app/workspace?live=0" className="oa-btn oa-btn--primary">Open sample workspace <ArrowRight size={16} /></Link> :
      <button className="oa-btn oa-btn--primary" disabled={!confirmed} onClick={() => { save({ activated: true }); useDemoStore.getState().completeActivation(); }}>Activate sample workforce</button>}
  </main>;
  return <main className="oa-page oa-page--narrow oa-stack"><header className="oa-stack">
    <p className="oa-eyebrow">BrightPath rehearsal · Build</p><h1 className="oa-h1">Agent Factory</h1>
    <p className="oa-lead">{progress.built ? "Review the sample packages and Sarah’s approved instructions before testing a complaint." : "Assemble a sample package for each agent in Sarah’s approved workforce."}</p>
    <div className="oa-cluster">{progress.built ? <Link className="oa-btn oa-btn--primary" href="/app/brightpath/sandbox">Test in sandbox <ArrowRight size={16} /></Link> :
      <button className="oa-btn oa-btn--primary" onClick={() => { save({ built: true }); useDemoStore.getState().setJourney("sandbox_ready"); }}><Box size={16} /> Build agents</button>}</div>
  </header>
  <div className={styles.grid}>{agents.map(agent => {
    const def = AGENT_LIBRARY[agent.agent_key];
    return <section className={`oa-card ${styles.panel}`} key={agent.id}>
      <span className="oa-micro">{agent.agent_type === "custom" ? "Custom agent" : "Preset agent"} · {progress.built ? "Package ready" : "Approved"}</span>
      <h2 className="oa-h2">{def?.name ?? agent.agent_key}</h2><p className="oa-sub">{def?.role}</p>
      {progress.built && <button className="oa-btn oa-btn--soft" aria-expanded={openPackage === agent.agent_key} onClick={() => setOpenPackage(openPackage === agent.agent_key ? null : agent.agent_key)}><Check size={15} />Review package</button>}
    </section>;
  })}</div>
  {selected && selectedFixture && <section className={`oa-card ${styles.panel}`}><h2 className="oa-h2">{AGENT_LIBRARY[selected.agent_key]?.name} package</h2>
    <CodeViewer key={selected.id} files={[{ name: "approved-design.json", language: "json", content: JSON.stringify(selected.config?.spec ?? selected.config, null, 2) }, ...selectedFixture.artifacts]} /></section>}
  </main>;
}
