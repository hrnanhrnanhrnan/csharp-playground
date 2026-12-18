import * as vs from "vscode";
import type { ExecuteResult, SourceRange } from "../worker/Protocol";

const colors = [1, 2, 3].map(
  (level) => new vs.ThemeColor("editorBracketHighlight.foreground" + level)
);

function objectDetail(text: string) {
  // Only object headers end in an opening brace followed by a real newline.
  return text.replace(
    /^( *)(.*>) \{(?=\n)/gm,
    "$1$2\n$1{"
  );
}

function objectParts(text: string) {
  const parts: { contentText: string; color: vs.ThemeColor }[] = [];
  let start = 0;
  const stack: boolean[] = [];
  let depth = 0;
  function flush(end: number) {
    if (end > start) {
      parts.push({
        contentText: text.slice(start, end),
        color: colors[Math.max(0, depth - 1) % colors.length]
      });
      start = end;
    }
  }
  // Skip quoted literals, including escaped quotes. Dictionary braces don't
  // introduce a new object color.
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|<[^<>\s]+> \{|[{}]/gu)) {
    const word = token[0];
    if (word === "}") {
      if (stack.pop()) {
        flush(token.index + 1);
        depth--;
      }
    } else if (word === "{") {
      stack.push(false);
    } else if (!word.startsWith('"') && !word.startsWith("'")) {
      if (depth) {
        flush(token.index);
      }
      stack.push(true);
      depth++;
    }
  }
  flush(text.length);
  return parts;
}

export class PlaygroundRenderer {
  private types: vs.TextEditorDecorationType[] = [];

  private ensureTypes(count: number) {
    if (this.types.length >= count) {
      return;
    }
    // VS Code sorts same-position after decorations by CSS class, which starts
    // with the type key followed by a content-dependent hash. Give each column
    // of segments a distinct prefix so text changes cannot reorder siblings.
    while (this.types.length < count) {
      this.types.push(vs.window.createTextEditorDecorationType({
        rangeBehavior: vs.DecorationRangeBehavior.ClosedClosed,
        after: { color: new vs.ThemeColor("editorCodeLens.foreground") }
      }));
    }
    this.types.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  }
  private diagnostics =
    vs.languages.createDiagnosticCollection("csharp-playground");
  private bar = vs.window.createStatusBarItem(vs.StatusBarAlignment.Left, 1);
  private last?: ExecuteResult;
  private runtimePromptShown = false;
  constructor(
    private output: vs.OutputChannel,
    private observe?: (uri: string, options: vs.DecorationOptions[], keys: string[]) => void
  ) {
    this.bar.command = "csharp-playground.showOutput";
  }
  status(label: string, detail?: string) {
    this.bar.text = "C# Playground · " + label;
    this.bar.tooltip = detail ?? "Show C# Playground output";
    if (detail) {
      if (
        !this.runtimePromptShown &&
        label === "Error" &&
        detail.includes("https://dotnet.microsoft.com/")
      ) {
        this.runtimePromptShown = true;
        void vs.window
          .showErrorMessage(detail, "Get .NET 10")
          .then((choice) => {
            if (choice) {
              void vs.env.openExternal(
                vs.Uri.parse("https://dotnet.microsoft.com/download/dotnet/10")
              );
            }
          });
      }
      this.output.appendLine("\n" + detail);
    }
    if (label) {
      this.bar.show();
    } else {
      this.bar.hide();
    }
    void vs.commands.executeCommand(
      "setContext",
      "csharp-playground.running",
      label === "Running"
    );
  }
  clear() {
    this.last = undefined;
    this.diagnostics.clear();
    for (const editor of vs.window.visibleTextEditors) {
      for (const type of this.types) {
        editor.setDecorations(type, []);
      }
    }
  }
  render(result: ExecuteResult) {
    const doc = vs.workspace.textDocuments.find(
      (d) =>
        d.uri.toString() === result.documentUri &&
        d.version === result.documentVersion &&
        !d.isClosed
    );
    if (!doc) {
      this.clear();
      return;
    }
    function range(r: SourceRange) {
      const span = new vs.Range(
        r.start.line,
        r.start.character,
        r.end.line,
        r.end.character
      );
      if (
        !doc!.validateRange(span).isEqual(span) ||
        span.start.line !== r.start.line ||
        span.start.character !== r.start.character
      ) {
        throw Error("Invalid source position from worker.");
      }
      return span;
    }
    const lines = new Map<number, { preview: string; detail: string; object: boolean }[]>();
    const events = [...result.values, ...result.output].sort(
      (a, b) => a.sequence - b.sequence
    );
    for (const item of events) {
      if (!item.range) {
        continue;
      }
      const line = range(item.range).end.line;
      const items = lines.get(line) ?? [];
      const prefix = "name" in item && item.name ? item.name + " = " : "";
      const text =
        "text" in item
          ? item.text.replace(/\r?\n$/, "")
          : prefix + item.formattedValue;
      if ("text" in item && !text && items.length && !item.truncated) {
        continue;
      }
      const suffix = item.truncated ? "…" : "";
      const object = !("text" in item) && text.includes("{\n");
      const detail = (object ? objectDetail(text) : text || "↵") + suffix;
      items.push({
        object,
        preview: "text" in item ? detail : prefix + item.displayValue + suffix,
        detail
      });
      lines.set(line, items);
    }
    const groups: vs.DecorationOptions[][] = [];
    for (const [line, items] of lines) {
      const end = doc.lineAt(line).range.end;
      const hover = new vs.MarkdownString();
      hover.isTrusted = false;
      hover.supportHtml = false;
      const hasObject = items.some((item) => item.object);
      hover.appendCodeblock(
        items.map((item) => item.detail).join("\n").slice(0, 8192).replaceAll("```", "``\u200b`"),
        hasObject ? "csharp" : ""
      );
      const preview = items
        .map((item) => item.preview)
        .join("  ·  ")
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\r?\n/g, " ↵ ")
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");
      const contentText =
        preview.length > 160 ? preview.slice(0, 159) + "…" : preview || "↵";
      const parts = hasObject ? objectParts(contentText) : [{ contentText }];
      for (const [index, part] of parts.entries()) {
        (groups[index] ??= []).push({
          range: new vs.Range(end, end),
          hoverMessage: index === 0 ? hover : undefined,
          renderOptions: {
            after: { ...part, margin: index === 0 ? "0 0 0 1.5em" : "0" }
          }
        });
      }
    }
    if (this.last !== result) {
      const existing = vs.languages.getDiagnostics(doc.uri);
      const diagnostics: vs.Diagnostic[] = [];
      for (const d of result.diagnostics) {
        if (!d.range) {
          this.output.appendLine(d.id + " " + d.message);
          continue;
        }
        const span = range(d.range);
        if (
          existing.some(
            (other) =>
              other.source !== "C# Playground" &&
              other.range.isEqual(span) &&
              other.message === d.message
          )
        ) {
          continue;
        }
        const diagnostic = new vs.Diagnostic(
          span,
          d.message,
          d.severity === "error"
            ? vs.DiagnosticSeverity.Error
            : d.severity === "warning"
              ? vs.DiagnosticSeverity.Warning
              : vs.DiagnosticSeverity.Information
        );
        diagnostic.code = d.id;
        diagnostic.source = "C# Playground";
        diagnostics.push(diagnostic);
      }
      this.diagnostics.set(doc.uri, diagnostics);
      for (const o of result.output) {
        this.output.append(o.text);
      }
      this.last = result;
    }
    this.ensureTypes(groups.length);
    for (const editor of vs.window.visibleTextEditors) {
      if (editor.document === doc) {
        for (const [index, type] of this.types.entries()) {
          editor.setDecorations(type, groups[index] ?? []);
        }
        this.observe?.(result.documentUri, groups.flat(),
          groups.flatMap((group, index) => group.map(() => this.types[index].key)));
      }
    }
  }
  dispose() {
    for (const type of this.types) {
      type.dispose();
    }
    this.bar.dispose();
    this.diagnostics.dispose();
  }
}
