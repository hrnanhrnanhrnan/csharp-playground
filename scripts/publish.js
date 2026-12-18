const { rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const output = path.join(root, "dist", "worker");
rmSync(output, { recursive: true, force: true });
execFileSync(
  "dotnet",
  [
    "publish",
    "backend/Playground.Host/Playground.Host.csproj",
    "-c",
    "Release",
    "--self-contained",
    "false",
    "-p:UseAppHost=false",
    "-p:RestoreLockedMode=true",
    "-o",
    output
  ],
  { cwd: root, stdio: "inherit" }
);
