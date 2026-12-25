"""Server-side writer for the Animate FX .ppaaaaa format 1.0.

The browser codec remains the reference importer. This adapter exists so
published-cartoon downloads can be authorized and served by Django.
"""
import base64
import binascii
import json
import re
import struct
import tempfile
import zipfile
from io import BytesIO

from django.conf import settings
from PIL import Image, UnidentifiedImageError

from .utils import FRAME_PREFIX, MAX_FRAME_SIZE

FORMAT_VERSION = "1.0"
EXTENSIONS = (".ppaaaaa", ".2p5a", ".tpfa", ".pp5a", ".ppfa")
MAX_ARCHIVE = 256 * 1024 * 1024
MAX_FRAME = 32 * 1024 * 1024
MAX_FRAMES = 5000


class ExportError(ValueError):
    """The stored cartoon cannot be represented in the supported format."""


def pinned_editor_version():
    """Compatibility target for this download, not the original drawing app."""
    try:
        lock = json.loads((settings.BASE_DIR / "components.json").read_text(encoding="utf-8"))
        tag = lock["components"]["AnimateFX"]["tag"]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise ExportError("Не удалось определить закреплённую версию AnimateFX.") from exc
    pattern = rf"v{re.escape(FORMAT_VERSION)}\.(0|[1-9][0-9]{{0,15}})"
    match = re.fullmatch(pattern, tag) if isinstance(tag, str) else None
    if not match or int(match[1]) > 2**53 - 1:
        raise ExportError("Тег AnimateFX несовместим с форматом серверного экспорта.")
    return tag[1:]


def _limited_string(value, limit):
    # The browser specification measures string length in UTF-16 units.
    # Decode with ignore only to avoid splitting a final surrogate pair.
    if not isinstance(value, str):
        return ''
    return value.encode('utf-16-le', errors='replace')[:2 * limit].decode(
        'utf-16-le', errors='ignore')


def _frame_dimensions(value):
    if (not isinstance(value, str) or not value.startswith(FRAME_PREFIX)
            or len(value) - len(FRAME_PREFIX) > 4 * ((MAX_FRAME + 2) // 3)):
        raise ExportError('Недопустимый размер или формат кадра.')
    try:
        # Inspect the PNG signature and IHDR before allocating decoded bytes.
        header = base64.b64decode(value[len(FRAME_PREFIX):len(FRAME_PREFIX) + 32],
                                  validate=True)
        if (len(header) != 24 or header[:8] != b'\x89PNG\r\n\x1a\n'
                or header[8:16] != b'\x00\x00\x00\x0dIHDR'):
            raise ExportError('Некорректный заголовок PNG.')
        width, height = struct.unpack('>II', header[16:24])
        if not (1 <= width <= MAX_FRAME_SIZE[0] and 1 <= height <= MAX_FRAME_SIZE[1]):
            raise ExportError('Недопустимое разрешение кадра.')
        return width, height
    except binascii.Error as exc:
        raise ExportError('Повреждённый кадр.') from exc


def _encode_frame(value, size):
    try:
        raw = base64.b64decode(value[len(FRAME_PREFIX):], validate=True)
        if len(raw) > MAX_FRAME:
            raise ExportError('Кадр слишком большой.')
        with Image.open(BytesIO(raw), formats=['PNG']) as source:
            source.load()
            # Re-encode as static 8-bit RGBA with no ancillary metadata.
            # Legacy frames of differing sizes follow the original canvas.
            with source.convert('RGBA') as frame:
                frame.info.clear()
                if frame.size != size:
                    with frame.resize(size, Image.Resampling.BILINEAR) as resized:
                        resized.info.clear()
                        target = BytesIO()
                        resized.save(target, format='PNG', compress_level=6)
                else:
                    target = BytesIO()
                    frame.save(target, format='PNG', compress_level=6)
                return target.getvalue()
    except ExportError:
        raise
    except (binascii.Error, ValueError, OSError, SyntaxError,
            UnidentifiedImageError, Image.DecompressionBombError) as exc:
        raise ExportError('Повреждённый кадр.') from exc


def download_filename(cartoon, extension):
    title = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', cartoon.title).strip(' .')
    return (_limited_string(title, 100) or f'cartoon-{cartoon.pk}') + extension


def write_cartoon_archive(cartoon):
    """Return a seekable ZIP32 spool, closed by caller/FileResponse."""
    editor_version = pinned_editor_version()
    frames = cartoon.frames_data
    if not isinstance(frames, list) or not 1 <= len(frames) <= MAX_FRAMES:
        raise ExportError('Нет кадров или превышен лимит формата.')
    dimensions = [_frame_dimensions(value) for value in frames]
    size = dimensions[0]
    if any(dim != size for dim in dimensions):
        size = MAX_FRAME_SIZE
    if type(cartoon.fps) is not int or not 1 <= cartoon.fps <= 30:
        raise ExportError('Недопустимое значение FPS.')
    tags = cartoon.tags if isinstance(cartoon.tags, list) else []
    title = _limited_string(cartoon.title, 100)
    metadata = {
        'format_version': FORMAT_VERSION,
        "editor": {"name": "Animate FX", "version": editor_version},
        'title': title if title.strip() else f'Мульт {cartoon.pk}',
        'description': _limited_string(cartoon.description, 1000),
        'tags': [tag for value in tags[:20]
                 if (tag := _limited_string(value, 30)).strip()],
        'fps': cartoon.fps,
        'width': size[0], 'height': size[1],
        'frame_count': len(frames),
        'frame_backgrounds': cartoon.frame_backgrounds_full(),
    }
    data = json.dumps(metadata, ensure_ascii=False).encode('utf-8')
    # Avoid keeping a large ZIP in memory or exposing an incomplete archive.
    spool = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024, mode='w+b')
    try:
        total = len(data)
        with zipfile.ZipFile(spool, 'w', compression=zipfile.ZIP_STORED,
                             allowZip64=False) as archive:
            archive.writestr('metadata.json', data)
            for index, value in enumerate(frames, start=1):
                frame = _encode_frame(value, size)
                total += len(frame)
                if len(frame) > MAX_FRAME or total > MAX_ARCHIVE:
                    raise ExportError('Превышен лимит размера формата.')
                archive.writestr(f'frames/{index:06d}.png', frame)
        if spool.tell() > MAX_ARCHIVE:
            raise ExportError('Архив слишком большой.')
        spool.seek(0)
        return spool
    except BaseException:
        spool.close()
        raise
