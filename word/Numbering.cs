using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    internal sealed class NumberMark
    {
        internal string Name, Target, Current, Expected, Appearance;
        internal int Start, End, Ordinal;
        internal bool IsReference { get { return Target != null; } }
    }

    internal sealed class NumberBook
    {
        internal const string Invalid = "Проверьте поля и закладки FormulaWeave. Номер или ссылка изменены, защищены или потеряли цель.";
        internal const string Duplicate = "В абзаце уже есть номер, поле или ещё одна формула. Выберите отдельную ненумерованную формулу.";
        internal const string Select = "Выделите одну формулу целиком или поставьте курсор внутри неё и обновите список.";
        internal const string Caret = "Поставьте курсор в обычном тексте Word для ссылки и обновите список.";
        private const string Sequence = "SEQ FormulaWeave";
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
        internal int Stale { get { return marks.Count(m => m.Current != m.Expected); } }
        internal int References { get { return marks.Length - Equations.Length; } }
        internal bool Touches(int cp) { return marks.Any(m => cp >= m.Start - 2 && cp <= m.End); }

        internal static bool OwnName(string name)
        {
            return name != null && Regex.IsMatch(name, @"\AFW(?:Equ|Ref)[0-9a-f]{32}\z");
        }

        internal static bool Reserved(string instruction)
        {
            return Regex.IsMatch(instruction, "^\\s*SEQ\\s+\"?FormulaWeave\\b",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        }

        internal static string VerifyCode(string name, string instruction, int type)
        {
            BatchRules.Require(OwnName(name) && instruction != null && instruction.Length <= 80, Invalid);
            string code = instruction.Trim(' ');
            if (name.StartsWith("FWEqu", StringComparison.Ordinal))
            {
                BatchRules.Require(code == Sequence && type == 12, Invalid);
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
            BatchRules.Require(Equations.Length == source.Candidates &&
                marks.Select(m => m.Name).Distinct().Count() == marks.Length && marks.Length == source.Marks.Count, Invalid);
            int last = -1;
            var numbers = new Dictionary<string, string>();
            foreach (var mark in marks)
            {
                BatchRules.Require(mark.Start > last && mark.End > mark.Start &&
                    Regex.IsMatch(mark.Current ?? "", @"\A[0-9]{1,6}\z"), Invalid);
                last = mark.End;
                if (mark.IsReference) continue;
                var entry = source.Items.SingleOrDefault(i => i.End + 2 == mark.Start);
                BatchRules.Require(entry != null && entry.Omml != null && !entry.HiddenNumber, Invalid);
                mark.Ordinal = entry.Ordinal;
                entry.Number = mark.Current;
                entry.CanNumber = false;
                mark.Expected = (numbers.Count + 1).ToString(CultureInfo.InvariantCulture);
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
            dynamic scope = doc.Bookmarks[name].Range;
            BatchRules.Require((int)scope.StoryType == 1 && (int)scope.Fields.Count == 1 &&
                (int)scope.ContentControls.Count == 0 && !(bool)scope.Information[46] &&
                (int)scope.Revisions.Count == 0 && (int)scope.Comments.Count == 0, Invalid);
            dynamic field = scope.Fields[1];
            fieldObject = field;
            dynamic code = field.Code;
            dynamic result = field.Result;
            int start = (int)code.Start - 1, end = (int)result.End + 1;
            BatchRules.Require(!(bool)field.Locked && (int)scope.Start == start && (int)scope.End == end &&
                (int)code.Fields.Count == 0 && (int)result.Fields.Count == 0 &&
                (int)result.Font.Hidden == 0 && (int)result.InlineShapes.Count == 0 &&
                (int)code.OMaths.Count == 0 && start >= 2 && end < (int)doc.Content.End &&
                (string)doc.Range(end, end + 1).Text == ")", Invalid);
            string target = VerifyCode(name, (string)code.Text, (int)field.Type);
            string prefix = (string)doc.Range(start - 2, start).Text;
            BatchRules.Require(prefix == " (" || (target == null && prefix == "\r("), Invalid);
            return new NumberMark {
                Name = name, Target = target, Start = start, End = end, Current = (string)result.Text,
                Appearance = BatchState.Appearance((object)result)
            };
        }

        internal void CheckCurrent(object document)
        {
            foreach (var prior in marks)
            {
                object field;
                var current = ReadMark(document, prior.Name, out field);
                BatchRules.Require(prior.Start == current.Start && prior.End == current.End &&
                    prior.Target == current.Target && prior.Current == current.Current &&
                    prior.Appearance == current.Appearance, Invalid);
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

        private Dictionary<string, string> OrderedValues(int position, bool sequence)
        {
            var expected = new Dictionary<string, string>();
            int inserted = Equations.Count(m => m.Start < position) + 1;
            for (int i = 0; i < Equations.Length; ++i)
            {
                int value = i + 1 + (sequence && i + 1 >= inserted ? 1 : 0);
                expected.Add(Equations[i].Name, value.ToString(CultureInfo.InvariantCulture));
            }
            return expected;
        }

        // Predict visible results in document order. Only content digests
        // survive the call. Word CPs include field codes, so they cannot be
        // used as UTF-16 offsets directly in the visible main-story string.
        internal string Predict(object document, int position, bool display, NumberMark reference)
        {
            dynamic doc = document;
            string text = (string)doc.Content.Text;
            var expected = OrderedValues(position, position >= 0 && reference == null);
            int inserted = Equations.Count(m => m.Start < position) + 1;
            var edits = new List<Tuple<int, string, string>>();
            if (position >= 0)
            {
                string number = reference == null ? inserted.ToString(CultureInfo.InvariantCulture) : expected[reference.Name];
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

        internal void CheckSuccessor(NumberBook next, string added, string target)
        {
            BatchRules.Require(next.marks.Length == marks.Length + (added == null ? 0 : 1), Invalid);
            foreach (var mark in marks)
                BatchRules.Require(next.marks.Any(n => n.Name == mark.Name && n.Ordinal == mark.Ordinal &&
                    n.Target == mark.Target), Invalid);
            if (added != null)
                BatchRules.Require(next.marks.Any(n => n.Name == added && n.Target == target), Invalid);
        }

        internal void Update(object document, int position, bool sequence, Action checkpoint,
            string newReference = null, string target = null)
        {
            var expected = OrderedValues(position, sequence);
            // Fields.Update would evaluate unrelated content. Reacquire by
            // bookmark after each update, since a two-digit number shifts CPs.
            foreach (var mark in marks.OrderBy(m => m.IsReference).ThenBy(m => m.Start))
            {
                string wanted = expected[mark.Target ?? mark.Name];
                if (mark.Current == wanted) continue;
                object field;
                var current = ReadMark(document, mark.Name, out field);
                BatchRules.Require(current.Target == mark.Target && current.Current == mark.Current, Invalid);
                dynamic selected = field;
                checkpoint();
                selected.Update();
                BatchRules.Require((string)selected.Result.Text == wanted, Invalid);
            }
            if (newReference == null) return;
            // Word computes a newly inserted REF immediately. If its SEQ
            // was stale, resolve the same bookmark again after updating SEQ.
            object added;
            var link = ReadMark(document, newReference, out added);
            BatchRules.Require(link.Target == target && expected.ContainsKey(target), Invalid);
            if (link.Current != expected[target])
            {
                checkpoint();
                ((dynamic)added).Update();
                BatchRules.Require((string)((dynamic)added).Result.Text == expected[target], Invalid);
            }
        }

        internal static void Add(object document, int position, bool display, string name, string target, Action checkpoint)
        {
            dynamic doc = document;
            BatchRules.Require(OwnName(name) && !(bool)doc.Bookmarks.Exists(name) &&
                (target == null || (OwnName(target) && (bool)doc.Bookmarks.Exists(target))), Invalid);
            if (display)
            {
                // Inserting even a tab in the display paragraph converts
                // OfficeMath to inline. Create a paragraph after its own mark.
                dynamic paragraph = doc.Range(position, position).Paragraphs[1].Range;
                BatchRules.Require((int)paragraph.End == position + 1, Invalid);
                checkpoint();
                paragraph.InsertParagraphAfter();
                int at = position + 1;
                BatchRules.Require((string)doc.Range(position, at + 1).Text == "\r\r", Invalid);
                dynamic blank = doc.Range(at, at);
                checkpoint();
                blank.InsertBefore("()");
                dynamic label = doc.Range(at, at + 2);
                checkpoint();
                label.Style = -1; // wdStyleNormal, independent of the next heading
                checkpoint();
                label.ParagraphFormat.Reset();
                checkpoint();
                label.Font.Reset();
                checkpoint();
                label.ParagraphFormat.Alignment = 2;
                checkpoint();
                label.ParagraphFormat.KeepWithNext = 0;
                checkpoint();
                label.ParagraphFormat.KeepTogether = -1;
                checkpoint();
                label.ParagraphFormat.PageBreakBefore = 0;
                checkpoint();
                doc.Range(position, position).ParagraphFormat.KeepWithNext = -1;
                BatchRules.Require((int)label.ListFormat.ListType == 0 && (int)label.Font.Hidden == 0 &&
                    (int)label.Paragraphs[1].OutlineLevel == 10, Invalid);
            }
            else
            {
                dynamic point = doc.Range(position, position);
                BatchRules.Require((int)point.Start == position && (int)point.End == position &&
                    BatchState.Safe((object)point), BatchRules.Restricted);
                checkpoint();
                point.InsertXML(SuffixPackage);
            }
            int cp = position + 2;
            BatchRules.Require((string)doc.Range(cp - 1, cp + 1).Text == "()" &&
                (int)doc.Range(cp, cp).OMaths.Count == 0, Invalid);
            string instruction = target == null ? Sequence : "REF " + target + " \\h";
            dynamic insertion = doc.Range(cp, cp);
            checkpoint();
            dynamic field = doc.Fields.Add(insertion, -1, instruction, false);
            BatchRules.Require(VerifyCode(name, (string)field.Code.Text, (int)field.Type) == target &&
                (int)field.Code.Start - 1 == cp && !(bool)field.Locked, Invalid);
            checkpoint();
            field.Update();
            int left = (int)field.Code.Start - 1, right = (int)field.Result.End + 1;
            BatchRules.Require(left == cp && right > left, Invalid);
            dynamic scope = doc.Range(left, right);
            checkpoint();
            doc.Bookmarks.Add(name, scope);
        }
    }
}
