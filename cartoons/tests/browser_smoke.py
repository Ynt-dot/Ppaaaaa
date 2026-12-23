"""Opt-in real-browser smoke test of both standalone components.

Run in a local development environment with Playwright installed:
    python cartoons/tests/browser_smoke.py
No production site, account, or network access is used by the test.
"""
import argparse
import functools
import json
import tempfile
import threading
import zipfile
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]


def component(name):
    return ROOT / "components" / name / "web"


@contextmanager
def serve(folder):
    assert (folder / "index.html").is_file(), folder
    handler = functools.partial(SimpleHTTPRequestHandler, directory=folder)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/index.html"
        finally:
            server.shutdown()
            thread.join()


def check_archive(path):
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        meta = json.loads(archive.read("metadata.json"))
        assert meta["format_version"] == "1.0"
        assert meta["title"] == "Browser smoke"
        assert meta["fps"] == 10
        assert meta["frame_count"] == 2
        assert meta["frame_backgrounds"] == ["#000000", "#ffffff"]
        assert meta["tags"] == ["smoke", "test"]
        assert meta["description"] == "Local browser test"
        assert archive.namelist() == [
            "metadata.json", "frames/000001.png", "frames/000002.png"]
        for name in archive.namelist()[1:]:
            assert archive.read(name).startswith(b"\x89PNG\r\n\x1a\n")


def draw_stroke(page):
    canvas = page.locator("#draw-canvas")
    canvas.scroll_into_view_if_needed()
    box = canvas.bounding_box()
    assert box, "Canvas is not visible"
    x, y = box["x"] + box["width"] * .3, box["y"] + box["height"] * .4
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + box["width"] * .3, y + box["height"] * .15, steps=8)
    page.mouse.up()
    # Read the rendered drawing layer, not merely the frame list.
    assert canvas.evaluate(
        """c => c.getContext('2d').getImageData(0,0,c.width,c.height)
              .data.some((v,i)=>i%4===3 && v!==0)"""
    ), "Drawing produced no visible pixels"


def run_smoke(channel):
    with (
        serve(component("AnimateFX")) as editor_url,
        serve(component("Panetix")) as player_url,
        tempfile.TemporaryDirectory() as work,
        sync_playwright() as pw,
        pw.chromium.launch(channel=channel, headless=True) as browser,
    ):
        ctx = browser.new_context(accept_downloads=True, viewport={"width": 1280, "height": 900})
        errors, uploads, dialogs = [], [], []
        decision = {"accept": False}
        editor = ctx.new_page()
        editor.on("pageerror", lambda error: errors.append(str(error)))
        editor.on("request", lambda request: uploads.append(request.url)
                  if request.method != "GET" else None)

        def editor_dialog(dialog):
            dialogs.append((dialog.type, dialog.message))
            if dialog.type == "confirm" and decision["accept"]:
                dialog.accept()
            else:
                dialog.dismiss()

        editor.on("dialog", editor_dialog)
        editor.goto(editor_url)
        expect(editor.locator(".frame-thumb")).to_have_count(1)
        expect(editor.locator(".editor-left")).not_to_have_attribute("inert", "")
        draw_stroke(editor)
        editor.locator("#add-frame").click()
        expect(editor.locator(".frame-thumb")).to_have_count(2)
        editor.locator("#bg-toggle").click()
        draw_stroke(editor)
        files = []
        for ext in (".ppaaaaa", ".2p5a"):
            editor.locator("#save-btn").click()
            expect(editor.locator("#saveModal")).to_be_visible()
            editor.locator("#modal-title").fill("Browser smoke")
            editor.locator("#modal-fps").fill("10")
            editor.locator("#modal-tags").fill("smoke, test")
            editor.locator("#modal-description").fill("Local browser test")
            if not files:
                expect(editor.locator("#file-extension")).to_have_value(".ppaaaaa")
            editor.locator("#file-extension").select_option(ext)
            with editor.expect_download(timeout=60_000) as download_info:
                editor.locator("#export-file").click()
            download = download_info.value
            assert download.suggested_filename == "Browser smoke" + ext
            target = Path(work) / download.suggested_filename
            download.save_as(target)
            check_archive(target)
            files.append(target)
            expect(editor.locator("#saveModal")).to_be_hidden()
        print("PASS: real canvas drawing and both download extensions", flush=True)

        expect(editor.locator("#draft-status")).to_have_text("Сохранено в браузере")
        restored = ctx.new_page()
        restored.goto(editor_url)
        restored.locator("#draft-list .btn-primary").click(timeout=5000)
        expect(restored.locator(".frame-thumb")).to_have_count(2)
        expect(restored.locator("#modal-title")).to_have_value("Browser smoke")
        restored.close()
        print("PASS: standalone draft recovery", flush=True)

        editor.locator("#delete-frame").click()
        expect(editor.locator(".frame-thumb")).to_have_count(1)
        decision["accept"] = False
        with editor.expect_event("dialog") as canceled:
            editor.locator("#cartoon-file").set_input_files(files[0])
        assert canceled.value.type == "confirm"
        expect(editor.locator(".frame-thumb")).to_have_count(1)
        decision["accept"] = True
        for file in files:
            editor.locator("#cartoon-file").set_input_files(file)
            expect(editor.locator("#file-status")).to_have_text("Файл открыт", timeout=60_000)
            expect(editor.locator(".frame-thumb")).to_have_count(2)
        damaged = Path(work) / "bad.2p5a"
        damaged.write_bytes(b"not a zip")
        editor.locator("#cartoon-file").set_input_files(damaged)
        expect(editor.locator("#file-status")).to_contain_text("Ошибка")
        expect(editor.locator(".frame-thumb")).to_have_count(2)
        print("PASS: real file picker, confirmation and damaged-file recovery", flush=True)

        player = ctx.new_page()
        player.on("pageerror", lambda error: errors.append(str(error)))
        player.on("request", lambda request: uploads.append(request.url)
                  if request.method != "GET" else None)
        player.goto(player_url)
        expect(player.locator("#play-pause-btn")).to_be_disabled()
        for file in files:
            player.locator("#panetix-file").set_input_files(file)
            expect(player.locator("#panetix-title")).to_have_text("Browser smoke", timeout=60_000)
            expect(player.locator("#panetix-file")).to_be_enabled()
            expect(player.locator("#panetix-status")).to_contain_text("2 кадров")
            expect(player.locator("#frame-display")).to_be_visible()
            expect(player.locator("#play-pause-btn")).to_contain_text("Пауза")
            player.locator("#play-pause-btn").click()
            expect(player.locator("#play-pause-btn")).to_contain_text("Воспроизвести")
            player.locator("#frame-slider").press("Home")
            expect(player.locator("#frame-counter")).to_have_text("1 / 2")
            expect(player.locator("#frame-display")).to_have_css("background-color","rgb(0, 0, 0)")
            player.locator("#frame-slider").press("End")
            expect(player.locator("#frame-counter")).to_have_text("2 / 2")
            expect(player.locator("#frame-display")).to_have_css("background-color","rgb(255, 255, 255)")
        player.locator("#panetix-file").set_input_files(damaged)
        expect(player.locator("#panetix-status")).to_contain_text("Ошибка")
        expect(player.locator("#frame-display")).to_be_visible()
        assert not errors, errors
        assert not uploads, uploads
        ctx.close()
        print("PASS: playback, pause, slider, backgrounds, errors and no uploads", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", default="msedge",
                        help="Browser channel, e.g. msedge or chrome")
    run_smoke(parser.parse_args().channel)
