using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;
using Playground.Contracts;

namespace Playground.Engine;

internal sealed class Instrumentation(SemanticModel model, Collector collector)
{
    private readonly List<TextChange> edits = [];

    internal static SourceRange Range(Location location)
    {
        var span = location.GetLineSpan();
        return new(new(span.StartLinePosition.Line, span.StartLinePosition.Character),
                   new(span.EndLinePosition.Line, span.EndLinePosition.Character));
    }

    private int Site(SyntaxNode node, string? name, string kind)
    {
        collector.Sites.Add(new(Range(node.GetLocation()), name, kind));
        return collector.Sites.Count - 1;
    }

    // Only insert at original token boundaries. No newlines, copied expressions or changed arguments.
    private void Insert(int offset, string code) => edits.Add(new(new TextSpan(offset, 0), code));

    internal string Rewrite(CompilationUnitSyntax root)
    {
        foreach (var member in root.Members)
        {
            if (member is FieldDeclarationSyntax field)
            {
                Declarations(field, field.Declaration);
            }
            if (member is GlobalStatementSyntax global)
            {
                Visit(global.Statement);
            }
        }
        return root.SyntaxTree.GetText().WithChanges(edits).ToString();
    }

    private void Visit(StatementSyntax statement)
    {
        switch (statement)
        {
            case BlockSyntax block:
                foreach (var child in block.Statements)
                {
                    Visit(child);
                }
                break;
            case LocalDeclarationStatementSyntax local:
                Declarations(local, local.Declaration);
                break;
            case ExpressionStatementSyntax expression when !expression.SemicolonToken.IsMissing:
                Expression(expression);
                break;
            case IfStatementSyntax conditional:
                Visit(conditional.Statement);
                if (conditional.Else is not null)
                {
                    Visit(conditional.Else.Statement);
                }
                break;
            case ForStatementSyntax loop:
                Visit(loop.Statement);
                break;
            case ForEachStatementSyntax each:
                Visit(each.Statement);
                break;
            case WhileStatementSyntax loop:
                Visit(loop.Statement);
                break;
            case DoStatementSyntax loop:
                Visit(loop.Statement);
                break;
        }
    }

    private static bool Supported(ISymbol? symbol)
    {
        ITypeSymbol? type = symbol switch
        {
            ILocalSymbol { RefKind: RefKind.None } local => local.Type,
            IFieldSymbol { RefKind: RefKind.None, ContainingType.IsScriptClass: true } field => field.Type,
            _ => null
        };
        return type is { IsRefLikeType: false, TypeKind: not (TypeKind.Pointer or TypeKind.FunctionPointer or TypeKind.Dynamic) };
    }

    private void Declarations(SyntaxNode node, VariableDeclarationSyntax declaration)
    {
        foreach (var v in declaration.Variables)
        {
            if (v.Initializer != null && Supported(model.GetDeclaredSymbol(v)))
            {
                Capture(node, v.Identifier, v, false);
            }
        }
    }

    private void Capture(SyntaxNode node, SyntaxToken token, SyntaxNode site, bool embedded)
    {
        if (token.ValueText.Length > 256)
        {
            return;
        }
        int index = Site(site, token.ValueText, site is VariableDeclaratorSyntax ? "variable" : "assignment");
        if (embedded)
        {
            Insert(node.SpanStart, "{");
        }
        Insert(node.Span.End, $" __cspCapture07A1({index}, (object?)@{token.ValueText});" + (embedded ? "}" : ""));
    }

    private void Expression(ExpressionStatementSyntax statement)
    {
        if (statement.Expression is InvocationExpressionSyntax invocation && IsConsole(invocation))
        {
            int index = Site(statement, null, "console");
            Insert(statement.SpanStart, $"using (__cspConsole07A1({index})) {{");
            Insert(statement.Span.End, "}");
            return;
        }
        var target = statement.Expression switch
        {
            AssignmentExpressionSyntax a when a.Right is not RefExpressionSyntax => a.Left,
            PrefixUnaryExpressionSyntax p when p.IsKind(SyntaxKind.PreIncrementExpression) || p.IsKind(SyntaxKind.PreDecrementExpression) => p.Operand,
            PostfixUnaryExpressionSyntax p when p.IsKind(SyntaxKind.PostIncrementExpression) || p.IsKind(SyntaxKind.PostDecrementExpression) => p.Operand,
            _ => null
        };
        if (target is IdentifierNameSyntax id && Supported(model.GetSymbolInfo(id).Symbol))
        {
            Capture(statement, id.Identifier, statement, statement.Parent is not (BlockSyntax or GlobalStatementSyntax));
        }
    }

    private bool IsConsole(InvocationExpressionSyntax invocation)
    {
        if (model.GetSymbolInfo(invocation).Symbol is not IMethodSymbol { Name: "Write" or "WriteLine" } method)
        {
            return false;
        }
        var console = model.Compilation.GetTypeByMetadataName("System.Console");
        return SymbolEqualityComparer.Default.Equals(method.ContainingType, console)
            || (invocation.Expression is MemberAccessExpressionSyntax access
                && model.GetSymbolInfo(access.Expression).Symbol is IPropertySymbol { Name: "Error" } error
                && SymbolEqualityComparer.Default.Equals(error.ContainingType, console));
    }
}
