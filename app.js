(function () {
  const GRADES = window.TNTV_GRADES || [];
  const STORAGE_KEY = "tntv_progress_v3";
  const DRAFTS_KEY = "tntv_drafts_v1";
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
  const gradeDataCache = {};
  let loadChain = Promise.resolve();

  const initialGradeId = resolveInitialGradeId();
  let state = {
    activeGradeId: initialGradeId,
    loading: false,
    loadError: "",
    screen: "home", // home | exam | result
    homeTab: "exams", // exams | stages
    searchQuery: "",
    statusFilter: "all", // all | new | done | retry
    mode: "practice", // practice | mock
    activeExam: null,
    qIndex: 0,
    navCollapsed: window.innerWidth <= 680,
    answers: {},
    checked: {},
    submitted: false,
    resultFilter: "all", // all | wrong | ok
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
  const confirmModal = document.getElementById("confirm-modal");
  const dialogIcon = document.getElementById("dialog-icon");
  const dialogTitle = document.getElementById("dialog-title");
  const dialogMsg = document.getElementById("dialog-message");
  const dialogOk = document.getElementById("dialog-ok");
  const dialogCancel = document.getElementById("dialog-cancel");
  const backupModal = document.getElementById("backup-modal");
  const backupSummary = document.getElementById("backup-summary");
  const backupStatus = document.getElementById("backup-status");
  const btnBackupDownload = document.getElementById("btn-backup-download");
  const btnBackupCopy = document.getElementById("btn-backup-copy");
  const inputBackupFile = document.getElementById("input-backup-file");
  const btnBackupGit = document.getElementById("btn-backup-git");
  const btnBackupClose = document.getElementById("btn-backup-close");
  let pendingDialogOk = null;
  let pendingDialogCancel = null;

  lightbox.addEventListener("click", () => lightbox.classList.remove("open"));
  dialogCancel.addEventListener("click", () => {
    const fn = pendingDialogCancel;
    closeConfirmModal();
    if (typeof fn === "function") fn();
  });
  confirmModal.addEventListener("click", (e) => {
    if (e.target === confirmModal) closeConfirmModal();
  });
  dialogOk.addEventListener("click", () => {
    const fn = pendingDialogOk;
    closeConfirmModal();
    if (typeof fn === "function") fn();
  });

  function closeBackupModal() {
    if (!backupModal) return;
    backupModal.classList.remove("open");
    backupModal.setAttribute("aria-hidden", "true");
  }

  function buildBackupPayload() {
    return {
      exportedAt: new Date().toISOString(),
      progress,
      drafts: loadAllDrafts()
    };
  }

  function applyBackupPayload(rawObj) {
    const srcProgress = rawObj?.progress && typeof rawObj.progress === "object" ? rawObj.progress : rawObj;
    if (!srcProgress || typeof srcProgress !== "object" || !srcProgress.grades) {
      throw new Error("Tệp sao lưu không hợp lệ.");
    }
    const nextProgress = {
      grades: srcProgress.grades || {},
      prefs: {
        audioSpeed: srcProgress.prefs?.audioSpeed || 1.0,
        autoSpeak: !!srcProgress.prefs?.autoSpeak,
        lastGrade: srcProgress.prefs?.lastGrade || state.activeGradeId
      }
    };
    progress = nextProgress;
    state.audioSpeed = progress.prefs.audioSpeed;
    state.autoSpeak = progress.prefs.autoSpeak;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    if (rawObj?.drafts && typeof rawObj.drafts === "object") {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(rawObj.drafts));
    }
    renderHome();
  }

  function openBackupModal() {
    if (!backupModal) return;
    const g1 = progress.grades?.lop1 || { bestScores: {}, wrongIds: [] };
    const g4 = progress.grades?.lop4 || { bestScores: {}, wrongIds: [] };
    const draftCount = Object.keys(loadAllDrafts()).length;
    backupSummary.innerHTML =
      `<strong>Lớp 1:</strong> ${Object.keys(g1.bestScores || {}).length} bộ đề đã làm • ${(g1.wrongIds || []).length} câu cần ôn<br>` +
      `<strong>Lớp 4:</strong> ${Object.keys(g4.bestScores || {}).length} bộ đề đã làm • ${(g4.wrongIds || []).length} câu cần ôn` +
      (draftCount ? `<br><strong>Bài đang làm dở:</strong> ${draftCount} bài` : "");
    backupStatus.textContent = "";
    const hasGitBackup = !!(window.TNTV_PROGRESS_BACKUP && window.TNTV_PROGRESS_BACKUP.progress);
    if (btnBackupGit) btnBackupGit.style.display = hasGitBackup ? "" : "none";
    backupModal.classList.add("open");
    backupModal.setAttribute("aria-hidden", "false");
  }

  backupModal?.addEventListener("click", (e) => {
    if (e.target === backupModal) closeBackupModal();
  });
  btnBackupClose?.addEventListener("click", closeBackupModal);

  btnBackupDownload?.addEventListener("click", () => {
    const payload = buildBackupPayload();
    const content =
      "// Bản sao lưu tiến độ học tập (từ localStorage) dùng để lưu trữ trên Git và khôi phục khi cần.\n" +
      "window.TNTV_PROGRESS_BACKUP = " +
      JSON.stringify(payload, null, 2) +
      ";\n";
    const blob = new Blob([content], { type: "application/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "progress_backup.js";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    backupStatus.textContent = "✅ Đã tải progress_backup.js — chép vào thư mục data/ và push lên Git để lưu trữ.";
  });

  btnBackupCopy?.addEventListener("click", async () => {
    const payloadStr = JSON.stringify(buildBackupPayload(), null, 2);
    try {
      await navigator.clipboard.writeText(payloadStr);
      backupStatus.textContent = "✅ Đã sao chép JSON sao lưu vào bộ nhớ tạm!";
    } catch (_) {
      backupStatus.textContent = "⚠️ Trình duyệt chặn tự động sao chép, vui lòng dùng nút Tải file ở trên.";
    }
  });

  inputBackupFile?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      let text = (await file.text()).trim();
      const m = text.match(/window\.TNTV_PROGRESS_BACKUP\s*=\s*([\s\S]*?);?\s*$/);
      if (m) text = m[1];
      const parsed = JSON.parse(text);
      applyBackupPayload(parsed);
      openBackupModal();
      backupStatus.textContent = "✅ Đã khôi phục tiến độ từ tệp sao lưu!";
    } catch (err) {
      backupStatus.textContent = "❌ Không đọc được tệp sao lưu: " + (err?.message || "định dạng không hợp lệ");
    }
  });

  btnBackupGit?.addEventListener("click", () => {
    try {
      applyBackupPayload(window.TNTV_PROGRESS_BACKUP);
      openBackupModal();
      backupStatus.textContent = "✅ Đã khôi phục tiến độ từ bản lưu Git (data/progress_backup.js)!";
    } catch (err) {
      backupStatus.textContent = "❌ Không khôi phục được: " + (err?.message || "");
    }
  });

  window.addEventListener("resize", () => {
    if (state.screen === "exam") drawMatchLines();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (backupModal?.classList.contains("open")) {
        closeBackupModal();
        return;
      }
      if (lightbox.classList.contains("open") || confirmModal.classList.contains("open")) {
        lightbox.classList.remove("open");
        closeConfirmModal();
        return;
      }
    }
    if (state.screen !== "exam") return;
    if (lightbox.classList.contains("open") || confirmModal.classList.contains("open") || backupModal?.classList.contains("open")) {
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "ArrowLeft" && state.qIndex > 0) {
      goToQuestion(state.qIndex - 1);
    } else if (e.key === "ArrowRight" && state.activeExam && state.qIndex < state.activeExam.questions.length - 1) {
      goToQuestion(state.qIndex + 1);
    }
  });

  function resolveInitialGradeId() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qGrade = params.get("grade");
      if (qGrade && GRADES.some((g) => g.id === qGrade)) return qGrade;
    } catch (_) {}
    const saved = progress.prefs?.lastGrade;
    if (saved && GRADES.some((g) => g.id === saved)) return saved;
    return GRADES[0]?.id || "lop1";
  }

  function getActiveGrade() {
    return GRADES.find((g) => g.id === state.activeGradeId) || GRADES[0];
  }

  function getActiveData() {
    return gradeDataCache[state.activeGradeId] || { title: "", note: "", exams: [], stages: [] };
  }

  function getGradeProgress(gradeId = state.activeGradeId) {
    if (!progress.grades[gradeId]) {
      progress.grades[gradeId] = { bestScores: {}, wrongIds: [] };
    }
    return progress.grades[gradeId];
  }

  function loadProgress() {
    const base = {
      grades: {},
      prefs: { audioSpeed: 1.0, autoSpeak: false, lastGrade: GRADES[0]?.id || "lop1" }
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          grades: parsed.grades || {},
          prefs: { ...base.prefs, ...(parsed.prefs || {}) }
        };
      }
      // Migrate legacy Grade 1 progress transparently
      const legacyRaw =
        localStorage.getItem("tntv_lop1_progress_v2") ||
        localStorage.getItem("tntv_lop1_progress_v1");
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        base.grades.lop1 = {
          bestScores: legacy.bestScores || {},
          wrongIds: legacy.wrongIds || []
        };
        if (legacy.prefs) {
          base.prefs.audioSpeed = legacy.prefs.audioSpeed || 1.0;
          base.prefs.autoSpeak = !!legacy.prefs.autoSpeak;
        }
      } else if (window.TNTV_PROGRESS_BACKUP?.progress?.grades) {
        const bk = window.TNTV_PROGRESS_BACKUP;
        base.grades = bk.progress.grades || {};
        base.prefs = { ...base.prefs, ...(bk.progress.prefs || {}) };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(base));
        if (bk.drafts && typeof bk.drafts === "object" && !localStorage.getItem(DRAFTS_KEY)) {
          localStorage.setItem(DRAFTS_KEY, JSON.stringify(bk.drafts));
        }
      }
    } catch (_) {}
    return base;
  }

  function saveProgress() {
    try {
      progress.prefs = {
        audioSpeed: state.audioSpeed,
        autoSpeak: state.autoSpeak,
        lastGrade: state.activeGradeId
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (_) {}
  }

  function resolveAsset(relPath, grade = getActiveGrade()) {
    if (!relPath) return "";
    if (/^(https?:|data:|\/)/i.test(relPath)) return relPath;
    if (grade?.basePath && !relPath.startsWith(grade.basePath)) {
      return grade.basePath + relPath;
    }
    return relPath;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = false;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Không tải được tệp dữ liệu: ${src}`));
      document.head.appendChild(s);
    });
  }

  function ensureGradeLoaded(gradeId) {
    if (gradeDataCache[gradeId]) return Promise.resolve(gradeDataCache[gradeId]);
    const grade = GRADES.find((g) => g.id === gradeId);
    if (!grade) return Promise.reject(new Error("Không tìm thấy cấu hình khối lớp."));

    loadChain = loadChain.then(async () => {
      if (gradeDataCache[gradeId]) return gradeDataCache[gradeId];
      window.TNTV_DATA = { title: grade.title, note: grade.subtitle, exams: [], stages: [] };
      for (const file of grade.dataFiles || []) {
        await loadScript(grade.basePath + file);
      }
      gradeDataCache[gradeId] = {
        title: window.TNTV_DATA.title || grade.title,
        note: window.TNTV_DATA.note || grade.subtitle,
        exams: window.TNTV_DATA.exams || [],
        stages: window.TNTV_DATA.stages || []
      };
      return gradeDataCache[gradeId];
    });
    return loadChain;
  }

  async function selectGrade(gradeId) {
    if (!GRADES.some((g) => g.id === gradeId)) return;
    stopTimer();
    stopSpeech();
    state.activeGradeId = gradeId;
    state.screen = "home";
    state.homeTab = "exams";
    state.searchQuery = "";
    state.statusFilter = "all";
    state.loadError = "";
    saveProgress();

    const grade = getActiveGrade();
    document.body.dataset.theme = grade.themeColor || "blue";
    document.title = `${grade.title} - Trạng Nguyên Tiếng Việt`;

    if (!gradeDataCache[gradeId]) {
      state.loading = true;
      render();
      try {
        await ensureGradeLoaded(gradeId);
      } catch (err) {
        state.loadError = err?.message || "Lỗi tải dữ liệu.";
      } finally {
        state.loading = false;
      }
    }
    render();
  }

  function openConfirmModal({
    icon = "📝",
    title,
    message,
    okLabel = "Xác nhận",
    cancelLabel = "Đóng",
    onOk,
    onCancel = null
  }) {
    dialogIcon.textContent = icon;
    dialogTitle.textContent = title;
    dialogMsg.textContent = message;
    dialogOk.textContent = okLabel;
    dialogCancel.textContent = cancelLabel;
    pendingDialogOk = onOk;
    pendingDialogCancel = onCancel;
    confirmModal.classList.add("open");
    confirmModal.setAttribute("aria-hidden", "false");
  }

  function closeConfirmModal() {
    confirmModal.classList.remove("open");
    confirmModal.setAttribute("aria-hidden", "true");
    pendingDialogOk = null;
    pendingDialogCancel = null;
  }

  function loadAllDrafts() {
    try {
      const raw = localStorage.getItem(DRAFTS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function draftKey(gradeId, examId) {
    return `${gradeId}::${examId}`;
  }

  function getExamDraft(examId, gradeId = state.activeGradeId) {
    if (!examId || examId === "wrong-review") return null;
    const all = loadAllDrafts();
    return all[draftKey(gradeId, examId)] || null;
  }

  function saveCurrentDraft() {
    const ex = state.activeExam;
    if (!ex || ex.id === "wrong-review" || state.submitted) return;
    const answeredCount = ex.questions.filter((it) => isAnswered(it, state.answers[it.id])).length;
    const all = loadAllDrafts();
    const k = draftKey(state.activeGradeId, ex.id);
    if (answeredCount === 0 && Object.keys(state.checked).length === 0) {
      delete all[k];
    } else {
      all[k] = {
        mode: state.mode,
        qIndex: state.qIndex,
        answers: state.answers,
        checked: state.checked,
        timerSeconds: state.timerSeconds,
        answeredCount,
        total: ex.questions.length,
        updatedAt: Date.now()
      };
    }
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function clearExamDraft(examId, gradeId = state.activeGradeId) {
    if (!examId || examId === "wrong-review") return;
    const all = loadAllDrafts();
    delete all[draftKey(gradeId, examId)];
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function clearGradeProgress(gradeId = state.activeGradeId) {
    progress.grades[gradeId] = { bestScores: {}, wrongIds: [] };
    saveProgress();
    const all = loadAllDrafts();
    const prefix = `${gradeId}::`;
    Object.keys(all).forEach((k) => {
      if (k.startsWith(prefix)) delete all[k];
    });
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function getAllSets() {
    const data = getActiveData();
    return [...(data.exams || []), ...(data.stages || [])];
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatRichText(str) {
    let out = esc(str);
    out = out.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/gi, "<u>$1</u>");
    out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, "$1<em>$2</em>");
    return out;
  }

  function stripRichText(str) {
    return String(str ?? "")
      .replace(/<\/?u>/gi, "")
      .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
      .replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, "$1$2");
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

  function getSpeakLabel() {
    const grade = getActiveGrade();
    return grade.hasOfflineAudio ? `🔊 Đọc đề (${grade.voiceLabel})` : "🔊 Đọc đề";
  }

  function updateSpeakBtn() {
    const btn = document.getElementById("btn-speak");
    if (!btn) return;
    if (state.isSpeaking) {
      btn.textContent = "⏹ Dừng đọc";
      btn.classList.add("btn-speaking");
    } else {
      btn.textContent = getSpeakLabel();
      btn.classList.remove("btn-speaking");
    }
  }

  function speakFallbackTTS(q) {
    if (!("speechSynthesis" in window)) {
      state.isSpeaking = false;
      updateSpeakBtn();
      return;
    }
    const parts = [stripRichText(q.prompt)];
    if (q.subprompt) parts.push(stripRichText(q.subprompt).replace(/\[\.\.\.\]/g, "chỗ trống").replace(/\.{3,}/g, "chỗ trống"));
    if (q.passage) parts.push(stripRichText(q.passage));
    if (q.type === "mcq" && q.options.every((o) => o.text)) {
      parts.push(q.options.map((o) => `Đáp án ${o.id}: ${stripRichText(o.text)}`).join(". "));
    }
    const utter = new SpeechSynthesisUtterance(parts.join(". "));
    utter.lang = "vi-VN";
    utter.rate = 0.9 * state.audioSpeed;
    const voices = window.speechSynthesis.getVoices();
    const viVoice = voices.find((v) => v.lang.toLowerCase().startsWith("vi"));
    if (viVoice) utter.voice = viVoice;
    state.isSpeaking = true;
    updateSpeakBtn();
    utter.onend = () => {
      state.isSpeaking = false;
      updateSpeakBtn();
    };
    utter.onerror = () => {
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
    const grade = getActiveGrade();
    if (!grade.hasOfflineAudio && !q.audio) {
      speakFallbackTTS(q);
      return;
    }
    const audioPath = resolveAsset(q.audio || `assets/audio/${q.id}.mp3`, grade);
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
      const grade = getActiveGrade();
      const fxRel = isOk ? "assets/audio/fx_ok.mp3" : "assets/audio/fx_wrong.mp3";
      const src = grade.hasOfflineAudio
        ? resolveAsset(fxRel, grade)
        : `LOP_1/web_luyen_thi/${fxRel}`;
      fxAudio.pause();
      fxAudio.src = src;
      fxAudio.playbackRate = state.audioSpeed;
      fxAudio.play().catch(() => {});
    } catch (_) {}
  }

  function startExam(exam, mode, draft = null) {
    stopTimer();
    stopSpeech();
    state.screen = "exam";
    state.mode = draft?.mode || mode;
    state.activeExam = exam;
    state.qIndex = Math.min(draft?.qIndex || 0, Math.max(0, exam.questions.length - 1));
    state.answers = draft?.answers ? JSON.parse(JSON.stringify(draft.answers)) : {};
    state.checked = draft?.checked ? JSON.parse(JSON.stringify(draft.checked)) : {};
    state.submitted = false;
    state.resultFilter = "all";
    state.matchPickLeft = null;
    state.catPickItem = null;
    state.activeBlankIndex = 0;

    if (state.mode === "mock") {
      state.timerSeconds =
        typeof draft?.timerSeconds === "number" && draft.timerSeconds > 0
          ? draft.timerSeconds
          : (exam.durationMinutes || 30) * 60;
      state.timerHandle = setInterval(() => {
        state.timerSeconds--;
        const el = document.getElementById("timer-display");
        if (el) {
          el.textContent = "⏱ " + formatTime(state.timerSeconds);
          if (state.timerSeconds <= 120) el.classList.add("urgent");
        }
        if (state.timerSeconds % 5 === 0) saveCurrentDraft();
        if (state.timerSeconds <= 0) {
          stopTimer();
          submitExam();
        }
      }, 1000);
    }
    render();
    if (state.autoSpeak && exam.questions[state.qIndex]) {
      speakQuestion(exam.questions[state.qIndex]);
    }
  }

  function startWrongReview() {
    const gp = getGradeProgress();
    const qs = gp.wrongIds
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
        title: `Ôn lại câu làm sai (${getActiveGrade().label})`,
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
    const gp = getGradeProgress();
    const set = new Set(gp.wrongIds);
    if (isOk) set.delete(q.id);
    else set.add(q.id);
    gp.wrongIds = [...set];
    saveProgress();
  }

  function checkCurrentQuestion() {
    stopSpeech();
    const q = state.activeExam.questions[state.qIndex];
    state.checked[q.id] = true;
    const ok = gradeQuestion(q, state.answers[q.id]);
    updateWrongTracking(q, ok);
    saveCurrentDraft();
    render();
    playFeedbackCue(ok);
  }

  function submitExam() {
    stopTimer();
    stopSpeech();
    state.submitted = true;
    clearExamDraft(state.activeExam?.id);
    const gp = getGradeProgress();
    let correctCount = 0;
    const wrongSet = new Set(gp.wrongIds);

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
    gp.wrongIds = [...wrongSet];

    const total = state.activeExam.questions.length;
    if (state.activeExam.id !== "wrong-review" && total > 0) {
      const pct = Math.round((correctCount / total) * 100);
      const stars = pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 40 ? 1 : 0;
      const prev = gp.bestScores[state.activeExam.id];
      if (!prev || correctCount >= prev.score) {
        gp.bestScores[state.activeExam.id] = { score: correctCount, total, stars, pct };
      }
    }
    saveProgress();
    state.screen = "result";
    state.resultFilter = "all";
    render();
    if (total > 0 && correctCount / total >= 0.8) launchConfetti();
  }

  function launchConfetti() {
    const colors = ["#2563eb", "#16a34a", "#f59e0b", "#ec4899", "#0ea5e9"];
    for (let i = 0; i < 42; i++) {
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
    if (state.loading) {
      root.innerHTML = `<div class="loading-card">⏳ Đang tải bộ đề ${esc(getActiveGrade().label)}...</div>`;
      return;
    }
    if (state.loadError) {
      root.innerHTML = `
        <div class="empty-box">
          <h3>Không tải được dữ liệu</h3>
          <p>${esc(state.loadError)}</p>
          <button class="btn btn-primary" id="btn-retry-load">Thử lại</button>
        </div>
      `;
      document.getElementById("btn-retry-load")?.addEventListener("click", () => selectGrade(state.activeGradeId));
      return;
    }
    if (state.screen === "home") renderHome();
    else if (state.screen === "exam") renderExam();
    else renderResult();
  }

  function renderTopbar(wrongCount, canReset) {
    const grade = getActiveGrade();
    const data = getActiveData();
    return `
      <header class="topbar">
        <div class="brand">
          <div class="brand-badge">TN</div>
          <div>
            <h1>${esc(data.title || grade.title)}</h1>
            <p>${esc(data.note || grade.subtitle)}</p>
          </div>
        </div>
        <div class="topbar-right">
          <div class="grade-switcher" role="tablist" aria-label="Chọn khối lớp">
            ${GRADES.map(
              (g) => `
              <button type="button" class="grade-pill ${g.id === state.activeGradeId ? "active" : ""}" data-grade="${esc(g.id)}">
                <span class="grade-num">${esc(g.badge)}</span>
                <span>${esc(g.label)}</span>
              </button>
            `
            ).join("")}
          </div>
          ${
            wrongCount > 0
              ? `<button type="button" class="btn btn-accent btn-sm" id="btn-review-wrong">Ôn ${wrongCount} câu sai</button>`
              : ""
          }
          <button type="button" class="btn btn-outline btn-sm" id="btn-backup" title="Sao lưu hoặc khôi phục dữ liệu bé đã làm">💾 Sao lưu</button>
          ${
            canReset
              ? `<button type="button" class="btn btn-outline btn-sm" id="btn-reset-grade" title="Xóa điểm và tiến độ của ${esc(grade.label)}">↺ Đặt lại</button>`
              : ""
          }
        </div>
      </header>
    `;
  }

  function renderHome() {
    const grade = getActiveGrade();
    const data = getActiveData();
    const gp = getGradeProgress();
    const allSets = getAllSets();
    const examsList = data.exams || [];
    const stagesList = data.stages || [];
    const totalQuestions = allSets.reduce((s, e) => s + e.questions.length, 0);
    const doneSets = allSets.filter((s) => gp.bestScores[s.id]).length;
    const wrongCount = gp.wrongIds.length;
    const hasAnyDraft = allSets.some((s) => !!getExamDraft(s.id));
    const canReset = doneSets > 0 || wrongCount > 0 || hasAnyDraft;

    const activeList = state.homeTab === "stages" && stagesList.length ? stagesList : examsList;
    const qNorm = normText(state.searchQuery);
    const filteredList = activeList.filter((ex) => {
      if (qNorm) {
        const hay = normText(`${ex.title} ${ex.subtitle || ""}`);
        if (!hay.includes(qNorm)) return false;
      }
      const best = gp.bestScores[ex.id];
      if (state.statusFilter === "new") return !best;
      if (state.statusFilter === "done") return !!best;
      if (state.statusFilter === "retry") return !!best && best.pct < 80;
      return true;
    });

    root.innerHTML = `
      ${renderTopbar(wrongCount, canReset)}

      <section class="hero-banner">
        <div>
          <span class="hero-tag">📚 Đang học: ${esc(grade.label)}</span>
          <h2>${esc(grade.heroTitle)}</h2>
          <p>${esc(grade.heroDesc)}</p>
        </div>
        <div class="stats-row">
          <div class="stat-pill"><strong>${allSets.length}</strong><span>Bộ đề</span></div>
          <div class="stat-pill"><strong>${totalQuestions}</strong><span>Câu hỏi</span></div>
          <div class="stat-pill"><strong>${doneSets}/${allSets.length}</strong><span>Hoàn thành</span></div>
        </div>
      </section>

      <section class="controls-panel">
        <div class="controls-row">
          <div class="mode-switch">
            <button type="button" class="mode-chip ${state.mode === "practice" ? "active" : ""}" data-mode="practice">💡 Luyện tập từng câu</button>
            <button type="button" class="mode-chip ${state.mode === "mock" ? "active" : ""}" data-mode="mock">⏱ Thi thử tính giờ</button>
          </div>
          <div class="mode-hint">
            ${
              state.mode === "practice"
                ? `Xem đáp án và giải thích ngay sau mỗi câu.`
                : `Đếm ngược thời gian làm bài, nộp bài mới chấm điểm.`
            }
          </div>
        </div>

        <div class="filter-row">
          <div class="search-box">
            <span class="search-icon">🔍</span>
            <input type="search" id="exam-search" value="${esc(state.searchQuery)}" placeholder="Tìm đề theo tên...">
          </div>
          <div class="filter-pills">
            <button type="button" class="filter-chip ${state.statusFilter === "all" ? "active" : ""}" data-status="all">Tất cả (${activeList.length})</button>
            <button type="button" class="filter-chip ${state.statusFilter === "new" ? "active" : ""}" data-status="new">Chưa làm</button>
            <button type="button" class="filter-chip ${state.statusFilter === "done" ? "active" : ""}" data-status="done">Đã làm</button>
            <button type="button" class="filter-chip ${state.statusFilter === "retry" ? "active" : ""}" data-status="retry">Cần ôn (&lt;80%)</button>
          </div>
        </div>
      </section>

      ${
        stagesList.length
          ? `<div class="tabs-row">
              <button type="button" class="tab-btn ${state.homeTab === "exams" ? "active" : ""}" data-tab="exams">📝 ${esc(grade.examsLabel)} (${examsList.length})</button>
              <button type="button" class="tab-btn ${state.homeTab === "stages" ? "active" : ""}" data-tab="stages">🌟 ${esc(grade.stagesLabel)} (${stagesList.length})</button>
            </div>`
          : ""
      }

      ${
        filteredList.length
          ? `<section class="exam-grid">
              ${filteredList
                .map((ex) => {
                  const best = gp.bestScores[ex.id];
                  const draft = getExamDraft(ex.id);
                  let badgeCls = "status-badge new";
                  let badgeTxt = "Mới";
                  if (draft && draft.answeredCount > 0) {
                    badgeCls = "status-badge draft";
                    badgeTxt = `Đang làm (${draft.answeredCount}/${draft.total})`;
                  } else if (best) {
                    if (best.pct >= 90) {
                      badgeCls = "status-badge perfect";
                      badgeTxt = "★".repeat(best.stars) + " Xuất sắc";
                    } else {
                      badgeCls = "status-badge stars";
                      badgeTxt = "★".repeat(best.stars) + "☆".repeat(3 - best.stars);
                    }
                  }
                  const pct = best ? best.pct : 0;
                  return `
                    <article class="exam-card">
                      <div class="exam-card-head">
                        <div>
                          <h3>${esc(ex.title)}</h3>
                          <div class="exam-sub">${esc(ex.subtitle || `${ex.questions.length} câu hỏi`)}</div>
                        </div>
                        <span class="${badgeCls}">${badgeTxt}</span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill" style="width:${pct}%"></div>
                      </div>
                      <div class="exam-meta">
                        <span>Điểm cao nhất: <strong>${best ? `${best.score}/${best.total} (${best.pct}%)` : "Chưa có"}</strong></span>
                        <span>${ex.durationMinutes || 30} phút</span>
                      </div>
                      <button type="button" class="btn btn-primary" data-start-exam="${esc(ex.id)}">
                        ${
                          draft && draft.answeredCount > 0
                            ? "Tiếp tục làm bài"
                            : best
                            ? state.mode === "practice"
                              ? "Luyện lại"
                              : "Thi lại"
                            : state.mode === "practice"
                            ? "Bắt đầu luyện tập"
                            : "Bắt đầu thi thử"
                        }
                      </button>
                    </article>
                  `;
                })
                .join("")}
            </section>`
          : `<div class="empty-box">
              <p style="margin:0 0 12px;font-weight:700;">Không tìm thấy bộ đề phù hợp với bộ lọc hiện tại.</p>
              <button type="button" class="btn btn-outline btn-sm" id="btn-clear-filter">Xem tất cả bộ đề</button>
            </div>`
      }
    `;

    root.querySelectorAll("[data-grade]").forEach((btn) => {
      btn.addEventListener("click", () => selectGrade(btn.dataset.grade));
    });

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

    root.querySelectorAll("[data-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.statusFilter = btn.dataset.status;
        renderHome();
      });
    });

    const searchEl = document.getElementById("exam-search");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        const pos = searchEl.selectionStart;
        state.searchQuery = searchEl.value;
        renderHome();
        const nextInput = document.getElementById("exam-search");
        if (nextInput) {
          nextInput.focus();
          if (typeof pos === "number") nextInput.setSelectionRange(pos, pos);
        }
      });
    }

    document.getElementById("btn-clear-filter")?.addEventListener("click", () => {
      state.searchQuery = "";
      state.statusFilter = "all";
      renderHome();
    });

    root.querySelectorAll("[data-start-exam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = getAllSets().find((e) => e.id === btn.dataset.startExam);
        if (!ex) return;
        const draft = getExamDraft(ex.id);
        if (draft && draft.answeredCount > 0) {
          openConfirmModal({
            icon: "📂",
            title: "Tiếp tục bài đang làm dở?",
            message: `${ex.title} đang làm dở ${draft.answeredCount}/${draft.total} câu. ${grade.learnerCall === "bé" ? "Bé" : "Em"} muốn làm tiếp hay làm lại từ đầu?`,
            okLabel: "Tiếp tục làm",
            cancelLabel: "Làm lại từ đầu",
            onOk: () => startExam(ex, state.mode, draft),
            onCancel: () => {
              clearExamDraft(ex.id);
              startExam(ex, state.mode);
            }
          });
        } else {
          startExam(ex, state.mode);
        }
      });
    });

    document.getElementById("btn-reset-grade")?.addEventListener("click", () => {
      openConfirmModal({
        icon: "↺",
        title: `Đặt lại tiến độ ${grade.label}?`,
        message: `Toàn bộ điểm sao, câu cần ôn và bài làm dở của ${grade.label} sẽ được xóa để làm lại từ đầu.`,
        okLabel: "Đặt lại ngay",
        cancelLabel: "Giữ nguyên",
        onOk: () => {
          clearGradeProgress(grade.id);
          renderHome();
        }
      });
    });

    document.getElementById("btn-backup")?.addEventListener("click", openBackupModal);
    document.getElementById("btn-review-wrong")?.addEventListener("click", startWrongReview);
  }

  function renderExam() {
    const grade = getActiveGrade();
    const ex = state.activeExam;
    const q = ex.questions[state.qIndex];
    const isChecked = !!state.checked[q.id];
    const userAns = state.answers[q.id];
    const isOk = isChecked ? gradeQuestion(q, userAns) : false;
    const answeredCount = ex.questions.filter((item) => isAnswered(item, state.answers[item.id])).length;
    const progressPct = Math.round((answeredCount / Math.max(1, ex.questions.length)) * 100);
    const qImgSrc = q.img ? resolveAsset(q.img, grade) : "";

    root.innerHTML = `
      <div class="exam-toolbar">
        <div class="toolbar-left">
          <button type="button" class="btn btn-outline btn-sm" id="btn-back-home">← Trang chủ</button>
          <span class="toolbar-title">${esc(ex.title)}</span>
          <span class="toolbar-progress" id="answered-counter">Đã làm ${answeredCount}/${ex.questions.length}</span>
        </div>
        <div class="toolbar-left">
          ${state.mode === "mock" ? `<span class="timer-pill ${state.timerSeconds <= 120 ? "urgent" : ""}" id="timer-display">⏱ ${formatTime(state.timerSeconds)}</span>` : ""}
          <button type="button" class="btn btn-success btn-sm" id="btn-submit-exam">Nộp bài</button>
        </div>
      </div>

      <div class="nav-panel">
        <div class="nav-panel-head">
          <div class="nav-bar-wrap">
            <span style="font-size:0.86rem;font-weight:800;color:var(--muted);white-space:nowrap;">Tiến độ</span>
            <div class="progress-track"><div class="progress-fill" id="exam-progress-fill" style="width:${progressPct}%"></div></div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-toggle-nav">
            ${state.navCollapsed ? `Mở bảng câu (${ex.questions.length}) ▾` : "Thu gọn bảng câu ▴"}
          </button>
        </div>
        <div class="nav-strip ${state.navCollapsed ? "collapsed" : ""}" id="nav-strip">
          ${ex.questions
            .map((item, idx) => {
              const ckd = !!state.checked[item.id];
              const ansd = isAnswered(item, state.answers[item.id]);
              let cls = "nav-dot";
              if (ckd) cls += gradeQuestion(item, state.answers[item.id]) ? " correct" : " wrong";
              else if (ansd) cls += " answered";
              if (idx === state.qIndex) cls += " current";
              return `<button type="button" class="${cls}" data-jump="${idx}">${item.num}</button>`;
            })
            .join("")}
        </div>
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
            <button type="button" class="btn btn-outline btn-sm ${state.isSpeaking ? "btn-speaking" : ""}" id="btn-speak">
              ${state.isSpeaking ? "⏹ Dừng đọc" : getSpeakLabel()}
            </button>
            <select class="speed-select" id="audio-speed" title="Tốc độ giọng đọc">
              <option value="0.85" ${state.audioSpeed === 0.85 ? "selected" : ""}>0.85x</option>
              <option value="1" ${state.audioSpeed === 1 ? "selected" : ""}>1.0x</option>
              <option value="1.15" ${state.audioSpeed === 1.15 ? "selected" : ""}>1.15x</option>
            </select>
            <label class="auto-toggle" title="Tự động đọc khi sang câu mới">
              <input type="checkbox" id="chk-auto-speak" ${state.autoSpeak ? "checked" : ""}> Tự đọc
            </label>
          </div>
        </div>

        <h2 class="q-prompt">${formatRichText(q.prompt)}</h2>
        ${q.subprompt ? `<div class="q-subprompt">${formatRichText(q.subprompt)}</div>` : ""}
        ${q.passage ? `<div class="q-passage">${formatRichText(q.passage)}</div>` : ""}
        ${q.credit ? `<div class="q-credit">${formatRichText(q.credit)}</div>` : ""}
        ${qImgSrc ? `<div class="q-image-wrap"><img src="${esc(qImgSrc)}" alt="Hình minh họa câu ${q.num}" data-zoom="${esc(qImgSrc)}"></div>` : ""}

        <div id="question-body">${renderQuestionBody(q, userAns, isChecked, grade)}</div>

        ${
          isChecked
            ? `
          <div class="feedback-banner ${isOk ? "ok" : "bad"}">
            <div>${isOk ? `🎉 Chính xác! Giỏi quá ${grade.learnerCall} ơi!` : `💡 Chưa đúng rồi, ${grade.learnerCall} xem đáp án đúng nhé:`}</div>
            ${!isOk ? `<div class="correct-answer-box">${formatRichText(formatCorrectAnswer(q))}</div>` : ""}
            <div class="feedback-explain">${formatRichText(q.explain || "")}</div>
          </div>`
            : ""
        }

        <div class="q-footer">
          <button type="button" class="btn btn-outline" id="btn-prev" ${state.qIndex === 0 ? "disabled" : ""}>← Câu trước</button>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${
              state.mode === "practice" && !isChecked
                ? `<button type="button" class="btn btn-accent" id="btn-check">Kiểm tra đáp án</button>`
                : ""
            }
            ${
              state.qIndex < ex.questions.length - 1
                ? `<button type="button" class="btn btn-primary" id="btn-next">Câu tiếp theo →</button>`
                : `<button type="button" class="btn btn-success" id="btn-finish">Hoàn thành & Chấm điểm</button>`
            }
          </div>
        </div>
        <div class="kbd-hint">Mẹo: Dùng phím mũi tên ← / → trên bàn phím để chuyển nhanh giữa các câu.</div>
      </main>
    `;

    bindCommonExamEvents(q);
    bindQuestionBodyEvents(q, isChecked);
    saveCurrentDraft();
    if (q.type === "matching") requestAnimationFrame(drawMatchLines);
  }

  function formatCorrectAnswer(q) {
    switch (q.type) {
      case "mcq":
        return "Đáp án đúng: " + q.answer.join(", ");
      case "fill_blank":
        return (
          "Đáp án đúng: " +
          q.blanks.map((b, i) => (q.blanks.length > 1 ? `Ô ${i + 1}: ${b.answer[0]}` : b.answer[0])).join("  •  ")
        );
      case "order":
        return "Đáp án đúng: " + q.answer;
      case "categorize":
        return (
          "Phân loại đúng: " +
          q.groups.map((g) => `${g.label} (${g.answer.join(", ")})`).join("  |  ")
        );
      case "highlight":
        return "Từ cần chọn: " + q.answerIndices.map((idx) => q.tokens[idx]).join(", ");
      case "matching": {
        const parts = q.left.map((l, idx) => {
          const rObj = q.right.find((r) => r.id === q.pairs[l.id]);
          const rLabel = rObj ? rObj.text || rObj.alt || rObj.id : q.pairs[l.id];
          const lLabel = l.text || `Hình ${idx + 1}`;
          return `${lLabel} → ${rLabel}`;
        });
        return "Nối đúng: " + parts.join("  •  ");
      }
      default:
        return "";
    }
  }

  function updateNavProgressOnly() {
    const ex = state.activeExam;
    if (!ex) return;
    const answeredCount = ex.questions.filter((item) => isAnswered(item, state.answers[item.id])).length;
    const pct = Math.round((answeredCount / Math.max(1, ex.questions.length)) * 100);
    const counterEl = document.getElementById("answered-counter");
    const fillEl = document.getElementById("exam-progress-fill");
    if (counterEl) counterEl.textContent = `Đã làm ${answeredCount}/${ex.questions.length}`;
    if (fillEl) fillEl.style.width = `${pct}%`;

    const q = ex.questions[state.qIndex];
    const dot = document.querySelector(`.nav-dot[data-jump="${state.qIndex}"]`);
    if (dot && !state.checked[q.id]) {
      dot.classList.toggle("answered", isAnswered(q, state.answers[q.id]));
    }
    saveCurrentDraft();
  }

  function renderQuestionBody(q, userAns, isChecked, grade) {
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
                const imgSrc = opt.img ? resolveAsset(opt.img, grade) : "";
                return `
                  <button type="button" class="${cls}" data-opt="${esc(opt.id)}" ${isChecked ? "disabled" : ""}>
                    <span class="opt-key">${esc(opt.id)}</span>
                    ${imgSrc ? `<img src="${esc(imgSrc)}" alt="Đáp án ${esc(opt.id)}">` : `<span>${formatRichText(opt.text)}</span>`}
                  </button>
                `;
              })
              .join("")}
          </div>
        `;
      }

      case "fill_blank": {
        const vals = Array.isArray(userAns) ? userAns : q.blanks.map(() => "");
        let html = String(q.template ?? "")
          .split(/(\{\d+\})/g)
          .map((part) => {
            const m = /^\{(\d+)\}$/.exec(part);
            if (!m) return formatRichText(part);
            const i = Number(m[1]);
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
                  return `<button type="button" class="${cls}" data-blank-choice="${i}" data-val="${esc(ch)}" ${isChecked ? "disabled" : ""}>${formatRichText(ch)}</button>`;
                })
                .join("")}
            </span>`;
            }

            let cls = "blank-input";
            if (isChecked) cls += blankOk ? " correct-show" : " wrong-show";
            return `<input class="${cls}" data-blank-input="${i}" value="${esc(val)}" placeholder="${esc(b.placeholder || "...")}" ${b.inputType === "number" ? 'inputmode="numeric"' : ""} ${isChecked ? "disabled" : ""}>`;
          })
          .join("");

        const hasNumberBlank = q.blanks.some((b) => b.inputType === "number");
        const keypad =
          hasNumberBlank && !isChecked
            ? `<div class="num-keypad">
                <span style="color:var(--muted);font-weight:700;margin-right:4px;">Bấm nhanh số:</span>
                ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
                  .map((n) => `<button type="button" class="num-key" data-numkey="${n}">${n}</button>`)
                  .join("")}
                <button type="button" class="num-key" id="btn-num-back" title="Xóa 1 chữ số">⌫ Xóa</button>
              </div>`
            : "";

        return `<div class="fill-sentence">${html}</div>${keypad}`;
      }

      case "matching": {
        const pairs = userAns && typeof userAns === "object" ? userAns : {};
        return `
          <div class="match-hint">Cách làm: Bấm 1 ô bên trái rồi bấm 1 ô bên phải để nối cặp. Bấm lại ô đã nối để bỏ nối.</div>
          <div class="match-board" id="match-board">
            <svg class="match-svg" id="match-svg"></svg>
            <div class="match-col">
              ${q.left
                .map((l, idx) => {
                  const color = MATCH_COLORS[idx % MATCH_COLORS.length];
                  const isConn = !!pairs[l.id];
                  const isPick = state.matchPickLeft === l.id;
                  let style = isConn ? `border-color:${color};background:${color}14;` : "";
                  let badgeColor = color;
                  if (isChecked && isConn) {
                    const ok = q.pairs[l.id] === pairs[l.id];
                    badgeColor = ok ? "#16a34a" : "#dc2626";
                    style = ok
                      ? "border-color:var(--success);background:var(--success-soft);"
                      : "border-color:var(--danger);background:var(--danger-soft);";
                  }
                  const imgSrc = l.img ? resolveAsset(l.img, grade) : "";
                  return `
                    <button type="button" class="match-item ${isPick ? "active-pick" : ""}" data-left="${esc(l.id)}" style="${style}" ${isChecked ? "disabled" : ""}>
                      ${isConn ? `<span class="match-pair-badge" style="background:${badgeColor};">${idx + 1}</span>` : ""}
                      ${imgSrc ? `<img src="${esc(imgSrc)}" alt="Mục trái">` : `<span>${formatRichText(l.text)}</span>`}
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
                  let badgeColor = "";
                  if (linkedLeftId) {
                    const color = MATCH_COLORS[leftIdx % MATCH_COLORS.length];
                    badgeColor = color;
                    style = `border-color:${color};background:${color}14;`;
                    if (isChecked) {
                      const ok = q.pairs[linkedLeftId] === r.id;
                      badgeColor = ok ? "#16a34a" : "#dc2626";
                      style = ok
                        ? "border-color:var(--success);background:var(--success-soft);"
                        : "border-color:var(--danger);background:var(--danger-soft);";
                    }
                  }
                  const imgSrc = r.img ? resolveAsset(r.img, grade) : "";
                  return `
                    <button type="button" class="match-item" data-right="${esc(r.id)}" style="${style}" ${isChecked ? "disabled" : ""}>
                      ${linkedLeftId ? `<span class="match-pair-badge" style="background:${badgeColor};">${leftIdx + 1}</span>` : ""}
                      ${imgSrc ? `<img src="${esc(imgSrc)}" alt="${esc(r.alt || "Mục phải")}">` : `<span>${formatRichText(r.text)}</span>`}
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
          const imgSrc = resolveAsset(it.img, grade);
          return `<button type="button" class="word-chip img-chip ${extraCls}" ${attrs}><img src="${esc(imgSrc)}" alt="${esc(it.label || it.id)}"></button>`;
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

  function requestSubmitExam() {
    const grade = getActiveGrade();
    const unanswered = state.activeExam.questions.filter((it) => !isAnswered(it, state.answers[it.id])).length;
    if (unanswered > 0) {
      openConfirmModal({
        icon: "📋",
        title: "Còn câu chưa làm",
        message: `Còn ${unanswered} câu ${grade.learnerCall} chưa trả lời. ${grade.learnerCall === "bé" ? "Bé" : "Em"} muốn nộp bài luôn hay quay lại làm tiếp?`,
        okLabel: "Vẫn nộp bài",
        onOk: submitExam
      });
      return;
    }
    submitExam();
  }

  function bindCommonExamEvents(q) {
    document.getElementById("btn-back-home").addEventListener("click", () => {
      stopTimer();
      stopSpeech();
      state.screen = "home";
      render();
    });

    document.getElementById("btn-toggle-nav")?.addEventListener("click", () => {
      state.navCollapsed = !state.navCollapsed;
      renderExam();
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

    document.getElementById("btn-submit-exam").addEventListener("click", requestSubmitExam);

    root.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => goToQuestion(Number(btn.dataset.jump)));
    });

    root.querySelectorAll("[data-zoom]").forEach((img) => {
      img.addEventListener("click", () => {
        lightboxImg.src = img.dataset.zoom;
        lightbox.classList.add("open");
      });
    });

    document.getElementById("btn-prev")?.addEventListener("click", () => {
      if (state.qIndex > 0) goToQuestion(state.qIndex - 1);
    });

    document.getElementById("btn-next")?.addEventListener("click", () => {
      if (state.qIndex < state.activeExam.questions.length - 1) goToQuestion(state.qIndex + 1);
    });

    document.getElementById("btn-check")?.addEventListener("click", checkCurrentQuestion);
    document.getElementById("btn-finish")?.addEventListener("click", requestSubmitExam);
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
          updateNavProgressOnly();
        });
      });
      root.querySelectorAll("[data-numkey]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = state.activeBlankIndex || 0;
          const cur = String(state.answers[q.id][idx] ?? "");
          if (cur.length < 8) {
            state.answers[q.id][idx] = cur + btn.dataset.numkey;
            render();
          }
        });
      });
      document.getElementById("btn-num-back")?.addEventListener("click", () => {
        const idx = state.activeBlankIndex || 0;
        const cur = String(state.answers[q.id][idx] ?? "");
        state.answers[q.id][idx] = cur.slice(0, -1);
        render();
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
      document.getElementById("btn-reset-order")?.addEventListener("click", () => {
        state.answers[q.id] = [];
        render();
      });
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
    const grade = getActiveGrade();
    const gp = getGradeProgress();
    const ex = state.activeExam;
    const rows = ex.questions.map((q, idx) => ({
      idx,
      q,
      ok: gradeQuestion(q, state.answers[q.id])
    }));
    const correctCount = rows.filter((r) => r.ok).length;
    const wrongCount = rows.length - correctCount;
    const total = rows.length;
    const pct = total ? Math.round((correctCount / total) * 100) : 0;
    const stars = pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 40 ? 1 : 0;
    const call = grade.learnerCall === "bé" ? "Bé" : "Em";

    const filteredRows = rows.filter((r) => {
      if (state.resultFilter === "wrong") return !r.ok;
      if (state.resultFilter === "ok") return r.ok;
      return true;
    });

    root.innerHTML = `
      <div class="result-card">
        <div style="font-size:2.4rem;">${"⭐".repeat(stars) || "🌱"}</div>
        <h2 style="margin:6px 0 0;">Kết quả: ${esc(ex.title)}</h2>
        <div class="result-score">${correctCount}/${total} câu đúng (${pct}%)</div>
        <p style="color:var(--muted);margin-bottom:20px;font-weight:600;">
          ${
            pct >= 90
              ? `Xuất sắc! ${call} làm bài rất chắc chắn!`
              : pct >= 70
              ? `Rất tốt! ${call} chỉ còn vài câu nhỏ cần xem lại.`
              : `Cố lên nhé! ${call} bấm vào các câu đỏ bên dưới để xem giải thích.`
          }
        </p>

        <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" id="btn-res-home">← Về trang chủ</button>
          <button type="button" class="btn btn-primary" id="btn-res-retry">Làm lại đề này</button>
          ${gp.wrongIds.length > 0 ? `<button type="button" class="btn btn-accent" id="btn-res-wrong">Ôn ${gp.wrongIds.length} câu làm sai</button>` : ""}
        </div>

        <div class="result-filters">
          <button type="button" class="filter-chip ${state.resultFilter === "all" ? "active" : ""}" data-rfilter="all">Tất cả (${total})</button>
          <button type="button" class="filter-chip ${state.resultFilter === "wrong" ? "active" : ""}" data-rfilter="wrong">Câu sai (${wrongCount})</button>
          <button type="button" class="filter-chip ${state.resultFilter === "ok" ? "active" : ""}" data-rfilter="ok">Câu đúng (${correctCount})</button>
        </div>

        <div class="result-review-list">
          ${
            filteredRows.length
              ? filteredRows
                  .map(
                    (r) => `
                  <div class="review-row ${r.ok ? "ok" : "bad"}">
                    <div>
                      <strong>${r.ok ? "✅" : "❌"} Câu ${r.q.num}:</strong> ${formatRichText(r.q.prompt)}
                      ${!r.ok && r.q.explain ? `<div style="font-size:0.9rem;color:#475569;margin-top:4px;">💡 ${formatRichText(r.q.explain)}</div>` : ""}
                    </div>
                    <button type="button" class="btn btn-outline btn-sm" data-view-q="${r.idx}">Xem lại</button>
                  </div>
                `
                  )
                  .join("")
              : `<div class="empty-box" style="padding:20px;">Không có câu nào trong mục này.</div>`
          }
        </div>
      </div>
    `;

    document.getElementById("btn-res-home").addEventListener("click", () => {
      state.screen = "home";
      render();
    });
    document.getElementById("btn-res-retry").addEventListener("click", () => startExam(ex, state.mode));
    document.getElementById("btn-res-wrong")?.addEventListener("click", startWrongReview);

    root.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.resultFilter = btn.dataset.rfilter;
        renderResult();
      });
    });

    root.querySelectorAll("[data-view-q]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.screen = "exam";
        state.qIndex = Number(btn.dataset.viewQ);
        render();
      });
    });
  }

  selectGrade(state.activeGradeId);
})();
