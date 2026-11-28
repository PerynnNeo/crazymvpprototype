export type ToolCall = { call_id: string; name: string; arguments: string };
export type LiveEnvelope = {
  type: string;
  delegation_id?: string;
  delegation?: { id?: string };
  event?: {
    type?: string;
    response?: { id?: string };
    item?: Partial<ToolCall> & { type?: string };
  };
};

/** Groups every delegated function output before continuing the GPT Live response. */
export class LiveDelegations<Origin> {
  private sequence = 0;
  private origins = new Map<string, Origin>();
  private batches = new Map<string, { calls: ToolCall[]; responseId?: string }>();
  private open = new Map<string, { finished: Promise<void>; resolve: () => void }>();
  private processed = new Set<string>();
  private pending = Promise.resolve();
  private fallbackOrigin: Origin;

  constructor(private callbacks: {
    origin: (order: number) => Origin;
    apply: (tool: ToolCall, origin: Origin) => Promise<object>;
    send: (event: object) => void;
    warn: (message: string) => void;
  }) {
    this.fallbackOrigin = callbacks.origin(0);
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

  receive(event: LiveEnvelope) {
    if (event.type === "session.delegation.created" && event.delegation?.id) {
      const id = event.delegation.id;
      if (!this.origins.has(id)) this.origins.set(id, this.callbacks.origin(++this.sequence));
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
      this.callbacks.warn("An update could not finish. Review your saved answers or type the missing detail.");
    }
    if (nested.type !== "response.completed") return;
    this.batches.delete(id);
    if (!batch.calls.length) return;
    const calls = batch.calls.filter(call => !this.processed.has(call.call_id));
    calls.forEach(call => this.processed.add(call.call_id));
    if (!calls.length) return;
    const origin = this.origins.get(id) ?? this.fallbackOrigin;
    this.pending = this.pending.then(async () => {
      for (const call of calls) {
        let result: object;
        try {
          result = await this.callbacks.apply(call, origin);
        } catch {
          result = { status: "unsaved", message: "No successful save could be verified. Ask the owner to review their answers." };
          this.callbacks.warn("A spoken update could not be verified. Review your saved answers or type the missing detail.");
        }
        this.callbacks.send({ type: "response.item.create", item: { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) } });
      }
      this.callbacks.send({ type: "response.create" });
    }).catch(() => this.callbacks.warn("The call disconnected during an update. Reopen the conversation to check your answers."));
  }
}
