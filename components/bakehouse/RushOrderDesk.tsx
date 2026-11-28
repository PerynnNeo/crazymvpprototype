"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, Box, Check, ClipboardList, Clock3, Mail, ShieldCheck } from "lucide-react";
import { allocateRushOrder, BAKEHOUSE_AGENT_KEY, BAKEHOUSE_AGENT_NAME, CEDAR_ORDER } from "@/lib/demo/bakehouse";
import { isBakehouseRehearsal, rehearsalFetch } from "@/lib/demo/brightpath-client";
import { useDemoStore } from "@/lib/mock/store";
import styles from "./orders.module.css";

interface OrderState {
  session: string;
  reserve: number;
  phase: "design" | "built" | "review" | "approved";
  quantity: number;
}
const key = "oriant-bakehouse-order-v1";

export default function RushOrderDesk() {
  const [state, setState] = useState<OrderState | null>(null);
  const [blocked, setBlocked] = useState<"discovery" | "planner" | null>(null);
  const [focused, setFocused] = useState(false);
  const [amount, setAmount] = useState(String(CEDAR_ORDER.requested));
  useEffect(() => {
    let cancelled = false;
    async function open() {
      if (!isBakehouseRehearsal()) { setBlocked("discovery"); return; }
      const response = await rehearsalFetch("/api/planner/context");
      const ctx = await response.json();
      if (cancelled) return;
      if (!response.ok) { setBlocked("discovery"); return; }
      const agent = ctx.agents?.find((a: { agent_key: string }) => a.agent_key === BAKEHOUSE_AGENT_KEY);
      const policy = agent?.config?.orderPolicy;
      if (ctx.plan?.status !== "approved" || agent?.status !== "configured" || !Number.isSafeInteger(policy?.walkInReserve) ||
          policy.walkInReserve < 0 || policy.ownerApprovesSplit !== true) { setBlocked("planner"); return; }
      const fresh: OrderState = { session: ctx.sessionId, reserve: policy.walkInReserve, phase: "design", quantity: CEDAR_ORDER.requested };
      let saved: Partial<OrderState> | null = null;
      try { saved = JSON.parse(sessionStorage.getItem(key) ?? "null"); } catch { /* Start with the approved design. */ }
      const value = saved?.session === fresh.session && saved?.reserve === fresh.reserve && saved.phase &&
        ["design","built","review","approved"].includes(saved.phase) && Number.isSafeInteger(saved.quantity) && Number(saved.quantity) > 0
        ? { ...fresh, phase: saved.phase, quantity: Number(saved.quantity) } : fresh;
      setState(value); setAmount(String(value.quantity));
    }
    void open().catch(() => { if (!cancelled) setBlocked("discovery"); });
    return () => { cancelled = true; };
  }, []);
  function save(next: OrderState) {
    sessionStorage.setItem(key, JSON.stringify(next));
    setState(next);
  }
  if (blocked) return <main className="oa-page oa-page--narrow oa-stack"><h1 className="oa-h1">Sunrise Bakehouse</h1>
    <p>{blocked === "planner" ? "Approve the coordinator’s design and workforce plan to open the order desk." : "Start Maya’s company discovery to open this workspace."}</p>
    <Link className="oa-btn oa-btn--primary" href={blocked === "planner" ? "/app/planner" : "/app/onboarding?demo=bakehouse"}>{blocked === "planner" ? "Review workforce plan" : "Open company discovery"}</Link></main>;
  if (!state) return <main className="oa-page" aria-busy="true">Loading the order desk…</main>;
  const { first, second, missing } = allocateRushOrder(CEDAR_ORDER.ready, CEDAR_ORDER.booked, state.reserve, state.quantity, CEDAR_ORDER.laterBatch);
  const checked = state.phase === "review" || state.phase === "approved";
  const approved = state.phase === "approved";
  const quantityValid = /^\d+$/.test(amount) && Number.isSafeInteger(Number(amount)) && Number(amount) > 0;
  const responseText = second ? first ? `We can deliver ${first} breakfast boxes at 8 a.m. and the remaining ${second} at 9 a.m. Would those two deliveries work for your team?`
    : `We can deliver all ${second} breakfast boxes at 9 a.m. Would that later delivery work for your team?` :
    `We can deliver all ${first} breakfast boxes at 8 a.m. on Saturday.`;
  return <main className={styles.page}>
    <header><p className="oa-eyebrow">Sunrise Bakehouse · Order desk</p><h1 className="oa-h1">Saturday orders</h1></header>
    <div className={styles.layout}>
      <article className={styles.mail}>
        <div className={styles.meta}><Mail size={17} /> Incoming order <time>Friday · 4:52 p.m.</time></div>
        <h2>Breakfast for the team</h2><p className={styles.from}>Cedar Studio <span>to Sunrise Bakehouse</span></p>
        <blockquote>“Could you deliver {state.quantity} breakfast boxes by 8 a.m. tomorrow? We have everyone coming in for a shoot.”</blockquote>
        <p className={styles.signature}>Jo at Cedar Studio</p>
        <div className={styles.metrics}><div><span>Requested</span><b>{state.quantity} <small>boxes</small></b></div><div><span>Delivery</span><b>8:00 <small>a.m.</small></b></div></div>
        {state.phase !== "design" && <details open={focused} onToggle={e => setFocused(e.currentTarget.open)} className={styles.test}>
          <summary>Try another order quantity</summary><form onSubmit={e => { e.preventDefault(); if (!quantityValid) return; save({ ...state, quantity: Number(amount), phase: "built" }); setFocused(false); }}>
            <label>Breakfast boxes<input type="number" min="1" step="1" value={amount} onChange={e => setAmount(e.target.value)} /></label>
            <button className="oa-btn oa-btn--soft" disabled={!quantityValid}>Update order</button>
          </form></details>}
      </article>
      <section className={styles.decision}><div className={styles.meta}><ClipboardList size={17}/>{BAKEHOUSE_AGENT_NAME}</div>
        <h2>{approved ? "Maya approved the reply" : checked ? missing ? "Ask the kitchen" : second ? "Split delivery needs approval" : "Order fits the first batch" : state.phase === "design" ? "Build the approved coordinator" : "Can the kitchen say yes?"}</h2>
        <p className={styles.lead}>{state.phase === "design" ? "Build from Maya’s approved design. The coordinator reads the production board and bookings ledger and prepares replies for review." : `The kitchen has ${CEDAR_ORDER.laterBatch} more boxes available in the 9 a.m. batch.`}</p>
        <dl className={styles.ledger}><div><dt>Ready by 8 a.m.</dt><dd>{CEDAR_ORDER.ready}</dd></div><div><dt>Already promised</dt><dd>−{CEDAR_ORDER.booked}</dd></div><div><dt>Walk-in reserve <span>From Maya’s design</span></dt><dd>−{state.reserve}</dd></div></dl>
        {checked && <><div className={styles.split}><div><span>8 a.m. delivery</span><b>{first}</b></div><div><span>9 a.m. delivery</span><b>{second}</b></div></div>
          <div className={styles.reply}><p><ShieldCheck size={15}/>{missing ? "Kitchen review required" : approved ? "Approved reply · Sandbox outbox" : "Draft reply · Awaiting Maya"}</p>{missing ? `The two batches are short by ${missing} boxes. Ask the kitchen for more capacity before offering times.` : responseText}</div></>}
        <div className={styles.actions}>
          {state.phase === "design" && <button className="oa-btn oa-btn--primary" onClick={() => { save({ ...state, phase: "built" }); useDemoStore.getState().setJourney("sandbox_ready"); }}><Box size={16}/>Build coordinator</button>}
          {state.phase === "built" && <button className="oa-btn oa-btn--primary" onClick={() => save({ ...state, phase: "review" })}>Check availability<ArrowRight size={16}/></button>}
          {state.phase === "review" && !missing && <button className="oa-btn oa-btn--primary" onClick={() => { save({ ...state, phase: "approved" }); useDemoStore.getState().setJourney("validation_review"); }}><Check size={16}/>Approve delivery plan</button>}
          {approved && <span className={styles.approved}><Check size={17}/> Decision recorded · Maya</span>}
          <span className={styles.sandbox}><Clock3 size={14}/> Sandbox · Delivery off</span>
        </div>
      </section>
    </div>
  </main>;
}
