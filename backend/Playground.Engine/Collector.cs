using System.Text;
using Playground.Contracts;

namespace Playground.Engine;

internal record Site(SourceRange Range, string? Name, string Kind);

public sealed class Collector
{
    internal readonly List<Site> Sites = [];
    internal readonly List<RuntimeValue> Values = [];
    internal readonly List<ConsoleOutput> Output = [];
    internal bool Truncated { get; private set; }

    private readonly Dictionary<int, int> visits = [];
    private readonly AsyncLocal<int?> consoleSite = new();
    private static readonly AsyncLocal<Collector?> Current = new();
    private readonly object gate = new();
    private int sequence;
    private int bytesLeft = 65536;
    // Allow worst-case JSON escaping, including metadata, under the total wire budget.
    private int valueBudget = 360_000;
    private bool closed;

    internal void Enter() => Current.Value = this;

    internal void Close()
    {
        lock (gate)
        {
            closed = true;
        }
        Current.Value = null;
    }

    public void __cspCapture07A1(int index, object? value)
    {
        lock (gate)
        {
            if (closed || Current.Value != this || index < 0 || index >= Sites.Count)
            {
                return;
            }
            int count = visits.GetValueOrDefault(index);
            if (count >= 20 || Values.Count >= 1000 || valueBudget <= 0)
            {
                Truncated = true;
                return;
            }
            visits[index] = count + 1;
            var site = Sites[index];
            var formatter = new ValueFormatter();
            var formatted = formatter.Format(value);
            string? type = value is null ? null : ValueFormatter.Limit(value.GetType().FullName ?? value.GetType().Name, 256);
            var compact = formatted.Contains('\n')
                ? System.Text.RegularExpressions.Regex.Replace(formatted, @"\n *", " ")
                : formatted;
            var display = compact.Length > 160 ? ValueFormatter.Limit(compact, 159) + "…" : compact;
            valueBudget -= 280 + 6 * (formatted.Length + display.Length + (type?.Length ?? 0) + (site.Name?.Length ?? 0));
            if (valueBudget < 0)
            {
                Truncated = true;
                return;
            }
            Truncated |= formatter.Truncated;
            Values.Add(new(sequence++, site.Range, site.Name, site.Kind, type, display, formatted, formatter.Truncated));
        }
    }

    public IDisposable __cspConsole07A1(int index)
    {
        int? previous = consoleSite.Value;
        consoleSite.Value = index;
        return new Scope(() => consoleSite.Value = previous);
    }

    private sealed class Scope(Action restore) : IDisposable
    {
        public void Dispose() => restore();
    }

    internal TextWriter Writer(string stream) => new CaptureWriter(this, stream);

    private sealed class CaptureWriter(Collector owner, string stream) : TextWriter
    {
        public override Encoding Encoding => Encoding.UTF8;
        public override void Write(char value) => Write(value.ToString());
        public override void Write(char[] buffer, int index, int count) => Write(buffer.AsSpan(index, count));
        public override void Write(string? value) => Write(value.AsSpan());
        public override void Write(ReadOnlySpan<char> text)
        {
            lock (owner.gate)
            {
                if (owner.closed || Current.Value != owner || text.IsEmpty)
                {
                    return;
                }
                if (owner.Output.Count >= 1000 || owner.bytesLeft == 0)
                {
                    owner.Truncated = true;
                    return;
                }
                int taken = 0;
                foreach (var rune in text.EnumerateRunes())
                {
                    if (rune.Utf8SequenceLength > owner.bytesLeft)
                    {
                        owner.bytesLeft = 0;
                        break;
                    }
                    owner.bytesLeft -= rune.Utf8SequenceLength;
                    taken += rune.Utf16SequenceLength;
                }
                bool limited = taken < text.Length;
                owner.Truncated |= limited;
                var range = owner.consoleSite.Value is int i && i >= 0 && i < owner.Sites.Count ? owner.Sites[i].Range : null;
                owner.Output.Add(new(owner.sequence++, range, stream, text[..taken].ToString(), limited));
            }
        }
    }
}
