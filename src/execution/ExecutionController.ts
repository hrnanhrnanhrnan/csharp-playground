import { randomUUID } from "node:crypto";
import type { ExecuteRequest, ExecuteResult } from "../worker/Protocol";

export interface Document {
  readonly uri: { toString(): string; fsPath: string };
  readonly version: number;
  readonly isClosed: boolean;
  getText(): string;
}
export interface Worker {
  execute(request: ExecuteRequest, signal: AbortSignal): Promise<ExecuteResult>;
  stop(): Promise<void>;
}
export interface View {
  clear(): void;
  status(label: string, detail?: string): void;
  render(result: ExecuteResult): void;
}
export interface Settings {
  executionMode: "manual" | "change" | "save";
  debounceMs: number;
  timeoutMs: number;
}
interface Snapshot {
  document: Document;
  generation: number;
  request: ExecuteRequest;
}

export class ExecutionController {
  private generation = 0;
  private uri?: string;
  private latest?: Snapshot;
  private pending?: Snapshot;
  private running?: AbortController;
  private timer?: NodeJS.Timeout;
  private stopping = Promise.resolve();
  private cached?: ExecuteResult;

  constructor(
    private worker: Worker,
    private view: View,
    private trusted: () => boolean,
    private settings: () => Settings,
    private trace: (event: string) => void = () => {}
  ) {}
  get active() {
    return !!this.uri;
  }
  arm(uri: string) {
    if (this.uri === uri) {
      return;
    }
    this.generation++;
    this.uri = uri;
    this.invalidate();
    this.view.status("Ready");
  }
  private matches(doc: Document) {
    return this.uri === doc.uri.toString() && this.trusted() && !doc.isClosed;
  }
  private valid(s: Snapshot) {
    return (
      this.latest === s &&
      this.generation === s.generation &&
      this.matches(s.document) &&
      s.document.version === s.request.documentVersion
    );
  }
  configChanged() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private invalidate() {
    this.configChanged();
    this.latest = this.cached = this.pending = undefined;
    this.running?.abort();
    this.view.clear();
  }
  close(doc: Document) {
    if (
      this.uri === doc.uri.toString() &&
      (!this.latest || this.latest.document === doc)
    ) {
      this.invalidate();
      this.view.status("Ready");
    }
  }
  change(doc: Document) {
    if (!this.matches(doc)) {
      return;
    }
    this.invalidate();
    this.view.status("Ready");
    const cfg = this.settings();
    if (cfg.executionMode === "change") {
      const s = this.snapshot(doc);
      this.timer = setTimeout(() => {
        if (this.valid(s)) {
          this.enqueue(s);
        }
      }, cfg.debounceMs);
    }
  }
  save(doc: Document) {
    if (!this.matches(doc)) {
      return;
    }
    const mode = this.settings().executionMode;
    if (mode === "save") {
      this.run(doc);
    } else if (
      mode === "change" &&
      this.timer &&
      this.latest &&
      this.valid(this.latest)
    ) {
      this.enqueue(this.latest);
    }
  }
  run(doc: Document) {
    if (!this.matches(doc)) {
      return;
    }
    this.invalidate();
    this.enqueue(this.snapshot(doc));
  }
  private snapshot(document: Document): Snapshot {
    const request = {
      executionId: randomUUID(),
      documentUri: document.uri.toString(),
      documentVersion: document.version,
      source: document.getText(),
      filePath: document.uri.fsPath,
      timeoutMs: this.settings().timeoutMs
    };
    this.trace(
      "snapshot " + request.executionId + " v" + request.documentVersion
    );
    return (this.latest = { request, document, generation: this.generation });
  }
  private enqueue(s: Snapshot) {
    this.configChanged();
    this.pending = s;
    this.view.status("Running");
    void this.pump();
  }
  private async pump() {
    if (this.running || !this.pending) {
      return;
    }
    const abort = (this.running = new AbortController());
    const s = this.pending;
    this.pending = undefined;
    const q = s.request;
    try {
      await this.stopping;
      if (!this.valid(s)) {
        return;
      }
      const r = await this.worker.execute(q, abort.signal);
      if (!this.valid(s)) {
        return;
      }
      this.trace("response " + q.executionId);
      if (
        r.executionId !== q.executionId ||
        r.documentUri !== q.documentUri ||
        r.documentVersion !== q.documentVersion
      ) {
        throw Error("Worker returned mismatched document or execution.");
      }
      if (["success", "runtimeError", "compilationError"].includes(r.status)) {
        this.cached = r;
        this.view.render(r);
        this.trace("render " + q.executionId);
      }
      this.view.status(
        r.status +
          " · " +
          r.elapsedMs +
          " ms" +
          (r.truncated ? " · truncated" : ""),
        r.errorMessage ?? undefined
      );
    } catch (e) {
      if (this.valid(s)) {
        this.cached = undefined;
        this.view.clear();
        this.view.status(
          e instanceof Error && e.name === "TimeoutError" ? "Timeout" : "Error",
          String(e)
        );
      }
    } finally {
      this.running = undefined;
      if (this.pending) {
        void this.pump();
      }
    }
  }
  repaint() {
    if (this.cached && this.latest && this.valid(this.latest)) {
      this.view.render(this.cached);
    } else {
      this.view.clear();
    }
  }
  cancel() {
    if (this.active) {
      this.invalidate();
      this.view.status("Cancelled");
    }
  }
  stop() {
    this.uri = undefined;
    this.generation++;
    this.invalidate();
    this.view.status("");
    return (this.stopping = this.stopping.then(
      () => this.worker.stop(),
      () => this.worker.stop()
    ));
  }
}
