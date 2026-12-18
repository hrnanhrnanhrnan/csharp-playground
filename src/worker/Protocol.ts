export const PROTOCOL_VERSION = 1;

export interface InitializeRequest {
  protocolVersion: number;
  clientVersion: string;
}

export interface InitializeResult {
  protocolVersion: number;
  workerVersion: string;
  runtimeVersion: string;
  languageVersion: string;
  capabilities: { inlineValues: boolean; streamingOutput: boolean };
}

export interface ExecuteRequest {
  executionId: string;
  documentUri: string;
  documentVersion: number;
  source: string;
  filePath: string;
  timeoutMs: number;
}

export interface SourcePosition {
  line: number;
  character: number;
}

export interface SourceRange {
  start: SourcePosition;
  end: SourcePosition;
}

export interface RuntimeValue {
  sequence: number;
  range: SourceRange;
  name: string | null;
  kind: "variable" | "assignment" | "expression";
  typeName: string | null;
  displayValue: string;
  formattedValue: string;
  truncated: boolean;
}

export interface ConsoleOutput {
  sequence: number;
  range: SourceRange | null;
  stream: "stdout" | "stderr";
  text: string;
  truncated: boolean;
}

export interface PlaygroundDiagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  range: SourceRange | null;
}

export interface ExecuteResult {
  executionId: string;
  documentUri: string;
  documentVersion: number;
  status:
    | "success"
    | "compilationError"
    | "runtimeError"
    | "cancelled"
    | "timeout"
    | "internalError";
  elapsedMs: number;
  values: RuntimeValue[];
  output: ConsoleOutput[];
  diagnostics: PlaygroundDiagnostic[];
  errorMessage: string | null;
  truncated: boolean;
}

function integer(n: unknown): n is number {
  return Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 2147483647;
}
function bounded(s: unknown, max = 8192): s is string {
  return typeof s === "string" && s.length <= max;
}
function optional(s: unknown, max: number) {
  return s === null || bounded(s, max);
}
function position(p: SourcePosition) {
  return !!p && integer(p.line) && integer(p.character);
}
function range(r: SourceRange) {
  return (
    !!r &&
    position(r.start) &&
    position(r.end) &&
    (r.start.line < r.end.line ||
      (r.start.line === r.end.line && r.start.character <= r.end.character))
  );
}
export function checkRequest(q: ExecuteRequest) {
  if (!bounded(q.source, 524288) || Buffer.byteLength(q.source) > 524288) {
    throw Error("Source exceeds 512 KiB.");
  }
  if (
    !integer(q.documentVersion) ||
    !bounded(q.executionId, 128) ||
    !q.executionId ||
    !bounded(q.documentUri) ||
    !q.documentUri.startsWith("file:") ||
    !bounded(q.filePath) ||
    !q.filePath ||
    !integer(q.timeoutMs) ||
    q.timeoutMs < 250 ||
    q.timeoutMs > 60000
  ) {
    throw Error("Invalid execution request.");
  }
}
export function checkHandshake(r: InitializeResult) {
  if (
    r?.protocolVersion !== PROTOCOL_VERSION ||
    !bounded(r.workerVersion, 128) ||
    !bounded(r.languageVersion, 128) ||
    !bounded(r.runtimeVersion, 128) ||
    !r.runtimeVersion.startsWith("10.") ||
    r.capabilities?.inlineValues !== true ||
    r.capabilities.streamingOutput !== false
  ) {
    throw Error(
      "Incompatible C# Playground worker. Expected protocol v1 and .NET 10."
    );
  }
}
export function checkResponse(r: ExecuteResult, q: ExecuteRequest) {
  if (
    !r ||
    r.documentUri !== q.documentUri ||
    r.executionId !== q.executionId ||
    r.documentVersion !== q.documentVersion ||
    ![
      "success",
      "compilationError",
      "runtimeError",
      "cancelled",
      "timeout",
      "internalError"
    ].includes(r.status) ||
    !integer(r.elapsedMs) ||
    typeof r.truncated !== "boolean" ||
    !optional(r.errorMessage, 1024) ||
    !Array.isArray(r.values) ||
    r.values.length > 1000 ||
    !r.values.every(
      (v) =>
        v &&
        integer(v.sequence) &&
        range(v.range) &&
        optional(v.name, 256) &&
        optional(v.typeName, 256) &&
        ["variable", "assignment", "expression"].includes(v.kind) &&
        bounded(v.displayValue, 160) &&
        bounded(v.formattedValue, 4096) &&
        typeof v.truncated === "boolean"
    ) ||
    !Array.isArray(r.output) ||
    r.output.length > 1000 ||
    !r.output.every(
      (o) =>
        o &&
        integer(o.sequence) &&
        (o.range === null || range(o.range)) &&
        ["stdout", "stderr"].includes(o.stream) &&
        bounded(o.text, 65536) &&
        typeof o.truncated === "boolean"
    ) ||
    !Array.isArray(r.diagnostics) ||
    r.diagnostics.length > 51 ||
    !r.diagnostics.every(
      (d) =>
        d &&
        bounded(d.id, 128) &&
        bounded(d.message, 512) &&
        ["error", "warning", "info"].includes(d.severity) &&
        (d.range === null || range(d.range))
    ) ||
    Buffer.byteLength(JSON.stringify(r)) > 1048576
  ) {
    throw Error("Malformed or mismatched worker response.");
  }
  return r;
}
