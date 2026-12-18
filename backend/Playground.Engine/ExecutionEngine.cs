using System.Diagnostics;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Scripting;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Scripting;
using Playground.Contracts;

namespace Playground.Engine;

public sealed class ExecutionEngine
{
    private static readonly SemaphoreSlim ConsoleLock = new(1);
    private static readonly ScriptOptions Options = ScriptOptions.Default
        .WithLanguageVersion(LanguageVersion.CSharp14)
        .WithReferences(((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
            .Split(Path.PathSeparator).Where(file => Path.GetDirectoryName(file) == Path.GetDirectoryName(typeof(object).Assembly.Location))
            .Distinct().Select(file => MetadataReference.CreateFromFile(file)))
        .WithImports("System", "System.Collections", "System.Collections.Generic", "System.Linq",
            "System.Threading.Tasks", "System.Threading", "System.IO", "System.Console", "System.Net");

    public async Task<ExecuteResult> ExecuteAsync(ExecuteRequest request, CancellationToken token = default)
    {
        var watch = Stopwatch.StartNew();
        var collector = new Collector();
        var diagnostics = new List<PlaygroundDiagnostic>();
        bool limited = false;

        ExecuteResult Result(string status, string? error = null, bool keep = false)
        {
            return new(request.ExecutionId, request.DocumentUri, request.DocumentVersion, status, watch.ElapsedMilliseconds,
                keep ? [.. collector.Values] : [], keep ? [.. collector.Output] : [], [.. diagnostics],
                error == null ? null : ValueFormatter.Limit(error.ReplaceLineEndings(" "), 1024), limited || collector.Truncated);
        }

        try
        {
            if (Encoding.UTF8.GetByteCount(request.Source) > Protocol.MaxSourceBytes)
            {
                return Result("compilationError", "Source exceeds 512 KiB.");
            }
            var tree = CSharpSyntaxTree.ParseText(request.Source,
                new CSharpParseOptions(LanguageVersion.CSharp14, kind: SourceCodeKind.Script), cancellationToken: token);
            var directive = tree.GetRoot(token).DescendantTrivia().FirstOrDefault(t =>
                t.IsKind(SyntaxKind.LoadDirectiveTrivia) || t.IsKind(SyntaxKind.ReferenceDirectiveTrivia));
            if (directive.RawKind != 0)
            {
                diagnostics.Add(new("CSP001", "error", "#load and #r are unsupported.", Instrumentation.Range(directive.GetLocation())));
                return Result("compilationError");
            }

            var script = CSharpScript.Create(request.Source, Options, typeof(Collector));
            var compilation = script.GetCompilation();
            var problems = compilation.GetDiagnostics(token).Where(d => d.Severity != DiagnosticSeverity.Hidden)
                .OrderByDescending(d => d.Severity).Take(51).ToArray();
            limited = problems.Length > 50;
            foreach (var d in problems.Take(50))
            {
                diagnostics.Add(new(d.Id, d.Severity.ToString().ToLowerInvariant(), ValueFormatter.Limit(d.GetMessage(), 512),
                    d.Location.IsInSource ? Instrumentation.Range(d.Location) : null));
            }
            if (problems.Any(d => d.Severity == DiagnosticSeverity.Error))
            {
                return Result("compilationError");
            }

            var original = compilation.SyntaxTrees.Single();
            var root = (CompilationUnitSyntax)original.GetRoot(token);
            bool collision = root.DescendantTokens().Any(t => t.ValueText is "__cspCapture07A1" or "__cspConsole07A1");
            var rewritten = collision ? request.Source :
                new Instrumentation(compilation.GetSemanticModel(original), collector).Rewrite(root);
            if (rewritten != request.Source)
            {
                var instrumented = CSharpScript.Create(rewritten, Options, typeof(Collector));
                if (!instrumented.Compile(token).Any(d => d.Severity == DiagnosticSeverity.Error))
                {
                    script = instrumented;
                }
                else
                {
                    collision = true;
                }
            }
            if (collision)
            {
                diagnostics.Add(new("CSP002", "warning", "Inline capture unavailable. Running the original script once.", null));
            }

            await ConsoleLock.WaitAsync(token);
            var stdout = Console.Out;
            var stderr = Console.Error;
            try
            {
                collector.Enter();
                Console.SetOut(collector.Writer("stdout"));
                Console.SetError(collector.Writer("stderr"));
                var state = await script.RunAsync(collector, catchException: _ => true, cancellationToken: token);
                token.ThrowIfCancellationRequested();
                collector.Close();
                if (state.Exception is Exception ex)
                {
                    return Result("runtimeError", ex.GetType().Name + ": " + ex.Message, true);
                }
                return Result("success", keep: true);
            }
            finally
            {
                collector.Close();
                Console.SetOut(stdout);
                Console.SetError(stderr);
                ConsoleLock.Release();
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            return Result("cancelled");
        }
        catch (CompilationErrorException)
        {
            return Result("internalError", "Script emission failed before execution.");
        }
        catch (Exception ex)
        {
            return Result("internalError", "Engine failed (" + ex.GetType().Name + ").");
        }
    }
}
