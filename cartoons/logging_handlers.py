import logging
import os
import traceback

import requests
from django.conf import settings


def _code_location(filename, lineno, func):
    """Место в коде: путь от корня проекта или, для библиотек, последние
    части пути (например django/core/handlers/exception.py)."""
    base = str(settings.BASE_DIR)
    try:
        if os.path.commonpath([os.path.abspath(filename), base]) == base:
            path = os.path.relpath(filename, base)
        else:
            path = os.path.join(*os.path.normpath(filename).split(os.sep)[-3:])
    except ValueError:  # другие диски на Windows и т.п.
        path = os.path.basename(filename)
    return '%s:%s (%s)' % (path.replace(os.sep, '/'), lineno, func)


def safe_summary(record):
    """Краткое описание записи лога БЕЗ персональных данных: тип ошибки и
    место в коде. Текст сообщения, адрес страницы и текст исключения в
    Discord не уходят - в них бывают логины, поисковые запросы и прочий
    ввод пользователей (а Discord - зарубежный сервис). Полная запись
    остаётся в logs/django.log на сервере."""
    status = getattr(record, 'status_code', None)
    prefix = 'Ошибка %s: ' % status if status else ''
    if record.exc_info and record.exc_info[0] is not None:
        exc_type, _exc, tb = record.exc_info
        frames = traceback.extract_tb(tb)
        # ближе всего к сути - последний кадр из кода сайта, а не из Django
        base = str(settings.BASE_DIR)
        ours = [f for f in frames
                if os.path.abspath(f.filename).startswith(base)
                and 'site-packages' not in f.filename]
        frame = (ours or frames or [None])[-1]
        where = (_code_location(frame.filename, frame.lineno, frame.name)
                 if frame else '?')
        return '%s%s в %s' % (prefix, exc_type.__name__, where)
    where = _code_location(record.pathname, record.lineno, record.funcName)
    return '%sзапись %s в %s' % (prefix, record.levelname, where)


class DiscordLogHandler(logging.Handler):
    """Сообщает в Discord-вебхук об ошибках - кратко и без персональных
    данных (см. safe_summary): что за ошибка и где в коде, а подробности
    смотреть в logs/django.log на сервере.

    Отдельно от DISCORD_WEBHOOK_URL, который используется для алертов
    о блокировке axes (cartoons/signals.py) - читает свой собственный
    DISCORD_LOG_WEBHOOK_URL, поэтому логи ошибок могут идти в другой
    канал, чем уведомления о блокировках, или быть отключены
    независимо простым отсутствием этой переменной.

    URL вебхука читается из settings при каждом вызове, а не
    запекается на момент настройки LOGGING, поскольку
    local_settings.py (где он реально задаётся) импортируется уже
    после определения LOGGING.
    """

    def emit(self, record):
        webhook_url = getattr(settings, 'DISCORD_LOG_WEBHOOK_URL', None)
        if not webhook_url:
            return

        try:
            summary = safe_summary(record)
        except Exception:
            summary = 'запись %s (подробности не разобраны)' % record.levelname

        color = 0xff0000 if record.levelno >= logging.ERROR else 0xffaa00
        payload = {
            'embeds': [{
                'title': f'{record.levelname}: {record.name}',
                'description': (
                    f'{summary}\nПодробности - в logs/django.log на сервере'),
                'color': color,
            }],
        }

        try:
            requests.post(webhook_url, json=payload, timeout=5)
        except Exception:
            # Обработчик логирования никогда не должен быть причиной
            # падения запроса - если Discord недоступен, просто
            # отбрасываем запись лога.
            pass
