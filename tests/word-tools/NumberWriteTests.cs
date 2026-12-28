using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        // A field occupies native positions for begin, code, separator,
        // visible result and end. Reflow all positions on every mutation.
        internal sealed class PageField
        {
            private readonly Labels owner;
            internal string Mark, CodeText, Value;
            // Some Word REF fields have an additional native position that
            // contributes no text to Field.Code. Keep the two views distinct.
            internal string NativeCode;
            internal string CodePositions { get { return NativeCode ?? CodeText; } }
            internal int At, Updates;
            internal int End { get { return At + CodePositions.Length + Value.Length + 3; } }
            public bool Locked { get; set; }
            public int Type { get; private set; }
            public WriteSpan Code { get { return owner.Range(At + 1, At + 1 + CodePositions.Length); } }
            public WriteSpan Result { get { return owner.Range(End - Value.Length - 1, End - 1); } }
            internal PageField(Labels page, int type, string code, string value)
            {
                owner = page; Type = type; CodeText = code; Value = value;
            }

            public void Update()
            {
                Updates++;
                if (Type == 3 && (owner.Sequence.Mark == null ||
                    !CodeText.Contains(owner.Sequence.Mark))) owner.OrphanUpdates++;
                var picture = Regex.Match(CodeText, @"\\r ([0-9]+) \\# ""'([0-9]+[.-])'0""");
                Value = Type == 3 ? owner.Sequence.Value : picture.Success ? picture.Groups[2].Value + picture.Groups[1].Value : "1";
                owner.Event(this == owner.Created ? "compute" : Type == 12 ? "sequence" : "reference");
            }
        }

        internal sealed class PageFields
        {
            private readonly Labels owner;
            internal PageFields(Labels page) { owner = page; }
            public int Count { get { return owner.Order.Count; } }
            public PageField this[int index] { get { return owner.Order[index - 1]; } }
            public PageField Add(WriteSpan point, int type, string instruction, bool preserve)
            {
                owner.Adds++;
                if (point.Information[46]) owner.UnsafeAdds++;
                Assert(point.Start == point.End && point.Start == owner.Position + 2 && type == -1 && !preserve &&
                    owner.Read(owner.Range(point.Start - 1, point.End + 1)) == "()", "Точка вставки поля.");
                var next = new PageField(owner, owner.IsNumber ? 12 : 3, " " + instruction + " ",
                    owner.Automatic ? (owner.IsNumber ? "1" : owner.Sequence.Value) : "");
                owner.Created = next;
                if (owner.IsNumber) owner.Sequence = next;
                else owner.Link = next;
                owner.Event("add");
                return next;
            }
        }

        internal sealed class PageMarks
        {
            private readonly Labels owner;
            internal PageMarks(Labels page) { owner = page; }
            private IEnumerable<PageField> All { get { return owner.Order.Where(f => f.Mark != null); } }
            public int Count { get { return All.Count(); } }
            public bool Exists(string name) { return All.Any(f => f.Mark == name); }
            private object Mark(PageField f) { return new { Name = f.Mark, Range = owner.Range(f.At, f.End) }; }
            public object this[int n] { get { return Mark(All.ElementAt(n - 1)); } }
            public object this[string name] { get { return Mark(All.Single(f => f.Mark == name)); } }
            public void Add(string name, WriteSpan span)
            {
                owner.MarksAdded++;
                Assert(!Exists(name) && span.Start == owner.Created.At && span.End == owner.Created.End,
                    "Область назначения закладки.");
                owner.Created.Mark = name;
                owner.Event("bookmark");
            }
        }

        internal sealed partial class Labels : WritePage
        {
            internal readonly List<PageField> Order = new List<PageField>();
            internal readonly List<string> Calls = new List<string>();
            internal readonly bool IsNumber, Forward;
            internal readonly int Position;
            internal bool Brackets, Automatic;
            internal int Shape, Adds, MarksAdded, UnsafeAdds, OrphanUpdates;
            internal string Top = "u", Context = "См.";
            internal PageField Sequence, Link, Other, Created;
            internal Action<string> Interrupt;
            private int start;
            private string raw, xml;
            internal override string Raw { get { return raw; } }
            public override object Fields { get { return new PageFields(this); } }
            public override object Bookmarks { get { return new PageMarks(this); } }
            public override object OMaths { get { return new One(RatioAt(start, 1, 1, Shape, false, Below)); } }

            internal bool Chapter;
            internal Labels(string operation, string digits = "9", bool chapter = false)
            {
                Chapter = chapter;
                Below = operation == "below";
                IsNumber = operation == "number" || Below;
                Forward = operation == "forward";
                if (!IsNumber)
                {
                    Sequence = new PageField(this, 12, " SEQ FormulaWeave ", digits) { Mark = "FWEqu" + BatchRules.Ticket() };
                    if (operation == "update")
                    {
                        string instruction = " REF " + Sequence.Mark + " \\h ";
                        Link = new PageField(this, 3, instruction, digits) { Mark = "FWRef" + BatchRules.Ticket() };
                        Other = new PageField(this, 3, instruction, digits);
                    }
                }
                Layout();
                Position = IsNumber ? start + 3 : Forward ? Context.Length : Raw.Length - 1;
                Select(IsNumber ? start : Position, Position);
            }

            private void AddLabel(StringBuilder story, StringBuilder body, PageField field, bool pending)
            {
                if (!pending && field == null) return;
                string open = Below ? "(" : " (";
                story.Append(open);
                body.Append(Text(open));
                if (field != null)
                {
                    Order.Add(field);
                    field.At = story.Length;
                    story.Append('\u0013').Append(field.CodePositions).Append('\u0014').Append(field.Value).Append('\u0015');
                    if (field.Mark != null) body.Append("<w:bookmarkStart w:id=\"" + Order.Count +
                        "\" w:name=\"" + field.Mark + "\"/>");
                    body.Append("<w:fldSimple w:instr=\"" + field.CodeText.Replace("\"", "&quot;") + "\">" + Text(field.Value) + "</w:fldSimple>");
                    if (field.Mark != null) body.Append("<w:bookmarkEnd w:id=\"" + Order.Count + "\"/>");
                }
                story.Append(')');
                body.Append(Text(")"));
            }

            internal void EventForScan() { Layout(); Select(0, 0); }
            private void Layout()
            {
                Order.Clear();
                if (Below) { DisplayLayout(); return; }
                var story = new StringBuilder(Chapter ? "Расчёт\r" : "").Append(Context);
                var body = new StringBuilder(Text(Context));
                if (Forward) AddLabel(story, body, Link, Brackets);
                story.Append(' ');
                start = story.Length;
                story.Append(Top).Append("/T");
                body.Append(Text(" ")).Append(Ratio(Top));
                AddLabel(story, body, Sequence, IsNumber && Brackets);
                story.Append('.');
                body.Append(Text("."));
                if (!Forward && !IsNumber) AddLabel(story, body, Link, Brackets);
                AddLabel(story, body, Other, false);
                raw = story.Append('\r').ToString();
                xml = Flat((Chapter ? Heading : "") + Paragraph(body.ToString()));
            }

            internal override void Change(WriteSpan span, string value)
            {
                Assert(span.Start == Sequence.Code.Start && span.End == Sequence.Code.End && !Sequence.Locked,
                    "Чужое или защищённое поле.");
                Sequence.CodeText = value;
                Event("code");
            }
            internal override string Xml(WriteSpan span)
            {
                return span.Start == start && span.End == start + 3 ? Flat(Paragraph(Ratio(Top))) : xml;
            }
            internal override string Read(WriteSpan span)
            {
                foreach (var field in Order)
                    if (field.NativeCode != null && span.Start == field.At + 1 &&
                        span.End == span.Start + field.NativeCode.Length) return field.CodeText;
                string value = base.Read(span);
                if (value == "\uFFFC") return null;
                return Regex.Replace(value, "\u0013[^\u0014]*\u0014|\u0015", "");
            }
            internal override One Inside(WriteSpan span)
            {
                return new One(Order.SingleOrDefault(f => f.At == span.Start && f.End == span.End));
            }
            internal override void Insert(WriteSpan span, string package)
            {
                Assert(span.Start == Position && span.Start == span.End && package.Contains("> ()<"), "Вставка скобок.");
                Brackets = true;
                Event("suffix");
            }
            internal void Event(string action)
            {
                Assert(UndoRecord.IsRecordingCustomRecord, "Изменение поля вне группы.");
                Calls.Add(action);
                Layout();
                if (Interrupt != null) Interrupt(action);
                Layout();
            }
        }

        private static void RunLabels(Labels page, string operation, bool ok)
        {
            var client = new Client(page);
            string action = operation == "forward" ? "reference" : operation == "below" ? "number" : operation;
            var scan = client.Scan();
            var info = Dict(scan["numbering"]);
            string key = action == "reference" ? "linkError" : action == "number" ? "addError" : "updateError";
            Assert((string)info[key] == "", "Операция недоступна на исходной модели.");
            var command = new Dictionary<string, object> { { "token", scan["token"] } };
            if (action == "reference") command.Add("target", "m1");
            var result = client.Post(action, command, ok);
            if (!ok) Assert((string)result["error"] == WordRecord.Unknown, "Предупреждение о частичной записи.");
            client.Post(action, command, false);
            Assert(page.OrphanUpdates == 0 && page.UnsafeAdds == 0 && (page.Other == null || page.Other.Updates == 0),
                "Вызов для чужого поля, недоступной области или потерянной цели.");
            page.CheckRecord();
        }

        private static void TestNumberSchemes()
        {
            var h2 = Heading.Replace("val=\"0\"", "val=\"1\"");
            var source = BatchSource.Parse(Flat(Heading + Paragraph(Ratio("a")) + h2 + Paragraph(Ratio("b")) +
                Heading + Paragraph(Ratio("c"))));
            var first = new NumberMark { Name = "a", Ordinal = 1 };
            var last = new NumberMark { Name = "c", Ordinal = 3 };
            var scheme = NumberScheme.Parse("h1.dot.right");
            var plan = new NumberPlan(scheme, source, new[] { last, first }, source.Items[1]);
            Assert(plan.Labels["a"] == "1.1" && plan.Labels[""] == "1.2" && plan.Labels["c"] == "2.1" &&
                source.Items[1].Chapter2 == 1 && source.Items[2].Chapter2 == 0, "Границы глав и одноимённые заголовки.");
            first.Ordinal = 3;
            last.Ordinal = 1;
            plan = new NumberPlan(scheme, source, new[] { first, last });
            Assert(plan.Labels["a"] == "2.1" && plan.Labels["c"] == "1.1", "Перестановка целей.");
            Reject(delegate { NumberScheme.FromCode(plan.Codes["a"] + @" \h"); });
            Assert(NumberBook.Reserved("seq FormulaWeaveH2L") && !NumberBook.Reserved("SEQ FormulaWeaveH2Log"), "Защита имён.");

            var page = new Labels("update", "1", true);
            var client = new Client(page);
            var scan = client.Scan();
            client.Post("update", new { token = scan["token"], scheme = "h1.dash.left" });
            page.CheckRecord();
            Assert(page.Sequence.Value == "1-1" && page.Sequence.CodeText.Trim() == @"SEQ FormulaWeaveH1L \r 1 \# ""'1-'0""" &&
                page.Link.Value == "1-1" && page.Other.Updates == 0 && page.Other.Value == "1", "Номер, ссылка и стороннее поле.");
            scan = new Client(page).Scan();
            Assert((string)Dict(scan["numbering"])["scheme"] == "h1.dash.left", "Повторное открытие схемы.");
            page.Chapter = false;
            page.EventForScan();
            Assert((string)client.Post("scan", null, false)["error"] == BatchRules.WrongWindow, "Прежнее окно сохранило доступ.");
            client = new Client(page);
            scan = client.Scan();
            Assert((string)Dict(scan["numbering"])["schemeError"] != "", "Пропущена неизвестная глава.");
            client.Post("update", new { token = scan["token"] }, false);
            Assert(page.UndoRecord.Starts == 1, "Начата запись без заголовка.");
            client.Post("update", new { token = client.Scan()["token"], scheme = "continuous.dot.right" });
            Assert(page.Sequence.CodeText.Trim() == "SEQ FormulaWeave" && page.Link.Value == "1" && page.Other.Updates == 0,
                "Возврат к прежней схеме.");

            var mixed = new Labels("update", "9", true);
            mixed.Other.CodeText = " seq \"FormulaWeaveH1L\" ";
            mixed.EventForScan();
            var proposal = new Client(mixed);
            var view = proposal.Scan();
            Assert(Dict(view["numbering"])["scheme"].ToString() == "continuous.dot.right", "Потеря прежней схемы.");
            var denied = proposal.Post("update", new { token = view["token"], scheme = "h1.dash.left" }, false);
            Assert(denied["error"].ToString().Contains("занято") && mixed.UndoRecord.Starts == 0, "Конфликт имён до записи.");
            proposal.Post("update", new { token = proposal.Scan()["token"] });
            Assert(mixed.Sequence.Value == "1" && mixed.Link.Value == "1" && mixed.Other.Updates == 0 &&
                mixed.Other.Value == "9" && mixed.Other.CodeText == " seq \"FormulaWeaveH1L\" ", "Изменена чужая последовательность.");

            var withField = Heading.Replace("</w:p>", "<w:fldSimple w:instr=\" REF sample \">" + Text("B") + "</w:fldSimple></w:p>");
            var chapters = BatchSource.Parse(Flat(Heading + withField + Paragraph(Ratio("b")) + Heading + Paragraph(Ratio("c"))));
            Assert(chapters.Items[0].Chapter1 == 0 && chapters.Items[1].Chapter1 == 3, "Заголовок с полем сдвинул следующую главу.");

            const string labelRun = "<w:r><w:t>Расчёт</w:t></w:r>";
            string simple = "<w:fldSimple w:instr=\" REF sample \">" + Text("B") + "</w:fldSimple>";
            string complex = "<w:r><w:fldChar w:fldCharType=\"begin\"/><w:instrText> REF sample </w:instrText>" +
                "<w:fldChar w:fldCharType=\"separate\"/><w:t>B</w:t><w:fldChar w:fldCharType=\"end\"/></w:r>";
            foreach (string reference in new[] { simple, complex })
            {
                foreach (string outside in new[] { "", labelRun })
                {
                    string heading = Heading.Replace(labelRun, reference + outside);
                    var counted = BatchSource.Parse(Flat(Heading + heading + Paragraph(Ratio("b")) + Heading + Paragraph(Ratio("c"))));
                    Assert(counted.Items[0].Chapter1 == 0 && counted.Items[1].Chapter1 == (outside == "" ? 2 : 3),
                        "Результат поля не должен считаться самостоятельным заголовком.");
                }
            }

            var conflict = new Labels("update", "1", true);
            conflict.Interrupt = step => { if (step == "code") conflict.Sequence.Locked = true; };
            var interrupted = new Client(conflict);
            var result = interrupted.Post("update", new { token = interrupted.Scan()["token"], scheme = "h1.dot.right" }, false);
            conflict.CheckRecord();
            Assert((string)result["error"] == WordRecord.Unknown && conflict.Sequence.Updates == 0 &&
                conflict.Link.Updates == 0 && conflict.Other.Updates == 0, "Продолжение записи при потере цели.");

            var below = new Labels("below");
            var editor = new Client(below);
            editor.Post("number", new { token = editor.Scan()["token"], scheme = "continuous.dot.left" });
            Assert(below.Alignment(below.Sequence.At) == 0, "Номер слева под формулой.");
            editor.Post("update", new { token = editor.Scan()["token"], scheme = "continuous.dot.right" });
            Assert(below.Alignment(below.Sequence.At) == 2, "Выравнивание уже созданного номера.");
        }

        private static void TestNumberWrites()
        {
            TestNumberSchemes();
            foreach (string operation in new[] { "reference", "forward" })
            foreach (string digits in new[] { "1", "123" })
            {
                var page = new Labels(operation, digits) { Automatic = true };
                page.Interrupt = step => {
                    if (step == "add") page.Created.NativeCode = page.Created.CodeText + "\uFFFC";
                };
                RunLabels(page, operation, true);
                Assert(page.MarksAdded == 1 && page.Link.Value == "1" && page.Sequence.Value == "1" &&
                    page.Link.Updates == (digits == "1" ? 1 : 2), "REF с дополнительной позицией кода.");
                var rescan = new Client(page).Scan();
                Assert((int)Dict(rescan["numbering"])["references"] == 1, "Повторное чтение ссылки.");
            }
            foreach (string mode in new[] { "sequence", "two", "text", "changed", "control" })
            {
                string operation = mode == "sequence" ? "number" : "reference";
                var page = new Labels(operation) { Automatic = true };
                page.Interrupt = step => {
                    if (step != "add") return;
                    string code = page.Created.CodeText;
                    page.Created.NativeCode = (mode == "changed" ? code.Replace("REF", "SEQ") : code) +
                        (mode == "two" ? "\uFFFC\uFFFC" : mode == "text" ? "x" : "\uFFFC");
                    if (mode == "control") page.ControlAt = page.Created.At + 1 + code.Length;
                };
                RunLabels(page, operation, false);
                Assert(page.Created.Updates == 0 && page.MarksAdded == 0, "Неожиданный диапазон кода " + mode);
            }

            foreach (string old in new[] { "9", "83", "000004" })
            foreach (string change in new[] { "", "move", "remove", "rename", "lock", "control", "formula", "noBar" })
            {
                var page = new Labels("update", old);
                page.Interrupt = step => {
                    if (step != "sequence") return;
                    if (change == "move") { page.Other.Mark = page.Link.Mark; page.Link.Mark = null; }
                    if (change == "remove") page.Sequence.Mark = null;
                    if (change == "rename") page.Sequence.Mark = "FWEqu" + BatchRules.Ticket();
                    if (change == "lock") page.Link.Locked = true;
                    if (change == "control") page.ControlAt = page.Link.At;
                    if (change == "formula") page.Top = "v";
                    if (change == "noBar") page.Shape = 3;
                };
                RunLabels(page, "update", change == "");
                Assert(page.Sequence.Value == "1" && page.Sequence.Updates == 1 && page.Other.Value == old &&
                    page.Link.Updates == (change == "" ? 1 : 0) && page.Link.Value == (change == "" ? "1" : old),
                    "Недопустимый вызов REF.Update при изменении " + change);
            }

            foreach (string operation in new[] { "number", "reference", "forward", "below" })
            {
                foreach (string old in new[] { "1", "9", "123", "000003" })
                foreach (bool automatic in new[] { true, false })
                {
                    var page = new Labels(operation, old) { Automatic = automatic };
                    RunLabels(page, operation, true);
                    Assert(page.Sequence.Value == "1" && page.Created.Value == "1" && page.MarksAdded == 1 &&
                        page.Adds == 1 && page.Created.Updates == (!page.IsNumber && old != "1" ? 2 : 1),
                        "Штатная вставка и пересчёт с учётом длины поля.");
                }
                foreach (string step in new[] { "suffix", "add", "compute" })
                foreach (string change in new[] { "control", "formula", "target", "shape", "context", "protection" })
                {
                    var page = new Labels(operation);
                    page.Interrupt = action => {
                        if (action != step) return;
                        if (change == "control") page.ControlAt = page.Position + 2;
                        if (change == "formula") page.Top = "w";
                        if (change == "target" && !page.IsNumber) page.Sequence.Mark = null;
                        if (change == "shape" || (change == "target" && page.IsNumber)) page.Shape = 3;
                        if (change == "context") page.Context = "Рис";
                        if (change == "protection") page.ProtectionType = 3;
                    };
                    RunLabels(page, operation, false);
                    Assert(page.Calls.Last() == step && page.MarksAdded == 0 &&
                        page.Adds == (step == "suffix" ? 0 : 1) &&
                        (page.Created == null || page.Created.Updates == (step == "compute" ? 1 : 0)),
                        "После изменения " + change + " на шаге " + step + " вызвана следующая операция.");
                }
            }
        }
    }
}
