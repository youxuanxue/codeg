#!/usr/bin/env python3
"""Synchronize Rust workspace source mtimes with cached Cargo target artifacts.

`actions/checkout` stamps every checked-out file with the current wall-clock
time, which is newer than the `.fingerprint` files restored by `rust-cache`.
Stable Cargo checks `src_mtime <= dep_info_mtime` before considering a local
workspace member `Fresh`, so without mtime alignment every workspace crate
recompiles from scratch on every CI run even when `cache-workspace-crates` is
enabled.

Safety invariant:
  A file's mtime is backdated below the restored `.fingerprint` timestamp IF AND
  ONLY IF its exact content hash matches the manifest recorded when that cache
  was produced (or, when bootstrapping from a known baseline commit, matches
  that commit's git blob SHA-1). Modified or newly added files are stamped with
  `now`, guaranteeing Cargo marks their crate (and its dependents) dirty.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path


EXCLUDED_DIRS = {"target", ".git", ".cargo"}


def iter_source_files(src_dir: Path):
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS]
        root_path = Path(root)
        for name in files:
            yield root_path / name


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def git_blob_sha1(data: bytes) -> str:
    header = f"blob {len(data)}\0".encode("ascii")
    return hashlib.sha1(header + data).hexdigest()


def min_artifact_mtime(target_dir: Path) -> float | None:
    debug_dir = target_dir / "debug"
    if not debug_dir.is_dir():
        return None
    oldest: float | None = None
    # Cargo <1.100 stores fingerprints under `debug/.fingerprint`; Cargo 1.100+
    # moved build-dir state under `debug/fingerprint` and `debug/build`.
    for sub in (".fingerprint", "fingerprint", "deps", "build"):
        cand = debug_dir / sub
        if not cand.is_dir():
            continue
        for root, _dirs, files in os.walk(cand):
            for name in files:
                try:
                    mt = os.stat(os.path.join(root, name)).st_mtime
                except OSError:
                    continue
                if oldest is None or mt < oldest:
                    oldest = mt
    return oldest


def load_git_tree_blobs(repo_root: Path, commit: str, rel_prefix: str) -> dict[str, str]:
    proc = subprocess.run(
        ["git", "ls-tree", "-r", commit, rel_prefix],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return {}
    blobs: dict[str, str] = {}
    prefix = rel_prefix.rstrip("/") + "/"
    for line in proc.stdout.splitlines():
        # `<mode> blob <sha1>\t<path>`
        meta, sep, path = line.partition("\t")
        if not sep:
            continue
        parts = meta.split()
        if len(parts) == 3 and parts[1] == "blob":
            rel = path[len(prefix) :] if path.startswith(prefix) else path
            blobs[rel] = parts[2]
    return blobs


def cmd_record(args: argparse.Namespace) -> int:
    src_dir = Path(args.src_dir).resolve()
    manifest_path = Path(args.manifest).resolve()
    entries: dict[str, str] = {}
    for file_path in iter_source_files(src_dir):
        rel = file_path.relative_to(src_dir).as_posix()
        entries[rel] = sha256_bytes(file_path.read_bytes())
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(
        json.dumps({"version": 1, "files": entries}, sort_keys=True),
        encoding="utf-8",
    )
    print(f"ci_rust_mtime: recorded {len(entries)} files -> {manifest_path}")
    return 0


def cmd_restore(args: argparse.Namespace) -> int:
    src_dir = Path(args.src_dir).resolve()
    target_dir = Path(args.target_dir).resolve()
    manifest_path = Path(args.manifest).resolve()

    oldest_fp = min_artifact_mtime(target_dir)
    if oldest_fp is None:
        print("ci_rust_mtime: no restored Cargo debug artifacts; skipping")
        return 0

    now = time.time()
    cached_mtime = min(oldest_fp - 60.0, now - 120.0)

    manifest_files: dict[str, str] | None = None
    git_blobs: dict[str, str] = {}

    if manifest_path.is_file():
        try:
            payload = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(payload, dict) and isinstance(payload.get("files"), dict):
                manifest_files = payload["files"]
        except (OSError, ValueError):
            manifest_files = None

    if manifest_files is None and args.bootstrap_commit:
        repo_proc = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=src_dir,
            capture_output=True,
            text=True,
            check=False,
        )
        if repo_proc.returncode == 0:
            repo_root = Path(repo_proc.stdout.strip()).resolve()
            rel_prefix = src_dir.relative_to(repo_root).as_posix()
            git_blobs = load_git_tree_blobs(
                repo_root, args.bootstrap_commit, rel_prefix
            )

    if manifest_files is None and not git_blobs:
        print("ci_rust_mtime: no manifest or bootstrap commit available; skipping")
        return 0

    matched = 0
    dirty = 0
    for file_path in iter_source_files(src_dir):
        rel = file_path.relative_to(src_dir).as_posix()
        data = file_path.read_bytes()
        if manifest_files is not None:
            is_same = manifest_files.get(rel) == sha256_bytes(data)
        else:
            is_same = git_blobs.get(rel) == git_blob_sha1(data)

        if is_same:
            os.utime(file_path, (cached_mtime, cached_mtime))
            matched += 1
        else:
            os.utime(file_path, (now, now))
            dirty += 1

    source = "manifest" if manifest_files is not None else f"git:{args.bootstrap_commit[:10]}"
    print(
        f"ci_rust_mtime: restored from {source} (fresh={matched}, dirty={dirty})"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    rec = sub.add_parser("record")
    rec.add_argument("--src-dir", required=True)
    rec.add_argument("--manifest", required=True)
    rec.set_defaults(func=cmd_record)

    res = sub.add_parser("restore")
    res.add_argument("--src-dir", required=True)
    res.add_argument("--target-dir", required=True)
    res.add_argument("--manifest", required=True)
    res.add_argument("--bootstrap-commit", default="")
    res.set_defaults(func=cmd_restore)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
