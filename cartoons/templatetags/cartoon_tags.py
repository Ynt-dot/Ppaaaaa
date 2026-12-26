import os
from django.conf import settings

from django import template
from django.contrib.staticfiles import finders
from django.db.models import Count
from django.template.loader import render_to_string
from django.templatetags.static import static
from django.urls import reverse
from django.utils import timezone
from django.utils.safestring import mark_safe
from django.utils.html import format_html

from cartoons.models import Cartoon

register = template.Library()


@register.simple_tag(takes_context=True)
def legacy_afx(context):
    """Temporary bridge for the verified, immutable v1.0.2 standalone markup."""
    request = context["request"]
    html = (settings.BASE_DIR / "components/AnimateFX/web/index.html").read_text(encoding="utf-8")
    body = html.split("</header>", 1)[1].split("<script", 1)[0]
    if not request.user.is_authenticated:
        start = body.rindex('<div class="tool-group">', 0, body.index('id="import-file"'))
        body = body[:start] + body[body.index("</div>", start) + 6:]
    else:
        body = body.replace(".ppaaaaa,.2p5a", ",".join(context["file_extensions"]))
    if not request.user.is_authenticated or context.get("continuation_of"):
        start = body.index('<label for="file-extension"')
        body = body[:start] + body[body.index("</select>", start) + 9:]
        start = body.index('<button type="button" class="btn btn-outline-light" id="export-file"')
        body = body[:start] + body[body.index("</button>", start) + 9:]
    scary = context["page_theme"] == "scary"
    if scary:
        for before, after in zip(("#81d9ff", "#238b57", "#f9d487", "#be2949"),
                                 ("#ff7518", "#6b2d8c", "#7fff00", "#8a0303")):
            body = body.replace(before, after)
        for title, color in zip(("Ледяной голубой", "Хвойный зелёный", "Золотой", "Клюквенный"),
                                ("Оранжевый", "Фиолетовый", "Ядовито-зелёный", "Бордовый")):
            body = body.replace(f'title="{title}"', f'title="{color}"')
    if context.get("initial_ink") == "#000000":
        body = body.replace('data-color="#ffffff" style="background: #ffffff;" title="Белый"',
                            'data-color="#000000" style="background: #000000;" title="Чёрный"')
    label = "Выпустить в ночь" if scary else "Подарить миру"
    body = body.replace("Отмена</button>", 'Отмена</button><button type="button" '
                        f'class="btn btn-primary" id="confirm-save">{label}</button>')
    # Insert escaped data only after all transformations of trusted static HTML.
    before, after = body.split('data-owner="local" data-project="standalone"', 1)
    rest, keys = after.split('<p><strong>Горячие клавиши', 1)
    info = render_to_string("cartoons/_editor_information.html", context.flatten(), request=request)
    return format_html('{}data-owner="{}" data-project="{}/{}"{}{}<p><strong>Горячие клавиши{}',
                       mark_safe(before), request.user.pk or "guest",
                       getattr(context.get("cartoon"), "pk", "new"), context.get("continuation_of", 0),
                       mark_safe(rest), mark_safe(info), mark_safe(keys))


@register.simple_tag(takes_context=True)
def legacy_px(context):
    """Reuse the locked 1.0.4 UI until a release with PX API is pinned."""
    html = (settings.BASE_DIR / "components/Panetix/web/index.html").read_text(encoding="utf-8")
    # Only literal markup from the verified release is trusted. No template evaluation.
    main = html.split('<main class="panetix-player">', 1)[1].split("</main>", 1)[0]
    if not context.get("frame_count"):
        extensions = context["file_extensions"]
        main = main.replace(".ppaaaaa / .2p5a", " / ".join(extensions))
        main = main.replace(".ppaaaaa,.2p5a", ",".join(extensions))
        return format_html('<main class="panetix-player">{}</main>', mark_safe(main))
    card = main[main.index('<div class="card '):main.index('<h2 ')]
    before, after = card.split('<div class="panetix-stage">', 1)
    return format_html(
        '{}<div class="panetix-stage" data-url="{}" data-count="{}" data-version="{}" data-fps="{}">{}',
        mark_safe(before), reverse("cartoon_frame", args=[context["cartoon"].pk]),
        str(context["frame_count"]), context["frame_version"], str(context["cartoon"].fps),
        mark_safe(after),
    )


def balanced_row_sizes(count, per_row=4):
    """Размеры рядов сетки: полные ряды по per_row, но без одинокого
    хвоста - остаток 1 превращается в 3+2, остаток 2 - в 3+3 (для
    per_row=4: 5 -> [3, 2], 6 -> [3, 3], 9 -> [4, 3, 2])."""
    if count <= per_row:
        return [count] if count else []
    full, rest = divmod(count, per_row)
    if rest in (1, 2):
        return [per_row] * (full - 1) + [per_row - 1, rest + 1]
    return [per_row] * full + ([rest] if rest else [])


@register.simple_tag(takes_context=True)
def cartoons(context, *pks):
    """{% cartoons 12 34 56 %} - сетка карточек выбранных мультов, как в
    поиске, в указанном порядке. Для страниц конкурсов (их HTML
    рендерится как шаблон, см. views.contest). Несуществующие номера
    молча пропускаются - удалённый мульт не ломает страницу."""
    ids = []
    for pk in pks:
        try:
            ids.append(int(pk))
        except (TypeError, ValueError):
            continue
    found = {
        c.pk: c for c in Cartoon.objects.filter(pk__in=ids)
        .select_related('author', 'author__preference')
        .annotate(unique_views_count=Count('unique_views', distinct=True))
    }
    items = [found[i] for i in ids if i in found]
    # Перенос строки (на широком экране) после каждого ряда, кроме
    # последнего - иначе неполные ряды из balanced_row_sizes слиплись бы.
    breaks, end = set(), 0
    for size in balanced_row_sizes(len(items))[:-1]:
        end += size
        breaks.add(end - 1)
    return mark_safe(render_to_string(
        'cartoons/_cartoon_grid.html',
        {'cartoons': [(c, i in breaks) for i, c in enumerate(items)]},
        request=context.get('request')))


@register.simple_tag(takes_context=True)
def static_v(context, path):
    """{% static %} с версией ?v=<mtime файла>. У нашей статики нет хэшей
    в именах, и браузер мог держать старый JS при новом шаблоне - с
    версией адрес меняется при каждом изменении файла."""
    url = static(path)
    request = context.get("request")
    local = request.META.get("runlocal") if request is not None else None
    if isinstance(local, dict):
        asset = local["local_file"](path)
        if asset:
            return f"{url}?v=dev-{asset.stat().st_mtime_ns}"
    full_path = finders.find(path)
    if not full_path:
        return url
    return f'{url}?v={int(os.path.getmtime(full_path))}'


# Тег хэллоуинского ивента и его частые варианты написания; сравниваем
# без регистра и без ведущей решётки.
HALLOWEEN_TAGS = {'хэллоуин', 'хеллоуин', 'halloween'}


@register.filter
def is_halloween_event(cartoon):
    """Мульт участвует в ивенте #хэллоуин - для подсветки карточки."""
    tags = getattr(cartoon, 'tags', None)
    if not isinstance(tags, list):
        return False
    return any(isinstance(t, str) and t.strip().lstrip('#').lower()
               in HALLOWEEN_TAGS for t in tags)


@register.filter
def display_name(user):
    if not user:
        return ''
    pref = getattr(user, 'preference', None)
    if pref and pref.display_name:
        return pref.display_name
    return user.username


@register.simple_tag
def decorated_name(user):
    name = display_name(user)
    pref = getattr(user, 'preference', None)
    if pref and pref.has_pumpkin_badge:
        return format_html('<span class="pumpkin-user">{}</span>', name)
    return name


@register.filter
def profile_url(user):
    if not user:
        return ''
    return reverse('user_profile', args=[user.username])


@register.filter
def time_ago(dt):
    if not dt:
        return ''
    now = timezone.now()
    diff = int((now - dt).total_seconds())
    if diff < 60:
        return 'только что'
    if diff < 3600:
        return f'{diff // 60}м назад'
    if diff < 86400:
        return f'{diff // 3600}ч назад'
    if diff < 604800:
        return f'{diff // 86400}д назад'
    if diff < 2592000:
        return f'{diff // 604800}н назад'
    if diff < 31536000:
        return f'{diff // 2592000}мес назад'
    return f'{diff // 31536000}г назад'
