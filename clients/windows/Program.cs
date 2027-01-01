using System;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using static EzChatPulse.Navigation;

namespace EzChatPulse
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            const string id = @"Local\org.ezchatpulse.Client";
            using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, id + ".Activate"))
            using (var instance = new Mutex(true, id, out bool first))
            {
                if (!first) { activate.Set(); return; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var window = new ChatWindow(args.Length == 1 && args[0] == "--background"))
                {
                    // Create the handle on the UI thread, before registering the second-launch callback.
                    _ = window.Handle;
                    var listener = ThreadPool.RegisterWaitForSingleObject(activate, (_, __) =>
                    {
                        try { window.BeginInvoke(new Action(window.Restore)); }
                        catch (InvalidOperationException) { /* shutting down */ }
                    }, null, Timeout.Infinite, false);
                    try { Application.Run(window); }
                    finally { listener.Unregister(null); }
                }
            }
        }
    }

    internal sealed class ChatWindow : Form
    {
        private const string NameInTray = "EzChatPulse";
        private const string WindowTitle = NameInTray + " - " + Client.Origin;
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private static readonly string Startup = "\"" + Application.ExecutablePath + "\" --background";
        private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
        private readonly NotifyIcon tray;
        private readonly Button retry = new Button { Dock = DockStyle.Fill, Visible = false };
        private bool quitting;
        private bool startHidden;

        internal ChatWindow(bool background)
        {
            startHidden = background;
            Text = WindowTitle;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Size = new Size(1080, 760);
            MinimumSize = new Size(390, 540);
            StartPosition = FormStartPosition.CenterScreen;
            Controls.Add(web);
            Controls.Add(retry);
            retry.Click += (_, __) => LoadHome();

            var menu = new ContextMenuStrip();
            menu.Items.Add("Open", null, (_, __) => Restore());
            menu.Items.Add("Reload", null, (_, __) => { Restore(); LoadHome(); });
            var startup = new ToolStripMenuItem("Start at sign-in");
            menu.Opening += (_, __) =>
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
                    startup.Checked = (key?.GetValue(NameInTray) as string) == Startup;
            };
            startup.Click += (_, __) =>
            {
                try
                {
                    using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
                    {
                        if (startup.Checked) key.DeleteValue(NameInTray, false);
                        else key.SetValue(NameInTray, Startup, RegistryValueKind.String);
                    }
                }
                catch (Exception) { MessageBox.Show(this, "Could not change startup settings.", Text); }
            };
            menu.Items.Add(startup);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit", null, (_, __) => { quitting = true; Close(); });
            tray = new NotifyIcon { Text = NameInTray, Icon = Icon, ContextMenuStrip = menu, Visible = true };
            tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) Restore(); };
            FormClosing += (_, e) =>
            {
                if (!quitting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
            };
            FormClosed += (_, __) => { tray.Dispose(); menu.Dispose(); };
            Shown += async (_, __) =>
            {
                if (startHidden) Hide();
                try
                {
                    var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        NameInTray, "WebView2");
                    var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                    await web.EnsureCoreWebView2Async(environment);
                    Configure(web.CoreWebView2);
                    LoadHome();
                }
                catch (Exception)
                {
                    MessageBox.Show("Install or update Microsoft Edge WebView2 Runtime, then reopen EzChatPulse.", Text);
                    quitting = true;
                    Close();
                }
            };
        }

        internal void Restore()
        {
            startHidden = false;
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            web.Focus();
        }

        private void LoadHome()
        {
            Text = WindowTitle;
            retry.Visible = false;
            web.Visible = true;
            web.CoreWebView2?.Navigate(Client.Origin + "/");
        }

        private void ShowError()
        {
            Text = NameInTray + " - Connection failed";
            web.Visible = false;
            retry.Text = "Could not open " + Client.Origin + ". Check the connection and certificate. Click to retry.";
            retry.Visible = true;
        }

        private void Configure(CoreWebView2 core)
        {
            core.Settings.UserAgent += " EzChatPulseDesktop/1";
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            // This profile needs only bearer auth. In particular an upload by
            // an admin must not leave the browser-only admin cookie behind.
            core.CookieManager.DeleteAllCookies();
            core.WebResourceResponseReceived += (_, e) =>
            {
                if (e.Response.Headers.Contains("Set-Cookie")) core.CookieManager.DeleteAllCookies();
            };
            core.NavigationStarting += (_, e) => e.Cancel = !Trusted(e.Uri);
            core.FrameNavigationStarting += (_, e) => e.Cancel = true;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
            core.ServerCertificateErrorDetected += (_, e) =>
            {
                e.Action = CoreWebView2ServerCertificateErrorAction.Cancel;
                if (Trusted(e.RequestUri)) ShowError();
            };
            core.PermissionRequested += (_, e) =>
            {
                bool granted = e.PermissionKind == CoreWebView2PermissionKind.Notifications && Trusted(e.Uri) && e.IsUserInitiated;
                e.SavesInProfile = granted;
                e.State = granted ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
            };
            // WebView2 displays native notifications. Only allow the trusted top-level
            // page to bring its own window forward when the user clicks one.
            core.NotificationReceived += (_, e) => { if (!Trusted(e.SenderOrigin)) e.Handled = true; };
            core.WebMessageReceived += (_, e) =>
            {
                if (Trusted(e.Source) && e.WebMessageAsJson == "\"ezchatpulse:activate\"") Restore();
            };
            core.DownloadStarting += SaveDownload;
            core.NavigationCompleted += (_, e) =>
            {
                if ((!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) ||
                    e.HttpStatusCode >= 400) ShowError();
            };
        }

        private void SaveDownload(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            e.Handled = true;
            e.Cancel = true;
            if (!Attachment(web.Source?.AbsoluteUri, e.DownloadOperation.Uri)) return;
            var deferral = e.GetDeferral();
            BeginInvoke(new Action(() =>
            {
                try
                {
                    using (var dialog = new SaveFileDialog { FileName = SuggestedName(e.ResultFilePath),
                        RestoreDirectory = true, OverwritePrompt = true, AddExtension = false })
                    {
                        if (dialog.ShowDialog(this) != DialogResult.OK) return;
                        e.ResultFilePath = dialog.FileName;
                        e.Cancel = false;
                    }
                }
                finally { deferral.Complete(); }
            }));
        }
    }
}
