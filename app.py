"""
Whisper Speech-to-Text Web App
A Flask application with real-time live transcription and file-based transcription
using OpenAI's Whisper model.
"""

import os
import time
import wave
import tempfile
import threading

import numpy as np
from pathlib import Path
from datetime import datetime

from flask import Flask, render_template, request, jsonify, send_from_directory
from flask_socketio import SocketIO, emit
from werkzeug.utils import secure_filename
import whisper

# ── App Setup ──────────────────────────────────────────────────────────────────

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "whisper-secret-2024")
app.config["UPLOAD_FOLDER"] = "uploads"
app.config["OUTPUT_FOLDER"] = "outputs"
app.config["MAX_CONTENT_LENGTH"] = 500 * 1024 * 1024  # 500 MB

def _pick_async_mode() -> str:
    """
    Pick the best available Socket.IO async mode.
    On Windows, eventlet/gevent are often unavailable or problematic, so default to threading.
    """
    if os.name == "nt":
        return "threading"
    for mode in ("eventlet", "gevent", "threading"):
        if mode == "threading":
            return "threading"
        try:
            __import__(mode)
            return mode
        except Exception:
            continue
    return "threading"


socketio = SocketIO(app, cors_allowed_origins="*", async_mode=_pick_async_mode())

# Make sure folders exist
os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)
os.makedirs(app.config["OUTPUT_FOLDER"], exist_ok=True)

# ── Whisper Model Loading ───────────────────────────────────────────────────────

MODEL_SIZES = ["tiny", "base", "small", "medium", "large"]
loaded_models = {}
current_model_name = "base"
model_lock = threading.Lock()


def get_model(model_name: str):
    """Load and cache a Whisper model by name."""
    with model_lock:
        if model_name not in loaded_models:
            print(f"[Whisper] Loading model: {model_name} ...")
            loaded_models[model_name] = whisper.load_model(model_name)
            print(f"[Whisper] Model '{model_name}' ready.")
        return loaded_models[model_name]


# Pre-load default model in background so the UI isn't blocked
def preload_default():
    get_model(current_model_name)

# Don't preload on import (keeps `import app` fast and side-effect free).
# We'll preload only when running the server (see __main__).


# ── Allowed File Extensions ────────────────────────────────────────────────────

ALLOWED_AUDIO = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".mp4", ".webm", ".aac", ".wma", ".opus"}

def allowed_file(filename: str) -> bool:
    return Path(filename).suffix.lower() in ALLOWED_AUDIO


# ── Routes ──────────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html", model_sizes=MODEL_SIZES, current_model=current_model_name)


@app.route("/health")
def health():
    return jsonify({"status": "ok", "model": current_model_name})


# ── File Transcription ──────────────────────────────────────────────────────────

@app.route("/transcribe", methods=["POST"])
def transcribe_file():
    """Transcribe an uploaded audio/video file."""
    if "file" not in request.files:
        return jsonify({"error": "No file provided"}), 400

    file = request.files["file"]
    model_name = request.form.get("model", current_model_name)
    language = request.form.get("language", None) or None  # None = auto-detect
    task = request.form.get("task", "transcribe")           # transcribe | translate

    if file.filename == "":
        return jsonify({"error": "No file selected"}), 400

    if not allowed_file(file.filename):
        return jsonify({"error": "Unsupported file type"}), 400

    # Save upload
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_name = f"{timestamp}_{secure_filename(file.filename)}"
    upload_path = os.path.join(app.config["UPLOAD_FOLDER"], safe_name)
    file.save(upload_path)

    try:
        start_time = time.time()
        model = get_model(model_name)

        options = {"task": task}
        if language:
            options["language"] = language

        result = model.transcribe(upload_path, **options)
        elapsed = round(time.time() - start_time, 2)

        # Build per-segment output
        segments = [
            {
                "id": seg["id"],
                "start": round(seg["start"], 2),
                "end": round(seg["end"], 2),
                "text": seg["text"].strip(),
            }
            for seg in result.get("segments", [])
        ]

        # Save full transcript to disk
        out_filename = f"{timestamp}_transcript.txt"
        out_path = os.path.join(app.config["OUTPUT_FOLDER"], out_filename)
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(result["text"])

        return jsonify({
            "success": True,
            "text": result["text"].strip(),
            "language": result.get("language", "unknown"),
            "segments": segments,
            "duration": elapsed,
            "model": model_name,
            "output_file": out_filename,
        })

    except Exception as exc:
        return jsonify({"error": str(exc)}), 500

    finally:
        # Clean up uploaded file to save space
        try:
            os.remove(upload_path)
        except OSError:
            pass


# ── Model Switch ────────────────────────────────────────────────────────────────

@app.route("/switch_model", methods=["POST"])
def switch_model():
    """Switch the active Whisper model."""
    global current_model_name
    data = request.get_json(silent=True) or {}
    model_name = data.get("model")

    if model_name not in MODEL_SIZES:
        return jsonify({"error": "Invalid model name"}), 400

    current_model_name = model_name

    # Load in background so the response is instant
    def _load():
        get_model(model_name)
        socketio.emit("model_ready", {"model": model_name})

    threading.Thread(target=_load, daemon=True).start()
    return jsonify({"success": True, "model": model_name, "status": "loading"})


# ── Download Transcript ─────────────────────────────────────────────────────────

@app.route("/download/<filename>")
def download_transcript(filename):
    return send_from_directory(app.config["OUTPUT_FOLDER"], filename, as_attachment=True)


# ── WebSocket: Live Transcription ───────────────────────────────────────────────

# Each client gets its own audio buffer keyed by socket ID
live_buffers: dict[str, list] = {}


@socketio.on("connect")
def on_connect():
    live_buffers[request.sid] = []
    emit("connected", {"sid": request.sid})


@socketio.on("disconnect")
def on_disconnect():
    live_buffers.pop(request.sid, None)


@socketio.on("audio_chunk")
def on_audio_chunk(data):
    """
    Receive a raw PCM chunk from the browser (Float32, 16 kHz, mono).
    data = { "audio": [...float32 samples...], "model": "base" }
    """
    sid = request.sid
    samples = data.get("audio", [])
    model_name = data.get("model", current_model_name)

    if not samples:
        return

    # Accumulate audio in the client's buffer
    live_buffers.setdefault(sid, []).extend(samples)

    # Transcribe every ~2 seconds worth of audio (2 * 16000 = 32000 samples)
    CHUNK_SAMPLES = 32_000
    if len(live_buffers[sid]) >= CHUNK_SAMPLES:
        chunk = np.array(live_buffers[sid][:CHUNK_SAMPLES], dtype=np.float32)
        live_buffers[sid] = live_buffers[sid][CHUNK_SAMPLES:]

        def _transcribe_chunk(audio_chunk, client_sid, mdl_name):
            try:
                # Write to a temp WAV file (Whisper needs a file path or ndarray)
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                    tmp_path = tmp.name

                with wave.open(tmp_path, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)          # 16-bit
                    wf.setframerate(16000)
                    pcm = (audio_chunk * 32767).astype(np.int16)
                    wf.writeframes(pcm.tobytes())

                model = get_model(mdl_name)
                result = model.transcribe(tmp_path, language=None)
                text = result["text"].strip()

                if text:
                    socketio.emit(
                        "live_transcript",
                        {"text": text, "timestamp": time.time()},
                        to=client_sid,
                    )
            except Exception as exc:
                socketio.emit("live_error", {"error": str(exc)}, to=client_sid)
            finally:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

        threading.Thread(
            target=_transcribe_chunk,
            args=(chunk, sid, model_name),
            daemon=True,
        ).start()


@socketio.on("stop_live")
def on_stop_live():
    """Flush remaining audio when the user stops recording."""
    sid = request.sid
    remaining = live_buffers.get(sid, [])
    if len(remaining) > 1600:  # at least 0.1 s
        chunk = np.array(remaining, dtype=np.float32)
        live_buffers[sid] = []

        def _flush(audio_chunk, client_sid):
            try:
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                    tmp_path = tmp.name
                with wave.open(tmp_path, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(16000)
                    pcm = (audio_chunk * 32767).astype(np.int16)
                    wf.writeframes(pcm.tobytes())

                model = get_model(current_model_name)
                result = model.transcribe(tmp_path)
                text = result["text"].strip()
                if text:
                    socketio.emit("live_transcript", {"text": text, "final": True}, to=client_sid)
            except Exception:
                pass
            finally:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

        threading.Thread(target=_flush, args=(chunk, sid), daemon=True).start()

    live_buffers[sid] = []
    emit("live_stopped", {})


# ── Entry Point ─────────────────────────────────────────────────────────────────

# app.py ka last line
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    threading.Thread(target=preload_default, daemon=True).start()
    # On Windows, Flask's watchdog reloader can incorrectly restart the app when
    # third-party packages emit warnings / touch files, causing connection resets.
    socketio.run(app, host="0.0.0.0", port=port, debug=True, use_reloader=False)  # debug=True karo