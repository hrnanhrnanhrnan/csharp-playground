import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { existsSync } from "node:fs";

export function findDotnet() {
  const exe = process.platform === "win32" ? "dotnet.exe" : "dotnet";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (path.isAbsolute(dir) && existsSync(path.join(dir, exe))) {
      return path.join(dir, exe);
    }
  }
  throw Error(runtimeHelp);
}
export const runtimeHelp =
  "Install the .NET 10 runtime and add dotnet to PATH. https://dotnet.microsoft.com/download/dotnet/10";
export function supportsWorker(list: string) {
  return /^Microsoft\.NETCore\.App\s+10\.\d+\.\d+\s+\[/m.test(list);
}
export function sdkTargets(list: string) {
  return [
    ...new Set(
      [...list.matchAll(/^(\d+)\.(\d+)\.\d+(?:-[^\s]+)?\s+\[/gm)].map((m) =>
        Number(m[1])
      )
    )
  ].sort((a, b) => b - a);
}
export async function dotnet(exe: string, args: string[], cwd: string) {
  return (
    await promisify(execFile)(exe, args, {
      cwd,
      windowsHide: true,
      timeout: 10000,
      encoding: "utf8"
    })
  ).stdout;
}
