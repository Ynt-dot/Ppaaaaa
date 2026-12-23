import logging
import sys
from unittest.mock import patch

from django.core import mail
from django.test import TestCase, override_settings

from axes.signals import user_locked_out

from cartoons.logging_handlers import DiscordLogHandler, safe_summary

WEBHOOK = 'https://discord.com/api/webhooks/x/y'


def _make_record(level=logging.ERROR, msg='boom', exc_info=None, **extra):
    record = logging.LogRecord(
        name='cartoons.views', level=level, pathname=__file__,
        lineno=1, msg=msg, args=(), exc_info=exc_info,
    )
    record.__dict__.update(extra)
    return record


def _sent_description(mock_post):
    return mock_post.call_args.kwargs['json']['embeds'][0]['description']


class DiscordLogHandlerTests(TestCase):
    @override_settings(DISCORD_LOG_WEBHOOK_URL=None)
    @patch('cartoons.logging_handlers.requests.post')
    def test_noop_when_webhook_not_configured(self, mock_post):
        DiscordLogHandler().emit(_make_record())
        mock_post.assert_not_called()

    @override_settings(DISCORD_LOG_WEBHOOK_URL=WEBHOOK)
    @patch('cartoons.logging_handlers.requests.post')
    def test_posts_to_webhook_when_configured(self, mock_post):
        DiscordLogHandler().emit(_make_record(msg='something broke'))
        mock_post.assert_called_once()
        args, kwargs = mock_post.call_args
        self.assertEqual(args[0], WEBHOOK)

    @override_settings(DISCORD_LOG_WEBHOOK_URL=WEBHOOK)
    @patch('cartoons.logging_handlers.requests.post',
           side_effect=Exception('network down'))
    def test_never_raises_when_discord_unreachable(self, mock_post):
        # Падение обработчика логирования никогда не должно ронять приложение.
        try:
            DiscordLogHandler().emit(_make_record())
        except Exception as e:
            self.fail(f'emit() raised unexpectedly: {e}')


class NoPersonalDataInDiscordTests(TestCase):
    """В Discord - только тип ошибки и место в коде: текст сообщения,
    адрес страницы и текст исключения могут содержать персональные
    данные (логины, поисковые запросы, ввод пользователей)."""

    @override_settings(DISCORD_LOG_WEBHOOK_URL=WEBHOOK)
    @patch('cartoons.logging_handlers.requests.post')
    def test_message_text_not_sent(self, mock_post):
        DiscordLogHandler().emit(_make_record(
            msg='Internal Server Error: /user/secret_login/?q=private'))
        description = _sent_description(mock_post)
        self.assertNotIn('secret_login', description)
        self.assertNotIn('private', description)
        self.assertIn('test_logging.py', description)  # где в коде

    @override_settings(DISCORD_LOG_WEBHOOK_URL=WEBHOOK)
    @patch('cartoons.logging_handlers.requests.post')
    def test_exception_text_not_sent_but_type_is(self, mock_post):
        try:
            raise ValueError('ввод пользователя: user@example.com')
        except ValueError:
            exc_info = sys.exc_info()
        DiscordLogHandler().emit(_make_record(
            msg='Internal Server Error: /x/', exc_info=exc_info,
            status_code=500))
        description = _sent_description(mock_post)
        self.assertIn('Ошибка 500: ValueError', description)
        self.assertNotIn('user@example.com', description)
        self.assertIn('cartoons/tests/test_logging.py', description)

    def test_summary_survives_record_without_exception(self):
        summary = safe_summary(_make_record(level=logging.ERROR))
        self.assertIn('ERROR', summary)


@override_settings(DISCORD_WEBHOOK_URL=WEBHOOK, ADMIN_EMAIL='admin@x.ru',
                   SITE_URL='https://ppaaaaa.ru')
class LockoutNotificationTests(TestCase):
    @patch('cartoons.signals.requests.post')
    def test_lockout_alert_has_no_login_or_ip(self, mock_post):
        user_locked_out.send(sender='test', request=None,
                             username='secret_login', ip_address='203.0.113.7')
        sent = ' '.join(str(c) for c in mock_post.call_args_list)
        self.assertTrue(mock_post.called)
        self.assertNotIn('secret_login', sent)
        self.assertNotIn('203.0.113.7', sent)
        self.assertIn('/admin/axes/accessattempt/', sent)
        self.assertEqual(len(mail.outbox), 1)
        letter = mail.outbox[0].subject + mail.outbox[0].body
        self.assertNotIn('secret_login', letter)
        self.assertNotIn('203.0.113.7', letter)
