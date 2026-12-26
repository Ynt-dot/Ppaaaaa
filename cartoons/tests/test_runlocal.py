import json
import os
import subprocess
import sys
import tempfile
from contextlib import ExitStack
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from wsgiref.util import setup_testing_defaults

from django.conf import settings
from django.contrib.staticfiles import finders
from django.core.management import call_command
from django.core.management.base import CommandError
from django.core.management.commands.runserver import Command as RunServer
from django.core.handlers.wsgi import WSGIRequest
from django.template import RequestContext, Template
from django.test import SimpleTestCase, override_settings

from cartoons.management.commands import runlocal


@override_settings(DEBUG=True, STATIC_URL="/static/")
class RunLocalTests(SimpleTestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.base = self.root / "Ppaaaaa"
        self.base.mkdir()
        db = self.base / "db.sqlite3"
        db.touch()
        self.config = SimpleNamespace(
            BASE_DIR=self.base, DEBUG=True, STATIC_URL="/static/",
            DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": db}},
        )
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(runlocal, "settings", self.config))
        dirs = []
        lock = {}
        for repo, files in runlocal.COMPONENTS.values():
            pinned = self.base / "components" / repo / "web"
            working = self.root / repo / "web"
            dirs.append((repo.lower(), pinned))
            lock[repo] = {"tag": "v1.0.0"}
            for folder, data in ((pinned, "pinned"), (working, "local")):
                folder.mkdir(parents=True)
                if repo == "AnimateFX" and folder == working:
                    (folder / "vendor").mkdir()
                    for asset in ("template.js", "animate-fx.js", "vendor/bootstrap.min.css",
                                  "vendor/bootstrap-icons.min.css"):
                        (folder / asset).write_text(data)
                if repo == "Panetix" and folder == working:
                    (folder / "vendor").mkdir()
                    for asset in ("template.js", "panetix-player.js", "vendor/bootstrap.min.css"):
                        (folder / asset).write_text(data)
                for name in files:
                    (folder / name).write_text(data, encoding="utf-8")
        (self.base / "components.json").write_text(json.dumps({"components": lock}))
        stack.enter_context(override_settings(STATICFILES_DIRS=dirs))

    def handler(self, *args):
        command = runlocal.Command()
        self.console, self.errors = StringIO(), StringIO()
        with patch.object(command, "run") as run:
            call_command(command, *args, stdout=self.console, stderr=self.errors)
        run.assert_called_once()
        self.assertEqual(command.addr, "127.0.0.1")
        self.assertTrue(run.call_args.kwargs["use_reloader"])
        self.assertFalse(run.call_args.kwargs["skip_checks"])
        with patch.object(RunServer, "get_handler", return_value=self.page):
            return command.get_handler()

    @staticmethod
    def page(environ, start_response):
        request = WSGIRequest(environ)
        body = Template(
            '{% load cartoon_tags %}{{ request.META.runlocal.label }} '
            '{% static_v "animatefx/editor.js" %} {% static_v "animatefx/editor.css" %}'
        ).render(RequestContext(request, {"request": request}))
        start_response("200 OK", [])
        return [body.encode()]

    def fetch(self, handler, path, status=200, **extra):
        env = {"REMOTE_ADDR": "127.0.0.1", "HTTP_HOST": "127.0.0.1:8000", "PATH_INFO": path}
        setup_testing_defaults(env)
        env.update(extra)

        def start_response(code, headers, *args):
            self.assertEqual(int(code.split()[0]), status)
            self.headers = dict(headers)

        result = handler(env, start_response)
        try:
            return b"".join(result)
        finally:
            if hasattr(result, "close"):
                result.close()

    def test_matrix_and_unchanged_finders(self):
        for args, afx, px in [
            ((), b"local", b"local"),
            (("--afx",), b"local", b"pinned"),
            (("--px",), b"pinned", b"local"),
            (("--afx", "--px", "127.0.0.1:8123"), b"local", b"local"),
        ]:
            with self.subTest(args=args):
                handler = self.handler(*args)
                self.assertEqual(self.fetch(handler, "/static/animatefx/editor.js"), afx)
                self.assertEqual(self.fetch(handler, "/static/panetix/player.css"), px)
                self.assertEqual(bool(self.errors.getvalue()), afx != px)
                self.assertIn("DEV", self.console.getvalue())
                for name in ("animatefx/editor.js", "panetix/player.css"):
                    self.assertEqual(Path(finders.find(name)).read_bytes(), b"pinned")
        self.assertNotIn(b"DEV", self.fetch(self.page, "/"))

    def test_refresh_and_indicator(self):
        handler = self.handler("--afx")
        first = self.fetch(handler, "/")
        self.assertIn(b"DEV | AFX: LOCAL | PX: v1.0.0", first)
        self.assertIn(b"?v=dev-", first)
        for name in ("editor.css", "editor.js"):
            asset = self.root / "AnimateFX/web" / name
            asset.write_bytes(b"edited")
            os.utime(asset, (1000000000, 1000000000))
            refreshed = self.fetch(handler, "/")
            self.assertNotEqual(first, refreshed)
            first = refreshed
            self.assertEqual(self.fetch(handler, "/static/animatefx/" + name), b"edited")
            self.assertEqual(self.headers["Cache-Control"], "no-store")
        self.fetch(handler, "/static/animatefx/../components.json", 404)
        self.fetch(handler, "/static/animatefx/.hidden.js", 404)
        (self.root / "AnimateFX/web/editor.js").unlink()
        self.fetch(handler, "/static/animatefx/editor.js", 404)
        with self.assertRaisesMessage(CommandError, "editor.js"):
            self.handler("--afx")
        self.handler("--px")

    def test_forbidden_bindings_and_hosts(self):
        for address in ("0.0.0.0:8000", "localhost:8000", "[::1]:8000", "0", "65536", "--ipv6"):
            with self.subTest(address=address), self.assertRaises(CommandError):
                self.handler(address)
        handler = self.handler()
        for extra in ({"HTTP_HOST": "example.org"}, {"REMOTE_ADDR": "192.0.2.1"},
                      {"HTTP_FORWARDED": "for=192.0.2.1"}, {"HTTP_X_FORWARDED_FOR": "127.0.0.1"}):
            self.fetch(handler, "/static/animatefx/editor.js", 403, **extra)
            self.fetch(handler, "/", 403, **extra)

    def test_environment_guards(self):
        db = self.config.DATABASES["default"]
        for changes in (
            {"DEBUG": False}, {"STATIC_URL": "https://example.org/static/"},
            {"DATABASES": {"default": db, "other": db}},
            {"DATABASES": {"default": dict(db, ENGINE="django.db.backends.mysql")}},
            {"DATABASES": {"default": dict(db, OPTIONS={"uri": True})}},
            {"DATABASES": {"default": dict(db, NAME=self.root / "db.sqlite3")}},
        ):
            with self.subTest(changes=changes), patch.dict(vars(self.config), changes):
                with self.assertRaises(CommandError):
                    self.handler()
        db["NAME"].unlink()
        with self.assertRaises(CommandError):
            self.handler()

    def test_resolved_path_outside_web(self):
        path = self.root / "Panetix/web/player.js"
        with patch.object(Path, "resolve", return_value=self.root / "outside.js"):
            self.assertFalse(runlocal.regular_file(path))

    def test_link_replacement(self):
        handler = self.handler()
        path = self.root / "Panetix/web/player.js"
        try:
            os.link(path, self.root / "link.js")
        except PermissionError:
            self.skipTest("Hard links unavailable in this sandbox")
        self.fetch(handler, "/static/panetix/player.js", 404)
        with self.assertRaisesMessage(CommandError, "player.js"):
            self.handler()

    def test_missing_root(self):
        (self.root / "Panetix").rename(self.root / "other")
        with self.assertRaisesMessage(CommandError, "Panetix"):
            self.handler()

    def test_collectstatic_in_fresh_process(self):
        self.handler()
        output = self.root / "collected"
        code = """
import os, sys
os.environ["DJANGO_SETTINGS_MODULE"] = "Ppaaaaa.settings"
from django.conf import settings
settings.DEBUG = False
settings.STATIC_ROOT = sys.argv[1]
import django
django.setup()
from django.core.management import call_command
call_command("collectstatic", interactive=False, verbosity=0)
"""
        subprocess.run([sys.executable, "-B", "-c", code, str(output)], cwd=settings.BASE_DIR,
                       check=True, timeout=90)
        for repo, files in runlocal.COMPONENTS.values():
            for name in files:
                expected = settings.BASE_DIR / "components" / repo / "web" / name
                self.assertEqual((output / repo.lower() / name).read_bytes(), expected.read_bytes())
