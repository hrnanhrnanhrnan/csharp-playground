const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./fixture");
const { WorkerClient } = require("../out/worker/WorkerClient");
const { supportsWorker, sdkTargets } = require("../out/worker/dotnet");
const { checkResponse, checkHandshake } = require("../out/worker/Protocol");
const { once } = require("node:events");
const { watch } = require("node:fs");
const path = require("node:path");

test("SDK majors and runtime requirements", () => {
  assert.deepEqual(
    sdkTargets(
      "8.0.402 [A]\n10.0.100 [a]\n10.0.102 [A]\n11.0.100-preview.1 [A]"
    ),
    [11, 10, 8]
  );
  assert.deepEqual(sdkTargets(""), []);
  assert.equal(
    supportsWorker(
      "Microsoft.AspNetCore.App 10.0.1 [A]\nMicrosoft.NETCore.App 9.0.1 [A]"
    ),
    false
  );
  assert.ok(supportsWorker("Microsoft.NETCore.App 10.0.7 [A]"));
  assert.throws(() => checkHandshake({ protocolVersion: 2 }));
  assert.throws(() => checkResponse({ values: [{}] }, {}));
});

test("missing worker, missing runtime, source cap", async (t) => {
  const { cwd, dll, run } = fixture(t);
  await assert.rejects(
    new WorkerClient("missing", cwd, "2").start(),
    /missing/
  );
  await assert.rejects(
    new WorkerClient(dll, cwd, "2", () => {
      throw Error("Install .NET");
    }).start(),
    /Install/
  );
  await assert.rejects(run("😀".repeat(150000)), /512/);
});

test(
  "watchdog kills looping and blocked runs, subsequent explicit request recovers",
  { timeout: 45000 },
  async (t) => {
    const { worker, run } = fixture(t);
    for (const code of ["while(true){}", "Thread.Sleep(Timeout.Infinite);"]) {
      await run("var n=1;");
      const pid = worker.pid;
      const start = Date.now();
      await assert.rejects(run(code, 900), { name: "TimeoutError" });
      assert.ok(Date.now() - start < 5000);
      assert.throws(() => process.kill(pid, 0));
    }
    assert.equal((await run("var n=2;")).values[0].displayValue, "2");
  }
);

test(
  "cancel noncooperative run and stop during startup",
  { timeout: 30000 },
  async (t) => {
    const { worker, run, cwd } = fixture(t);
    const startup = worker.start();
    const stopped = worker.stop();
    await assert.rejects(startup);
    await stopped;
    const abort = new AbortController();
    const watcher = watch(cwd);
    t.after(() => watcher.close());
    const entered = once(watcher, "change", {
      signal: AbortSignal.timeout(15000)
    });
    const pending = run(
      'File.WriteAllText("started","1"); while(true){}',
      20000,
      abort.signal
    );
    const rejected = assert.rejects(pending);
    await entered;
    const pid = worker.pid;
    abort.abort();
    await rejected;
    assert.throws(() => process.kill(pid, 0));
    assert.equal((await run("Console.Write(1);")).status, "success");
  }
);

test(
  "no replay on abrupt exit and bounded managed output",
  { timeout: 30000 },
  async (t) => {
    const { worker, run, cwd } = fixture(t);
    await assert.rejects(
      run('File.AppendAllText("side","x"); Environment.Exit(7);')
    );
    const result = await run("Console.Write(new string((char)65,100000));");
    assert.equal(result.output[0].text.length, 65536);
    assert.ok(result.truncated);
    assert.equal(
      require("node:fs").readFileSync(path.join(cwd, "side"), "utf8"),
      "x"
    );
    const p = await worker.start();
    const q = run("await Task.Delay(30000);", 15000);
    const settled = Promise.allSettled([q]);
    await new Promise((resolve) => setImmediate(resolve));
    await worker.stop();
    const [outcome] = await settled;
    if (outcome.status === "fulfilled") {
      assert.equal(outcome.value.status, "cancelled");
    }
    await p.exited;
  }
);

test(
  "validations, explicit positional params, busy and EOF",
  { timeout: 30000 },
  async (t) => {
    const { worker, request, run } = fixture(t);
    const p = await worker.start();
    await assert.rejects(
      p.request("initialize", { protocolVersion: 2, clientVersion: "x" })
    );
    await assert.rejects(p.request("playground/execute", request("", 0)));
    const q = request("await Task.Delay(30000);");
    const running = p.request("playground/execute", q);
    const settled = Promise.allSettled([running]);
    await assert.rejects(
      p.request("playground/execute", request("var x=2;")),
      /busy/
    );
    assert.equal(
      (await p.request("playground/cancel", { executionId: q.executionId }))
        .accepted,
      true
    );
    p.child.stdin.end();
    await p.exited;
    const [outcome] = await settled;
    if (outcome.status === "fulfilled") {
      assert.equal(outcome.value.status, "cancelled");
    }
    assert.equal((await run("var ok=true;")).status, "success");
  }
);

test("welcome file and noninteractive stdin", async (t) => {
  const { run } = fixture(t);
  const result = await run(
    require("node:fs").readFileSync("resources/WelcomeMessage.cs", "utf8")
  );
  assert.equal(result.output[0].text, "Hello from Playground!");
  assert.equal(
    (await run("var input=Console.ReadLine();")).values[0].displayValue,
    "null"
  );
});
