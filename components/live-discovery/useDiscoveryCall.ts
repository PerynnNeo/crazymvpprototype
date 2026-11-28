"use client";

import { useEffect, useRef } from "react";
import { usesPresentationCall, rehearsalFetch } from "@/lib/demo/brightpath-client";
import type { LiveDraft, LiveField } from "@/lib/live-discovery";
import { DraftTool } from "./draftTool";
import { useLiveCall } from "./useLiveCall";

const DRAFT_URL = "/api/onboarding/live/draft";

export function useDiscoveryCall({ draft, onDraft }: { draft: LiveDraft; onDraft: (value: LiveDraft) => void }) {
  const { start: connect, sendContext, ...call } = useLiveCall();
  const latest = useRef(draft);
  const tool = useRef<DraftTool | null>(null);
  const publish = useRef(onDraft);
  publish.current = onDraft;
  useEffect(() => {
    const previous = latest.current;
    if (draft.revision <= previous.revision) return;
    latest.current = draft;
    tool.current?.sync(draft);
    const changed = Object.entries(draft.fields).filter(([key, value]) => value !== previous.fields[key as LiveField]);
    if (changed.length) sendContext(("The owner edited these saved fields on screen: " + JSON.stringify(Object.fromEntries(changed))).slice(0, 450));
  }, [draft, sendContext]);

  const start = () => connect(async bridge => {
    const presentation = usesPresentationCall();
    const init = await rehearsalFetch(DRAFT_URL, { method: "POST", signal: bridge.signal, cache: "no-store" });
    const initial = await init.json();
    if (!init.ok || !initial.draft) throw new Error(initial.error || "Could not open your discovery draft.");
    if (!bridge.current()) throw new Error("Call ended.");
    latest.current = initial.draft;
    publish.current(initial.draft);
    let callToken: string | undefined;
    const tools = new DraftTool(initial.draft, {
      send: bridge.send, warn: bridge.warn,
      publish: updated => {
        if (!bridge.current() || updated.revision < latest.current.revision) return;
        latest.current = updated;
        publish.current(updated);
      },
      write: async (baseRevision, operationId, changes) => {
        if (!bridge.current() || (!presentation && !callToken)) throw new Error("Call has ended.");
        const response = await rehearsalFetch(DRAFT_URL, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision, operationId, changes, callToken }),
          signal: AbortSignal.any([bridge.signal, AbortSignal.timeout(8000)]),
        });
        if (response.status === 410) bridge.fail("This call was replaced by a newer call. Reopen your brief to see the latest changes.");
        const data = await response.json();
        return { status: response.status, draft: data.draft as LiveDraft | undefined };
      },
    });
    tool.current = tools;
    return { tools, async negotiate(sdp, signal) {
      const url = presentation ? "/api/onboarding/live/presentation" : "/api/onboarding/live/session";
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(presentation ? { sdp, draft: latest.current } : { sdp }), signal });
      const result = await response.json();
      if (!response.ok || !result.sdp || (!presentation && !result.callToken)) throw new Error(result.error || "Could not connect to Oriant.");
      callToken = result.callToken;
      return result.sdp;
    } };
  });

  const focusField = (field: LiveField, selectedStep?: string) => sendContext(selectedStep && field === "workflow_steps"
    ? "The owner selected this workflow step on screen: " + selectedStep.slice(0, 350)
    : `The owner is looking at the ${field} field. Its saved value is: ${latest.current.fields[field]?.slice(0, 350) || "(empty)"}`);
  return { ...call, start, focusField };
}
