using Playground.Contracts;
using Playground.Engine;
using Xunit;

public class EngineTests
{
    private static async Task<ExecuteResult> Run(string source, string status = "success")
    {
        var result = await new ExecutionEngine().ExecuteAsync(new("id", "file:///Program.cs", 1, source, "/Program.cs", 5000));
        Assert.True(result.Status == status, result.Status + result.ErrorMessage + string.Join("; ", result.Diagnostics.Select(d => d.Message)));
        return result;
    }

    private static string Text(ExecuteResult result) => string.Concat(result.Output.Select(o => o.Text));

    [Theory]
    [InlineData("var x=10;\nx+=10;\nx+=10;", "10,20,30")]
    [InlineData("var x=0;\nx++;\nx++;", "0,1,2")]
    [InlineData("int a=1,b=2; if(a==1) ++b; else b--;", "1,2,3")]
    [InlineData("var items=new List<int>{1}; items.Add(2);", "[1]")]
    [InlineData("for(int i=0;i<3;i++){var n=i*2; n++;}", "0,1,2,3,4,5")]
    [InlineData("int calls=0; int Next()=>++calls; int x=0; x+=Next(); var count=calls;", "0,0,1,1")]
    [InlineData("var x=1; { int x=2; x++; } ++x;", "1,2,3,2")]
    [InlineData("var x=await Task.FromResult(Enumerable.Range(1,3).Sum());", "6")]
    [InlineData("int y; y=3; var @class=y;", "3,3")]
    public async Task History(string source, string expected)
    {
        var r = await Run(source);
        Assert.Equal(expected, string.Join(",", r.Values.Select(v => v.FormattedValue)));
        Assert.Equal(Enumerable.Range(0, r.Values.Length), r.Values.Select(v => v.Sequence));
    }

    [Fact]
    public async Task OriginalCoordinates()
    {
        var r = await Run("// hi\r\n\r\nvar s=\"😀\"; int å=0;\r\nå++;\r\nå++;");
        Assert.Equal(16, r.Values[1].Range.Start.Character);
        Assert.Equal([2, 2, 3, 4], r.Values.Select(v => v.Range.Start.Line).ToArray());
    }

    [Fact]
    public async Task ConsoleOverloadsAndStreams()
    {
        var r = await Run("""
            using C=System.Console;
            using static System.Console;
            C.Write("a"); WriteLine("b");
            Console.WriteLine("{0}:{1}",1,2);
            Console.Error.WriteLine("Å😀\nline");
            Console.WriteLine((string)null);
            Console.WriteLine();
            """);
        string nl = Environment.NewLine;
        Assert.Equal($"ab{nl}1:2{nl}Å😀\nline{nl}{nl}{nl}", Text(r));
        Assert.All(r.Output, o => Assert.NotNull(o.Range));
        Assert.Contains(r.Output, o => o.Stream == "stderr" && o.Range!.Start.Line == 4);
    }

    [Fact]
    public async Task CustomConsoleAndIndirectOutput()
    {
        var r = await Run("class Console { public static void WriteLine(int a) => System.Console.Write(a+1); } Console.WriteLine(3);");
        Assert.Equal("4", Text(r));
        Assert.Null(Assert.Single(r.Output).Range);
    }

    [Fact]
    public async Task RestoresConsoleAndFreshState()
    {
        var writer = Console.Out;
        var r = await Run("var x=2; Console.Write(x); throw new Exception(\"oops\");", "runtimeError");
        Assert.Same(writer, Console.Out);
        Assert.Contains("oops", r.ErrorMessage);
        Assert.Equal("2", Text(r));
        Assert.Single(r.Values);
        Assert.Empty((await Run("Console.Write(x);", "compilationError")).Output);
        Assert.Equal("ok", Text(await Run("Console.Write(\"ok\");")));
    }

    [Theory]
    [InlineData("Console.Write(1);\nint x=;", 1)]
    [InlineData("#r \"unknown.dll\"", 0)]
    [InlineData("#load \"unknown.csx\"", 0)]
    public async Task RejectBeforeRunning(string source, int line)
    {
        var r = await Run(source, "compilationError");
        Assert.Empty(r.Output);
        Assert.Empty(r.Values);
        Assert.Equal(line, r.Diagnostics[0].Range!.Start.Line);
    }

    [Fact]
    public async Task ObjectSnapshotsShowPublicDataWithoutCallingGetters()
    {
        var r = await Run("""
            class User {
                public int Number { get; set; }
                public string Name { get; init; }
                public User Friend { get; set; }
                public bool Active = true;
                private string Secret { get; } = "hidden";
                public int Computed { get { Console.Write("unexpected"); return 0; } }
            }
            var user = new User { Number = 2, Name = "Stefan" };
            user.Number = 3;
            user.Friend = user;
            var users = new[] { user };
            """);
        Assert.Equal("<User> { Number = 2, Name = \"Stefan\", Friend = null, Active = true }", r.Values[0].DisplayValue);
        Assert.Equal("[<User> { Number = 3, Name = \"Stefan\", Friend = …, Active = true }]", r.Values[^1].DisplayValue);
        Assert.True(r.Values[^1].Truncated);
        Assert.Empty(r.Output);
    }

    [Fact]
    public async Task NestedObjectsKeepUnicodeAndIndentOnlyInDetails()
    {
        var r = await Run("""
            class Location { public string City { get; set; } public char Letter { get; set; } }
            class User { public Location Location { get; set; } }
            var user = new User { Location = new Location { City = "Umeå, {ÄÖ}\n", Letter = 'å' } };
            """);
        var snapshot = Assert.Single(r.Values);
        Assert.Equal("""<User> { Location = <Location> { City = "Umeå, {ÄÖ}\n", Letter = 'å' } }""", snapshot.DisplayValue);
        Assert.Equal("""
            <User> {
                Location = <Location> {
                    City = "Umeå, {ÄÖ}\n",
                    Letter = 'å'
                }
            }
            """.ReplaceLineEndings("\n"), snapshot.FormattedValue);
    }

    [Fact]
    public async Task NoGettersLazyEnumerationOrToString()
    {
        var r = await Run("""
            class Example {
                public int X => throw new Exception();
                public override string ToString() => throw new Exception();
            }
            var instance=new Example();
            var lazy=Enumerable.Range(0,1).Select(i=>instance.X);
            var cycle=new List<object>(); cycle.Add(cycle);
            var snapshot=cycle;
            var dict=new Dictionary<int,int>{{1,2}};
            """);
        Assert.Equal("<Example>", r.Values[0].FormattedValue);
        Assert.True(r.Values[3].Truncated);
        Assert.Equal("{1: 2}", r.Values[4].FormattedValue);
    }

    [Fact]
    public async Task CapsDoNotStopScript()
    {
        var r = await Run("var s=new string('x',100000); var a=new int[5000]; int n=0; for(int i=0;i<2000;i++) n++; Console.Write(n); Console.Write(s);");
        Assert.True(r.Truncated);
        Assert.True(r.Values[0].Truncated && r.Values[1].Truncated);
        Assert.Equal(23, r.Values.Length);
        Assert.StartsWith("2000", Text(r));
        Assert.Equal(65536, Text(r).Length);
    }

    [Fact]
    public async Task FallbackRunsOriginalExactlyOnce()
    {
        var r = await Run("var __cspCapture07A1=1; Console.Write(__cspCapture07A1);");
        Assert.Equal("1", Text(r));
        Assert.Contains(r.Diagnostics, d => d.Id == "CSP002");
    }
}
