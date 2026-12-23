import base64
import json
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import Client, TestCase
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from PIL import Image

from cartoons.models import Cartoon, FrameUpload, UploadedPNG
from cartoons.tests.helpers import PNG_FRAME


def png(color):
    data = BytesIO()
    Image.new("RGBA", (2, 2), color).save(data, "PNG")
    return data.getvalue()


def url(raw):
    return "data:image/png;base64," + base64.b64encode(raw).decode()


class FrameUploadTests(TestCase):
    def setUp(self):
        media = TemporaryDirectory()
        self.addCleanup(media.cleanup)
        self.media = Path(media.name)
        config = self.settings(MEDIA_ROOT=media.name)
        config.enable()
        self.addCleanup(config.disable)
        self.user = User.objects.create_user("artist")
        self.client.force_login(self.user)
        self.stage = reverse("editor_upload")
        self.batch = self.client.post(self.stage, {"action":"begin"}).json()["batch"]
        self.item = Cartoon.objects.create(author=self.user, title="old",
            frames_data=[url(png("red")), url(png("green")), url(png("blue"))])
        self.endpoint = reverse("editor_edit", args=[self.item.pk])

    def send(self, raw, part=0, client=None):
        return (client or self.client).post(self.stage, {
            "batch": self.batch, "part": part,
            "png": SimpleUploadedFile("frame.png", raw, content_type="image/png"),
        })

    def publish(self, plan, **extra):
        data = {"batch": self.batch, "title":"new", "revision":self.item.updated_at.isoformat(),
                "frame_plan":json.dumps(plan), **extra}
        return self.client.post(self.endpoint, data, HTTP_X_REQUESTED_WITH="XMLHttpRequest")

    def test_move_insert_delete_and_retry(self):
        original = list(self.item.frame_rows.order_by("position"))
        raw = png("black")
        for _ in range(2):
            self.assertEqual(self.send(raw).json(), {"part":0})
        self.assertEqual(UploadedPNG.objects.count(), 1)
        self.assertEqual(FrameUpload.objects.get().total_bytes, len(raw))
        self.assertEqual(self.send(png("white")).status_code, 409)
        self.assertEqual(self.publish([2, -1, 0, -1]).json()["verified_frames"], 4)
        self.item.refresh_from_db()
        rows = list(self.item.frame_rows.order_by("position"))
        self.assertEqual([rows[0].pk, rows[2].pk], [original[2].pk,original[0].pk])
        self.assertEqual(self.item.frames_data, [url(png("blue")), url(raw), url(png("red")), url(raw)])
        self.assertFalse(FrameUpload.objects.exists())
        self.assertFalse(UploadedPNG.objects.exists())

    def test_metadata_only_does_not_write_png_rows(self):
        with CaptureQueriesContext(connection) as capture:
            self.assertEqual(self.publish([0,1,2]).status_code, 200)
        for query in capture:
            sql = query["sql"].upper()
            if "CARTOONS_CARTOONFRAME" in sql:
                self.assertTrue(sql.startswith("SELECT"), sql[:80])

    def test_wrong_owner_bad_png_size_and_bad_plan(self):
        self.assertEqual(self.send(png("blue"), client=Client()).status_code, 404)
        self.assertEqual(self.send(b"wrong").status_code, 400)
        with self.settings(CARTOON_MAX_BYTES=10):
            self.assertEqual(self.send(png("blue")).status_code, 413)
        for plan in [[True], [42], [-1], [], ["png"]]:
            self.assertEqual(self.publish(plan).status_code, 400)
        self.assertEqual(self.publish([0], revision="stale").status_code, 409)
        self.item.refresh_from_db()
        self.assertEqual(self.item.title, "old")

    def test_failed_verification_preserves_upload_and_original(self):
        before = self.item.frames_data
        self.assertEqual(self.send(png("black")).status_code, 200)
        with patch("cartoons.models.CartoonFrame.replace"), self.assertLogs("cartoons", level="ERROR"):
            self.assertEqual(self.publish([-1, 1, 2]).status_code, 500)
        self.item.refresh_from_db()
        self.assertEqual(self.item.frames_data, before)
        self.assertFalse(list(self.media.rglob("*.gif")))
        self.assertEqual(self.item.title, "old")
        self.assertEqual(UploadedPNG.objects.count(), 1)
        self.assertEqual(self.publish([-1, 1, 2]).status_code, 200)
        self.assertFalse(UploadedPNG.objects.exists())

    def test_another_account_cannot_publish_or_replace_frames(self):
        self.client.force_login(User.objects.create_user("other"))
        self.assertEqual(self.publish([0]).status_code, 403)
        self.assertEqual(self.send(png("red")).status_code, 404)
        self.item.refresh_from_db()
        self.assertEqual(self.item.title, "old")

    def test_expiry_and_csrf(self):
        self.assertEqual(Client(enforce_csrf_checks=True).post(self.stage, {"action":"begin"}).status_code, 403)
        FrameUpload.objects.update(created_at=timezone.now()-timedelta(hours=2))
        self.assertEqual(self.send(png("blue")).status_code, 404)
        self.client.post(self.stage, {"action":"begin"})
        self.assertFalse(FrameUpload.objects.filter(pk=self.batch).exists())

    def test_new_guest_cannot_reference_existing_cartoon(self):
        self.client.logout()
        self.batch = self.client.post(self.stage, {"action":"begin"}).json()["batch"]
        self.endpoint = reverse("editor_create")
        self.assertEqual(self.publish([0]).status_code, 400)
        self.assertEqual(self.send(base64.b64decode(PNG_FRAME.split(",")[1])).status_code, 200)
        self.assertEqual(self.publish([-1,-1]).json()["verified_frames"], 2)
        self.assertEqual(self.publish([-1]).status_code, 400)
        self.assertEqual(Cartoon.objects.filter(author=None).count(), 1)
