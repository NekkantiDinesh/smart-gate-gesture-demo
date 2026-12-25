import {
  FilesetResolver,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/vision_bundle.mjs";

const GESTURE_META = {
  VICTORY: { emoji: "✌️", name: "Peace Sign (2 Fingers)" },
  OPEN_PALM: { emoji: "🖐️", name: "Open Palm (5 Fingers)" },
  THUMBS_UP: { emoji: "👍", name: "Thumbs Up" },
  THREE_FINGERS: { emoji: "3️⃣", name: "Three Fingers" },
  POINTING: { emoji: "☝️", name: "Index Finger Up" },
  FIST: { emoji: "✊", name: "Closed Fist" },
};

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const HOLD_DURATION_MS = 800;
const VERIFY_COOLDOWN_MS = 2600;

const els = {
  video: document.getElementById("webcamVideo"),
  canvas: document.getElementById("overlayCanvas"),
  toggleCameraBtn: document.getElementById("toggleCameraBtn"),
  cameraBanner: document.getElementById("cameraBanner"),
  viewportPlaceholder: document.getElementById("viewportOverlayMsg"),
  detectedGestureLabel: document.getElementById("detectedGestureLabel"),
  detectedConfidence: document.getElementById("detectedConfidence"),
  holdStatusText: document.getElementById("holdStatusText"),
  holdPercentText: document.getElementById("holdPercentText"),
  holdProgressBar: document.getElementById("holdProgressBar"),
  simButtons: document.getElementById("simButtons"),
  headerGateBadge: document.getElementById("headerGateBadge"),
  headerGateText: document.getElementById("headerGateText"),
  gateStage: document.getElementById("gateStage"),
  gateDecisionBanner: document.getElementById("gateDecisionBanner"),
  redLamp: document.getElementById("redLamp"),
  greenLamp: document.getElementById("greenLamp"),
  autoCloseBadge: document.getElementById("autoCloseBadge"),
  autoCloseSec: document.getElementById("autoCloseSec"),
  manualOpenBtn: document.getElementById("manualOpenBtn"),
  manualCloseBtn: document.getElementById("manualCloseBtn"),
  credentialsList: document.getElementById("credentialsList"),
  logsContainer: document.getElementById("logsContainer"),
  clearLogsBtn: document.getElementById("clearLogsBtn"),
  soundToggle: document.getElementById("soundToggle"),
};

const ctx = els.canvas.getContext("2d");

let handLandmarker = null;
let stream = null;
let cameraRunning = false;
let rafId = null;
let lastVideoTime = -1;

// Hold-to-confirm state
let recentHistory = [];
let currentHoldCode = null;
let holdStartedAt = 0;
let lastVerifiedAt = 0;
let lastVerifiedCode = null;
let verifyInFlight = false;
let lastSeenEventTimestamp = null;

function setBanner(message, isError = false) {
  els.cameraBanner.innerHTML = message;
  els.cameraBanner.classList.toggle("error", isError);
}

function playTone(type) {
  if (!els.soundToggle.checked) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    const now = audioCtx.currentTime;

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === "ALLOWED") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.1);
      osc.frequency.setValueAtTime(783.99, now + 0.2);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      osc.start(now);
      osc.stop(now + 0.42);
    } else {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.setValueAtTime(175, now + 0.14);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.start(now);
      osc.stop(now + 0.34);
    }
  } catch {
    // Ignore audio errors if blocked by browser autoplay rules
  }
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function classifyGesture(landmarks) {
  const wrist = landmarks[0];

  const isExtended = (mcpIdx, pipIdx, tipIdx) => {
    const dWristTip = dist2D(wrist, landmarks[tipIdx]);
    const dWristPip = dist2D(wrist, landmarks[pipIdx]);
    const dMcpTip = dist2D(landmarks[mcpIdx], landmarks[tipIdx]);
    const dMcpPip = dist2D(landmarks[mcpIdx], landmarks[pipIdx]);
    return dWristTip > dWristPip * 1.12 && dMcpTip > dMcpPip * 1.06;
  };

  const indexUp = isExtended(5, 6, 8);
  const middleUp = isExtended(9, 10, 12);
  const ringUp = isExtended(13, 14, 16);
  const pinkyUp = isExtended(17, 18, 20);

  // Thumb check relative to pinky base & index base
  const dPinkyThumbTip = dist2D(landmarks[17], landmarks[4]);
  const dPinkyThumbIp = dist2D(landmarks[17], landmarks[3]);
  const dIndexThumbTip = dist2D(landmarks[5], landmarks[4]);
  const thumbOut = dPinkyThumbTip > dPinkyThumbIp * 1.16 && dIndexThumbTip > 0.08;
  const thumbPointingUp = landmarks[4].y < landmarks[3].y - 0.025 && landmarks[4].y < landmarks[2].y - 0.04;

  if (indexUp && middleUp && ringUp && pinkyUp && thumbOut) {
    return "OPEN_PALM";
  }
  if (indexUp && middleUp && !ringUp && !pinkyUp) {
    return "VICTORY";
  }
  if (indexUp && middleUp && ringUp && !pinkyUp) {
    return "THREE_FINGERS";
  }
  if (indexUp && !middleUp && !ringUp && !pinkyUp && !thumbOut) {
    return "POINTING";
  }
  if (thumbOut && thumbPointingUp && !indexUp && !middleUp && !ringUp && !pinkyUp) {
    return "THUMBS_UP";
  }
  if (!thumbOut && !indexUp && !middleUp && !ringUp && !pinkyUp) {
    return "FIST";
  }

  return null;
}

function drawLandmarksOnCanvas(landmarks, isMatchCandidate) {
  const w = els.canvas.width;
  const h = els.canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!landmarks) return;

  ctx.lineWidth = 3;
  ctx.strokeStyle = isMatchCandidate ? "#10b981" : "#38bdf8";

  for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
    const a = landmarks[startIdx];
    const b = landmarks[endIdx];
    ctx.beginPath();
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
    ctx.stroke();
  }

  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    ctx.beginPath();
    ctx.arc(pt.x * w, pt.y * h, i % 4 === 0 && i > 0 ? 5.5 : 3.5, 0, Math.PI * 2);
    ctx.fillStyle = i % 4 === 0 && i > 0 ? "#fde047" : "#f8fafc";
    ctx.fill();
  }
}

async function ensureHandLandmarker() {
  if (handLandmarker) return handLandmarker;

  setBanner("Loading MediaPipe hand-tracking model (first load takes a few seconds)...");
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm"
  );

  try {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
    });
  } catch {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
    });
  }

  return handLandmarker;
}

async function startCamera() {
  try {
    els.toggleCameraBtn.disabled = true;
    await ensureHandLandmarker();

    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });

    els.video.srcObject = stream;
    await new Promise((resolve) => {
      els.video.onloadedmetadata = resolve;
    });
    await els.video.play();

    els.canvas.width = els.video.videoWidth || 640;
    els.canvas.height = els.video.videoHeight || 480;

    cameraRunning = true;
    els.viewportPlaceholder.classList.add("hidden");
    els.toggleCameraBtn.textContent = "Stop Camera";
    els.toggleCameraBtn.disabled = false;
    setBanner("Camera live! Show an authorized hand gesture and hold steady for 0.8s.");

    rafId = requestAnimationFrame(processVideoFrame);
  } catch (err) {
    els.toggleCameraBtn.disabled = false;
    setBanner(
      `Could not start webcam or load tracker: ${err.message || err}. You can still test using the Quick Simulate buttons below.`,
      true
    );
  }
}

function stopCamera() {
  cameraRunning = false;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  els.video.srcObject = null;
  ctx.clearRect(0, 0, els.canvas.width, els.canvas.height);
  els.viewportPlaceholder.classList.remove("hidden");
  els.toggleCameraBtn.textContent = "Start Camera";
  resetHoldProgress("Camera stopped");
  setBanner('Camera stopped. Click <strong>Start Camera</strong> to resume.');
}

function resetHoldProgress(statusLabel = "Hold a steady gesture for 0.8s to verify against database") {
  currentHoldCode = null;
  holdStartedAt = 0;
  els.holdProgressBar.style.width = "0%";
  els.holdPercentText.textContent = "0%";
  els.holdStatusText.textContent = statusLabel;
}

function getSmoothedGesture(rawGesture) {
  recentHistory.push(rawGesture);
  if (recentHistory.length > 5) recentHistory.shift();
  if (!rawGesture) return null;

  const counts = {};
  for (const item of recentHistory) {
    if (!item) continue;
    counts[item] = (counts[item] || 0) + 1;
  }
  return counts[rawGesture] >= 3 ? rawGesture : null;
}

function processVideoFrame() {
  if (!cameraRunning) return;

  if (els.video.readyState >= 2 && els.video.currentTime !== lastVideoTime) {
    lastVideoTime = els.video.currentTime;
    const nowMs = performance.now();
    const results = handLandmarker.detectForVideo(els.video, nowMs);

    if (results.landmarks && results.landmarks.length > 0) {
      const landmarks = results.landmarks[0];
      const handednessScore = results.handednesses?.[0]?.[0]?.score ?? 0.9;
      const rawGesture = classifyGesture(landmarks);
      const stableGesture = getSmoothedGesture(rawGesture);

      drawLandmarksOnCanvas(landmarks, Boolean(stableGesture));

      if (stableGesture) {
        const meta = GESTURE_META[stableGesture] || { emoji: "✋", name: stableGesture };
        els.detectedGestureLabel.textContent = `${meta.emoji} ${meta.name}`;
        els.detectedConfidence.textContent = `${Math.round(handednessScore * 100)}%`;

        const inCooldown =
          stableGesture === lastVerifiedCode && nowMs - lastVerifiedAt < VERIFY_COOLDOWN_MS;

        if (inCooldown) {
          const leftSec = ((VERIFY_COOLDOWN_MS - (nowMs - lastVerifiedAt)) / 1000).toFixed(1);
          els.holdProgressBar.style.width = "100%";
          els.holdPercentText.textContent = "DONE";
          els.holdStatusText.textContent = `Verified! Cooldown ${leftSec}s...`;
        } else {
          if (currentHoldCode !== stableGesture) {
            currentHoldCode = stableGesture;
            holdStartedAt = nowMs;
          }
          const elapsed = nowMs - holdStartedAt;
          const pct = Math.min(100, Math.round((elapsed / HOLD_DURATION_MS) * 100));
          els.holdProgressBar.style.width = `${pct}%`;
          els.holdPercentText.textContent = `${pct}%`;
          els.holdStatusText.textContent = `Holding ${meta.name}...`;

          if (elapsed >= HOLD_DURATION_MS && !verifyInFlight) {
            lastVerifiedAt = nowMs;
            lastVerifiedCode = stableGesture;
            verifyGesture(stableGesture, handednessScore);
          }
        }
      } else {
        els.detectedGestureLabel.textContent = "Hand detected (make a clear gesture)";
        els.detectedConfidence.textContent = `${Math.round(handednessScore * 100)}%`;
        resetHoldProgress("Show Peace ✌️, Palm 🖐️, Thumbs Up 👍, 3 Fingers, Point ☝️, or Fist ✊");
      }
    } else {
      recentHistory = [];
      ctx.clearRect(0, 0, els.canvas.width, els.canvas.height);
      els.detectedGestureLabel.textContent = "No hand in frame";
      els.detectedConfidence.textContent = "—";
      resetHoldProgress();
    }
  }

  rafId = requestAnimationFrame(processVideoFrame);
}

async function verifyGesture(code, confidence = 0.99) {
  verifyInFlight = true;
  try {
    const res = await fetch("/api/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, confidence }),
    });
    const data = await res.json();
    renderState(data, true);
  } catch (err) {
    setBanner(`Backend connection error: ${err.message}`, true);
  } finally {
    verifyInFlight = false;
  }
}

async function toggleCredential(code, isAuthorized) {
  const res = await fetch("/api/credentials/toggle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, is_authorized: isAuthorized }),
  });
  const data = await res.json();
  renderState(data, false);
}

async function manualGate(action) {
  const res = await fetch("/api/gate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  const data = await res.json();
  renderState(data, false);
}

async function clearLogs() {
  const res = await fetch("/api/logs", { method: "DELETE" });
  const data = await res.json();
  renderState(data, false);
}

async function pollState() {
  try {
    const res = await fetch("/api/state");
    if (!res.ok) return;
    const data = await res.json();
    renderState(data, false);
  } catch {
    // Silent retry on next poll
  }
}

function renderState(data, triggerFeedback) {
  if (!data) return;

  const isOpen = data.gate_state === "OPEN";
  els.headerGateBadge.classList.toggle("status-open", isOpen);
  els.headerGateBadge.classList.toggle("status-closed", !isOpen);
  els.headerGateText.textContent = isOpen ? "GATE OPEN" : "GATE CLOSED";

  els.gateStage.classList.toggle("is-open", isOpen);
  els.redLamp.classList.toggle("active", !isOpen);
  els.greenLamp.classList.toggle("active", isOpen);

  if (isOpen && data.auto_close_remaining_sec > 0) {
    els.autoCloseBadge.classList.remove("hidden");
    els.autoCloseSec.textContent = data.auto_close_remaining_sec.toFixed(1);
  } else {
    els.autoCloseBadge.classList.add("hidden");
  }

  const evt = data.last_event;
  if (evt) {
    const evtKey = `${evt.timestamp}-${evt.decision}-${evt.credential_code}`;
    const isNewEvent = evtKey !== lastSeenEventTimestamp;
    lastSeenEventTimestamp = evtKey;

    els.gateDecisionBanner.className = "decision-banner";
    if (evt.decision === "ALLOWED" || evt.decision === "MANUAL_OPEN") {
      els.gateDecisionBanner.classList.add("decision-allowed");
      els.gateDecisionBanner.textContent = `ACCESS GRANTED — ${evt.reason.toUpperCase()}`;
      if (triggerFeedback && isNewEvent) playTone("ALLOWED");
    } else if (evt.decision === "DENIED") {
      els.gateDecisionBanner.classList.add("decision-denied");
      els.gateDecisionBanner.textContent = `ACCESS DENIED — ${evt.reason.toUpperCase()}`;
      if (triggerFeedback && isNewEvent) {
        playTone("DENIED");
        els.gateStage.classList.remove("denied-shake");
        void els.gateStage.offsetWidth;
        els.gateStage.classList.add("denied-shake");
      }
    } else {
      els.gateDecisionBanner.classList.add("decision-idle");
      els.gateDecisionBanner.textContent = `GATE CLOSED — ${evt.reason.toUpperCase()}`;
    }
  }

  renderCredentials(data.credentials || []);
  renderLogs(data.logs || []);
}

function renderCredentials(credentials) {
  els.credentialsList.innerHTML = "";
  for (const cred of credentials) {
    const meta = GESTURE_META[cred.code] || { emoji: "✋", name: cred.label };
    const card = document.createElement("div");
    card.className = `cred-item ${cred.is_authorized ? "is-auth" : ""}`;

    const info = document.createElement("div");
    const title = document.createElement("div");
    title.className = "cred-title";
    title.textContent = `${meta.emoji} ${cred.label}`;

    const sub = document.createElement("div");
    sub.className = "cred-sub";
    sub.textContent = `${cred.owner_name} • ${cred.is_authorized ? "Authorized" : "Blocked"}`;

    info.appendChild(title);
    info.appendChild(sub);

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "switch";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(cred.is_authorized);
    checkbox.addEventListener("change", () => {
      toggleCredential(cred.code, checkbox.checked);
    });
    const slider = document.createElement("span");
    slider.className = "slider";

    toggleLabel.appendChild(checkbox);
    toggleLabel.appendChild(slider);

    card.appendChild(info);
    card.appendChild(toggleLabel);
    els.credentialsList.appendChild(card);
  }
}

function renderLogs(logs) {
  if (!logs.length) {
    els.logsContainer.innerHTML = '<div class="empty-logs">No events yet.</div>';
    return;
  }

  els.logsContainer.innerHTML = "";
  for (const log of logs) {
    const row = document.createElement("div");
    row.className = "log-row";

    const left = document.createElement("div");
    left.className = "log-main";
    const title = document.createElement("strong");
    const confStr =
      typeof log.confidence === "number" ? ` (${Math.round(log.confidence * 100)}%)` : "";
    title.textContent = `${log.credential_code}${confStr}`;

    const reason = document.createElement("div");
    reason.className = "log-reason";
    reason.textContent = log.reason;

    left.appendChild(title);
    left.appendChild(reason);

    const right = document.createElement("div");
    right.className = "log-right";
    const badge = document.createElement("span");
    badge.className = `badge badge-${log.decision}`;
    badge.textContent = log.decision;

    const timeEl = document.createElement("div");
    timeEl.className = "log-time";
    timeEl.textContent = log.created_at.replace("T", " ").slice(0, 19);

    right.appendChild(badge);
    right.appendChild(timeEl);

    row.appendChild(left);
    row.appendChild(right);
    els.logsContainer.appendChild(row);
  }
}

function initSimButtons() {
  els.simButtons.innerHTML = "";
  for (const [code, meta] of Object.entries(GESTURE_META)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sim-btn";
    btn.textContent = `${meta.emoji} ${meta.name.split(" (")[0]}`;
    btn.addEventListener("click", () => verifyGesture(code, 1.0));
    els.simButtons.appendChild(btn);
  }
}

els.toggleCameraBtn.addEventListener("click", () => {
  if (cameraRunning) {
    stopCamera();
  } else {
    startCamera();
  }
});

els.manualOpenBtn.addEventListener("click", () => manualGate("OPEN"));
els.manualCloseBtn.addEventListener("click", () => manualGate("CLOSE"));
els.clearLogsBtn.addEventListener("click", clearLogs);

initSimButtons();
pollState();
setInterval(pollState, 500);
