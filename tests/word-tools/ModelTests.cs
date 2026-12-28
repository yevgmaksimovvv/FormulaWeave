using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static void Reject(Action operation)
        {
            try { operation(); }
            catch (ToolError) { ++assertions; return; }
            catch (XmlException) { ++assertions; return; }
            throw new InvalidOperationException("Пропущен опасный ввод.");
        }

        private static void Isolated()
        {
            var source = BatchSource.Parse(Flat(Demo()));
            Assert(source.Items.Count == 6 && source.FieldCount == 6, "Число объектов.");
            Assert(source.Items[0].SectionId != source.Items[4].SectionId &&
                source.Items[0].Section == source.Items[4].Section, "Идентификаторы разделов.");
            Assert(source.Items[3].Table == 1 && source.Items[3].Row == 1 && source.Items[3].Column == 1,
                "Адрес в таблице.");
            Assert(source.Items.Select(i => i.Number).SequenceEqual(new[] { "1", "2", "3", "4", "5", "6" }), "Печатные номера.");
            string publicData = Json.Serialize(source.Items.Select(i => i.Public()).ToArray());
            Assert(!publicData.Contains("предложение") && !publicData.Contains("ExampleRate") &&
                !publicData.Contains("xmlPackage"), "Утечка посторонней части документа.");

            var keys = source.Items.Where(i => i.SectionId == source.Items[0].SectionId)
                .SelectMany(i => i.Slots).Where(s => s.Role == "denominator" && s.Value == "T").Select(s => s.Key).ToArray();
            Assert(keys.Length == 4, "Четыре точных знаменателя.");
            var plan = new BatchPlan(source, keys, "τ");
            Assert(plan.After.Count == 4 && plan.After.Values.All(v => v.Contains(">τ<")), "Результат плана.");
            var stamped = BatchSource.Parse(Flat(Demo()), plan);
            string expected = Demo().Replace(">T<", ">τ<");
            Assert(stamped.Stamp == source.Stamp && stamped.Expected != source.Stamp &&
                stamped.Expected != BatchSource.Parse(Flat(expected)).Stamp, "План затронул лишние символы.");
            Assert(source.Items[5].Slots.Any(s => s.Role == "subscript" && s.Value == "T") &&
                source.Items[5].Slots.All(s => s.Role != "denominator"), "Проверка роли.");
            Reject(delegate { new BatchPlan(source, new string[0], "τ"); });
            Reject(delegate { new BatchPlan(source, new[] { keys[0], keys[0] }, "τ"); });
            Reject(delegate { new BatchPlan(source, new[] { "m1.0" }, "τ"); });
            Reject(delegate { new BatchPlan(source, keys, "T"); });
            Reject(delegate { new BatchPlan(source, keys, "T+1"); });
            Reject(delegate { new BatchPlan(source, keys, "𝑇"); });
            Reject(delegate { new BatchPlan(source, keys, "\u202e"); });

            string rich = Run("𝑇") + Fraction(Run("Time"), Fraction(Run("1"),
                "<m:r><w:rPr><w:color w:val=\"007050\"/></w:rPr><m:t>T</m:t></m:r>"));
            var nested = BatchSource.Parse(Flat(Paragraph(MathXml(rich))));
            var slot = nested.Items.Single().Slots.Single(s => s.Value == "T");
            Assert(slot.Path.Length == 2 && slot.Role == "denominator", "Путь вложенной дроби.");
            var changed = new BatchPlan(nested, new[] { slot.Key }, "τ").After[1];
            Assert(changed.Contains(">τ<") && changed.Contains("007050") && changed.Contains("Time") && changed.Contains("𝑇"),
                "Утрата цвета, смежного слова или похожего символа.");
            Assert(BatchRange.Matches("𝑇", "T") && BatchRange.Matches("𝜏", "τ") && !BatchRange.Matches("Т", "T") &&
                !BatchRange.Matches("𝑇", "𝑇") && !BatchRange.Matches("K", "K"), "Сверка символов Word.");

            var hidden = BatchSource.Parse(Flat(Paragraph(MathXml(
                "<m:r><w:rPr><w:vanish/></w:rPr><m:t>секрет</m:t></m:r>"))));
            Assert(hidden.Items.Single().Omml == null, "Скрытый текст раскрыт.");
            var unsafeField = BatchSource.Parse(Flat(Paragraph(
                "<w:r><w:fldChar w:fldCharType=\"begin\"/><w:instrText>D</w:instrText><w:instrText>DEAUTO</w:instrText>" +
                "<w:fldChar w:fldCharType=\"separate\"/></w:r>" + Ratio("x") +
                "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>")));
            Assert(unsafeField.FieldRisk.Length > 0 && unsafeField.Items.Single().Omml == null, "Небезопасное поле.");
            Reject(delegate { BatchSource.Parse("<!DOCTYPE a [<!ENTITY x 'test'>]>" + Flat("")); });
            Reject(delegate { BatchSource.Parse(Flat(String.Concat(Enumerable.Repeat("<a>", 130)) +
                String.Concat(Enumerable.Repeat("</a>", 130)))); });
            Reject(delegate { BatchSource.Parse(Flat(Paragraph(Ratio("a"))).Replace("/word/document.xml", "/word/header.xml")); });

            TestBook();
            TestFields();
            TestSymbols();
            TestNumberWrites();
            TestDisplayWrites();
            TestContext();
            TestHistory();
            TestPrintedNumbers();
            TestPrivacy();
            TestLayout();
            TestBridge();
            TestGuard();
            ProtectedModel();
            TestEditorBridge();
            foreach (var flag in new[] { "", " w:val=\"1\"", " w:val=\"true\"" })
            {
                var hiddenRow = BatchSource.Parse(Flat(Demo().Replace("<w:tr>",
                    "<w:tr><w:trPr><w:hidden" + flag + "/></w:trPr>")));
                Assert(hiddenRow.HasHiddenRows && hiddenRow.Items[3].Omml == null &&
                    hiddenRow.Items[3].Slots.Count == 0 && hiddenRow.Items[3].Number == null &&
                    hiddenRow.Items[2].Omml != null, "Скрытая строка таблицы.");
            }
            var visibleRow = BatchSource.Parse(Flat(Demo().Replace("<w:tr>",
                "<w:tr><w:trPr><w:hidden w:val=\"0\"/></w:trPr>")));
            Assert(!visibleRow.HasHiddenRows && visibleRow.Items[3].Omml != null, "Видимая строка таблицы.");
        }

        private static void TestBook()
        {
            string first = "FWEqu" + BatchRules.Ticket(), second = "FWEqu" + BatchRules.Ticket();
            string link = "FWRef" + BatchRules.Ticket();
            Assert(NumberBook.VerifyCode(first, " SEQ FormulaWeave ", 12) == null, "SEQ.");
            Assert(NumberBook.VerifyCode(link, " REF " + second + " \\h ", 3) == second, "REF.");
            Assert(NumberBook.Reserved(" seq FormulaWeave \\r 3") && !NumberBook.Reserved("SEQ Formula"), "Чужая последовательность.");
            Reject(delegate { NumberBook.VerifyCode(first, "SEQ FormulaWeave \\r 75", 12); });
            Reject(delegate { NumberBook.VerifyCode(first, "SEQ FormulaWeave", 3); });
            Reject(delegate { NumberBook.VerifyCode(link, "REF " + first + " \\h \\p", 3); });
            Reject(delegate { NumberBook.VerifyCode(link, "REF чужая \\h", 3); });
            Reject(delegate { NumberBook.VerifyCode(link, "INCLUDETEXT", 3); });
            var source = BatchSource.Parse(Flat(Paragraph(Ratio("x")) + Paragraph(Ratio("y"))));
            source.Items[0].End = 10;
            source.Items[1].End = 60;
            source.Sequences["FormulaWeave"] = 2;
            source.Marks.AddRange(new[] { first, second, link });
            var marks = new[] {
                new NumberMark { Name = second, Start = 62, End = 86, Current = "1" },
                new NumberMark { Name = link, Start = 100, End = 159, Current = "1", Target = second },
                new NumberMark { Name = first, Start = 12, End = 36, Current = "1" }
            };
            var numbered = new NumberBook(marks, source);
            Assert(numbered.Stale == 2 && numbered.Find(source, "m2").Expected == "2" &&
                marks[1].Expected == "2", "Ссылка не последовала за номером.");
            marks[1].Target = "FWEqu" + BatchRules.Ticket();
            Reject(delegate { new NumberBook(marks, source); });
            marks[1].Target = first;
            marks[2].Start++;
            Reject(delegate { new NumberBook(marks, source); });
        }
    }
}
