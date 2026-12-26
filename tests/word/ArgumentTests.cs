using System;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    internal static partial class Tests
    {
        private const string SumData = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u0019r=3\\u001dm\\u001b\\u0019r\\u001d4\\u001b\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\sumab\""},null,null,null,null,null,null,{\""eqfs_c\"":\""\\\\superscript\""}]}]}}""}";
        private const string IntData = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u00191\\u001d4\\u001b\\u0019v\\u001d3\\u001bdv\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\intab\""},null,null,null,null,{\""eqfs_c\"":\""\\\\superscript\""}]}]}}""}";
        private const string SinData = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u001f(\\u001f)=\\u0019w\\u001d3\\u001b\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\sin\""},null,{\""eqfs_c\"":\""\\\\alpha\""},null,null,{\""eqfs_c\"":\""\\\\frac\""}]}]}}""}";
        private const string LogData = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u0019\\u001f\\u001d3\\u001bw\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\subscript\""} ,{\""eqfs_c\"":\""\\\\log\""}]}]}}""}";
        private const string CombinedData = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u0019v\\u001b+\\u001fq\\u001fr\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\boldsymbol\""},null,null,null,{\""eqfs_c\"":\""\\\\sin\""},null,{\""eqfs_c\"":\""\\\\ast\""}]}]}}""}";

        private static string Operator(string sign, string lower, string upper, string body)
        {
            string pos = sign == "∑" || sign == "∏" ? "undOvr" : "subSup";
            return "<m:nary><m:naryPr><m:chr m:val=\"" + sign + "\"/><m:limLoc m:val=\"" + pos + "\"/>" +
                (lower == "" ? "<m:subHide m:val=\"1\"/>" : "") + (upper == "" ? "<m:supHide m:val=\"1\"/>" : "") +
                "</m:naryPr><m:sub>" + lower + "</m:sub><m:sup>" + upper + "</m:sup><m:e>" + body + "</m:e></m:nary>";
        }

        private static string Function(string name, string body)
        {
            return "<m:func><m:fName>" + name + "</m:fName><m:e>" + body + "</m:e></m:func>";
        }

        private static string Power(string letter, string exponent)
        {
            return "<m:sSup><m:e>" + Run(letter) + "</m:e><m:sup>" + Run(exponent) + "</m:sup></m:sSup>";
        }

        private static void ArgumentChecks()
        {
            string bare = Operator("∑", "", "", "");
            foreach (var xml in new[] { Run("a+b"), Run("sin"), Run("∫"), Power("h", "3"), bare, bare + Run(" "),
                Function(Run("cos"), ""), "<m:f><m:num>" + bare + "</m:num><m:den>" + Run("v") + "</m:den></m:f>" })
                Check(EquationXml.DocsArgumentAdvice(Wrap(xml)) == null, "no inferred argument");
            foreach (var xml in new[] { bare + Run("y"), Operator("∑", Run("v"), "", Run("k")),
                Operator("∑", "", Run("n"), "") + Run("t") })
                Check(EquationXml.DocsArgumentAdvice(Wrap(xml)).Contains("суммы"), "optional bound, visible body");
            string nested = "<m:f><m:num>" + Operator("∫", Run("r"), Run("p"), Function(Run("sin"), Run("z"))) +
                "</m:num><m:den>" + Operator("∏", "", Run("t"), Run("v")) + "</m:den></m:f>";
            string advice = EquationXml.DocsArgumentAdvice(Wrap(nested));
            Check(advice.Contains("аргумента функции") && advice.Contains("произведения") &&
                advice.Contains("подынтегрального"), "nested structure");
            var flow = new ExchangeCase(true, Wrap(Function(Run("sin"), Run("z"))));
            Check(flow.Exchange.Begin(false) && flow.Exchange.Advice == null, "no success while copy pending");
            flow.Clipboard.Sequence++;
            flow.Exchange.Receive(flow.Response("\\(\\sin z\\)"));
            Check(flow.Clipboard.Writes == 0 && !flow.Exchange.Advice.Contains("После вставки"), "no stale success hint");
            Check(flow.Exchange.Begin(false), "new copy");
            flow.Exchange.Receive(flow.Response("style", "decline"));
            Check(flow.Exchange.Status == DocsExchange.NotCopied && flow.Clipboard.Writes == 0 &&
                flow.Exchange.Advice.Contains("жирное") && flow.Exchange.Advice.Contains("аргумента функции"), "preserve refusal");
            Check(flow.Exchange.Begin(true) && flow.Clipboard.Reads == 0, "old clipboard guard");
        }

        // Обе команды проходят через штатный скрипт обмена и модель Word.
        // В Word аргумент задан явно, а в данных Docs он остаётся соседом.
        private static void WireArguments(FakeWord app, MemoryClipboard clipboard, DocsExchange exchange)
        {
            var doc = app.ActiveDocument;
            doc.Failure = null;
            string log = "<m:sSub><m:e>" + Run("log") + "</m:e><m:sub>" + Run("3") + "</m:sub></m:sSub>";
            string angle = "<m:d><m:dPr><m:begChr m:val=\"(\"/><m:endChr m:val=\")\"/></m:dPr><m:e>" + Run("α") + "</m:e></m:d>";
            var cases = new[] {
                new { xml = Operator("∑", Run("r=3"), Run("m"), Power("r","4")), data = SumData, scope = "суммы", tag = "nary" },
                new { xml = Operator("∫", Run("1"), Run("4"), Power("v","3")) + Run(" ") + Run("dv"), data = IntData,
                    scope = "подынтегрального", tag = "nary" },
                new { xml = Function(Run("sin"),angle) + Run("=") + "<m:f><m:num>" + Run("w") + "</m:num><m:den>" +
                    Run("3") + "</m:den></m:f>", data = SinData, scope = "аргумента функции", tag = "func" },
                new { xml = Function(log,Run("w")), data = LogData, scope = "аргумента функции", tag = "func" },
            };
            foreach (var item in cases)
            {
                doc.Range(doc.EquationStart, doc.EquationEnd).InsertXML(EquationXml.Package(Wrap(item.xml)));
                doc.Range(doc.EquationStart, doc.EquationEnd).Select();
                int before = clipboard.Writes;
                Check(exchange.Begin(false) && exchange.Advice == null, "argument copy accepted");
                exchange.Receive(Console.ReadLine());
                Check(clipboard.Writes == before + 1 && exchange.Advice != null && exchange.Advice.Contains(item.scope) &&
                    exchange.Status.Contains("Скопировано"), "successful copy with argument review");
                before = doc.Writes;
                clipboard.Payload = item.data;
                clipboard.Sequence++;
                Check(exchange.Begin(true) && exchange.Advice == null, "argument paste accepted");
                exchange.Receive(Console.ReadLine());
                Check(doc.Writes == before + 1 && exchange.Advice != null && exchange.Advice.Contains(item.scope) &&
                    exchange.Status.Contains("вставлена"), "successful paste with argument review");
                var math = XElement.Parse(EquationXml.Extract(doc.Package));
                var sign = math.Element(EquationXml.M + item.tag);
                Check(!sign.Element(EquationXml.M + "e").HasElements && sign.NextNode != null,
                    "no guessing boundaries in Word");
            }
            clipboard.Payload = CombinedData;
            clipboard.Sequence++;
            doc.Failure = "normalize-asterisk";
            int writes = doc.Writes;
            Check(exchange.Begin(true), "combined paste");
            exchange.Receive(Console.ReadLine());
            Check(doc.Writes == writes + 1 && exchange.Advice.Contains("∗") && exchange.Advice.Contains("жирное") &&
                exchange.Advice.Contains("аргумента функции"), "style, asterisk and function share one notification");
        }
    }
}
