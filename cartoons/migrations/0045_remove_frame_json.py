from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("cartoons", "0044_copy_frames")]
    operations = [migrations.RemoveField(model_name="cartoon", name="frames_data")]
