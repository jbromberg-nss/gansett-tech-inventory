#!/usr/bin/env python3
"""Refresh the offline demo in share/ and mirror share/ to T:\\Gansett Tech Demo.

Run after `node prototype/t09-demo/build.js` in the demo worktree:
    python3 scripts/share-demo.py

1. Copies the built demo (.wt-demo/prototype/t09-demo/demo.html and data.js) into share/gti-demo/.
2. Rebuilds share/Gansett Tech Inventory demo.zip from share/gti-demo/.
3. Mirrors share/ to T:\\Gansett Tech Demo (WSL /mnt/t/Gansett Tech Demo): copies every file and
   removes files there that share/ no longer has. Jake asked for this folder on 2026-12-11.
Synthetic F1 data only; nothing real is ever in share/.
"""
import os
import shutil
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEMO = os.path.join(ROOT, '.wt-demo', 'prototype', 't09-demo')
SHARE = os.path.join(ROOT, 'share')
FOLDER = os.path.join(SHARE, 'gti-demo')
ZIP = os.path.join(SHARE, 'Gansett Tech Inventory demo.zip')
MIRROR = '/mnt/t/Gansett Tech Demo'


def main():
    for src, dst in (('demo.html', 'index.html'), ('data.js', 'data.js')):
        shutil.copyfile(os.path.join(DEMO, src), os.path.join(FOLDER, dst))
    tmp = ZIP + '.new'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in sorted(os.listdir(FOLDER)):
            z.write(os.path.join(FOLDER, name), 'gti-demo/' + name)
    os.replace(tmp, ZIP)
    print('share/ refreshed')

    if not os.path.isdir('/mnt/t') or not os.listdir('/mnt/t'):
        sys.exit('T: is not mounted in WSL (/mnt/t is empty); share/ is updated, the mirror is not.')
    os.makedirs(MIRROR, exist_ok=True)
    keep = set()
    for base, dirs, files in os.walk(SHARE):
        rel = os.path.relpath(base, SHARE)
        out = os.path.join(MIRROR, rel) if rel != '.' else MIRROR
        os.makedirs(out, exist_ok=True)
        keep.add(os.path.normpath(out))
        for f in files:
            shutil.copyfile(os.path.join(base, f), os.path.join(out, f))
            keep.add(os.path.normpath(os.path.join(out, f)))
    for base, dirs, files in os.walk(MIRROR, topdown=False):
        for f in files:
            p = os.path.normpath(os.path.join(base, f))
            if p not in keep:
                os.remove(p)
        for d in dirs:
            p = os.path.normpath(os.path.join(base, d))
            if p not in keep and not os.listdir(p):
                os.rmdir(p)
    print('mirrored to', MIRROR)


if __name__ == '__main__':
    main()
