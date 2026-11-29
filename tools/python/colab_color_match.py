"""StageCut keyframe color matching. Runs with the Pillow included in Google Colab."""

import hashlib
import io
import json
import math
import os
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile

from PIL import Image, ImageCms, ImageOps, ImageStat


SYSTEM_DIR = "99_系统工程档案"
KEYFRAMES_DIR = "04_同构首尾关键帧"


def _asset(root, relative):
    posix = PurePosixPath(relative)
    if not relative or posix.is_absolute() or ".." in posix.parts or "\\" in relative or ":" in relative:
        raise ValueError(f"Invalid project-relative asset path: {relative!r}")
    resolved = (root / posix).resolve()
    resolved.relative_to(root)
    return resolved


def _read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _read_source(root, shot, frame, candidate_id):
    candidates = shot.get(f"keyframe{frame}Candidates", [])
    selected = candidate_id or shot.get(f"activeKeyframe{frame}Id")
    found = next((c for c in candidates if c["id"] == selected), None)
    if selected and found is None:
        raise ValueError(f"{shot['id']} frame {frame}: candidate {selected!r} is missing")
    if found is None and len(candidates) == 1:
        found = candidates[0]
    if found is None:
        raise ValueError(f"{shot['id']} frame {frame}: select a keyframe candidate in StageCut, then sync")
    source_path = found["path"]
    source_file = _asset(root, source_path)
    source_bytes = source_file.read_bytes()
    with Image.open(io.BytesIO(source_bytes)) as opened:
        image = ImageOps.exif_transpose(opened)
        alpha = image.convert("RGBA").getchannel("A") if ("A" in image.getbands() or "transparency" in image.info) else None
        rgb = image.convert("RGB")
        profile = image.info.get("icc_profile")
        if profile:
            rgb = ImageCms.profileToProfile(rgb, io.BytesIO(profile), ImageCms.createProfile("sRGB"))
    return source_path, hashlib.sha256(source_bytes).hexdigest(), rgb, alpha


def _channel_levels(rgb, alpha):
    sample = rgb.copy()
    sample.thumbnail((256, 256), Image.Resampling.BOX)
    mask = None
    if alpha is not None:
        mask = alpha.resize(sample.size, Image.Resampling.BOX).point(lambda value: 255 if value >= 128 else 0)
        if mask.getbbox() is None:
            raise ValueError("The keyframe contains no visible pixels")
    return [max(level, 8.0) for level in ImageStat.Stat(sample, mask).mean]


def _match(rgb, alpha, reference_levels):
    levels = _channel_levels(rgb, alpha)
    ratios = [ref / level for ref, level in zip(reference_levels, levels)]
    # Keep deliberate exposure and lighting differences. Limit each RGB channel to ±12%.
    common = sum(math.log(ratio) for ratio in ratios) / 3.0
    gains = [min(1.12, max(0.88, math.exp(0.30 * (math.log(ratio) - common) + 0.15 * common))) for ratio in ratios]
    lut = [max(0, min(255, round(pixel * gain))) for gain in gains for pixel in range(256)]
    corrected = rgb.point(lut)
    if alpha is not None:
        corrected.putalpha(alpha)
    target = io.BytesIO()
    corrected.save(target, format="PNG")
    return target.getvalue()


def _publish(path, data):
    if path.is_file():
        if path.read_bytes() != data:
            raise FileExistsError(f"Different data already exists at {path}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, suffix=".partial", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        temp_path.write_bytes(data)
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)


def color_match_project(project_dir, project_id, episode_id, shot_ids=None, frame="A",
                        reference_shot_id=None, candidate_ids=None):
    """Color-match the selected A or B candidates to one reference shot and publish a receipt per output."""
    root = Path(project_dir).expanduser().resolve(strict=True)
    if frame not in ("A", "B"):
        raise ValueError("frame must be 'A' or 'B'")
    meta_file = root / SYSTEM_DIR / "project.json"
    if not meta_file.is_file():
        meta_file = root / "project.json"
    if _read_json(meta_file).get("id") != project_id:
        raise ValueError("The project folder does not match the selected StageCut project")
    if len(PurePosixPath(episode_id).parts) != 1 or episode_id in (".", ".."):
        raise ValueError("Invalid episode ID")
    relative_board = f"episodes/{episode_id}/storyboard.json"
    board_file = _asset(root, f"{SYSTEM_DIR}/{relative_board}")
    if not board_file.is_file():
        board_file = _asset(root, relative_board)
    board = _read_json(board_file)
    if board.get("episodeId") != episode_id:
        raise ValueError("Storyboard episode mismatch")
    shots = {shot["id"]: shot for shot in board["shots"]}
    selected = list(shots) if shot_ids is None else list(dict.fromkeys(shot_ids))
    if not selected:
        raise ValueError("Select at least one shot")
    reference_id = reference_shot_id or selected[0]
    candidate_ids = candidate_ids or {}
    for shot_id in [reference_id, *selected]:
        if shot_id not in shots:
            raise ValueError(f"Unknown shot {shot_id!r}. Available shots: {list(shots)}")
    ref_path, ref_hash, ref_rgb, ref_alpha = _read_source(root, shots[reference_id], frame, candidate_ids.get(reference_id))
    levels = _channel_levels(ref_rgb, ref_alpha)
    receipts = []
    for shot_id in selected:
        source_path, source_hash, rgb, alpha = _read_source(root, shots[shot_id], frame, candidate_ids.get(shot_id))
        output_bytes = _match(rgb, alpha, levels)
        digest = hashlib.sha256(output_bytes).hexdigest()
        identity = [project_id, episode_id, shot_id, frame, source_path, source_hash, reference_id, ref_path, ref_hash, digest]
        key = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode("utf-8")).hexdigest()
        output_path = f"{KEYFRAMES_DIR}/colab/{key}.png"
        receipt = {
            "schemaVersion": 1, "producer": "colab", "projectId": project_id,
            "episodeId": episode_id, "shotId": shot_id, "role": f"keyframe_{frame.lower()}",
            "sourcePath": source_path, "sourceSha256": source_hash,
            "outputPath": output_path, "sha256": digest, "referenceShotId": reference_id,
            "referencePath": ref_path, "referenceSha256": ref_hash,
        }
        _publish(_asset(root, output_path), output_bytes)
        _publish(_asset(root, output_path + ".stagecut.json"),
                 (json.dumps(receipt, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
        print(f"{episode_id}/{shot_id} {frame} → {output_path}")
        receipts.append(receipt)
    return receipts
