using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    internal sealed class NumberMark
    {
        internal string Name, Target, Current, Expected, Appearance, Instruction = "SEQ FormulaWeave", Prefix;
        internal int Alignment;
        internal int Start, End, Ordinal;
        internal bool IsReference { get { return Target != null; } }

        internal NumberMark Copy() { return (NumberMark)MemberwiseClone(); }

        internal bool Matches(NumberMark other)
        {
            return Name == other.Name && Start == other.Start && End == other.End && Prefix == other.Prefix && Alignment == other.Alignment &&
                Instruction == other.Instruction && Target == other.Target && Current == other.Current &&
                Appearance == other.Appearance;
        }
    }

    internal sealed partial class NumberBook
    {
        internal const string Invalid = "Проверьте поля и закладки FormulaWeave. Номер или ссылка изменены, защищены или потеряли цель.";
        internal const string Duplicate = "В абзаце уже есть номер, поле или ещё одна формула. Выберите отдельную ненумерованную формулу.";
        internal const string Select = "Выделите одну формулу целиком или поставьте курсор внутри неё и обновите список.";
        internal const string Caret = "Поставьте курсор в обычном тексте Word для ссылки и обновите список.";
        private const string Reference = @"\AREF (FWEqu[0-9a-f]{32}) \\h\z";
        private const string SuffixPackage =
            "<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">" +
            "<pkg:part pkg:name=\"/_rels/.rels\" pkg:contentType=\"application/vnd.openxmlformats-package.relationships+xml\">" +
            "<pkg:xmlData><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
            "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" " +
            "Target=\"word/document.xml\"/></Relationships></pkg:xmlData></pkg:part>" +
            "<pkg:part pkg:name=\"/word/document.xml\" " +
            "pkg:contentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\">" +
            "<pkg:xmlData><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">" +
            "<w:body><w:p><w:r><w:t xml:space=\"preserve\"> ()</w:t></w:r></w:p></w:body>" +
            "</w:document></pkg:xmlData></pkg:part></pkg:package>";

        private readonly NumberMark[] marks;
        internal readonly NumberMark[] Equations;
        internal readonly NumberPlan Plan;
        internal int Stale { get { return Plan.Error == "" ? marks.Count(m => m.Current != m.Expected ||
            !m.IsReference && m.Instruction.Trim(' ') != Plan.Codes[m.Name]) : 0; } }
        internal int References { get { return marks.Length - Equations.Length; } }
        internal bool Touches(int cp) { return marks.Any(m => cp >= m.Start - 2 && cp <= m.End); }

        internal bool Conflicts(BatchSource source, NumberScheme scheme)
        {
            int own = scheme.Sequence == Plan.Scheme.Sequence ? Equations.Length : 0;
            return source.CountSequence(scheme.Sequence) != own;
        }

        internal static bool OwnName(string name)
        {
            return name != null && Regex.IsMatch(name, @"\AFW(?:Equ|Ref)[0-9a-f]{32}\z");
        }

        internal static string SequenceName(string instruction)
        {
            var match = Regex.Match(instruction, "^\\s*SEQ\\s+\"?(FormulaWeave(?:Left|H[12][LR])?)\\b",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            return match.Success ? match.Groups[1].Value : null;
        }

        internal static bool Reserved(string instruction) { return SequenceName(instruction) != null; }

        internal static string VerifyCode(string name, string instruction, int type)
        {
            BatchRules.Require(OwnName(name) && instruction != null && instruction.Length <= 80, Invalid);
            string code = instruction.Trim(' ');
            if (name.StartsWith("FWEqu", StringComparison.Ordinal))
            {
                BatchRules.Require(type == 12, Invalid);
                NumberScheme.FromCode(code);
                return null;
            }
            Match target = Regex.Match(code, Reference);
            BatchRules.Require(target.Success && type == 3, Invalid);
            return target.Groups[1].Value;
        }

        internal NumberBook(IEnumerable<NumberMark> input, BatchSource source)
        {
            marks = input.OrderBy(m => m.Start).ToArray();
            Equations = marks.Where(m => !m.IsReference).ToArray();
            BatchRules.Require(marks.Select(m => m.Name).Distinct().Count() == marks.Length && marks.Length == source.Marks.Count, Invalid);
            int last = -1;
            var numbers = new Dictionary<string, string>();
            var scheme = Equations.Length == 0 ? NumberScheme.Parse(NumberScheme.Default) :
                NumberScheme.FromCode(Equations[0].Instruction);
            // A foreign sequence using another scheme's name must not prevent
            // verification and updates of all existing, independently bound fields.
            BatchRules.Require(Equations.Length == 0 || Equations.Length == source.CountSequence(scheme.Sequence), Invalid);
            foreach (var mark in marks)
            {
                BatchRules.Require(mark.Start > last && mark.End > mark.Start &&
                    Regex.IsMatch(mark.Current ?? "", @"\A[0-9]{1,6}(?:[.-][0-9]{1,3})?\z"), Invalid);
                last = mark.End;
                BatchRules.Require((scheme.Level == 0) == !mark.Current.Any(c => c == '.' || c == '-'), Invalid);
                if (mark.IsReference) continue;
                BatchRules.Require(NumberScheme.FromCode(mark.Instruction).Key == scheme.Key,
                    "Найдены разные схемы FormulaWeave. Проверьте поля и историю отмены Word.");
                var entry = source.Items.SingleOrDefault(i => i.End + 2 == mark.Start);
                BatchRules.Require(entry != null && entry.Omml != null && !entry.HiddenNumber, Invalid);
                mark.Ordinal = entry.Ordinal;
                entry.Number = mark.Current;
                entry.CanNumber = false;
            }
            Plan = new NumberPlan(scheme, source, Equations);
            foreach (var mark in Equations)
            {
                mark.Expected = Plan.Error == "" ? Plan.Labels[mark.Name] : mark.Current;
                numbers.Add(mark.Name, mark.Expected);
            }
            foreach (var link in marks.Where(m => m.IsReference))
            {
                BatchRules.Require(numbers.ContainsKey(link.Target), Invalid);
                link.Expected = numbers[link.Target];
            }
        }

        private static NumberMark ReadMark(object document, string name, out object fieldObject)
        {
            dynamic doc = document;
            BatchRules.Require(OwnName(name) && (bool)doc.Bookmarks.Exists(name), Invalid);
            return ReadField(document, name, (object)doc.Bookmarks[name].Range, out fieldObject);
        }

        private static bool Accessible(object value)
        {
            dynamic span = value;
            return (int)span.StoryType == 1 && (int)span.ContentControls.Count == 0 &&
                !(bool)span.Information[46] && (int)span.Revisions.Count == 0 && (int)span.Comments.Count == 0 &&
                (int)span.InlineShapes.Count == 0 && (int)span.OMaths.Count == 0;
        }

        private static bool ValidCodeSpan(object document, int start, int end, string instruction, string target)
        {
            int afterText = start + instruction.Length;
            if (end == afterText) return true;
            // Word 16 can count one extra position before the REF \h separator.
            // It has no text. Do not tolerate a gap elsewhere, or in a SEQ.
            if (target == null || end != afterText + 1) return false;
            dynamic doc = document;
            dynamic prefix = doc.Range(start, afterText);
            dynamic marker = doc.Range(afterText, end);
            return (int)prefix.Start == start && (int)prefix.End == afterText &&
                (string)prefix.Text == instruction && (int)marker.Start == afterText && (int)marker.End == end &&
                Accessible((object)marker) && (int)marker.Fields.Count == 0 &&
                (int)marker.Characters.Count == 1 && (int)marker.Font.Hidden == 0 && (string)marker.Text == null;
        }

        private static NumberMark ReadField(object document, string name, object value, out object fieldObject)
        {
            dynamic doc = document, scope = value;
            BatchRules.Require(Accessible(value) && (int)scope.Fields.Count == 1, Invalid);
            dynamic field = scope.Fields[1];
            fieldObject = field;
            dynamic code = field.Code;
            dynamic result = field.Result;
            int start = (int)code.Start - 1, end = (int)result.End + 1;
            string instruction = (string)code.Text, digits = (string)result.Text ?? "";
            string target = VerifyCode(name, instruction, (int)field.Type);
            BatchRules.Require(!(bool)field.Locked && (int)scope.Start == start && (int)scope.End == end &&
                Accessible((object)code) && Accessible((object)result) &&
                (int)code.Fields.Count == 0 && (int)result.Fields.Count == 0 &&
                ValidCodeSpan(document, start + 1, (int)code.End, instruction, target) &&
                (int)result.Start == (int)code.End + 1 &&
                (int)result.Start + digits.Length == end - 1 && Regex.IsMatch(digits, @"\A(?:[0-9]{1,6}(?:[.-][0-9]{1,3})?)?\z") &&
                (int)result.Font.Hidden == 0 && start >= 2 && end < (int)doc.Content.End &&
                (string)doc.Range(end, end + 1).Text == ")", Invalid);
            string prefix = (string)doc.Range(start - 2, start).Text;
            BatchRules.Require(prefix == " (" || (target == null && prefix == "\r("), Invalid);
            return new NumberMark {
                Name = name, Target = target, Start = start, End = end, Current = digits,
                Prefix = prefix, Instruction = instruction,
                Alignment = prefix == "\r(" ? (int)scope.ParagraphFormat.Alignment : 0,
                Appearance = BatchState.Appearance((object)result)
            };
        }

        internal void CheckCurrent(object document)
        {
            foreach (var prior in marks)
            {
                object field;
                var current = ReadMark(document, prior.Name, out field);
                BatchRules.Require(prior.Matches(current), Invalid);
            }
        }

        // Keep only local digests. Foreign fields may move when a number
        // changes width, but their order, instruction, result and formatting
        // must be preserved. Never update a field while inspecting it.
        internal static string FieldStamp(object document, NumberBook exclude = null)
        {
            dynamic fields = ((dynamic)document).Fields;
            int count = (int)fields.Count;
            BatchRules.Require(count >= 0 && count <= 4096, BatchRules.TooLarge);
            var own = exclude == null ? null : new HashSet<int>(exclude.marks.Select(m => m.Start));
            var evidence = new StringBuilder();
            for (int i = 1; i <= count; i++)
            {
                dynamic field = fields[i];
                dynamic code = field.Code;
                int start = (int)code.Start - 1;
                if (own != null && own.Remove(start)) continue;
                dynamic result = field.Result;
                if (own == null)
                    evidence.Append(start).Append(':').Append((int)code.End).Append(':').Append((int)result.End);
                evidence.Append('#').Append((int)field.Type).Append(':').Append((bool)field.Locked)
                    .Append(':').Append(BatchRules.Hash((string)code.Text))
                    .Append(':').Append(BatchRules.Hash((string)result.Text))
                    .Append(':').Append(BatchState.Appearance((object)result));
            }
            BatchRules.Require(own == null || own.Count == 0, Invalid);
            return BatchRules.Hash(evidence.ToString());
        }

        internal static NumberBook Read(object document, BatchSource source)
        {
            BatchRules.Require(source.NumberRisk == "", source.NumberRisk);
            var fields = new List<NumberMark>();
            foreach (string name in source.Marks)
            {
                object field;
                fields.Add(ReadMark(document, name, out field));
            }
            return new NumberBook(fields, source);
        }

        internal NumberMark Find(BatchSource source, string target)
        {
            var match = Equations.SingleOrDefault(m => source.Items[m.Ordinal - 1].Id == target);
            BatchRules.Require(match != null, BatchRules.Stale);
            return match;
        }

        // Predict visible results in document order. Only content digests
        // survive the call. Word CPs include field codes, so they cannot be
        // used as UTF-16 offsets directly in the visible main-story string.
        internal string Predict(object document, int position, bool display, NumberMark reference, NumberPlan plan)
        {
            dynamic doc = document;
            string text = (string)doc.Content.Text;
            var expected = plan.Labels;
            var edits = new List<Tuple<int, string, string>>();
            if (position >= 0)
            {
                string number = expected[reference == null ? "" : reference.Name];
                edits.Add(Tuple.Create(position, "", (display ? "\r(" : " (") + number + ")"));
            }
            foreach (var mark in marks)
            {
                string value = expected[mark.Target ?? mark.Name];
                if (value != mark.Current) edits.Add(Tuple.Create(mark.Start, mark.Current, value));
            }
            var future = new StringBuilder(text);
            foreach (var edit in edits.OrderByDescending(x => x.Item1))
            {
                int offset = ((string)doc.Range(0, edit.Item1).Text ?? "").Length;
                BatchRules.Require(offset + edit.Item2.Length <= text.Length &&
                    text.Substring(offset, edit.Item2.Length) == edit.Item2, Invalid);
                future.Remove(offset, edit.Item2.Length).Insert(offset, edit.Item3);
            }
            return BatchRules.Hash(future.ToString());
        }
    }
}
