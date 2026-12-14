(function () {
  const DATA = window.TNTV_DATA || {
    title: "Trạng Nguyên Tiếng Việt Lớp 1 - Ôn Thi Hương (2025 - 2026)",
    exams: [],
    stages: []
  };

  const STORAGE_KEY = "tntv_lop1_progress_v2";
  const MATCH_COLORS = ["#2563eb", "#16a34a", "#d97706", "#db2777", "#7c3aed"];

  const TYPE_LABELS = {
    mcq: "Trắc nghiệm",
    fill_blank: "Điền vào chỗ trống",
    matching: "Nối cặp",
    categorize: "Phân loại nhóm",
    order: "Sắp xếp",
    highlight: "Gạch chân từ"
  };

  let progress = loadProgress();
  let state = {
    screen: "home", // home | exam | result
    homeTab: "exams", // exams | stages
    mode: "practice", // practice | mock
    activeExam: null,
    qIndex: 0,
    answers: {},
    checked: {},
    submitted: false,
    timerSeconds: 0,
    timerHandle: null,
    matchPickLeft: null,
    catPickItem: null,
    activeBlankIndex: 0,
    audioSpeed: progress.prefs?.audioSpeed || 1.0,
    autoSpeak: !!progress.prefs?.autoSpeak,
    isSpeaking: false
  };

  const voiceAudio = new Audio();
  const fxAudio = new Audio();
  let activeVoiceQ = null;
  let fallbackTriggered = false;
  voiceAudio.addEventListener("ended", () => {
    state.isSpeaking = false;
    activeVoiceQ = null;
    updateSpeakBtn();
  });
  voiceAudio.addEventListener("error", () => {
    if (!fallbackTriggered && activeVoiceQ) {
      fallbackTriggered = true;
      const q = activeVoiceQ;
      activeVoiceQ = null;
      speakFallbackTTS(q);
    } else {
      state.isSpeaking = false;
      updateSpeakBtn();
    }
  });

  const root = document.getElementById("app");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");

  lightbox.addEventListener("click", () => lightbox.classList.remove("open"));
  window.addEventListener("resize", () => {
    if (state.screen === "exam") drawMatchLines();
  });

  function getAllSets() {
    return [...(DATA.exams || []), ...(DATA.stages || [])];
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem("tntv_lop1_progress_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          bestScores: parsed.bestScores || {},
          wrongIds: parsed.wrongIds || [],
          prefs: parsed.prefs || { audioSpeed: 1.0, autoSpeak: false }
        };
      }
    } catch (_) {}
    return { bestScores: {}, wrongIds: [], prefs: { audioSpeed: 1.0, autoSpeak: false } };
  }

  function saveProgress() {
    try {
      progress.prefs = { audioSpeed: state.audioSpeed, autoSpeak: state.autoSpeak };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (_) {}
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normText(s) {
    return String(s ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  function catItemId(it) {
    return typeof it === "string" ? it : it.id;
  }

  function isAnswered(q, ans) {
    if (ans === undefined || ans === null) return false;
    switch (q.type) {
      case "mcq":
      case "highlight":
      case "order":
        return Array.isArray(ans) && ans.length > 0;
      case "fill_blank":
        return Array.isArray(ans) && q.blanks.every((_, i) => String(ans[i] ?? "").trim() !== "");
      case "matching":
        return typeof ans === "object" && Object.keys(ans).length === q.left.length;
      case "categorize": {
        if (typeof ans !== "object") return false;
        const placed = Object.values(ans).reduce((sum, arr) => sum + arr.length, 0);
        if (q.allowUnused) return placed > 0;
        return placed === q.items.length;
      }
      default:
        return false;
    }
  }

  function gradeQuestion(q, ans) {
    if (!ans) return false;
    switch (q.type) {
      case "mcq": {
        if (!Array.isArray(ans)) return false;
        const a = [...ans].sort().join("|");
        const b = [...q.answer].sort().join("|");
        return a === b;
      }
      case "fill_blank": {
        if (!Array.isArray(ans)) return false;
        return q.blanks.every((b, i) => {
          const u = normText(ans[i]);
          return b.answer.some((ok) => normText(ok) === u);
        });
      }
      case "matching": {
        if (typeof ans !== "object") return false;
        return Object.keys(q.pairs).every((lId) => ans[lId] === q.pairs[lId]);
      }
      case "categorize": {
        if (typeof ans !== "object") return false;
        return q.groups.every((g) => {
          const placed = [...(ans[g.id] || [])].sort();
          const target = [...g.answer].sort();
          return placed.length === target.length && placed.every((v, idx) => v === target[idx]);
        });
      }
      case "order": {
        if (!Array.isArray(ans) || ans.length === 0) return false;
        const joined =
          q.mode === "chars"
            ? ans.map((idx) => q.tiles[idx]).join("")
            : ans.map((idx) => q.tiles[idx]).join(" ");
        const uNorm = normText(joined);
        const accepts = q.accept || [q.answer];
        return accepts.some((ok) => {
          const okNorm = normText(ok);
          if (q.mode === "chars") {
            return uNorm === okNorm || uNorm.replace(/\s+/g, "") === okNorm.replace(/\s+/g, "");
          }
          return uNorm === okNorm;
        });
      }
      case "highlight": {
        if (!Array.isArray(ans)) return false;
        const a = [...ans].sort((x, y) => x - y);
        const b = [...q.answerIndices].sort((x, y) => x - y);
        return a.length === b.length && a.every((v, i) => v === b[i]);
      }
      default:
        return false;
    }
  }

  function findQuestionById(qId) {
    for (const ex of getAllSets()) {
      const found = ex.questions.find((q) => q.id === qId);
      if (found) return { exam: ex, question: found };
    }
    return null;
  }

  function stopTimer() {
    if (state.timerHandle) {
      clearInterval(state.timerHandle);
      state.timerHandle = null;
    }
  }

  function stopSpeech() {
    activeVoiceQ = null;
    fallbackTriggered = true;
    try {
      voiceAudio.pause();
      voiceAudio.currentTime = 0;
    } catch (_) {}
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    state.isSpeaking = false;
    updateSpeakBtn();
  }

  function updateSpeakBtn() {
    const btn = document.getElementById("btn-speak");
    if (!btn) return;
    if (state.isSpeaking) {
      btn.textContent = "⏹ Dừng đọc";
      btn.classList.add("btn-speaking");
    } else {
      btn.textContent = "🔊 Đọc đề (Hoài My)";
      btn.classList.remove("btn-speaking");
    }
  }

  function speakFallbackTTS(q) {
    if (!("speechSynthesis" in window)) return;
    const parts = [q.prompt];
    if (q.subprompt) parts.push(q.subprompt.replace(/\[\.\.\.\]/g, "chỗ trống").replace(/\.{3,}/g, "chỗ trống"));
    if (q.passage) parts.push(q.passage);
    if (q.type === "mcq" && q.options.every((o) => o.text)) {
      parts.push(q.options.map((o) => `Đáp án ${o.id}: ${o.text}`).join(". "));
    }
    const utter = new SpeechSynthesisUtterance(parts.join(". "));
    utter.lang = "vi-VN";
    utter.rate = 0.88 * state.audioSpeed;
    const voices = window.speechSynthesis.getVoices();
    const viVoice = voices.find((v) => v.lang.toLowerCase().startsWith("vi"));
    if (viVoice) utter.voice = viVoice;
    state.isSpeaking = true;
    updateSpeakBtn();
    utter.onend = () => {
      state.isSpeaking = false;
      updateSpeakBtn();
    };
    window.speechSynthesis.speak(utter);
  }

  function speakQuestion(q) {
    if (state.isSpeaking) {
      stopSpeech();
      return;
    }
    stopSpeech();
    const audioPath = q.audio || `assets/audio/${q.id}.mp3`;
    activeVoiceQ = q;
    fallbackTriggered = false;
    voiceAudio.src = audioPath;
    voiceAudio.playbackRate = state.audioSpeed;
    state.isSpeaking = true;
    updateSpeakBtn();

    const playPromise = voiceAudio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        if (!fallbackTriggered && activeVoiceQ) {
          fallbackTriggered = true;
          const qRef = activeVoiceQ;
          activeVoiceQ = null;
          speakFallbackTTS(qRef);
        }
      });
    }
  }

  function playFeedbackCue(isOk) {
    try {
      fxAudio.pause();
      fxAudio.src = isOk ? "assets/audio/fx_ok.mp3" : "assets/audio/fx_wrong.mp3";
      fxAudio.playbackRate = state.audioSpeed;
      fxAudio.play().catch(() => {});
    } catch (_) {}
  }

  function startExam(exam, mode) {
    stopTimer();
    stopSpeech();
    state.screen = "exam";
    state.mode = mode;
    state.activeExam = exam;
    state.qIndex = 0;
    state.answers = {};
    state.checked = {};
    state.submitted = false;
    state.matchPickLeft = null;
    state.catPickItem = null;
    state.activeBlankIndex = 0;

    if (mode === "mock") {
      state.timerSeconds = (exam.durationMinutes || 30) * 60;
      state.timerHandle = setInterval(() => {
        state.timerSeconds--;
        const el = document.getElementById("timer-display");
        if (el) el.textContent = "⏱ " + formatTime(state.timerSeconds);
        if (state.timerSeconds <= 0) {
          stopTimer();
          submitExam();
        }
      }, 1000);
    }
    render();
    if (state.autoSpeak && exam.questions[0]) {
      speakQuestion(exam.questions[0]);
    }
  }

  function startWrongReview() {
    const qs = progress.wrongIds
      .map((id) => findQuestionById(id))
      .filter(Boolean)
      .map((item, idx) => ({
        ...item.question,
        _originExam: item.exam.title,
        num: idx + 1
      }));
    if (qs.length === 0) return;
    startExam(
      {
        id: "wrong-review",
        title: "Ôn lại câu làm sai",
        subtitle: `${qs.length} câu cần luyện lại`,
        questions: qs
      },
      "practice"
    );
  }

  function formatTime(sec) {
    const m = Math.floor(Math.max(0, sec) / 60);
    const s = Math.max(0, sec) % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function updateWrongTracking(q, isOk) {
    const set = new Set(progress.wrongIds);
    if (isOk) set.delete(q.id);
    else set.add(q.id);
    progress.wrongIds = [...set];
    saveProgress();
  }

  function checkCurrentQuestion() {
    stopSpeech();
    const q = state.activeExam.questions[state.qIndex];
    state.checked[q.id] = true;
    const ok = gradeQuestion(q, state.answers[q.id]);
    updateWrongTracking(q, ok);
    render();
    playFeedbackCue(ok);
  }

  function submitExam() {
    stopTimer();
    stopSpeech();
    state.submitted = true;
    let correctCount = 0;
    const wrongSet = new Set(progress.wrongIds);
    state.activeExam.questions.forEach((q) => {
      state.checked[q.id] = true;
      const ok = gradeQuestion(q, state.answers[q.id]);
      if (ok) {
        correctCount++;
        wrongSet.delete(q.id);
      } else {
        wrongSet.add(q.id);
      }
    });
    progress.wrongIds = [...wrongSet];

    const total = state.activeExam.questions.length;
    if (state.activeExam.id !== "wrong-review") {
      const pct = Math.round((correctCount / total) * 100);
      const stars = pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 40 ? 1 : 0;
      const prev = progress.bestScores[state.activeExam.id];
      if (!prev || correctCount >= prev.score) {
        progress.bestScores[state.activeExam.id] = { score: correctCount, total, stars, pct };
      }
    }
    saveProgress();
    state.screen = "result";
    render();
    if (correctCount / total >= 0.8) launchConfetti();
  }

  function launchConfetti() {
    const colors = ["#2563eb", "#16a34a", "#f59e0b", "#ec4899", "#0ea5e9"];
    for (let i = 0; i < 40; i++) {
      const dot = document.createElement("div");
      dot.style.position = "fixed";
      dot.style.left = Math.random() * 100 + "vw";
      dot.style.top = "-14px";
      dot.style.width = "10px";
      dot.style.height = "10px";
      dot.style.borderRadius = Math.random() > 0.5 ? "50%" : "2px";
      dot.style.background = colors[i % colors.length];
      dot.style.zIndex = 999;
      dot.style.pointerEvents = "none";
      dot.style.transition = `transform ${1.4 + Math.random() * 1.2}s ease-out, opacity 1.8s ease-out`;
      document.body.appendChild(dot);
      requestAnimationFrame(() => {
        dot.style.transform = `translate(${(Math.random() - 0.5) * 180}px, ${85 + Math.random() * 20}vh) rotate(${Math.random() * 540}deg)`;
        dot.style.opacity = "0";
      });
      setTimeout(() => dot.remove(), 2700);
    }
  }

  function render() {
    if (state.screen === "home") renderHome();
    else if (state.screen === "exam") renderExam();
    else renderResult();
  }

  function renderHome() {
    const allSets = getAllSets();
    const examsList = DATA.exams || [];
    const stagesList = DATA.stages || [];
    const totalQuestions = allSets.reduce((s, e) => s + e.questions.length, 0);
    const doneSets = allSets.filter((s) => progress.bestScores[s.id]).length;
    const wrongCount = progress.wrongIds.length;
    const visibleList = state.homeTab === "stages" && stagesList.length ? stagesList : examsList;

    root.innerHTML = `
      <header class="topbar">
        <div class="brand">
          <div class="brand-badge">TN</div>
          <div>
            <h1>${esc(DATA.title)}</h1>
            <p>${esc(DATA.note || "Giọng đọc cô Hoài My offline • 13 bộ đề & 200 câu tổng hợp")}</p>
          </div>
        </div>
        <div class="topbar-actions">
          ${wrongCount > 0 ? `<button class="btn btn-accent btn-sm" id="btn-review-wrong">Ôn ${wrongCount} câu làm sai</button>` : ""}
        </div>
      </header>

      <section class="hero-banner">
        <div>
          <h2>Chào bé! Cùng luyện Trạng Nguyên Tiếng Việt nhé!</h2>
          <p>Có giọng cô Hoài My đọc đề rõ ràng, dễ hiểu cho bé Lớp 1.</p>
        </div>
        <div class="stats-row">
          <div class="stat-pill"><strong>${examsList.length}</strong><span>Bộ đề thi</span></div>
          <div class="stat-pill"><strong>${stagesList.length}</strong><span>Chặng 200 câu</span></div>
          <div class="stat-pill"><strong>${totalQuestions}</strong><span>Tổng câu hỏi</span></div>
          <div class="stat-pill"><strong>${doneSets}/${allSets.length}</strong><span>Hoàn thành</span></div>
        </div>
      </section>

      <section class="mode-bar">
        <div>
          <strong>Chế độ làm bài:</strong>
          <span style="color:var(--muted);font-size:0.94rem;margin-left:6px;">
            ${state.mode === "practice" ? "Kiểm tra đúng/sai ngay sau từng câu" : "Tính giờ thi thử, nộp bài mới chấm điểm"}
          </span>
        </div>
        <div class="mode-switch">
          <button class="mode-chip ${state.mode === "practice" ? "active" : ""}" data-mode="practice">Luyện tập từng câu</button>
          <button class="mode-chip ${state.mode === "mock" ? "active" : ""}" data-mode="mock">Thi thử tính giờ</button>
        </div>
      </section>

      ${
        stagesList.length
          ? `<div class="tabs-row">
              <button class="tab-btn ${state.homeTab === "exams" ? "active" : ""}" data-tab="exams">📝 13 Bộ Đề Thi (${examsList.length} đề)</button>
              <button class="tab-btn ${state.homeTab === "stages" ? "active" : ""}" data-tab="stages">🌟 200 Câu Tổng Hợp (${stagesList.length} chặng)</button>
            </div>`
          : ""
      }

      <section class="exam-grid">
        ${visibleList
          .map((ex) => {
            const best = progress.bestScores[ex.id];
            const starsStr = best ? "★".repeat(best.stars) + "☆".repeat(3 - best.stars) : "Chưa làm";
            const pct = best ? best.pct : 0;
            return `
              <article class="exam-card">
                <div class="exam-card-head">
                  <div>
                    <h3>${esc(ex.title)}</h3>
                    <div class="exam-sub">${esc(ex.subtitle)}</div>
                  </div>
                  <span class="star-badge">${starsStr}</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="width:${pct}%"></div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:0.9rem;color:var(--muted);">
                  <span>Điểm cao nhất: <strong>${best ? `${best.score}/${best.total} (${best.pct}%)` : "—"}</strong></span>
                </div>
                <button class="btn btn-primary" data-start-exam="${esc(ex.id)}">
                  ${state.mode === "practice" ? "Bắt đầu luyện tập" : "Bắt đầu thi thử"}
                </button>
              </article>
            `;
          })
          .join("")}
      </section>
    `;

    root.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        renderHome();
      });
    });

    root.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.homeTab = btn.dataset.tab;
        renderHome();
      });
    });

    root.querySelectorAll("[data-start-exam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = getAllSets().find((e) => e.id === btn.dataset.startExam);
        if (ex) startExam(ex, state.mode);
      });
    });

    const revBtn = document.getElementById("btn-review-wrong");
    if (revBtn) revBtn.addEventListener("click", startWrongReview);
  }

  function renderExam() {
    const ex = state.activeExam;
    const q = ex.questions[state.qIndex];
    const isChecked = !!state.checked[q.id];
    const userAns = state.answers[q.id];
    const isOk = isChecked ? gradeQuestion(q, userAns) : false;
    const answeredCount = ex.questions.filter((item) => isAnswered(item, state.answers[item.id])).length;

    root.innerHTML = `
      <div class="exam-toolbar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-outline btn-sm" id="btn-back-home">← Trang chủ</button>
          <strong style="font-size:1.1rem;">${esc(ex.title)}</strong>
          <span style="color:var(--muted);font-size:0.92rem;">Đã làm ${answeredCount}/${ex.questions.length} câu</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${state.mode === "mock" ? `<span class="timer-pill" id="timer-display">⏱ ${formatTime(state.timerSeconds)}</span>` : ""}
          <button class="btn btn-success btn-sm" id="btn-submit-exam">Nộp bài & Xem điểm</button>
        </div>
      </div>

      <div class="nav-strip">
        ${ex.questions
          .map((item, idx) => {
            const ckd = !!state.checked[item.id];
            const ansd = isAnswered(item, state.answers[item.id]);
            let cls = "nav-dot";
            if (ckd) cls += gradeQuestion(item, state.answers[item.id]) ? " correct" : " wrong";
            else if (ansd) cls += " answered";
            if (idx === state.qIndex) cls += " current";
            return `<button class="${cls}" data-jump="${idx}">${item.num}</button>`;
          })
          .join("")}
      </div>

      <main class="question-card">
        <div class="q-header">
          <div class="q-badge-row">
            <span class="q-num-pill">Câu ${q.num}/${ex.questions.length}</span>
            <span class="q-type-pill">${esc(TYPE_LABELS[q.type] || q.type)}</span>
            ${q.multi ? `<span class="q-type-pill" style="background:#fef3c7;color:#92400e;">Chọn nhiều đáp án</span>` : ""}
            ${q._originExam ? `<span class="q-type-pill">${esc(q._originExam)}</span>` : ""}
          </div>
          <div class="audio-controls">
            <button class="btn btn-outline btn-sm ${state.isSpeaking ? "btn-speaking" : ""}" id="btn-speak">
              ${state.isSpeaking ? "⏹ Dừng đọc" : "🔊 Đọc đề (Hoài My)"}
            </button>
            <select class="speed-select" id="audio-speed" title="Tốc độ giọng đọc">
              <option value="0.85" ${state.audioSpeed === 0.85 ? "selected" : ""}>0.85x (Chậm)</option>
              <option value="1" ${state.audioSpeed === 1 ? "selected" : ""}>1.0x (Chuẩn)</option>
              <option value="1.15" ${state.audioSpeed === 1.15 ? "selected" : ""}>1.15x (Nhanh)</option>
            </select>
            <label class="auto-toggle" title="Tự động đọc khi sang câu mới">
              <input type="checkbox" id="chk-auto-speak" ${state.autoSpeak ? "checked" : ""}> Tự đọc
            </label>
          </div>
        </div>

        <h2 class="q-prompt">${esc(q.prompt)}</h2>
        ${q.subprompt ? `<div class="q-subprompt">${esc(q.subprompt)}</div>` : ""}
        ${q.passage ? `<div class="q-passage">${esc(q.passage)}</div>` : ""}
        ${q.credit ? `<div class="q-credit">${esc(q.credit)}</div>` : ""}
        ${q.img ? `<div class="q-image-wrap"><img src="${esc(q.img)}" alt="Hình minh họa câu ${q.num}" data-zoom="${esc(q.img)}"></div>` : ""}

        <div id="question-body">${renderQuestionBody(q, userAns, isChecked)}</div>

        ${
          isChecked
            ? `
          <div class="feedback-banner ${isOk ? "ok" : "bad"}">
            <div>${isOk ? "🎉 Chính xác! Giỏi quá bé ơi!" : "💡 Chưa đúng rồi, bé xem đáp án nhé:"}</div>
            <div class="feedback-explain">${esc(q.explain || "")}</div>
          </div>`
            : ""
        }

        <div class="q-footer">
          <button class="btn btn-outline" id="btn-prev" ${state.qIndex === 0 ? "disabled" : ""}>← Câu trước</button>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${
              state.mode === "practice" && !isChecked
                ? `<button class="btn btn-accent" id="btn-check">Kiểm tra đáp án</button>`
                : ""
            }
            ${
              state.qIndex < ex.questions.length - 1
                ? `<button class="btn btn-primary" id="btn-next">Câu tiếp theo →</button>`
                : `<button class="btn btn-success" id="btn-finish">Hoàn thành & Chấm điểm</button>`
            }
          </div>
        </div>
      </main>
    `;

    bindCommonExamEvents(q, isChecked);
    bindQuestionBodyEvents(q, isChecked);
    if (q.type === "matching") requestAnimationFrame(drawMatchLines);
  }

  function renderQuestionBody(q, userAns, isChecked) {
    switch (q.type) {
      case "mcq": {
        const hasImgs = q.options.some((o) => o.img);
        const sel = Array.isArray(userAns) ? userAns : [];
        return `
          <div class="mcq-list ${hasImgs ? "image-grid" : ""}">
            ${q.options
              .map((opt) => {
                const isSel = sel.includes(opt.id);
                const isRight = q.answer.includes(opt.id);
                let cls = "mcq-option" + (opt.img ? " image-card" : "");
                if (isChecked) {
                  if (isRight) cls += " correct-show";
                  else if (isSel && !isRight) cls += " wrong-show";
                } else if (isSel) {
                  cls += " selected";
                }
                return `
                  <button class="${cls}" data-opt="${esc(opt.id)}" ${isChecked ? "disabled" : ""}>
                    <span class="opt-key">${esc(opt.id)}</span>
                    ${opt.img ? `<img src="${esc(opt.img)}" alt="Đáp án ${esc(opt.id)}">` : `<span>${esc(opt.text)}</span>`}
                  </button>
                `;
              })
              .join("")}
          </div>
        `;
      }

      case "fill_blank": {
        const vals = Array.isArray(userAns) ? userAns : q.blanks.map(() => "");
        let html = q.template.replace(/\{(\d+)\}/g, (_, idxStr) => {
          const i = Number(idxStr);
          const b = q.blanks[i];
          const val = vals[i] ?? "";
          const blankOk = isChecked && b.answer.some((ok) => normText(ok) === normText(val));

          if (b.choices) {
            return `<span class="inline-choices" data-blank="${i}">
              ${b.choices
                .map((ch) => {
                  let cls = "choice-pill";
                  const isSel = normText(val) === normText(ch);
                  const isAns = b.answer.some((ok) => normText(ok) === normText(ch));
                  if (isChecked) {
                    if (isAns) cls += " correct-show";
                    else if (isSel) cls += " wrong-show";
                  } else if (isSel) {
                    cls += " selected";
                  }
                  return `<button type="button" class="${cls}" data-blank-choice="${i}" data-val="${esc(ch)}" ${isChecked ? "disabled" : ""}>${esc(ch)}</button>`;
                })
                .join("")}
            </span>`;
          }

          let cls = "blank-input";
          if (isChecked) cls += blankOk ? " correct-show" : " wrong-show";
          return `<input class="${cls}" data-blank-input="${i}" value="${esc(val)}" placeholder="${esc(b.placeholder || "...")}" ${b.inputType === "number" ? 'inputmode="numeric"' : ""} ${isChecked ? "disabled" : ""}>`;
        });

        const hasNumberBlank = q.blanks.some((b) => b.inputType === "number");
        const keypad =
          hasNumberBlank && !isChecked
            ? `<div class="num-keypad">
                <span style="align-self:center;color:var(--muted);font-weight:700;margin-right:4px;">Chọn nhanh số:</span>
                ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
                  .map((n) => `<button type="button" class="num-key" data-numkey="${n}">${n}</button>`)
                  .join("")}
              </div>`
            : "";

        return `<div class="fill-sentence">${html}</div>${keypad}`;
      }

      case "matching": {
        const pairs = userAns && typeof userAns === "object" ? userAns : {};
        return `
          <div class="match-hint">Cách làm: Bấm chọn 1 ô bên trái rồi bấm chọn 1 ô bên phải để nối cặp. Bấm lại vào ô đã nối để bỏ nối.</div>
          <div class="match-board" id="match-board">
            <svg class="match-svg" id="match-svg"></svg>
            <div class="match-col">
              ${q.left
                .map((l, idx) => {
                  const color = MATCH_COLORS[idx % MATCH_COLORS.length];
                  const isConn = !!pairs[l.id];
                  const isPick = state.matchPickLeft === l.id;
                  let style = isConn ? `border-color:${color};background:${color}15;` : "";
                  if (isChecked && isConn) {
                    const ok = q.pairs[l.id] === pairs[l.id];
                    style = ok
                      ? "border-color:var(--success);background:var(--success-soft);"
                      : "border-color:var(--danger);background:var(--danger-soft);";
                  }
                  return `
                    <button type="button" class="match-item ${isPick ? "active-pick" : ""}" data-left="${esc(l.id)}" style="${style}" ${isChecked ? "disabled" : ""}>
                      ${l.img ? `<img src="${esc(l.img)}" alt="Mục trái">` : `<span>${esc(l.text)}</span>`}
                    </button>
                  `;
                })
                .join("")}
            </div>
            <div></div>
            <div class="match-col">
              ${q.right
                .map((r) => {
                  const linkedLeftId = Object.keys(pairs).find((k) => pairs[k] === r.id);
                  const leftIdx = q.left.findIndex((l) => l.id === linkedLeftId);
                  let style = "";
                  if (linkedLeftId) {
                    const color = MATCH_COLORS[leftIdx % MATCH_COLORS.length];
                    style = `border-color:${color};background:${color}15;`;
                    if (isChecked) {
                      const ok = q.pairs[linkedLeftId] === r.id;
                      style = ok
                        ? "border-color:var(--success);background:var(--success-soft);"
                        : "border-color:var(--danger);background:var(--danger-soft);";
                    }
                  }
                  return `
                    <button type="button" class="match-item" data-right="${esc(r.id)}" style="${style}" ${isChecked ? "disabled" : ""}>
                      ${r.img ? `<img src="${esc(r.img)}" alt="${esc(r.alt || "Mục phải")}">` : `<span>${esc(r.text)}</span>`}
                    </button>
                  `;
                })
                .join("")}
            </div>
          </div>
        `;
      }

      case "categorize": {
        const placedMap = userAns && typeof userAns === "object" ? userAns : {};
        const placedSet = new Set(Object.values(placedMap).flat());
        const itemById = new Map(q.items.map((it) => [catItemId(it), it]));
        const remaining = q.items.filter((it) => !placedSet.has(catItemId(it)));

        const renderChip = (it, extraCls, attrs) => {
          if (typeof it === "string") {
            return `<button type="button" class="word-chip ${extraCls}" ${attrs}>${esc(it)}</button>`;
          }
          return `<button type="button" class="word-chip img-chip ${extraCls}" ${attrs}><img src="${esc(it.img)}" alt="${esc(it.label || it.id)}"></button>`;
        };

        return `
          <div class="match-hint">Cách làm: Bấm chọn 1 thẻ bên trên, rồi bấm vào ô nhóm bên dưới để xếp vào nhóm (bấm vào thẻ đã xếp để đưa lại lên trên).${q.allowUnused ? " (Lưu ý: có thẻ không thuộc nhóm nào thì giữ nguyên bên trên!)" : ""}</div>
          <div class="cat-bank">
            ${
              remaining.length
                ? remaining
                    .map((it) => {
                      const id = catItemId(it);
                      return renderChip(
                        it,
                        state.catPickItem === id ? "picked" : "",
                        `data-bank-item="${esc(id)}" ${isChecked ? "disabled" : ""}`
                      );
                    })
                    .join("")
                : `<span style="color:var(--muted);font-weight:700;">Đã xếp hết tất cả thẻ!</span>`
            }
          </div>
          <div class="cat-groups">
            ${q.groups
              .map((g) => {
                const idsInGroup = placedMap[g.id] || [];
                return `
                  <div class="cat-box ${state.catPickItem && !isChecked ? "ready-drop" : ""}" data-group-box="${esc(g.id)}">
                    <div class="cat-box-title">${esc(g.label)}</div>
                    <div class="cat-box-items">
                      ${idsInGroup
                        .map((id) => {
                          const it = itemById.get(id) ?? id;
                          const extraCls = isChecked ? (g.answer.includes(id) ? "correct-show" : "wrong-show") : "";
                          return renderChip(
                            it,
                            extraCls,
                            `data-placed-group="${esc(g.id)}" data-placed-item="${esc(id)}" ${isChecked ? "disabled" : ""}`
                          );
                        })
                        .join("")}
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `;
      }

      case "order": {
        const pickedIndices = Array.isArray(userAns) ? userAns : [];
        const pickedSet = new Set(pickedIndices);
        const trayOk = isChecked ? gradeQuestion(q, userAns) : false;
        const trayCls = isChecked ? (trayOk ? "order-tray correct-show" : "order-tray wrong-show") : "order-tray";

        return `
          <div class="match-hint">Cách làm: Bấm vào từng thẻ bên dưới theo đúng thứ tự để xếp lên khung trên.</div>
          <div class="${trayCls}">
            ${
              pickedIndices.length
                ? pickedIndices
                    .map(
                      (tIdx, pos) =>
                        `<button type="button" class="tile-btn" data-remove-pos="${pos}" ${isChecked ? "disabled" : ""}>${esc(q.tiles[tIdx])}</button>`
                    )
                    .join("")
                : `<span style="color:var(--muted);font-weight:700;">Bấm các thẻ từ bên dưới để xếp vào đây...</span>`
            }
          </div>
          <div class="order-bank">
            ${q.tiles
              .map((t, idx) =>
                pickedSet.has(idx)
                  ? ""
                  : `<button type="button" class="tile-btn" data-add-tile="${idx}" ${isChecked ? "disabled" : ""}>${esc(t)}</button>`
              )
              .join("")}
            ${
              !isChecked && pickedIndices.length > 0
                ? `<button type="button" class="btn btn-outline btn-sm" id="btn-reset-order" style="margin-left:auto;">Xếp lại</button>`
                : ""
            }
          </div>
        `;
      }

      case "highlight": {
        const picked = new Set(Array.isArray(userAns) ? userAns : []);
        const ansSet = new Set(q.answerIndices);
        return `
          <div class="match-hint">Cách làm: Chạm trực tiếp vào các tiếng cần gạch chân trong đoạn văn dưới đây.</div>
          <div class="highlight-box">
            ${q.tokens
              .map((tok, idx) => {
                let cls = "tok-btn";
                const isSel = picked.has(idx);
                const isAns = ansSet.has(idx);
                if (isChecked) {
                  if (isSel && isAns) cls += " correct-show";
                  else if (!isSel && isAns) cls += " missed-show";
                  else if (isSel && !isAns) cls += " wrong-show";
                } else if (isSel) {
                  cls += " selected";
                }
                return `<button type="button" class="${cls}" data-tok="${idx}" ${isChecked ? "disabled" : ""}>${esc(tok)}</button>`;
              })
              .join(" ")}
          </div>
        `;
      }

      default:
        return "";
    }
  }

  function goToQuestion(idx) {
    stopSpeech();
    state.qIndex = idx;
    state.matchPickLeft = null;
    state.catPickItem = null;
    state.activeBlankIndex = 0;
    render();
    if (state.autoSpeak) {
      speakQuestion(state.activeExam.questions[state.qIndex]);
    }
  }

  function bindCommonExamEvents(q, isChecked) {
    document.getElementById("btn-back-home").addEventListener("click", () => {
      stopTimer();
      stopSpeech();
      state.screen = "home";
      render();
    });

    document.getElementById("btn-speak").addEventListener("click", () => speakQuestion(q));

    const speedSel = document.getElementById("audio-speed");
    if (speedSel) {
      speedSel.addEventListener("change", () => {
        state.audioSpeed = Number(speedSel.value);
        voiceAudio.playbackRate = state.audioSpeed;
        saveProgress();
      });
    }

    const autoChk = document.getElementById("chk-auto-speak");
    if (autoChk) {
      autoChk.addEventListener("change", () => {
        state.autoSpeak = autoChk.checked;
        saveProgress();
      });
    }

    document.getElementById("btn-submit-exam").addEventListener("click", () => {
      const unanswered = state.activeExam.questions.filter((it) => !isAnswered(it, state.answers[it.id])).length;
      if (unanswered > 0 && !confirm(`Bé còn ${unanswered} câu chưa làm. Nộp bài luôn nhé?`)) return;
      submitExam();
    });

    root.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => goToQuestion(Number(btn.dataset.jump)));
    });

    root.querySelectorAll("[data-zoom]").forEach((img) => {
      img.addEventListener("click", () => {
        lightboxImg.src = img.dataset.zoom;
        lightbox.classList.add("open");
      });
    });

    const prevBtn = document.getElementById("btn-prev");
    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        if (state.qIndex > 0) goToQuestion(state.qIndex - 1);
      });
    }

    const nextBtn = document.getElementById("btn-next");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (state.qIndex < state.activeExam.questions.length - 1) goToQuestion(state.qIndex + 1);
      });
    }

    const checkBtn = document.getElementById("btn-check");
    if (checkBtn) checkBtn.addEventListener("click", checkCurrentQuestion);

    const finishBtn = document.getElementById("btn-finish");
    if (finishBtn) {
      finishBtn.addEventListener("click", () => {
        const unanswered = state.activeExam.questions.filter((it) => !isAnswered(it, state.answers[it.id])).length;
        if (unanswered > 0 && !confirm(`Bé còn ${unanswered} câu chưa làm. Nộp bài luôn nhé?`)) return;
        submitExam();
      });
    }
  }

  function bindQuestionBodyEvents(q, isChecked) {
    if (isChecked) return;

    if (q.type === "mcq") {
      root.querySelectorAll("[data-opt]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.opt;
          if (q.multi) {
            const cur = new Set(state.answers[q.id] || []);
            if (cur.has(id)) cur.delete(id);
            else cur.add(id);
            state.answers[q.id] = [...cur];
          } else {
            state.answers[q.id] = [id];
          }
          render();
        });
      });
    }

    if (q.type === "fill_blank") {
      if (!Array.isArray(state.answers[q.id])) {
        state.answers[q.id] = q.blanks.map(() => "");
      }
      root.querySelectorAll("[data-blank-choice]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const i = Number(btn.dataset.blankChoice);
          state.answers[q.id][i] = btn.dataset.val;
          render();
        });
      });
      root.querySelectorAll("[data-blank-input]").forEach((inp) => {
        inp.addEventListener("focus", () => {
          state.activeBlankIndex = Number(inp.dataset.blankInput);
        });
        inp.addEventListener("input", () => {
          const i = Number(inp.dataset.blankInput);
          state.answers[q.id][i] = inp.value;
        });
      });
      root.querySelectorAll("[data-numkey]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.answers[q.id][state.activeBlankIndex || 0] = btn.dataset.numkey;
          render();
        });
      });
    }

    if (q.type === "matching") {
      if (!state.answers[q.id] || typeof state.answers[q.id] !== "object") {
        state.answers[q.id] = {};
      }
      const pairs = state.answers[q.id];

      root.querySelectorAll("[data-left]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const lId = btn.dataset.left;
          if (pairs[lId]) {
            delete pairs[lId];
            state.matchPickLeft = lId;
          } else {
            state.matchPickLeft = state.matchPickLeft === lId ? null : lId;
          }
          render();
        });
      });

      root.querySelectorAll("[data-right]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const rId = btn.dataset.right;
          if (state.matchPickLeft) {
            Object.keys(pairs).forEach((k) => {
              if (pairs[k] === rId) delete pairs[k];
            });
            pairs[state.matchPickLeft] = rId;
            state.matchPickLeft = null;
            render();
          } else {
            Object.keys(pairs).forEach((k) => {
              if (pairs[k] === rId) delete pairs[k];
            });
            render();
          }
        });
      });
    }

    if (q.type === "categorize") {
      if (!state.answers[q.id] || typeof state.answers[q.id] !== "object") {
        state.answers[q.id] = {};
      }
      const map = state.answers[q.id];

      root.querySelectorAll("[data-bank-item]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = btn.dataset.bankItem;
          state.catPickItem = state.catPickItem === item ? null : item;
          render();
        });
      });

      root.querySelectorAll("[data-placed-item]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const gId = btn.dataset.placedGroup;
          const item = btn.dataset.placedItem;
          map[gId] = (map[gId] || []).filter((x) => x !== item);
          state.catPickItem = null;
          render();
        });
      });

      root.querySelectorAll("[data-group-box]").forEach((box) => {
        box.addEventListener("click", () => {
          if (!state.catPickItem) return;
          const gId = box.dataset.groupBox;
          if (!map[gId]) map[gId] = [];
          if (!map[gId].includes(state.catPickItem)) {
            map[gId].push(state.catPickItem);
          }
          state.catPickItem = null;
          render();
        });
      });
    }

    if (q.type === "order") {
      if (!Array.isArray(state.answers[q.id])) state.answers[q.id] = [];
      root.querySelectorAll("[data-add-tile]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.answers[q.id].push(Number(btn.dataset.addTile));
          render();
        });
      });
      root.querySelectorAll("[data-remove-pos]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.answers[q.id].splice(Number(btn.dataset.removePos), 1);
          render();
        });
      });
      const resetBtn = document.getElementById("btn-reset-order");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          state.answers[q.id] = [];
          render();
        });
      }
    }

    if (q.type === "highlight") {
      if (!Array.isArray(state.answers[q.id])) state.answers[q.id] = [];
      root.querySelectorAll("[data-tok]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.tok);
          const cur = new Set(state.answers[q.id]);
          if (cur.has(idx)) cur.delete(idx);
          else cur.add(idx);
          state.answers[q.id] = [...cur];
          render();
        });
      });
    }
  }

  function drawMatchLines() {
    const board = document.getElementById("match-board");
    const svg = document.getElementById("match-svg");
    if (!board || !svg) return;
    const q = state.activeExam.questions[state.qIndex];
    const pairs = state.answers[q.id] || {};
    const bRect = board.getBoundingClientRect();
    svg.innerHTML = "";
    svg.setAttribute("viewBox", `0 0 ${bRect.width} ${bRect.height}`);

    Object.entries(pairs).forEach(([lId, rId]) => {
      const lEl = board.querySelector(`[data-left="${lId}"]`);
      const rEl = board.querySelector(`[data-right="${rId}"]`);
      if (!lEl || !rEl) return;
      const lr = lEl.getBoundingClientRect();
      const rr = rEl.getBoundingClientRect();
      const x1 = lr.right - bRect.left;
      const y1 = lr.top + lr.height / 2 - bRect.top;
      const x2 = rr.left - bRect.left;
      const y2 = rr.top + rr.height / 2 - bRect.top;
      const cx = (x1 + x2) / 2;

      const idx = q.left.findIndex((x) => x.id === lId);
      let color = MATCH_COLORS[idx % MATCH_COLORS.length];
      if (state.checked[q.id]) {
        color = q.pairs[lId] === rId ? "#16a34a" : "#dc2626";
      }

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`);
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", "4");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke-linecap", "round");
      svg.appendChild(path);
    });
  }

  function renderResult() {
    const ex = state.activeExam;
    const rows = ex.questions.map((q) => ({
      q,
      ok: gradeQuestion(q, state.answers[q.id])
    }));
    const correctCount = rows.filter((r) => r.ok).length;
    const total = rows.length;
    const pct = Math.round((correctCount / total) * 100);
    const stars = pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 40 ? 1 : 0;

    root.innerHTML = `
      <div class="result-card">
        <div style="font-size:2.4rem;">${"⭐".repeat(stars) || "🌱"}</div>
        <h2 style="margin:6px 0 0;">Kết quả: ${esc(ex.title)}</h2>
        <div class="result-score">${correctCount}/${total} câu đúng (${pct}%)</div>
        <p style="color:var(--muted);margin-bottom:20px;">
          ${pct >= 90 ? "Xuất sắc! Bé làm bài rất chắc chắn!" : pct >= 70 ? "Rất tốt! Bé chỉ còn vài câu nhỏ cần xem lại." : "Cố lên nhé! Bé bấm vào các câu đỏ bên dưới để xem giải thích."}
        </p>

        <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;">
          <button class="btn btn-outline" id="btn-res-home">← Về trang chủ</button>
          <button class="btn btn-primary" id="btn-res-retry">Làm lại đề này</button>
          ${progress.wrongIds.length > 0 ? `<button class="btn btn-accent" id="btn-res-wrong">Ôn ${progress.wrongIds.length} câu làm sai</button>` : ""}
        </div>

        <div class="result-review-list">
          ${rows
            .map(
              (r, idx) => `
            <div class="review-row ${r.ok ? "ok" : "bad"}">
              <div>
                <strong>Câu ${r.q.num}:</strong> ${esc(r.q.prompt)}
                ${!r.ok && r.q.explain ? `<div style="font-size:0.9rem;color:#475569;margin-top:4px;">💡 ${esc(r.q.explain)}</div>` : ""}
              </div>
              <button class="btn btn-outline btn-sm" data-view-q="${idx}">Xem lại</button>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `;

    document.getElementById("btn-res-home").addEventListener("click", () => {
      state.screen = "home";
      render();
    });
    document.getElementById("btn-res-retry").addEventListener("click", () => startExam(ex, state.mode));
    const wrongBtn = document.getElementById("btn-res-wrong");
    if (wrongBtn) wrongBtn.addEventListener("click", startWrongReview);

    root.querySelectorAll("[data-view-q]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.screen = "exam";
        state.qIndex = Number(btn.dataset.viewQ);
        render();
      });
    });
  }

  render();
})();
