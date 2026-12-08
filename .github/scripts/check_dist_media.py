"""Fail if a built wheel or sdist ships Git LFS pointer files instead of media.

Usage: python .github/scripts/check_dist_media.py dist/*

Releases 1.0.0 to 1.0.5 were built from a checkout without LFS, so every bundled video and
audio clip was a 132-byte pointer file. This check runs on the built distributions in the
publish workflow and stops the upload if that happens again.
"""

from __future__ import annotations

import sys
import tarfile
import zipfile
from pathlib import Path

POINTER_PREFIX = b"version https://git-lfs.github.com/spec"

# Files that must be present with real content (path suffix, minimum size in bytes).
REQUIRED = {
    "multiarrangement/15videos/002_M.avi": 1_000_000,
    "multiarrangement/15audios/BirdNET_01_XC169082.wav": 100_000,
    "multiarrangement/demovids/Done.mp4": 100_000,
}


def _members(path: Path):
    """Yield (name, size, first bytes) for every regular file in a wheel or sdist."""
    if path.suffix == ".whl":
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                with zf.open(info) as fh:
                    yield info.filename, info.file_size, fh.read(len(POINTER_PREFIX))
    elif path.name.endswith(".tar.gz"):
        with tarfile.open(path, "r:gz") as tf:
            for info in tf.getmembers():
                if not info.isfile():
                    continue
                fh = tf.extractfile(info)
                head = fh.read(len(POINTER_PREFIX)) if fh else b""
                yield info.name, info.size, head
    else:
        raise SystemExit(f"Not a wheel or sdist: {path}")


def check(path: Path) -> list[str]:
    problems = []
    found = {}
    for name, size, head in _members(path):
        if head.startswith(POINTER_PREFIX):
            problems.append(f"{name} is a Git LFS pointer ({size} bytes)")
        for suffix in REQUIRED:
            if name.endswith(suffix):
                found[suffix] = size
    for suffix, minimum in REQUIRED.items():
        if suffix not in found:
            problems.append(f"{suffix} is missing")
        elif found[suffix] < minimum:
            problems.append(f"{suffix} is {found[suffix]} bytes, expected at least {minimum}")
    return problems


def main(argv: list[str]) -> int:
    paths = [Path(p) for p in argv if p.endswith((".whl", ".tar.gz"))]
    if not paths:
        print("No wheel or sdist given", file=sys.stderr)
        return 2
    failed = False
    for path in paths:
        problems = check(path)
        if problems:
            failed = True
            print(f"{path.name}: {len(problems)} problem(s)", file=sys.stderr)
            for line in problems[:20]:
                print(f"  {line}", file=sys.stderr)
            if len(problems) > 20:
                print(f"  ... and {len(problems) - 20} more", file=sys.stderr)
        else:
            print(f"{path.name}: media files are real")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
