"""Exercise the unpacked GTK client against a loopback-only HTTPS fixture.
Run under a fresh dbus-run-session and Xvfb, never a user's desktop session.
"""
import http.server
import importlib.util
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import traceback
from unittest.mock import Mock

temp = tempfile.TemporaryDirectory()
home = Path(temp.name)
os.environ.update(HOME=str(home), XDG_CONFIG_HOME=str(home / "config"),
                  XDG_DATA_HOME=str(home / "data"), XDG_CACHE_HOME=str(home / "cache"))
dist = Path(__file__).resolve().parents[1] / "dist"
base = dist / ("EzChatPulse-" + os.environ["CLIENT_VERSION"] + "-linux")
usr = home / "archive/usr"
with tarfile.open(str(base) + ".tar.gz") as archive:
    for member in archive:
        assert member.uid == member.gid == 0
        assert member.mode == (0o755 if member.isdir() or member.name == "usr/bin/ezchatpulse" else 0o644)
    archive.extractall(usr.parent, filter="data")
subprocess.run(["dpkg-deb", "-x", str(base) + "-all.deb", home / "debian"], check=True)
subprocess.run(["diff", "-r", usr, home / "debian/usr"], check=True)
spec = importlib.util.spec_from_file_location("desktop", usr / "lib/ezchatpulse/app.py")
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)
from gi.repository import Gio, GLib

assert client.ORIGIN == os.environ["CLIENT_ORIGIN"]
assert client.trusted(client.ORIGIN + "/?open=42")
for uri in [client.ORIGIN + ".invalid/", client.ORIGIN + "@other.invalid/", client.ORIGIN + "//",
            client.ORIGIN + "/admin", client.ORIGIN + "/reset", "blob:" + client.ORIGIN + "/test",
            "javascript:void(0)", "file:///test", None]:
    assert not client.trusted(uri)
assert client.suggested_name("../../dir\\test\u202e.txt") == "test.txt"
assert client.suggested_name("..") == "download"
redirected = Mock()
redirected.get_response.return_value.get_uri.return_value = client.ORIGIN + "/admin"
redirected.get_response.return_value.get_status_code.return_value = 200
redirected.is_main_frame_main_resource.return_value = True
host = Mock()
assert client.Desktop.policy(host, None, redirected, client.WebKit2.PolicyDecisionType.RESPONSE)
redirected.ignore.assert_called_once()
host.stack.set_visible_child_name.assert_called_once_with("error")
client.set_startup(True)
assert "--background" in client.AUTOSTART.read_text()
client.set_startup(False)
assert not client.AUTOSTART.exists()


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/" and not self.server.unavailable:
            self.server.unavailable = True
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"""<title>fixture</title><script>
        if (navigator.userAgent.includes("EzChatPulseDesktop/1")) {
            const notice = new Notification("Local", {body: "<test>", tag: "chat-1-silent"});
            notice.onclick = () => document.title = "clicked";
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob(["attachment"]));
            link.download = "demo.txt";
            link.click();
        }
        </script>""")


key, cert = home / "key.pem", home / "cert.pem"
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                "-keyout", key, "-out", cert], check=True, stderr=subprocess.DEVNULL)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
server.unavailable = False
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(cert, key)
server.socket = context.wrap_socket(server.socket, server_side=True)
threading.Thread(target=server.serve_forever, daemon=True).start()
client.ORIGIN = f"https://127.0.0.1:{server.server_port}"
# No OS notification service or human file picker is required in CI.
client.Notify = Mock()
note = client.Notify.Notification.new.return_value


class Smoke(client.Desktop):
    rejected = False
    retried = False
    downloaded = False
    second = None
    passed = False

    def build(self):
        super().build()
        assert self.window.get_titlebar().get_subtitle() == client.ORIGIN
        self.web.connect("notify::title", self.title_changed)
        GLib.timeout_add_seconds(25, self.timeout)

    def failed(self, web, *args):
        super().failed(web, *args)
        if not self.rejected and isinstance(args[-1], Gio.TlsCertificateFlags) and args[0] == client.ORIGIN + "/":
            self.rejected = self.stack.get_visible_child_name() == "error"
            # Only this test process trusts this freshly generated fixture.
            web.get_context().allow_tls_certificate_for_host(args[1], "127.0.0.1")
            GLib.idle_add(self.reload)
        return True

    def policy(self, web, decision, kind):
        handled = super().policy(web, decision, kind)
        if kind == client.WebKit2.PolicyDecisionType.RESPONSE and decision.get_response().get_status_code() == 503:
            assert handled and not self.retried and self.stack.get_visible_child_name() == "error"
            self.retried = True
            GLib.idle_add(self.reload)
        return handled

    def save(self, download, suggested):
        self.downloaded = suggested == "demo.txt"
        download.cancel()
        self.finish_if_ready()
        return True

    def notify_user(self, web, notice):
        handled = super().notify_user(web, notice)
        assert client.Notify.Notification.new.call_args.args[:2] == ("Local", "&lt;test&gt;")
        assert note.set_hint.call_args.args[0] == "suppress-sound"
        self.window.hide()
        GLib.idle_add(note.add_action.call_args.args[2])
        return handled

    def title_changed(self, *_):
        self.finish_if_ready()

    def finish_if_ready(self):
        if self.second or not self.downloaded or self.web.get_title() != "clicked":
            return
        assert self.rejected and self.retried and self.web.get_context().get_sandbox_enabled()
        assert self.window.get_visible()
        self.tray_changed(True)
        assert self.close_window() and not self.window.get_visible()
        self.tray_changed(False)
        assert self.window.get_visible(), "tray disappearance must not strand the application"
        self.tray_changed(True)
        self.close_window()
        self.second = subprocess.Popen([usr / "bin/ezchatpulse"])
        GLib.child_watch_add(self.second.pid, self.handoff)

    def handoff(self, _pid, status):
        self.passed = status == 0 and self.window.get_visible()
        self.quit()

    def timeout(self):
        print("GTK timeout:", self.stack.get_visible_child_name(), self.web.get_title(),
              "rejected:", self.rejected, "downloaded:", self.downloaded, file=sys.stderr)
        self.quit()


app = Smoke()


def fail(*exc):
    traceback.print_exception(*exc)
    app.quit()


sys.excepthook = fail
app.run([sys.argv[0], "--background"])
server.shutdown()
assert app.passed, "GTK smoke test failed"
print("Verified GTK TLS, HTTP retry, sandbox, attachment, notification click and second launch")
