const vs = require("vscode");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function next(event, accept) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listener.dispose();
      reject(Error("Timed out waiting for " + accept));
    }, 30000);
    const listener = event((value) => {
      if (accept(value)) {
        listener.dispose();
        clearTimeout(timer);
        resolve(value);
      }
    });
  });
}
exports.run = async () => {
  const folder = vs.Uri.file(process.env.CSP_TEST_FOLDER).fsPath;
  assert.equal(vs.workspace.workspaceFolders[0].uri.fsPath, folder);
  const ext = vs.extensions.getExtension("hrnan.csharp-playground");
  if (process.env.CSP_SCENARIO === "restricted") {
    assert.equal(vs.workspace.isTrusted, false);
    // The test host can load a development extension even in Restricted Mode.
    if (ext?.isActive) {
      const session = await ext.activate();
      for (const command of [
        "newPlayground",
        "continuePlayground",
        "runPlayground"
      ]) {
        await assert.rejects(
          Promise.resolve(
            vs.commands.executeCommand("csharp-playground." + command)
          ),
          /trust/i
        );
      }
      assert.equal(session.active(), false);
      assert.equal(session.pid(), undefined);
    }
    assert.ok(!fs.existsSync(path.join(folder, "unexpected")));
    console.log("PASS Restricted Mode on VS Code", vs.version);
    return;
  }
  const api = await ext.activate();
  if (process.env.CSP_SCENARIO === "debug") {
    assert.ok(api.active());
    assert.equal(api.pid(), undefined);
    const editor = vs.window.activeTextEditor;
    const doc = editor.document;
    assert.equal(doc.uri.fsPath, path.join(folder, "Program.cs"));
    assert.ok(await editor.edit((builder) =>
      builder.replace(doc.lineAt(0).range, 'Console.WriteLine("F5 works");')
    ));
    const result = next(api.rendered, (e) =>
      e.options.some((o) => o.renderOptions.after.contentText.includes("F5 works"))
    );
    assert.ok(await doc.save());
    await result;
    assert.ok(await editor.edit((builder) =>
      builder.replace(doc.lineAt(0).range, [
        "class Address { public string Street { get; set; } }",
        "class Location { public string City { get; set; } public Address Address { get; set; } }",
        "class User { public int Number { get; set; } public Location Location { get; set; } }",
        'var user = new User { Number = 2, Location = new Location { City = "Umeå",',
        '    Address = new Address { Street = "A {B}" } }',
        '};'
      ].join("\n"))
    ));
    const snapshot = next(api.rendered, (e) =>
      e.options.some((o) => o.renderOptions.after.contentText.startsWith("user = "))
    );
    assert.ok(await doc.save());
    const { options, keys } = await snapshot;
    // Equal-position decorations are ordered by class name, not insertion order.
    const segments = options.map((option, i) => ({ option, key: keys[i] }))
      .filter(({ option }) => option.range.start.line === 5);
    assert.equal(new Set(segments.map((s) => s.key)).size, 5);
    const rendered = segments.sort((a, b) => a.key < b.key ? -1 : 1)
      .map((s) => s.option);
    const parts = rendered.map((o) => o.renderOptions.after);
    assert.deepEqual(parts.map((p) => p.contentText), [
      "user = <User> { Number = 2, Location = ",
      '<Location> { City = "Umeå", Address = ',
      '<Address> { Street = "A {B}" }', " }", " }"
    ]);
    assert.equal(new Set(parts.map((p) => p.color.id)).size, 3);
    assert.equal(parts[0].color, parts[4].color);
    assert.equal(parts[1].color, parts[3].color);
    assert.ok(rendered[0].hoverMessage.value.includes(
      'csharp\nuser = <User>\n{\n    Number = 2,\n    Location = <Location>\n    {\n        City = "Umeå",\n        Address = <Address>\n        {\n            Street = "A {B}"\n        }\n    }\n}'
    ));
    if (process.env.CSP_VISUAL_CHECK) {
      await new Promise((resolve) => setTimeout(resolve, 45000));
    }
    assert.ok(!fs.existsSync(path.join(folder, "unexpected")));
    await vs.commands.executeCommand("csharp-playground.stopPlayground");
    console.log("PASS debug launch and inline output on save", vs.version);
    return;
  }
  if (process.env.CSP_SCENARIO === "handoff") {
    assert.ok(api.active());
    assert.equal(
      vs.window.activeTextEditor.document.uri.fsPath,
      path.join(folder, "Program.cs")
    );
    assert.equal(api.pid(), undefined);
    assert.ok(!fs.existsSync(path.join(folder, "unexpected")));
    await vs.commands.executeCommand("csharp-playground.stopPlayground");
    console.log(
      "PASS destination window claimed handoff without execution on VS Code",
      vs.version
    );
    return;
  }
  const command = (name) =>
    vs.commands.executeCommand("csharp-playground." + name);
  console.log("Editor smoke on VS Code", vs.version);
  assert.equal(api.active(), false);
  await command("newPlayground");
  assert.ok(api.active());
  let editor = vs.window.activeTextEditor;
  const doc = editor.document;
  assert.equal(doc.uri.fsPath, path.join(folder, "Program.cs"));
  assert.equal(api.pid(), undefined);
  assert.equal(
    vs.workspace.getConfiguration("editor").get("inlayHints.enabled"),
    "off"
  );
  const edit = async (source) =>
    assert.ok(
      await editor.edit((b) =>
        b.replace(
          new vs.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
          source
        )
      )
    );
  const rendered = (accept) =>
    next(
      api.rendered,
      (e) => e.uri === doc.uri.toString() && accept(e.options)
    );
  const labels = (opts) => opts.map((o) => o.renderOptions.after.contentText);
  try {
    for (const value of [10, 20]) {
      await edit(
        "var x = " + value + ";\nx++;\nx++;\nint a=1,b=2; Console.WriteLine(x);"
      );
      const result = rendered((opts) => labels(opts)[0] === "x = " + value);
      assert.ok(await doc.save());
      const { options } = await result;
      assert.equal(options.length, 4);
      assert.deepEqual(labels(options).slice(1, 3), [
        "x = " + (value + 1),
        "x = " + (value + 2)
      ]);
      assert.match(labels(options)[3], /a = 1.*b = 2/);
      assert.equal(options[0].hoverMessage.isTrusted, false);
      assert.equal(options[0].range.end.character, doc.lineAt(0).text.length);
    }
    if (process.env.CSP_VISUAL_CHECK) {
      // Optional pause for a human to inspect the two completed saves.
      await new Promise((resolve) => setTimeout(resolve, 30000));
    }
    await edit('var x = 99; File.AppendAllText("count","1");');
    const manual = rendered((opts) => labels(opts)[0] === "x = 99");
    await command("runPlayground");
    await manual;
    assert.ok(doc.isDirty);
    const repaint = rendered((opts) => labels(opts)[0] === "x = 99");
    await vs.commands.executeCommand("workbench.action.splitEditor");
    await repaint;
    assert.equal(fs.readFileSync(path.join(folder, "count"), "utf8"), "1");
    await vs.commands.executeCommand("workbench.action.closeActiveEditor");
    const other = path.join(folder, "Other.cs");
    fs.writeFileSync(other, "// unrelated");
    const otherEditor = await vs.window.showTextDocument(vs.Uri.file(other));
    assert.ok(
      await otherEditor.edit((b) =>
        b.insert(new vs.Position(0, 0), 'File.AppendAllText("count","wrong");')
      )
    );
    await otherEditor.document.save();
    const hidden = rendered((opts) => labels(opts)[0] === "x = 99");
    editor = await vs.window.showTextDocument(doc);
    await hidden;
    assert.equal(fs.readFileSync(path.join(folder, "count"), "utf8"), "1");
    await edit('var partial = 3; throw new Exception("failure");');
    const partial = rendered((opts) => labels(opts)[0] === "partial = 3");
    await doc.save();
    await partial;
    await edit("int x = ;");
    const invalid = rendered((opts) => opts.length === 0);
    await doc.save();
    await invalid;
    assert.ok(
      vs.languages
        .getDiagnostics(doc.uri)
        .some((d) => d.source === "C# Playground")
    );
    await edit("// empty");
    const empty = rendered((opts) => opts.length === 0);
    await doc.save();
    await empty;
    assert.ok(
      !vs.languages
        .getDiagnostics(doc.uri)
        .some((d) => d.source === "C# Playground")
    );
    const marker = path.join(folder, "running");
    const watcher = fs.watch(folder, (_, name) => {
      if (name === "running") {
        watcher.emit("started");
      }
    });
    try {
      const started = require("node:events").once(watcher, "started", {
        signal: AbortSignal.timeout(15000)
      });
      await edit('File.WriteAllText("running","1"); while(true){}');
      await command("runPlayground");
      await started;
      assert.ok(fs.existsSync(marker));
      await command("cancelExecution");
      assert.ok(api.active());
    } finally {
      watcher.close();
    }
    await edit("var recovered=42;");
    const recovered = rendered((opts) => labels(opts)[0] === "recovered = 42");
    await doc.save();
    await recovered;
    await command("stopPlayground");
    assert.equal(api.pid(), undefined);
    await edit('File.AppendAllText("count","x");');
    await doc.save();
    await command("continuePlayground");
    await command("continuePlayground");
    assert.equal(api.pid(), undefined);
    assert.equal(fs.readFileSync(path.join(folder, "count"), "utf8"), "1");
    assert.equal(fs.readFileSync(doc.uri.fsPath, "utf8"), doc.getText());
    console.log(
      "PASS New, one-save 10/20, duplicate lines, unsaved Run, split and hidden repaint, unrelated file, runtime error, diagnostics, empty, Cancel, recovery, Stop, Continue"
    );
  } finally {
    await command("stopPlayground");
  }
};
