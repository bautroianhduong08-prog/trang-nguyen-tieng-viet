import argparse
import asyncio
import json
import os
import re
import socket
import subprocess
import aiohttp
import edge_tts

# Ep dung IPv4 de tranh timeout IPv6 (~15s/ket noi) tren Windows
_orig_tcp_connector_init = aiohttp.TCPConnector.__init__


def _ipv4_tcp_connector_init(self, *args, **kwargs):
    kwargs.setdefault("family", socket.AF_INET)
    return _orig_tcp_connector_init(self, *args, **kwargs)


aiohttp.TCPConnector.__init__ = _ipv4_tcp_connector_init

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
FRAME_SEC = 0.024  # MPEG2 Layer3 24kHz 48kbps mono = 576 samples / 24000 Hz


def load_grades():
    code = "const window = {};\n"
    with open(os.path.join(ROOT_DIR, "data", "grades.js"), encoding="utf-8") as f:
        code += f.read() + "\n"
    code += "console.log(JSON.stringify(window.TNTV_GRADES || []));\n"
    res = subprocess.run(["node", "-"], input=code, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout)


def load_grade_questions(grade: dict):
    base_dir = os.path.join(ROOT_DIR, grade["basePath"].replace("/", os.sep))
    code = "const window = {};\n"
    for rel in grade.get("dataFiles", []):
        fp = os.path.join(base_dir, rel.replace("/", os.sep))
        if not os.path.exists(fp):
            continue
        with open(fp, encoding="utf-8") as f:
            code += f.read() + "\n"
    code += "console.log(JSON.stringify([...(window.TNTV_DATA.exams || []), ...(window.TNTV_DATA.stages || [])]));\n"
    res = subprocess.run(["node", "-"], input=code, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        raise RuntimeError(res.stderr)
    sets = json.loads(res.stdout)
    return [q for s in sets for q in s.get("questions", [])]


def clean_text(t: str) -> str:
    if not t:
        return ""
    t = re.sub(r"</?u>", "", t, flags=re.IGNORECASE)
    t = re.sub(r"\*\*([^*\n]+?)\*\*", r"\1", t)
    t = re.sub(r"(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)", r"\1\2", t)
    t = re.sub(r"<br\s*/?>", ", ", t, flags=re.IGNORECASE)
    t = re.sub(r"\{(\d+)\}", " chỗ trống ", t)
    t = re.sub(r"\[\.\.\.\]", " chỗ trống ", t)
    t = re.sub(r"\.{3,}", " chỗ trống ", t)
    t = t.replace("\n", ". ")
    t = re.sub(r"\s+", " ", t).strip()
    return t


def build_speech_text(q: dict) -> str:
    parts = [f"Câu {q['num']}. {clean_text(q.get('prompt', ''))}"]
    if q.get("subprompt"):
        parts.append(clean_text(q["subprompt"]))
    if q.get("passage"):
        parts.append(clean_text(q["passage"]))
    if q["type"] == "fill_blank" and q.get("template"):
        tpl = clean_text(q["template"])
        if tpl and tpl != clean_text(q.get("subprompt", "")):
            parts.append(tpl)
    elif q["type"] == "mcq":
        opts = q.get("options", [])
        if opts and all(o.get("text") for o in opts):
            opt_txt = ". ".join(f"Đáp án {o['id'].upper()}: {clean_text(o['text'])}" for o in opts)
            parts.append(opt_txt)
    elif q["type"] == "order" and q.get("mode") == "words":
        tiles = [clean_text(t) for t in q.get("tiles", [])]
        if tiles:
            parts.append("Các thẻ từ: " + ", ".join(tiles))
    elif q["type"] == "highlight" and not q.get("passage"):
        toks = [clean_text(t) for t in q.get("tokens", [])]
        if toks:
            parts.append("Các tiếng: " + " ".join(toks))

    text = ". ".join(p for p in parts if p)
    text = re.sub(r"\.\.+", ".", text)
    text = re.sub(r"\s+", " ", text).strip()
    if text and text[-1] not in ".!?":
        text += "."
    return text


def parse_mp3_frames(buf: bytes):
    pos = 0
    frames = []
    n = len(buf)
    while pos + 4 <= n:
        if buf[pos] == 0xFF and (buf[pos + 1] & 0xE0) == 0xE0:
            padding = (buf[pos + 2] >> 1) & 1
            flen = 144 + padding
            if pos + flen > n:
                break
            frames.append(buf[pos : pos + flen])
            pos += flen
        else:
            pos += 1
    return frames


async def synth_batch(out_dir: str, batch: list, stats: dict):
    # Use a distinct spoken marker per item and slice exact MP3 frame ranges
    parts = []
    markers = []
    for idx, (_, txt) in enumerate(batch):
        clean = txt.strip()
        if clean and clean[-1] not in ".!?…":
            clean += "."
        marker = f"Ngắt đoạn số {idx + 1}!"
        parts.append(clean)
        parts.append(marker)
        markers.append(marker)
    full_text = " ".join(parts)

    for attempt in range(3):
        try:
            comm = edge_tts.Communicate(
                full_text,
                "vi-VN-HoaiMyNeural",
                rate="-8%",
                boundary="SentenceBoundary",
                max_retries=0,
            )
            buf = bytearray()
            bounds = []

            async def _collect():
                async for ch in comm.stream():
                    if ch["type"] == "audio":
                        buf.extend(ch["data"])
                    elif ch["type"] == "SentenceBoundary":
                        bounds.append(ch)

            await asyncio.wait_for(_collect(), timeout=55.0)
            frames = parse_mp3_frames(bytes(buf))
            if not frames:
                raise RuntimeError("No MP3 frames")

            # Locate marker boundaries in order
            m_indices = []
            search_from = 0
            for m in markers:
                found = -1
                for bi in range(search_from, len(bounds)):
                    if m in bounds[bi]["text"]:
                        found = bi
                        break
                if found < 0:
                    raise RuntimeError(f"Missing marker: {m}")
                m_indices.append(found)
                search_from = found + 1

            # Extract each item between previous marker end and current marker start
            for idx, (name, _) in enumerate(batch):
                m_idx = m_indices[idx]
                if idx == 0:
                    start_sec = 0.0
                else:
                    prev_m = bounds[m_indices[idx - 1]]
                    start_sec = (prev_m["offset"] + prev_m["duration"]) / 1e7
                end_sec = bounds[m_idx]["offset"] / 1e7

                f_start = max(0, int(start_sec / FRAME_SEC) - 1)
                f_end = min(len(frames), int(end_sec / FRAME_SEC) + 1)
                clip = b"".join(frames[f_start:f_end])
                if len(clip) <= 500:
                    raise RuntimeError(f"Short clip for {name}")
                out_path = os.path.join(out_dir, name)
                tmp_path = out_path + ".tmp"
                with open(tmp_path, "wb") as f:
                    f.write(clip)
                os.replace(tmp_path, out_path)
                stats["done"] += 1

            total_done = stats["done"] + stats["skipped"]
            print(f"  Tien do: {total_done}/{stats['total']} (moi: {stats['done']})", flush=True)
            await asyncio.sleep(1.5)
            return True
        except Exception as e:
            if attempt == 2:
                print(f"  Batch loi ({len(batch)} file): {type(e).__name__}: {e}", flush=True)
                return False
            wait_s = (8.0 + 6.0 * attempt) if "ConnectionClosed" in type(e).__name__ else (3.0 * (attempt + 1))
            await asyncio.sleep(wait_s)


async def synth_single(out_dir: str, name: str, text: str, stats: dict, sem: asyncio.Semaphore | None = None):
    out_path = os.path.join(out_dir, name)
    tmp_path = out_path + ".tmp"

    async def _run():
        for attempt in range(4):
            try:
                comm = edge_tts.Communicate(text, "vi-VN-HoaiMyNeural", rate="-8%", max_retries=0)
                await asyncio.wait_for(comm.save(tmp_path), timeout=55.0)
                if os.path.exists(tmp_path) and os.path.getsize(tmp_path) > 500:
                    os.replace(tmp_path, out_path)
                    stats["done"] += 1
                    total_done = stats["done"] + stats["skipped"]
                    if stats["done"] % 5 == 0 or total_done == stats["total"]:
                        print(f"  Tien do: {total_done}/{stats['total']} (moi: {stats['done']})", flush=True)
                    await asyncio.sleep(1.5)
                    return
                raise RuntimeError("Empty audio file")
            except Exception as e:
                if os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
                if attempt == 3:
                    stats["failed"].append((name, f"{type(e).__name__}: {e}"))
                else:
                    wait_s = (8.0 + 6.0 * attempt) if "ConnectionClosed" in type(e).__name__ else (3.0 * (attempt + 1))
                    await asyncio.sleep(wait_s)

    if sem is not None:
        async with sem:
            await _run()
    else:
        await _run()


async def process_grade(grade: dict, batch_size: int, concurrency: int = 5):
    base_dir = os.path.join(ROOT_DIR, grade["basePath"].replace("/", os.sep))
    out_dir = os.path.join(base_dir, "assets", "audio")
    os.makedirs(out_dir, exist_ok=True)

    for fn in os.listdir(out_dir):
        p = os.path.join(out_dir, fn)
        if fn.endswith(".tmp") or (fn.endswith(".mp3") and os.path.getsize(p) <= 500):
            os.remove(p)

    questions = load_grade_questions(grade)
    is_young = grade.get("learnerCall", "bé") == "bé"
    fx_ok = "Chính xác! Bé giỏi quá!" if is_young else "Chính xác! Em làm rất tốt!"
    fx_wrong = "Chưa đúng rồi, bé xem lại đáp án nhé!" if is_young else "Chưa đúng rồi, em xem lại đáp án nhé!"

    all_specs = [("fx_ok.mp3", fx_ok), ("fx_wrong.mp3", fx_wrong)]
    seen_ids = set()
    for q in questions:
        qid = q["id"]
        if qid in seen_ids:
            continue
        seen_ids.add(qid)
        all_specs.append((f"{qid}.mp3", build_speech_text(q)))

    pending = []
    skipped = 0
    for name, txt in all_specs:
        out_path = os.path.join(out_dir, name)
        if os.path.exists(out_path) and os.path.getsize(out_path) > 500:
            skipped += 1
        else:
            pending.append((name, txt))

    stats = {"done": 0, "skipped": skipped, "failed": [], "total": len(all_specs)}
    print(f"[{grade['id']}] Tong={len(all_specs)}, da co={skipped}, can tao={len(pending)} (concurrency={concurrency}, batch={batch_size})", flush=True)

    sem = asyncio.Semaphore(max(1, concurrency))
    for round_idx in range(3):
        remaining = [
            (name, txt)
            for name, txt in pending
            if not (os.path.exists(os.path.join(out_dir, name)) and os.path.getsize(os.path.join(out_dir, name)) > 500)
        ]
        if not remaining:
            break
        if round_idx > 0:
            stats["failed"].clear()
            print(f"[{grade['id']}] Luot bo sung {round_idx + 1}: con {len(remaining)} file, nghi 20s...", flush=True)
            await asyncio.sleep(20.0)

        remaining.sort(key=lambda x: len(x[1].encode("utf-8")))
        if batch_size <= 1:
            await asyncio.gather(*(synth_single(out_dir, name, txt, stats, sem) for name, txt in remaining))
        else:
            i = 0
            while i < len(remaining):
                chunk = []
                byte_len = 0
                while i < len(remaining) and len(chunk) < batch_size:
                    item = remaining[i]
                    add_bytes = len(item[1].encode("utf-8")) + 24
                    if chunk and byte_len + add_bytes > 500:
                        break
                    chunk.append(item)
                    byte_len += add_bytes
                    i += 1
                if len(chunk) == 1:
                    await synth_single(out_dir, chunk[0][0], chunk[0][1], stats, sem)
                else:
                    ok = await synth_batch(out_dir, chunk, stats)
                    if not ok:
                        await asyncio.gather(*(synth_single(out_dir, name, txt, stats, sem) for name, txt in chunk))

    print(
        f"[{grade['id']}] Ket qua: co san={stats['skipped']}, tao moi={stats['done']}, loi={len(stats['failed'])}",
        flush=True,
    )
    if stats["failed"]:
        for item in stats["failed"][:20]:
            print("  FAIL:", item, flush=True)


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--grade", default="lop1", help="lop1, lop4, or all")
    parser.add_argument("--batch-size", type=int, default=5)
    parser.add_argument("--concurrency", type=int, default=1)
    args = parser.parse_args()

    grades = load_grades()
    targets = [g for g in grades if args.grade == "all" or g["id"] == args.grade]
    for g in targets:
        await process_grade(g, args.batch_size, args.concurrency)


if __name__ == "__main__":
    asyncio.run(main())
