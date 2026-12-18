const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");
const yauzl = require("yauzl");
const { fixture } = require("./fixture");
const manifest = require("../package.json");

test("VSIX contains the entire portable publish and extracted worker runs", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "VSIX Å "));
  const file = manifest.name + "-" + manifest.version + ".vsix";
  const archive = await promisify(yauzl.open)(file, { lazyEntries: true });
  const entries = [];
  try {
    await new Promise((resolve, reject) => {
      archive.on("error", reject).on("end", resolve);
      archive.on("entry", (entry) => {
        const name = entry.fileName;
        entries.push(name);
        const dest = path.resolve(root, name);
        if (!dest.startsWith(root + path.sep)) {
          reject(Error("Invalid archive path"));
          return;
        }
        if (name.endsWith("/")) {
          archive.readEntry();
          return;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        archive.openReadStream(entry, (err, input) => {
          if (err) {
            reject(err);
            return;
          }
          pipeline(input, fs.createWriteStream(dest)).then(
            () => archive.readEntry(),
            reject
          );
        });
      });
      archive.readEntry();
    });
    const ext = path.join(root, "extension");
    assert.ok(
      fs.readFileSync("dist/extension.js").equals(fs.readFileSync(path.join(ext, "dist/extension.js"))),
      "VSIX contains a different extension bundle"
    );
    const files = fs
      .readdirSync("dist/worker", { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile());
    for (const e of files) {
      const local = path.join(e.parentPath, e.name);
      const packaged = path.join(ext, path.relative(process.cwd(), local));
      assert.ok(
        fs.readFileSync(local).equals(fs.readFileSync(packaged)),
        local
      );
    }
    for (const name of [
      "dist/extension.js",
      "resources/WelcomeMessage.cs",
      "resources/.playground",
      "resources/logo.png",
      "dist/worker/Playground.Host.runtimeconfig.json",
      "dist/worker/Playground.Host.deps.json",
      "dist/worker/Microsoft.CodeAnalysis.CSharp.Scripting.dll",
      "dist/worker/StreamJsonRpc.dll"
    ]) {
      assert.ok(entries.includes("extension/" + name), name);
    }
    assert.ok(
      !entries.some(
        (e) =>
          /^extension\/(backend|node_modules|tests|src|out|scripts)\//.test(
            e
          ) ||
          e.includes("AnalyzerServer") ||
          e.includes("Codex_CSharp")
      )
    );
    const { worker, run } = fixture(
      t,
      path.join(ext, "dist/worker/Playground.Host.dll")
    );
    try {
      const result = await run("var x=10; x+=10; Console.WriteLine(x);");
      assert.equal(result.status, "success");
      assert.deepEqual(
        result.values.map((v) => v.displayValue),
        ["10", "20"]
      );
      assert.equal(result.output[0].text, "20");
      const snapshot = await run(
        'class User { public string City { get; set; } }\nvar user = new User { City = "Umeå" };'
      );
      assert.equal(snapshot.status, "success");
      assert.equal(snapshot.values[0].displayValue, '<User> { City = "Umeå" }');
      console.log(
        file,
        entries.length,
        "entries,",
        files.length,
        "identical worker files"
      );
    } finally {
      await worker.stop();
    }
  } finally {
    archive.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
