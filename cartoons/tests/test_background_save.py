"""Фоновое сохранение мульта из редактора (XMLHttpRequest): сервер
отвечает JSON, чтобы при ошибке нарисованное осталось в редакторе."""
import base64
import gzip
import json
from tempfile import TemporaryDirectory

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.urls import reverse

from cartoons.models import Cartoon
from cartoons.tests.helpers import PNG_FRAME

XHR = {'HTTP_X_REQUESTED_WITH': 'XMLHttpRequest'}


def form(title='bg', frames=None, **extra):
    data = {'title': title, 'fps': '10', 'tags': '[]',
            'frames': json.dumps(frames or [PNG_FRAME])}
    data.update(extra)
    return data


class BackgroundSaveTests(TestCase):
    def test_compressed_upload_above_form_limit(self):
        frames = [PNG_FRAME] * 15
        raw = json.dumps(frames).encode()
        with TemporaryDirectory() as root, self.settings(
                MEDIA_ROOT=root, DATA_UPLOAD_MAX_MEMORY_SIZE=1024):
            self.assertGreater(len(raw), 1024)
            response = self.client.post(reverse("editor_create"), {
                "title": "large", "encoding": "gzip",
                "frames_file": SimpleUploadedFile("frames.bin", gzip.compress(raw)),
            }, **XHR)
            self.assertEqual(response.json()["verified_frames"], 15)
            self.assertEqual(Cartoon.objects.get(title="large").frames_data, frames)

    def test_upload_limits_and_corruption(self):
        with self.settings(CARTOON_MAX_BYTES=128):
            for content, status in [(gzip.compress(b"x" * 129), 413), (b"bad", 400)]:
                response = self.client.post(reverse("editor_create"), {
                    "title": "broken", "encoding": "gzip",
                    "frames_file": SimpleUploadedFile("frames.bin", content),
                }, **XHR)
                self.assertEqual(response.status_code, status)
        self.assertFalse(Cartoon.objects.exists())

    def test_truncated_png_preserves_preview(self):
        prefix, encoded = PNG_FRAME.split(",")
        broken = prefix + "," + base64.b64encode(
            base64.b64decode(encoded)[:42]).decode()
        with TemporaryDirectory() as root, self.settings(MEDIA_ROOT=root):
            self.client.post(reverse("editor_create"), form(), **XHR)
            cartoon = Cartoon.objects.get(title="bg")
            old_name = cartoon.preview.name
            with cartoon.preview.open() as preview:
                original = preview.read()
            response = self.client.post(
                reverse("editor_edit", args=[cartoon.pk]),
                form("changed", [broken]), **XHR)
            self.assertEqual(response.status_code, 400)
            self.assertIn("Кадр 1", response.json()["error"])
            cartoon.refresh_from_db()
            self.assertEqual(cartoon.title, "bg")
            self.assertEqual(cartoon.preview.name, old_name)
            with cartoon.preview.open() as preview:
                self.assertEqual(preview.read(), original)

    def setUp(self):
        self.user = User.objects.create_user('artist', password='x')
        self.client.force_login(self.user)

    def test_success_returns_cartoon_url(self):
        resp = self.client.post(reverse('editor_create'), form(), **XHR)
        self.assertEqual(resp.status_code, 200)
        cartoon = Cartoon.objects.get(title='bg')
        expected = reverse('detail', args=[cartoon.pk])
        self.assertEqual(resp.json(), {'redirect_url': expected})

    def test_validation_error_is_json(self):
        resp = self.client.post(
            reverse('editor_create'), form(frames=['not a frame']), **XHR)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('Кадр 1', resp.json()['error'])
        self.assertFalse(Cartoon.objects.exists())

    def test_bad_fps_is_json(self):
        resp = self.client.post(
            reverse('editor_create'), form(fps='abc'), **XHR)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('FPS', resp.json()['error'])

    def test_foreign_cartoon_is_json_403(self):
        other = User.objects.create_user('other', password='x')
        cartoon = Cartoon.objects.create(
            title='чужой', author=other, frames_data=[PNG_FRAME])
        resp = self.client.post(
            reverse('editor_edit', args=[cartoon.pk]), form('взлом'), **XHR)
        self.assertEqual(resp.status_code, 403)
        self.assertIn('error', resp.json())
        cartoon.refresh_from_db()
        self.assertEqual(cartoon.title, 'чужой')

    def test_plain_form_post_still_redirects(self):
        resp = self.client.post(reverse('editor_create'), form('plain'))
        cartoon = Cartoon.objects.get(title='plain')
        self.assertRedirects(resp, reverse('detail', args=[cartoon.pk]),
                             fetch_redirect_response=False)

    def test_csrf_token_from_header_accepted(self):
        # редактор шлёт актуальный токен заголовком, без поля формы
        client = self.client_class(enforce_csrf_checks=True)
        client.force_login(self.user)
        client.get(reverse('editor_create'))  # выдаёт cookie csrftoken
        token = client.cookies['csrftoken'].value
        resp = client.post(reverse('editor_create'), form('csrf'),
                           HTTP_X_CSRFTOKEN=token, **XHR)
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(Cartoon.objects.filter(title='csrf').exists())
