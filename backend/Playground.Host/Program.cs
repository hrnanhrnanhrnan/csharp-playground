using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Playground.Contracts;
using Playground.Engine;
using StreamJsonRpc;

var input = Console.OpenStandardInput();
var output = Console.OpenStandardOutput();
Console.SetIn(TextReader.Null);
Console.SetOut(TextWriter.Null);
var formatter = new SystemTextJsonFormatter
{
    JsonSerializerOptions = new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    }
};
using var rpc = new JsonRpc(new HeaderDelimitedMessageHandler(output, input, formatter));
var service = new Service();
rpc.AddLocalRpcTarget(service);
rpc.StartListening();
try
{
    await rpc.Completion;
}
catch (Exception)
{
    Console.Error.WriteLine("Playground RPC disconnected.");
}
finally
{
    service.Shutdown();
}

internal sealed class Service
{
    private readonly object gate = new();
    private readonly ExecutionEngine engine = new();
    private CancellationTokenSource? active;
    private string? executionId;
    private bool ready;
    private bool stopping;

    [JsonRpcMethod("initialize")]
    public InitializeResult Initialize(InitializeRequest request)
    {
        lock (gate)
        {
            if (request is not { ProtocolVersion: Protocol.Version, ClientVersion.Length: > 0 and <= 128 } || ready || stopping)
            {
                throw new InvalidOperationException("Invalid initialization or unsupported protocol version. Expected v1.");
            }
            ready = true;
            return new(Protocol.Version, "2.0.0", Environment.Version.ToString(), "14.0", new(true, false));
        }
    }

    [JsonRpcMethod("playground/execute")]
    public async Task<ExecuteResult> Execute(ExecuteRequest request)
    {
        using var cts = new CancellationTokenSource();
        lock (gate)
        {
            if (!ready || stopping || active != null)
            {
                throw new InvalidOperationException("Worker busy or not initialized.");
            }
            if (request is not { ExecutionId.Length: > 0 and <= 128, DocumentVersion: >= 0,
                DocumentUri.Length: > 0 and <= 8192, FilePath.Length: > 0 and <= 8192,
                TimeoutMs: >= 250 and <= 60000, Source: not null }
                || !Uri.TryCreate(request.DocumentUri, UriKind.Absolute, out var uri) || !uri.IsFile
                || Encoding.UTF8.GetByteCount(request.Source) > Protocol.MaxSourceBytes)
            {
                throw new ArgumentException("Invalid execution request.");
            }
            active = cts;
            executionId = request.ExecutionId;
        }
        try
        {
            cts.CancelAfter(request.TimeoutMs);
            var result = await Task.Run(() => engine.ExecuteAsync(request, cts.Token));
            if (result.Status == "cancelled" && result.ElapsedMs >= request.TimeoutMs)
            {
                result = result with { Status = "timeout" };
            }
            while (JsonSerializer.SerializeToUtf8Bytes(result).Length > 1024 * 1024)
            {
                result = result with { Truncated = true, Values = result.Values[..(result.Values.Length / 2)],
                    Output = result.Output[..(result.Output.Length / 2)] };
            }
            return result;
        }
        finally
        {
            lock (gate)
            {
                active = null;
                executionId = null;
            }
        }
    }

    [JsonRpcMethod("playground/cancel")]
    public Acknowledgement Cancel(CancelRequest request)
    {
        lock (gate)
        {
            if (active == null || request.ExecutionId != executionId)
            {
                return new(false);
            }
            active.Cancel();
            return new(true);
        }
    }

    [JsonRpcMethod("shutdown")]
    public Acknowledgement Shutdown()
    {
        lock (gate)
        {
            stopping = true;
            active?.Cancel();
            return new(true);
        }
    }
}
