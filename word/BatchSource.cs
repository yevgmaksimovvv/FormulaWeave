using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    // One bounded, local main-story read. No Flat OPC, field instructions,
    // paths, other package parts or arbitrary paragraphs are held by a ticket.
    internal sealed class BatchSource
    {
        private static readonly XNamespace W = BatchRules.W, M = BatchRules.M, P = BatchRules.P;
        private const int FlatLimit = 24 * 1024 * 1024;
        private const int MaxEquations = 512;
        internal readonly List<BatchEntry> Items = new List<BatchEntry>();
        internal readonly List<string> Marks = new List<string>();
        internal string Stamp, Expected, Styles;
        internal int FieldCount, Pictures, Embedded, ParagraphCount;
        internal readonly Dictionary<string, int> Sequences = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        internal int CountSequence(string name)
        {
            int value;
            return Sequences.TryGetValue(name, out value) ? value : 0;
        }
        internal bool HasHiddenRows;
        internal string FieldRisk = "", NumberRisk = "";

        internal static BatchSource Parse(string flat, BatchPlan plan = null)
        {
            BatchRules.Require(!String.IsNullOrEmpty(flat) && flat.Length <= FlatLimit, BatchRules.TooLarge);
            var options = new XmlReaderSettings {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = FlatLimit
            };
            using (var input = XmlReader.Create(new StringReader(flat), options))
            {
                int count = 0;
                while (input.Read())
                    BatchRules.Require(input.Depth < 112 && ++count < 600000, BatchRules.TooLarge);
            }
            XElement root;
            using (var input = XmlReader.Create(new StringReader(flat), options)) root = XElement.Load(input);
            BatchRules.Require(root.Name == P + "package", BatchRules.Inconsistent);
            XElement body = Part(root, "/word/document.xml", W + "document").Element(W + "body");
            BatchRules.Require(body != null, BatchRules.Inconsistent);
            body.Remove();
            XElement styles = Part(root, "/word/styles.xml", W + "styles", true);
            var result = new BatchSource {
                Styles = styles == null ? "" : BatchRules.Hash(styles.ToString(SaveOptions.DisableFormatting))
            };
            // Word generates proofing marks and revision session IDs on read
            // and after native edits. Keep explicit styles, fields and bookmarks.
            body.Descendants().Where(n => n.Name == W + "proofErr" || n.Name == W + "lastRenderedPageBreak").Remove();
            body.DescendantsAndSelf().Attributes().Where(a => a.Name.Namespace == W &&
                a.Name.LocalName.StartsWith("rsid", StringComparison.Ordinal)).Remove();
            XNamespace w14 = "http://schemas.microsoft.com/office/word/2010/wordml";
            body.DescendantsAndSelf().Attributes(w14 + "textId").Remove();
            result.Stamp = BatchRules.Hash(body.ToString(SaveOptions.DisableFormatting));
            result.Inventory(body, styles);
            if (plan != null)
            {
                var maths = body.Descendants(M + "oMath").Where(InStory).ToList();
                foreach (var pick in plan.Picks)
                {
                    BatchRules.Require(pick.Ordinal <= maths.Count, BatchRules.Stale);
                    var leaf = maths[pick.Ordinal - 1].Descendants(M + "t").ElementAtOrDefault(pick.Leaf);
                    BatchRules.Require(leaf != null && leaf.Value == pick.Value, BatchRules.Stale);
                    leaf.Value = plan.Text;
                }
                result.Expected = BatchRules.Hash(body.ToString(SaveOptions.DisableFormatting));
            }
            return result;
        }

        private static XElement Part(XElement root, string name, XName kind, bool optional = false)
        {
            var parts = root.Elements(P + "part").Where(e => (string)e.Attribute(P + "name") == name).ToList();
            if (optional && parts.Count == 0) return null;
            BatchRules.Require(parts.Count == 1, BatchRules.Inconsistent);
            var payload = parts[0].Elements(P + "xmlData").Elements(kind).ToList();
            BatchRules.Require(payload.Count == 1, BatchRules.Inconsistent);
            return payload[0];
        }

        private static bool InStory(XElement el)
        {
            return !el.Ancestors(W + "txbxContent").Any();
        }

        private static string Value(XElement el)
        {
            return el == null ? null : (string)el.Attribute(W + "val");
        }

        private static int Heading(XElement p, Dictionary<string, XElement> styles)
        {
            var props = p.Element(W + "pPr");
            string id = null;
            for (int i = 0; i < 16 && props != null; ++i)
            {
                int level;
                if (Int32.TryParse(Value(props.Element(W + "outlineLvl")), out level))
                    return level >= 0 && level <= 8 ? level + 1 : 0;
                if (i == 0) id = Value(props.Element(W + "pStyle"));
                XElement style;
                if (id == null || !styles.TryGetValue(id, out style)) break;
                id = Value(style.Element(W + "basedOn"));
                props = style.Element(W + "pPr") ?? new XElement(W + "pPr");
            }
            return 0;
        }

        private static bool Concealed(XElement element)
        {
            return element.Descendants().Any(n => (n.Name == W + "vanish" || n.Name == W + "webHidden" ||
                n.Name == W + "specVanish") && !new[] { "0", "false", "off" }.Contains(Value(n)));
        }

        private static bool MaskedStyle(XElement element, Dictionary<string, XElement> styles)
        {
            foreach (var styleRef in element.Descendants().Where(n => n.Name == W + "pStyle" || n.Name == W + "rStyle"))
            {
                string id = Value(styleRef);
                for (int depth = 0; id != null; ++depth)
                {
                    XElement style;
                    if (depth >= 16 || !styles.TryGetValue(id, out style) || Concealed(style)) return true;
                    id = Value(style.Element(W + "basedOn"));
                }
            }
            return false;
        }

        private static string Title(XElement p, int paragraph, bool unsafeText)
        {
            // Only plain, visible heading runs are useful in the list. Never
            // include field results, hyperlinks, revision text or other prose.
            string fallback = "Заголовок в абзаце " + paragraph;
            if (unsafeText || p.Elements().Any(n => n.Name != W + "pPr" && n.Name != W + "r" &&
                    n.Name != W + "bookmarkStart" && n.Name != W + "bookmarkEnd") ||
                p.Descendants().Any(n => n.Name == W + "vanish" || n.Name == W + "webHidden" ||
                    n.Name == W + "specVanish" || n.Name == W + "fldChar" || n.Name == W + "instrText")) return fallback;
            string text = String.Concat(p.Elements(W + "r").Elements(W + "t").Select(n => n.Value)).Trim();
            if (text.Length == 0 || text.Any(Char.IsControl)) return fallback;
            if (text.Length <= 80) return text;
            return text.Substring(0, Char.IsHighSurrogate(text[79]) ? 79 : 80) + "…";
        }

        private static bool HiddenRow(XElement row)
        {
            return row.Elements(W + "trPr").Elements(W + "hidden")
                .Any(flag => !new[] { "0", "false", "off" }.Contains(Value(flag)));
        }

        private static bool Revision(XElement n)
        {
            return n.Name == W + "cellDel" || n.Name == W + "cellIns" || n.Name == W + "cellMerge" ||
                n.Name == W + "trPrChange" || n.Name == W + "tcPrChange" || n.Name == W + "tblPrChange" ||
                n.Name == W + "ins" || n.Name == W + "del" || n.Name == W + "moveTo" || n.Name == W + "moveFrom";
        }

        private static bool SafeAncestor(XElement element)
        {
            return element.Ancestors().All(n => n.Name == W + "body" || n.Name == W + "tbl" ||
                (n.Name == W + "tr" && !HiddenRow(n) && !n.Elements(W + "trPr").Descendants().Any(Revision)) ||
                (n.Name == W + "tc" && !n.Elements(W + "tcPr").Descendants().Any(Revision)) ||
                n.Name == W + "p" || n.Name == M + "oMathPara");
        }

        private void Instruction(string code)
        {
            FieldCount++;
            BatchRules.Require(FieldCount <= 4096, BatchRules.TooLarge);
            if (Regex.IsMatch(code, @"^\s*(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK|DATABASE)\b",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                FieldRisk = "В документе есть поля обращения к внешним данным. Запись недоступна.";
            string sequence = NumberBook.SequenceName(code);
            if (sequence != null) Sequences[sequence] = CountSequence(sequence) + 1;
        }

        private HashSet<XElement> InspectFields(XElement body)
        {
            var unsafeItems = new HashSet<XElement>();
            var stack = new Stack<StringBuilder>();
            foreach (var node in body.Descendants().Where(InStory))
            {
                if (stack.Count != 0 && (node.Name == W + "p" || node.Name == W + "t")) unsafeItems.Add(node);
                if (node.Name == W + "bookmarkStart")
                {
                    string name = (string)node.Attribute(W + "name");
                    if (NumberBook.OwnName(name))
                    {
                        BatchRules.Require(Marks.Count < 1024, BatchRules.TooLarge);
                        if (stack.Count != 0 || !SafeAncestor(node)) NumberRisk = NumberBook.Invalid;
                        Marks.Add(name);
                    }
                }
                else if (node.Name == W + "fldSimple") Instruction((string)node.Attribute(W + "instr") ?? "");
                else if (node.Name == W + "fldChar")
                {
                    string part = (string)node.Attribute(W + "fldCharType");
                    if (part == "begin")
                    {
                        BatchRules.Require(stack.Count < 32, BatchRules.TooLarge);
                        stack.Push(new StringBuilder());
                    }
                    else if (part == "end" && stack.Count > 0) Instruction(stack.Pop().ToString());
                    else if (part != "separate" || stack.Count == 0) FieldRisk = BatchRules.Inconsistent;
                }
                else if (node.Name == W + "instrText")
                {
                    if (stack.Count == 0) FieldRisk = BatchRules.Inconsistent;
                    else
                    {
                        var buffer = stack.Peek();
                        BatchRules.Require(buffer.Length + node.Value.Length <= 65536, BatchRules.TooLarge);
                        buffer.Append(node.Value);
                    }
                }
                else if (node.Name == M + "oMath" && stack.Count != 0) unsafeItems.Add(node);
                else if (node.Name == W + "drawing" || node.Name == W + "pict") Pictures++;
                else if (node.Name == W + "object") Embedded++;
                else if (node.Name == W + "permStart" || node.Name == W + "permEnd" || Revision(node))
                    FieldRisk = BatchRules.Protected;
            }
            if (stack.Count > 0) FieldRisk = BatchRules.Inconsistent;
            return unsafeItems;
        }

        private static void InspectNumber(BatchEntry item, XElement p, bool hiddenDefault,
            Dictionary<string, XElement> styles, HashSet<XElement> underField)
        {
            // The presence of a printed label blocks duplicates even when its
            // digits cannot safely be displayed. Never project hidden text.
            string text = String.Concat(p.Descendants(W + "t").Where(InStory).Select(t => t.Value));
            if (text.IndexOf('(') < 0) return;
            bool masked = hiddenDefault || !SafeAncestor(p) || underField.Contains(p) ||
                Concealed(p) || MaskedStyle(p, styles);
            const string pattern = @"\(([0-9]{1,9}(?:[-.][0-9]{1,9}){0,4})\)";
            var match = Regex.Match(text, masked ? pattern : pattern + @"\s*\z");
            if (!match.Success) return;
            item.CanNumber = false;
            item.HiddenNumber |= masked;
            item.Number = item.HiddenNumber ? null : match.Groups[1].Value;
        }

        private void Inventory(XElement body, XElement styles)
        {
            var byId = new Dictionary<string, XElement>();
            if (styles != null)
                foreach (var style in styles.Elements(W + "style"))
                {
                    string id = (string)style.Attribute(W + "styleId");
                    if (!String.IsNullOrEmpty(id)) byId[id] = style;
                }
            HasHiddenRows = body.Descendants(W + "tr").Where(InStory).Any(HiddenRow);
            var underField = InspectFields(body);
            var tables = body.Descendants(W + "tbl").Where(InStory).ToList();
            var paragraphs = body.Descendants(W + "p").Where(InStory).ToList();
            string title = "Основной текст", sectionKey = "main";
            string boundaryKey = null;
            bool hiddenDefault = styles != null && (styles.Elements(W + "docDefaults").Any(Concealed) ||
                styles.Elements(W + "style").Where(s =>
                    new[] { "1", "true", "on" }.Contains((string)s.Attribute(W + "default"))).Any(Concealed));
            int volume = 0, sectionStart = 1, total1 = 0, total2 = 0, chapter1 = 0, chapter2 = 0;
            ParagraphCount = paragraphs.Count;
            for (int i = 0; i < paragraphs.Count; i++)
            {
                var p = paragraphs[i];
                var table = p.Ancestors(W + "tbl").FirstOrDefault();
                int level = table == null ? Heading(p, byId) : 0;
                bool heading = level != 0 && SafeAncestor(p);
                // Count heading occurrences, never the displayed title. A higher
                // level closes the previous subsection even before the next H2.
                if (level == 1 || level == 2)
                {
                    bool visible = heading && !hiddenDefault && !underField.Contains(p) && !MaskedStyle(p, byId) &&
                        !Concealed(p) && p.Elements(W + "r").Elements(W + "t").Any(t =>
                            !underField.Contains(t) && !String.IsNullOrWhiteSpace(t.Value));
                    bool known = visible && !p.Descendants().Any(n => n.Name == W + "fldSimple" || n.Name == W + "fldChar");
                    if (level == 1)
                    {
                        if (visible) total1++;
                        chapter1 = known ? total1 : 0;
                        chapter2 = 0;
                    }
                    else
                    {
                        if (visible) total2++;
                        chapter2 = known ? total2 : 0;
                    }
                }
                if (heading || boundaryKey != null)
                {
                    sectionStart = i + 1;
                    sectionKey = heading ? "heading/" + BatchRules.Hash(p.ToString(SaveOptions.DisableFormatting)) : boundaryKey;
                    title = heading ? Title(p, sectionStart, hiddenDefault || underField.Contains(p) || MaskedStyle(p, byId)) :
                        "Раздел в абзаце " + sectionStart;
                }
                var sectionEnd = p.Elements(W + "pPr").Elements(W + "sectPr").FirstOrDefault();
                boundaryKey = sectionEnd == null ? null : "section/" + BatchRules.Hash(sectionEnd.ToString(SaveOptions.DisableFormatting));
                var maths = p.Descendants(M + "oMath").Where(InStory).ToList();
                foreach (var raw in maths)
                {
                    BatchRules.Require(Items.Count < MaxEquations, BatchRules.TooLarge);
                    var entry = new BatchEntry {
                        Ordinal = Items.Count + 1, Paragraph = i + 1, Section = title, SectionId = "s" + sectionStart,
                        SectionKey = sectionKey, SectionStart = sectionStart, Chapter1 = chapter1, Chapter2 = chapter2,
                        Display = raw.Parent.Name == M + "oMathPara"
                    };
                    Items.Add(entry);
                    if (table != null)
                    {
                        var row = p.Ancestors(W + "tr").FirstOrDefault();
                        var cell = p.Ancestors(W + "tc").FirstOrDefault();
                        entry.Table = tables.IndexOf(table) + 1;
                        if (row != null) entry.Row = row.ElementsBeforeSelf(W + "tr").Count() + 1;
                        if (cell != null) entry.Column = cell.ElementsBeforeSelf(W + "tc").Count() + 1;
                    }
                    if (!SafeAncestor(raw) || underField.Contains(raw) || hiddenDefault ||
                        p.Elements(W + "pPr").Any(props => MaskedStyle(props, byId)) || MaskedStyle(raw, byId))
                    {
                        entry.Omit(BatchRules.Restricted);
                        continue;
                    }
                    entry.CanNumber = !heading && sectionEnd == null && maths.Count == 1 &&
                        !p.Descendants().Any(n => n.Name == W + "fldSimple" || n.Name == W + "fldChar" ||
                            n.Name == W + "hyperlink" || n.Name == W + "sdt" || n.Name == W + "numPr");
                    if (maths.Count == 1) InspectNumber(entry, p, hiddenDefault, byId, underField);
                    if (entry.Display && i + 1 < paragraphs.Count && !paragraphs[i + 1].Descendants(M + "oMath").Any())
                        InspectNumber(entry, paragraphs[i + 1], hiddenDefault, byId, underField);
                    entry.ReadMath(raw);
                    volume += entry.Omml == null ? 0 : entry.Omml.Length;
                    BatchRules.Require(volume <= 1024 * 1024, BatchRules.TooLarge);
                }
            }
            BatchRules.Require(Items.Count == body.Descendants(M + "oMath").Count(InStory), BatchRules.Inconsistent);
        }

        // A displayed number inserts exactly one paragraph. Section labels
        // may include the new ordinal, so compare the section definition and
        // its relocated start, never a translated fallback label.
        internal bool SameLayout(BatchSource next, int addedAfter)
        {
            if (next.ParagraphCount != ParagraphCount + (addedAfter > 0 ? 1 : 0) ||
                next.Items.Count != Items.Count || addedAfter > ParagraphCount) return false;
            for (int i = 0; i < Items.Count; ++i)
            {
                var old = Items[i];
                var item = next.Items[i];
                int paragraph = old.Paragraph + (addedAfter > 0 && old.Paragraph > addedAfter ? 1 : 0);
                int start = old.SectionStart + (addedAfter > 0 && old.SectionStart > addedAfter ? 1 : 0);
                if (item.Paragraph != paragraph || item.SectionStart != start || item.SectionKey != old.SectionKey ||
                    item.Chapter1 != old.Chapter1 || item.Chapter2 != old.Chapter2 ||
                    item.Table != old.Table || item.Row != old.Row || item.Column != old.Column ||
                    item.Omml != old.Omml || item.Display != old.Display) return false;
            }
            return true;
        }
    }
}
