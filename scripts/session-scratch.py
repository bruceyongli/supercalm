"""Local scratch inventory. Only the service supplies roots and saved scan records.
Use directory descriptors throughout so a replaced parent cannot redirect removal.
"""
import hashlib
import json
import os
import stat
import subprocess
import sys
import time
from collections import Counter
from contextlib import contextmanager

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
CACHES = {'Default/Cache', 'Default/Code Cache', 'Default/GPUCache',
          'Default/DawnGraphiteCache', 'Default/DawnWebGPUCache',
          'GraphiteDawnCache', 'ShaderCache', 'GrShaderCache', 'GPUPersistentCache'}
KEEP = {'.git', '.aios-keep', '.keep', 'SingletonLock', 'SingletonSocket', 'SingletonCookie'}
LIMIT = 4000000


def handles(root):
    # A single process table snapshot, refreshed during long removals. A missing
    # probe, warning or partial response must not authorize a cleanup.
    try:
        proc = subprocess.run(['lsof', '-nP', '-F0n', '-u', str(os.getuid())],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=12)
        if proc.returncode or proc.stderr or not proc.stdout.startswith(b'p'):
            return None
        names = {os.fsdecode(f[1:]) for f in proc.stdout.split(b'\0') if f.startswith(b'n/')}
        if root not in names:  # our own open directory is a positive control
            return None
        return {p[len(root)+1:] for p in names if p.startswith(root + '/')}
    except (OSError, subprocess.TimeoutExpired):
        return None


def ident(s):
    return [s.st_dev, s.st_ino]


def stamp(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_nlink)


@contextmanager
def directory(parent, name, device):
    fd = os.open(name, DIR, dir_fd=parent)
    try:
        if os.fstat(fd).st_dev != device:
            raise OSError('other filesystem')
        yield fd
    finally:
        os.close(fd)


def listing(fd):
    names = os.listdir(fd)
    if len(names) > 200000:
        raise ValueError('Too many items in one directory')
    return set(names)


def classify(path, names, folder):
    leaf = path[-1]
    if folder:
        if {'Default', 'Local State', 'Last Version'} <= names:
            return 'profile'
        if leaf in {'.parcel-cache', 'node-compile-cache'} or tuple(path[-2:]) in {
                ('.next', 'cache'), ('node_modules', '.vite'), ('node_modules', '.cache')}:
            return 'build'
    elif any(n in {'test-results', 'playwright-report', 'playwright-traces'} for n in path[:-1]):
        if leaf in {'trace.zip', 'video.webm'}:
            return 'recording'
    return None


class Inspector:
    def __init__(self, root, fd, age):
        self.root = root
        self.device = os.fstat(fd).st_dev
        self.cutoff = time.time_ns() - age * 1000000000
        self.open = handles(root)
        self.checked = time.monotonic()
        self.rows = []
        self.total = Counter()
        self.folders = Counter()
        self.count = self.errors = 0

    def reason(self, path, newest, unsafe):
        if unsafe:
            return 'protected'
        if newest > self.cutoff:
            return 'recent'
        if self.open is None:
            return 'unknown'
        if any(p == path or p.startswith(path + '/') for p in self.open):
            return 'busy'
        return ''

    def measure(self, fd, name, s, path, kind, manifest=None):
        digest = hashlib.sha256()
        totals = Counter()
        newest = 0
        markers = set()
        unsafe = False

        def visit(parent, leaf, info, rel):
            nonlocal newest, unsafe
            self.count += 1
            if self.count > LIMIT:
                raise ValueError('Session exceeds scan limit')
            if (info.st_dev != self.device or info.st_uid != os.getuid() or leaf in KEEP
                    or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
                    or (stat.S_ISREG(info.st_mode) and info.st_nlink != 1)):
                unsafe = True
                return
            if ((rel == 'Default' and stat.S_ISDIR(info.st_mode)) or
                    (rel in ('Local State', 'Last Version', 'Default/Preferences') and stat.S_ISREG(info.st_mode))):
                markers.add(rel)
            stamp_value = stamp(info)
            digest.update(os.fsencode(rel) + b'\0' + repr(stamp_value).encode() + b'\0')
            if manifest is not None:
                if len(manifest) >= 150000:
                    raise OSError('review unit too large')
                manifest[rel] = stamp_value
            # Finder/quarantine metadata can touch ctime on hundreds of old
            # profiles. Use creation + write time for age on APFS. ctime is
            # still part of every fingerprint, including the final recheck.
            birth = getattr(info, 'st_birthtime', info.st_ctime)
            newest = max(newest, info.st_mtime_ns, int(birth * 1000000000))
            cache = kind == 'profile' and any(rel == c or rel.startswith(c + '/') for c in CACHES)
            totals['cache' if cache else kind] += info.st_blocks * 512
            if stat.S_ISDIR(info.st_mode):
                with directory(parent, leaf, self.device) as child:
                    if stamp(os.fstat(child)) != stamp_value:
                        raise OSError('changed directory')
                    for n in sorted(listing(child)):
                        visit(child, n, os.stat(n, dir_fd=child, follow_symlinks=False),
                              rel + '/' + n if rel else n)
                    if stamp(os.fstat(child)) != stamp_value:
                        raise OSError('changed directory')

        visit(fd, name, s, '')
        if kind == 'profile' and len(markers) != 4:
            unsafe = True
        return dict(path=path, kind=kind, stamp=digest.hexdigest(), newest=newest // 1000000,
                    bytes=sum(totals.values()), cache=totals['cache'],
                    reason=self.reason(path, newest, unsafe))

    def scan(self, fd, parts=(), protected=False, names=None):
        names = listing(fd) if names is None else names
        protected = protected or bool(KEEP.intersection(names))
        for name in names:
            self.count += 1
            if self.count > LIMIT:
                raise ValueError('Session exceeds scan limit')
            path = parts + (name,)
            rel = '/'.join(path)
            try:
                s = os.stat(name, dir_fd=fd, follow_symlinks=False)
                folder = stat.S_ISDIR(s.st_mode)
                if not (folder or stat.S_ISREG(s.st_mode)) or s.st_dev != self.device:
                    continue
                blocked = protected or path[0] == 'jobs' or name in {'.git', 'artifacts', 'uploads', 'attachments', '.aios'}
                contents = set()
                if folder:
                    with directory(fd, name, self.device) as child:
                        contents = listing(child)
                        kind = None if blocked else classify(path, contents, True)
                        if not kind:
                            self.scan(child, path, blocked, contents)
                else:
                    kind = None if blocked else classify(path, contents, False)
                if kind:
                    row = self.measure(fd, name, s, rel, kind)
                    size = row['bytes']
                    if size:
                        if len(self.rows) >= 10000:
                            raise ValueError('Too many cleanup candidates')
                        self.rows.append(row)
                        self.total[kind] += size
                else:
                    size = s.st_blocks * 512
                    label = 'protected' if blocked else 'media' if name.lower().endswith(
                        ('.mp4', '.mov', '.webm', '.png', '.jpg', '.wav')) else 'other'
                    self.total[label] += size
                self.folders[path[0]] += size
            except OSError:
                self.errors += 1

    def remove(self, fd, item):
        parts = item['path'].split('/')
        if any(n in ('', '.', '..') for n in parts) or parts[0] == 'jobs':
            return 'protected'

        def descend(parent, index):
            if KEEP.intersection(listing(parent)):
                return 'protected'
            name = parts[index]
            if index < len(parts)-1:
                with directory(parent, name, self.device) as sub:
                    return descend(sub, index + 1)
            s = os.stat(name, dir_fd=parent, follow_symlinks=False)
            folder = stat.S_ISDIR(s.st_mode)
            names = set()
            if folder:
                with directory(parent, name, self.device) as sub:
                    names = listing(sub)
            kind = classify(parts, names, folder)
            if not kind or kind != item['kind']:
                return 'changed'
            manifest = {}
            row = self.measure(parent, name, s, item['path'], kind, manifest)
            if time.monotonic() - self.checked > 2:
                self.open = handles(self.root)
                self.checked = time.monotonic()
            reason = self.reason(item['path'], row['newest'] * 1000000, row['reason'] == 'protected')
            if row['reason'] or reason or row['stamp'] != item['stamp']:
                return row['reason'] or reason or 'changed'

            def erase(base, leaf, rel):
                # Never recursively delete an unreviewed entry, even if one
                # appears after the second walk. rmdir refuses nonempty folders.
                info = os.stat(leaf, dir_fd=base, follow_symlinks=False)
                if manifest.get(rel) != stamp(info):
                    raise OSError('changed')
                if stat.S_ISREG(info.st_mode):
                    os.unlink(leaf, dir_fd=base)
                    return
                with directory(base, leaf, self.device) as current:
                    if stamp(os.fstat(current)) != manifest[rel]:
                        raise OSError('directory changed')
                    for n in listing(current):
                        erase(current, n, rel + '/' + n if rel else n)
                if ident(os.stat(leaf, dir_fd=base, follow_symlinks=False)) != ident(info):
                    raise OSError('directory replaced')
                os.rmdir(leaf, dir_fd=base)

            if item['mode'] == 'cache' and kind == 'profile':
                with directory(parent, name, self.device) as profile:
                    if stamp(os.fstat(profile)) != stamp(s):
                        return 'changed'
                    for rel in sorted(CACHES.intersection(manifest)):
                        if '/' in rel:
                            with directory(profile, 'Default', self.device) as default:
                                if tuple(ident(os.fstat(default))) != manifest['Default'][:2]:
                                    raise OSError('changed')
                                erase(default, rel.split('/')[1], rel)
                        else:
                            erase(profile, rel, rel)
            else:
                erase(parent, name, '')
            return 'removed'

        try:
            return descend(fd, 0)
        except OSError:
            return 'changed-or-partial'


def main(request):
    root = request['root']
    if os.path.realpath(root) != root:
        raise ValueError('Storage alias refused')
    with directory(None, root, request['identity'][0]) as fd:
        if ident(os.fstat(fd)) != request['identity']:
            raise ValueError('Scratch root changed')
        scan = Inspector(root, fd, request['age'])
        if 'items' in request:
            return dict(results=[scan.remove(fd, item) for item in request['items']])
        scan.scan(fd)
        return dict(rows=scan.rows, totals=scan.total, largest=scan.folders.most_common(12),
                    errors=scan.errors, handles=scan.open is not None)


if __name__ == '__main__':
    os.nice(8)
    print(json.dumps(main(json.load(sys.stdin))))
