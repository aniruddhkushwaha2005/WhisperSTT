/**
 * Whisper STT — Frontend Logic
 * Handles: file upload + transcription, live recording, waveform, socket.io
 */

// ── Socket.io Setup ─────────────────────────────────────────────
const socket = io({ transports: ["websocket", "polling"] });

socket.on("connect", () => {
  console.log("[Socket] Connected:", socket.id);
});

socket.on("model_ready", ({ model }) => {
  setModelStatus("ready");
  showToast(`Model '${model}' loaded ✓`, "success");
});

socket.on("live_transcript", (data) => {
  appendLiveText(data.text, data.timestamp);
});

socket.on("live_error", ({ error }) => {
  console.error("[Live Error]", error);
  showToast("Transcription error: " + error, "error");
});

socket.on("live_stopped", () => {
  console.log("[Live] Stream stopped & flushed.");
});


// ── Tab Switching ───────────────────────────────────────────────
function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));

  document.getElementById("tab-" + tabName).classList.add("active");
  document.querySelector(`[data-tab="${tabName}"]`).classList.add("active");

  // Stop recording if switching away from live
  if (tabName !== "live" && isRecording) {
    stopRecording();
  }
}


// ── Model Switching ─────────────────────────────────────────────
function switchModel(model) {
  setModelStatus("loading");
  fetch("/switch_model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
  })
    .then(r => r.json())
    .then(data => {
      if (!data.success) {
        showToast("Failed to switch model", "error");
        setModelStatus("error");
      }
    })
    .catch(() => {
      showToast("Network error", "error");
      setModelStatus("error");
    });
}

function setModelStatus(status) {
  const el = document.getElementById("modelStatus");
  el.textContent = status;
  el.className = "model-status " + (status === "loading" ? "loading" : "");
}


// ── File Upload & Transcription ─────────────────────────────────
let selectedFile = null;
let outputFilename = null;

function handleDragOver(e) {
  e.preventDefault();
  document.getElementById("dropZone").classList.add("over");
}

function handleDragLeave() {
  document.getElementById("dropZone").classList.remove("over");
}

function handleDrop(e) {
  e.preventDefault();
  document.getElementById("dropZone").classList.remove("over");
  const file = e.dataTransfer.files[0];
  if (file) setFile(file);
}

function handleFileSelect(e) {
  const file = e.target.files[0];
  if (file) setFile(file);
}

function setFile(file) {
  selectedFile = file;
  document.getElementById("fileInfo").style.display = "flex";
  document.getElementById("dropZone").style.display = "none";
  document.getElementById("fileName").textContent = file.name;
  document.getElementById("fileSize").textContent = formatBytes(file.size);
  document.getElementById("transcribeBtn").disabled = false;
}

function clearFile() {
  selectedFile = null;
  document.getElementById("fileInfo").style.display = "none";
  document.getElementById("dropZone").style.display = "block";
  document.getElementById("transcribeBtn").disabled = true;
  document.getElementById("fileInput").value = "";
  resetResultPanel();
}

function resetResultPanel() {
  document.getElementById("resultBox").innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">
        <svg width="56" height="56" viewBox="0 0 56 56" fill="none">
          <circle cx="28" cy="28" r="26" stroke="currentColor" stroke-width="1" opacity="0.2"/>
          <path d="M20 28c0-4.4 3.6-8 8-8s8 3.6 8 8-3.6 8-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity="0.5"/>
          <circle cx="28" cy="28" r="3" fill="currentColor" opacity="0.4"/>
        </svg>
      </div>
      <p>Your transcript will appear here</p>
    </div>`;
  document.getElementById("resultMeta").style.display = "none";
  document.getElementById("resultActions").style.opacity = "0";
  document.getElementById("resultActions").style.pointerEvents = "none";
  document.getElementById("segmentsWrap").style.display = "none";
  outputFilename = null;
}

function transcribeFile() {
  if (!selectedFile) return;

  const model = document.getElementById("modelSelect").value;
  const language = document.getElementById("langSelect").value;
  const task = document.getElementById("taskSelect").value;

  const formData = new FormData();
  formData.append("file", selectedFile);
  formData.append("model", model);
  formData.append("language", language);
  formData.append("task", task);

  // UI: loading state
  document.getElementById("transcribeBtn").disabled = true;
  document.getElementById("progressWrap").style.display = "flex";
  animateProgress();
  document.getElementById("resultBox").innerHTML = `
    <div class="empty-state">
      <div class="empty-icon" style="animation: ping 1.5s infinite; width:50px; height:50px; border-radius:50%; border:2px solid var(--accent); opacity:0.4;"></div>
      <p style="color:var(--text-3)">Transcribing, please wait…</p>
    </div>`;

  fetch("/transcribe", { method: "POST", body: formData })
    .then(r => r.json())
    .then(data => {
      stopProgress();
      document.getElementById("transcribeBtn").disabled = false;

      if (data.error) {
        showToast("Error: " + data.error, "error");
        document.getElementById("resultBox").innerHTML = `<p style="color:var(--danger);font-size:0.85rem">⚠ ${data.error}</p>`;
        return;
      }

      // Display transcript
      document.getElementById("resultBox").innerHTML =
        `<p style="white-space:pre-wrap">${escapeHtml(data.text)}</p>`;

      // Meta chips
      const langName = data.language || "unknown";
      document.getElementById("metaLang").textContent = "🌐 " + langName;
      document.getElementById("metaTime").textContent = "⏱ " + data.duration + "s";
      document.getElementById("metaModel").textContent = "🤖 " + data.model;
      document.getElementById("resultMeta").style.display = "flex";

      document.getElementById("resultActions").style.opacity = "1";
      document.getElementById("resultActions").style.pointerEvents = "auto";

      outputFilename = data.output_file;

      // Segments
      if (data.segments && data.segments.length > 0) {
        renderSegments(data.segments);
      }

      showToast("Transcription complete!", "success");
    })
    .catch(err => {
      stopProgress();
      document.getElementById("transcribeBtn").disabled = false;
      showToast("Network error: " + err.message, "error");
    });
}

function renderSegments(segments) {
  const wrap = document.getElementById("segmentsWrap");
  const list = document.getElementById("segmentsList");
  list.innerHTML = "";

  segments.forEach(seg => {
    const el = document.createElement("div");
    el.className = "segment-item";
    el.innerHTML = `
      <span class="seg-time">${fmtTime(seg.start)} → ${fmtTime(seg.end)}</span>
      <span class="seg-text">${escapeHtml(seg.text)}</span>`;
    list.appendChild(el);
  });

  wrap.style.display = "flex";
}

function fmtTime(seconds) {
  const m = Math.floor(seconds / 60).toString().padStart(2, "0");
  const s = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

// Progress bar animation
let progressInterval = null;
let progressVal = 0;

function animateProgress() {
  progressVal = 0;
  const fill = document.getElementById("progressFill");
  const label = document.getElementById("progressLabel");
  fill.style.width = "0%";

  const messages = [
    "Loading audio…",
    "Running Whisper model…",
    "Decoding speech…",
    "Generating transcript…",
    "Almost done…",
  ];
  let msgIdx = 0;

  progressInterval = setInterval(() => {
    // Asymptotic approach toward 90%
    progressVal += (90 - progressVal) * 0.04;
    fill.style.width = progressVal + "%";

    if (progressVal > (msgIdx + 1) * 18 && msgIdx < messages.length - 1) {
      msgIdx++;
      label.textContent = messages[msgIdx];
    }
  }, 250);
}

function stopProgress() {
  clearInterval(progressInterval);
  document.getElementById("progressFill").style.width = "100%";
  setTimeout(() => {
    document.getElementById("progressWrap").style.display = "none";
    document.getElementById("progressFill").style.width = "0%";
  }, 600);
}


// Copy & Download
function copyText() {
  const box = document.getElementById("resultBox");
  const text = box.innerText;
  navigator.clipboard.writeText(text).then(() => showToast("Copied to clipboard ✓", "success"));
}

function downloadTxt() {
  if (!outputFilename) return;
  window.location.href = "/download/" + outputFilename;
}


// ── Live Recording ──────────────────────────────────────────────
let isRecording = false;
let audioContext = null;
let mediaStream = null;
let scriptProcessor = null;
let sourceNode = null;
let analyser = null;
let recordStart = null;
let timerInterval = null;
let chunkCount = 0;

async function toggleRecording() {
  if (isRecording) {
    stopRecording();
  } else {
    await startRecording();
  }
}

async function startRecording() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
  } catch (err) {
    showToast("Microphone access denied: " + err.message, "error");
    return;
  }

  isRecording = true;
  chunkCount = 0;

  const btn = document.getElementById("recordBtn");
  btn.classList.add("recording");
  document.getElementById("recordBtnLabel").textContent = "Stop Recording";
  document.getElementById("vizLabel").textContent = "Recording…";
  document.getElementById("liveCursor").style.display = "flex";

  // Clear empty state
  document.getElementById("liveBox").innerHTML = "";

  // Timer
  recordStart = Date.now();
  timerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - recordStart) / 1000);
    const m = Math.floor(elapsed / 60).toString().padStart(2, "0");
    const s = (elapsed % 60).toString().padStart(2, "0");
    document.getElementById("statTime").textContent = `${m}:${s}`;
  }, 500);

  // Audio context at 16 kHz
  audioContext = new AudioContext({ sampleRate: 16000 });
  sourceNode = audioContext.createMediaStreamSource(mediaStream);

  // Analyser for waveform
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  sourceNode.connect(analyser);
  drawWaveform();

  // ScriptProcessor for audio chunks
  scriptProcessor = audioContext.createScriptProcessor(4096, 1, 1);
  sourceNode.connect(scriptProcessor);
  scriptProcessor.connect(audioContext.destination);

  const model = document.getElementById("modelSelect").value;

  scriptProcessor.onaudioprocess = (e) => {
    const inputData = e.inputBuffer.getChannelData(0);
    const audioArray = Array.from(inputData);

    socket.emit("audio_chunk", {
      audio: audioArray,
      model: model,
    });

    chunkCount++;
    document.getElementById("statChunks").textContent = chunkCount;
  };
}

function stopRecording() {
  isRecording = false;

  socket.emit("stop_live");

  if (scriptProcessor) { scriptProcessor.disconnect(); scriptProcessor = null; }
  if (sourceNode)       { sourceNode.disconnect(); sourceNode = null; }
  if (audioContext)     { audioContext.close(); audioContext = null; }
  if (mediaStream)      { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }

  clearInterval(timerInterval);
  cancelAnimationFrame(vizRaf);

  const btn = document.getElementById("recordBtn");
  btn.classList.remove("recording");
  document.getElementById("recordBtnLabel").textContent = "Start Recording";
  document.getElementById("vizLabel").textContent = "Microphone Idle";
  document.getElementById("liveCursor").style.display = "none";

  // Reset waveform
  const canvas = document.getElementById("vizCanvas");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawIdleLine(ctx, canvas);
}

function appendLiveText(text, timestamp) {
  const box = document.getElementById("liveBox");

  const el = document.createElement("div");
  el.className = "live-segment";

  const ts = timestamp ? new Date(timestamp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  el.innerHTML = `<span class="live-ts">${ts}</span><span>${escapeHtml(text)}</span>`;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

function copyLiveText() {
  const box = document.getElementById("liveBox");
  const text = box.innerText;
  navigator.clipboard.writeText(text).then(() => showToast("Copied to clipboard ✓", "success"));
}

function clearLive() {
  document.getElementById("liveBox").innerHTML = `
    <div class="empty-state">
      <div class="pulse-ring"></div>
      <p>Start recording to see live transcription</p>
    </div>`;
  chunkCount = 0;
  document.getElementById("statChunks").textContent = "0";
  document.getElementById("statTime").textContent = "00:00";
}


// ── Waveform Visualizer ─────────────────────────────────────────
let vizRaf = null;

function drawWaveform() {
  if (!analyser) return;
  const canvas = document.getElementById("vizCanvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const bufferLen = analyser.frequencyBinCount;
  const dataArr = new Uint8Array(bufferLen);

  function draw() {
    vizRaf = requestAnimationFrame(draw);
    analyser.getByteTimeDomainData(dataArr);

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = "rgba(17,19,22,0.6)";
    ctx.fillRect(0, 0, W, H);

    // Waveform
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#00e5a0";
    ctx.shadowColor = "#00e5a0";
    ctx.shadowBlur = 8;
    ctx.beginPath();

    const sliceWidth = W / bufferLen;
    let x = 0;

    for (let i = 0; i < bufferLen; i++) {
      const v = dataArr[i] / 128.0;
      const y = (v * H) / 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      x += sliceWidth;
    }

    ctx.lineTo(W, H / 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  draw();
}

function drawIdleLine(ctx, canvas) {
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(90,100,120,0.4)";
  ctx.beginPath();
  ctx.moveTo(0, canvas.height / 2);
  ctx.lineTo(canvas.width, canvas.height / 2);
  ctx.stroke();
}

// Draw idle line on load
window.addEventListener("load", () => {
  const canvas = document.getElementById("vizCanvas");
  const ctx = canvas.getContext("2d");
  drawIdleLine(ctx, canvas);
});


// ── Utilities ───────────────────────────────────────────────────
function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let toastTimer = null;

function showToast(msg, type = "") {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = "toast show " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = "toast";
  }, 3000);
}
