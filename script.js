// ==========================================
// FocusFlow — Stopwatch & Pomodoro Timer
// ==========================================

const STORAGE_KEY = "focusflow_settings_v1";

const DEFAULT_SETTINGS = {
  focusMinutes: 25,
  breakMinutes: 5,
  soundEnabled: true,
};

const STOPWATCH_RING_CYCLE_MS = 60 * 1000;

// --- DOM Elements ---
const body = document.body;
const tabPomodoro = document.getElementById("tab-pomodoro");
const tabStopwatch = document.getElementById("tab-stopwatch");

const pomodoroPhases = document.getElementById("pomodoro-phases");
const btnPhaseFocus = document.getElementById("btn-phase-focus");
const btnPhaseBreak = document.getElementById("btn-phase-break");

const progressCircle = document.getElementById("progress-ring-circle");
const statusBadge = document.getElementById("status-badge");
const timeDisplay = document.getElementById("time-display");
const subDisplay = document.getElementById("sub-display");

const pomodoroControls = document.getElementById("pomodoro-controls");
const pomoStartBtn = document.getElementById("pomo-start-btn");
const pomoResetBtn = document.getElementById("pomo-reset-btn");
const pomoSkipBtn = document.getElementById("pomo-skip-btn");

const stopwatchControls = document.getElementById("stopwatch-controls");
const swStartBtn = document.getElementById("sw-start-btn");
const swLapBtn = document.getElementById("sw-lap-btn");
const swResetBtn = document.getElementById("sw-reset-btn");

const pomodoroFooter = document.getElementById("pomodoro-footer");
const focusMinutesInput = document.getElementById("focus-minutes-input");
const breakMinutesInput = document.getElementById("break-minutes-input");
const cyclesCountEl = document.getElementById("cycles-count");
const soundToggleBtn = document.getElementById("sound-toggle-btn");
const soundTestBtn = document.getElementById("sound-test-btn");

const lapsSection = document.getElementById("laps-section");
const lapsList = document.getElementById("laps-list");

// --- Settings Persistence ---
function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      focusMinutes: clampNumber(parsed.focusMinutes, 1, 180, DEFAULT_SETTINGS.focusMinutes),
      breakMinutes: clampNumber(parsed.breakMinutes, 1, 60, DEFAULT_SETTINGS.breakMinutes),
      soundEnabled: typeof parsed.soundEnabled === "boolean"
        ? parsed.soundEnabled
        : DEFAULT_SETTINGS.soundEnabled,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

const settings = loadSettings();

// --- Progress Ring Setup ---
const radius = progressCircle.r.baseVal.value;
const circumference = 2 * Math.PI * radius;
progressCircle.style.strokeDasharray = `${circumference} ${circumference}`;

function setRingProgress(fraction) {
  const clamped = Math.max(0, Math.min(1, fraction));
  progressCircle.style.strokeDashoffset = `${circumference * (1 - clamped)}`;
}

// --- Web Audio Chime ---
let audioCtx = null;

function ensureAudioContext() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume();
  }
  return audioCtx;
}

function playAlertChime(force = false) {
  if (!force && !settings.soundEnabled) return;
  const ctx = ensureAudioContext();
  if (!ctx) return;

  const notes = [523.25, 659.25, 783.99];
  const now = ctx.currentTime;

  notes.forEach((freq, index) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = now + index * 0.15;

    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(0.22, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + 0.45);
  });
}

// --- Formatting Helpers ---
function formatCountdown(ms) {
  const totalSeconds = Math.ceil(Math.max(0, ms) / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatStopwatch(ms) {
  const totalCentis = Math.floor(Math.max(0, ms) / 10);
  const centis = totalCentis % 100;
  const totalSeconds = Math.floor(totalCentis / 100);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

function getPhaseDurationMs(phase) {
  const minutes = phase === "focus" ? settings.focusMinutes : settings.breakMinutes;
  return minutes * 60 * 1000;
}

// --- Application State ---
let activeMode = "pomodoro";
let animationFrameId = null;
let backgroundCheckId = null;

const pomo = {
  phase: "focus",
  running: false,
  durationMs: getPhaseDurationMs("focus"),
  remainingMs: getPhaseDurationMs("focus"),
  endTimestamp: null,
  completedCycles: 0,
};

const stopwatch = {
  running: false,
  elapsedMs: 0,
  startTimestamp: null,
  laps: [],
  lastLapTotalMs: 0,
};

// --- Unified Smooth Loop (60fps UI + Background Completion Check) ---
function syncLoopState() {
  const anyRunning = pomo.running || stopwatch.running;

  if (anyRunning && animationFrameId === null) {
    animationFrameId = requestAnimationFrame(onAnimationFrame);
  } else if (!anyRunning && animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  if (pomo.running && backgroundCheckId === null) {
    backgroundCheckId = setInterval(tickTimers, 250);
  } else if (!pomo.running && backgroundCheckId !== null) {
    clearInterval(backgroundCheckId);
    backgroundCheckId = null;
  }
}

function tickTimers() {
  const now = performance.now();

  if (pomo.running && pomo.endTimestamp !== null) {
    pomo.remainingMs = Math.max(0, pomo.endTimestamp - now);
    if (pomo.remainingMs <= 0) {
      completePomodoroPhase();
    }
  }

  if (stopwatch.running && stopwatch.startTimestamp !== null) {
    stopwatch.elapsedMs = Math.max(0, now - stopwatch.startTimestamp);
  }
}

function onAnimationFrame() {
  tickTimers();
  render();

  if (pomo.running || stopwatch.running) {
    animationFrameId = requestAnimationFrame(onAnimationFrame);
  } else {
    animationFrameId = null;
  }
}

// --- Mode Switching ---
function switchMode(mode) {
  activeMode = mode;
  const isPomodoro = mode === "pomodoro";

  tabPomodoro.classList.toggle("active", isPomodoro);
  tabPomodoro.setAttribute("aria-pressed", String(isPomodoro));
  tabStopwatch.classList.toggle("active", !isPomodoro);
  tabStopwatch.setAttribute("aria-pressed", String(!isPomodoro));

  pomodoroPhases.classList.toggle("hidden", !isPomodoro);
  pomodoroControls.classList.toggle("hidden", !isPomodoro);
  pomodoroFooter.classList.toggle("hidden", !isPomodoro);

  stopwatchControls.classList.toggle("hidden", isPomodoro);
  lapsSection.classList.toggle("hidden", isPomodoro);

  body.classList.toggle("mode-pomodoro", isPomodoro);
  body.classList.toggle("mode-stopwatch", !isPomodoro);

  render();
}

// --- Pomodoro Actions ---
function setPomodoroPhase(phase, autoStart = false) {
  pomo.phase = phase;
  pomo.running = false;
  pomo.endTimestamp = null;
  pomo.durationMs = getPhaseDurationMs(phase);
  pomo.remainingMs = pomo.durationMs;

  body.classList.toggle("phase-focus", phase === "focus");
  body.classList.toggle("phase-break", phase === "break");
  btnPhaseFocus.classList.toggle("active", phase === "focus");
  btnPhaseBreak.classList.toggle("active", phase === "break");

  if (autoStart) {
    startPomodoro();
  } else {
    syncLoopState();
    render();
  }
}

function startPomodoro() {
  if (pomo.running) return;
  ensureAudioContext();
  pomo.running = true;
  pomo.endTimestamp = performance.now() + pomo.remainingMs;
  syncLoopState();
  render();
}

function pausePomodoro() {
  if (!pomo.running) return;
  tickTimers();
  pomo.running = false;
  pomo.endTimestamp = null;
  syncLoopState();
  render();
}

function resetPomodoro() {
  pomo.running = false;
  pomo.endTimestamp = null;
  pomo.durationMs = getPhaseDurationMs(pomo.phase);
  pomo.remainingMs = pomo.durationMs;
  syncLoopState();
  render();
}

function completePomodoroPhase() {
  playAlertChime();

  if (pomo.phase === "focus") {
    pomo.completedCycles += 1;
    setPomodoroPhase("break", true);
  } else {
    setPomodoroPhase("focus", false);
  }
}

function applyDurationSettings() {
  settings.focusMinutes = clampNumber(
    focusMinutesInput.value,
    1,
    180,
    settings.focusMinutes
  );
  settings.breakMinutes = clampNumber(
    breakMinutesInput.value,
    1,
    60,
    settings.breakMinutes
  );

  focusMinutesInput.value = String(settings.focusMinutes);
  breakMinutesInput.value = String(settings.breakMinutes);
  saveSettings();

  if (!pomo.running) {
    pomo.durationMs = getPhaseDurationMs(pomo.phase);
    pomo.remainingMs = pomo.durationMs;
  }

  render();
}

// --- Stopwatch Actions ---
function startStopwatch() {
  if (stopwatch.running) return;
  stopwatch.running = true;
  stopwatch.startTimestamp = performance.now() - stopwatch.elapsedMs;
  syncLoopState();
  render();
}

function pauseStopwatch() {
  if (!stopwatch.running) return;
  tickTimers();
  stopwatch.running = false;
  stopwatch.startTimestamp = null;
  syncLoopState();
  render();
}

function resetStopwatch() {
  stopwatch.running = false;
  stopwatch.startTimestamp = null;
  stopwatch.elapsedMs = 0;
  stopwatch.laps = [];
  stopwatch.lastLapTotalMs = 0;
  syncLoopState();
  renderLaps();
  render();
}

function recordLap() {
  if (!stopwatch.running) return;
  tickTimers();
  const totalMs = stopwatch.elapsedMs;
  const lapMs = totalMs - stopwatch.lastLapTotalMs;
  stopwatch.lastLapTotalMs = totalMs;

  stopwatch.laps.unshift({
    lapNumber: stopwatch.laps.length + 1,
    lapMs,
    totalMs,
  });

  renderLaps();
  render();
}

// --- Rendering ---
function renderSettingsUI() {
  btnPhaseFocus.textContent = `Focus (${settings.focusMinutes}m)`;
  btnPhaseBreak.textContent = `Break (${settings.breakMinutes}m)`;
  soundToggleBtn.textContent = settings.soundEnabled ? "Sound: ON" : "Sound: OFF";
  soundToggleBtn.setAttribute("aria-pressed", String(settings.soundEnabled));
  cyclesCountEl.textContent = String(pomo.completedCycles);
}

function renderPomodoro() {
  const isFocus = pomo.phase === "focus";
  const phaseMinutes = isFocus ? settings.focusMinutes : settings.breakMinutes;

  statusBadge.textContent = isFocus ? "Focus Time" : "Short Break";
  timeDisplay.textContent = formatCountdown(pomo.remainingMs);
  subDisplay.textContent = `Cycle #${pomo.completedCycles + 1} · ${phaseMinutes} min`;
  pomoStartBtn.textContent = pomo.running ? "Pause" : "Start";

  setRingProgress(pomo.remainingMs / pomo.durationMs);
  document.title = `${timeDisplay.textContent} — ${statusBadge.textContent}`;
}

function renderStopwatch() {
  const lapCount = stopwatch.laps.length;
  statusBadge.textContent = "Stopwatch";
  timeDisplay.textContent = formatStopwatch(stopwatch.elapsedMs);
  subDisplay.textContent = `${lapCount} ${lapCount === 1 ? "lap" : "laps"} recorded`;

  swStartBtn.textContent = stopwatch.running ? "Pause" : "Start";
  swLapBtn.disabled = !stopwatch.running;

  const fraction = stopwatch.elapsedMs === 0
    ? 1
    : (stopwatch.elapsedMs % STOPWATCH_RING_CYCLE_MS) / STOPWATCH_RING_CYCLE_MS;
  setRingProgress(fraction);
  document.title = `${timeDisplay.textContent} — Stopwatch`;
}

function renderLaps() {
  lapsList.textContent = "";

  if (stopwatch.laps.length === 0) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "laps-empty";
    emptyItem.textContent = "No laps recorded yet.";
    lapsList.appendChild(emptyItem);
    return;
  }

  stopwatch.laps.forEach((lap) => {
    const item = document.createElement("li");
    item.className = "lap-item";

    const numSpan = document.createElement("span");
    numSpan.textContent = `#${lap.lapNumber}`;

    const splitSpan = document.createElement("span");
    splitSpan.textContent = `+${formatStopwatch(lap.lapMs)}`;

    const totalSpan = document.createElement("span");
    totalSpan.textContent = formatStopwatch(lap.totalMs);

    item.append(numSpan, splitSpan, totalSpan);
    lapsList.appendChild(item);
  });
}

function render() {
  renderSettingsUI();
  if (activeMode === "pomodoro") {
    renderPomodoro();
  } else {
    renderStopwatch();
  }
}

// --- Event Listeners ---
tabPomodoro.addEventListener("click", () => switchMode("pomodoro"));
tabStopwatch.addEventListener("click", () => switchMode("stopwatch"));

btnPhaseFocus.addEventListener("click", () => setPomodoroPhase("focus", false));
btnPhaseBreak.addEventListener("click", () => setPomodoroPhase("break", false));

pomoStartBtn.addEventListener("click", () => {
  if (pomo.running) {
    pausePomodoro();
  } else {
    startPomodoro();
  }
});
pomoResetBtn.addEventListener("click", resetPomodoro);
pomoSkipBtn.addEventListener("click", () => {
  setPomodoroPhase(pomo.phase === "focus" ? "break" : "focus", false);
});

focusMinutesInput.addEventListener("change", applyDurationSettings);
breakMinutesInput.addEventListener("change", applyDurationSettings);

soundToggleBtn.addEventListener("click", () => {
  settings.soundEnabled = !settings.soundEnabled;
  saveSettings();
  renderSettingsUI();
});

soundTestBtn.addEventListener("click", () => playAlertChime(true));

swStartBtn.addEventListener("click", () => {
  if (stopwatch.running) {
    pauseStopwatch();
  } else {
    startStopwatch();
  }
});
swLapBtn.addEventListener("click", recordLap);
swResetBtn.addEventListener("click", resetStopwatch);

// Keyboard shortcuts: Space (Start/Pause), L (Lap), R (Reset)
document.addEventListener("keydown", (event) => {
  if (event.target.tagName === "INPUT") return;

  if (event.code === "Space") {
    event.preventDefault();
    if (activeMode === "pomodoro") {
      pomo.running ? pausePomodoro() : startPomodoro();
    } else {
      stopwatch.running ? pauseStopwatch() : startStopwatch();
    }
  } else if (event.key.toLowerCase() === "l" && activeMode === "stopwatch") {
    recordLap();
  } else if (event.key.toLowerCase() === "r") {
    activeMode === "pomodoro" ? resetPomodoro() : resetStopwatch();
  }
});

// --- Initialization ---
focusMinutesInput.value = String(settings.focusMinutes);
breakMinutesInput.value = String(settings.breakMinutes);
renderLaps();
render();
