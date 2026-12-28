using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    internal sealed class ToolError : Exception
    {
        internal ToolError(string message) : base(message) { }
    }

    internal static class BatchRules
    {
        internal static readonly XNamespace W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        internal static readonly XNamespace M = "http://schemas.openxmlformats.org/officeDocument/2006/math";
        internal static readonly XNamespace P = "http://schemas.microsoft.com/office/2006/xmlPackage";
        internal const string Stale = "Документ или выделение изменилось. Обновите список формул Word и проверьте выбор.";
        internal const string Ambiguous = "Word не подтвердил точный адрес символа. Для этой замены откройте копию DOCX.";
        internal const string Protected = "Запись недоступна. Проверьте защиту документа, подписи и режим исправлений.";
        internal const string Restricted = "В выбранной области есть поле, ссылка, скрытый текст или другой служебный элемент Word.";
        internal const string TooLarge = "Документ слишком велик для групповой правки в Word. Попробуйте открыть копию DOCX.";
        internal const string Invalid = "Некорректная команда панели Word.";
        internal const string Inconsistent = "Не удалось сверить структуру документа Word. Обновите список формул.";
        internal const string WrongWindow = "Окно Word изменилось. Нажмите «Обновить», чтобы выбрать активный документ Word. Его имя появится до начала правки.";

        internal static void Require(bool ok, string error)
        {
            if (!ok) throw new ToolError(error);
        }

        internal static bool Symbol(string text)
        {
            // Restrict both operands to a single, unstyled scalar. Word may show
            // italic supplementary characters in the COM range but store BMP in m:t.
            return text != null && text.Length == 1 && Char.IsLetterOrDigit(text[0]) &&
                Regex.IsMatch(text, @"\A[A-Za-z0-9Α-Ωα-ωА-Яа-яЁё]\z");
        }

        internal static string Hash(string value)
        {
            using (var sha = SHA256.Create())
                return Convert.ToBase64String(sha.ComputeHash(Encoding.Unicode.GetBytes(value ?? "")));
        }

        internal static string Ticket() { return Guid.NewGuid().ToString("N"); }
    }

    // Only indexes in an equation's own XML cross the WebView boundary. COM
    // ranges are resolved again from the native path when the user confirms.
    internal sealed class BatchStep
    {
        internal readonly string Shape, Child;
        internal readonly int Index, Count;
        internal BatchStep(string shape, string child, int index, int count)
        {
            Shape = shape; Child = child; Index = index; Count = count;
        }
    }

    internal sealed class BatchSlot
    {
        internal string Key, Role, Value;
        internal int Offset, Leaf, Ordinal;
        internal BatchStep[] Path;

        internal object Public()
        {
            return new { key = Key, role = Role, symbol = Value, offset = Offset };
        }
    }

    internal sealed class BatchEntry
    {
        private static readonly XNamespace M = BatchRules.M, W = BatchRules.W;
        internal int Ordinal, Paragraph, Table, Row, Column, Start, End;
        internal bool Display, CanNumber, HiddenNumber;
        internal string SectionId, Section, SectionKey, Omml, Number, Reason = "";
        internal int SectionStart, Chapter1, Chapter2;
        internal readonly List<BatchSlot> Slots = new List<BatchSlot>();
        internal string Id { get { return "m" + Ordinal; } }

        internal object Public()
        {
            return new {
                id = Id, ordinal = Ordinal, paragraph = Paragraph, table = Table, row = Row, column = Column,
                place = Table == 0 ? "main" : "table", sectionId = SectionId, section = Section,
                chapter1 = Chapter1, chapter2 = Chapter2,
                omml = Omml, number = Number, readOnly = Reason, display = Display,
                slots = Slots.Select(s => s.Public()).ToArray()
            };
        }

        internal void Omit(string reason)
        {
            Omml = null; Number = null; Reason = reason; CanNumber = false; Slots.Clear();
        }

        internal void ReadMath(XElement raw)
        {
            var math = new XElement(raw);
            if (math.DescendantsAndSelf().Take(8193).Count() > 8192 ||
                math.DescendantsAndSelf().Any(el =>
                    (el.Name.Namespace != M && (el.Name.Namespace != W ||
                     (el.Name != W + "rPr" && el.Parent.Name != W + "rPr"))) ||
                    el.Attributes().Any(a => !a.IsNamespaceDeclaration && a.Name.Namespace != M &&
                        a.Name.Namespace != W && a.Name != XNamespace.Xml + "space") ||
                    el.Nodes().Any(n => !(n is XElement) && (n.NodeType != XmlNodeType.Text ||
                        (el.Name != M + "t" && !String.IsNullOrWhiteSpace(((XText)n).Value)))) ||
                    el.Name == W + "vanish" || el.Name == W + "specVanish" || el.Name == W + "webHidden" ||
                    el.Name == M + "phant"))
            {
                Omit(BatchRules.Restricted);
                return;
            }
            math.DescendantsAndSelf().Attributes().Where(a => a.IsNamespaceDeclaration).Remove();
            math.SetAttributeValue(XNamespace.Xmlns + "m", M.NamespaceName);
            math.SetAttributeValue(XNamespace.Xmlns + "w", W.NamespaceName);
            Omml = math.ToString(SaveOptions.DisableFormatting);
            if (Omml.Length > 128 * 1024) { Omit("Формула больше 128 КиБ."); return; }
            foreach (var hide in math.Descendants().Where(n => n.Name == M + "degHide" ||
                n.Name == M + "subHide" || n.Name == M + "supHide"))
            {
                string key = hide.Name.LocalName.Substring(0, 3);
                if (hide.Parent.Parent != null && hide.Parent.Parent.Elements(M + key).Any(n => n.Value.Trim().Length > 0) &&
                    !new[] { "0", "false", "off" }.Contains((string)hide.Attribute(M + "val")))
                {
                    Omit(BatchRules.Restricted);
                    return;
                }
            }

            if (math.Descendants().Any(n => n.Name == M + "nor" || n.Name == M + "lit"))
            {
                Reason = "В формуле есть обычный текст. Доступен только поиск.";
                return;
            }

            // Match the exact UTF-16 position in the standalone OMML searched
            // by the DOCX module, including a possible surrogate earlier in it.
            var positioned = XElement.Parse(Omml, LoadOptions.SetLineInfo | LoadOptions.PreserveWhitespace);
            var lines = new List<int> { 0 };
            for (int i = 0; i < Omml.Length; ++i) if (Omml[i] == '\n') lines.Add(i + 1);
            var leaves = positioned.Descendants(M + "t").ToList();
            Visit(positioned, new List<BatchStep>(), "formula", leaves, lines);
        }

        private static string Role(string parent, string child)
        {
            switch (parent)
            {
                case "f": return child == "num" ? "numerator" : child == "den" ? "denominator" : null;
                case "rad": return child == "e" ? "radicand" : child == "deg" ? "degree" : null;
                case "nary": return child == "sub" ? "lowerLimit" : child == "sup" ? "upperLimit" :
                    child == "e" ? "body" : null;
                case "sSub": case "sSup": case "sSubSup": case "sPre":
                    return child == "e" ? "base" : child == "sub" ? "subscript" :
                        child == "sup" ? "superscript" : null;
                default: return null;
            }
        }

        private void Visit(XElement arg, List<BatchStep> path, string role, List<XElement> leaves, List<int> lines)
        {
            if (path.Count > 32 || Slots.Count >= 128) return;
            var parts = arg.Elements().Where(n => n.Name != M + "argPr" && n.Name != M + "ctrlPr").ToList();
            if (path.Count > 0 && parts.Count == 1 && parts[0].Name == M + "r")
            {
                var texts = parts[0].Elements(M + "t").ToList();
                if (texts.Count != 1 || !BatchRules.Symbol(texts[0].Value)) return;
                var info = texts[0].FirstNode as IXmlLineInfo;
                if (info == null || !info.HasLineInfo()) return;
                int offset = lines[info.LineNumber - 1] + info.LinePosition - 1;
                if (offset >= Omml.Length || Omml[offset] != texts[0].Value[0]) return;
                Slots.Add(new BatchSlot {
                    Key = Id + "." + offset, Offset = offset, Value = texts[0].Value, Role = role,
                    Ordinal = Ordinal, Leaf = leaves.IndexOf(texts[0]), Path = path.ToArray()
                });
                return;
            }
            foreach (var shape in parts.Where(n => n.Name.Namespace == M && n.Name != M + "r"))
            {
                string tag = shape.Name.LocalName;
                var siblings = parts.Where(n => n.Name == shape.Name).ToList();
                foreach (var element in shape.Elements().Where(e => e.Name.Namespace == M))
                {
                    string name = element.Name.LocalName;
                    string nested = Role(tag, name);
                    if (nested == null) continue;
                    path.Add(new BatchStep(tag, name, siblings.IndexOf(shape), siblings.Count));
                    Visit(element, path, nested, leaves, lines);
                    path.RemoveAt(path.Count - 1);
                }
            }
        }
    }

    internal sealed class BatchPlan
    {
        internal readonly string Key = BatchRules.Ticket(), Text;
        internal readonly BatchSlot[] Picks;
        internal string NativeSignature;
        internal readonly Dictionary<int, string> After = new Dictionary<int, string>();

        internal BatchPlan(BatchSource source, string[] keys, string text)
        {
            BatchRules.Require(BatchRules.Symbol(text), "Введите одну латинскую, греческую или русскую букву либо цифру.");
            BatchRules.Require(keys.Length >= 1 && keys.Length <= 128 && keys.Distinct().Count() == keys.Length,
                "Выберите от 1 до 128 разных совпадений.");
            var slots = source.Items.SelectMany(i => i.Slots).ToDictionary(s => s.Key);
            BatchRules.Require(keys.All(k => k != null && slots.ContainsKey(k)), BatchRules.Stale);
            Picks = keys.Select(k => slots[k]).ToArray();
            BatchRules.Require(Picks.Select(p => p.Value).Distinct().Count() == 1 && Picks[0].Value != text,
                "Выберите точные совпадения одного символа и укажите другое обозначение.");
            Text = text;
            foreach (var group in Picks.GroupBy(p => p.Ordinal))
            {
                string before = source.Items[group.Key - 1].Omml;
                var after = new StringBuilder(before);
                foreach (var slot in group)
                {
                    BatchRules.Require(after[slot.Offset] == slot.Value[0], BatchRules.Stale);
                    after[slot.Offset] = text[0];
                }
                After.Add(group.Key, after.ToString());
            }
        }

        internal object[] Preview(BatchSource source)
        {
            return After.OrderBy(item => item.Key).Select(item => {
                var entry = source.Items[item.Key - 1];
                return (object)new { target = entry.Id, before = entry.Omml, after = item.Value };
            }).ToArray();
        }
    }
}
