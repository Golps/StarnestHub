#!/usr/bin/env python3
"""Turn a newly written card into a hub: install the latest Starnest and show the progress.

The card holds no Starnest code. It always gets the newest release from GitHub,
however long ago the image was made.
"""
import html
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

INSTALLER = "https://raw.githubusercontent.com/Golps/StarnestHub/main/install"
RECEIPT = Path("/var/lib/starnest-installer/install.json")
CERTIFICATE = Path("/usr/local/share/starnest/portal.crt")
ISSUE = Path("/etc/issue.d/starnest.issue")
UNIT = "starnest-first-start.service"

WAITING = ("Waiting for the internet", "Check that your hub’s network cable or Wi-Fi is connected to your home network.")
INSTALLING = ("Setting up your hub", "This usually takes 10 to 20 minutes. Leave the hub plugged in. This page continues by itself.")
RETRYING = ("Trying again", "A step didn’t finish. The hub tries again by itself in a few minutes. Leave it plugged in.")

PAGE = """<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5">
<title>Starnest</title>
<meta name="theme-color" content="#0d0f11">
<style>
:root{{color-scheme:dark;background:#0d0f11;color:#f4f6f6;font:17px/1.55 system-ui,sans-serif}}
main{{box-sizing:border-box;width:min(100%,540px);margin:clamp(20px,18vh,200px) auto;padding:0 24px}}
h1{{font-size:clamp(28px,6vw,36px);line-height:1.15;margin:0}}
p{{color:#acb1b7}}
code{{display:block;overflow-wrap:anywhere;padding:12px 14px;border-radius:9px;background:#171a1d;color:#acb1b7;font-size:14px}}
</style>
</head><body><main><h1>{title}</h1><p>{text}</p>{detail}</main></body></html>
"""


class Progress:
    """The state behind http://starnest.local until the portal takes over."""

    def __init__(self):
        self.show(WAITING)

    def show(self, state, detail=""):
        print(state[0] + (": " + detail if detail else ""), flush=True)
        title, text = map(html.escape, state)
        self.page = PAGE.format(title=title, text=text, detail=f"<code>{html.escape(detail)}</code>" if detail else "").encode()

    def handler(self):
        progress = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 10

            def do_GET(self):
                if self.path != "/":
                    self.send_response(302)
                    self.send_header("Location", "/")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(progress.page)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(progress.page)

            def log_message(self, *args):
                pass

        return Handler


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def server_bind(self):
        # Phones may find the new hub over IPv6 first.
        if self.address_family == socket.AF_INET6:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


class Server6(Server):
    address_family = socket.AF_INET6


def serve(progress):
    """Show the progress if possible. The installation matters more than the page."""
    for kind, address in ((Server6, "::"), (Server, "0.0.0.0")):
        try:
            server = kind((address, 80), progress.handler())
        except OSError as error:
            print("Progress page:", error, flush=True)
            continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server
    return None


def quiet(*args, timeout=None):
    try:
        return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=timeout).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def installed():
    try:
        return json.loads(RECEIPT.read_text())["phase"] == "complete"
    except (OSError, ValueError, KeyError):
        return False


def wait_for_clock():
    # Package signatures and certificates look invalid while the clock is behind.
    for _ in range(45):
        if quiet("timedatectl", "show", "--property=NTPSynchronized", "--value") == "yes":
            return
        time.sleep(2)


def attempt(progress, local):
    """Run the installer once. Return the last line it printed if it failed."""
    with tempfile.TemporaryDirectory() as work:
        script = local or Path(work) / "install"
        while not local and subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
                                            "--proto-redir", "=https", "--max-time", "60", "-o", script, INSTALLER]).returncode:
            progress.show(WAITING)
            time.sleep(10)
        progress.show(INSTALLING)
        # A power cut can leave a package half installed.
        subprocess.run(["dpkg", "--configure", "-a"], env={**os.environ, "DEBIAN_FRONTEND": "noninteractive"})
        last = ""
        with subprocess.Popen(["sh", script], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, errors="replace") as process:
            for line in process.stdout:
                print(line, end="", flush=True)
                last = line.strip() or last
        return "" if process.returncode == 0 and installed() else last or "The installer stopped."


def finish():
    fingerprint = quiet("openssl", "x509", "-in", str(CERTIFICATE), "-noout", "-fingerprint", "-sha256").partition("=")[2]
    ISSUE.parent.mkdir(exist_ok=True)
    ISSUE.write_text(f"Starnest is ready. Open http://starnest.local on your home network.\nCertificate SHA-256: {fingerprint}\n\n")
    subprocess.run(["systemctl", "disable", UNIT])


def main():
    local = Path(sys.argv[1]) if sys.argv[1:] else None
    if not installed():
        progress = Progress()
        server = serve(progress)
        # Names, Wi-Fi and accounts chosen in Raspberry Pi Imager come first.
        quiet("cloud-init", "status", "--wait", timeout=600)
        wait_for_clock()
        delay = 30
        while problem := attempt(progress, local):
            progress.show(RETRYING, problem)
            time.sleep(delay)
            delay = min(delay * 2, 600)
        if server:
            server.shutdown()
            server.server_close()
    finish()


if __name__ == "__main__":
    main()
