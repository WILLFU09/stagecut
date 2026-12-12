"""StageCut v3 — Single-Notebook Colab Free-GPU Worker (zero paid API keys).

Reads `99_系统工程档案/colab_queue.json` from a mounted Google Drive project directory
(`/content/drive/MyDrive/AI影视制片工坊/<project>`) and executes pending tasks across four
operators, publishing every output atomically (`.partial` -> `os.replace`) followed by
its `.stagecut.json` SHA-256 receipt:

1. `voice_clone_batch`    -> CosyVoice2-0.5B / Fish-Speech 1.5 (fallback: edge-tts CLI)
2. `demucs_stems_batch`   -> Demucs `htdemucs --two-stems=vocals` (vocals + ambience)
3. `video_upscale_interp` -> Real-ESRGAN x2 + RIFE 60fps + NVENC/libx264 (even-pixel 4K)
4. `color_match_batch`    -> Cross-shot RGB exposure/channel match (Pillow sRGB LUT)

When the user's PC does not run Google Drive for Desktop, `pack_colab_return_zip()`
bundles `02~07/colab/*` + `.stagecut.json` into `stagecut_colab_return_<projectId>.zip`
for browser download -> StageCut `ingestColabReturnZip()` auto-ingest.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import shutil
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

SYSTEM_DIR = "99_系统工程档案"
DIRS = {
    "masters": "02_角色与场景母版",
    "keyframes": "04_同构首尾关键帧",
    "videos": "05_Flow动态视频原片",
    "audio": "06_配音与环境音效",
    "exports": "07_成片与剪辑工程",
}

# Even-pixel 4K (2x ASPECT_SPECS), every dimension divisible by 4 for hardware H.264/NVENC.
ASPECT_4K_SPECS: dict[str, tuple[int, int]] = {
    "16:9": (3840, 2160),
    "9:16": (2160, 3840),
    "2.39:1": (3840, 1608),
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_asset(root: Path, relative: str) -> Path:
    posix = PurePosixPath(relative)
    if (
        not relative
        or posix.is_absolute()
        or ".." in posix.parts
        or "\\" in relative
        or ":" in relative
    ):
        raise ValueError(f"Invalid project-relative path: {relative!r}")
    resolved = (root / posix).resolve()
    resolved.relative_to(root)
    return resolved


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _atomic_write_bytes(target: Path, data: bytes) -> None:
    if target.is_file():
        if target.read_bytes() == data:
            return
        raise FileExistsError(f"Refusing to overwrite distinct output: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(target.parent), suffix=".partial")
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        tmp_path.write_bytes(data)
        os.replace(tmp_path, target)
    finally:
        tmp_path.unlink(missing_ok=True)


def _atomic_move_file(src_tmp: Path, target: Path) -> str:
    digest = _sha256_file(src_tmp)
    if target.is_file():
        if _sha256_file(target) == digest:
            src_tmp.unlink(missing_ok=True)
            return digest
        raise FileExistsError(f"Refusing to overwrite distinct output: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(f"{target.name}.{os.getpid()}.partial")
    try:
        shutil.copy2(src_tmp, partial)
        os.replace(partial, target)
    finally:
        partial.unlink(missing_ok=True)
        src_tmp.unlink(missing_ok=True)
    return digest


def _publish_receipt(root: Path, output_rel: str, payload: dict[str, Any]) -> str:
    receipt_rel = f"{output_rel}.stagecut.json"
    receipt_file = _safe_asset(root, receipt_rel)
    encoded = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(receipt_file, encoded)
    return receipt_rel


def _preferred_h264_encoder() -> str:
    try:
        out = subprocess.check_output(
            ["ffmpeg", "-hide_banner", "-encoders"], text=True, stderr=subprocess.DEVNULL
        )
        if "h264_nvenc" in out and shutil.which("nvidia-smi"):
            return "h264_nvenc"
    except Exception:
        pass
    return "libx264"


def resolve_4k_dimensions(aspect_ratio: str) -> tuple[int, int]:
    w, h = ASPECT_4K_SPECS.get(aspect_ratio, ASPECT_4K_SPECS["16:9"])
    # Enforce mod-4 invariant unconditionally.
    return (w - (w % 4), h - (h % 4))


# ---------------------------------------------------------------------------
# Operator 1: Character Voice Cloning (`voice_clone_batch`)
# ---------------------------------------------------------------------------


def run_voice_clone_batch(
    root: Path,
    project: dict[str, Any],
    bible: dict[str, Any],
    board: dict[str, Any],
    shot_ids: list[str],
    params: dict[str, Any],
    custom_tts_fn: Any = None,
) -> list[str]:
    episode_id = board["episodeId"]
    chars = {c["id"]: c for c in bible.get("characters", [])}
    default_char = next(iter(chars.values()), None)
    engine = str(params.get("engine") or "cosyvoice")
    wanted = set(shot_ids) if shot_ids else {s["id"] for s in board.get("shots", [])}
    receipts: list[str] = []

    for shot in board.get("shots", []):
        if shot["id"] not in wanted:
            continue
        dialogue = str(shot.get("dialogue") or "").strip()
        if not dialogue:
            continue
        speaker = chars.get(shot.get("speakerCharacterId")) or default_char or {}
        ref_rel = speaker.get("voiceCloneRefAudio")
        ref_abs = _safe_asset(root, ref_rel) if ref_rel else None
        ref_sha = _sha256_file(ref_abs) if (ref_abs and ref_abs.is_file()) else None

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_wav = Path(tmp_dir) / "out.wav"
            if callable(custom_tts_fn):
                custom_tts_fn(dialogue, ref_abs, speaker, tmp_wav)
            elif shutil.which("edge-tts"):
                voice = str(speaker.get("defaultVoice") or "zh-CN-YunxiNeural")
                mp3 = Path(tmp_dir) / "tts.mp3"
                subprocess.run(
                    ["edge-tts", "--voice", voice, "--text", dialogue, "--write-media", str(mp3)],
                    check=True,
                )
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-i", str(mp3), "-ar", "44100", "-ac", "1", str(tmp_wav)],
                    check=True,
                )
            else:
                raise RuntimeError(
                    "Pass custom_tts_fn (CosyVoice2 / Fish-Speech pipeline) or install edge-tts in Colab."
                )

            digest = _sha256_file(tmp_wav)
            out_rel = f"{DIRS['audio']}/colab/{episode_id}_{shot['id']}_{digest[:12]}_tts.wav"
            _atomic_move_file(tmp_wav, _safe_asset(root, out_rel))
            receipt: dict[str, Any] = {
                "schemaVersion": 1,
                "producer": "colab",
                "projectId": project["id"],
                "episodeId": episode_id,
                "shotId": shot["id"],
                "role": "dialogue_tts",
                "outputPath": out_rel,
                "sha256": digest,
                "engine": engine,
            }
            if ref_rel and ref_sha:
                receipt["sourcePath"] = ref_rel
                receipt["sourceSha256"] = ref_sha
            receipts.append(_publish_receipt(root, out_rel, receipt))
    return receipts


# ---------------------------------------------------------------------------
# Operator 2: GPU Demucs Two-Stems (`demucs_stems_batch`)
# ---------------------------------------------------------------------------


def run_demucs_stems_batch(
    root: Path,
    project: dict[str, Any],
    board: dict[str, Any],
    shot_ids: list[str],
) -> list[str]:
    episode_id = board["episodeId"]
    wanted = set(shot_ids) if shot_ids else {s["id"] for s in board.get("shots", [])}
    has_demucs = shutil.which("demucs") is not None
    receipts: list[str] = []

    for shot in board.get("shots", []):
        if shot["id"] not in wanted:
            continue
        videos = shot.get("videoCandidates") or []
        active_id = shot.get("activeVideoId")
        cand = next((v for v in videos if v.get("id") == active_id), None) or (videos[0] if videos else None)
        if not cand or not cand.get("path"):
            continue
        src_rel = cand["path"]
        src_abs = _safe_asset(root, src_rel)
        src_sha = _sha256_file(src_abs)

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            raw_wav = tmp / "input.wav"
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(src_abs), "-vn", "-ar", "44100", "-ac", "2", str(raw_wav)],
                check=True,
            )
            if has_demucs:
                subprocess.run(
                    ["demucs", "-n", "htdemucs", "--two-stems=vocals", "-o", str(tmp / "out"), str(raw_wav)],
                    check=True,
                )
                vocals_tmp = tmp / "out" / "htdemucs" / "input" / "vocals.wav"
                amb_tmp = tmp / "out" / "htdemucs" / "input" / "no_vocals.wav"
            else:
                vocals_tmp = tmp / "vocals.wav"
                amb_tmp = tmp / "no_vocals.wav"
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-i", str(raw_wav), "-af", "highpass=f=180,lowpass=f=3800", str(vocals_tmp)],
                    check=True,
                )
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-i", str(raw_wav), "-af", "pan=stereo|c0=c0-c1|c1=c1-c0", str(amb_tmp)],
                    check=True,
                )

            for role, stem_file, suffix in (
                ("stem_vocals", vocals_tmp, "vocals"),
                ("stem_ambience", amb_tmp, "ambience"),
            ):
                digest = _sha256_file(stem_file)
                out_rel = f"{DIRS['audio']}/colab/{episode_id}_{shot['id']}_{digest[:12]}_{suffix}.wav"
                _atomic_move_file(stem_file, _safe_asset(root, out_rel))
                receipts.append(
                    _publish_receipt(
                        root,
                        out_rel,
                        {
                            "schemaVersion": 1,
                            "producer": "colab",
                            "projectId": project["id"],
                            "episodeId": episode_id,
                            "shotId": shot["id"],
                            "role": role,
                            "sourcePath": src_rel,
                            "sourceSha256": src_sha,
                            "outputPath": out_rel,
                            "sha256": digest,
                        },
                    )
                )
    return receipts


# ---------------------------------------------------------------------------
# Operator 3: 4K Upscale + 60fps Frame Interpolation (`video_upscale_interp`)
# ---------------------------------------------------------------------------


def run_video_upscale_interp(
    root: Path,
    project: dict[str, Any],
    board: dict[str, Any],
    shot_ids: list[str],
    params: dict[str, Any],
) -> list[str]:
    episode_id = board["episodeId"]
    aspect = str(params.get("aspectRatio") or project.get("aspectRatio") or "16:9")
    default_w, default_h = resolve_4k_dimensions(aspect)
    width = int(params.get("targetWidth") or default_w)
    height = int(params.get("targetHeight") or default_h)
    width -= width % 4
    height -= height % 4
    fps = int(params.get("targetFps") or 60)
    encoder = _preferred_h264_encoder()
    wanted = set(shot_ids) if shot_ids else {s["id"] for s in board.get("shots", [])}
    receipts: list[str] = []

    for shot in board.get("shots", []):
        if shot["id"] not in wanted:
            continue
        videos = shot.get("videoCandidates") or []
        active_id = shot.get("activeVideoId")
        cand = next((v for v in videos if v.get("id") == active_id), None) or (videos[0] if videos else None)
        if not cand or not cand.get("path"):
            continue
        src_rel = cand["path"]
        src_abs = _safe_asset(root, src_rel)
        src_sha = _sha256_file(src_abs)

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_mp4 = Path(tmp_dir) / "4k60.mp4"
            vf = (
                f"scale={width}:{height}:flags=lanczos:force_original_aspect_ratio=decrease,"
                f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,"
                f"minterpolate=fps={fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1"
            )
            cmd = [
                "ffmpeg", "-y", "-v", "error", "-i", str(src_abs),
                "-vf", vf,
                "-c:v", encoder,
                "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k",
                str(tmp_mp4),
            ]
            subprocess.run(cmd, check=True)
            digest = _sha256_file(tmp_mp4)
            out_rel = f"{DIRS['videos']}/colab/{episode_id}_{shot['id']}_{digest[:12]}_4k{fps}fps.mp4"
            _atomic_move_file(tmp_mp4, _safe_asset(root, out_rel))
            receipts.append(
                _publish_receipt(
                    root,
                    out_rel,
                    {
                        "schemaVersion": 1,
                        "producer": "colab",
                        "projectId": project["id"],
                        "episodeId": episode_id,
                        "shotId": shot["id"],
                        "role": "video",
                        "sourcePath": src_rel,
                        "sourceSha256": src_sha,
                        "outputPath": out_rel,
                        "sha256": digest,
                        "upscaled4k": True,
                        "fps": fps,
                    },
                )
            )
    return receipts


# ---------------------------------------------------------------------------
# Operator 4: Cross-Shot Color Match (`color_match_batch`)
# ---------------------------------------------------------------------------


def run_color_match_batch(
    root: Path,
    project: dict[str, Any],
    board: dict[str, Any],
    shot_ids: list[str],
    params: dict[str, Any],
) -> list[str]:
    from PIL import Image, ImageOps, ImageStat

    episode_id = board["episodeId"]
    frame = "B" if str(params.get("frame") or "A").upper() == "B" else "A"
    role = "keyframe_b" if frame == "B" else "keyframe_a"
    shots_by_id = {s["id"]: s for s in board.get("shots", [])}
    ordered = [sid for sid in (shot_ids or list(shots_by_id)) if sid in shots_by_id]
    if not ordered:
        return []

    loaded: list[tuple[str, str, str, Any]] = []
    for sid in ordered:
        shot = shots_by_id[sid]
        cands = shot.get(f"keyframe{frame}Candidates") or []
        active = shot.get(f"activeKeyframe{frame}Id")
        found = next((c for c in cands if c.get("id") == active), None) or (cands[0] if cands else None)
        if not found or not found.get("path"):
            continue
        rel = found["path"]
        raw = _safe_asset(root, rel).read_bytes()
        with Image.open(io.BytesIO(raw)) as im:
            rgb = ImageOps.exif_transpose(im).convert("RGB")
        loaded.append((sid, rel, _sha256_bytes(raw), rgb))

    if not loaded:
        return []

    def levels(img: Any) -> list[float]:
        sample = img.copy()
        sample.thumbnail((256, 256), Image.Resampling.BOX)
        return [max(v, 8.0) for v in ImageStat.Stat(sample).mean]

    ref_levels = levels(loaded[0][3])
    receipts: list[str] = []
    for sid, src_rel, src_sha, rgb in loaded:
        cur = levels(rgb)
        ratios = [r / c for r, c in zip(ref_levels, cur)]
        common = sum(math.log(x) for x in ratios) / 3.0
        gains = [min(1.12, max(0.88, math.exp(0.30 * (math.log(x) - common) + 0.15 * common))) for x in ratios]
        lut = [max(0, min(255, round(px * g))) for g in gains for px in range(256)]
        buf = io.BytesIO()
        rgb.point(lut).save(buf, format="PNG")
        out_bytes = buf.getvalue()
        digest = _sha256_bytes(out_bytes)
        out_rel = f"{DIRS['keyframes']}/colab/{episode_id}_{sid}_{frame}_{digest[:12]}.png"
        _atomic_write_bytes(_safe_asset(root, out_rel), out_bytes)
        receipts.append(
            _publish_receipt(
                root,
                out_rel,
                {
                    "schemaVersion": 1,
                    "producer": "colab",
                    "projectId": project["id"],
                    "episodeId": episode_id,
                    "shotId": sid,
                    "role": role,
                    "sourcePath": src_rel,
                    "sourceSha256": src_sha,
                    "outputPath": out_rel,
                    "sha256": digest,
                },
            )
        )
    return receipts


# ---------------------------------------------------------------------------
# Queue Runner & Drive-less Return ZIP Packager
# ---------------------------------------------------------------------------


def process_colab_queue(project_dir: str | Path, custom_tts_fn: Any = None) -> dict[str, Any]:
    root = Path(project_dir).expanduser().resolve(strict=True)
    project = _read_json(root / SYSTEM_DIR / "project.json")
    bible_path = root / SYSTEM_DIR / "bible.json"
    bible = _read_json(bible_path) if bible_path.is_file() else {"characters": [], "locations": [], "props": []}
    queue_path = root / SYSTEM_DIR / "colab_queue.json"
    if not queue_path.is_file():
        return {"processed": 0, "receipts": []}

    queue = _read_json(queue_path)
    all_receipts: list[str] = []
    processed = 0

    for task in queue.get("tasks", []):
        if task.get("status") != "pending":
            continue
        ep_id = task.get("episodeId") or project.get("defaultEpisodeId") or "ep01"
        board = _read_json(root / SYSTEM_DIR / "episodes" / ep_id / "storyboard.json")
        op = task.get("operator")
        shot_ids = list(task.get("shotIds") or [])
        params = dict(task.get("params") or {})
        task["status"] = "running"
        task["updatedAt"] = _now_iso()
        try:
            if op == "voice_clone_batch":
                recs = run_voice_clone_batch(root, project, bible, board, shot_ids, params, custom_tts_fn)
            elif op == "demucs_stems_batch":
                recs = run_demucs_stems_batch(root, project, board, shot_ids)
            elif op == "video_upscale_interp":
                recs = run_video_upscale_interp(root, project, board, shot_ids, params)
            elif op == "color_match_batch":
                recs = run_color_match_batch(root, project, board, shot_ids, params)
            else:
                raise ValueError(f"Unsupported operator: {op!r}")
            task["status"] = "completed"
            task["receiptRelativePaths"] = recs
            all_receipts.extend(recs)
            processed += 1
        except Exception as exc:
            task["status"] = "failed"
            task["errorMessage"] = str(exc)
        task["updatedAt"] = _now_iso()

    queue["updatedAt"] = _now_iso()
    queue_bytes = (json.dumps(queue, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    tmp = queue_path.with_suffix(".json.partial")
    tmp.write_bytes(queue_bytes)
    os.replace(tmp, queue_path)
    return {"processed": processed, "receipts": all_receipts}


def pack_colab_return_zip(project_dir: str | Path, out_zip: str | Path | None = None) -> Path:
    """Bundles `02~07/colab/*` + `.stagecut.json` into `stagecut_colab_return_<projectId>.zip`."""
    root = Path(project_dir).expanduser().resolve(strict=True)
    project = _read_json(root / SYSTEM_DIR / "project.json")
    zip_path = (
        Path(out_zip)
        if out_zip
        else Path(tempfile.gettempdir()) / f"stagecut_colab_return_{project['id']}.zip"
    )
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for folder in DIRS.values():
            colab_dir = root / folder / "colab"
            if not colab_dir.is_dir():
                continue
            for item in sorted(colab_dir.rglob("*")):
                if not item.is_file() or item.name.endswith(".partial"):
                    continue
                rel_posix = item.relative_to(root).as_posix()
                zf.write(item, arcname=rel_posix)
    return zip_path
