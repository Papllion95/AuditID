#!/usr/bin/env python3
"""
recognize.py — identify the song playing in a captured system-audio clip.

Input is the raw ScreenCaptureKit buffer (float32 little-endian, 48 kHz, mono)
or any audio file ffmpeg understands.

Strategy: cut the clip into overlapping 6s windows, ask two engines (Shazam,
NetEase audio-match) for each window, and keep the answer that gets the most
votes. A single noisy window can therefore never produce a result on its own.

Usage: python recognize.py <raw-or-audio> [--json]
Output: one JSON line {songs:[...], votes:{...}, loudness_db, silent}
"""

import asyncio
import json
import os
import re
import re
import shutil
import subprocess
import sys
import tempfile

WINDOW = 5.0
OFFSETS = (0.0, 2.0, 4.0)
RECOGNIZE_TIMEOUT = float(os.environ.get("MUSICID_RECOGNIZE_TIMEOUT", "5"))
NCM_TIMEOUT = float(os.environ.get("MUSICID_NCM_TIMEOUT", "20"))
FFMPEG_TIMEOUT = 20
HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(HERE)
NCM_HELPER = os.path.join(PLUGIN_DIR, "vendor", "ncm-afp", "match.mjs")


def find_tool(name: str) -> str:
    path = shutil.which(name)
    if not path:
        fallback = f"/opt/homebrew/bin/{name}"
        if os.path.exists(fallback):
            return fallback
        raise FileNotFoundError(f"{name} not found")
    return path


def find_node():
    for candidate in ("node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"):
        path = shutil.which(candidate) if os.sep not in candidate else (candidate if os.path.exists(candidate) else None)
        if path:
            return path
    return None


def input_args(src: str):
    """ffmpeg input flags for a raw capture buffer or a regular audio file."""
    if src.endswith(".f32"):
        return ["-f", "f32le", "-ar", "48000", "-ac", "1"]
    return []


def mean_db(src: str) -> float:
    try:
        proc = subprocess.run(
            [find_tool("ffmpeg"), "-hide_banner", *input_args(src), "-i", src,
             "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True, text=True, timeout=FFMPEG_TIMEOUT,
        )
        match = re.search(r"mean_volume:\s*(-?[\d.]+) dB", proc.stderr)
        return float(match.group(1)) if match else -120.0
    except Exception:
        return -120.0


def ffmpeg(args) -> bool:
    try:
        return subprocess.run([find_tool("ffmpeg"), "-v", "error", "-y", *args],
                              capture_output=True, timeout=FFMPEG_TIMEOUT).returncode == 0
    except Exception:
        return False


def cut_wav(src: str, start: float, duration: float, out: str) -> bool:
    """44.1 kHz mono WAV window — what Shazam likes best."""
    ok = ffmpeg([*input_args(src), "-i", src, "-ss", str(start), "-t", str(duration),
                 "-vn", "-ac", "1", "-ar", "44100", out])
    return ok and os.path.exists(out) and os.path.getsize(out) > 4096


def cut_raw(src: str, start: float, duration: float, out: str) -> bool:
    """48 kHz mono float32 window — the exact format the NetEase fingerprint wants."""
    ok = ffmpeg([*input_args(src), "-i", src, "-ss", str(start), "-t", str(duration),
                 "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", out])
    return ok and os.path.exists(out) and os.path.getsize(out) >= 48000 * 4


def ncm_match(raw: str, duration: float) -> dict | None:
    node = find_node()
    if not node or not os.path.exists(NCM_HELPER):
        return None
    try:
        proc = subprocess.run([node, NCM_HELPER, raw, str(int(duration))],
                              capture_output=True, text=True, timeout=NCM_TIMEOUT)
        lines = (proc.stdout or "").strip().splitlines()
        if not lines:
            return None
        payload = json.loads(lines[-1])
        if payload.get("error") or not payload.get("matched"):
            return None
        title = str(payload.get("title") or "").strip()
        if not title:
            return None
        return {
            "title": title,
            "artist": str(payload.get("artist") or "").strip(),
            "artwork_url": str(payload.get("cover") or "").replace("http://", "https://", 1),
            "external_url": str(payload.get("url") or ""),
            "source": "netease",
        }
    except Exception:
        return None


async def shazam_match(wav: str) -> dict | None:
    try:
        from shazamio import Shazam
    except ImportError:
        return None
    client = Shazam()
    try:
        result = await asyncio.wait_for(client.recognize(wav), timeout=RECOGNIZE_TIMEOUT)
    except Exception:
        return None
    finally:
        close = getattr(client, "close", None)
        if callable(close):
            try:
                await close()
            except Exception:
                pass
    track = (result or {}).get("track") or {}
    title = str(track.get("title") or "").strip()
    if not title:
        return None
    images = track.get("images") or {}
    return {
        "title": title,
        "artist": str(track.get("subtitle") or "").strip(),
        "artwork_url": images.get("coverarthq") or images.get("coverart") or "",
        "external_url": "",
        "source": "shazam",
    }


def sync_window(src: str, index: int, offset: float, tmp: str):
    """Cut one window and return the NetEase answer (Shazam runs async)."""
    ncm_raw = os.path.join(tmp, f"seg{index}.f32")
    found = []
    if cut_raw(src, offset, WINDOW, ncm_raw):
        found.append(ncm_match(ncm_raw, WINDOW))
    return found


async def async_window(src: str, index: int, offset: float, tmp: str):
    wav = os.path.join(tmp, f"seg{index}.wav")
    found = []
    if cut_wav(src, offset, WINDOW, wav):
        found.append(await shazam_match(wav))
    found.extend(await asyncio.to_thread(sync_window, src, index, offset, tmp))
    return found


async def run(src: str) -> dict:
    loudness = mean_db(src)
    if loudness <= -50:
        return {"songs": [], "votes": {}, "loudness_db": loudness, "silent": True}

    votes = {}
    with tempfile.TemporaryDirectory() as tmp:
        windows = await asyncio.gather(
            *(async_window(src, index, offset, tmp) for index, offset in enumerate(OFFSETS))
        )
        for found in windows:
            for song in found:
                if not song:
                    continue
                key = f"{song['title'].casefold()}|{song['artist'].casefold()}"
                entry = votes.setdefault(key, {"song": song, "count": 0})
                entry["count"] += 1
                if len(json.dumps(song)) > len(json.dumps(entry["song"])):
                    entry["song"] = song

    def norm(value):
        return re.sub(r"[^0-9a-z\u3400-\u9fff]+", "", str(value or "").casefold())

    def script_of(value):
        return "cjk" if re.search(r"[\u3400-\u9fff]", str(value or "")) else "latin"

    merged = []
    for entry in sorted(votes.values(), key=lambda item: item["count"], reverse=True):
        title = norm(entry["song"].get("title"))
        artist = norm(entry["song"].get("artist"))
        for target in merged:
            if norm(target["song"].get("title")) != title:
                continue
            other = norm(target["song"].get("artist"))
            if artist == other or (artist and other and (artist in other or other in artist)) \
                    or script_of(entry["song"].get("artist")) != script_of(target["song"].get("artist")):
                target["count"] += entry["count"]
                if len(json.dumps(entry["song"])) > len(json.dumps(target["song"])):
                    target["song"] = entry["song"]
                break
        else:
            merged.append({"song": entry["song"], "count": entry["count"]})

    ordered = sorted(merged, key=lambda item: item["count"], reverse=True)
    songs = []
    for entry in ordered:
        song = dict(entry["song"])
        song["votes"] = entry["count"]
        song["confidence"] = "high" if entry["count"] >= 2 else "low"
        songs.append(song)
    return {"songs": songs, "votes": {k: v["count"] for k, v in votes.items()},
            "loudness_db": loudness, "silent": False}


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--shazam":
        wav = sys.argv[2]
        try:
            song = asyncio.run(shazam_match(wav))
        except Exception as error:
            song = None
            print(json.dumps({"error": f"{type(error).__name__}: {error}"}), file=sys.stderr)
        print(json.dumps({"song": song}, ensure_ascii=False))
        return
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: recognize.py <raw-or-audio>"}))
        sys.exit(2)
    src = sys.argv[1]
    if not os.path.exists(src):
        print(json.dumps({"error": f"file not found: {src}"}))
        sys.exit(2)
    try:
        result = asyncio.run(run(src))
    except Exception as error:
        result = {"error": f"{type(error).__name__}: {error}", "songs": [], "votes": {}}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
