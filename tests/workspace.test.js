const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixture");
const { PlaygroundWorkspace } = require("../out/workspace/PlaygroundWorkspace");
test("New, confirmation, project preservation, atomic scoped handoff", async (t) => {
  const { cwd } = fixture(t);
  const p = new PlaygroundWorkspace(
    path.join(cwd, "playground"),
    path.resolve("resources"),
    cwd
  );
  const yes = () => true;
  assert.equal(await p.create(10, yes, yes), true);
  assert.ok(p.valid());
  const csproj = path.join(p.folder, "playground.csproj");
  fs.appendFileSync(csproj, "<!-- custom -->");
  fs.writeFileSync(p.program, "custom");
  await p.handoff();
  const claims = await Promise.all([p.claim(), p.claim()]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await p.create(10, () => false, yes), false);
  assert.equal(fs.readFileSync(p.program, "utf8"), "custom");
  await p.create(10, yes, yes);
  assert.match(fs.readFileSync(csproj, "utf8"), /custom/);
  assert.match(fs.readFileSync(p.program, "utf8"), /Hello/);
  assert.equal(await p.claim(), false);
});
