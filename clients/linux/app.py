#!/usr/bin/python3
"""GTK desktop host. No JavaScript injection, command bridge or local HTTP server."""
import os
from pathlib import Path
import tempfile
import unicodedata

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
gi.require_version("AyatanaAppIndicator3", "0.1")
gi.require_version("Notify", "0.7")
from gi.repository import AyatanaAppIndicator3 as Indicator, Gio, GLib, Gtk, Notify, WebKit2

ORIGIN = "@@ORIGIN@@"
NAME = "EzChatPulse"
APP_ID = "org.ezchatpulse.Client"
ICON = str(Path(__file__).with_name("icon.png").resolve())
AUTOSTART = Path(GLib.get_user_config_dir(), "autostart", APP_ID + ".desktop")


def trusted(uri):
    return bool(uri) and (uri == ORIGIN + "/" or uri.startswith((ORIGIN + "/?", ORIGIN + "/#")))


def suggested_name(value):
    name = (value or "").replace("\\", "/").split("/")[-1]
    name = "".join(c for c in name if unicodedata.category(c) not in ("Cc", "Cf"))
    return name.strip(" .") or "download"


def set_startup(enabled):
    if not enabled:
        AUTOSTART.unlink(missing_ok=True)
        return
    AUTOSTART.parent.mkdir(parents=True, exist_ok=True)
    path = str(Path(__file__).resolve())
    # Desktop Entry Exec has its own quoting rules. No command shell is involved.
    path = "".join("\\" + c if c in '\\`"$' else c for c in path).replace("%", "%%")
    entry = GLib.KeyFile()
    entry.set_string("Desktop Entry", "Type", "Application")
    entry.set_string("Desktop Entry", "Name", NAME)
    entry.set_string("Desktop Entry", "Exec", f'/usr/bin/python3 -I "{path}" --background')
    with tempfile.NamedTemporaryFile("w", dir=AUTOSTART.parent, delete=False) as file:
        file.write(entry.to_data()[0])
    os.replace(file.name, AUTOSTART)


class Desktop(Gtk.Application):
    def __init__(self):
        super().__init__(application_id=APP_ID, flags=Gio.ApplicationFlags.HANDLES_COMMAND_LINE)
        self.window = None
        self.has_tray = False
        self.start_hidden = False
        self.alerts = {}
        self.startup_items = []

    def do_command_line(self, command):
        background = "--background" in command.get_arguments()[1:]
        if self.window is None:
            self.build()
            if background:
                # The indicator host announces itself asynchronously on D-Bus.
                self.window.iconify()
                self.start_hidden = True
        if not background:
            self.restore()
        return 0

    def restore(self, *_):
        self.start_hidden = False
        self.window.show()
        self.window.deiconify()
        self.window.present()
        self.web.grab_focus()

    def close_window(self, *_):
        if self.has_tray:
            self.window.hide()
        else:
            # Desktops without an indicator host must retain a way back in.
            self.quit()
        return True

    def tray_changed(self, available):
        self.has_tray = available
        if available and self.start_hidden:
            self.window.hide()
        self.start_hidden = False
        if not available and not self.window.get_visible():
            self.window.show()
            self.window.iconify()

    def menu(self, tray=False):
        menu = Gtk.Menu()

        def action(label, callback):
            item = Gtk.MenuItem.new_with_label(label)
            item.connect("activate", callback)
            menu.append(item)

        if tray:
            action("Open", self.restore)
        action("Reload", self.reload)
        start = Gtk.CheckMenuItem.new_with_label("Start at sign-in")
        start.set_active(AUTOSTART.is_file())
        self.startup_items.append(start)
        start.connect("toggled", self.toggle_startup)
        menu.append(start)
        menu.append(Gtk.SeparatorMenuItem())
        action("Quit", lambda *_: self.quit())
        menu.show_all()
        return menu

    def toggle_startup(self, item):
        if item.get_active() == AUTOSTART.is_file():
            return
        try:
            set_startup(item.get_active())
        except OSError:
            self.message("Could not change startup settings.")
        for check in self.startup_items:
            check.set_active(AUTOSTART.is_file())

    def build(self):
        Notify.init(NAME)
        self.window = Gtk.ApplicationWindow(application=self, title=NAME)
        self.window.set_default_size(1080, 760)
        self.window.set_icon_from_file(ICON)
        self.window.connect("delete-event", self.close_window)
        header = Gtk.HeaderBar(title=NAME, subtitle=ORIGIN, show_close_button=True)
        button = Gtk.MenuButton(tooltip_text="Application menu")
        button.set_image(Gtk.Image.new_from_icon_name("open-menu-symbolic", Gtk.IconSize.BUTTON))
        button.set_popup(self.menu())
        header.pack_end(button)
        self.window.set_titlebar(header)

        self.indicator = Indicator.Indicator.new(APP_ID, ICON, Indicator.IndicatorCategory.COMMUNICATIONS)
        self.indicator.set_menu(self.menu(tray=True))
        self.indicator.set_status(Indicator.IndicatorStatus.ACTIVE)
        Gio.bus_watch_name(Gio.BusType.SESSION, "org.kde.StatusNotifierWatcher", Gio.BusNameWatcherFlags.NONE,
                           lambda *_: self.tray_changed(True), lambda *_: self.tray_changed(False))

        profile = Path(GLib.get_user_data_dir(), APP_ID)
        profile.mkdir(mode=0o700, parents=True, exist_ok=True)
        data = WebKit2.WebsiteDataManager(base_data_directory=str(profile),
            base_cache_directory=str(Path(GLib.get_user_cache_dir(), APP_ID)))
        data.set_persistent_credential_storage_enabled(False)
        data.set_tls_errors_policy(WebKit2.TLSErrorsPolicy.FAIL)
        context = WebKit2.WebContext.new_with_website_data_manager(data)
        context.set_sandbox_enabled(True)
        context.get_cookie_manager().set_accept_policy(WebKit2.CookieAcceptPolicy.NEVER)
        context.connect("download-started", self.download)
        context.connect("initialize-notification-permissions", self.notification_permissions)
        self.web = WebKit2.WebView.new_with_context(context)
        settings = self.web.get_settings()
        settings.set_user_agent_with_application_details("EzChatPulseDesktop", "1")
        settings.set_enable_developer_extras(False)
        settings.set_javascript_can_open_windows_automatically(False)
        settings.set_allow_file_access_from_file_urls(False)
        settings.set_allow_universal_access_from_file_urls(False)
        self.web.connect("decide-policy", self.policy)
        self.web.connect("permission-request", self.permission)
        self.web.connect("show-notification", self.notify_user)
        self.web.connect("context-menu", lambda *_: True)
        self.web.connect("load-failed", self.failed)
        self.web.connect("load-failed-with-tls-errors", self.failed)
        self.web.connect("web-process-terminated", self.failed)
        self.stack = Gtk.Stack()
        self.stack.add_named(self.web, "chat")
        error = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER)
        error.add(Gtk.Label(label=f"Could not open {ORIGIN}.\nCheck the connection and certificate."))
        retry = Gtk.Button.new_with_label("Retry")
        retry.connect("clicked", self.reload)
        error.add(retry)
        self.stack.add_named(error, "error")
        self.window.add(self.stack)
        self.window.show_all()
        self.reload()

    def reload(self, *_):
        self.stack.set_visible_child_name("chat")
        self.web.load_uri(ORIGIN + "/")

    def failed(self, _web, *args):
        error = args[-1]
        if isinstance(error, GLib.Error) and (
            error.matches(WebKit2.network_error_quark(), WebKit2.NetworkError.CANCELLED)
            or error.matches(WebKit2.policy_error_quark(), WebKit2.PolicyError.FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE)
        ):
            return True
        self.stack.set_visible_child_name("error")
        return True

    def policy(self, _web, decision, kind):
        if kind == WebKit2.PolicyDecisionType.RESPONSE:
            response = decision.get_response()
            # Also check the final response after any server-side redirects.
            if decision.is_main_frame_main_resource() and (
                not trusted(response.get_uri()) or response.get_status_code() >= 400
            ):
                decision.ignore()
                self.stack.set_visible_child_name("error")
                return True
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        if kind == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
            if trusted(uri):
                decision.use()
                return True
            if uri and uri.startswith("blob:" + ORIGIN + "/"):
                decision.download()
                return True
        decision.ignore()
        return True

    def download(self, _context, download):
        if not trusted(self.web.get_uri()) or not download.get_request().get_uri().startswith("blob:" + ORIGIN + "/"):
            download.cancel()
            return
        download.connect("decide-destination", self.save)

    def save(self, download, suggested):
        chooser = Gtk.FileChooserNative.new("Save attachment", self.window, Gtk.FileChooserAction.SAVE, "Save", "Cancel")
        chooser.set_current_name(suggested_name(suggested))
        chooser.set_do_overwrite_confirmation(True)
        if chooser.run() == Gtk.ResponseType.ACCEPT and chooser.get_filename():
            download.set_allow_overwrite(True)
            download.set_destination(Path(chooser.get_filename()).as_uri())
        else:
            download.cancel()
        chooser.destroy()
        return True

    def message(self, text):
        dialog = Gtk.MessageDialog(transient_for=self.window, modal=True, text=text,
            buttons=Gtk.ButtonsType.OK)
        dialog.run()
        dialog.destroy()

    def notification_permissions(self, context):
        # Consent still comes from Settings → Notifications. Grant the browser
        # API only to this origin, including after relaunch with the tray hidden.
        context.initialize_notification_permissions([WebKit2.SecurityOrigin.new_for_uri(ORIGIN)], [])

    def permission(self, web, request):
        if isinstance(request, WebKit2.NotificationPermissionRequest) and trusted(web.get_uri()):
            request.allow()
        else:
            request.deny()
        return True

    def notify_user(self, web, notice):
        if not trusted(web.get_uri()):
            return True
        note = Notify.Notification.new(notice.get_title()[:100], GLib.markup_escape_text(notice.get_body()[:500]), ICON)
        if (notice.get_tag() or "").endswith("-silent"):
            note.set_hint("suppress-sound", GLib.Variant("b", True))

        def clicked(*_):
            self.restore()
            notice.clicked()
            notice.close()

        def close(*_):
            if self.alerts.pop(notice.get_id(), None):
                try:
                    note.close()
                except GLib.Error:
                    pass
                notice.close()

        self.alerts[notice.get_id()] = note
        note.add_action("default", "Open", clicked, None)
        note.connect("closed", close)
        notice.connect("closed", close)
        try:
            note.show()
        except GLib.Error:
            close()
        return True


if __name__ == "__main__":
    import sys

    GLib.set_application_name(NAME)
    GLib.set_prgname(NAME)
    sys.exit(Desktop().run(sys.argv))
