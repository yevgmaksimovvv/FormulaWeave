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

        internal sealed class SimRange
        {
            private readonly SimDocument doc;
            private readonly bool whole;
            public int Start { get; set; }
            public int End { get; set; }
            public int StoryType { get { return 1; } }
            public object Font { get { return new { Hidden = 0 }; } }
            public bool[] Information { get { return new bool[47]; } }
            public One Fields { get { return new One(null); } }
            public One ContentControls { get { return Fields; } }
            public One Revisions { get { return Fields; } }
            public One InlineShapes { get { return Fields; } }
            public One Comments { get { return Fields; } }
            public One Hyperlinks { get { return Fields; } }
            public One Bookmarks { get { return Fields; } }
            public One Characters { get { return new One(this); } }
            public SimRange Duplicate { get { return this; } }
            public string WordOpenXML
            {
                get
                {
                    if (doc.Record.IsRecordingCustomRecord) doc.ReadDuringRecord = true;
                    return doc.Xml;
                }
            }

            public string Text
            {
                get { return whole ? "A x/" + doc.Value + " ;\r" : doc.Value; }
                set
                {
                    Assert(doc.Record.IsRecordingCustomRecord, "Запись вне UndoRecord.");
                    if (doc.Failure == 1) throw new InvalidOperationException("Сбой до записи.");
                    if (doc.Nested != null) doc.Nested();
                    doc.Value = doc.Failure == 2 ? "u" : value;
                    if (doc.Failure == 3) throw new InvalidOperationException("Сбой после записи.");
                }
            }

            internal SimRange(SimDocument doc, int start, int end, bool whole = false)
            {
                this.doc = doc;
                Start = start;
                End = end;
                this.whole = whole;
            }
        }

        internal sealed class SimUndo
        {
            public bool IsRecordingCustomRecord { get; set; }
            public int Starts { get; private set; }
            public int Ends { get; private set; }
            public void StartCustomRecord(string title)
            {
                Assert(!IsRecordingCustomRecord && title.Length > 0, "Вложенная запись.");
                IsRecordingCustomRecord = true;
                Starts++;
            }
            public void EndCustomRecord()
            {
                Assert(IsRecordingCustomRecord, "Запись не открыта.");
                IsRecordingCustomRecord = false;
                Ends++;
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
            public string Value { get; set; }
            public Action Nested { get; set; }
            public string Style { get; set; }
            public SimUndo Record { get; set; }
            public SimRange Content { get { return new SimRange(this, 0, 8, true); } }
            public string Xml
            {
                get
                {
                    return Flat(Paragraph(Text("A ") + MathXml(Fraction(Run("x"),
                        "<m:r>" + Style + "<m:t>" + Value + "</m:t></m:r>")) + Text(" ;")));
                }
            }
            public One OMaths
            {
                get
                {
                    var den = new { Range = new SimRange(this, 4, 5) };
                    var function = new { Type = 7, Frac = new { Den = den } };
                    return new One(new { Type = 1, Range = new SimRange(this, 2, 5), Functions = new One(function) });
                }
            }
            public bool Undo(int n)
            {
                Assert(n == 1 && !Record.IsRecordingCustomRecord, "Отмена чужой записи.");
                ++Undos;
                Value = "T";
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
                ActiveDocument = new SimDocument { ProtectionType = -1, Value = "T", Record = new SimUndo() };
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
                doc.Failure = failure;
                plan = Prepare(client);
                client.Post("apply", new { plan = plan }, false);
                Assert(doc.Value == "T" && doc.Undos == failure - 1 &&
                    app.UndoRecord.Starts == failure && app.UndoRecord.Ends == failure, "Откат сбоя " + failure);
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
            Assert(doc.Value == "τ" && doc.Undos == 2 && app.UndoRecord.Starts == 4 &&
                app.UndoRecord.Ends == 4, "Однократная запись.");
        }
    }
}
