import argparse
import asyncio
import json
import os
import re
import subprocess
import edge_tts

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))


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
    return text


async def synth_one(sem: asyncio.Semaphore, out_dir: str, name: str, text: str, stats: dict):
    out_path = os.path.join(out_dir, name)
    tmp_path = out_path + ".tmp"
    if os.path.exists(out_path) and os.path.getsize(out_path) > 500:
        stats["skipped"] += 1
        return
    async with sem:
        for attempt in range(5):
            try:
                comm = edge_tts.Communicate(text, "vi-VN-HoaiMyNeural", rate="-8%")
                await asyncio.wait_for(comm.save(tmp_path), timeout=35.0)
                if os.path.exists(tmp_path) and os.path.getsize(tmp_path) > 500:
                    os.replace(tmp_path, out_path)
                    stats["done"] += 1
                    total_done = stats["done"] + stats["skipped"]
                    if stats["done"] % 5 == 0 or total_done == stats["total"]:
                        print(f"  Tien do: {total_done}/{stats['total']} (moi: {stats['done']})", flush=True)
                    await asyncio.sleep(0.5)
                    return
                raise RuntimeError("Empty audio file")
            except Exception as e:
                if os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
                if attempt == 4:
                    stats["failed"].append((name, f"{type(e).__name__}: {e}"))
                else:
                    await asyncio.sleep(2.5 * (attempt + 1))


async def process_grade(grade: dict, concurrency: int):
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

    tasks_spec = [
        ("fx_ok.mp3", fx_ok),
        ("fx_wrong.mp3", fx_wrong),
    ]
    seen_ids = set()
    for q in questions:
        qid = q["id"]
        if qid in seen_ids:
            continue
        seen_ids.add(qid)
        tasks_spec.append((f"{qid}.mp3", build_speech_text(q)))

    stats = {"done": 0, "skipped": 0, "failed": [], "total": len(tasks_spec)}
    print(f"[{grade['id']}] Tong so file can kiem tra/tao: {len(tasks_spec)}", flush=True)
    sem = asyncio.Semaphore(concurrency)
    await asyncio.gather(*(synth_one(sem, out_dir, name, txt, stats) for name, txt in tasks_spec))
    print(
        f"[{grade['id']}] Ket qua: co san={stats['skipped']}, tao moi={stats['done']}, loi={len(stats['failed'])}",
        flush=True,
    )
    if stats["failed"]:
        for item in stats["failed"][:20]:
            print("  FAIL:", item, flush=True)


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--grade", default="all", help="lop1, lop4, or all")
    parser.add_argument("--concurrency", type=int, default=4)
    args = parser.parse_args()

    grades = load_grades()
    targets = [g for g in grades if args.grade == "all" or g["id"] == args.grade]
    for g in targets:
        await process_grade(g, args.concurrency)


if __name__ == "__main__":
    asyncio.run(main())
