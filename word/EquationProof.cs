using System;
using System.Linq;
using System.Text;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    internal static partial class EquationXml
    {
        // Compare semantic arguments, not the volatile Word package. Word can
        // split/merge runs, add ctrlPr, fonts and matrix metadata, and elide
        // default properties. The separators below are forbidden by XML 1.0.
        internal static string ContentKey(string omml, bool normalizeMathAsterisk = false)
        {
            var root = Parse(omml, Limit).Root;
            Require(root.Name == M + "oMath");
            var key = new StringBuilder();
            AppendArgument(key, root, 0, normalizeMathAsterisk);
            return key.ToString();
        }

        private static string Property(XElement properties, XName name, string fallback)
        {
            var element = properties == null ? null : properties.Element(name);
            return element == null ? fallback : (string)element.Attribute(name.Namespace + "val") ?? "";
        }

        private static bool Flag(XElement properties, XName name)
        {
            string value = Property(properties, name, "0");
            return value == "" || IsOn(value);
        }

        private static string RunStyle(XElement run)
        {
            var math = run.Element(M + "rPr");
            var word = run.Element(W + "rPr");
            bool normal = Flag(math, M + "nor");
            bool bold = Flag(word, W + "b"), italic = Flag(word, W + "i");
            string face = bold ? (italic ? "bi" : "b") : italic || !normal ? "i" : "p";
            return String.Join("\u001F", normal ? "text" : Flag(math, M + "lit") ? "literal" : "math", Property(math, M + "sty", face),
                Property(math, M + "scr", "roman"), Property(word, W + "color", "auto").ToUpperInvariant());
        }

        private static void AppendArgument(StringBuilder output, XElement item, int depth, bool normalizeMathAsterisk)
        {
            Require(depth <= 80 && item.Name.Namespace == M);
            string tag = item.Name.LocalName;
            output.Append('\u0001').Append(tag);
            XElement pr = item.Element(M + tag + "Pr");
            switch (tag)
            {
                case "f": output.Append('\u0002').Append(Property(pr, M + "type", "bar")); break;
                case "rad": output.Append('\u0002').Append(Flag(pr, M + "degHide")); break;
                case "nary":
                    output.Append('\u0002').Append(Property(pr, M + "chr", "∫"))
                        .Append('\u0002').Append(Property(pr, M + "limLoc", "subSup"))
                        .Append('\u0002').Append(Flag(pr, M + "subHide"))
                        .Append('\u0002').Append(Flag(pr, M + "supHide"));
                    break;
                case "d":
                    output.Append('\u0002').Append(Property(pr, M + "begChr", "("))
                        .Append('\u0002').Append(Property(pr, M + "endChr", ")"))
                        .Append('\u0002').Append(Property(pr, M + "sepChr", "|").Replace('∣', '|'));
                    break;
                case "acc": output.Append('\u0002').Append(Property(pr, M + "chr", "\u0302")); break;
                case "bar": output.Append('\u0002').Append(Property(pr, M + "pos", "bot") == "top" ? "top" : "bot"); break;
                case "groupChr":
                    output.Append('\u0002').Append(Property(pr, M + "chr", "⏟"))
                        .Append('\u0002').Append(Property(pr, M + "pos", "bot"))
                        .Append('\u0002').Append(Property(pr, M + "vertJc", "top"));
                    break;
                case "phant": output.Append('\u0002').Append(Flag(pr, M + "show")); break;
                case "borderBox":
                    foreach (string flag in new[] { "hideTop", "hideBot", "hideLeft", "hideRight", "strikeBLTR" })
                        output.Append('\u0002').Append(Flag(pr, M + flag));
                    break;
            }

            string previous = null;
            foreach (var child in item.Elements())
            {
                if (child == pr || child.Name == M + "argPr") continue;
                if (tag == "rad" && child.Name == M + "deg" && Flag(pr, M + "degHide") && !child.HasElements)
                    continue;
                if (child.Name != M + "r")
                {
                    AppendArgument(output, child, depth + 1, normalizeMathAsterisk);
                    previous = null;
                    continue;
                }
                Require(child.Elements().All(e => e.Name == M + "t" || e.Name == M + "rPr" || e.Name == W + "rPr"));
                string text = String.Concat(child.Elements(M + "t").Select(t => t.Value));
                if (text.Length == 0) continue;
                string style = RunStyle(child);
                if (previous != style) output.Append('\u0003').Append(style).Append('\u0004');
                // Наблюдавшееся преобразование в математических символах Word
                // допускаем только на стороне отправленного редактором уравнения.
                if (normalizeMathAsterisk && style.StartsWith("math\u001F", StringComparison.Ordinal))
                    text = text.Replace('∗', '*');
                output.Append(text.Replace('−', '-'));
                previous = style;
            }
            output.Append('\u0005');
        }
    }
}
