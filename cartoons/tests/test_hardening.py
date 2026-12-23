"""Исправления по итогам аудита безопасности: XSS через кадры, проверка
кадров (формат, размер, "бомбы"), устойчивость к мусорным параметрам."""
import base64
import json
from io import BytesIO

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse
from PIL import Image

from cartoons.models import Cartoon, Comment
from cartoons.tests.helpers import PNG_FRAME
from cartoons.utils import validate_frames

XSS = '</script><script>window.__pwned=1</script>'


def image_frame(fmt='PNG', size=(4, 4), mode='RGBA', mime='image/png'):
    buf = BytesIO()
    Image.new(mode, size).save(buf, fmt)
    encoded = base64.b64encode(buf.getvalue()).decode()
    return 'data:%s;base64,%s' % (mime, encoded)


class FramesXssTests(TestCase):
    """Кадры выводятся в <script> - строка </script> из базы не должна
    закрыть его (раньше было {{ frames_json|safe }})."""

    def setUp(self):
        # в обход редактора - так могли бы лежать старые данные
        self.cartoon = Cartoon.objects.create(
            title='x', frames_data=[PNG_FRAME, XSS])

    def test_detail_page_excludes_frames(self):
        html = self.client.get(
            reverse('detail', args=[self.cartoon.pk])).content.decode()
        self.assertNotIn('<script>window.__pwned', html)
        self.assertNotIn("window.__pwned", html)
        response = self.client.get(reverse("frame_batch", args=[self.cartoon.pk]),
                                   {"version": self.cartoon.updated_at.isoformat()})
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response.json()["frames"][1], XSS)

    def test_continue_editor_escapes_frames(self):
        html = self.client.get(
            reverse('editor_create'),
            {'continue': self.cartoon.pk}).content.decode()
        self.assertNotIn('<script>window.__pwned', html)


class ValidateFramesTests(TestCase):
    def test_accepts_png_frames(self):
        self.assertIsNone(validate_frames([PNG_FRAME, image_frame()]))

    def test_rejects_non_list_and_empty(self):
        for frames in ({'a': 1}, [], None, 'x'):
            with self.subTest(frames=frames):
                self.assertIsNotNone(validate_frames(frames))

    def test_rejects_non_data_url_strings(self):
        for frame in (XSS, 'hello', 123, {'x': 1},
                      'data:image/png;base64,@@@@',
                      'data:image/png;base64,' + base64.b64encode(
                          b'not an image').decode()):
            with self.subTest(frame=str(frame)[:30]):
                self.assertIsNotNone(validate_frames([PNG_FRAME, frame]))

    def test_rejects_other_formats(self):
        for fmt in ('TIFF', 'BMP', 'GIF', 'PCX'):
            with self.subTest(fmt=fmt):
                # даже если префикс подделан под PNG
                frame = image_frame(fmt=fmt, mode='RGB')
                frame = 'data:image/png;base64,' + frame.split(',', 1)[1]
                self.assertIsNotNone(validate_frames([frame]))

    def test_rejects_oversized_frame(self):
        # крошечный файл с огромным заявленным размером
        self.assertIsNotNone(
            validate_frames([image_frame(size=(12000, 12000), mode='1')]))
        self.assertIsNotNone(validate_frames([image_frame(size=(3001, 10))]))

    def test_accepts_full_canvas(self):
        self.assertIsNone(validate_frames([image_frame(size=(3000, 2000))]))


class EditorRejectsBadFramesTests(TestCase):
    def _post(self, frames):
        return self.client.post(reverse('editor_create'), {
            'title': 'bad', 'fps': '10', 'tags': '[]',
            'frames': json.dumps(frames) if not isinstance(frames, str)
            else frames})

    def test_bad_frames_rejected_without_saving(self):
        cases = {
            'xss после 50 кадров': [PNG_FRAME] * 50 + [XSS],
            'не json': '{',
            'не список': {'a': 1},
            'tiff': [image_frame('TIFF', mode='RGB', mime='image/tiff')],
            'бомба': [image_frame(size=(12000, 12000), mode='1')],
        }
        for name, frames in cases.items():
            with self.subTest(name):
                resp = self._post(frames)
                self.assertEqual(resp.status_code, 200)  # форма с ошибкой
                self.assertFalse(Cartoon.objects.filter(title='bad').exists())


class GarbageParamsTests(TestCase):
    """Мусор в параметрах и теле запроса - не 500."""

    def setUp(self):
        self.user = User.objects.create_user('owner', password='x')
        self.cartoon = Cartoon.objects.create(title='m', author=self.user)
        self.comment = Comment.objects.create(
            cartoon=self.cartoon, author=self.user, text='t')

    def test_garbage_query_params(self):
        self.client.force_login(self.user)
        urls = [
            reverse('get_comments', args=[self.cartoon.pk]),
            reverse('get_thread', args=[self.comment.pk]),
            reverse('get_replies', args=[self.comment.pk]),
            reverse('user_profile_comments', args=[self.user.username]),
            reverse('get_avatar_cartoons'),
            reverse('get_recommendations', args=[self.cartoon.pk]),
            reverse('get_continuations', args=[self.cartoon.pk]),
        ]
        for url in urls:
            for param in ('page', 'offset', 'type'):
                for value in ('abc', '1.5', '', '9' * 40):
                    with self.subTest(url=url, param=param, value=value):
                        resp = self.client.get(url, {param: value})
                        self.assertLess(resp.status_code, 500)

    def test_non_object_json_bodies(self):
        self.client.force_login(self.user)
        other = User.objects.create_user('other', password='x')
        urls = [
            reverse('add_comment', args=[self.cartoon.pk]),
            reverse('edit_comment', args=[self.comment.pk]),
            reverse('set_comment_sort'),
            reverse('save_user_note', args=[other.username]),
            reverse('blocklist_add'),
            reverse('set_as_avatar', args=[self.cartoon.pk]),
        ]
        for url in urls:
            for body in ('[]', '"s"', '123', 'null', '{"text": 123}',
                         '{"text": ["a"]}', '{"identifier": 5}',
                         '{"text": "x", "parent_id": "abc"}'):
                with self.subTest(url=url, body=body):
                    resp = self.client.post(
                        url, body, content_type='application/json')
                    self.assertLess(resp.status_code, 500)
