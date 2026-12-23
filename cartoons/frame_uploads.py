"""Session-scoped binary PNG staging for Animate FX publications."""
import base64
import json
import uuid
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_POST

from . import ratelimit
from .models import FrameUpload, UploadedPNG
from .utils import FRAME_PREFIX, validate_frames


def limit():
    return getattr(settings, "CARTOON_MAX_BYTES", 100 * 1024 * 1024)


def cutoff():
    return timezone.now() - timedelta(hours=1)


def owner(request):
    if "frame_owner" not in request.session:
        request.session["frame_owner"] = uuid.uuid4().hex
    return f"{request.user.pk}:{request.session['frame_owner']}"


def active(request):
    try:
        key = uuid.UUID(request.POST.get("batch", ""))
    except ValueError:
        raise ValueError("Неверный номер загрузки") from None
    return FrameUpload.objects.filter(pk=key, owner=owner(request), created_at__gte=cutoff())


def data_url(raw):
    return FRAME_PREFIX + base64.b64encode(raw).decode("ascii")


@require_POST
def stage(request):
    if request.POST.get("action") == "begin":
        limited = ratelimit.hit(request, "cartoon_upload")
        if limited:
            return JsonResponse({"error": limited}, status=429)
        FrameUpload.objects.filter(created_at__lt=cutoff()).delete()
        batch = FrameUpload.objects.create(owner=owner(request))
        return JsonResponse({"batch": str(batch.pk)})

    try:
        query = active(request)
        index = int(request.POST.get("part", ""))
    except ValueError:
        return JsonResponse({"error": "Неверные данные загрузки"}, status=400)
    file = request.FILES.get("png")
    if not file or not 0 <= index < 5000:
        return JsonResponse({"error": "Не указан кадр"}, status=400)
    if file.size > limit():
        return JsonResponse({"error": "Кадр слишком большой"}, status=413)
    if not query.exists():
        return JsonResponse({"error": "Загрузка недоступна или истекла"}, status=404)
    raw = file.read()
    error = validate_frames([data_url(raw)])
    if error:
        return JsonResponse({"error": error}, status=400)
    with transaction.atomic():
        batch = query.select_for_update().first()
        if not batch:
            return JsonResponse({"error": "Загрузка завершена"}, status=409)
        prior = batch.parts.filter(position=index).first()
        if prior:
            if prior.png != raw:
                return JsonResponse({"error": "Конфликт данных кадра"}, status=409)
        else:
            if batch.total_bytes + len(raw) > limit():
                return JsonResponse({"error": "Мульт слишком большой"}, status=413)
            UploadedPNG.objects.create(upload=batch, position=index, png=raw)
            batch.total_bytes += len(raw)
            batch.save(update_fields=["total_bytes"])
    return JsonResponse({"part": index})


def assemble(request, cartoon):
    try:
        plan = json.loads(request.POST["frame_plan"])
    except (ValueError, RecursionError):
        raise ValueError("Повреждён список кадров") from None
    if not isinstance(plan, list) or not 1 <= len(plan) <= 5000 or any(
        type(ref) is not int or not -5000 <= ref < 5000 for ref in plan
    ):
        raise ValueError("Неверный список кадров")
    batch = active(request).first()
    if not batch:
        raise ValueError("Загрузка недоступна или истекла")
    old = cartoon.frames_data if cartoon else []
    new = {part.position: data_url(part.png) for part in batch.parts.iterator(chunk_size=4)}
    result = []
    size = 0
    for ref in plan:
        if ref < 0:
            value = new.get(-1 - ref)
        else:
            value = old[ref] if ref < len(old) else None
        if not isinstance(value, str):
            raise ValueError("Не хватает кадров для сохранения")
        size += len(value) + 4
        if size > limit():
            raise ValueError("Мульт слишком большой")
        result.append(value)
    return batch, result, size
