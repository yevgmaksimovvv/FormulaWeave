using System;
using System.Drawing;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    // Показывается только при отказе после перехвата команды. Обычная вставка,
    // копирование текста и успешный обмен не открывают дополнительных окон.
    internal sealed class DocsNotice : Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }

        internal DocsNotice(string title, string advice, Action openEditor)
        {
            Text = "FormulaWeave — обмен с Docs";
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = SystemFonts.MessageBoxFont;
            ShowInTaskbar = ShowIcon = MaximizeBox = MinimizeBox = false;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;

            var column = new TableLayoutPanel {
                AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(12),
                ColumnCount = 1, RowCount = 3
            };
            var width = new Size(420, 0);
            var heading = new Label { Text = title, AutoSize = true, MaximumSize = width, UseMnemonic = false };
            var emphasis = new Font(Font, FontStyle.Bold);
            heading.Font = emphasis;
            heading.Disposed += delegate { emphasis.Dispose(); };
            column.Controls.Add(heading);
            column.Controls.Add(new Label {
                Text = advice, AutoSize = true, MaximumSize = width, UseMnemonic = false, Margin = new Padding(3, 7, 3, 12)
            });
            var buttons = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink };
            var open = new Button { AutoSize = true, Text = "Открыть редактор" };
            var dismiss = new Button { AutoSize = true, Text = "Закрыть" };
            open.Click += delegate { Close(); openEditor(); };
            dismiss.Click += delegate { Close(); };
            CancelButton = dismiss;
            buttons.Controls.Add(open);
            buttons.Controls.Add(dismiss);
            column.Controls.Add(buttons);
            Controls.Add(column);
        }
    }
}
