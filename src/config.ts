import { workspace } from "vscode";
import type { Settings } from "./execution/ExecutionController";
export function config(): Settings & {
  trace: boolean;
  dotnetVersion?: number;
} {
  const cfg = workspace.getConfiguration("csharp-playground");
  function number(key: string, defaultValue: number, min: number, max: number) {
    const n = cfg.get<number>(key);
    return n !== undefined && Number.isInteger(n) && n >= min && n <= max
      ? n
      : defaultValue;
  }
  return {
    executionMode: cfg.get<Settings["executionMode"]>("executionMode", "save"),
    timeoutMs: number("timeoutMs", 5000, 250, 60000),
    debounceMs: number("debounceMs", 500, 200, 2000),
    trace: cfg.get("trace", false),
    dotnetVersion: cfg.inspect<number>("dotnetVersion")?.globalValue
  };
}
