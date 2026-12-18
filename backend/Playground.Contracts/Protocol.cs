namespace Playground.Contracts;

public static class Protocol
{
    public const int Version = 1;
    public const int MaxSourceBytes = 512 * 1024;
}

public record InitializeRequest(int ProtocolVersion, string ClientVersion);
public record Capabilities(bool InlineValues, bool StreamingOutput);
public record InitializeResult(int ProtocolVersion, string WorkerVersion, string RuntimeVersion, string LanguageVersion, Capabilities Capabilities);
public record CancelRequest(string ExecutionId);
public record Acknowledgement(bool Accepted);
public record ExecuteRequest(string ExecutionId, string DocumentUri, int DocumentVersion, string Source, string FilePath, int TimeoutMs);
public record SourcePosition(int Line, int Character);
public record SourceRange(SourcePosition Start, SourcePosition End);
public record RuntimeValue(int Sequence, SourceRange Range, string? Name, string Kind, string? TypeName,
    string DisplayValue, string FormattedValue, bool Truncated);
public record ConsoleOutput(int Sequence, SourceRange? Range, string Stream, string Text, bool Truncated);
public record PlaygroundDiagnostic(string Id, string Severity, string Message, SourceRange? Range);
public record ExecuteResult(string ExecutionId, string DocumentUri, int DocumentVersion, string Status,
    long ElapsedMs, RuntimeValue[] Values, ConsoleOutput[] Output, PlaygroundDiagnostic[] Diagnostics,
    string? ErrorMessage, bool Truncated);
