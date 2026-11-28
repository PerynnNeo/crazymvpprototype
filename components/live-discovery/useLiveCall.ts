"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveEnvelope } from "./liveDelegations";

interface ToolSink {
  receive(event: LiveEnvelope): void;
  finishPending(): Promise<void>;
}

export type LiveBridge = {
  signal: AbortSignal;
  current: () => boolean;
  send: (event: object) => void;
  warn: (message: string) => void;
  fail: (message: string) => void;
};
type PrepareCall = (bridge: LiveBridge) => Promise<{
  tools: ToolSink;
  negotiate: (sdp: string, signal: AbortSignal) => Promise<string>;
}>;

type Status = "idle" | "connecting" | "connected" | "ending";
type Fragment = { start: number; end: number; text: string };
type Call = {
  controller: AbortController;
  audio: HTMLAudioElement;
  stream?: MediaStream;
  peer?: RTCPeerConnection;
  channel?: RTCDataChannel;
  tools?: ToolSink;
  startupTimer?: ReturnType<typeof setTimeout>;
  networkTimer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
  acknowledgeClose?: () => void;
};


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

export function useLiveCall() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [userCaption, setUserCaption] = useState("");
  const [assistantCaption, setAssistantCaption] = useState("");
  const active = useRef<Call | null>(null);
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
      release(call, saved ? undefined : "The call ended before the last update could be verified. Review your saved answers.");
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

  const start = useCallback(async (prepare: PrepareCall) => {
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
      const session = await prepare({
        signal: call.controller.signal, current, fail,
        send: event => { if (current()) send(call, event); },
        warn: message => { if (current()) setError(message); },
      });
      if (!current()) return;
      call.tools = session.tools;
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
        track.onended = () => { if (current()) fail("Microphone disconnected. You can resume with your saved answers."); };
      });
      const fragments = { input: [] as Fragment[], output: [] as Fragment[] };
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
          if (!call.closing) fail("The call ended. You can resume with your saved answers.");
        } else if (event.type === "error") {
          if (event.error?.code === "responses_validation_failed") fail("The OpenAI project could not enable the Live tools. Check its delegated model access or continue typing.");
          else setError("A voice request could not finish. Check your saved answers or try again.");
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
        if (current() && !call.closing) fail("The voice connection closed. You can resume with your saved answers.");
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
      const sdp = await session.negotiate(peer.localDescription!.sdp, call.controller.signal);
      if (!current()) return;
      await peer.setRemoteDescription({ type: "answer", sdp });
    } catch (cause) {
      if (!current()) return;
      const message = cause instanceof Error && cause.name === "NotAllowedError"
        ? "Microphone access was declined. You can type instead or allow microphone access and call again."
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

  const sendContext = useCallback((content: string) => {
    if (active.current) send(active.current, { type: "session.thinking.append", delegation_id: null, content });
  }, []);

  const speakPrompt = useCallback((content: string) => {
    const call = active.current;
    if (call && !call.closing) send(call, { type: "session.commentary.append", delegation_id: null, content });
  }, []);

  return { start, end, toggleMute, sendContext, speakPrompt, muted, status, error, userCaption, assistantCaption };
}
