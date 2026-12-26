"""Serve trusted sibling web trees only in this development HTTP handler."""

import json
import re
import stat
from pathlib import Path

from django.conf import settings
from django.contrib.staticfiles.handlers import StaticFilesHandler
from django.core.management.base import CommandError
from django.core.management.commands.runserver import Command as RunServer
from django.http import FileResponse, Http404


COMPONENTS = {
    "afx": ("AnimateFX", ("editor.js", "drafts.js", "editor.css", "ppaaaaa.js")),
    "px": ("Panetix", ("player.js", "player.css", "ppaaaaa.js")),
}


def regular_file(path):
    """Recheck at request time too, including Windows directory junctions."""
    try:
        info = path.lstat()
        return (
            stat.S_ISREG(info.st_mode)
            and info.st_nlink == 1
            and not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            and path.resolve(strict=True) == path
        )
    except (OSError, RuntimeError, ValueError):
        return False


def check_environment(base):
    if settings.DEBUG is not True:
        raise CommandError("runlocal требует DEBUG=True.")
    if not re.fullmatch(r"/[\w/-]+/", settings.STATIC_URL):
        raise CommandError("runlocal требует локальный STATIC_URL.")
    databases = settings.DATABASES
    db = databases.get("default", {})
    target = base / "db.sqlite3"
    if (
        set(databases) != {"default"}
        or db.get("ENGINE") != "django.db.backends.sqlite3"
        or db.get("OPTIONS")
        or Path(str(db.get("NAME", ""))).absolute() != target
        or not regular_file(target)
    ):
        raise CommandError("runlocal разрешает только существующую локальную SQLite "
                           "в корне Ppaaaaa (db.sqlite3) без дополнительных подключений и OPTIONS.")


class LocalHandler(StaticFilesHandler):
    """Never register working files in Django finders or collectstatic."""

    def __init__(self, application, roots, label):
        super().__init__(application)
        self.roots = roots
        self.label = label

    def __call__(self, environ, start_response):
        if (
            environ.get("REMOTE_ADDR") != "127.0.0.1"
            or not re.fullmatch(r"(127\.0\.0\.1|localhost)(:\d{1,5})?", environ.get("HTTP_HOST", ""))
            or "HTTP_FORWARDED" in environ
            or any(key.startswith("HTTP_X_FORWARDED_") for key in environ)
        ):
            start_response("403 Forbidden", [("Content-Length", "0")])
            return [b""]
        environ["runlocal"] = {"label": self.label, "local_file": self.local_file,
                               "local_px": "panetix" in self.roots,
                               "local_afx": "animatefx" in self.roots}
        return super().__call__(environ, start_response)

    def local_file(self, name):
        prefix, _, relative = name.partition("/")
        if prefix not in self.roots:
            return None
        if not re.fullmatch(r"(?:[\w-]+/)*[\w-][\w.-]*\.(js|css|png|svg|woff2?|html)", relative):
            raise Http404
        path = self.roots[prefix] / relative
        if not regular_file(path):
            raise Http404
        return path

    def serve(self, request):
        path = self.local_file(request.path.removeprefix(self.base_url.path))
        if path is None:
            return super().serve(request)
        response = FileResponse(path.open("rb"))
        response["Cache-Control"] = "no-store"
        response["X-Content-Type-Options"] = "nosniff"
        return response


class Command(RunServer):
    help = "Локальный сервер с рабочими исходниками AFX и/или PX на 127.0.0.1."
    # Defer Django checks until after the database and binding guards.
    requires_system_checks = []

    def add_arguments(self, parser):
        super().add_arguments(parser)
        for flag, (repo, _) in COMPONENTS.items():
            parser.add_argument("--" + flag, action="store_true", help=f"Подключить ../{repo}/web")

    def handle(self, *args, **options):
        base = Path(settings.BASE_DIR).resolve()
        check_environment(base)
        address = options["addrport"] or self.default_port
        if options["use_ipv6"] or not re.fullmatch(r"(?:127\.0\.0\.1:)?[0-9]{1,5}", address):
            raise CommandError("Разрешён только 127.0.0.1 и номер порта.")
        if not 1 <= int(address.split(":")[-1]) <= 65535:
            raise CommandError("Ожидается порт от 1 до 65535.")

        selected = {flag for flag in COMPONENTS if options[flag]} or set(COMPONENTS)
        self.roots = {}
        labels = []
        codecs = []
        try:
            lock = json.loads((base / "components.json").read_text(encoding="utf-8"))["components"]
            for flag, (repo, files) in COMPONENTS.items():
                local = flag in selected
                root = (base.parent if local else base / "components") / repo / "web"
                if flag == "px" and local:
                    files += ("template.js", "panetix-player.js", "vendor/bootstrap.min.css")
                if flag == "afx" and local:
                    files += ("template.js", "animate-fx.js", "vendor/bootstrap.min.css",
                              "vendor/bootstrap-icons.min.css")
                for name in files:
                    if not regular_file(root / name):
                        raise CommandError(f"Файл отсутствует или небезопасен: {root / name}")
                if local:
                    self.roots[repo.lower()] = root
                version = "LOCAL" if local else lock[repo]["tag"]
                labels.append(f"{flag.upper()}: {version}")
                codecs.append((root / "ppaaaaa.js").read_bytes())
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise CommandError("Проверьте components.json и доступность файлов компонентов.") from exc
        self.label = "DEV | " + " | ".join(labels)
        self.stdout.write(self.label)
        if codecs[0] != codecs[1]:
            self.stderr.write(self.style.WARNING("Кодеки AFX и PX различаются. Проверьте совместимость."))
        options["skip_checks"] = False
        super().handle(*args, **options)

    def get_handler(self, *args, **options):
        return LocalHandler(super().get_handler(*args, **options), self.roots, self.label)
