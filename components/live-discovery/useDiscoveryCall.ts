"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveDraft, LiveField } from "@/lib/live-discovery";
import { DraftTool } from "./draftTool";

type Status = "idle" | "connecting" | "connected" | "ending";
type Fragment = { start: number; end: number; text: string };
type Call = {
  controller: AbortController;
  audio: HTMLAudioElement;
  stream?: MediaStream;
  peer?: RTCPeerConnection;
  channel?: RTCDataChannel;
  tools?: DraftTool;
  callToken?: string;
  startupTimer?: ReturnType<typeof setTimeout>;
  networkTimer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
  acknowledgeClose?: () => void;
};

const DRAFT_URL = "/api/onboarding/live/draft";

function send(call: Call, event: object) {
  if (call.channel?.readyState === "open") call.channel.send(JSON.stringify(event));
}

function askToClose(call: Call) {
  try { send(call, { type: "session.close" }); }
  catch { /* Closing the peer below also signals a lost transport. */ }
}

function dispose(call: Call) {
  clearTimeout(call.startupTimer);
  clearTimeout(call.networkTimer);
  call.controller.abort();
  call.stream?.getTracks().forEach(track => track.stop());
  call.audio.pause();
  call.audio.srcObject = null;
  call.channel?.close();
  call.peer?.close();
  call.acknowledgeClose?.();
}

function waitForIce(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    function finish(error?: Error) {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", changed);
      signal.removeEventListener("abort", aborted);
      if (error) reject(error); else resolve();
    }
    function changed() { if (peer.iceGatheringState === "complete") finish(); }
    function aborted() { finish(new Error("Call ended.")); }
    const timer = setTimeout(() => finish(new Error("Could not reach the voice network. Try another connection or continue typing.")), 8000);
    peer.addEventListener("icegatheringstatechange", changed);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted(); else changed();
  });
}

function limitedWait(work: Promise<unknown>, timeout: number): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeout);
    work.then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(false); });
  });
}

function caption(fragments: Fragment[], part: Fragment) {
  fragments.push(part);
  fragments.sort((a, b) => a.start - b.start);
  let start = fragments.length - 1;
  while (start > 0 && fragments[start].start - fragments[start - 1].end < 1500) start--;
  fragments.splice(0, Math.max(start, fragments.length - 80));
  return fragments.map(f => f.text).join("").slice(-500);
}

export function useDiscoveryCall({ draft, onDraft }: { draft: LiveDraft; onDraft: (value: LiveDraft) => void }) {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [userCaption, setUserCaption] = useState("");
  const [assistantCaption, setAssistantCaption] = useState("");
  const active = useRef<Call | null>(null);
  const latest = useRef(draft);
  const publish = useRef(onDraft);
  publish.current = onDraft;

  useEffect(() => {
    const previous = latest.current;
    if (active.current && draft.revision < previous.revision) return;
    latest.current = draft;
    if (draft.revision <= previous.revision) return;
    const call = active.current;
    if (!call) return;
    call.tools?.sync(draft);
    const changed = Object.entries(draft.fields).filter(([key, value]) => value !== previous.fields[key as LiveField]);
    if (changed.length) send(call, { type: "session.thinking.append", delegation_id: null,
      content: ("The owner edited these saved fields on screen: " + JSON.stringify(Object.fromEntries(changed))).slice(0, 450) });
  }, [draft]);

  const release = useCallback((call: Call, message?: string) => {
    if (active.current !== call) return;
    active.current = null;
    if (message && !call.closing) askToClose(call);
    dispose(call);
    setStatus("idle");
    setMuted(false);
    if (message) setError(message);
  }, []);

  const end = useCallback(async () => {
    const call = active.current;
    if (!call) return;
    if (call.closing) return call.closing;
    setStatus("ending");
    call.stream?.getAudioTracks().forEach(track => track.stop());
    // Disconnecting while requesting permission or ICE gathering must be immediate.
    if (call.channel?.readyState !== "open") { release(call); return; }
    call.closing = (async () => {
      const saved = await limitedWait(call.tools?.finishPending() ?? Promise.resolve(), 9000);
      if (active.current !== call) return;
      const closed = new Promise<void>(resolve => { call.acknowledgeClose = resolve; });
      askToClose(call);
      await limitedWait(closed, 2200);
      release(call, saved ? undefined : "The call ended before the last update could be verified. Review the saved brief.");
    })();
    return call.closing;
  }, [release]);

  useEffect(() => {
    const leave = () => {
      const call = active.current;
      if (!call) return;
      active.current = null;
      askToClose(call);
      dispose(call);
    };
    const hide = () => { leave(); setStatus("idle"); setMuted(false); };
    window.addEventListener("pagehide", hide);
    return () => { window.removeEventListener("pagehide", hide); leave(); };
  }, []);

  const start = useCallback(async () => {
    if (active.current) return;
    setError("");
    setUserCaption("");
    setAssistantCaption("");
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      setError("Voice needs a browser with microphone support on HTTPS or localhost. You can still type your answers.");
      return;
    }
    const call: Call = { controller: new AbortController(), audio: new Audio() };
    call.audio.autoplay = true;
    active.current = call;
    setStatus("connecting");
    const current = () => active.current === call && !call.controller.signal.aborted;
    const fail = (message: string) => release(call, message);
    call.startupTimer = setTimeout(() => fail("The call did not connect in time. Check microphone access or continue typing."), 40_000);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      call.stream = stream;
      const init = await fetch(DRAFT_URL, { method: "POST", signal: call.controller.signal, cache: "no-store" });
      const initial = await init.json();
      if (!init.ok || !initial.draft) throw new Error(initial.error || "Could not open your discovery draft.");
      if (!current()) return;
      latest.current = initial.draft;
      publish.current(initial.draft);

      const peer = new RTCPeerConnection();
      call.peer = peer;
      const channel = peer.createDataChannel("oai-events");
      call.channel = channel;
      peer.ontrack = ({ track }) => {
        if (!current()) return;
        call.audio.srcObject = new MediaStream([track]);
        void call.audio.play().catch(() => { if (current()) setError("Your browser blocked call audio. Captions are available below."); });
      };
      stream.getAudioTracks().forEach(track => {
        peer.addTrack(track, stream);
        track.onended = () => { if (current()) fail("Microphone disconnected. Your saved draft is ready to resume."); };
      });
      const fragments = { input: [] as Fragment[], output: [] as Fragment[] };
      call.tools = new DraftTool(latest.current, {
        send: event => { if (current()) send(call, event); },
        warn: message => { if (current()) setError(message); },
        publish: updated => {
          if (!current() || updated.revision < latest.current.revision) return;
          latest.current = updated;
          publish.current(updated);
        },
        write: async (baseRevision, operationId, changes) => {
          if (!current() || !call.callToken) throw new Error("Call has ended");
          const response = await fetch(DRAFT_URL, { method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ baseRevision, operationId, changes, callToken: call.callToken }),
            signal: AbortSignal.any([call.controller.signal, AbortSignal.timeout(8000)]) });
          if (response.status === 410) fail("This call was replaced by a newer call. Reopen your brief to see the latest changes.");
          const data = await response.json();
          return { status: response.status, draft: data.draft as LiveDraft | undefined };
        },
      });
      channel.onmessage = ({ data }) => {
        if (!current() || typeof data !== "string") return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (!event || typeof event.type !== "string") return;
        if (event.type === "session.started") {
          clearTimeout(call.startupTimer);
          if (!call.closing) setStatus("connected");
        } else if (event.type === "session.closed") {
          call.acknowledgeClose?.();
          if (!call.closing) fail("The call ended. Your saved brief is ready to resume.");
        } else if (event.type === "error") {
          if (event.error?.code === "responses_validation_failed") fail("The OpenAI project could not enable the draft tool. Check its delegated model access or continue typing.");
          else setError("A voice request could not finish. Check your saved draft or try again.");
        } else if (event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") {
          if (typeof event.delta !== "string" || typeof event.start_ms !== "number" || typeof event.end_ms !== "number") return;
          const input = event.type === "session.input_transcript.delta";
          const text = caption(input ? fragments.input : fragments.output, { text: event.delta, start: event.start_ms, end: event.end_ms });
          if (input) setUserCaption(text); else setAssistantCaption(text);
        } else {
          call.tools?.receive(event);
        }
      };
      channel.onclose = () => {
        call.acknowledgeClose?.();
        if (current() && !call.closing) fail("The voice connection closed. You can resume from the saved brief.");
      };
      peer.onconnectionstatechange = () => {
        clearTimeout(call.networkTimer);
        if (!current() || call.closing) return;
        if (peer.connectionState === "failed") fail("The voice connection failed. Your saved brief is ready to resume.");
        if (peer.connectionState === "disconnected") call.networkTimer = setTimeout(() => fail("Connection lost. Resume the call or continue typing."), 6000);
      };
      await peer.setLocalDescription(await peer.createOffer());
      await waitForIce(peer, call.controller.signal);
      if (!current()) return;
      const response = await fetch("/api/onboarding/live/session", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: peer.localDescription?.sdp }), signal: call.controller.signal,
      });
      const result = await response.json();
      if (!response.ok || !result.sdp || !result.callToken) throw new Error(result.error || "Could not connect to Oriant.");
      if (!current()) return;
      call.callToken = result.callToken;
      await peer.setRemoteDescription({ type: "answer", sdp: result.sdp });
    } catch (cause) {
      if (!current()) return;
      const message = cause instanceof Error && cause.name === "NotAllowedError"
        ? "Microphone access was declined. You can type in the same brief or allow microphone access and call again."
        : cause instanceof Error ? cause.message : "The call could not connect.";
      fail(message);
    }
  }, [release]);

  const toggleMute = useCallback(() => {
    const tracks = active.current?.stream?.getAudioTracks();
    if (!tracks?.length) return;
    const next = tracks[0].enabled;
    tracks.forEach(track => { track.enabled = !next; });
    setMuted(next);
  }, []);

  const focusField = useCallback((field: LiveField, selectedStep?: string) => {
    const call = active.current;
    if (call) send(call, { type: "session.thinking.append", delegation_id: null,
      content: selectedStep && field === "workflow_steps"
        ? "The owner selected this workflow step on screen: " + selectedStep.slice(0, 350)
        : `The owner is looking at the ${field} field. Its saved value is: ${latest.current.fields[field].slice(0, 350) || "(empty)"}` });
  }, []);

  return { start, end, toggleMute, focusField, muted, status, error, userCaption, assistantCaption };
}
