#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "demucs>=4.0.1",
#   "torch>=2.2.0",
#   "torchaudio>=2.2.0",
#   "soundfile>=0.12.1",
# ]
# ///
"""
StageCut Tier 1/2 Demucs Two-Stem Audio Separator.
Runs `demucs -n htdemucs --two-stems=vocals` inside a uv-managed environment,
copying `vocals.wav` -> `--out-vocals` and `no_vocals.wav` -> `--out-ambience`.
Supports CUDA (including RTX 50 Blackwell sm_120 with cu128), Apple MPS, and CPU fallback.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile


def resolve_device(requested: str) -> str:
    req = requested.strip().lower()
    try:
        import torch  # type: ignore[import-not-found]

        if req in ("", "auto"):
            if torch.cuda.is_available():
                return "cuda"
            if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                return "mps"
            return "cpu"
        if req == "cuda" and not torch.cuda.is_available():
            return "cpu"
        if req == "mps":
            has_mps = hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
            return "mps" if has_mps else "cpu"
        return req
    except Exception:  # noqa: BLE001
        return "cpu" if req in ("", "auto", "cuda", "mps") else req


def run_demucs_once(
    input_path: pathlib.Path,
    model_name: str,
    device: str,
    temp_out_dir: pathlib.Path,
) -> subprocess.CompletedProcess[str]:
    cmd = [
        sys.executable,
        "-m",
        "demucs.separate",
        "-n",
        model_name,
        "--two-stems=vocals",
        "-d",
        device,
        "-o",
        str(temp_out_dir),
        str(input_path),
    ]
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def find_stem_files(root_dir: pathlib.Path) -> tuple[pathlib.Path | None, pathlib.Path | None]:
    vocals_file: pathlib.Path | None = None
    no_vocals_file: pathlib.Path | None = None
    for candidate in root_dir.rglob("*.wav"):
        name_lower = candidate.name.lower()
        if name_lower == "vocals.wav":
            vocals_file = candidate
        elif name_lower == "no_vocals.wav":
            no_vocals_file = candidate
    return vocals_file, no_vocals_file


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="StageCut Demucs two-stems wrapper")
    parser.add_argument("--input", required=True, help="Input video or audio file path")
    parser.add_argument("--out-vocals", required=True, help="Destination path for vocals.wav")
    parser.add_argument(
        "--out-ambience",
        required=True,
        help="Destination path for ambience.wav (copied from no_vocals.wav)",
    )
    parser.add_argument(
        "--device",
        default="auto",
        help="Compute device: auto | cuda | mps | cpu",
    )
    parser.add_argument(
        "--model",
        default="htdemucs",
        help="Demucs model name (default: htdemucs)",
    )
    return parser.parse_args()


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    args = parse_args()
    input_path = pathlib.Path(args.input)
    out_vocals = pathlib.Path(args.out_vocals)
    out_ambience = pathlib.Path(args.out_ambience)

    if not input_path.is_file():
        print(
            json.dumps(
                {"ok": False, "error": f"Input media file not found: {input_path}"},
                ensure_ascii=False,
            )
        )
        return 1

    device = resolve_device(str(args.device))
    model_name = str(args.model).strip() or "htdemucs"
    warnings: list[str] = []

    with tempfile.TemporaryDirectory(prefix="stagecut_demucs_") as tmp_str:
        tmp_dir = pathlib.Path(tmp_str)
        proc = run_demucs_once(input_path, model_name, device, tmp_dir)

        if proc.returncode != 0 and device != "cpu":
            warnings.append(
                f"Demucs on {device} exited with {proc.returncode}; retrying on CPU."
            )
            device = "cpu"
            proc = run_demucs_once(input_path, model_name, "cpu", tmp_dir)

        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout or "Unknown demucs error").strip()[-600:]
            print(
                json.dumps(
                    {
                        "ok": False,
                        "error": err_tail,
                        "returncode": proc.returncode,
                    },
                    ensure_ascii=False,
                )
            )
            return 1

        vocals_src, no_vocals_src = find_stem_files(tmp_dir)
        if vocals_src is None or no_vocals_src is None:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "error": "Demucs finished without producing vocals.wav and no_vocals.wav",
                    },
                    ensure_ascii=False,
                )
            )
            return 1

        out_vocals.parent.mkdir(parents=True, exist_ok=True)
        out_ambience.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(vocals_src, out_vocals)
        shutil.copyfile(no_vocals_src, out_ambience)

    print(
        json.dumps(
            {
                "ok": True,
                "vocalsPath": str(out_vocals.resolve()),
                "ambiencePath": str(out_ambience.resolve()),
                "deviceUsed": device,
                "model": model_name,
                "warnings": warnings,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
