using System;
using System.Collections.Generic;
using System.Linq;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        // A narrow dynamic stand-in for the Word calls involved in editing one
        // fraction. No COM registration, files, web controls or clipboard.
        internal sealed class One
        {
            private readonly object item;
            internal One(object item) { this.item = item; }
            public int Count { get { return item == null ? 0 : 1; } }
            public object this[int i] { get { if (i != 1) throw new IndexOutOfRangeException(); return item; } }
        }

        internal sealed class Pair
        {
            private readonly object first, second;
            internal Pair(object first, object second) { this.first = first; this.second = second; }
            public int Count { get { return 2; } }
            public object this[int index] { get { return index == 1 ? first : second; } }
        }

        internal sealed class SimRange
        {
            private readonly SimDocument doc;
            private readonly bool whole;
            public int Start { get; set; }
            public int End { get; set; }
            public int StoryType { get { return 1; } }
            public object Font
            {
                get { return new { Name = "Cambria Math", Bold = 0, Size = 11, Italic = 0, Underline = 0,
                    Color = doc.Color, Hidden = doc.Hidden ? -1 : 0,
                    StrikeThrough = (doc.Style ?? "").Contains("<w:strike") ? -1 : 0,
                    DoubleStrikeThrough = (doc.Style ?? "").Contains("<w:dstrike") ? -1 : 0,
                    Subscript = 0, Superscript = 0, SmallCaps = 0, AllCaps = 0 }; }
            }
            public int HighlightColorIndex { get { return 0; } }
            public object ParagraphFormat { get { return new { Alignment = doc.Alignment }; } }
            public bool[] Information { get { return new bool[47]; } }
            public One Fields
            {
                get
                {
                    if (Start == 7 && End == 29 && doc.Marked) return new One(new SimField(doc));
                    if (doc.Link != null && Start == doc.Link.At && End == doc.Link.Stop) return new One(doc.Link);
                    return new One(null);
                }
            }
            public string Literal { get; set; }
            public One ContentControls { get { return new One(null); } }
            public One Revisions { get { return ContentControls; } }
            public One InlineShapes { get { return ContentControls; } }
            public One Comments { get { return ContentControls; } }
            public One Hyperlinks { get { return ContentControls; } }
            public One Bookmarks { get { return ContentControls; } }
            public One Characters { get { return new One(this); } }
            public One Paragraphs { get { return new One(new { OutlineLevel = 10, Range = doc.Content }); } }
            public One OMaths { get { return new One(Start <= 5 && End >= 2 ? doc.OMaths[1] : null); } }
            public SimRange Duplicate { get { return this; } }
            public string WordOpenXML
            {
                get
                {
                    if (doc.Record.IsRecordingCustomRecord) doc.ReadDuringRecord = true;
                    if (doc.OnRead != null) doc.OnRead();
                    return doc.Xml;
                }
            }

            public string Text
            {
                get
                {
                    if (Literal != null) return Literal;
                    if (whole)
                    {
                        if (doc.OnStoryText != null) doc.OnStoryText();
                        return doc.Visible;
                    }
                    if (doc.Marked && Start == 8 && End == 26) return doc.Code;
                    if (doc.Marked && Start == 27 && End == 28) return doc.Number;
                    int from = doc.VisibleOffset(Start);
                    return doc.Visible.Substring(from, doc.VisibleOffset(End) - from);
                }
                set
                {
                    doc.Writes++;
                    Assert(doc.Record.IsRecordingCustomRecord, "Запись вне UndoRecord.");
                    if (doc.Failure == 1) throw new InvalidOperationException("Сбой до записи.");
                    doc.RecordWrite();
                    if (doc.Nested != null) doc.Nested();
                    doc.Value = doc.Failure == 2 ? "u" : value;
                    if (doc.Failure == 3) throw new InvalidOperationException("Сбой после записи.");
                }
            }

            public void InsertXML(string package)
            {
                doc.Writes++;
                Assert(doc.AllowLink && Start == End && End == doc.Content.End - 1 &&
                    !doc.PendingLink && package.Contains("> ()<"), "Цель вставки ссылки.");
                doc.RecordWrite();
                doc.PendingLink = true;
            }

            internal SimRange(SimDocument doc, int start, int end, bool whole = false)
            {
                this.doc = doc;
                Start = start;
                End = end;
                this.whole = whole;
            }
        }

        internal sealed class SimField
        {
            private readonly SimDocument doc;
            internal SimField(SimDocument doc) { this.doc = doc; }
            public SimRange Code { get { return doc.Range(8, 26); } }
            public SimRange Result { get { return doc.Range(27, 28); } }
            public bool Locked { get { return doc.Locked; } }
            public int Type { get { return 12; } }
            public bool Update()
            {
                doc.Writes++;
                doc.RecordWrite();
                doc.Number = "1";
                doc.SequenceUpdates++;
                return true;
            }
        }

        internal sealed class SimBookmarks
        {
            private readonly SimDocument doc;
            internal SimBookmarks(SimDocument doc) { this.doc = doc; }
            public int Count { get { return (doc.Marked ? 1 : 0) + (doc.Link != null && doc.Link.Bookmark != null ? 1 : 0); } }
            public object this[int index]
            {
                get
                {
                    if (doc.Marked && index == 1) return new { Name = doc.Mark, Range = doc.Range(7, 29) };
                    if (doc.Link != null && index == Count)
                        return new { Name = doc.Link.Bookmark, Range = doc.Range(doc.Link.At, doc.Link.Stop) };
                    throw new InvalidOperationException("Неизвестная закладка.");
                }
            }
            public bool Exists(string name)
            {
                return doc.Marked && doc.Mark == name || doc.Link != null && doc.Link.Bookmark == name;
            }
            public void Add(string name, SimRange span)
            {
                Assert(doc.Link != null && !Exists(name) && span.Start == doc.Link.At &&
                    span.End == doc.Link.Stop, "Закладка новой ссылки.");
                doc.Link.Bookmark = name;
            }
            public object this[string name]
            {
                get
                {
                    if (!Exists(name)) throw new InvalidOperationException();
                    return new { Range = name == doc.Mark ? doc.Range(7, 29) :
                        doc.Range(doc.Link.At, doc.Link.Stop) };
                }
            }
        }

        internal sealed class SimUndo
        {
            public bool IsRecordingCustomRecord { get; set; }
            public bool Dirty { get; set; }
            public int CustomRecordLevel { get; set; }
            private string recordName;
            public Action OnNameRead { get; set; }
            public string CustomRecordName
            {
                get
                {
                    if (OnNameRead != null) OnNameRead();
                    return recordName;
                }
                set { recordName = value; }
            }
            public int Starts { get; private set; }
            public int Ends { get; private set; }
            public Action OnStart { get; set; }
            public Action OnEnd { get; set; }
            public void StartCustomRecord(string title)
            {
                Assert(!IsRecordingCustomRecord && title.Length > 0, "Вложенная запись.");
                IsRecordingCustomRecord = true;
                Dirty = false;
                CustomRecordLevel = 1;
                CustomRecordName = title;
                Starts++;
                if (OnStart != null) OnStart();
            }
            public void EndCustomRecord()
            {
                Assert(IsRecordingCustomRecord, "Запись не открыта.");
                IsRecordingCustomRecord = false;
                CustomRecordLevel = 0;
                CustomRecordName = null;
                Ends++;
                if (OnEnd != null) OnEnd();
            }
        }

        internal sealed class SimDocument
        {
            public int ProtectionType { get; set; }
            public bool TrackRevisions { get; set; }
            public bool Saved { get; set; }
            public bool ReadOnly { get; set; }
            public bool ReadDuringRecord { get; set; }
            public One Revisions { get { return new One(null); } }
            public One Signatures { get { return new One(null); } }
            public int Failure { get; set; }
            public int Undos { get; private set; }
            public int Writes { get; set; }
            public string Value { get; set; }
            public string Name { get; set; }
            public string FullName { get { return "test/" + Name; } }
            public string Prefix { get; set; }
            public string Number { get; set; }
            public string Code { get; set; }
            public bool Marked { get; set; }
            public bool Locked { get; set; }
            public string Mark { get; set; }
            public int FractionType { get; set; }
            public int ScriptType { get; set; }
            public int Color { get; set; }
            public int Alignment { get; set; }
            public string Tail { get; set; }
            public bool Hidden { get; set; }
            public Action OnRead { get; set; }
            public Action OnStoryText { get; set; }
            public Action OnStructure { get; set; }
            public Action Nested { get; set; }
            public string Style { get; set; }
            public SimUndo Record { get; set; }
            public int SequenceUpdates { get; set; }
            public bool PendingLink { get; set; }
            public bool AllowLink { get; set; }
            public SecondaryField Link { get; set; }
            public SecondaryField External { get; set; }
            private int Extra { get { return Link != null ? Link.Hidden : External != null ? External.Hidden : 0; } }
            public string Visible
            {
                get
                {
                    string suffix = PendingLink ? " (" + (Link == null ? "" : Link.Value) + ")" : "";
                    if (External != null) suffix += External.Value;
                    return Prefix + " x/" + Value + (Marked ? " (" + Number + ")" : "") + " ;" + suffix + "\r";
                }
            }
            public SimRange Content { get { return new SimRange(this, 0, Visible.Length + (Marked ? 21 : 0) + Extra, true); } }
            public SimBookmarks Bookmarks { get { return new SimBookmarks(this); } }
            public SimFields Fields { get { return new SimFields(this); } }
            public SimRange Range(int start, int end) { return new SimRange(this, start, end); }
            public int VisibleOffset(int cp)
            {
                int hidden = Marked && cp >= 29 ? 21 : 0;
                var extra = Link ?? External;
                if (extra != null && cp >= extra.Stop) hidden += extra.Hidden;
                return cp - hidden;
            }
            public string Xml
            {
                get
                {
                    string field = Marked ? Text(" (") + "<w:bookmarkStart w:id=\"1\" w:name=\"" + Mark +
                        "\"/><w:fldSimple w:instr=\"" + Code + "\">" + Text(Number) +
                        "</w:fldSimple><w:bookmarkEnd w:id=\"1\"/>" + Text(")") : "";
                    string extra = Link != null ? Text(" (") + Link.Xml + Text(")") :
                        External != null ? External.Xml : "";
                    string props = Alignment == 0 ? "" : "<w:pPr><w:jc w:val=\"right\"/></w:pPr>";
                    return Flat(Paragraph(props + Text(Prefix + " ") + MathXml(Fraction(Run("x"),
                        "<m:r>" + Style + "<m:t>" + Value + "</m:t></m:r>")) + field + Text(" ;") + extra + Tail));
                }
            }
            public One OMaths
            {
                get
                {
                    if (OnStructure != null) OnStructure();
                    var num = new { Range = Range(2, 3), Functions = new One(new {
                        Type = ScriptType, Range = Range(2, 3), Args = new One(null)
                    }) };
                    var den = new { Range = Range(4, 5), Functions = new One(new {
                        Type = 20, Range = Range(4, 5), Args = new One(null)
                    }) };
                    var function = new { Type = 7, Range = Range(2, 5), Args = new Pair(num, den),
                        Frac = new { Den = den, Num = num, Type = FractionType } };
                    return new One(new { Type = 1, Range = Range(2, 5), Functions = new One(function) });
                }
            }
            private readonly Stack<Action> history = new Stack<Action>(), future = new Stack<Action>();
            public int Depth { get { return history.Count; } }

            private Action Snapshot()
            {
                string value = Value, number = Number, mark = Mark, style = Style, prefix = Prefix;
                string external = External == null ? null : External.Instruction;
                int alignment = Alignment, color = Color;
                bool pending = PendingLink;
                var link = Link;
                return delegate {
                    Value = value; Number = number; Mark = mark; Style = style; Prefix = prefix;
                    Alignment = alignment; Color = color; PendingLink = pending; Link = link;
                    if (External != null) External.Instruction = external;
                };
            }

            internal void UserEdit(Action change)
            {
                Assert(!Record.IsRecordingCustomRecord, "Независимая правка пользователя.");
                history.Push(Snapshot());
                future.Clear();
                change();
            }

            internal void RecordWrite()
            {
                Assert(Record.IsRecordingCustomRecord && Record.CustomRecordName.StartsWith("FormulaWeave") &&
                    Record.CustomRecordLevel == 1, "Запись вне собственной группы.");
                if (Record.Dirty) return;
                history.Push(Snapshot());
                future.Clear();
                Record.Dirty = true;
            }

            public bool Undo(int n)
            {
                ++Undos;
                Assert(n == 1 && !Record.IsRecordingCustomRecord && history.Count > 0, "Ручная отмена.");
                future.Push(Snapshot());
                history.Pop()();
                return true;
            }

            public bool Redo(int n)
            {
                Assert(n == 1 && !Record.IsRecordingCustomRecord && future.Count > 0, "Ручной повтор.");
                history.Push(Snapshot());
                future.Pop()();
                return true;
            }
        }

        internal sealed class SimApp
        {
            public SimDocument ActiveDocument { get; set; }
            public object ActiveWindow { get; set; }
            public SimRange Position { get; private set; }
            public One Documents { get { return new One(ActiveDocument); } }
            public SimUndo UndoRecord { get { return ActiveDocument.Record; } }
            internal SimApp()
            {
                ActiveDocument = new SimDocument { ProtectionType = -1, Value = "T", Record = new SimUndo(),
                    Name = "Расчёт.docx", Prefix = "A", Number = "9", Code = " SEQ FormulaWeave ",
                    ScriptType = 19, Mark = "FWEqu" + BatchRules.Ticket() };
                Position = new SimRange(ActiveDocument, 0, 1);
                ActiveWindow = new {
                    Document = ActiveDocument, View = new { ShowFieldCodes = false },
                    Selection = new { Range = Position, Type = 2, StoryType = 1 }
                };
            }
        }

        private static object Prepare(Client client)
        {
            var scan = client.Scan();
            return client.Post("prepare", new {
                token = scan["token"], picks = Picks(scan, "denominator", "T", true), text = "τ"
            })["plan"];
        }

        private static void TestBridge()
        {
            var app = new SimApp();
            var doc = app.ActiveDocument;
            var client = new Client(app);
            string message = "{\"action\":\"tools.scan\",\"id\":\"1\"}";
            string other = "https://other.invalid/";
            foreach (var reply in new[] {
                client.Tools.Dispatch(new object(), Client.Page, Client.Page, message),
                client.Tools.Dispatch(client.Sender, other, Client.Page, message),
                client.Tools.Dispatch(client.Sender, Client.Page, other, message)
            }) Assert(!(bool)Dict(Json.DeserializeObject(reply))["ok"], "Чужой отправитель.");
            Assert(client.Tools.Dispatch(client.Sender, Client.Page, Client.Page,
                "{\"action\":\"selection\",\"id\":\"2\"}") == null, "Команда другого модуля.");
            object plan = Prepare(client);
            new Client(app).Post("apply", new { plan = plan }, false);
            app.Position.Start = 1;
            app.Position.End = 2;
            client.Post("apply", new { plan = plan }, false);
            app.Position.Start = 0;
            app.Position.End = 1;
            plan = Prepare(client);
            doc.Style = "<w:rPr><w:color w:val=\"120022\"/></w:rPr>";
            client.Post("apply", new { plan = plan }, false);
            plan = Prepare(client);
            object window = app.ActiveWindow;
            app.ActiveWindow = new object();
            client.Post("apply", new { plan = plan }, false);
            app.ActiveWindow = window;
            plan = Prepare(client);
            doc.TrackRevisions = true;
            client.Post("apply", new { plan = plan }, false);
            doc.TrackRevisions = false;
            doc.ProtectionType = 2;
            client.Post("scan", null, false);
            doc.ProtectionType = -1;
            doc.ReadOnly = true;
            client.Post("scan", null, false);
            doc.ReadOnly = false;
            plan = Prepare(client);
            app.UndoRecord.IsRecordingCustomRecord = true;
            client.Post("apply", new { plan = plan }, false);
            app.UndoRecord.IsRecordingCustomRecord = false;
            plan = Prepare(client);
            client.Post("apply", new { plan = plan, field = "SEQ Arbitrary" }, false);
            client.Post("apply", new { plan = plan }, false);
            Assert(doc.Value == "T" && doc.Undos == 0 && app.UndoRecord.Starts == 0, "Отказ должен быть до записи.");

            for (int failure = 1; failure <= 3; ++failure)
            {
                var failed = new SimApp();
                var current = failed.ActiveDocument;
                var sender = new Client(failed);
                current.Failure = failure;
                plan = Prepare(sender);
                var answer = sender.Post("apply", new { plan = plan }, false);
                string expected = failure == 1 ? "T" : failure == 2 ? "u" : "τ";
                Assert(current.Value == expected && current.Undos == 0 &&
                    failed.UndoRecord.Starts == 1 && failed.UndoRecord.Ends == 1, "Состояние после сбоя " + failure);
                Assert((string)answer["error"] == (failure == 1 ? WordRecord.Unchanged : WordRecord.Unknown),
                    "Различение неподтверждённой записи и отсутствия изменений.");
                if (failure != 1)
                    Assert(current.Undo(1) && current.Value == "T" && current.Redo(1) && current.Value == expected,
                        "Ручная отмена и повтор после отказа.");
                else Assert(current.Depth == 0, "Нет фиктивной записи.");
            }
            doc.Failure = 0;
            plan = Prepare(client);
            doc.Nested = delegate {
                string nested = client.Tools.Dispatch(client.Sender, Client.Page, Client.Page, message);
                Assert(!(bool)Dict(Json.DeserializeObject(nested))["ok"], "Повторный вход во время записи.");
            };
            client.Post("apply", new { plan = plan });
            client.Post("apply", new { plan = plan }, false);
            Assert(!doc.ReadDuringRecord, "Чтение XML разделило действие Word.");
            Assert(doc.Value == "τ" && doc.Undos == 0 && app.UndoRecord.Starts == 1 &&
                app.UndoRecord.Ends == 1 && doc.Depth == 1, "Однократная запись.");
            Assert(doc.Undo(1) && doc.Value == "T" && doc.Redo(1) && doc.Value == "τ", "Ручная отмена и повтор замены.");
        }
    }
}
