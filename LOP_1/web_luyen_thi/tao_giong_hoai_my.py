import asyncio
import json
import os
import re
import subprocess
import edge_tts

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
OUT_DIR = os.path.join(BASE_DIR, "assets", "audio")
os.makedirs(OUT_DIR, exist_ok=True)


def load_all_questions():
    files = ["data_init.js", "de_01_05.js", "de_06_10.js", "de_11_13.js", "tong_hop_200.js"]
    code = "const window = {};\n"
    for fn in files:
        with open(os.path.join(DATA_DIR, fn), encoding="utf-8") as f:
            code += f.read() + "\n"
    code += "console.log(JSON.stringify([...window.TNTV_DATA.exams, ...window.TNTV_DATA.stages]));\n"
    res = subprocess.run(["node", "-"], input=code, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        raise RuntimeError(res.stderr)
    sets = json.loads(res.stdout)
    return [q for s in sets for q in s["questions"]]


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


async def synth_one(sem: asyncio.Semaphore, name: str, text: str, stats: dict):
    out_path = os.path.join(OUT_DIR, name)
    tmp_path = out_path + ".tmp"
    if os.path.exists(out_path) and os.path.getsize(out_path) > 500:
        stats["skipped"] += 1
        return
    async with sem:
        for attempt in range(3):
            try:
                comm = edge_tts.Communicate(text, "vi-VN-HoaiMyNeural", rate="-8%")
                await asyncio.wait_for(comm.save(tmp_path), timeout=20.0)
                if os.path.exists(tmp_path) and os.path.getsize(tmp_path) > 500:
                    os.replace(tmp_path, out_path)
                    stats["done"] += 1
                    total_done = stats["done"] + stats["skipped"]
                    if total_done % 10 == 0 or total_done == stats["total"]:
                        print(f"Da xong: {total_done}/{stats['total']}", flush=True)
                    await asyncio.sleep(0.4)
                    return
                raise RuntimeError("Empty audio file")
            except Exception as e:
                if os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
                if attempt == 2:
                    stats["failed"].append((name, type(e).__name__))
                else:
                    await asyncio.sleep(2.0 * (attempt + 1))


async def main():
    for fn in os.listdir(OUT_DIR):
        p = os.path.join(OUT_DIR, fn)
        if fn.endswith(".tmp") or (fn.endswith(".mp3") and os.path.getsize(p) <= 500):
            os.remove(p)

    questions = load_all_questions()
    tasks_spec = [
        ("fx_ok.mp3", "Chính xác! Bé giỏi quá!"),
        ("fx_wrong.mp3", "Chưa đúng rồi, bé xem lại đáp án nhé!"),
    ]
    for q in questions:
        tasks_spec.append((f"{q['id']}.mp3", build_speech_text(q)))

    stats = {"done": 0, "skipped": 0, "failed": [], "total": len(tasks_spec)}
    print(f"Tong so file can kiem tra/tao: {len(tasks_spec)}", flush=True)
    sem = asyncio.Semaphore(2)
    await asyncio.gather(*(synth_one(sem, name, txt, stats) for name, txt in tasks_spec))
    print(f"Ket qua: da co san {stats['skipped']}, tao moi {stats['done']}, loi {len(stats['failed'])}")


if __name__ == "__main__":
    asyncio.run(main())
