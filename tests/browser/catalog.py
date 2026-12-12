"""Inspect all signed catalog cutouts against a neutral background, outside the release."""
import base64
import html
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright


def main(filename):
    with tempfile.TemporaryDirectory() as scratch:
        rows = json.loads(subprocess.check_output([
            "node", str(Path(__file__).with_name("photos.mjs")),
            os.getenv("STARNEST_PHOTOS", scratch), "--catalog",
        ]))
    cells = []
    missing = []
    for key, svg in rows:
        if svg:
            source = base64.b64encode(svg.encode()).decode()
            content = f'<img alt="" src="data:image/svg+xml;base64,{source}">'
        else:
            content = "<span>Unavailable</span>"
            missing.append(key)
        cells.append(f'<figure>{content}<figcaption>{html.escape(key)}</figcaption></figure>')

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.getenv("CHROME_BIN") or shutil.which("google-chrome"))
        try:
            page = browser.new_page(viewport={"width": 896, "height": 192 * ((len(rows)+3)//4)},
                                    offline=True)
            page.set_content("""<!doctype html><meta charset="utf-8"><style>
              body {margin:0; display:grid; grid-template-columns:repeat(4,1fr);
                    background:#34383d; color:white; font:14px system-ui, sans-serif}
              figure {margin:0; display:grid; align-content:center; justify-items:center;
                      height:192px; gap:7px}
              img,span {width:140px; height:140px; object-fit:contain}
              span {display:grid; place-items:center; color:#ffdbac}
            </style>""" + "".join(cells))
            page.evaluate("Promise.all([...document.images].map(img => img.decode()))")
            filename.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=filename, full_page=True)
        finally:
            browser.close()
    print(f"Catalog cutouts verified and rendered: {len(rows) - len(missing)}/{len(rows)}")
    if missing:
        raise RuntimeError("Unavailable catalog photos: " + ", ".join(missing))


if __name__ == "__main__":
    main(Path(sys.argv[1]))

