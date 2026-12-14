import argparse
import asyncio
import json
import os
import re
import subprocess
import edge_tts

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
        marker = f"Ngắt đoạn số {idx + 1}!"
        parts.append(txt)
        parts.append(marker)
        markers.append(marker)
    full_text = " ".join(parts)

    for attempt in range(5):
        try:
            comm = edge_tts.Communicate(full_text, "vi-VN-HoaiMyNeural", rate="-8%")
            buf = bytearray()
            bounds = []

            async def _collect():
                async for ch in comm.stream():
                    if ch["type"] == "audio":
                        buf.extend(ch["data"])
                    elif ch["type"] == "SentenceBoundary":
                        bounds.append(ch)

            await asyncio.wait_for(_collect(), timeout=60.0)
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
            await asyncio.sleep(1.0)
            return True
        except Exception as e:
            if attempt == 4:
                print(f"  Batch loi ({len(batch)} file): {type(e).__name__}: {e}", flush=True)
                return False
            await asyncio.sleep(2.0 * (attempt + 1))


async def synth_single(out_dir: str, name: str, text: str, stats: dict):
    out_path = os.path.join(out_dir, name)
    tmp_path = out_path + ".tmp"
    for attempt in range(4):
        try:
            comm = edge_tts.Communicate(text, "vi-VN-HoaiMyNeural", rate="-8%")
            await asyncio.wait_for(comm.save(tmp_path), timeout=25.0)
            if os.path.exists(tmp_path) and os.path.getsize(tmp_path) > 500:
                os.replace(tmp_path, out_path)
                stats["done"] += 1
                total_done = stats["done"] + stats["skipped"]
                print(f"  Tien do (le): {total_done}/{stats['total']} (moi: {stats['done']})", flush=True)
                await asyncio.sleep(0.8)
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
                await asyncio.sleep(2.0 * (attempt + 1))


async def process_grade(grade: dict, batch_size: int):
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
    print(f"[{grade['id']}] Tong={len(all_specs)}, da co={skipped}, can tao={len(pending)}", flush=True)

    for i in range(0, len(pending), batch_size):
        chunk = pending[i : i + batch_size]
        if len(chunk) == 1:
            await synth_single(out_dir, chunk[0][0], chunk[0][1], stats)
        else:
            ok = await synth_batch(out_dir, chunk, stats)
            if not ok:
                for name, txt in chunk:
                    await synth_single(out_dir, name, txt, stats)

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
    parser.add_argument("--batch-size", type=int, default=12)
    args = parser.parse_args()

    grades = load_grades()
    targets = [g for g in grades if args.grade == "all" or g["id"] == args.grade]
    for g in targets:
        await process_grade(g, args.batch_size)


if __name__ == "__main__":
    asyncio.run(main())
