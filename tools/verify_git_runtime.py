"""Check the installed shared Git inputs without executing the package."""
import hashlib
import json
from pathlib import Path

if __package__:
    from .git_package_inputs import locked_packages
else:
    from git_package_inputs import locked_packages

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = 'git-2.56.0.tar.xz'
ARCHIVE_SHA256 = '26c56c296b38c0695b26fa95f475f1d01704d2d38e73465ca30b0b2f5dc789d3'


def verify(bundle):
    bundle = Path(bundle).resolve(strict=True)
    receipt = bundle / 'share/busyapi/git-packages.json'
    expected = locked_packages(ROOT / 'pubspec.lock', ('busystack_git', 'busystack_git_flutter'))
    if receipt.is_symlink() or json.loads(receipt.read_text()) != expected:
        raise RuntimeError('Installed Git package identity differs from the lockfile')
    for relative in [
        'libexec/busyapi/busystack-git-helper',
        'libexec/git-runtime/bin/git',
        'libexec/git-runtime/libexec/git-core/git-remote-http',
        'libexec/git-runtime/libexec/git-core/git-credential-libsecret',
    ]:
        file = bundle / relative
        if (file.is_symlink() or not file.resolve().is_relative_to(bundle)
                or not file.is_file() or not file.stat().st_mode & 0o111):
            raise RuntimeError('Missing or non-relocatable Git executable: ' + relative)
    for relative in [
        'lib/libbusystack_git_flutter_plugin.so',
        'libexec/git-runtime/share/licenses/GIT-COPYING',
    ]:
        file = bundle / relative
        if file.is_symlink() or not file.is_file() or not file.stat().st_size:
            raise RuntimeError('Missing installed Git material: ' + relative)
    source = bundle / 'share/licenses/busyapi-git/source' / ARCHIVE
    if source.is_symlink() or not source.is_file():
        raise RuntimeError('Missing corresponding Git source archive')
    with source.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != ARCHIVE_SHA256:
            raise RuntimeError('Changed corresponding Git source archive')
