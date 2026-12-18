const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { Transform } = require("node:stream");
const {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  ParameterStructures
} = require("vscode-jsonrpc/node");
const { fixture } = require("./fixture");
const { checkHandshake, checkResponse } = require("../out/worker/Protocol");

function fragment() {
  return new Transform({
    transform(bytes, encoding, callback) {
      for (let i = 0; i < bytes.length; i += 7) {
        this.push(bytes.subarray(i, i + 7));
      }
      callback();
    }
  });
}

test(
  "fragmented frames, pre-initialize, version mismatch, casing and shutdown",
  { timeout: 20000 },
  async (t) => {
    const { cwd, dll, request } = fixture(t);
    const worker = spawn("dotnet", [dll], {
      cwd,
      windowsHide: true,
      stdio: "pipe"
    });
    const exited = once(worker, "exit");
    const input = fragment();
    input.pipe(worker.stdin);
    const rpc = createMessageConnection(
      new StreamMessageReader(worker.stdout.pipe(fragment())),
      new StreamMessageWriter(input)
    );
    t.after(() => {
      rpc.dispose();
      if (worker.exitCode === null) {
        worker.kill();
      }
    });
    rpc.listen();
    const send = (method, obj) =>
      rpc.sendRequest(method, ParameterStructures.byPosition, obj);
    const q = request('Console.Write("🥁"); var x=1;');
    await assert.rejects(send("playground/execute", q), /initialized/);
    await assert.rejects(
      send("initialize", { protocolVersion: 99, clientVersion: "test" }),
      /protocol/
    );
    checkHandshake(
      await send("initialize", { protocolVersion: 1, clientVersion: "test" })
    );
    const result = checkResponse(await send("playground/execute", q), q);
    assert.equal(result.output[0].text, "🥁");
    assert.equal(result.values[0].kind, "variable");
    assert.equal(result.errorMessage, null);
    assert.throws(() => checkResponse({ ...result, executionId: "wrong" }, q));
    assert.throws(() => checkResponse({ ...result, values: [{}] }, q));
    assert.deepEqual(await rpc.sendRequest("shutdown"), { accepted: true });
    input.end();
    await exited;
  }
);

test(
  "broken raw framing is rejected and a new explicit request starts cleanly",
  { timeout: 25000 },
  async (t) => {
    const { run } = fixture(t);
    await assert.rejects(
      run(
        'Console.OpenStandardOutput().Write(System.Text.Encoding.ASCII.GetBytes("Content-Length: 1\\r\\n\\r\\n!"));',
        8000
      )
    );
    assert.equal((await run("var ok=true;")).status, "success");
  }
);
