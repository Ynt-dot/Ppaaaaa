import base64
import binascii
from PIL import Image, ImageColor, UnidentifiedImageError
from io import BytesIO
from django.core.files.base import ContentFile
from django.core.mail import send_mail
from django.core.mail.utils import DNS_NAME
from django.urls import reverse
from django.conf import settings
from .models import EmailVerificationToken
from django.utils import timezone

# На некоторых Windows-машинах socket.getfqdn() возвращает имя хоста
# с точкой в конце (например "FLTP-5i5-8512."), что ломает IDNA-кодек
# при установке SMTP-соединения. Проверяем и подменяем на 'localhost'.
try:
    DNS_NAME.get_fqdn()
except UnicodeEncodeError:
    DNS_NAME._fqdn = 'localhost'


# Кадр редактора - PNG в data:URL, не больше холста 3000x2000.
FRAME_PREFIX = 'data:image/png;base64,'
MAX_FRAME_SIZE = (3000, 2000)


def validate_frames(frames):
    """Проверяет присланные редактором кадры. Возвращает текст ошибки
    или None. Каждый кадр обязан быть data:image/png;base64 с настоящим
    PNG не больше MAX_FRAME_SIZE: иначе в базу попала бы произвольная
    строка (она выводится на страницы мульта и в редактор), а сервер
    разбирал бы любые форматы Pillow и "бомбы" - крошечный файл с
    огромным заявленным размером. Проверяем размер до распаковки,
    затем читаем пиксели, чтобы обнаружить обрыв данных."""
    if not isinstance(frames, list) or not frames:
        return 'Нет кадров'
    for number, frame in enumerate(frames, start=1):
        if not isinstance(frame, str) or not frame.startswith(FRAME_PREFIX):
            return f'Кадр {number}: неверный формат'
        try:
            raw = base64.b64decode(frame[len(FRAME_PREFIX):], validate=True)
            with Image.open(BytesIO(raw), formats=['PNG']) as img:
                width, height = img.size
                if width > MAX_FRAME_SIZE[0] or height > MAX_FRAME_SIZE[1]:
                    return f"Кадр {number}: слишком большой размер"
                img.load()
        except (binascii.Error, ValueError, OSError, SyntaxError, UnidentifiedImageError,
                Image.DecompressionBombError):
            return f'Кадр {number}: повреждённая картинка'
    return None


def _shrink_frame(img, size):
    """Уменьшает прозрачный RGBA-кадр до size. Кадры редактора - 3000x2000,
    ровно в 5 раз больше GIF: для кратного размера - быстрый reduce()
    (в ~2.5 раза быстрее LANCZOS, на сохранении длинного мульта это
    секунды; результат совпадает с точностью до единиц яркости).
    Прозрачность Pillow учитывает сам - тёмной каймы вокруг светлых
    штрихов не будет (см. ShrinkFrameTests). Остальные размеры - как
    раньше, через LANCZOS."""
    factor = img.width // size[0]
    if factor > 1 and img.size == (size[0] * factor, size[1] * factor):
        return img.reduce(factor)
    return img.resize(size, Image.LANCZOS)


def create_gif_from_frames(frames_data, fps=12, max_frames=None,
                           backgrounds=None):
    """
    frames_data: список строк dataURL (base64)
    fps: кадров в секунду
    max_frames: максимальное количество кадров для GIF (None = все)
    backgrounds: фоны кадров (#rrggbb), параллельно frames_data - кадры
        прозрачные, это их подложка; нет значения для кадра - белый
    возвращает ContentFile с GIF
    """
    if max_frames is not None:
        frames_data = frames_data[:max_frames]
    backgrounds = list(backgrounds or [])

    GIF_SIZE = (600, 400)

    images = []
    for i, data_url in enumerate(frames_data):
        bg_rgb = ImageColor.getrgb(
            backgrounds[i] if i < len(backgrounds) else '#ffffff')
        format, imgstr = data_url.split(';base64,')
        image_data = base64.b64decode(imgstr)
        # только PNG: кадры заранее проверены validate_frames
        img = Image.open(BytesIO(image_data), formats=['PNG']).convert('RGBA')
        if img.size != GIF_SIZE:
            img = _shrink_frame(img, GIF_SIZE)
        canvas = Image.new('RGB', GIF_SIZE, bg_rgb)
        canvas.paste(img, (0, 0), img)
        images.append(canvas)

    if not images:
        return None

    gif_buffer = BytesIO()
    duration = int(1000 / fps)
    images[0].save(
        gif_buffer,
        format='GIF',
        save_all=True,
        append_images=images[1:],
        duration=duration,
        loop=0,
        optimize=False
    )
    gif_buffer.seek(0)
    return ContentFile(gif_buffer.read(), name='animation.gif')


def create_avatar_gif(source_path, left_n, top_n, right_n, bottom_n, size=200):
    """
    Обрезает каждый кадр исходного GIF по заданному нормализованному
    прямоугольнику и возвращает квадратный ContentFile GIF размером
    `size x size` пикселей.

    left_n, top_n, right_n, bottom_n заданы в [0, 1] относительно
    размеров изображения.
    """
    images = []
    durations = []
    # источник - превью мульта, его собирает сам сервер (GIF)
    with Image.open(source_path, formats=['GIF']) as src:
        try:
            n_frames = src.n_frames
        except Exception:
            n_frames = 1
        for i in range(n_frames):
            src.seek(i)
            frame = src.copy().convert('RGBA')
            bg = Image.new('RGB', frame.size, (255, 255, 255))
            bg.paste(frame, mask=frame.split()[3])
            w, h = bg.size
            left = max(0, int(round(left_n * w)))
            top = max(0, int(round(top_n * h)))
            right = min(w, int(round(right_n * w)))
            bottom = min(h, int(round(bottom_n * h)))
            cropped = bg.crop((left, top, right, bottom))
            resized = cropped.resize((size, size), Image.LANCZOS)
            images.append(resized)
            durations.append(src.info.get('duration', 100))
    buf = BytesIO()
    if len(images) == 1:
        images[0].save(buf, format='GIF')
    else:
        images[0].save(
            buf, format='GIF',
            save_all=True, append_images=images[1:],
            duration=durations, loop=0, optimize=False,
        )
    buf.seek(0)
    return ContentFile(buf.read(), name='avatar.gif')


def send_verification_email(user):
    # Создаём или обновляем токен для пользователя
    token, created = EmailVerificationToken.objects.update_or_create(
        user=user,
        defaults={'expires_at': timezone.now() + timezone.timedelta(hours=24)}
    )

    verification_url = reverse('verify_email', kwargs={'token': token.token})
    full_url = f"{settings.SITE_URL}{verification_url}"

    subject = 'Подтверждение email на сайте Ппааааа'
    message = f"""
    Здравствуйте, {user.username}!

    Для подтверждения вашего email перейдите по ссылке:
    {full_url}

    Ссылка действительна 24 часа.

    Если вы не регистрировались на нашем сайте, просто проигнорируйте это пись\
мо.
    """

    html_message = f"""
    <html>
    <body>
        <h2>Здравствуйте, {user.username}!</h2>
        <p>Для подтверждения вашего email нажмите на кнопку ниже:</p>
        <p>
            <a href="{full_url}" style="background-color: #4CAF50; color: whit\
e; padding: 10px 20px; text-decoration: none; border-radius: 5px;">
                Подтвердить email
            </a>
        </p>
        <p>Или скопируйте ссылку: <a href="{full_url}">{full_url}</a></p>
        <p>Ссылка действительна 24 часа.</p>
        <p>Если вы не регистрировались, просто проигнорируйте это письмо.</p>
    </body>
    </html>
    """

    send_mail(
        subject,
        message,
        settings.DEFAULT_FROM_EMAIL,
        [user.email],
        html_message=html_message,
        fail_silently=False,
    )
    return token
