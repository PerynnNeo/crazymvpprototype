"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, AudioLines, Check, CheckCheck, ChevronRight, FileText, Keyboard, Mic, MicOff, NotebookPen, Pencil, Phone, PhoneOff, RotateCcw, ShieldCheck, Workflow } from "lucide-react";
import BrandLogo from "@/components/brand/BrandLogo";
import type { CompanyReport } from "@/lib/contracts";
import { COMPANY_OPENING, emptyLiveDraft, LIVE_FIELDS, nextCompanyTurn, REQUIRED_LIVE_FIELDS, type LiveDraft, type LiveField } from "@/lib/live-discovery";
import { useDiscoveryCall } from "./useDiscoveryCall";
import { useBrightPathCall } from "./useBrightPathCall";
import { endBrightPathRehearsal, isHarborlineRehearsal, rehearsalFetch, type RehearsalCompany } from "@/lib/demo/brightpath-client";
import { HARBORLINE_BRIEF } from "@/lib/demo/harborline";
import styles from "./DiscoveryCall.module.css";

const api = "/api/onboarding/live";
const phases = ["Business", "Focus", "Workflow", "Approvals", "Brief"] as const;
type Phase = (typeof phases)[number];
type DraftSnapshot = { draft: LiveDraft; approvedRevision: number | null };
type ReportResult = { report: CompanyReport; sessionId: string; revision: number };
type DraftChanges = Partial<Record<LiveField, string>>;
type DraftEdit = { fields: LiveDraft["fields"]; changes: DraftChanges };

const labels: Record<LiveField, string> = {
  company_name: "Business name", company_intro: "What your business does", team_size: "Team size",
  organization_shape: "Who’s setting up Oriant", setup_builder: "Who will build the workflow",
  automation_scope: "Starting scope", business_area: "Business area",
  repetitive_task: "Task to improve", workflow_trigger: "What starts the work",
  workflow_steps: "Steps today", selected_tools: "Tools in use",
  workflow_data_inputs: "Information needed", handoffs: "People and handoffs",
  human_decisions: "Decisions that stay with a person", workflow_success: "What success looks like",
  proposed_work: "What Oriant could prepare",
};
const groupFields: Record<Phase, readonly LiveField[]> = {
  Business: ["company_name", "company_intro", "organization_shape", "team_size", "setup_builder"],
  Focus: ["automation_scope", "business_area", "repetitive_task"],
  Workflow: ["workflow_trigger", "workflow_steps", "selected_tools", "workflow_data_inputs", "handoffs"],
  Approvals: ["human_decisions", "proposed_work", "workflow_success"],
  Brief: ["company_name", "company_intro", "organization_shape", "team_size", "setup_builder", "automation_scope", "business_area", "repetitive_task",
    "workflow_trigger", "workflow_steps", "selected_tools", "workflow_data_inputs", "handoffs", "human_decisions", "proposed_work", "workflow_success"],
};
const phaseIcons = { Business: NotebookPen, Focus: Pencil, Workflow, Approvals: ShieldCheck, Brief: FileText };
const phaseTitles: Record<Phase, string> = {
  Business: "Your business", Focus: "Where to start", Workflow: "How the work happens", Approvals: "Who makes the call", Brief: "Your discovery brief",
};
const emptyNotes: Record<Phase, string> = {
  Business: "Your company description and team will appear here as you talk.",
  Focus: "Choose how much to take on, where to start and which task you want Oriant to help with.",
  Workflow: "Describe the last time this task happened to start mapping its steps.",
  Approvals: "Tell Oriant what it can prepare and which decisions need a person.",
  Brief: "Start the call or type your answers to build your brief.",
};

function changedPhase(before: LiveDraft, after: LiveDraft): Phase {
  const changed = (field: LiveField) => before.fields[field] !== after.fields[field];
  if (groupFields.Approvals.some(changed)) return "Approvals";
  if (groupFields.Workflow.some(changed)) return "Workflow";
  if (groupFields.Focus.some(changed)) return "Focus";
  return "Business";
}

function Caption({ text, owner }: { text: string; owner?: boolean }) {
  const line = useRef<HTMLParagraphElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (line.current && follow.current) line.current.scrollTop = line.current.scrollHeight;
  }, [text]);
  return <p ref={line} className={owner ? styles.caller : styles.assistant} onScroll={event => {
    const node = event.currentTarget;
    follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 8;
  }}>{owner && <span>You</span>}{text}</p>;
}

function Notes({ fields, phase, selectedStep, onSelectStep }: {
  fields: LiveDraft["fields"]; phase: Phase; selectedStep: string | null; onSelectStep?: (step: string) => void;
}) {
  const captured = groupFields[phase].filter(field => fields[field]?.trim());
  if (!captured.length) {
    return <div className={styles.empty}>
      <span className={styles.paper} aria-hidden="true"><i /><i /><i /></span>
      <p>{emptyNotes[phase]}</p>
    </div>;
  }
  return <dl className={styles.notes}>
    {captured.map(field => <div key={field} className={field === "human_decisions" ? styles.boundary : undefined}>
      <dt>{field === "human_decisions" && <ShieldCheck size={15} aria-hidden="true" />}{labels[field]}</dt>
      <dd>{field === "workflow_steps" ? <ol className={styles.flow}>
        {fields[field].split(/\n+/).filter(Boolean).map((step, i) => <li key={i}>{onSelectStep
          ? <button type="button" aria-pressed={step === selectedStep} onClick={() => onSelectStep(step)}>{step}</button>
          : step}</li>)}
      </ol> : fields[field]}</dd>
    </div>)}
  </dl>;
}

function ReportView({ report }: { report: CompanyReport }) {
  return <section className={styles.report} aria-label="Company report">
    <div className={styles.kicker}><FileText size={14} aria-hidden="true" /> Company report · Version {report.version}</div>
    <h2>{report.status === "approved" ? "Approved report" : "Review your report"}</h2>
    <p>{report.exec}</p>
    {report.constraints.length > 0 && <section className={styles.boundary}>
      <h3><ShieldCheck size={16} aria-hidden="true" /> Approval boundaries</h3>
      <ul>{report.constraints.map((item, i) => <li key={i}>{item}</li>)}</ul>
    </section>}
    {report.useCases.length > 0 && <section><h3>Proposed workflows</h3>
      <ul>{report.useCases.map((item, i) => <li key={i}><strong>{item.name}</strong> · {item.trigger}</li>)}</ul>
    </section>}
    <details className={styles.details}><summary>Full report details</summary>
      <dl className={styles.notes}>
        {report.history[0]?.t && <div><dt>Report source</dt><dd>{report.history[0].t}</dd></div>}
        {report.facts.map((item, i) => <div key={`fact-${i}`}><dt>{item.k}</dt><dd>{item.v}</dd></div>)}
        {report.processes.map((item, i) => <div key={`process-${i}`}><dt>{item.name}</dt><dd>{[item.trigger, item.owner, item.systems, item.freq].filter(Boolean).join(" · ")}</dd></div>)}
        {report.systems.map((item, i) => <div key={`system-${i}`}><dt>{item.name}</dt><dd>{item.use} · {item.status}</dd></div>)}
        {report.pain.map((item, i) => <div key={`pain-${i}`}><dt>{item.t}</dt><dd>{item.detail}</dd></div>)}
        {report.canvas.map((item, i) => <div key={`canvas-${i}`}><dt>{item.label}</dt><dd>{item.body}</dd></div>)}
      </dl>
    </details>
  </section>;
}

export default function DiscoveryCall({ company = null }: { company?: RehearsalCompany | null }) {
  const rehearsal = company === "brightpath";
  const companyNames = { brightpath: "BrightPath rehearsal", bakehouse: "Sunrise Bakehouse", harborline: "Harborline Property Management" };
  const [draft, setDraft] = useState(emptyLiveDraft);
  const latest = useRef(draft);
  const [report, setReport] = useState<ReportResult | null>(null);
  const [automatic, setAutomatic] = useState<Phase>("Business");
  const [pinned, setPinned] = useState<Phase | null>(null);
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [edit, setEdit] = useState<DraftEdit | null>(null);
  const [busy, setBusy] = useState<"restore" | "save" | "prepare" | "approve" | null>("restore");
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [dismissedCallError, setDismissedCallError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const asyncLock = useRef(false);

  const acceptDraft = useCallback((incoming: LiveDraft) => {
    if (incoming.revision < latest.current.revision) return;
    if (incoming.revision !== latest.current.revision) {
      setAutomatic(changedPhase(latest.current, incoming));
      setReport(null);
    }
    latest.current = incoming;
    setDraft(incoming);
  }, []);
  const liveCall = useDiscoveryCall({ draft, onDraft: acceptDraft });
  const sample = useBrightPathCall(draft, acceptDraft);
  const call = rehearsal ? sample : liveCall;
  const active = call.status !== "idle";
  const harborline = company === "harborline";
  const nextTurn = nextCompanyTurn(draft);
  const phase = pinned ?? (harborline || (active && !rehearsal) ? nextTurn?.phase ?? "Brief" : automatic);
  const Icon = phaseIcons[phase];
  const transitioning = call.status === "connecting" || call.status === "ending";
  const approved = report?.report.status === "approved";
  const locked = Boolean(busy) || restoreFailed;
  const hasFacts = LIVE_FIELDS.some(field => Boolean(draft.fields[field]));
  const missing = REQUIRED_LIVE_FIELDS.filter(field => !draft.fields[field]?.trim());
  const showPrepareShortcut = harborline && !nextTurn && !active && !report;
  const status = call.status === "connecting" ? "Connecting…" : call.status === "ending" ? "Ending call…" :
    call.status === "connected" ? (call.muted ? "Microphone muted" : "In call") : approved ? "Call complete" :
    harborline && !nextTurn ? "Ready for review" : hasFacts ? "Ready to resume" : "Ready when you are";

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store" as const, signal: controller.signal };
    async function restore() {
      setBusy("restore");
      setRestoreFailed(false);
      try {
        const [draftResponse, reportResponse] = await Promise.all([
          rehearsalFetch(`${api}/draft`, options), rehearsalFetch(`${api}/report`, options),
        ]);
        if (!draftResponse.ok || !reportResponse.ok) throw new Error("We couldn’t load your saved discovery. Retry to continue.");
        const [snapshot, result] = await Promise.all([draftResponse.json(), reportResponse.json()]) as [DraftSnapshot, ReportResult | { report: null; revision: number }];
        if (controller.signal.aborted) return;
        if (snapshot.approvedRevision != null && (result.report?.status !== "approved" || result.revision !== snapshot.approvedRevision)) {
          throw new Error("Your discovery was approved. Retry to load the approved report.");
        }
        acceptDraft(snapshot.draft);
        if (result.report && result.revision === latest.current.revision) {
          setReport(result);
          setPinned("Brief");
          if (result.report.status === "approved") setEdit(null);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setRestoreFailed(true);
        setError(cause instanceof Error ? cause.message : "Couldn’t load discovery.");
      } finally {
        if (!controller.signal.aborted) setBusy(null);
      }
    }
    void restore();
    return () => controller.abort();
  }, [acceptDraft, retry]);

  function startEditing(target: Phase) {
    setError("");
    setDismissedCallError(call.error);
    setPinned(target);
    setEdit({ fields: latest.current.fields, changes: {} });
  }

  async function restoreApprovedReport() {
    if (active) await call.end();
    setAnnouncement("This report was approved in another window.");
    setRetry(count => count + 1);
  }

  async function saveChanges(pending: DraftEdit, sampleField?: LiveField) {
    if (asyncLock.current) return;
    if (sampleField && !isHarborlineRehearsal()) {
      setError("Reopen the Harborline walkthrough to use Leah’s answers.");
      return;
    }
    const changes: DraftChanges = {};
    for (const field of LIVE_FIELDS) {
      const typed = pending.changes[field]?.trim();
      if (typed !== undefined && typed !== pending.fields[field]) changes[field] = typed;
    }
    if (!Object.keys(changes).length) { setEdit(null); return; }
    asyncLock.current = true;
    setBusy("save");
    setError("");
    try {
      const init = await rehearsalFetch(`${api}/draft`, { method: "POST", cache: "no-store" });
      const initBody = await init.json();
      if (!init.ok) throw new Error(initBody.error || "Couldn’t open your draft.");
      const current: LiveDraft = initBody.draft;
      acceptDraft(current);
      if (initBody.approvedRevision != null) return await restoreApprovedReport();
      if (sampleField && nextCompanyTurn(current)?.field !== sampleField) {
        setPinned(null);
        setAnnouncement("The question changed. Your latest answers are saved.");
        return;
      }
      const overlapping = LIVE_FIELDS.filter(field => changes[field] !== undefined && current.fields[field] !== pending.fields[field] && changes[field] !== current.fields[field]);
      if (overlapping.length) {
        setEdit({ fields: current.fields, changes });
        throw new Error(`The call updated ${overlapping.map(field => labels[field].toLowerCase()).join(", ")}. Check your wording and save again to use your edit.`);
      }
      const response = await rehearsalFetch(`${api}/draft`, {
        method: "PATCH", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: current.revision, operationId: crypto.randomUUID(), changes }),
      });
      const body = await response.json();
      if (body.draft) acceptDraft(body.draft);
      if (!response.ok) {
        if (body.approvedRevision != null) return await restoreApprovedReport();
        throw new Error(body.error || "Couldn’t save your notes.");
      }
      setEdit(null);
      if (sampleField) {
        const next = nextCompanyTurn(body.draft);
        setPinned(null);
        setDismissedCallError(call.error);
        setAnnouncement(next ? `Sample answer saved. ${next.question}` : "Last answer saved. Your discovery brief is ready to review.");
        liveCall.speakPrompt(next?.question ?? "Your discovery brief is ready. You can end the call and review it.");
      } else {
        setAnnouncement("Your edits are saved.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save your notes.");
    } finally {
      asyncLock.current = false;
      setBusy(null);
    }
  }

  async function updateReport(action: "prepare" | "approve") {
    if (asyncLock.current || active || edit) return;
    asyncLock.current = true;
    setBusy(action);
    setError("");
    const revision = latest.current.revision;
    try {
      const response = await rehearsalFetch(`${api}/report`, {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (response.status === 409) setRetry(count => count + 1);
        throw new Error(body.error || "Couldn’t update the company report.");
      }
      if (latest.current.revision !== revision || body.revision !== revision) {
        throw new Error("The brief changed. Review the latest answers and prepare the report again.");
      }
      setReport(body);
      setAnnouncement(action === "approve" ? "Your report is approved." : "Your company report is ready to review.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t update the company report.");
    } finally {
      asyncLock.current = false;
      setBusy(null);
    }
  }

  async function endCall() {
    await call.end();
    if (!edit && LIVE_FIELDS.some(field => latest.current.fields[field])) setPinned("Brief");
  }

  const prepareReportButton = <button type="button" className={styles.primary} disabled={locked || active || Boolean(edit) || missing.length > 0} onClick={() => {
    setPinned("Brief");
    void updateReport("prepare");
  }}><FileText size={17} />{busy === "prepare" ? "Preparing report…" : "Prepare company report"}</button>;

  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <Link href="/" aria-label="Oriant home" className={styles.brand}><BrandLogo size={23} /></Link>
        <span className={styles.divider} aria-hidden="true" /><h1>Discovery call</h1>
        <nav className={styles.entryLinks} aria-label="Discovery options">
          {company ? <a className={styles.guided} href="/app/onboarding" onClick={endBrightPathRehearsal}>{harborline ? "Try your own business" : "Exit walkthrough"} <ArrowRight size={15} aria-hidden="true" /></a> : <>
            <a className={styles.guided} href="/app/onboarding?demo=harborline">Try the Harborline demo</a>
            <Link className={styles.guided} href="/app/onboarding/guided">Guided form <ArrowRight size={15} aria-hidden="true" /></Link>
          </>}
        </nav>
      </div>
    </header>

    <div className={styles.workspace}>
      <section className={styles.conversation} aria-label="Call with Oriant">
        <div className={styles.callStatus} role="status"><span data-connected={call.status === "connected"} />{company ? companyNames[company] + " · " : ""}{status}</div>
        <div className={styles.orb} data-active={call.status === "connected" && !call.muted} aria-hidden="true">
          <AudioLines className={styles.orbMark} strokeWidth={1.3} />
        </div>
        <p className={styles.kicker}>{active ? rehearsal ? `Oriant · Question ${sample.question} of ${sample.total}` : "Oriant · Live captions" : "Oriant"}</p>
        {active && call.assistantCaption ? <Caption text={call.assistantCaption} /> :
          <p className={styles.prompt}>{approved ? "Your discovery report is ready for planning." : harborline ? nextTurn?.question ?? "Your discovery brief is ready to review." : hasFacts ? "Shall we pick up where we left off?" : COMPANY_OPENING}</p>}
        {active && call.userCaption && <Caption text={call.userCaption} owner />}
        {!active && !approved && <p className={styles.helper}>{harborline && report ? "Review your company report and approve it when you’re ready to open Planner." : harborline
          ? nextTurn ? "Speak with Oriant, type your own notes, or use Leah’s sample answer for this question." : "Review the saved answers, then prepare the company report."
          : hasFacts ? "Continue the conversation or review the details you’ve captured." : "Start with what your company does and who you serve. Oriant will ask where you’d like help next."}</p>}
        {call.error && call.error !== dismissedCallError && !approved && <p role="alert" className={styles.error}>{call.error}</p>}
        {!approved && <div className={styles.controls} data-active={active}>
          {active && rehearsal ? <>
            <button type="button" className={styles.primary} disabled={sample.saving} onClick={() => {
              setPinned(null);
              if (!sample.answered) void sample.answer();
              else if (sample.question === sample.total) void endCall();
              else sample.next();
            }}>{sample.saving ? "Saving…" : !sample.answered ? "Use Sarah’s answer" : sample.question === sample.total ? "Review company brief" : "Next question"} <ChevronRight size={16} /></button>
            {typeof window !== "undefined" && "speechSynthesis" in window && <button type="button" className={styles.secondary} onClick={sample.toggleMute}>{sample.muted ? "Read aloud" : "Mute audio"}</button>}
          </> : active ? <>
            <button type="button" className={styles.secondary} disabled={call.status !== "connected"} onClick={call.toggleMute} aria-pressed={call.muted}>
              {call.muted ? <MicOff size={17} /> : <Mic size={17} />}{call.muted ? "Unmute" : "Mute"}
            </button>
            <button type="button" className={styles.end} disabled={call.status === "ending"} onClick={() => void endCall()}><PhoneOff size={17} />End call</button>
          </> : <>
            {showPrepareShortcut && prepareReportButton}
            <button type="button" className={showPrepareShortcut ? styles.secondary : styles.primary} disabled={locked || Boolean(edit)} onClick={() => { setError(""); setDismissedCallError(""); setPinned(null); void call.start(); }}>
              <Phone size={17} />{hasFacts ? "Resume call" : rehearsal ? "Start rehearsal call" : "Call Oriant"}
            </button>
            <button type="button" className={styles.secondary} disabled={locked || Boolean(edit)} onClick={() => startEditing(company === "harborline" && phase === "Business" && !hasFacts ? "Brief" : phase)}>
              <Keyboard size={18} />Type instead
            </button>
          </>}
        </div>}
        {harborline && nextTurn && !approved && !edit && <section className={styles.sampleAnswer} aria-label="Harborline sample answer">
          <h3>{active ? nextTurn.question : "Leah’s sample answer"}</h3>
          <p>{HARBORLINE_BRIEF[nextTurn.field]}</p>
          <button type="button" className={styles.secondary} disabled={locked || transitioning} onClick={() => void saveChanges({
            fields: draft.fields, changes: { [nextTurn.field]: HARBORLINE_BRIEF[nextTurn.field] },
          }, nextTurn.field)}>Use sample answer <ChevronRight size={16} aria-hidden="true" /></button>
        </section>}
        {!active && !approved && <p className={styles.privacy}>{rehearsal ? "Follow Sarah’s prepared conversation or type your own notes. Your rehearsal stays in this tab." : "Starting a call shares microphone audio with OpenAI. Oriant saves your discovery notes."}</p>}
      </section>

      <section className={styles.sheet} aria-label="Discovery workspace">
        <nav className={styles.phases} aria-label="Discovery phases">{phases.map(item =>
          <button key={item} type="button" disabled={Boolean(edit) || locked} aria-current={phase === item ? "step" : undefined}
            onClick={() => { setPinned(item); setError(""); }}>{item}</button>)}</nav>
        <div className={styles.content}>
          {(phase !== "Brief" || !report || edit) && <>
            <div className={styles.heading}>
              <span className={styles.icon}><Icon size={21} strokeWidth={1.6} aria-hidden="true" /></span>
              {draft.revision > 0 && <span className={styles.saved}><CheckCheck size={14} />Saved</span>}
            </div>
            <h2>{phase === "Business" && draft.fields.company_name ? draft.fields.company_name : phaseTitles[phase]}</h2>
          </>}
          {edit ? <form className={styles.editor} onSubmit={event => { event.preventDefault(); void saveChanges(edit); }}>
            {company === "harborline" && phase === "Brief" && !active && !hasFacts && !Object.keys(edit.changes).length &&
              <button type="button" className={styles.secondary} onClick={() => setEdit({ ...edit, changes: { ...HARBORLINE_BRIEF } })}>Use Leah’s brief</button>}
            {groupFields[phase].map((field, index) => <label key={field}>
              <span id={`discovery-label-${field}`}>{labels[field]}</span>
              <textarea aria-labelledby={`discovery-label-${field}`} autoFocus={index === 0} rows={["workflow_steps", "human_decisions", "company_intro"].includes(field) ? 3 : 2}
                maxLength={field === "workflow_steps" ? 8000 : 2400}
                value={edit.changes[field] ?? draft.fields[field] ?? ""} onFocus={() => { if (!rehearsal) liveCall.focusField(field); }}
                disabled={busy === "save"} onChange={event => {
                  const value = event.target.value;
                  setEdit(current => current && ({ ...current, changes: { ...current.changes, [field]: value } }));
                }} />
              {(field === "workflow_steps" || field === "selected_tools") && <small>One {field === "workflow_steps" ? "step" : "tool"} per line.</small>}
            </label>)}
            <div className={styles.row}>
              <button className={styles.primary} disabled={Boolean(busy) || transitioning}><Check size={16} />{busy === "save" ? "Saving…" : "Save notes"}</button>
              <button type="button" className={styles.secondary} disabled={Boolean(busy)} onClick={() => { setEdit(null); setError(""); }}>Cancel</button>
            </div>
          </form> : phase === "Brief" && report ? <>
            <ReportView report={report.report} />
            <div className={styles.row}>
              {approved ? <a className={styles.primary} href={`/app/planner?sessionId=${encodeURIComponent(report.sessionId)}`}>Open Planner <ArrowRight size={16} /></a> : <>
                <button type="button" className={styles.primary} disabled={locked || active} onClick={() => void updateReport("approve")}>{busy === "approve" ? "Approving…" : "Approve and send to Planner"}<ArrowRight size={16} /></button>
                <button type="button" className={styles.secondary} disabled={locked} onClick={() => startEditing("Brief")}><Pencil size={15} />Edit brief</button>
              </>}
            </div>
          </> : <>
            <Notes fields={draft.fields} phase={phase} selectedStep={selectedStep} onSelectStep={!rehearsal && liveCall.status === "connected" ? step => {
              setPinned(phase);
              setSelectedStep(step);
              liveCall.focusField("workflow_steps", step);
            } : undefined} />
            {phase === "Brief" && !approved && <>
              {missing.length > 0 && <p className={styles.hint}>To prepare your report, add {missing.map(field => labels[field].toLowerCase()).join(", ")}.</p>}
              {active && <p className={styles.hint}>End the call when you’re ready to prepare the report.</p>}
              {!showPrepareShortcut && prepareReportButton}
            </>}
            <div className={styles.sheetActions}>
              {!approved && <button type="button" className={styles.textButton} disabled={locked} onClick={() => startEditing(phase)}><Pencil size={14} />{phase === "Brief" ? "Edit brief" : "Edit notes"}</button>}
              {active && pinned && <button type="button" className={styles.textButton} onClick={() => setPinned(null)}><AudioLines size={15} />Follow conversation</button>}
              {!active && phase !== "Brief" && hasFacts && <button type="button" className={styles.textButton} disabled={locked} onClick={() => setPinned("Brief")}>Review brief <ChevronRight size={15} /></button>}
            </div>
          </>}
          {error && <div className={styles.error} role="alert">{error}{restoreFailed && <button type="button" onClick={() => { setError(""); setRetry(count => count + 1); }}><RotateCcw size={14} />Retry</button>}</div>}
        </div>
      </section>
    </div>
    <p role="status" className={styles.srOnly}>{active ? `${phase} workspace. ` : ""}{announcement}</p>
  </main>;
}
