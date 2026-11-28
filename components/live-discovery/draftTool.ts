import { LIVE_FIELDS, type LiveDraft, type LiveField } from "@/lib/live-discovery";

type Changes = Partial<Record<LiveField, string>>;
type Origin = { draft: LiveDraft; order: number };
type ToolCall = { call_id: string; name: string; arguments: string };
type Envelope = {
  type: string;
  delegation_id?: string;
  delegation?: { id?: string };
  event?: {
    type?: string;
    response?: { id?: string };
    item?: Partial<ToolCall> & { type?: string };
  };
};

function parseChanges(call: ToolCall): Changes {
  if (call.name !== "update_discovery_draft") throw new Error("Unknown discovery tool.");
  const entries: unknown = JSON.parse(call.arguments)?.changes;
  if (!Array.isArray(entries) || !entries.length || entries.length > LIVE_FIELDS.length) throw new Error("Invalid number of draft fields.");
  const changes: Changes = {};
  for (const entry of entries) {
    if (!entry || !LIVE_FIELDS.includes(entry.field) || typeof entry.value !== "string") throw new Error("Invalid draft field.");
    const field: LiveField = entry.field;
    if (Object.hasOwn(changes, field) || entry.value.length > (field === "workflow_steps" ? 8000 : 2400)) throw new Error("Invalid draft field value.");
    changes[field] = entry.value.trim();
  }
  return changes;
}

/** Each delegation owns the revision visible when it started, independent of tool latency. */
export class DraftTool {
  private draft: LiveDraft;
  private readonly startingDraft: LiveDraft;
  private sequence = 0;
  private origins = new Map<string, Origin>();
  private batches = new Map<string, { calls: ToolCall[]; responseId?: string }>();
  private open = new Map<string, { finished: Promise<void>; resolve: () => void }>();
  private processed = new Set<string>();
  private voiceWrites = new Map<LiveField, { value: string; order: number }>();
  private pending = Promise.resolve();

  constructor(draft: LiveDraft, private callbacks: {
    send: (event: object) => void;
    publish: (draft: LiveDraft) => void;
    warn: (message: string) => void;
    write: (revision: number, id: string, changes: Changes) => Promise<{ status: number; draft?: LiveDraft }>;
  }) {
    this.startingDraft = this.draft = draft;
  }

  sync(draft: LiveDraft) {
    if (draft.revision <= this.draft.revision) return;
    // An editor or another tab can change a field without going through GPT-Live.
    for (const field of LIVE_FIELDS) {
      if (draft.fields[field] !== this.draft.fields[field]) this.voiceWrites.delete(field);
    }
    this.draft = draft;
  }

  drain() { return this.pending; }

  async finishPending() {
    // Hanging up between a delegated request and its completed function call
    // should still save the last answer. The caller bounds this wait.
    await Promise.all([...this.open.values()].map(task => task.finished));
    await this.pending;
  }

  private track(id: string) {
    if (this.open.has(id)) return;
    let resolve!: () => void;
    const finished = new Promise<void>(done => { resolve = done; });
    this.open.set(id, { finished, resolve });
  }

  receive(event: Envelope) {
    if (event.type === "session.delegation.created" && event.delegation?.id) {
      const id = event.delegation.id;
      if (!this.origins.has(id)) this.origins.set(id, { draft: this.draft, order: ++this.sequence });
      this.track(id);
      return;
    }
    const id = event.delegation_id;
    if (event.type !== "response.event" || !id || !event.event) return;
    const nested = event.event;
    if (nested.type === "response.created") {
      this.track(id);
      this.batches.set(id, { calls: [], responseId: nested.response?.id });
      return;
    }
    const batch = this.batches.get(id) ?? { calls: [] };
    if (nested.response?.id && batch.responseId && nested.response.id !== batch.responseId) return;
    const item = nested.item;
    if (nested.type === "response.output_item.done" && item?.type === "function_call" &&
        typeof item.call_id === "string" && typeof item.name === "string" && typeof item.arguments === "string") {
      if (!batch.calls.some(call => call.call_id === item.call_id)) {
        batch.calls.push({ call_id: item.call_id, name: item.name, arguments: item.arguments });
        this.batches.set(id, batch);
      }
    }
    if (nested.type === "response.completed" || nested.type === "response.failed" || nested.type === "response.incomplete") {
      this.open.get(id)?.resolve();
      this.open.delete(id);
    }
    if (nested.type === "response.failed" || nested.type === "response.incomplete") {
      this.batches.delete(id);
      this.callbacks.warn("The assistant could not finish updating the brief. Please check your draft or type the missing detail.");
    }
    if (nested.type !== "response.completed" || !batch.calls.length) return;
    this.batches.delete(id);
    const calls = batch.calls.filter(call => !this.processed.has(call.call_id));
    calls.forEach(call => this.processed.add(call.call_id));
    if (!calls.length) return;
    const origin = this.origins.get(id) ?? { draft: this.startingDraft, order: 0 };
    this.pending = this.pending.then(async () => {
      for (const call of calls) {
        let result: object;
        try {
          result = await this.apply(call, origin);
        } catch {
          result = { status: "unsaved", message: "No successful save could be verified. Ask the owner to review the brief." };
          this.callbacks.warn("A spoken update could not be verified. Review the saved brief or type your correction.");
        }
        this.callbacks.send({ type: "response.item.create", item: { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) } });
      }
      this.callbacks.send({ type: "response.create" });
    }).catch(() => this.callbacks.warn("The call disconnected during a draft update. Reopen the brief to check it."));
  }

  private async apply(call: ToolCall, origin: Origin) {
    const proposed = parseChanges(call);
    for (let attempt = 0; attempt < 3; attempt++) {
      const changes: Changes = {};
      const conflicts: LiveField[] = [];
      for (const field of LIVE_FIELDS) {
        const value = proposed[field];
        if (value === undefined) continue;
        const voice = this.voiceWrites.get(field);
        const superseded = voice && voice.order > origin.order;
        const manualEdit = this.draft.fields[field] !== origin.draft.fields[field] && voice?.value !== this.draft.fields[field];
        if (superseded || manualEdit) conflicts.push(field);
        else changes[field] = value;
      }
      const fields = Object.keys(changes) as LiveField[];
      if (fields.length) {
        const result = await this.callbacks.write(this.draft.revision, call.call_id, changes);
        if (result.draft) {
          this.sync(result.draft);
          this.callbacks.publish(this.draft);
        }
        if (result.status === 409 && result.draft) continue;
        if (result.status !== 200 || !result.draft) throw new Error("Unconfirmed save");
        for (const field of fields) {
          if (this.draft.fields[field] === changes[field]) this.voiceWrites.set(field, { value: this.draft.fields[field], order: origin.order });
          else conflicts.push(field);
        }
      }
      if (conflicts.length) this.callbacks.warn("A newer correction was kept. Check the saved draft before continuing.");
      return { status: conflicts.length ? "newer_edit_kept" : "saved", revision: this.draft.revision,
        fields: Object.fromEntries(Object.keys(proposed).map(key => {
          const value = this.draft.fields[key as LiveField];
          return [key, value.length > 220 ? value.slice(0, 220) + "…" : value];
        })), conflicts };
    }
    throw new Error("Draft changed repeatedly");
  }
}
