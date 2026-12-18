# C# Playground

Write a short C# script in `Program.cs`, save once, and see runtime values beside the statements that produced them. Use **C# Playground: Show Output** for the console transcript. Inline results are editor decorations and work with inlay hints turned off.

## Getting started

Use desktop VS Code 1.110.0 or later in a trusted workspace. Install the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10) and put `dotnet` on PATH. The SDK includes the runtime. Running an existing playground only requires **Microsoft.NETCore.App 10.x** on the workspace host. Creating a project and using C# project tooling require an SDK. Check with `dotnet --list-runtimes` and `dotnet --list-sdks`.

1. Open the Command Palette and choose **C# Playground: New Playground**. From another workspace this opens a separate window. Use **Continue Playground** for existing work.
2. In the playground window, edit and save `Program.cs`, or choose **Run Playground** to execute the current buffer, including unsaved edits. Opening, focusing, trusting or reloading a window never runs saved code by itself.
3. Hover over the end of a line to inspect bounded detail. Click the status bar item to open the output log. Compiler diagnostics appear in Problems.

```csharp
var x = 10;
x += 10;
x += 10;
Console.WriteLine("Total: {0}", x);
```

The first three lines show 10, 20 and 30. The fourth shows `Total: 30`. Edits clear outdated results immediately. A newer run replaces queued work. **Cancel Execution** cancels the current run but keeps the playground armed. **Stop Playground** disarms it and shuts down the worker. After closing and reopening the file in an armed session, save or run again. After window reload, choose Continue.

## Inspect nested objects

Save this example in the playground to see how values are grouped.

```csharp
class Location { public string City { get; set; } = ""; }
class User
{
    public string Name { get; set; } = "";
    public Location Location { get; set; } = new();
}

var user = new User { Name = "Robin", Location = new Location { City = "Umeå" } };
```

The inline preview uses your theme’s bracket colors to distinguish nesting levels. Each closing brace matches its object.

```text
user = <User> { Name = "Robin", Location = <Location> { City = "Umeå" } }
```

Hover at the end of the line for an indented view with C# highlighting. Angle brackets identify the runtime type at each level.

```csharp
user = <User>
{
    Name = "Robin",
    Location = <Location>
    {
        City = "Umeå"
    }
}
```

The preview shows public auto-properties and public instance fields. It skips computed properties to avoid running your getters. An object with no readable members shows only its type. Cycles and deeply nested values are shortened with `…`.

## Your files and permissions

The single playground lives in `~/.csharp_playground/playground` (on Windows, under your user profile). Continue requires `.playground` and `Program.cs` and never recreates either. New asks before resetting existing content. It replaces only the sample source and supplies a missing marker or project. It retains existing project files, package references and other files. Back up work before choosing Reset. Old analyzer files and state are ignored and left in place. No migration or worker restore runs at activation.

A one-use window handoff expires after 60 seconds. If the destination window was already open, trust was pending, or the handoff expired, choose Continue there. Use one window per physical playground. Two independently armed windows may each run code. Symbolic links for the playground directory, marker or program are unsupported.

**Scripts run with your account's permissions.** They can read and modify files, use the network and launch processes. Only run code you trust. The separate local worker is not a sandbox. The extension sends source to that worker through private pipes, opens no listening port and sends no telemetry. Cancellation cannot reverse side effects. A timeout may terminate the worker but cannot guarantee termination of descendants. There is no automatic retry after a crash or timeout.

## User settings

| Setting | Default | Behavior |
| --- | --- | --- |
| `csharp-playground.executionMode` | `save` | All saves including Auto Save. `manual` uses Run only. `change` executes edits automatically, including side effects. Saving flushes a pending change once. |
| `csharp-playground.debounceMs` | 500 | Delay in change mode, 200–2000 ms. |
| `csharp-playground.timeoutMs` | 5000 | Per-run budget, 250–60000 ms, including compilation. Worker startup has a separate 10 second budget. |
| `csharp-playground.dotnetVersion` | Highest installed SDK major | Integer such as 8 or 10 for new project tooling. An unavailable target is reported. Existing projects keep their target. |
| `csharp-playground.trace` | false | Record timestamps, IDs and revisions in C# Playground Trace without source. |

## Execution model and limits

Each run uses a fresh Roslyn C# 14 **script** with .NET 10 framework references and common imports for console, collections, LINQ, IO, networking, tasks and threading. The project target affects editor tooling only. The worker does not build the project, resolve project packages, run other files or support `#r` or `#load`. Namespaces, top-level program features and project-only APIs can behave differently. The working directory is the playground folder.

- Initialized script variables and block locals, including multiple declarators, and standalone simple variable assignments, compound assignments and increments are sampled after the statement. A later declarator in the same statement may already have changed an earlier variable. Loop histories show the first 20 visits per site.
- Captures skip unsupported scopes such as methods, lambdas, iterators and complex statement bodies, as well as nested mutations, indexers, properties, deconstruction, dynamic and ref-like values. Unsupported code can still run. If generated code fails to compile, the original runs once with a warning. A compiler error in the original runs nothing.
- Snapshots preserve values at the time of capture, including supported members of nested objects, arrays, lists and dictionaries. Later mutations do not change earlier results.
- Managed console writes are collected in order and returned on completion, including partial output on exceptions. Simple direct writes get source positions. Indirect writes can lack an inline position. Output written during argument evaluation can share the outer call's position. Standard input is empty. Interactive input, Debug output, raw streams, console replacement, native writes, lingering threads and fire-and-forget tasks are unsupported. For a fresh process after changing global state, Stop and Continue.
- Limits include 512 KiB of UTF-8 source, 1,000 values and 1,000 output chunks, 64 KiB combined console text, 25 elements per container, depth 3, 160 characters per preview, 4,096 per value and a 1 MiB result budget. The status shows truncation. Large output can reach a budget before an individual limit.

## Develop and verify

Use Node.js 24, npm and the .NET 10 SDK from the repository root. Dependency installation and first build need registry access. Close running development workers before publishing again on Windows.

```sh
npm ci
npm run backend:restore
npm run backend:build
npm run backend:test
npm run compile
npm test
npm run test:editor
npm run vsix
npm run verify:vsix
```

Compile checks types, lints, publishes the portable worker and bundles the extension. F5 builds the extension and opens the normal playground folder directly in the Extension Development Host. Close any other window using that folder first. In a trusted window the development build opens an existing Program.cs and listens for saves, or offers New Playground on first use. Edit and save to see inline results. Use Continue Playground if you granted trust after launch. Opening a separate window can load an older installed extension instead. The automated tests use disposable folders. The editor harness downloads stable VS Code through `@vscode/test-electron`, or uses `VSCODE_EXECUTABLE_PATH` when supplied. Set `VSCODE_VERSION=1.110.0` to test the minimum with no executable override. On headless Linux use `xvfb-run -a npm run test:editor`. Set `CSP_VISUAL_CHECK=1` for a 30-second inspection pause after the two saves.

### Test a local package

Run **C# Playground: Stop Playground** before replacing a running installation on Windows. Check that `node --version` reports 24.x. An older VSIX can remain after a failed build. In PowerShell 7 or Bash, chain the commands so installation only starts after both checks succeed.

```sh
npm run vsix && npm run verify:vsix && code --install-extension ./csharp-playground-2.0.0.vsix --force
```

Verification compares the extension bundle and worker files with the build and tests console output and a `<User>` snapshot using the extracted worker. After installation, run **Developer: Reload Window**, choose **C# Playground: Continue Playground** and save the nested object example.

For a manual smoke test, use a disposable OS account or back up your playground first. Disable inlay hints, run New, save the sample above, then change 10 on the first line to 20 and save once. Expect 20, 30 and 40. Try identical increments, split editors, wrapping, light and dark themes, another C# file, a syntax error and an exception after output. Try `while (true) { }`, Cancel and a timeout, then replace it with a normal script. Stop and save again. Verify no execution or terminals, Continue preserves the source, and a reload requires Continue. Check Restricted Mode separately with Workspace Trust enabled.

## Implementation notes

The TypeScript controller retains one running snapshot and only the newest pending snapshot. The renderer checks the current document and paints all matching visible editors. The .NET host accepts JSON-RPC v1 over header-delimited UTF-8 stdin/stdout with a single positional object. Methods are `initialize`, `playground/execute`, `playground/cancel` and `shutdown`. Concurrent execution is rejected as busy. Shutdown cancels work, acknowledges, then the client closes stdin. The parent waits for exit and enforces a 250 ms cancellation grace period. Output is returned with the final result.

The engine uses the original script semantic model and inserts helper calls at original token boundaries. Offsets and diagnostic positions use zero-based UTF-16 coordinates. The host serializes execution because managed console redirection is process-wide. The TypeScript watchdog is independent of Roslyn cancellation.
