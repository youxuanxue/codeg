#!/usr/bin/env python3
"""Behavioral tests for scripts/ci_rust_mtime.py against a real Cargo crate."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parent / "ci_rust_mtime.py"


class CiRustMtimeTest(unittest.TestCase):
    def test_unchanged_checkout_stays_fresh_and_modified_file_recompiles(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "ws"
            manifest = Path(tmp) / "manifest" / "manifest.json"
            subprocess.run(
                ["cargo", "init", "--lib", "--name", "sample_crate", str(ws)],
                check=True,
                capture_output=True,
            )
            lib_rs = ws / "src" / "lib.rs"
            lib_rs.write_text("pub fn answer() -> i32 { 41 }\n", encoding="utf-8")

            # Initial build + manifest recording (simulates cache-owner CI job).
            subprocess.run(["cargo", "check"], cwd=ws, check=True, capture_output=True)
            rec = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "record",
                    "--src-dir",
                    str(ws),
                    "--manifest",
                    str(manifest),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("recorded", rec.stdout)

            # Simulate a fresh `actions/checkout` on a later runner where every
            # source file gets a newer mtime than the restored `target/`.
            future = time.time() + 10.0
            for p in [ws / "Cargo.toml", lib_rs]:
                os.utime(p, (future, future))

            res1 = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "restore",
                    "--src-dir",
                    str(ws),
                    "--target-dir",
                    str(ws / "target"),
                    "--manifest",
                    str(manifest),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("dirty=0", res1.stdout)

            chk_fresh = subprocess.run(
                ["cargo", "check", "-v"],
                cwd=ws,
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("Fresh sample_crate", chk_fresh.stderr)
            self.assertNotIn("Checking sample_crate", chk_fresh.stderr)

            # Negative/mutation case: modify source content (even if someone
            # tried to backdate mtime before restore) -> must recompile!
            lib_rs.write_text("pub fn answer() -> i32 { 42 }\n", encoding="utf-8")
            os.utime(lib_rs, (future - 3600.0, future - 3600.0))

            res2 = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "restore",
                    "--src-dir",
                    str(ws),
                    "--target-dir",
                    str(ws / "target"),
                    "--manifest",
                    str(manifest),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("dirty=1", res2.stdout)

            chk_dirty = subprocess.run(
                ["cargo", "check", "-v"],
                cwd=ws,
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("Checking sample_crate", chk_dirty.stderr)

    def test_cargo_1_100_layout_without_dot_fingerprint_dir_still_restores(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src_dir = Path(tmp) / "src-tauri"
            target_dir = src_dir / "target"
            manifest = Path(tmp) / "manifest.json"
            (src_dir / "src").mkdir(parents=True)
            rs_file = src_dir / "src" / "lib.rs"
            rs_file.write_text("pub fn v() -> u8 { 7 }\n", encoding="utf-8")

            # Simulate Cargo 1.100+ layout: `debug/deps/` and `debug/build/` exist,
            # while `debug/.fingerprint` does NOT exist.
            deps_dir = target_dir / "debug" / "deps"
            deps_dir.mkdir(parents=True)
            rlib = deps_dir / "libsample.rlib"
            rlib.write_bytes(b"artifact")
            art_time = time.time() - 300.0
            os.utime(rlib, (art_time, art_time))

            subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "record",
                    "--src-dir",
                    str(src_dir),
                    "--manifest",
                    str(manifest),
                ],
                check=True,
                capture_output=True,
            )

            checkout_time = time.time()
            os.utime(rs_file, (checkout_time, checkout_time))

            res = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "restore",
                    "--src-dir",
                    str(src_dir),
                    "--target-dir",
                    str(target_dir),
                    "--manifest",
                    str(manifest),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("fresh=1, dirty=0", res.stdout)
            self.assertLess(rs_file.stat().st_mtime, art_time)


if __name__ == "__main__":
    unittest.main()
