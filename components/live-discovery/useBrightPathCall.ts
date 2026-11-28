"use client";

import { useEffect, useRef, useState } from "react";
import { rehearsalFetch } from "@/lib/demo/brightpath-client";
import type { LiveDraft, LiveField } from "@/lib/live-discovery";

type Exchange = { question: string; answer: string; notes: Partial<Record<LiveField, string>> };
const exchanges: Exchange[] = [
  {
    question: "What’s one job your team keeps doing by hand?",
    answer: "I’m Sarah. BrightPath has 18 people doing home maintenance in Singapore. We handle about 650 requests a month. When a serious complaint comes in, I’m chasing three teams just to find out what happened.",
    notes: { company_name: "BrightPath Home Services", company_intro: "Residential maintenance and recurring service plans in Singapore.", team_size: "18", repetitive_task: "Coordinate serious complaints across Customer Care, Field Operations and Finance." },
  },
  {
    question: "Take me through the last complaint. What happened first, and what did the team do next?",
    answer: "Mrs Wong messaged after her aircon visit was rescheduled twice. Priya checked the customer record and job, asked Operations for the technician’s notes, then asked Finance to check the invoice. Only then could she bring me a response.",
    notes: { workflow_trigger: "A customer reports a serious service failure by email or WhatsApp.", workflow_steps: "Customer Care reviews the complaint and job history.\nField Operations supplies the technician’s account.\nFinance confirms the invoice and payment.\nSarah reviews the proposed resolution." },
  },
  {
    question: "Where does that evidence live, and who fills in the missing pieces?",
    answer: "The message is in Gmail or WhatsApp. Priya reads HubSpot and the job record. Operations gets the technician on Slack, and Finance uses QuickBooks. I need their accounts together in one place.",
    notes: { selected_tools: "Gmail\nWhatsApp Business\nHubSpot\nSlack\nQuickBooks", workflow_data_inputs: "The complaint, customer history, job record, technician notes and invoice status.", handoffs: "Customer Care → Field Operations → Finance → Sarah Chen, owner." },
  },
  {
    question: "What can Oriant prepare, and which decisions do you keep?",
    answer: "Prepare the case and draft a reply. A refund above $100 or a change to a confirmed appointment needs human approval. For a serious complaint, I want to see the proposed remedy before anyone promises it to the customer.",
    notes: { human_decisions: "Refunds above $100 and changes to a confirmed appointment need human approval. Sarah approves every proposed remedy for a serious complaint before customer contact.", proposed_work: "Gather a decision-ready complaint file and draft a resolution for Sarah.", workflow_success: "One complete case reaches Sarah within hours, with a considered customer response within one business day of her decision." },
  },
];

export function useBrightPathCall(draft: LiveDraft, onDraft: (draft: LiveDraft) => void) {
  const [index, setIndex] = useState<number | null>(null);
  const [answered, setAnswered] = useState(false);
  const [saving, setSaving] = useState(false);
  const [muted, setMuted] = useState(true);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const speech = useRef(false);
  const exchange = index === null ? null : exchanges[index];

  function stopSpeech() {
    if (speech.current) window.speechSynthesis?.cancel();
    speech.current = false;
  }
  useEffect(() => stopSpeech, []);
  function speak(text: string, enabled = !muted) {
    stopSpeech();
    if (enabled && window.speechSynthesis) {
      const line = new SpeechSynthesisUtterance(text);
      line.lang = "en-SG";
      line.rate = 1;
      speech.current = true;
      window.speechSynthesis.speak(line);
    }
  }
  function start() {
    const missing = exchanges.findIndex(item => Object.keys(item.notes).some(key => !draft.fields[key as LiveField]?.trim()));
    const first = missing < 0 ? 0 : missing;
    setIndex(first);
    setError("");
    setAnswered(false);
    speak(exchanges[first].question);
  }
  function end() {
    stopSpeech();
    setIndex(null);
    setAnswered(false);
  }
  async function answer() {
    if (!exchange || lock.current || answered) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const url = "/api/onboarding/live/draft";
      const opened = await rehearsalFetch(url, { method: "POST" });
      if (!opened.ok) throw new Error();
      const { draft: current } = await opened.json() as { draft: LiveDraft };
      const changes = Object.fromEntries(Object.entries(exchange.notes).filter(([key]) => !current.fields[key as LiveField]?.trim()));
      if (Object.keys(changes).length) {
        const result = await rehearsalFetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision: current.revision, operationId: crypto.randomUUID(), changes }) });
        if (!result.ok) throw new Error();
        onDraft((await result.json()).draft);
      } else onDraft(current);
      setAnswered(true);
      speak(exchange.answer);
    } catch {
      setError("This answer could not be saved. Try it again.");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  function next() {
    if (index === null || !answered || index >= exchanges.length - 1) return;
    setAnswered(false);
    setIndex(index + 1);
    speak(exchanges[index + 1].question);
  }
  function toggleMute() {
    if (!muted) stopSpeech();
    else if (exchange) speak(answered ? exchange.answer : exchange.question, true);
    setMuted(!muted);
  }
  return { start, end, toggleMute, muted, status: index === null ? "idle" as const : "connected" as const,
    error, question: index === null ? 0 : index + 1, total: exchanges.length, answered, saving, answer, next,
    userCaption: answered ? exchange?.answer : "", assistantCaption: exchange?.question };
}
