using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    // Do not pass an editor-supplied package or arbitrary Word XML to InsertXML.
    internal static partial class EquationXml
    {
        internal const int Limit = 256 * 1024;
        internal static readonly XNamespace M = "http://schemas.openxmlformats.org/officeDocument/2006/math";
        internal static readonly XNamespace W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        internal static readonly XNamespace P = "http://schemas.microsoft.com/office/2006/xmlPackage";
        private static readonly XNamespace Rel = "http://schemas.openxmlformats.org/package/2006/relationships";
        private const string OfficeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
        private const string MainType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
        private const string RelType = "application/vnd.openxmlformats-package.relationships+xml";

        // The small export vocabulary of src/core/omml-output.js. Each entry
        // specifies an ordered sequence. Optional and repeated children are explicit.
        private static readonly Dictionary<string, string> Shapes = new Dictionary<string, string>
        {
            {"r", "rPr? w:rPr? t"}, {"w:rPr", "w:b? w:i? w:color?"},
            {"f", "fPr? num den"}, {"fPr", "type"},
            {"rad", "radPr? deg? e"}, {"radPr", "degHide"},
            {"sSub", "e sub"}, {"sSup", "e sup"}, {"sSubSup", "e sub sup"},
            {"sPre", "sub sup e"}, {"limLow", "e lim"}, {"limUpp", "e lim"},
            {"nary", "naryPr sub sup e"}, {"naryPr", "chr limLoc subHide? supHide?"},
            {"func", "fName e"}, {"d", "dPr e+"}, {"dPr", "begChr endChr"},
            {"eqArr", "e+"}, {"m", "mr+"}, {"mr", "e+"},
            {"bar", "barPr e"}, {"barPr", "pos"}, {"acc", "accPr e"}, {"accPr", "chr"},
            {"groupChr", "groupChrPr e"}, {"groupChrPr", "chr pos vertJc"},
            {"phant", "phantPr e"}, {"phantPr", "show"}, {"borderBox", "borderBoxPr? e"},
            {"borderBoxPr", "hideTop hideBot hideLeft hideRight strikeBLTR"}
        };

        private static readonly HashSet<string> Expressions = Words(
            "r f rad sSub sSup sSubSup sPre limLow limUpp nary func d eqArr m bar acc groupChr phant borderBox");
        private static readonly HashSet<string> Arguments = Words("oMath num den deg e sub sup lim fName");
        private static readonly HashSet<string> Switches = Words(
            "degHide subHide supHide show hideTop hideBot hideLeft hideRight strikeBLTR");
        private static readonly Dictionary<string, string> Enums = new Dictionary<string, string>
        {
            {"scr", "script double-struck fraktur sans-serif monospace"}, {"sty", "p b i bi"},
            {"type", "bar noBar skw lin"}, {"limLoc", "subSup undOvr"},
            {"pos", "top bot"}, {"vertJc", "top bot"}
        };

        private static HashSet<string> Words(string values) { return new HashSet<string>(values.Split(' ')); }

        private static void Require(bool valid)
        {
            if (!valid) throw new UserError("Повреждённая или неподдерживаемая структура формулы Office Math.");
        }

        private static XDocument Parse(string xml, int limit)
        {
            Require(!String.IsNullOrWhiteSpace(xml) && xml.Length <= limit);
            var options = new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = limit
            };
            try
            {
                using (var input = new StringReader(xml))
                using (var reader = XmlReader.Create(input, options))
                    return XDocument.Load(reader, LoadOptions.PreserveWhitespace);
            }
            catch (XmlException)
            {
                throw new UserError("Не удалось прочитать XML формулы. Проверьте разметку.");
            }
        }

        private static string Key(XElement element)
        {
            Require(element.Name.Namespace == M || element.Name.Namespace == W);
            return (element.Name.Namespace == W ? "w:" : "") + element.Name.LocalName;
        }

        private static void CheckOrder(string[] children, string shape)
        {
            int index = 0;
            foreach (string part in shape.Split(' '))
            {
                string name = part.TrimEnd('?', '+');
                if (index >= children.Length || children[index] != name)
                {
                    Require(part.EndsWith("?", StringComparison.Ordinal));
                    continue;
                }
                index++;
                if (part.EndsWith("+", StringComparison.Ordinal))
                    while (index < children.Length && children[index] == name) index++;
            }
            Require(index == children.Length);
        }

        // Ignore whitespace and Unicode formatting controls, including surrogate pairs.
        private static bool Visible(string value)
        {
            for (int i = 0; i < value.Length; i++)
            {
                if (!Char.IsWhiteSpace(value, i) &&
                    CharUnicodeInfo.GetUnicodeCategory(value, i) != UnicodeCategory.Format) return true;
                if (Char.IsSurrogatePair(value, i)) i++;
            }
            return false;
        }

        private static bool VisiblePart(XElement part)
        {
            return VisiblePart(part, 0);
        }

        private static bool VisiblePart(XElement part, int depth)
        {
            if (depth > 80 || part.Name.Namespace != M || !Expressions.Contains(part.Name.LocalName)) return false;
            if (part.Name == M + "r") return part.Elements(M + "t").Any(t => Visible(t.Value));
            if (part.Name != M + "d") return true;
            var pr = part.Element(M + "dPr");
            if (Visible(Property(pr, M + "begChr", "(")) || Visible(Property(pr, M + "endChr", ")"))) return true;
            var fields = part.Elements(M + "e");
            if (fields.Skip(1).Any() && Visible(Property(pr, M + "sepChr", "|"))) return true;
            return fields.Elements().Any(child => VisiblePart(child, depth + 1));
        }

        // A matrix cell may be empty. Docs can place an operand next to its
        // function or large operator rather than inside the corresponding e.
        private static readonly HashSet<string> RequiredBodies = Words(
            "rad sSub sSup sSubSup sPre limLow limUpp eqArr bar acc groupChr phant borderBox");

        private static bool RequiredArgument(XElement element, string key)
        {
            if (key == "num" || key == "den" || key == "lim" || key == "fName") return true;
            if (key == "sub" || key == "sup")
                return element.Parent.Name != M + "sPre" && element.Parent.Name != M + "nary";
            return key == "e" && RequiredBodies.Contains(element.Parent.Name.LocalName);
        }

        private static void Validate(XElement element, int depth, ref int remaining)
        {
            Require(depth <= 80 && --remaining >= 0);
            string key = Key(element);
            foreach (var node in element.Nodes())
                Require(node is XElement || (node.NodeType == XmlNodeType.Text &&
                    (key == "t" || String.IsNullOrWhiteSpace(((XText)node).Value))));

            var attrs = element.Attributes().Where(a => !a.IsNamespaceDeclaration).ToArray();
            var children = element.Elements().Select(Key).ToArray();
            if (key == "t")
            {
                Require(children.Length == 0 && (attrs.Length == 0 ||
                    (attrs.Length == 1 && (string)element.Attribute(XNamespace.Xml + "space") == "preserve")));
                Require(element.Value.IndexOfAny(new[] {'\r', '\n', '\t'}) < 0);
            }
            else if (Arguments.Contains(key))
            {
                Require(attrs.Length == 0 && children.All(Expressions.Contains));
                if (RequiredArgument(element, key))
                    Require(element.Elements().Any(VisiblePart));
            }
            else if (Shapes.ContainsKey(key) || key == "rPr")
            {
                Require(attrs.Length == 0);
                CheckOrder(children, key == "rPr" ? (children.Contains("nor") ? "nor" : "scr? sty") : Shapes[key]);
                if (key == "d") Require(children.Length - 1 <= 64);
                if (key == "sPre" || key == "nary")
                {
                    bool indexed = element.Elements(M + "sub").Concat(element.Elements(M + "sup"))
                        .Elements().Any(VisiblePart);
                    if (key == "sPre") Require(indexed);
                    else if (indexed) Require(element.Element(M + "e").Elements().Any(VisiblePart) ||
                        element.ElementsAfterSelf().Any(VisiblePart));
                }
                if (key == "rad" && !children.Contains("deg"))
                    Require(children.Contains("radPr") && IsOn((string)element.Element(M + "radPr")
                        .Elements(M + "degHide").Select(d => d.Attribute(M + "val")).FirstOrDefault()));
                if (key == "m")
                {
                    int width = element.Elements().First().Elements().Count();
                    Require(width <= 64 && element.Elements().All(row => row.Elements().Count() == width));
                }
            }
            else
            {
                Require(children.Length == 0);
                string val = (string)element.Attribute(element.Name.Namespace + "val");
                Require(attrs.Length == (val == null ? 0 : 1));
                if (key == "nor" || key == "w:b" || key == "w:i") Require(val == null);
                else if (key == "w:color") Require(val != null && val.Length == 6 && val.All(Uri.IsHexDigit));
                else if (Switches.Contains(key)) Require(IsOn(val) || val == "0" || val == "false" || val == "off");
                else if (Enums.ContainsKey(key)) Require(Enums[key].Split(' ').Contains(val));
                else if (key == "chr" || key == "begChr" || key == "endChr")
                    Require(val != null && (val.Length <= 1 || (val.Length == 2 && Char.IsSurrogatePair(val, 0))) &&
                            !val.Any(Char.IsControl));
                else Require(false);
            }
            foreach (var child in element.Elements()) Validate(child, depth + 1, ref remaining);
        }

        private static bool IsOn(string value)
        {
            return value == null || value == "1" || value == "true" || value == "on";
        }

        private static void DeclareNamespaces(XElement math)
        {
            foreach (var declaration in math.DescendantsAndSelf().Attributes().Where(a => a.IsNamespaceDeclaration).ToList())
                declaration.Remove();
            math.SetAttributeValue(XNamespace.Xmlns + "m", M.NamespaceName);
            math.SetAttributeValue(XNamespace.Xmlns + "w", W.NamespaceName);
        }

        internal static string Package(string xml)
        {
            var input = Parse(xml, Limit);
            var math = input.Root;
            Require(math.Name == M + "oMath" && input.Nodes().All(n => n is XElement || n.NodeType == XmlNodeType.Text));
            int remaining = 8192;
            Validate(math, 1, ref remaining);
            // A matrix whose cells are still empty is a valid Word structure.
            Require(math.Descendants(M + "t").Any(t => Visible(t.Value)) ||
                math.Descendants(M + "m").Any());
            DeclareNamespaces(math);
            var document = new XElement(W + "document", new XAttribute(XNamespace.Xmlns + "w", W.NamespaceName),
                new XElement(W + "body", new XElement(W + "p", math)));
            var relationships = new XElement(Rel + "Relationships",
                new XElement(Rel + "Relationship", new XAttribute("Id", "rId1"),
                    new XAttribute("Type", OfficeRel), new XAttribute("Target", "word/document.xml")));
            return new XElement(P + "package", new XAttribute(XNamespace.Xmlns + "pkg", P.NamespaceName),
                Part("/_rels/.rels", RelType, relationships), Part("/word/document.xml", MainType, document))
                .ToString(SaveOptions.DisableFormatting);
        }

        private static XElement Part(string name, string contentType, XElement payload)
        {
            return new XElement(P + "part", new XAttribute(P + "name", name),
                new XAttribute(P + "contentType", contentType), new XElement(P + "xmlData", payload));
        }

        private static XElement Body(string flat)
        {
            var pkg = Parse(flat, 8 * 1024 * 1024).Root;
            Require(pkg.Name == P + "package");
            var parts = pkg.Elements(P + "part").Where(e => (string)e.Attribute(P + "name") == "/word/document.xml").ToList();
            Require(parts.Count == 1);
            var bodies = parts[0].Elements(P + "xmlData").Elements(W + "document").Elements(W + "body").ToList();
            Require(bodies.Count == 1);
            return bodies[0];
        }

        // Only used to compute a local digest for a short text selection. Ignore
        // volatile package metadata but include the positions of styled runs.
        internal static string SelectionFormatting(string flat)
        {
            var output = new System.Text.StringBuilder();
            foreach (var item in Body(flat).Descendants())
            {
                if (item.Name == W + "t") output.Append('#').Append(item.Value.Length);
                else if ((item.Name == W + "rPr" && item.Parent.Name == W + "r") ||
                         (item.Name == W + "pPr" && item.Parent.Name == W + "p"))
                    output.Append(item.ToString(SaveOptions.DisableFormatting));
                Require(output.Length <= 2 * 1024 * 1024);
            }
            return output.ToString();
        }

        // Word adds control/run properties beyond the editor's export vocabulary.
        // Return only one equation, never the surrounding package or relationships.
        internal static string Extract(string flat)
        {
            var formulas = Body(flat).Descendants(M + "oMath").ToList();
            Require(formulas.Count == 1);
            var math = formulas[0];
            int count = 0;
            foreach (var item in math.DescendantsAndSelf())
            {
                Require(++count <= 8192 && item.Ancestors().Take(90).Count() < 90);
                Require(item.Name.Namespace == M || (item.Name.Namespace == W &&
                    (item.Name == W + "rPr" || item.Parent.Name == W + "rPr")));
                Require(item.Nodes().All(n => n is XElement || (n.NodeType == XmlNodeType.Text &&
                    (item.Name == M + "t" || String.IsNullOrWhiteSpace(((XText)n).Value)))));
                Require(item.Attributes().All(a => a.IsNamespaceDeclaration ||
                    a.Name.Namespace == M || a.Name.Namespace == W || a.Name == XNamespace.Xml + "space"));
            }
            DeclareNamespaces(math);
            string result = math.ToString(SaveOptions.DisableFormatting);
            Require(result.Length <= Limit);
            return result;
        }
    }
}
