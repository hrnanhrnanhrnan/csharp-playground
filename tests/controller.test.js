const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ExecutionController } = require("../out/execution/ExecutionController");
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture() {
  const calls = [],
    renders = [],
    states = [];
  const cfg = { executionMode: "save", timeoutMs: 5000, debounceMs: 500 };
  const doc = {
    uri: { toString: () => "file:///Program.cs", fsPath: "/Program.cs" },
    version: 1,
    getText() {
      return "var x = " + this.version * 10 + ";";
    }
  };
  const c = new ExecutionController(
    {
      execute(q, signal) {
        return new Promise((resolve, reject) =>
          calls.push({
            q,
            signal,
            finish: (extra = {}) =>
              resolve({ ...q, status: "success", ...extra }),
            reject
          })
        );
      },
      async stop() {}
    },
    {
      render: (r) => renders.push(r.source),
      status: (s) => states.push(s),
      clear: () => renders.push(null)
    },
    () => !doc.untrusted,
    () => cfg
  );
  c.arm(doc.uri.toString());
  return { c, cfg, doc, renders, states, calls };
}
test("a single save renders the current buffer, and repaint never runs code", async () => {
  const { c, doc, renders, calls } = fixture();
  for (const v of [1, 2]) {
    doc.version = v;
    c.change(doc);
    assert.equal(renders.at(-1), null);
    c.save(doc);
    await tick();
    calls.at(-1).finish();
    await tick();
    assert.equal(renders.at(-1), doc.getText());
  }
  c.repaint();
  assert.equal(calls.length, 2);
});
test("A B C coalesce, stale completion and same-version failure are ignored", async () => {
  const { c, doc, renders, calls, states } = fixture();
  c.save(doc);
  await tick();
  doc.version++;
  c.save(doc);
  doc.version++;
  c.save(doc);
  await tick();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].signal.aborted);
  calls[0].finish();
  await tick();
  assert.equal(calls[1].q.documentVersion, 3);
  assert.equal(renders.at(-1), null);
  c.run(doc);
  calls[1].reject(Error());
  await tick();
  assert.notEqual(calls[1].q.executionId, calls[2].q.executionId);
  calls[2].finish();
  await tick();
  assert.deepEqual(renders.filter(Boolean), [doc.getText()]);
  assert.ok(!states.includes("Error"));
});
test("edit, close/reopen, stop, trust and unrelated files invalidate work", async () => {
  const { c, doc, calls, renders } = fixture();
  c.run(doc);
  await tick();
  doc.version++;
  c.change(doc);
  calls[0].finish();
  await tick();
  c.run(doc);
  await tick();
  c.close(doc);
  calls[1].finish();
  await tick();
  c.repaint();
  c.save({ ...doc, uri: "other" });
  doc.untrusted = true;
  c.save(doc);
  doc.untrusted = false;
  c.run(doc);
  await tick();
  await c.stop();
  calls[2].finish();
  c.save(doc);
  await tick();
  assert.equal(calls.length, 3);
  assert.deepEqual(renders.filter(Boolean), []);
});
test("manual and change modes, save flushes debounce once", async () => {
  const { c, doc, cfg, calls } = fixture();
  cfg.executionMode = "manual";
  c.change(doc);
  c.save(doc);
  await tick();
  assert.equal(calls.length, 0);
  cfg.executionMode = "change";
  c.change(doc);
  c.change(doc);
  c.save(doc);
  c.save(doc);
  await tick();
  assert.equal(calls.length, 1);
  calls[0].finish();
  await tick();
  c.change(doc);
  c.configChanged();
  c.save(doc);
  await tick();
  assert.equal(calls.length, 1);
});
test("cancelled debounce never runs and only the last edit runs after 500 ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { c, doc, cfg, calls } = fixture();
  cfg.executionMode = "change";
  c.change(doc);
  t.mock.timers.tick(450);
  doc.version++;
  c.change(doc);
  t.mock.timers.tick(499);
  await tick();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].q.source, "var x = 20;");
  c.save(doc);
  calls[0].finish();
  await tick();
  assert.equal(calls.length, 1);
  c.change(doc);
  await c.stop();
  t.mock.timers.tick(501);
  await tick();
  assert.equal(calls.length, 1);
});
test("wrong response identity never paints and a session restart invalidates old work", async () => {
  const { c, doc, calls, renders, states } = fixture();
  c.run(doc);
  await tick();
  calls[0].finish({ documentUri: "file:///Other.cs" });
  await tick();
  assert.equal(states.at(-1), "Error");
  c.run(doc);
  await tick();
  await c.stop();
  c.arm(doc.uri.toString());
  c.run(doc);
  calls[1].finish();
  await tick();
  assert.deepEqual(renders.filter(Boolean), []);
  calls[2].finish();
  await tick();
  assert.deepEqual(renders.filter(Boolean), [doc.getText()]);
});
