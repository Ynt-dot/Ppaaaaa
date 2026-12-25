"""Opt-in integration test. Run manage.py test cartoons.tests.browser_px."""
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
from wsgiref.simple_server import make_server, WSGIRequestHandler

from django.conf import settings
from django.contrib.auth.models import User
from django.core.wsgi import get_wsgi_application
from django.test import TransactionTestCase, override_settings
from django.urls import reverse
from playwright.sync_api import sync_playwright

from cartoons.management.commands.runlocal import LocalHandler
from cartoons.models import Cartoon
from cartoons.tests.helpers import PNG_FRAME


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


@override_settings(DEBUG=True, INTERNAL_IPS=[], ALLOWED_HOSTS=["127.0.0.1"], STATIC_URL="/static/")
class PXBrowser(TransactionTestCase):
    def test_px(self):
        media = TemporaryDirectory()
        self.addCleanup(media.cleanup)
        self.enterContext(override_settings(MEDIA_ROOT=media.name))
        owner = User.objects.create_user("test-px")
        cartoon = Cartoon.objects.create(title="PX", author=owner, fps=10,
                                         frames_data=[PNG_FRAME] * 5,
                                         frame_backgrounds=["#000000"] + ["#ffffff"] * 4)
        self.client.force_login(owner)
        web = Path(settings.BASE_DIR).parent / "Panetix/web"
        app = LocalHandler(get_wsgi_application(), {"panetix": web}, "DEV | PX: LOCAL")
        with make_server("127.0.0.1", 0, app, handler_class=Quiet) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.exercise(f"http://127.0.0.1:{server.server_port}", cartoon, app)
            finally:
                server.shutdown()
                thread.join()
        cartoon.refresh_from_db()
        self.assertEqual(cartoon.views_count, 2)

    def exercise(self, base, cartoon, app):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", args=[
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"
            ])
            page = browser.new_page(reduced_motion="reduce")
            page.set_default_timeout(10000)
            page.context.add_cookies([dict(name=settings.SESSION_COOKIE_NAME,
                value=self.client.cookies[settings.SESSION_COOKIE_NAME].value, url=base)])
            errors, hits = [], []
            page.on("pageerror", lambda error: errors.append(error.stack))
            page.on("response", lambda r: errors.append((r.url, r.status))
                    if r.request.resource_type == "script" and r.status >= 400 else None)
            frames = base + reverse("cartoon_frame", args=[cartoon.pk])
            page.on("request", lambda r: hits.append(r.url) if r.url.startswith(frames) else None)
            # Keep the same browser context across the pinned -> working transition.
            roots = app.roots
            app.roots = {}
            page.goto(base + reverse("detail", args=[cartoon.pk]))
            page.locator("#frame-display").wait_for(state="visible")
            page.goto(base + reverse("panetix"))
            page.locator("#panetix-file").wait_for(state="visible")
            app.roots = roots
            hits.clear()
            page.goto(base + reverse("detail", args=[cartoon.pk]))
            px = page.locator("panetix-player")
            page.wait_for_function("document.querySelector('panetix-player')?.currentFrame === 0")
            self.assertEqual(len(hits), 1)
            self.assertTrue(page.locator("#download-cartoon").is_visible())
            self.assertTrue(page.locator(".views-tooltip").first.is_visible())
            self.assertFalse(px.locator("#panetix-file").is_visible())
            px.evaluate("p => p.seek(2)")
            self.assertEqual(px.evaluate("p => p.currentFrame"), 2)
            self.assertEqual(len(hits), 2)
            # Submit a stale revision to the real endpoint during the next seek.
            page.route(frames + "**", lambda r: r.continue_(url=frames + "?index=4&version=stale"))
            code = px.evaluate("p => p.seek(4).catch(e => e.code)")
            self.assertEqual(code, "SOURCE_CHANGED")
            self.assertTrue(page.locator("[data-px-fallback]").is_visible())
            page.goto(base + reverse("panetix"))
            page.wait_for_function("document.querySelector('panetix-player')?.ready")
            before = len(hits)
            page.evaluate("""async png => {
                const f = PpaaaaaFormat;
                const file = await f.exportFile({
                    width:1, height:1, fps:12, frame_backgrounds:["#000000"],
                    title:"Local", description:"", tags:[]
                }, [f.fromDataURL(png)], {name:"Test", version:"1.0.0"});
                await document.querySelector("panetix-player").loadFile(new File([file],"test.ppaaaaa"));
            }""", PNG_FRAME)
            self.assertEqual(px.evaluate("p => p.currentFrame"), 0)
            self.assertEqual(len(hits), before)
            self.assertEqual(errors, [])
            browser.close()
