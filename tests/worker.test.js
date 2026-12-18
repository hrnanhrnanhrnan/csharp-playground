const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./fixture");
const fs = require("node:fs");
const path = require("node:path");
test("real worker handles Unicode, one side effect, and a fresh second run", async (t) => {
  const { worker, cwd, run } = fixture(t);
  const result = await run(
    'File.AppendAllText("count","1"); var x=10; x+=10; Console.WriteLine("Å😀");'
  );
  assert.equal(result.status, "success");
  assert.deepEqual(
    result.values.map((v) => v.displayValue),
    ["10", "20"]
  );
  assert.equal(
    result.output
      .map((o) => o.text)
      .join("")
      .trim(),
    "Å😀"
  );
  const pid = worker.pid;
  const again = await run("var x=3;");
  assert.equal(worker.pid, pid);
  assert.deepEqual(again.output, []);
  assert.equal(again.values[0].displayValue, "3");
  assert.equal(fs.readFileSync(path.join(cwd, "count"), "utf8"), "1");
  await worker.stop();
  assert.throws(() => process.kill(pid, 0));
});
