using System;
using System.ComponentModel;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Threading;

namespace FormulaWeave.Setup
{
    // One responsive template for setup, repair, removal and recoverable errors.
    internal sealed class SetupView
    {
        internal readonly DockPanel Panel;
        internal readonly Button Proceed, Cancel;
        private readonly TextBlock version, heading, summary, title, hint, footnote;
        private readonly Brush accent = new SolidColorBrush(Color.FromRgb(77, 67, 217));
        private readonly Brush danger = new SolidColorBrush(Color.FromRgb(164, 59, 39));

        internal SetupView()
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Setup.xaml"))
                Panel = (DockPanel)XamlReader.Load(stream);
            version = Text("VersionLabel");
            heading = Text("Heading");
            summary = Text("Summary");
            title = Text("HintTitle");
            hint = Text("Hint");
            footnote = Text("Footnote");
            Proceed = (Button)Panel.FindName("Proceed");
            Cancel = (Button)Panel.FindName("Cancel");
        }

        private TextBlock Text(string name) { return (TextBlock)Panel.FindName(name); }

        private void Render(string label, string header, string body, string notice, string details,
            string note, string action, bool destructive = false)
        {
            Text("SignatureNotice").Visibility = Visibility.Collapsed;
            System.Windows.Automation.AutomationProperties.SetHelpText(Proceed, "");
            version.Text = label;
            heading.Text = header;
            summary.Text = body;
            title.Text = notice;
            hint.Text = details;
            footnote.Text = note;
            Proceed.Visibility = Visibility.Visible;
            Proceed.Content = action;
            Proceed.Background = Proceed.BorderBrush = destructive ? danger : accent;
            Proceed.IsDefault = !destructive;
            Cancel.IsDefault = destructive;
            Proceed.IsEnabled = true;
            Cancel.Visibility = Visibility.Visible;
            Cancel.IsEnabled = true;
        }

        private void ShowPublisher()
        {
            var notice = Text("SignatureNotice");
            notice.Text = "Установщик без подписи издателя.";
            notice.Visibility = Visibility.Visible;
            System.Windows.Automation.AutomationProperties.SetHelpText(Proceed, notice.Text);
        }

        internal void Intro(Installation installed, Package package)
        {
            const string close = "Сохраните документы и закройте Word";
            const string keep = "Документы и профиль редактора сохранятся.";
            if (package == null)
            {
                if (installed == null) { Success(null, null, ""); return; }
                Render("Версия " + installed.Catalog.Version, "Удалить FormulaWeave?",
                    "Вкладка в Word и ярлык в меню «Пуск» исчезнут. Файлы программы будут удалены.",
                    close, "Завершите работу с формулами в браузере. Экспортируйте важные данные библиотеки.",
                    keep, "Удалить", true);
                return;
            }
            const string trust = "Продолжайте, только если доверяете источнику. " +
                "Если установка запрещена, уточните, разрешено ли распаковать FormulaWeave-Portable и открыть index.html.";
            string target = "Версия " + package.Catalog.Version;
            if (installed == null)
            {
                Render(target, "Редактор формул для Word",
                    "В Word появится вкладка FormulaWeave. Чтобы работать без Word, откройте редактор через меню «Пуск».",
                    close, "Для надстройки нужны Word для Windows (64 бита) и Microsoft Edge WebView2 Runtime.",
                    trust + " Права администратора не нужны.", "Установить");
                ShowPublisher();
                return;
            }
            int direction = package.Catalog.Version.CompareTo(installed.Catalog.Version);
            string action = direction == 0 ? "Переустановить" : direction > 0 ? "Обновить" : "Вернуть версию";
            Render(target, direction < 0 ? "Вернуться к прежней версии?" : action + " FormulaWeave?",
                "Сейчас установлена версия " + installed.Catalog.Version + ". Программа заменит файлы редактора и надстройки.",
                close, "Перед заменой версии экспортируйте библиотеку и завершите работу в браузере.",
                trust + " " + keep, action, direction < 0);
            ShowPublisher();
        }

        internal void Progress(bool remove)
        {
            Proceed.Content = remove ? "Удаляем…" : "Устанавливаем…";
            Proceed.IsEnabled = Cancel.IsEnabled = false;
        }

        internal void Failure(Exception error, bool removing = false)
        {
            var refusal = error as Refusal;
            int code = refusal == null ? 5 : refusal.Code;
            if (Engine.Denied(error))
            {
                Render("", "Доступ запрещён", Engine.Explain(error), removing ? "Проверьте состояние установки" : "Без установки",
                    removing ? "Обратитесь к администратору, чтобы завершить удаление." :
                    "Если администратор разрешит, распакуйте доверенный архив FormulaWeave-Portable и откройте index.html в браузере.",
                    "", "Повторить");
                Proceed.IsDefault = Proceed.IsEnabled = false;
                Proceed.Visibility = Visibility.Collapsed;
                Cancel.IsDefault = true;
                return;
            }
            bool runtime = code == 4;
            Render("", code == 2 ? "Word ещё открыт" : "Не удалось продолжить", Engine.Explain(error),
                runtime ? "Можно работать без Word" : "Что можно сделать",
                runtime ? "Если это разрешено, распакуйте архив FormulaWeave-Portable и откройте index.html в браузере." :
                code == 2 ? "Если Word запущен в другом сеансе, завершите работу в нём." :
                "Устраните причину ошибки и повторите. При сомнениях сохраните копию файлов и обратитесь за помощью.",
                "Права администратора и изменение защиты Office не требуются.", "Повторить");
        }

        internal void Success(Package package, Installation installation, string warning)
        {
            if (package == null)
                Render("", "FormulaWeave удалена", "Файлы программы и регистрация надстройки отсутствуют.",
                    "Ваши данные сохранены", "Документы, профиль WebView2 и данные браузера остались на компьютере.",
                    warning, "Готово");
            else
            {
                bool disabled = installation != null && (installation.Load & 1) == 0;
                Render("Версия " + package.Catalog.Version, "FormulaWeave установлена",
                    disabled ? "Надстройка осталась отключённой. Проверьте её состояние в параметрах Word." :
                    "Откройте документ в Word. На вкладке FormulaWeave нажмите «Открыть редактор».",
                    "Чтобы работать в браузере", "Найдите FormulaWeave в меню «Пуск».",
                    String.IsNullOrEmpty(warning) ? "Удалить программу можно в разделе «Установленные приложения» Windows." : warning,
                    "Готово");
            }
            Cancel.Visibility = Visibility.Collapsed;
        }
    }

    internal sealed class Dialog
    {
        private readonly SetupView view = new SetupView();
        private readonly Window window;
        private readonly Engine engine;
        private readonly Package package;
        private readonly Action handoff;
        private int result = 1;
        private bool busy, done, needsCheck;

        internal Dialog(Engine engine, Package package, Action handoff)
        {
            this.engine = engine;
            this.package = package;
            this.handoff = handoff;
            Rect work = SystemParameters.WorkArea;
            window = new Window {
                Title = package == null ? "Удаление FormulaWeave" : "Установка FormulaWeave",
                WindowStartupLocation = WindowStartupLocation.CenterScreen, ResizeMode = ResizeMode.CanMinimize,
                SizeToContent = SizeToContent.Height, Content = view.Panel,
                Width = Math.Min(568, work.Width - 16), MaxHeight = work.Height - 16, ShowInTaskbar = true
            };
            window.Closing += delegate(object sender, CancelEventArgs args) { args.Cancel = busy; };
            view.Proceed.Click += delegate
            {
                if (done) window.Close();
                else if (needsCheck) Confirm();
                else Apply();
            };
        }

        private void FocusAction()
        {
            if (view.Cancel.IsDefault) view.Cancel.Focus();
            else view.Proceed.Focus();
        }

        private void Confirm()
        {
            try
            {
                var old = engine.Inspect();
                view.Intro(old, package);
                needsCheck = false;
                done = package == null && old == null;
                if (done) result = 0;
            }
            catch (Exception error) { needsCheck = true; view.Failure(error, package == null); }
            FocusAction();
        }

        private void Apply()
        {
            busy = true;
            view.Progress(package == null);
            window.Dispatcher.BeginInvoke(DispatcherPriority.Background, (Action)delegate
            {
                try
                {
                    if (handoff != null)
                    {
                        handoff();
                        result = 0;
                        busy = false;
                        window.Close();
                        return;
                    }
                    string warning = engine.Apply(package);
                    view.Success(package, package == null ? null : engine.Inspect(), warning);
                    result = warning.Length == 0 ? 0 : 7;
                    done = true;
                }
                catch (Exception error)
                {
                    view.Failure(error, package == null);
                    var refusal = error as Refusal;
                    result = refusal == null ? 5 : refusal.Code;
                    needsCheck = result == 3 || result == 6;
                }
                finally { busy = false; }
                FocusAction();
            });
        }

        internal int Show(bool confirmed)
        {
            Confirm();
            if (confirmed && !needsCheck && !done) view.Progress(true);
            window.ContentRendered += delegate
            {
                if (confirmed && !needsCheck && !done) Apply();
                else FocusAction();
            };
            window.ShowDialog();
            return result;
        }
    }
}
