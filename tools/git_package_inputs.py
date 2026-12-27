"""Validate the immutable Git inputs recorded by Pub for release receipts."""
import json
import re
import subprocess

if __package__:
    from .package_root import package_root
else:
    from package_root import package_root


def locked_packages(lockfile, names):
    lock = lockfile.read_text(encoding='utf-8')
    result = {}
    for name in names:
        entry = re.search(rf'^  {re.escape(name)}:\n((?: {{4}}[^\n]*\n)+)', lock, re.M)
        if not entry:
            raise ValueError(f'{name} is missing from {lockfile}')
        fields = dict(re.findall(r'^ {4,6}([a-z-]+): ([^\n]+)$', entry[1], re.M))

        def value(key):
            field = fields.get(key, '')
            return json.loads(field) if field.startswith('"') else field

        revision = value('resolved-ref')
        if (value('source') != 'git' or value('path') != '.'
                or value('url') != f'https://github.com/busystack/{name}.git'
                or not re.fullmatch(r'[0-9a-f]{40}', revision)):
            raise ValueError(f'{name} must use its canonical locked Git source')
        result[name] = {'revision': revision, 'version': value('version'),
                        'url': value('url')}
    return result


def verify_resolved_packages(root, locked):
    config = root / '.dart_tool/package_config.json'
    roots = {}
    for name, identity in locked.items():
        package = package_root(config, name)
        if not (package / '.git').exists():
            raise ValueError(f'{name} must resolve to a Git checkout')
        command = ['git', '--no-optional-locks', '-C', str(package)]
        revision = subprocess.check_output([*command, 'rev-parse', 'HEAD'], text=True).strip()
        if revision != identity['revision']:
            raise ValueError(f'{name} resolved checkout differs from the lockfile')
        if subprocess.check_output([*command, 'status', '--porcelain', '--untracked-files=all']):
            raise ValueError(f'{name} resolved checkout has local changes')
        roots[name] = package
    return roots


def busyapi_packages(root):
    core = root / 'packages/busyapi_core'
    names = ('busystack_git', 'busystack_git_flutter')
    locked = locked_packages(root / 'pubspec.lock', names)
    headless = locked_packages(core / 'pubspec.lock', names[:1])
    if headless[names[0]] != locked[names[0]]:
        raise ValueError('BusyAPI desktop and headless Git engine locks differ')
    if (core / '.dart_tool/package_config.json').is_file():
        verify_resolved_packages(core, headless)
    return locked, verify_resolved_packages(root, locked)


if __name__ == '__main__':
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--busy-mark-lock', type=Path)
    args = parser.parse_args()
    locked, roots = busyapi_packages(args.root)
    if args.busy_mark_lock and locked_packages(args.busy_mark_lock, locked) != locked:
        parser.exit(1, 'The shared Git releases differ from BusyMark\n')
    print(json.dumps(locked, sort_keys=True))
