#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "edge-tts>=6.1.12",
# ]
# ///
"""
StageCut Tier 0 Zero-Key Neural Dialogue TTS Helper.
Invoked via `uv run --python 3.11 tools/python/tts_edge.py ...`
Generates neural MP3 audio and synchronized SubMaker `.srt` subtitles,
emitting a single JSON object on stdout.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import pathlib
import sys


def format_srt_timestamp(seconds: float) -> str:
    clamped = max(0.0, seconds)
    total_ms = int(round(clamped * 1000))
    hours = total_ms // 3_600_000
    rem = total_ms % 3_600_000
    minutes = rem // 60_000
    rem = rem % 60_000
    secs = rem // 1000
    millis = rem % 1000
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def build_fallback_srt(text: str, duration_sec: float) -> str:
    end_ts = format_srt_timestamp(max(0.8, duration_sec))
    clean_text = " ".join(line.strip() for line in text.splitlines() if line.strip()) or text.strip()
    return f"1\n00:00:00,000 --> {end_ts}\n{clean_text}\n"


async def synthesize(
    text: str,
    voice: str,
    rate: str,
    out_audio: pathlib.Path,
    out_srt: pathlib.Path | None,
) -> dict[str, object]:
    import edge_tts

    out_audio.parent.mkdir(parents=True, exist_ok=True)
    if out_srt is not None:
        out_srt.parent.mkdir(parents=True, exist_ok=True)

    communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    submaker = edge_tts.SubMaker()

    audio_bytes = bytearray()
    max_end_100ns = 0

    async for chunk in communicate.stream():
        chunk_type = chunk.get("type")
        if chunk_type == "audio":
            data = chunk.get("data", b"")
            if isinstance(data, (bytes, bytearray)):
                audio_bytes.extend(data)
        elif chunk_type in ("WordBoundary", "SentenceBoundary"):
            offset = int(chunk.get("offset", 0) or 0)
            duration = int(chunk.get("duration", 0) or 0)
            if offset + duration > max_end_100ns:
                max_end_100ns = offset + duration
            # Compatible with both edge-tts 6.x (`create_sub`) and 7.x (`feed`)
            if hasattr(submaker, "feed"):
                submaker.feed(chunk)  # type: ignore[attr-defined]
            elif hasattr(submaker, "create_sub"):
                submaker.create_sub((offset, duration), str(chunk.get("text", "")))  # type: ignore[attr-defined]

    if len(audio_bytes) == 0:
        raise RuntimeError("edge-tts returned 0 audio bytes")

    out_audio.write_bytes(bytes(audio_bytes))

    # Edge-TTS default 24kHz 48kbps mono MP3 is ~6000 bytes/sec
    estimated_from_bytes = max(0.4, round(len(audio_bytes) / 6000.0, 3))
    duration_sec = (
        round(max_end_100ns / 10_000_000.0, 3)
        if max_end_100ns > 0
        else estimated_from_bytes
    )

    srt_written_path: str | None = None
    if out_srt is not None:
        srt_content = ""
        if hasattr(submaker, "get_srt"):
            srt_content = str(submaker.get_srt())  # type: ignore[attr-defined]
        elif hasattr(submaker, "generate_subs"):
            srt_content = str(submaker.generate_subs())  # type: ignore[attr-defined]

        if not srt_content.strip():
            srt_content = build_fallback_srt(text, duration_sec)

        out_srt.write_text(srt_content, encoding="utf-8")
        srt_written_path = str(out_srt.resolve())

    return {
        "ok": True,
        "audioPath": str(out_audio.resolve()),
        "srtPath": srt_written_path,
        "durationSec": duration_sec,
        "voice": voice,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="StageCut Edge-TTS synthesizer")
    parser.add_argument("--text", required=True, help="Dialogue text to synthesize")
    parser.add_argument("--voice", default="zh-CN-YunxiNeural", help="Edge-TTS voice ID")
    parser.add_argument("--rate", default="+0%", help="Speech rate adjustment, e.g. +0% or +10%")
    parser.add_argument(
        "--out-audio",
        "--output",
        dest="out_audio",
        required=True,
        help="Target MP3 output file path",
    )
    parser.add_argument(
        "--out-srt",
        dest="out_srt",
        default="",
        help="Optional target SRT subtitle output file path",
    )
    return parser.parse_args()


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    args = parse_args()
    text = str(args.text).strip()
    if not text:
        print(json.dumps({"ok": False, "error": "Empty --text provided"}, ensure_ascii=False))
        return 1

    out_audio = pathlib.Path(args.out_audio)
    out_srt = pathlib.Path(args.out_srt) if str(args.out_srt).strip() else None

    try:
        result = asyncio.run(
            synthesize(
                text=text,
                voice=str(args.voice).strip() or "zh-CN-YunxiNeural",
                rate=str(args.rate).strip() or "+0%",
                out_audio=out_audio,
                out_srt=out_srt,
            )
        )
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as exc:  # noqa: BLE001
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": str(exc),
                },
                ensure_ascii=False,
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
