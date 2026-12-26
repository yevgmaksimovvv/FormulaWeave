using System;
using System.Collections.Generic;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        // Extend the one-fraction fixture with a second field. Its result
        // changes independently of its instruction and can be stale.
        internal sealed class SecondaryField
        {
            private readonly SimDocument doc;
            internal readonly int At;
            internal string Bookmark, Instruction, Value;
            internal int Updatings;
            internal int Hidden { get { return Instruction.Length + 3; } }
            internal int Stop { get { return At + Hidden + Value.Length; } }
            internal string Xml
            {
                get
                {
                    string xml = "<w:fldSimple w:instr=\"" + Instruction + "\">" + Text(Value) + "</w:fldSimple>";
                    if (Bookmark != null)
                        xml = "<w:bookmarkStart w:id=\"2\" w:name=\"" + Bookmark +
                            "\"/>" + xml + "<w:bookmarkEnd w:id=\"2\"/>";
                    return xml;
                }
            }
            public int Type { get; set; }
            public bool Locked { get; set; }
            public SimRange Code
            {
                get { return new SimRange(doc, At + 1, At + 1 + Instruction.Length) { Literal = Instruction }; }
            }
            public SimRange Result
            {
                get { return new SimRange(doc, Stop - Value.Length - 1, Stop - 1) { Literal = Value }; }
            }

            internal SecondaryField(SimDocument doc, int at, string instruction, string value, int type)
            {
                this.doc = doc;
                At = at;
                Instruction = instruction;
                Value = value;
                Type = type;
            }

            public void Update()
            {
                Updatings++;
                Assert(Type == 3 && doc.Link == this && doc.Record.IsRecordingCustomRecord, "Обновление чужого поля.");
                doc.RecordWrite();
                Value = doc.Number;
            }
        }

        internal sealed class SimFields
        {
            private readonly SimDocument doc;
            internal SimFields(SimDocument doc) { this.doc = doc; }
            public int Count { get { return (doc.Marked ? 1 : 0) + (doc.Link != null || doc.External != null ? 1 : 0); } }
            public object this[int index]
            {
                get
                {
                    if (index == 1 && doc.Marked) return new SimField(doc);
                    if (index == Count) return doc.Link ?? doc.External;
                    throw new InvalidOperationException("Нет поля в этой позиции.");
                }
            }

            public SecondaryField Add(SimRange position, int kind, string instruction, bool preserve)
            {
                Assert(doc.PendingLink && doc.Link == null && doc.External == null && kind == -1 && !preserve &&
                    position.Start == position.End && position.End == doc.Content.End - 2 &&
                    instruction == "REF " + doc.Mark + " \\h", "Вставка REF в текущую позицию.");
                doc.Link = new SecondaryField(doc, position.Start, " " + instruction + " ", "", 3);
                return doc.Link;
            }
        }

        private static void TestFields()
        {
            foreach (string value in new[] { "9", "1" })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                doc.Number = value;
                doc.Marked = true;
                doc.AllowLink = true;
                app.Position.Start = app.Position.End = doc.Content.End - 1;
                var client = new Client(app);
                var scan = client.Scan();
                client.Post("reference", new { token = scan["token"], target = "m1" });
                Assert(doc.Number == "1" && doc.Link.Value == doc.Number && doc.Link.Bookmark != null &&
                    doc.SequenceUpdates == (value == "9" ? 1 : 0) && doc.Link.Updatings == (value == "9" ? 2 : 1) &&
                    doc.Record.Starts == 1 && doc.Record.Ends == 1 && doc.Undos == 0 &&
                    !doc.ReadDuringRecord, "Свежая ссылка на ранее устаревший номер.");
                Assert(doc.Depth == 1 && doc.Undo(1) && doc.Link == null && doc.Number == value &&
                    doc.Redo(1) && doc.Link.Value == "1" && doc.Number == "1",
                    "Ссылка и обновление номера отменяются и повторяются вместе.");
            }

            foreach (bool late in new[] { false, true })
            foreach (var modify in new Action<SecondaryField>[] {
                f => f.Instruction = " DATE ",
                f => f.Type++,
                f => f.Locked = true,
                f => f.Value = "2"
            })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                doc.Marked = true;
                doc.External = new SecondaryField(doc, doc.Content.End - 1, " PAGE ", "1", 33);
                var client = new Client(app);
                object command = Command(app, client, "update");
                if (late) doc.Record.OnEnd = delegate { modify(doc.External); };
                else doc.Record.OnStart = delegate { modify(doc.External); };
                var answer = client.Post("update", command, false);
                Assert(doc.External.Updatings == 0 && doc.Undos == 0 && doc.Writes == (late ? 1 : 0),
                    "Изменение стороннего поля до или после собственной записи.");
                if (late) Assert(((string)answer["error"]).Contains("историю отмены"), "Не показано предупреждение.");
            }
        }
    }
}
