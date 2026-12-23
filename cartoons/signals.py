import requests
import logging
from django.dispatch import receiver
from axes.signals import user_locked_out
from django.core.mail import send_mail
from django.conf import settings
from django.urls import reverse
from django.utils import timezone

logger = logging.getLogger(__name__)


def send_discord_webhook(title, description, color=0xff0000,
                         mention_user_id=None):
    webhook_url = getattr(settings, 'DISCORD_WEBHOOK_URL', None)
    if not webhook_url:
        return

    # timeout: вебхук шлётся прямо из обработки входа - зависший Discord
    # не должен вешать запрос пользователя.
    # Если указан ID пользователя, отправляем отдельное сообщение с упоминанием
    if mention_user_id:
        mention_text = f"<@{mention_user_id}>"
        try:
            requests.post(webhook_url, data={'content': mention_text},
                          timeout=5)
        except Exception as e:
            logger.error(f"Discord mention error: {e}")

    # Теперь отправляем embed
    data = {
        "embeds": [{
            "title": title,
            "description": description,
            "color": color,
            "timestamp": timezone.now().isoformat(),
        }]
    }
    try:
        requests.post(webhook_url, json=data, timeout=5)
    except Exception as e:
        logger.error(f"Discord webhook error: {e}")


@receiver(user_locked_out)
def notify_lockout(sender, request, username, ip_address, **kwargs):
    """Сообщает о блокировке входа (axes) в Discord и на почту
    администратора - БЕЗ логина и IP: это персональные данные, а Discord
    и почтовый ящик администратора - сторонние (часто зарубежные)
    сервисы. Кого и откуда заблокировали - в админке, в журнале попыток
    входа axes: он хранится на нашем сервере."""
    now = timezone.now().strftime('%d.%m.%Y %H:%M UTC')
    log_url = (settings.SITE_URL
               + reverse('admin:axes_accessattempt_changelist'))
    subject = 'Блокировка входа на сайте'
    message = (f'Сработала блокировка после множества неудачных попыток '
               f'входа.\nВремя: {now}\nКого и откуда заблокировали - '
               f'в журнале попыток входа: {log_url}')
    discord_description = (f'**Время:** {now}\nКого и откуда - в журнале '
                           f'попыток входа: {log_url}')

    send_mail(subject, message, settings.DEFAULT_FROM_EMAIL, [
        settings.ADMIN_EMAIL], fail_silently=True)
    send_discord_webhook('🚨 Блокировка входа', discord_description,
                         color=0xff0000, mention_user_id=getattr(
                             settings, 'DISCORD_ADMIN_USER_ID', None))
