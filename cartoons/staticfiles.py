"""Static assets shared with the separately versioned components."""

import os

from django.contrib.staticfiles.finders import FileSystemFinder


class PortableFileSystemFinder(FileSystemFinder):
    """Resolve URL-style paths containing a static directory prefix.

    Django's FileSystemFinder checks prefixes against the platform's
    separator; static URLs and template paths always use forward slashes.
    Keep Django's safe_join and all other lookup behaviour unchanged.
    """

    def find_location(self, root, path, prefix=None):
        return super().find_location(root, path.replace('/', os.sep), prefix)
