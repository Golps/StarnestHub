"""Exercise the real portal UI with synthetic integrations and save unmodified screenshots.

Run with Node 22+, openssl, Python 3.11+, Playwright and Chrome or Chromium.
Install Playwright's WebKit browser and set STARNEST_WEBKIT=1 for the second engine.
Use STARNEST_PHOTOS to reuse a directory of original SHA-256-verified product images.
"""
import json
import os
from pathlib import Path
import shutil
from contextlib import contextmanager
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

DESKTOP = (1320, 860)
DUO = [(382, 580), (594, 368), (669, 867), (951, 585), (385, 571)]
SIZES = [DESKTOP, (320, 568), (390, 844), *DUO]


@contextmanager
def fixture(directory, engine):
    with subprocess.Popen(
        ["node", str(Path(__file__).with_name("fixture.mjs")), str(directory), engine],
        stdout=subprocess.PIPE, text=True,
    ) as process:
        try:
            origin = process.stdout.readline().strip()
            if not origin.startswith(("https://starnest.local:", "https://localhost:")):
                raise RuntimeError("The local portal fixture failed to start")
            yield origin
        finally:
            process.terminate()


@contextmanager
def page_for(browser, origin, scenario, size=DESKTOP):
    # Only this throwaway TLS server is trusted. Prevent external navigation,
    # including accidental requests to Google Cloud or a real local hub.
    context = browser.new_context(
        ignore_https_errors=True, locale="en-US", timezone_id="America/Phoenix",
        viewport=dict(zip(("width", "height"), size)), has_touch=size != DESKTOP,
        is_mobile=size != DESKTOP, service_workers="block",
    )
    errors = []

    def gate(route):
        url = route.request.url
        # WebKit also routes in-memory blob URLs while it renders local assets.
        if url.startswith((origin + "/", "blob:", "data:image/png;base64,", "data:image/jpeg;base64,")):
            route.continue_()
        else:
            errors.append(f"Non-fixture request to {urlsplit(url).scheme}://{urlsplit(url).hostname}")
            route.abort()

    def check(response):
        path = urlsplit(response.url).path
        if response.status >= 400 and not (response.status == 401 and path in ("/api/settings", "/api/status")):
            errors.append(f"{response.status} {path}")

    context.route("**/*", gate)
    page = context.new_page()
    page.set_default_timeout(9000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", check)
    page.on("dialog", lambda dialog: dialog.accept())
    try:
        page.goto(f"{origin}/?case={scenario}")
        page.locator("#repeatPassword" if scenario == "fresh" else "#dashboard").wait_for()
        yield page
        assert not errors, errors
    except Exception:
        # Keep diagnostics free of form values, URLs, and credential data.
        print(scenario, "errors:", errors, "visible sections:",
              page.locator("section:visible,dialog:visible").evaluate_all("els => els.map(x => x.id)"))
        raise
    finally:
        context.close()


def check_layout(page, active):
    page.locator(active).wait_for()
    page.evaluate("document.fonts.ready.then(() => true)")
    overflow = page.evaluate("""() => {
      const root = document.documentElement;
      const errors = [];
      if (root.scrollWidth > innerWidth + 1) errors.push('document ' + root.scrollWidth + ' > ' + innerWidth);
      for (const el of document.querySelectorAll('dialog[open], button, a[href], input:not([type=hidden]), select')) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2 || getComputedStyle(el).visibility === 'hidden') continue;
        if (rect.left < -2 || rect.right > innerWidth + 2)
          errors.push(el.id || el.getAttribute('name') || el.tagName);
      }
      return errors;
    }""")
    assert not overflow, (active, page.viewport_size, overflow)


def rotate(page, active):
    initial = page.viewport_size
    for width, height in SIZES:
        page.set_viewport_size({"width":width, "height":height})
        check_layout(page, active)
    page.set_viewport_size(initial)


def capture(page, directory, name, active, photos=0):
    check_layout(page, active)
    assert page.evaluate("""() => [...document.fonts].some(
        face => /Allo/i.test(face.family) && face.status === 'loaded')"""), "Allo did not load"
    if photos:
        pictures = page.locator(active + " img[src^='/devices/']:visible")
        expect(pictures).to_have_count(photos)
        paths = pictures.evaluate_all("""async images => Promise.all(images.map(async image => {
          await image.decode();
          return image.naturalWidth > 0 && new URL(image.src).pathname;
        }))""")
        assert all(paths) and len(set(paths)) == photos and "/devices/accessory.svg" not in paths, paths
    if directory:
        page.evaluate("window.scrollTo(0,0)")
        viewport = page.viewport_size
        if name == "dashboard-mobile":
            # A full-page screenshot otherwise pins the bottom navigation
            # partway down the page, over the first product.
            page.set_viewport_size(dict(viewport, height=page.evaluate("document.documentElement.scrollHeight")))
            check_layout(page, active)
        try:
            page.screenshot(path=directory / (name + ".png"), full_page=not page.locator("dialog[open]").count(),
                            animations="disabled", caret="hide")
        finally:
            if page.viewport_size != viewport:
                page.set_viewport_size(viewport)
        print("Captured", name, flush=True)


def overview(browser, origin, directory):
    for size in [DESKTOP, DUO[0]]:
        with page_for(browser, origin, "sdm", size) as page:
            expect(page.locator("#recordingsButton")).to_be_hidden()
            capture(page, directory, "dashboard" if size == DESKTOP else "dashboard-mobile", "#devices", 3)
            rotate(page, "#dashboard")
            page.locator("#refresh").click()
            expect(page.locator("#devices")).to_contain_text("Front entry")
            page.locator("#pairButton").click()
            expect(page.locator("#pairing")).to_contain_text("123-45-678")
            page.locator("#pairButton").click()
            expect(page.locator("#pairing")).to_be_hidden()
    with page_for(browser, origin, "down", DUO[-1]) as page:
        check_layout(page, "#dashboard")
        expect(page.locator("#devices")).to_contain_text("Garden")
        expect(page.locator("#bridgeIssue")).to_be_visible()


def recover(browser, origin, directory):
    for size in [DESKTOP, DUO[-1]]:
        with page_for(browser, origin, "expired", size) as page:
            expect(page.locator("#bridgeState")).to_have_text("Google sign-in needed")
            rotate(page, "#dashboard")
            page.locator("#settingsButton").click()
            expect(page.locator("#hubVersion")).to_contain_text("Starnest ")
            page.locator("#checkUpdates").click()
            expect(page.locator("#installUpdate")).to_be_visible()
            # The certificate steps for this device are already open.
            expect(page.locator("#settings .hubsteps details[open]")).to_have_count(1)
            for closed in page.locator("#settings details:not([open])").element_handles():
                closed.query_selector("summary").click()
            rotate(page, "#settings")


def update(browser, origin, directory):
    """Follow an update from the button to its end, through the time the hub doesn't answer."""
    for size, end in [(DESKTOP, "done"), (DUO[0], "failed")]:
        with page_for(browser, origin, "sdm", size) as page:
            earlier = {"state": "failed", "step": None, "version": "1.2.0", "elapsed": 9000, "reported": 1}
            now = {"reply": earlier}
            page.route("**/api/update-progress", lambda route: route.fulfill(json=now["reply"]) if now["reply"] else route.abort())
            title, step = page.locator("#updateTitle"), page.locator("#updateSteps [aria-current=step]")
            page.locator("#settingsButton").click()
            page.locator("#checkUpdates").click()
            page.locator("#installUpdate").click()
            # The result of an earlier update must not end this one.
            expect(title).to_have_text("Starting the update")
            page.wait_for_timeout(2500)
            expect(title).to_have_text("Starting the update")
            for name, heading in [("download", "Downloading"), ("install", "Installing"), ("restart", "Restarting")]:
                now["reply"] = {"state": "working", "step": name, "version": "1.2.0", "elapsed": 130, "reported": 2}
                expect(title).to_contain_text(heading)
                expect(step).to_have_count(1)
                expect(page.locator("#navigation")).to_be_hidden()
                capture(page, directory, f"update-{name}" + ("" if size == DESKTOP else "-mobile"), "#updateProgress")
            rotate(page, "#updateProgress")
            now["reply"] = None
            expect(page.locator("#updateText")).to_contain_text("expected while it restarts")
            now["reply"] = {"state": end, "step": None, "version": "1.2.0", "elapsed": 200, "reported": 3}
            expect(title).to_have_text("Starnest 1.2.0 is installed" if end == "done" else "The update wasn’t installed")
            capture(page, directory, f"update-{end}", "#updateProgress")
            page.locator("#updateContinue").click()
            page.locator("#dashboard").wait_for()
            # A page opened during an update shows it instead of a connection error.
            now["reply"] = {"state": "working", "step": "install", "version": "1.2.0", "elapsed": 5, "reported": 4}
            page.reload()
            expect(title).to_contain_text("Installing")


def models(browser, origin, directory):
    with page_for(browser, origin, "models", DUO[0]) as page:
        page.get_by_role("button", name="Choose model for Front entry").click()
        rotate(page, "#photoSelection")
        page.set_viewport_size(dict(zip(("width", "height"), DUO[2])))
        capture(page, directory, "model-selection", "#photoSelection", 4)
        page.set_viewport_size(dict(zip(("width", "height"), DUO[0])))
        choice = page.locator("#photoSelection input[value=doorbell-wired-2]")
        choice.check()
        page.get_by_role("button", name="Save model").click()
        photo = page.locator("#devices img[src='/devices/doorbell-wired-2.svg']")
        expect(photo).to_be_visible()
        page.reload()
        expect(photo).to_be_visible()
        page.get_by_role("button", name="Change model for Front entry").click()
        page.locator('#photoSelection input[value=""]').check()
        page.get_by_role("button", name="Save model").click()
        expect(page.get_by_role("button", name="Choose model for Front entry")).to_be_visible()
        expect(photo).to_have_count(0)


def connect(browser, origin, directory):
    with page_for(browser, origin, "connect") as page:
        page.locator("#connectStart").click()
        expect(page.locator("#sdmRegistration")).to_contain_text("$5")
        rotate(page, "#sdmRegistration")
        for step in ["Cloud", "Client", "Project", "Events", "Details"]:
            page.locator("#sdmNext").click()
            check_layout(page, "#sdm" + step)
            if step == "Client":
                capture(page, directory, "device-access", "#sdmClient")
                rotate(page, "#sdmClient")
        project_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        form = page.locator("#googleform")
        form.locator("[name=projectId]").fill(project_id)
        client = {"client_id":"example.apps.googleusercontent.com", "client_secret":"synthetic-client-secret",
                  "redirect_uris":["https://www.google.com"]}
        page.locator("#sdmFile").set_input_files({
            "name":"synthetic-client.json", "mimeType":"application/json",
            "buffer":json.dumps({"web":client}).encode(),
        })
        expect(form.locator("[name=clientId]")).to_have_value(client["client_id"])
        form.locator("[name=subscriptionId]").fill("projects/example-project/subscriptions/example-events")
        rotate(page, "#sdmDetails")
        expect(form.locator("[name=projectId]")).to_have_value(project_id)
        page.locator("#sdmStart").click()
        page.locator("#sdmConsent").wait_for()
        expect(form.locator("[name=clientSecret]")).to_have_value("")
        # Never follow Google links. Supply a synthetic callback to our local fixture.
        consent = urlsplit(page.locator("#sdmConsent").get_attribute("href"))
        assert consent.hostname == "nestservices.google.com"
        state = parse_qs(consent.query)["state"][0]
        page.locator("#sdmFinish [name=returnUrl]").fill("https://www.google.com/?code=synthetic-code&state=" + state)
        page.locator("#sdmSave").click()
        page.locator("#sdmRestart").wait_for()
        with page.expect_response("**/api/restart") as restart:
            page.locator("#sdmRestart").click()
        assert restart.value.ok
        for storage in ("localStorage", "sessionStorage"):
            data = page.evaluate(f"JSON.stringify({storage})")
            assert client["client_secret"] not in data and "synthetic-code" not in data


def manage(browser, origin, directory):
    with page_for(browser, origin, "existing") as page:
        capture(page, directory, "existing", "#devices", 3)
        page.locator("#recordingsButton").click()
        page.locator("#clipEmpty").wait_for()
        capture(page, directory, "recordings", "#recordingLibrary")
        rotate(page, "#recordingLibrary")
        page.locator("#clipCamera").select_option(index=1)
        page.locator("#clipCategory-button").click()
        rotate(page, "#clipCategory-menu")
        page.locator('#clipCategory-menu input[value=person]').check()
        page.locator("#clipCategory-menu .activitymenufooter button").click()
        expect(page.locator("#clipCategory-button")).to_contain_text("People")
        page.locator("#openRecordingSettings").click()
        capture(page, directory, "video-settings", "#recordingCameras", 2)
        rotate(page, "#recordingSettings")
        page.locator("#recordingCameras button").first.click()
        rotate(page, "#cameraMediaEditor")
        page.locator("#closeCameraMediaEditor").click()
        page.locator("#rtspTab").click()
        check_layout(page, "#rtspPanel")
        page.locator("#storageTab").click()
        rotate(page, "#storagePanel")
        page.locator("#retentionDays").fill("14")
        with page.expect_response("**/api/media/settings") as saved:
            page.locator("#saveMediaSettings").click()
        assert saved.value.json()["settings"]["retentionDays"] == 14


def passkey(browser, origin, directory):
    with page_for(browser, origin, "fresh") as page:
        session = page.context.new_cdp_session(page)
        session.send("WebAuthn.enable")
        session.send("WebAuthn.addVirtualAuthenticator", {"options":{
            "protocol":"ctap2", "transport":"internal", "hasResidentKey":True,
            "hasUserVerification":True, "isUserVerified":True, "automaticPresenceSimulation":True,
        }})
        expect(page.locator("#localLoginFields [name=username]")).to_have_value("owner")
        capture(page, directory, "first-setup", "#login")
        rotate(page, "#login")
        for field in ("password", "repeat"):
            page.locator(f"#localLoginFields [name={field}]").fill("synthetic-password")
        page.locator("#loginbutton").click()
        page.locator("#connectStart").wait_for()
        page.locator("#settingsButton").click()
        rotate(page, "#settings")
        page.locator("#videoSecurityButton").click()
        page.locator('.addpasskey[data-provider="icloud"]').click()
        page.locator("#createPasskey").click()
        expect(page.locator("#videoSecurityState")).to_contain_text("Passkey added")
        capture(page, directory, "owner-security", "#videoSecurityPanel")
        rotate(page, "#videoSecurityPanel")
        page.locator("#closeVideoSecurity").click()
        # A fresh visit with the same virtual authenticator after sign-out.
        page.locator("#logout").click()
        page.locator("#loginPasskey").wait_for()
        page.reload()
        page.locator("#loginPasskey").wait_for()
        capture(page, directory, "connection", "#login")
        rotate(page, "#login")
        page.locator("#loginPasskey").click()
        page.locator("#videoUnlockProviders button").first.click()
        page.locator("#dashboard").wait_for()


def main(output):
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch, sync_playwright() as playwright:
        os.environ.setdefault("STARNEST_PHOTOS", str(Path(scratch) / "photos"))
        for engine in ["chromium"] + (["webkit"] if os.getenv("STARNEST_WEBKIT") == "1" else []):
            directory = Path(scratch) / engine
            directory.mkdir()
            print("Testing", engine, flush=True)
            with fixture(directory, engine) as origin:
                chrome = engine == "chromium"
                browser = playwright.chromium.launch(
                    executable_path=os.getenv("CHROME_BIN") or shutil.which("google-chrome"),
                    args=["--host-resolver-rules=MAP starnest.local 127.0.0.1", "--no-proxy-server"],
                ) if chrome else playwright.webkit.launch()
                try:
                    for test in [overview, recover, update, connect, manage, models] + ([passkey] if chrome else []):
                        print("Running", test.__name__, flush=True)
                        test(browser, origin, output if chrome else None)
                finally:
                    browser.close()
    print("Portal browser checks passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
