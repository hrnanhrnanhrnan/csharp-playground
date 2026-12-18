const { mkdtempSync, rmSync } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");
const { WorkerClient } = require("../out/worker/WorkerClient");
function fixture(t, dll = path.resolve("dist/worker/Playground.Host.dll")) {
  const cwd = mkdtempSync(path.join(tmpdir(), "C# Å playground "));
  const worker = new WorkerClient(dll, cwd, "2.0.0");
  const filePath = path.join(cwd, "Program.cs");
  const request = (source, timeoutMs = 15000) => ({
    source,
    timeoutMs,
    executionId: randomUUID(),
    filePath,
    documentUri: pathToFileURL(filePath).toString(),
    documentVersion: 1
  });
  const run = (source, ms, signal = new AbortController().signal) =>
    worker.execute(request(source, ms), signal);
  t.after(async () => {
    await worker.stop();
    rmSync(cwd, { recursive: true, force: true });
  });
  return { worker, cwd, request, run, dll };
}
module.exports = { fixture };
