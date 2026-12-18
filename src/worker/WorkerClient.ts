import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  ParameterStructures,
  MessageConnection
} from "vscode-jsonrpc/node";
import {
  ExecuteRequest,
  ExecuteResult,
  InitializeResult,
  PROTOCOL_VERSION,
  checkHandshake,
  checkResponse,
  checkRequest
} from "./Protocol";
import { dotnet, findDotnet, runtimeHelp, supportsWorker } from "./dotnet";

function bounded<T>(promise: Promise<T>, ms: number, error: Error) {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(error), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

class Process {
  readonly child: ChildProcessWithoutNullStreams;
  readonly connection: MessageConnection;
  readonly exited: Promise<void>;
  dead = false;
  private closing?: Promise<void>;
  private stderr = "";
  constructor(exe: string, dll: string, cwd: string, onFault: () => void) {
    const child = (this.child = spawn(exe, [dll], {
      shell: false,
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    }));
    const rpc = (this.connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin)
    ));
    const fault = () => {
      if (!this.dead) {
        this.dead = true;
        rpc.dispose();
        onFault();
      }
    };
    this.exited = new Promise((resolve) => {
      child.once("exit", () => {
        resolve();
        fault();
      });
      child.once("error", () => {
        if (!child.pid) {
          resolve();
        }
        fault();
      });
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    for (const pipe of [child.stdin, child.stdout, child.stderr]) {
      pipe.on("error", fault);
    }
    child.stdout.once("end", fault);
    rpc.onError(fault);
    rpc.onClose(fault);
    rpc.listen();
  }
  request<T>(method: string, params: unknown) {
    return this.connection.sendRequest<T>(
      method,
      ParameterStructures.byPosition,
      params
    );
  }
  close(force = false) {
    return (this.closing ??= this.terminate(force));
  }
  private async terminate(force: boolean) {
    if (!force && !this.dead) {
      try {
        await bounded(
          this.connection.sendRequest("shutdown"),
          250,
          Error("Shutdown timeout")
        );
      } catch {
        /* Already disconnected. */
      }
      this.child.stdin.end();
      await bounded(this.exited, 250, Error()).catch(() => {});
    }
    this.dead = true;
    this.connection.dispose();
    if (
      this.child.exitCode === null &&
      this.child.signalCode === null &&
      this.child.pid
    ) {
      this.child.kill("SIGKILL");
    }
    await bounded(
      this.exited,
      2000,
      Error("Worker exit could not be confirmed.")
    );
  }
}

export class WorkerClient {
  private process?: Process;
  private generation = 0;
  private starting?: Promise<Process>;
  private stopping?: Promise<void>;
  private activeId?: string;
  state: "stopped" | "starting" | "ready" | "stopping" | "faulted" = "stopped";
  constructor(
    private dll: string,
    private cwd: string,
    private version: string,
    private resolveDotnet = findDotnet
  ) {}
  get pid() {
    return this.process?.child.pid;
  }
  private async launch(generation: number) {
    if (!existsSync(this.dll)) {
      throw Error(
        "Worker missing. Reinstall C# Playground or run npm run package."
      );
    }
    const exe = this.resolveDotnet();
    if (!supportsWorker(await dotnet(exe, ["--list-runtimes"], this.cwd))) {
      throw Error(runtimeHelp);
    }
    if (this.generation !== generation) {
      throw Error("Startup cancelled.");
    }
    const p = (this.process = new Process(exe, this.dll, this.cwd, () => {
      if (this.process === p && this.generation === generation) {
        this.state = "faulted";
        void p.close(true).catch(() => {});
      }
    }));
    const r = await p.request<InitializeResult>("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientVersion: this.version
    });
    checkHandshake(r);
    if (this.generation !== generation || p.dead) {
      throw Error("Worker disconnected during startup.");
    }
    this.state = "ready";
    return p;
  }
  async start(): Promise<Process> {
    if (this.stopping) {
      await this.stopping;
    }
    if (this.state === "ready" && this.process) {
      return this.process;
    }
    if (this.starting) {
      return this.starting;
    }
    const generation = ++this.generation;
    this.state = "starting";
    const start = async () => {
      if (this.process) {
        await this.process.close(true);
      }
      if (this.generation !== generation) {
        throw Error("Startup cancelled.");
      }
      return this.launch(generation);
    };
    this.starting = bounded(start(), 10000, Error("Worker startup timed out."))
      .catch(async (e) => {
        if (this.generation === generation) {
          this.generation++;
          this.state = "faulted";
          await this.process?.close(true);
        }
        throw e;
      })
      .finally(() => {
        this.starting = undefined;
      });
    return this.starting;
  }
  async execute(q: ExecuteRequest, signal: AbortSignal) {
    checkRequest(q);
    signal.throwIfAborted();
    if (this.activeId) {
      throw Error("Worker busy.");
    }
    this.activeId = q.executionId;
    let grace: NodeJS.Timeout | undefined;
    let p: Process | undefined;
    const cancel = () => {
      if (!p) {
        void this.stop().catch(() => {});
        return;
      }
      void p
        .request("playground/cancel", { executionId: q.executionId })
        .catch(() => {});
      grace = setTimeout(() => {
        void p?.close(true).catch(() => {});
      }, 250);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      p = await this.start();
      signal.throwIfAborted();
      const timeout = Object.assign(
        Error("Execution exceeded " + q.timeoutMs + " ms."),
        { name: "TimeoutError" }
      );
      const r = await bounded(
        p.request<ExecuteResult>("playground/execute", q),
        q.timeoutMs,
        timeout
      );
      return checkResponse(r, q);
    } catch (e) {
      if (p) {
        if (this.process === p && this.state !== "stopping") {
          this.state = "faulted";
        }
        await p.close(true);
      }
      throw e;
    } finally {
      clearTimeout(grace);
      signal.removeEventListener("abort", cancel);
      this.activeId = undefined;
    }
  }
  stop() {
    if (this.stopping) {
      return this.stopping;
    }
    this.generation++;
    this.state = "stopping";
    const p = this.process;
    this.stopping = (async () => {
      if (p && this.activeId && !p.dead) {
        void p
          .request("playground/cancel", { executionId: this.activeId })
          .catch(() => {});
      }
      await p?.close();
      await this.starting?.catch(() => {});
      this.process = undefined;
      this.state = "stopped";
    })().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
}
