"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Check, ClipboardList, Mic, Pencil, Square, Volume2, VolumeX } from "lucide-react";
import { rehearsalFetch } from "@/lib/demo/brightpath-client";
import { useDemoStore } from "@/lib/mock/store";
import type { PlanAgent } from "@/lib/mock/types";
import type { DesignCallQuestion } from "@/lib/server/planner/design-call";
import { useBrowserSpeechCapture } from "../ui/useBrowserSpeechCapture";
import AgentKnowledgePanel from "./AgentKnowledgePanel";
import styles from "./agents.module.css";

type Question = DesignCallQuestion & { demoAnswer?: string };
type Session = { sessionId: string; questions: Question[]; answers: Record<string, string> };
type Spec = Record<string, string | Record<string, string>>;
type Clarification = { done: true; agent: { config: Record<string, unknown> } } | { done: false; questions: Question[] };

const titles: Record<string, string> = {
  objective: "Objective", trigger: "Trigger", inputs: "Required inputs", rules: "Decision rules",
  tools: "Systems", forbidden: "Human approvals and limits", escalation: "Escalation", success: "Success criteria",
};
const label = (key: string) => titles[key] ?? key.replace(/[_-]/g, " ");

function readSpec(config?: Record<string, unknown>): Spec {
  const spec = config?.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return {};
  const result: Spec = {};
  for (const [key, value] of Object.entries(spec)) {
    if (typeof value === "string") result[key] = value;
    if (key === "notes" && value && typeof value === "object") {
      result.notes = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  }
  return result;
}

async function post<T>(path: string, payload?: object): Promise<T> {
  const response = await rehearsalFetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "Couldn’t save the interview. Try again.");
  return body as T;
}

function speak(text: string) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  window.speechSynthesis.speak(utterance);
}

function AnswerCard({ question, busy, readAloud, confirm }: {
  question: Question;
  busy: boolean;
  readAloud: boolean;
  confirm: (answer: string, source: "typed" | "voice") => void;
}) {
  const [answer, setAnswer] = useState("");
  const [source, setSource] = useState<"typed" | "voice">("typed");
  const voice = useBrowserSpeechCapture({ onFinalTranscript: value => {
    setAnswer(value);
    setSource("voice");
  } });
  const capturing = voice.listening || voice.processing;
  useEffect(() => {
    if (readAloud) speak(question.question);
    return () => window.speechSynthesis?.cancel();
  }, [question.question, readAloud]);
  return <>
    <h2 className="oa-h2">{question.question}</h2>
    {question.reason && <p className="oa-sub">{question.reason}</p>}
    <label className={styles.answerLabel}>
      Your answer
      <textarea className="oa-textarea" rows={4} value={capturing ? voice.transcript || answer : answer}
        placeholder={question.helperText || "Describe how this works on your team."}
        disabled={capturing || busy} onChange={e => { setAnswer(e.target.value); setSource("typed"); }} />
    </label>
    <div className="oa-cluster">
      {question.demoAnswer ? <button type="button" className="oa-btn oa-btn--soft" disabled={busy}
        onClick={() => {
          const sample = question.demoAnswer!;
          setAnswer(sample); setSource("typed");
          if (readAloud) speak(sample);
        }}>Use prepared answer</button>
        : voice.supported && <button type="button" className="oa-btn oa-btn--soft" disabled={busy || voice.processing}
          onClick={() => { window.speechSynthesis?.cancel(); if (voice.listening) voice.stop(); else voice.start(); }}>
          {voice.listening ? <Square size={15} /> : <Mic size={15} />}
          {voice.processing ? "Transcribing…" : voice.listening ? "Finish recording" : "Record answer"}
        </button>}
      <button type="button" className="oa-btn oa-btn--primary" disabled={busy || capturing || !answer.trim()}
        onClick={() => { window.speechSynthesis?.cancel(); confirm(answer.trim(), source); }}><Check size={15} />{busy ? "Saving…" : "Confirm answer"}</button>
    </div>
    {voice.error && <p role="status" className="oa-sub">{voice.error}</p>}
  </>;
}

function Report({ agentId, initial, readOnly, saving, saveError, onApprove }: {
  agentId: string; initial: Spec; readOnly: boolean; saving: boolean; saveError: string | null;
  onApprove: (values: Record<string, unknown>) => Promise<void>;
}) {
  const key = `oriant-design-report:${agentId}`;
  const original = JSON.stringify(initial);
  const [saved, setSaved] = useState(initial);
  const [edit, setEdit] = useState<Spec | null>(null);
  useEffect(() => {
    try {
      if (readOnly) { sessionStorage.removeItem(key); return; }
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const stored = JSON.parse(raw);
        if (stored.original === original) setSaved(readSpec({ spec: stored.spec }));
      }
    } catch { /* Storage is optional. Approval still persists to the plan. */ }
  }, [key, original, readOnly]);
  const values = edit ?? (readOnly ? initial : saved);
  const rows = Object.entries(values).flatMap(([field, value]) =>
    typeof value === "string" ? [{ field, nested: false, value }] :
      Object.entries(value).map(([note, text]) => ({ field: note, nested: true, value: text })));
  const saveEdits = () => {
    if (!edit) return;
    setSaved(edit);
    try { sessionStorage.setItem(key, JSON.stringify({ original, spec: edit })); } catch { /* Optional draft cache. */ }
    setEdit(null);
  };
  return <article className={`oa-card ${styles.paper} ${styles.reportWidth}`}>
    <div className="oa-between">
      <div><p className="oa-micro">{readOnly ? "Approved design" : "Owner review"}</p><h2 className="oa-h2">Agent Design Report</h2></div>
      {!readOnly && !edit && <button type="button" className="oa-btn oa-btn--ghost" disabled={saving} onClick={() => setEdit(saved)}>
        <Pencil size={14} /> Edit report</button>}
    </div>
    {rows.map(({ field, nested, value }) => <section key={`${nested ? "note" : "field"}-${field}`} className={styles.reportField}>
      <h3 className="oa-micro">{label(field)}</h3>
      {edit ? <textarea className="oa-textarea" aria-label={label(field)} rows={3} value={value}
        onChange={event => setEdit(nested ? { ...edit, notes: { ...(edit.notes as Record<string, string>), [field]: event.target.value } }
          : { ...edit, [field]: event.target.value })} /> : <p>{value}</p>}
    </section>)}
    {saveError && <p role="alert" className="oa-sub">{saveError}</p>}
    {!readOnly && <div className="oa-cluster">{edit ? <>
      <button type="button" className="oa-btn oa-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
      <button type="button" className="oa-btn oa-btn--primary" disabled={rows.some(row => !row.value.trim())} onClick={saveEdits}>Save edits</button>
    </> : <button type="button" className="oa-btn oa-btn--primary" disabled={saving || !rows.length} onClick={() => void onApprove({ spec: saved })}>
      <Check size={16} />{saving ? "Approving…" : "Approve custom agent design"}
    </button>}</div>}
  </article>;
}

export default function CustomAgentInterview({ agentId, agent, readOnly, onApprove, saving, saveError }: {
  agentId: string; agent: PlanAgent; readOnly: boolean; saving: boolean; saveError: string | null;
  onApprove: (values: Record<string, unknown>) => Promise<void>;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readAloud, setReadAloud] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  useEffect(() => {
    setCanSpeak("speechSynthesis" in window && "SpeechSynthesisUtterance" in window);
  }, []);
  const base = `/api/planner/agent/${encodeURIComponent(agentId)}/design-call`;
  const current = session?.questions.find(q => !session.answers[q.id]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update the interview."); }
    finally { setBusy(false); }
  };
  const start = () => run(async () => {
    const data = await post<Session>(`${base}/start`);
    setSession({ ...data, answers: data.answers ?? {} });
  });
  const confirm = (answer: string, source: "typed" | "voice") => run(async () => {
    if (!session || !current) return;
    await post(`${base}/turn`, { sessionId: session.sessionId, questionId: current.id, answer, source });
    setSession({ ...session, answers: { ...session.answers, [current.id]: answer } });
  });
  const prepare = () => run(async () => {
    if (!session) return;
    const result = await post<Clarification>(`${base}/clarify`, { sessionId: session.sessionId });
    if (!result.done) {
      setSession({ ...session, questions: [...session.questions, ...result.questions.filter(q => !session.questions.some(old => old.id === q.id))] });
      return;
    }
    useDemoStore.setState(st => ({ plan: { ...st.plan, agents: st.plan.agents.map(a => a.configId === agentId ?
      { ...a, status: "needs_configuration", realConfig: result.agent.config } : a) } }));
  });

  const initialSpec = readSpec(agent.realConfig);
  const hasReport = Object.values(initialSpec).some(value => typeof value === "string" ? value.trim() : Object.values(value).some(note => note.trim()));
  if (readOnly && !hasReport) {
    return <section className={`oa-card ${styles.paper} ${styles.reportWidth}`}>
      <h2 className="oa-h2">Agent configuration</h2>
      <p>This configuration has no saved design report. Its current status is recorded in the workforce plan.</p>
    </section>;
  }
  if (hasReport && (agent.status !== "needs_information" || readOnly)) {
    return <Report agentId={agentId} initial={initialSpec} readOnly={readOnly}
      saving={saving} saveError={saveError} onApprove={onApprove} />;
  }
  const proposal = agent.realConfig?.designProposal as { whyCustom?: string; missingInformation?: string[] } | undefined;
  const companyRule = agent.realConfig?.companyApprovalRule;
  const groups = session?.questions.map(q => ({
    id: q.id, label: label(q.id), chips: session.answers[q.id] ? [session.answers[q.id]] : [],
  }));
  return <div className={styles.layout}>
    <section className={`oa-card ${styles.paper}`} aria-label="Agent design interview">
      <p className="oa-micro">{session ? "Agent design interview" : "Custom agent proposal"}</p>
      {session ? <>
        {current ? <>
          <div className="oa-between">
            <p className="oa-sub">Question {session.questions.indexOf(current) + 1} of {session.questions.length}</p>
            {canSpeak && <button type="button" className="oa-btn oa-btn--ghost oa-btn--sm" aria-pressed={readAloud}
              onClick={() => setReadAloud(!readAloud)}>
              {readAloud ? <VolumeX size={15} /> : <Volume2 size={15} />}{readAloud ? "Mute audio" : "Read aloud"}
            </button>}
          </div>
          <AnswerCard key={current.id} question={current} busy={busy} readAloud={readAloud} confirm={confirm} />
        </> : <>
          <h2 className="oa-h2">Review your agent’s instructions</h2>
          <p className="oa-sub">Your answers are saved. Oriant will check for open questions and prepare the design report.</p>
          <div><button type="button" className="oa-btn oa-btn--primary" disabled={busy} onClick={prepare}>
            <ClipboardList size={16} />{busy ? "Preparing…" : "Prepare design report"}</button></div>
        </>}
      </> : <>
        <h2 className="oa-h2">Design this agent</h2>
        <p>{proposal?.whyCustom || "Define the work this agent owns, the information it needs, and the decisions it must leave with your team."}</p>
        {typeof companyRule === "string" && companyRule && <div className={styles.propBlock}>
          <h3 className="oa-micro">From your company report</h3><p>{companyRule}</p>
        </div>}
        {Boolean(proposal?.missingInformation?.length) && <div>
          <h3 className="oa-micro">Decisions to confirm</h3>
          <ul>{proposal!.missingInformation!.map(item => <li key={item}>{item}</li>)}</ul>
        </div>}
        <div><button type="button" className="oa-btn oa-btn--primary" disabled={busy} onClick={start}>
          {busy ? "Opening…" : agent.realConfig?.designInterview ? "Resume design interview" : "Start design interview"}<ArrowRight size={15} />
        </button></div>
      </>}
      {error && <p role="alert" className="oa-sub">{error}</p>}
    </section>
    {groups && <div className={styles.rail}><AgentKnowledgePanel groups={groups} /></div>}
  </div>;
}
