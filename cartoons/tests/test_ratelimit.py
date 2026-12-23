import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from datetime import timedelta
from unittest.mock import patch

import requests

from django.contrib.auth.models import User
from django.core import mail
from django.db import connections
from django.test import TestCase, TransactionTestCase, RequestFactory, override_settings
from django.urls import reverse
from django.utils import timezone

from cartoons import ratelimit
from cartoons.models import Cartoon, Comment, RateLimitEvent
from cartoons.tests.helpers import PNG_FRAME

# маленькие лимиты, чтобы не слать по 30 запросов
SMALL_LIMITS = {
    'cartoon_save': {'user': [(3600, 2)], 'anon': [(3600, 2)]},
    'comment': {'user': [(60, 2)], 'anon': [(60, 2)]},
    'register': {'user': [], 'anon': [(3600, 1)]},
    'password_reset': {'user': [(3600, 1)], 'anon': [(3600, 1)]},
}


@patch.object(ratelimit, 'LIMITS', SMALL_LIMITS)
class RateLimitTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            'limited', password='x', email='limited@example.com')
        self.cartoon = Cartoon.objects.create(title='m', author=self.user)

    def _save(self, title):
        return self.client.post(reverse('editor_create'), {
            'title': title, 'fps': '10', 'tags': '[]',
            'frames': json.dumps([PNG_FRAME])})

    def _comment(self, text):
        return self.client.post(
            reverse('add_comment', args=[self.cartoon.pk]),
            json.dumps({'text': text}), content_type='application/json')

    def test_anonymous_cartoon_saves_limited(self):
        self.assertEqual(self._save('a1').status_code, 302)
        self.assertEqual(self._save('a2').status_code, 302)
        resp = self._save('a3')
        self.assertEqual(resp.status_code, 429)
        self.assertContains(resp, 'Слишком часто', status_code=429)
        self.assertFalse(Cartoon.objects.filter(title='a3').exists())

    def test_users_counted_separately(self):
        self.client.force_login(self.user)
        self._save('u1')
        self._save('u2')
        self.assertEqual(self._save('u3').status_code, 429)
        other = User.objects.create_user('other', password='x')
        self.client.force_login(other)
        self.assertEqual(self._save('o1').status_code, 302)

    def test_window_expires(self):
        self.client.force_login(self.user)
        self._save('u1')
        self._save('u2')
        RateLimitEvent.objects.update(
            created_at=timezone.now() - timedelta(hours=2))
        self.assertEqual(self._save('u3').status_code, 302)

    def test_comments_limited(self):
        self.client.force_login(self.user)
        self.assertEqual(self._comment('1').status_code, 201)
        self.assertEqual(self._comment('2').status_code, 201)
        resp = self._comment('3')
        self.assertEqual(resp.status_code, 429)
        self.assertIn('Слишком часто', resp.json()['error'])
        self.assertEqual(Comment.objects.count(), 2)

    def test_invalid_comment_not_counted(self):
        self.client.force_login(self.user)
        for _ in range(5):
            self._comment('')  # пустой - отклонён до лимита
        self.assertEqual(self._comment('ok').status_code, 201)

    def test_password_reset_limited(self):
        url = reverse('password_reset')
        self.client.post(url, {'email': 'limited@example.com'})
        self.assertEqual(len(mail.outbox), 1)
        resp = self.client.post(url, {'email': 'limited@example.com'})
        self.assertContains(resp, 'Слишком часто')
        self.assertEqual(len(mail.outbox), 1)

    # внешняя проверка email в форме регистрации - не ходим в сеть
    @patch('cartoons.forms.requests.get',
           side_effect=requests.exceptions.ConnectionError)
    def test_registration_limited(self, _api):
        data = {'username': 'newbie%d', 'email': 'n%d@example.com',
                'password1': 'Very-Strong-Pass-123',
                'password2': 'Very-Strong-Pass-123', 'agree_to_terms': 'on'}

        def register(n):
            return self.client.post(reverse('register'), {
                k: (v % n if '%d' in v else v) for k, v in data.items()})

        self.assertEqual(register(1).status_code, 302)
        resp = register(2)
        self.assertContains(resp, 'Слишком часто')
        self.assertFalse(User.objects.filter(username='newbie2').exists())
        _api.assert_called_once()

    @patch("cartoons.forms.requests.get")
    def test_login_does_not_reset_registration_limit(self, api):
        data = {"username": "first", "email": "first@example.com",
                "password1": "Very-Strong-Pass-123",
                "password2": "Very-Strong-Pass-123", "agree_to_terms": "on"}
        url = reverse("register")
        self.assertEqual(self.client.post(url, data).status_code, 302)
        self.client.force_login(self.user)
        data.update(username="second", email="second@example.com")
        self.assertContains(self.client.post(url, data), "Слишком часто")
        api.assert_called_once()
        self.assertFalse(User.objects.filter(username="second").exists())

    @override_settings(RATE_LIMIT_ENABLED=False)
    def test_can_be_disabled(self):
        for n in range(4):
            self.assertEqual(self._save('d%d' % n).status_code, 302)

    def test_old_events_cleaned_up(self):
        RateLimitEvent.objects.create(
            key='x', created_at=timezone.now() - timedelta(days=2))
        with patch.object(ratelimit, 'CLEANUP_CHANCE', 1.0):
            self.client.force_login(self.user)
            self._save('c1')
        self.assertFalse(RateLimitEvent.objects.filter(key='x').exists())


class ConcurrentLimitTests(TransactionTestCase):
    @patch.object(ratelimit, "LIMITS", SMALL_LIMITS)
    @patch.object(ratelimit, "CLEANUP_CHANCE", 0)
    def test_one_slot_for_simultaneous_requests(self):
        start = Barrier(4, timeout=10)

        def attempt():
            try:
                request = RequestFactory().post("/")
                request.user = User(pk=1)
                start.wait()
                return ratelimit.hit(request, "password_reset")
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: attempt(), range(4)))
        self.assertEqual(results.count(None), 1)
        self.assertEqual(RateLimitEvent.objects.count(), 1)
