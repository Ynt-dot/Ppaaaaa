import json
import stat
import tempfile
import unittest
import zipfile
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

from scripts import manage_components as manager


class ComponentManagementTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.archive = self.root / 'component.zip'
        self.target = self.root / 'target'

    def make_archive(self, extras=()):
        with zipfile.ZipFile(self.archive, 'w') as archive:
            archive.writestr('release/web/index.html', b'<html>\n')
            for name, data in extras:
                archive.writestr(name, data)

    def test_digest_preserves_raw_content_and_detects_changes(self):
        self.make_archive([('release/README.md', b'hello\n')])
        manager.extract_archive(self.archive, self.target)
        digest = manager.tree_digest(self.target)
        self.assertEqual((self.target / 'README.md').read_bytes(), b'hello\n')
        (self.target / 'README.md').write_bytes(b'hello\r\n')
        self.assertNotEqual(manager.tree_digest(self.target), digest)

    def test_digest_independent_of_archive_order_and_root(self):
        self.make_archive([('release/README.md', b'hello')])
        manager.extract_archive(self.archive, self.target)
        with zipfile.ZipFile(self.archive, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('other/README.md', b'hello')
            archive.writestr('other/web/index.html', b'<html>\n')
        other = self.root / 'other'
        manager.extract_archive(self.archive, other)
        self.assertEqual(manager.tree_digest(self.target), manager.tree_digest(other))

    def test_unsafe_archives_are_rejected(self):
        symlink = zipfile.ZipInfo('release/link')
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        cases = [('../outside', b'x'), ('release/../outside', b'x'),
                 ('release/.git/config', b'x'), ('release/CON.txt', b'x'),
                 ('release/web/INDEX.HTML', b'x'), ('release/Web/other', b'x'),
                 ('other/file', b'x'), ('release/a:stream', b'x'), (symlink, b'/tmp')]
        for index, extra in enumerate(cases):
            with self.subTest(extra=extra[0]):
                self.make_archive([extra])
                with self.assertRaises(manager.ComponentError):
                    manager.extract_archive(self.archive, self.root / f'bad-{index}')
        self.assertFalse((self.root / 'outside').exists())

    def test_archive_size_bound(self):
        self.make_archive()
        with patch.object(manager, 'MAX_ARCHIVE', 1):
            with self.assertRaises(manager.ComponentError):
                manager.extract_archive(self.archive, self.target)

    def test_lock_verification_and_modified_tree_rejected(self):
        components = {}
        for name in manager.NAMES:
            target = self.root / 'components' / name
            self.make_archive()
            manager.extract_archive(self.archive, target)
            commit = 'a' * 64
            components[name] = {'tag': 'v1.0.0', 'commit': commit,
                'repository': manager.repo_url(name),
                'archive': manager.archive_url(name, commit),
                'tree_sha256': manager.tree_digest(target)}
        lock_path = self.root / 'components.json'
        lock_path.write_text(json.dumps({'schema': 1, 'components': components}), encoding='utf-8')
        lock = manager.read_lock(self.root)
        manager.verify(self.root, lock)
        (self.root / 'components/AnimateFX/web/extra.js').write_bytes(b'changed')
        with self.assertRaisesRegex(manager.ComponentError, 'differs'):
            manager.verify(self.root, lock, missing_ok=True)
        components['AnimateFX']['archive'] = 'https://example.com/archive.zip'
        lock_path.write_text(json.dumps({'schema': 1, 'components': components}), encoding='utf-8')
        with self.assertRaises(manager.ComponentError):
            manager.read_lock(self.root)

    def test_committed_release_copies_match_manifest(self):
        manager.verify(manager.ROOT, manager.read_lock(manager.ROOT))

    def test_sync_download_verifies_both_before_installing(self):
        self.make_archive([('release/web/ppaaaaa.js', b'codec')])
        manager.extract_archive(self.archive, self.target)
        source = self.archive.read_bytes()
        components = {}
        for name in manager.NAMES:
            commit = 'a' * 64
            components[name] = {'tag': 'v1.0.0', 'commit': commit,
                'repository': manager.repo_url(name),
                'archive': manager.archive_url(name, commit),
                'tree_sha256': manager.tree_digest(self.target)}
        lock_path = self.root / 'components.json'
        lock_path.write_text(json.dumps({'schema': 1, 'components': components}), encoding='utf-8')
        arguments = Namespace(command='sync', local_root=None)
        urls = []

        def fake_download(url, path):
            urls.append(url)
            path.write_bytes(source)

        with patch.object(manager, 'download_archive', side_effect=fake_download):
            manager.run(arguments, self.root)
        self.assertEqual(urls, [entry['archive'] for entry in components.values()])
        manager.verify(self.root, manager.read_lock(self.root))

        def bad_second_download(url, path):
            if '/Panetix/' in url:
                self.make_archive([('release/web/ppaaaaa.js', b'bad codec')])
                path.write_bytes(self.archive.read_bytes())
            else:
                path.write_bytes(source)

        with patch.object(manager, 'download_archive', side_effect=bad_second_download):
            with self.assertRaisesRegex(manager.ComponentError, 'checksum mismatch'):
                manager.run(arguments, self.root)
        manager.verify(self.root, manager.read_lock(self.root))
