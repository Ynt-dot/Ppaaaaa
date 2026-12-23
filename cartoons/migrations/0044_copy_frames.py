import base64
import binascii

from django.db import migrations, transaction


PREFIX = "data:image/png;base64,"


def pack(Frame, pk, position, value):
    if isinstance(value, str) and value.startswith(PREFIX):
        try:
            raw = base64.b64decode(value[len(PREFIX):], validate=True)
            if raw and PREFIX + base64.b64encode(raw).decode("ascii") == value:
                return Frame(cartoon_id=pk, position=position, png=raw)
        except (ValueError, binascii.Error):
            pass
    return Frame(cartoon_id=pk, position=position, png=b"", legacy=value)


def unpack(row):
    return PREFIX + base64.b64encode(row.png).decode("ascii") if row.png else row.legacy


def transfer(apps, editor, reverse=False):
    db = editor.connection.alias
    cartoons = apps.get_model("cartoons", "Cartoon").objects.using(db)
    frames = apps.get_model("cartoons", "CartoonFrame").objects.using(db)
    # MySQL buffers query results, so fetch identifiers separately from payloads.
    for pk in cartoons.order_by("pk").values_list("pk", flat=True).iterator():
        with transaction.atomic(using=db):
            item = cartoons.select_for_update().get(pk=pk)
            rows = frames.filter(cartoon_id=pk).order_by("position")
            if reverse:
                values = [unpack(row) for row in rows]
                if len(values) != item.frame_count:
                    raise RuntimeError(f"Incomplete frames for {pk}")
                cartoons.filter(pk=pk).update(frames_data=values)
                continue
            values = item.frames_data
            if values == {}:
                values = []
            if not isinstance(values, list):
                raise ValueError(f"Unexpected frames_data for {pk}")
            rows.delete()
            for i, value in enumerate(values):
                pack(frames.model, pk, i, value).save(using=db)
            if rows.count() != len(values) or any(
                row.position != i or unpack(row) != values[i]
                for i, row in enumerate(rows.iterator(chunk_size=4))
            ):
                raise RuntimeError(f"Frame verification failed for {pk}")
            cartoons.filter(pk=pk).update(frame_count=len(values))


def restore(apps, editor):
    transfer(apps, editor, reverse=True)


class Migration(migrations.Migration):
    atomic = False
    dependencies = [("cartoons", "0043_frame_table")]
    operations = [migrations.RunPython(transfer, restore)]
