using System.Collections;
using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Unicode;

namespace Playground.Engine;

internal sealed class ValueFormatter
{
    private static readonly JsonSerializerOptions LiteralOptions = new()
    {
        Encoder = JavaScriptEncoder.Create(UnicodeRanges.All)
    };
    private readonly StringBuilder text = new();
    private readonly HashSet<object> stack = new(ReferenceEqualityComparer.Instance);
    private int remaining = 100;
    public bool Truncated { get; private set; }

    internal static string Limit(string text, int length)
    {
        if (text.Length <= length)
        {
            return text;
        }
        return text[..(char.IsHighSurrogate(text[length - 1]) ? length - 1 : length)];
    }

    private void Append(string value)
    {
        int room = 4096 - text.Length;
        if (room > 0)
        {
            text.Append(Limit(value, room));
        }
        Truncated |= value.Length > room;
    }

    public string Format(object? value)
    {
        try
        {
            Visit(value, 0);
            return text.ToString();
        }
        catch (Exception)
        {
            Truncated = true;
            return "<unavailable>";
        }
    }

    private void Visit(object? value, int depth)
    {
        if (value is null)
        {
            Append("null");
            return;
        }
        var type = value.GetType();
        switch (value)
        {
            case string s:
                Truncated |= s.Length > 4096;
                Append(JsonSerializer.Serialize(Limit(s, 4096), LiteralOptions));
                return;
            case char c:
                Append("'" + JsonSerializer.Serialize(c, LiteralOptions)[1..^1].Replace("'", "\\'") + "'");
                return;
            case bool b:
                Append(b ? "true" : "false");
                return;
            case Enum or Guid or DateTime or DateTimeOffset or TimeSpan or DateOnly or TimeOnly or decimal
                or Half or Int128 or UInt128 or double or float or int or uint or long or ulong or short or ushort or byte or sbyte:
                Append(Convert.ToString(value, CultureInfo.InvariantCulture) ?? "");
                return;
        }

        bool dictionary = type.IsGenericType && type.GetGenericTypeDefinition() == typeof(Dictionary<,>);
        bool sequence = value is Array || (type.IsGenericType && type.GetGenericTypeDefinition() == typeof(List<>));
        if (depth >= 3 || !stack.Add(value))
        {
            Append("…");
            Truncated = true;
            return;
        }
        if (!dictionary && !sequence)
        {
            VisitObject(value, type, depth);
            stack.Remove(value);
            return;
        }
        Append(dictionary ? "{" : "[");
        int count = 0;
        IEnumerable entries = dictionary ? Entries((IDictionary)value) : (IEnumerable)value;
        foreach (object? item in entries)
        {
            if (!BeginItem(++count))
            {
                break;
            }
            if (dictionary && item is DictionaryEntry pair)
            {
                Visit(pair.Key, depth + 1);
                Append(": ");
                Visit(pair.Value, depth + 1);
            }
            else
            {
                Visit(item, depth + 1);
            }
        }
        Append(dictionary ? "}" : "]");
        stack.Remove(value);
    }

    private bool BeginItem(int count, int? indent = null)
    {
        if (count > 1)
        {
            Append(indent.HasValue ? "," : ", ");
        }
        if (indent.HasValue)
        {
            Indent(indent.Value);
        }
        if (count <= 25 && --remaining >= 0 && text.Length < 4096)
        {
            return true;
        }
        Append("…");
        Truncated = true;
        return false;
    }

    private void Indent(int depth) => Append("\n" + new string(' ', depth * 4));

    private void VisitObject(object value, Type type, int depth)
    {
        int count = 0;
        foreach (var (name, field) in Members(type))
        {
            if (count == 0)
            {
                Append("<" + type.Name.Split('`')[0] + "> {");
            }
            if (!BeginItem(++count, depth + 1))
            {
                break;
            }
            Append(name + " = ");
            Visit(field.GetValue(value), depth + 1);
        }
        if (count == 0)
        {
            Append("<" + type.Name + ">");
            return;
        }
        Indent(depth);
        Append("}");
    }

    private static IEnumerable<(string Name, FieldInfo Field)> Members(Type type)
    {
        const BindingFlags visible = BindingFlags.Instance | BindingFlags.Public;
        const BindingFlags backing = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        foreach (var property in type.GetProperties(visible))
        {
            // Read auto-property storage directly. Calling a getter could mutate the script.
            if (property.GetMethod is not { IsPublic: true } getter ||
                !getter.IsDefined(typeof(CompilerGeneratedAttribute), false))
            {
                continue;
            }
            var field = property.DeclaringType!.GetField($"<{property.Name}>k__BackingField", backing);
            if (field?.IsDefined(typeof(CompilerGeneratedAttribute), false) == true)
            {
                yield return (property.Name, field);
            }
        }
        foreach (var field in type.GetFields(visible))
        {
            yield return (field.Name, field);
        }
    }

    private static IEnumerable Entries(IDictionary dictionary)
    {
        foreach (DictionaryEntry pair in dictionary)
        {
            yield return pair;
        }
    }
}
