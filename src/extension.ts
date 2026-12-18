import * as vs from "vscode";
import { homedir } from "node:os";
import path from "node:path";
import { config } from "./config";
import { PlaygroundRenderer } from "./editor/PlaygroundRenderer";
import { ExecutionController } from "./execution/ExecutionController";
import { WorkerClient } from "./worker/WorkerClient";
import { PlaygroundWorkspace, samePath } from "./workspace/PlaygroundWorkspace";

let shutdown: (() => Promise<void>) | undefined;

export async function activate(context: vs.ExtensionContext) {
  const { workspace, window, commands } = vs;
  const test = context.extensionMode === vs.ExtensionMode.Test;
  const folder = test
    ? process.env.CSP_TEST_FOLDER
    : path.join(homedir(), ".csharp_playground", "playground");
  if (!folder) {
    throw Error("Missing isolated test folder.");
  }
  const project = new PlaygroundWorkspace(
    folder,
    context.asAbsolutePath("resources"),
    context.globalStorageUri.fsPath
  );
  const program = vs.Uri.file(project.program);
  const inWindow = () =>
    workspace.workspaceFolders?.some(
      (f) => f.uri.scheme === "file" && samePath(f.uri.fsPath, project.folder)
    ) === true;
  const allowed = () => workspace.isTrusted && inWindow() && project.valid();
  const output = window.createOutputChannel("C# Playground");
  const log = window.createOutputChannel("C# Playground Trace", { log: true });
  const observed = test
    ? new vs.EventEmitter<{ uri: string; options: vs.DecorationOptions[]; keys: string[] }>()
    : undefined;
  const view = new PlaygroundRenderer(
    output,
    observed ? (uri, options, keys) => observed.fire({ uri, options, keys }) : undefined
  );
  const worker = new WorkerClient(
    context.asAbsolutePath("dist/worker/Playground.Host.dll"),
    folder,
    context.extension.packageJSON.version
  );
  const controller = new ExecutionController(
    worker,
    view,
    allowed,
    config,
    (event) => {
      if (config().trace) {
        log.info(event);
      }
    }
  );
  let epoch = 0;
  let opening = false;
  const stopSession = () => {
    void commands.executeCommand(
      "setContext",
      "csharp-playground.active",
      false
    );
    return controller.stop();
  };
  const stop = () => {
    epoch++;
    return stopSession();
  };
  shutdown = stop;
  const activeDoc = () =>
    workspace.textDocuments.find(
      (d) =>
        d.uri.scheme === "file" &&
        samePath(d.uri.fsPath, project.program) &&
        !d.isClosed
    );
  async function open(create = false, automatic = false) {
    if (opening) {
      return;
    }
    opening = true;
    try {
      if (!workspace.isTrusted) {
        throw Error("Trust this workspace before opening a playground.");
      }
      const id = ++epoch;
      if (create) {
        if (activeDoc()?.isDirty) {
          throw Error(
            "Save or discard the unsaved playground edits before resetting."
          );
        }
        await stopSession();
        const created = await project.create(
          config().dotnetVersion,
          async () =>
            (await window.showWarningMessage(
              "Reset Program.cs to the welcome example? Existing project files will be kept.",
              { modal: true },
              "Reset Program.cs"
            )) === "Reset Program.cs",
          () => epoch === id && workspace.isTrusted && !activeDoc()?.isDirty
        );
        if (!created) {
          return;
        }
      }
      if (epoch !== id || !workspace.isTrusted) {
        return;
      }
      if (!project.valid()) {
        throw Error(
          "No valid playground found. Use New Playground to create one."
        );
      }
      if (!inWindow()) {
        if (automatic) {
          return;
        }
        await project.handoff();
        if (epoch === id) {
          await commands.executeCommand(
            "vscode.openFolder",
            vs.Uri.file(folder!),
            true
          );
        }
        return;
      }
      const doc = activeDoc() ?? (await workspace.openTextDocument(program));
      if (epoch !== id || !allowed()) {
        return;
      }
      await window.showTextDocument(doc);
      if (epoch !== id || !allowed() || doc.isClosed) {
        return;
      }
      controller.arm(doc.uri.toString());
      void commands.executeCommand(
        "setContext",
        "csharp-playground.active",
        true
      );
    } finally {
      opening = false;
    }
  }
  function command(name: string, action: () => unknown) {
    context.subscriptions.push(
      commands.registerCommand("csharp-playground." + name, async () => {
        try {
          await action();
        } catch (e) {
          if (test) {
            throw e;
          }
          void window.showErrorMessage("C# Playground · " + String(e));
        }
      })
    );
  }
  command("newPlayground", () => open(true));
  command("continuePlayground", () => open());
  command("stopPlayground", stop);
  command("cancelExecution", () => controller.cancel());
  command("showOutput", () => output.show(true));
  command("runPlayground", async () => {
    if (!controller.active || !allowed()) {
      throw Error(
        "Use Continue Playground in the trusted playground window first."
      );
    }
    const id = epoch;
    const doc = activeDoc();
    if (doc) {
      controller.run(doc);
      return;
    }
    const reopened = await workspace.openTextDocument(program);
    if (id === epoch && allowed()) {
      controller.run(reopened);
      await window.showTextDocument(reopened);
    }
  });
  context.subscriptions.push(
    output,
    log,
    view,
    workspace.onDidSaveTextDocument((doc) => controller.save(doc)),
    workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length) {
        controller.change(e.document);
      }
    }),
    workspace.onDidCloseTextDocument((doc) => controller.close(doc)),
    workspace.onDidChangeWorkspaceFolders(() => {
      if (!inWindow()) {
        void stop().catch((e) => log.error(String(e)));
      }
    }),
    workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("csharp-playground")) {
        controller.configChanged();
      }
    }),
    window.onDidChangeVisibleTextEditors(() => controller.repaint())
  );
  if (observed) {
    context.subscriptions.push(observed);
  }
  if (inWindow() && workspace.isTrusted) {
    const debugLaunch =
      context.extensionMode !== vs.ExtensionMode.Production &&
      process.env.CSP_DEBUG_PLAYGROUND === "1";
    const claimed = await project.claim();
    if (epoch === 0 && (claimed || debugLaunch)) {
      if (project.valid()) {
        await open(false, true);
      } else if (debugLaunch) {
        void window
          .showInformationMessage("Create a C# playground here?", "New Playground")
          .then((choice) => {
            if (choice && epoch === 0) {
              void commands.executeCommand("csharp-playground.newPlayground");
            }
          });
      }
    }
  }
  return observed
    ? {
        rendered: observed.event,
        active: () => controller.active,
        pid: () => worker.pid
      }
    : undefined;
}
export async function deactivate() {
  await shutdown?.();
  shutdown = undefined;
}
