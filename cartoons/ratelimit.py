"""Ограничение частоты запросов: сохранение мультов, комментарии,
регистрация, сброс пароля.

Вошедших считаем по аккаунту, анонимов - по IP (как и axes, из
REMOTE_ADDR). Каждое действие - строка RateLimitEvent; перед действием
считаем строки этого же ключа за окно. Лимиты взяты с запасом: честный
пользователь в них не упирается, а забить диск мультами или ящик
письмами сброса пароля - не выйдет.

Отключить целиком - RATE_LIMIT_ENABLED = False в local_settings.py.
"""
import hashlib
import math
import threading
import random
from datetime import timedelta

from axes.helpers import get_client_ip_address
from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone

from .models import RateLimitEvent, RateLimitLock

_sqlite_lock = threading.Lock()

# действие -> {'user': [...], 'anon': [...]}, где каждый элемент -
# (окно в секундах, сколько раз за окно). Пустой список - без лимита.
LIMITS = {
    "cartoon_upload": {
        "user": [(3600, 30), (86400, 100)],
        "anon": [(3600, 10), (86400, 30)],
    },
    'cartoon_save': {
        'user': [(3600, 30), (86400, 100)],
        'anon': [(3600, 10), (86400, 30)],
    },
    'cartoon_download': {
        'user': [(60, 10), (3600, 60)],
        'anon': [],
    },
    'comment': {
        'user': [(60, 10), (3600, 120)],
        'anon': [(60, 10), (3600, 120)],
    },
    'register': {
        'anon': [(3600, 5)],
    },
    'password_reset': {
        'user': [(3600, 5)],
        'anon': [(3600, 5)],
    },
}

# Записи старше самого длинного окна не нужны - чистим их изредка.
KEEP = timedelta(seconds=max(
    window for kinds in LIMITS.values()
    for rules in kinds.values() for window, _ in rules))
CLEANUP_CHANCE = 0.01


def _actor(request, action):
    # Регистрации с одного IP делят квоту даже после входа.
    if action != "register" and request.user.is_authenticated:
        return 'user', 'u%d' % request.user.pk
    return 'anon', 'ip%s' % (get_client_ip_address(request) or '?')


def _wait_text(seconds):
    minutes = max(1, math.ceil(seconds / 60))
    if minutes < 120:
        return '%d мин.' % minutes
    return '%d ч.' % math.ceil(minutes / 60)


def hit(request, action):
    """Проверяет лимит действия action и, если он не превышен,
    засчитывает действие. Возвращает None (можно) или текст ошибки
    для пользователя (лимит превышен, действие не засчитано)."""
    if not getattr(settings, 'RATE_LIMIT_ENABLED', True):
        return None
    kind, who = _actor(request, action)
    key = ('%s:%s' % (action, who))[:150]
    rules = LIMITS[action][kind]
    if connection.vendor == "sqlite":
        # SQLite не поддерживает SELECT FOR UPDATE. Первая запись
        # блокирует других писателей до завершения транзакции.
        # В shared-cache SQLite потоки не ждут друг друга без Lock.
        with _sqlite_lock, transaction.atomic():
            RateLimitLock.objects.bulk_create(
                [RateLimitLock(slot=0)], ignore_conflicts=True)
            result = _record(key, rules)
    else:
        slot = hashlib.sha256(key.encode()).digest()[0]
        RateLimitLock.objects.get_or_create(slot=slot)
        with transaction.atomic():
            RateLimitLock.objects.select_for_update().get(slot=slot)
            result = _record(key, rules)
    if result is None and random.random() < CLEANUP_CHANCE:
        RateLimitEvent.objects.filter(created_at__lt=timezone.now() - KEEP).delete()
    return result


def _record(key, rules):
    now = timezone.now()
    for window, limit in rules:
        recent = RateLimitEvent.objects.filter(
            key=key, created_at__gte=now - timedelta(seconds=window))
        if recent.count() >= limit:
            # освободится, когда самое старое из окна выйдет за его край
            oldest = recent.order_by('created_at').first().created_at
            wait = (oldest + timedelta(seconds=window) - now).total_seconds()
            return ('Слишком часто. Попробуйте снова через %s'
                    % _wait_text(wait))
    RateLimitEvent.objects.create(key=key, created_at=now)
    return None
