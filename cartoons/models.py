from django.db import models, router, transaction
import base64
import binascii
from django.contrib.auth.models import User
from django.core.serializers.json import DjangoJSONEncoder
import uuid
from django.utils import timezone
from datetime import timedelta


class UnicodeJSONEncoder(DjangoJSONEncoder):
    """Как обычный DjangoJSONEncoder, но не экранирует не-ASCII
    символы в \\uXXXX - иначе кириллица в JSON-полях (например,
    Cartoon.tags) хранится нечитаемыми escape-последовательностями и
    её невозможно найти обычным LIKE/icontains по сырому тексту поля
    (см. поиск - views.search())."""
    def __init__(self, *args, **kwargs):
        kwargs['ensure_ascii'] = False
        super().__init__(*args, **kwargs)


BACKGROUND_WHITE = '#ffffff'
BACKGROUND_BLACK = '#000000'
BACKGROUND_COLORS = (BACKGROUND_WHITE, BACKGROUND_BLACK)


def normalize_frame_backgrounds(raw, frames_count):
    """Список фонов ровно на frames_count кадров: неизвестные значения
    и недостающие хвостовые кадры - белые (так рисовались все мульты до
    появления фонов), лишние значения отбрасываются."""
    raw = raw if isinstance(raw, list) else []
    result = [c if c in BACKGROUND_COLORS else BACKGROUND_WHITE
              for c in raw[:frames_count]]
    result += [BACKGROUND_WHITE] * (frames_count - len(result))
    return result


class Cartoon(models.Model):
    title = models.CharField(max_length=100, verbose_name="Название")
    author = models.ForeignKey(User, on_delete=models.SET_NULL, null=True,
                               blank=True, related_name='cartoons')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    preview = models.ImageField(upload_to='cartoons/gifs/')
    frame_count = models.PositiveIntegerField(default=0, editable=False)
    # метаданные кадров
    fps = models.PositiveSmallIntegerField(default=12)
    description = models.TextField(
        max_length=1000, blank=True, verbose_name="Описание")
    tags = models.JSONField(
        default=list, blank=True, encoder=UnicodeJSONEncoder,
        verbose_name="Теги")
    views_count = models.PositiveIntegerField(
        default=0, verbose_name="Просмотры")
    author_last_seen_comments = models.DateTimeField(null=True, blank=True)
    is_pinned = models.BooleanField(
        default=False, verbose_name="Закреплён на странице автора")
    # Оригинал для этого мульта - если он сам является продолжением.
    # SET_NULL, а не CASCADE: удаление оригинала не должно утаскивать
    # за собой все продолжения.
    continuation_of = models.ForeignKey(
        'self', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='continuations', verbose_name="Оригинал")
    # Фон каждого кадра (#ffffff / #000000), параллельно frames_data.
    # Кадры прозрачные - фон подкладывается под них при сборке GIF, в
    # плеере и в редакторе. Пустой список у старых мультов = все белые;
    # читать через frame_backgrounds_full().
    frame_backgrounds = models.JSONField(
        default=list, blank=True, verbose_name="Фоны кадров")

    class Meta:
        ordering = ['-created_at']  # сортировка по новизне

    def __str__(self):
        return self.title

    def frame_backgrounds_full(self):
        count = len(self._pending_frames) if hasattr(self, "_pending_frames") else self.frame_count
        return normalize_frame_backgrounds(self.frame_backgrounds, count)

    @property
    def frames_data(self):
        """Полная последовательность для редактора и экспорта."""
        if hasattr(self, "_pending_frames"):
            return self._pending_frames
        if not self.pk or not self.frame_count:
            return []
        return [row.data_url() for row in self.frame_rows.order_by("position").iterator(chunk_size=8)]

    @frames_data.setter
    def frames_data(self, value):
        self._pending_frames = value

    def save(self, *args, **kwargs):
        fields = kwargs.get("update_fields")
        if not hasattr(self, "_pending_frames") or (fields is not None and "frames_data" not in fields):
            return super().save(*args, **kwargs)
        frames = self._pending_frames
        if not isinstance(frames, list):
            raise ValueError("Expected a list of frames")
        db = kwargs.get("using") or router.db_for_write(type(self), instance=self)
        if fields is not None:
            kwargs["update_fields"] = (set(fields) - {"frames_data"}) | {"frame_count", "updated_at"}
        with transaction.atomic(using=db):
            self.frame_count = len(frames)
            super().save(*args, **kwargs)
            CartoonFrame.replace(db, self.pk, frames)
        del self._pending_frames


class CartoonFrame(models.Model):
    cartoon = models.ForeignKey(Cartoon, related_name="frame_rows", on_delete=models.CASCADE)
    position = models.PositiveIntegerField()
    png = models.BinaryField()
    legacy = models.JSONField(null=True, editable=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["cartoon", "position"], name="unique_cartoon_frame")
        ]

    @classmethod
    def replace(cls, db, pk, frames):
        """Called inside the parent save transaction. Keep matching PNG rows."""
        rows = cls.objects.using(db).filter(cartoon_id=pk)
        spare = {}
        kept, obsolete = set(), set()
        for row in rows.iterator(chunk_size=8):
            value = row.data_url()
            if row.position < len(frames) and frames[row.position] == value:
                kept.add(row.position)
            else:
                obsolete.add(row.pk)
                if isinstance(value, str):
                    spare.setdefault(value, []).append(row.pk)

        moves, inserts = {}, []
        for pos, value in enumerate(frames):
            if pos in kept:
                continue
            candidates = spare.get(value) if isinstance(value, str) else None
            if candidates:
                moves[candidates.pop()] = pos
            else:
                inserts.append(pos)
        if moves:
            # Temporarily move out of the occupied range before a permutation.
            keys = list(moves)
            for start in range(0, len(keys), 400):
                rows.filter(pk__in=keys[start:start+400]).update(position=models.F("position") + 5000)
        discarded = list(obsolete.difference(moves))
        for start in range(0, len(discarded), 400):
            rows.filter(pk__in=discarded[start:start+400]).delete()
        for row_id, pos in moves.items():
            rows.filter(pk=row_id).update(position=pos)
        for start in range(0, len(inserts), 4):
            rows.bulk_create([cls.from_url(pk, i, frames[i]) for i in inserts[start:start+4]])

    @classmethod
    def from_url(cls, pk, position, value):
        row = cls(cartoon_id=pk, position=position)
        prefix = "data:image/png;base64,"
        if isinstance(value, str) and value.startswith(prefix):
            try:
                row.png = base64.b64decode(value[len(prefix):], validate=True)
                if row.data_url() == value and row.png:
                    return row
            except (ValueError, binascii.Error):
                pass
        row.png = b""
        row.legacy = value
        return row

    def data_url(self):
        if not self.png:
            return self.legacy
        return "data:image/png;base64," + base64.b64encode(self.png).decode("ascii")


class EmailVerificationToken(models.Model):
    user = models.OneToOneField(
        User,
        on_delete=models.CASCADE,
        related_name='verification_token'
        )
    token = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)  # новое поле
    expires_at = models.DateTimeField()

    def save(self, *args, **kwargs):
        if not self.expires_at:
            self.expires_at = timezone.now() + timedelta(hours=24)
        super().save(*args, **kwargs)

    def is_valid(self):
        return timezone.now() <= self.expires_at

    def __str__(self):
        return f"Token for {self.user.username}"


class CartoonLike(models.Model):
    cartoon = models.ForeignKey(Cartoon, on_delete=models.CASCADE,
                                related_name='likes')
    user = models.ForeignKey(User, on_delete=models.CASCADE,
                             null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['cartoon', 'user'],
                condition=models.Q(user__isnull=False),
                name='unique_cartoon_user_like'
            ),
        ]


class Comment(models.Model):
    # Комментарий относится либо к мульту (cartoon), либо к отдельной
    # странице сайта - сейчас это страницы конкурсов (page = имя конкурса,
    # см. views.contest). Ровно одно из двух заполнено.
    cartoon = models.ForeignKey(Cartoon, on_delete=models.CASCADE,
                                related_name='comments',
                                null=True, blank=True)
    page = models.CharField(max_length=50, blank=True, db_index=True)
    parent = models.ForeignKey('self', on_delete=models.CASCADE,
                               null=True, blank=True, related_name='replies')
    level = models.PositiveSmallIntegerField(default=0)
    author = models.ForeignKey(User, on_delete=models.SET_NULL,
                               null=True, blank=True)
    author_name = models.CharField(max_length=50, blank=True)
    text = models.TextField(max_length=2000)
    is_edited = models.BooleanField(default=False)
    is_pinned = models.BooleanField(default=False)
    is_deleted = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    likes_count = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(
                fields=['author', '-likes_count', '-created_at'],
                name='comment_author_popular_idx'),
            models.Index(
                fields=['cartoon', '-likes_count', '-created_at'],
                name='comment_cartoon_popular_idx'),
        ]

    def __str__(self):
        if self.cartoon_id is None:
            return f"Комментарий на странице «{self.page}»"
        return f"Комментарий к «{self.cartoon}»"

    def display_author(self):
        if self.author:
            pref = getattr(self.author, 'preference', None)
            if pref and pref.display_name:
                return pref.display_name
            return self.author.username
        return self.author_name or 'Аноним'


class CommentLike(models.Model):
    comment = models.ForeignKey(Comment, on_delete=models.CASCADE,
                                related_name='likes')
    user = models.ForeignKey(User, on_delete=models.CASCADE,
                             null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['comment', 'user'],
                condition=models.Q(user__isnull=False),
                name='unique_comment_user_like'
            ),
        ]


class UserPreference(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE,
                                related_name='preference')
    scary_theme_allowed = models.BooleanField(default=False)
    pumpkin_badge_allowed = models.BooleanField(default=False)
    editor_theme = models.CharField(max_length=10, default="site", choices=[
        ("site", "Как на сайте"), ("default", "Стандартная"), ("scary", "Страшная")])

    profile_theme = models.CharField(
        max_length=10, default='default',
        choices=[('default', 'По умолчанию'), ('scary', 'Страшная')])
    profile_badge = models.CharField(
        max_length=10, default='none',
        choices=[('none', 'Без значка'), ('pumpkin', 'Тыква')])

    @property
    def effective_editor_theme(self):
        if self.scary_theme_allowed and self.editor_theme != "site":
            return self.editor_theme
        return self.effective_theme

    @property
    def effective_theme(self):
        return ('scary' if self.scary_theme_allowed
                and self.profile_theme == 'scary' else 'default')

    @property
    def has_pumpkin_badge(self):
        return self.pumpkin_badge_allowed and self.profile_badge == 'pumpkin'

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(profile_theme='default') | models.Q(
                    profile_theme='scary', scary_theme_allowed=True),
                name='allowed_profile_theme'),
            models.CheckConstraint(
                condition=models.Q(editor_theme="site") | models.Q(
                    editor_theme__in=["default", "scary"], scary_theme_allowed=True),
                name="allowed_editor_theme"),
            models.CheckConstraint(
                condition=models.Q(profile_badge='none') | models.Q(
                    profile_badge='pumpkin', pumpkin_badge_allowed=True),
                name='allowed_profile_badge'),
        ]

    comment_sort = models.CharField(
        max_length=10,
        default='popular',
        choices=[('popular', 'По популярности'), ('newest', 'По новизне')]
    )
    avatar = models.ForeignKey(
        'Cartoon', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='used_as_avatar'
    )
    avatar_gif = models.ImageField(upload_to='avatars/', null=True, blank=True)
    rec_sort = models.CharField(max_length=20, default='trending')
    rec_author_filter = models.BooleanField(default=False)
    index_sort = models.CharField(max_length=20, default='trending')
    # Отображаемое имя - показывается вместо C-key (User.username)
    # везде, где виден пользователь (комментарии, страница профиля и
    # т.д.). Не задано - показывается C-key. В отличие от C-key, не
    # ограничено требованиями к нику - только длиной.
    display_name = models.CharField(
        max_length=15, blank=True, default='', verbose_name="Отображаемое имя")
    description = models.TextField(
        max_length=1000, blank=True, default='', verbose_name="О себе")
    # Ставится только вручную в админке - не через какой-либо
    # пользовательский запрос.
    is_troll = models.BooleanField(
        default=False, verbose_name="Тролль",
        help_text="Комментарии показываются с кнопкой \"заблокировать\" "
                  "всем, а не только автору мульта.")
    # Режим комбинирования тегов-фильтров в поиске: И (нужны все теги)
    # или ИЛИ (достаточно любого). Переключается кнопкой в поисковой
    # строке, запоминается за авторизованным пользователем.
    search_tag_mode = models.CharField(
        max_length=3, default='and',
        choices=[('and', 'И'), ('or', 'ИЛИ')],
        verbose_name="Режим сочетания тегов в поиске")


class UserBlock(models.Model):
    blocker = models.ForeignKey(
        User, on_delete=models.CASCADE, related_name='blocked_users')
    blocked = models.ForeignKey(
        User, on_delete=models.CASCADE, related_name='blocked_by_users')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [('blocker', 'blocked')]


class UserNote(models.Model):
    author = models.ForeignKey(User, on_delete=models.CASCADE,
                               related_name='authored_notes')
    about = models.ForeignKey(User, on_delete=models.CASCADE,
                              related_name='notes_about')
    text = models.TextField(max_length=256, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = [('author', 'about')]


class CartoonView(models.Model):
    cartoon = models.ForeignKey(Cartoon, on_delete=models.CASCADE,
                                related_name='unique_views')
    user = models.ForeignKey(User, on_delete=models.CASCADE,
                             related_name='viewed_cartoons')

    class Meta:
        unique_together = [('cartoon', 'user')]


class ContestAppearance(models.Model):
    """Тема конкретного конкурса, заданная суперпользователем."""
    slug = models.SlugField(max_length=255, primary_key=True)
    theme = models.CharField(
        max_length=10, default='default',
        choices=[('default', 'По умолчанию'), ('scary', 'Страшная')])

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(theme__in=['default', 'scary']),
                name='valid_contest_theme'),
        ]


class SiteSettings(models.Model):
    """Синглтон (всегда pk=1) с общесайтовыми настройками, которые
    задаёт админ - пока только аватар по умолчанию для пользователей,
    которые не выбрали свой."""
    default_avatar_gif = models.ImageField(
        upload_to='avatars/', null=True, blank=True,
        verbose_name="Аватар по умолчанию")

    class Meta:
        verbose_name = "Настройки сайта"
        verbose_name_plural = "Настройки сайта"

    def __str__(self):
        return "Настройки сайта"

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)


class AccountAccessLog(models.Model):
    """Одна строка на пару (пользователь, IP), с которой он заходил
    на сайт - помогает админу увидеть все IP конкретного аккаунта и,
    наоборот, все аккаунты, заходившие с конкретного IP (мультиаккаунты,
    обход бана). device_id - id из cookie-файла (см. middleware.py),
    user_agent - строка браузера, обе сохраняются "как есть", без
    попытки собрать из них надёжный отпечаток устройства."""
    user = models.ForeignKey(
        User, on_delete=models.CASCADE, related_name='access_logs')
    ip_address = models.GenericIPAddressField(verbose_name="IP-адрес")
    device_id = models.CharField(max_length=36, blank=True, default='')
    user_agent = models.CharField(max_length=255, blank=True, default='')
    first_seen = models.DateTimeField(auto_now_add=True)
    last_seen = models.DateTimeField(auto_now=True)
    visit_count = models.PositiveIntegerField(default=1)

    class Meta:
        unique_together = [('user', 'ip_address')]
        verbose_name = "Запись о входе"
        verbose_name_plural = "Записи о входах (IP/устройства)"

    def __str__(self):
        return f"{self.user.username} - {self.ip_address}"


class BannedIdentifier(models.Model):
    """IP-адрес или device_id (см. AccountAccessLog), забаненный
    вручную в админке - блокирует доступ к сайту с этого
    идентификатора (см. middleware.py), независимо от того, под
    каким аккаунтом или вообще без входа пытаются зайти."""
    KIND_IP = 'ip'
    KIND_DEVICE = 'device'
    KIND_CHOICES = [
        (KIND_IP, 'IP-адрес'),
        (KIND_DEVICE, 'Device ID (cookie)'),
    ]
    kind = models.CharField(max_length=10, choices=KIND_CHOICES)
    value = models.CharField(max_length=100, verbose_name="Значение")
    reason = models.CharField(
        max_length=255, blank=True, verbose_name="Причина")
    banned_by = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True)
    banned_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [('kind', 'value')]
        verbose_name = "Бан по IP/устройству"
        verbose_name_plural = "Баны по IP/устройствам"

    def __str__(self):
        return f"{self.get_kind_display()}: {self.value}"


class Favorite(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE,
                             related_name='favorites')
    cartoon = models.ForeignKey(Cartoon, on_delete=models.CASCADE,
                                related_name='favorited_by')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [('user', 'cartoon')]
        ordering = ['-created_at']


class RateLimitLock(models.Model):
    """До 256 строк для сериализации запросов без хранения IP."""
    slot = models.PositiveSmallIntegerField(primary_key=True)


class RateLimitEvent(models.Model):
    """Одно совершённое действие для ограничения частоты запросов (см.
    cartoons/ratelimit.py): key - "действие:кто" (аккаунт или IP).
    Хранится в базе, а не в кэше: на хостинге несколько процессов
    Django, у каждого был бы свой счётчик. Старые записи удаляются
    сами (ratelimit.py), их хватает на сутки."""
    key = models.CharField(max_length=150)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        indexes = [
            models.Index(fields=['key', 'created_at'],
                         name='ratelimit_key_time_idx'),
            models.Index(fields=['created_at'], name='ratelimit_time_idx'),
        ]


class FrameUpload(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.CharField(max_length=100)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    total_bytes = models.PositiveBigIntegerField(default=0)


class UploadedPNG(models.Model):
    upload = models.ForeignKey(FrameUpload, related_name="parts", on_delete=models.CASCADE)
    position = models.PositiveIntegerField()
    png = models.BinaryField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["upload", "position"], name="unique_upload_part")
        ]
