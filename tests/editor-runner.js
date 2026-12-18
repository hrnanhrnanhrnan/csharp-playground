const { downloadAndUnzipVSCode } = require("@vscode/test-electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "CSP editor Å "));
  const folder = path.join(root, "playground");
  fs.mkdirSync(folder);
  const scenario = process.env.CSP_SCENARIO || "editor";
  const profile = path.join(root, "profile");
  fs.mkdirSync(path.join(profile, "User"), { recursive: true });
  fs.writeFileSync(
    path.join(profile, "User", "settings.json"),
    JSON.stringify({
      "editor.inlayHints.enabled": "off",
      "files.autoSave": "off",
      "security.workspace.trust.startupPrompt": "never",
      "csharp-playground.timeoutMs": 15000,
      "workbench.startupEditor": "none"
    })
  );
  try {
    if (scenario !== "editor") {
      fs.writeFileSync(path.join(folder, ".playground"), "");
      fs.writeFileSync(
        path.join(folder, "Program.cs"),
        'File.WriteAllText("unexpected","1");'
      );
    }
    if (scenario === "handoff") {
      const {
        PlaygroundWorkspace
      } = require("../out/workspace/PlaygroundWorkspace");
      const storage = path.join(
        profile,
        "User",
        "globalStorage",
        "hrnan.csharp-playground"
      );
      await new PlaygroundWorkspace(
        folder,
        path.resolve("resources"),
        storage
      ).handoff();
    }
    const executable =
      process.env.VSCODE_EXECUTABLE_PATH ||
      (await downloadAndUnzipVSCode(process.env.VSCODE_VERSION || "stable"));
    // Pass paths as individual arguments even on Windows, where test-electron 2.x uses a shell.
    require("node:child_process").execFileSync(
      executable,
      [
        folder,
        "--extensionDevelopmentPath=" +
          path.resolve(process.env.CSP_EXTENSION_PATH || "."),
        "--extensionTestsPath=" + path.resolve(__dirname, "editor.js"),
        "--disable-extensions",
        ...(scenario === "restricted" ? [] : ["--disable-workspace-trust"]),
        "--disable-updates",
        "--disable-gpu",
        "--skip-welcome",
        "--skip-release-notes",
        "--user-data-dir=" + profile,
        "--extensions-dir=" + path.join(root, "extensions")
      ],
      {
        env: {
          ...process.env,
          CSP_TEST_FOLDER: folder,
          CSP_DEBUG_PLAYGROUND: scenario === "debug" ? "1" : ""
        },
        stdio: "inherit",
        timeout: 120000
      }
    );
  } finally {
    fs.rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200
    });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
