# Whisper STT — Speech to Text Studio

A production-ready, browser-based Speech-to-Text application powered by **OpenAI Whisper**, built with **Flask** and **Socket.IO**. Features real-time live transcription via WebSocket audio streaming and batch file transcription for audio/video files.

---

## Features

| Feature | Description |
|---|---|
| **File Transcription** | Upload MP3, WAV, FLAC, M4A, MP4, WEBM, OGG, AAC, OPUS files and get a full transcript with per-segment timestamps |
| **Live Recording** | Transcribe your speech in near real-time using chunked WebSocket streaming — no page reload needed |
| **Waveform Visualizer** | Live audio waveform rendered on canvas while recording |
| **Model Selector** | Switch between Whisper models (tiny → large) on the fly — larger = more accurate, slower |
| **Language Detection** | Auto-detect language or force a specific one from 10+ options |
| **Translation Mode** | Translate any non-English audio directly to English text |
| **Segment Timeline** | See each transcript segment with start/end timestamps |
| **Copy & Download** | Copy transcript to clipboard or download as a `.txt` file |
| **Render-Ready** | One `render.yaml` file — just push to GitHub and deploy |

---

## Tech Stack

- **Backend:** Python 3.11, Flask 3.0, Flask-SocketIO 5.3 (eventlet)
- **STT Model:** OpenAI Whisper (runs locally — no API key needed)
- **Audio Processing:** PyAudio, SoundFile, NumPy, Wave
- **Frontend:** Vanilla JS, Socket.IO client, Canvas API
- **Deployment:** Gunicorn + Eventlet, Render.com

---

## Local Development

### 1. Prerequisites

- Python 3.9 or higher
- `ffmpeg` installed and on your PATH

```bash
# Ubuntu / Debian
sudo apt install ffmpeg

# macOS (Homebrew)
brew install ffmpeg

# Windows — download from https://ffmpeg.org/download.html
```

### 2. Clone and install

```bash
git clone <your-repo-url>
cd whisper-stt
pip install -r requirements.txt
```

### 3. Run

```bash
python app.py
```

Open `http://localhost:5000` in your browser.

---

## Project Structure

```
whisper-stt/
│
├── app.py                  # Flask app + Socket.IO handlers + Whisper logic
│
├── templates/
│   └── index.html          # Single-page HTML with two tabs
│
├── static/
│   ├── css/
│   │   └── style.css       # Dark industrial UI — CSS variables, animations
│   └── js/
│       └── main.js         # File upload, live recording, waveform, socket events
│
├── uploads/                # Temp folder for incoming audio files (auto-cleaned)
├── outputs/                # Saved transcript .txt files for download
│
├── requirements.txt        # Python dependencies
├── render.yaml             # Render.com deployment config
└── .gitignore
```

---

## Whisper Models

| Model | Size | VRAM | Relative Speed | Best For |
|-------|------|------|----------------|----------|
| `tiny` | 39 M | ~1 GB | ~32x | Quick demos, low-resource |
| `base` | 74 M | ~1 GB | ~16x | General use (default) |
| `small` | 244 M | ~2 GB | ~6x | Better accuracy |
| `medium` | 769 M | ~5 GB | ~2x | High accuracy |
| `large` | 1550 M | ~10 GB | 1x | Best accuracy |

The model is downloaded on first use and cached automatically by Whisper.

---

## Deploying to Render

1. Push this project to a GitHub repository.
2. Go to [render.com](https://render.com) → **New** → **Web Service** → connect your repo.
3. Render will auto-detect `render.yaml` and configure everything.
4. Hit **Deploy**. The first deploy will be slow (Whisper downloads the model).

> **Note:** Use at least the **Standard** plan on Render (2 GB RAM). The `tiny` or `base` model works on 2 GB. For `medium` or `large`, upgrade to a plan with 4+ GB RAM.

### Environment Variables

| Key | Default | Notes |
|-----|---------|-------|
| `SECRET_KEY` | auto-generated | Flask session secret — Render generates this automatically |
| `PORT` | `5000` | Render injects this automatically |

---

## How Live Transcription Works

1. The browser requests microphone access via `getUserMedia`.
2. A `ScriptProcessor` node captures raw PCM audio at 16 kHz (mono).
3. Every 4096 samples (~0.25 s) the audio data is sent to the server via Socket.IO as a Float32 array.
4. The server accumulates chunks into a 32,000-sample buffer (~2 seconds of audio).
5. Once the buffer is full, it writes a temporary WAV file and runs `whisper.transcribe()` in a background thread.
6. The transcript text is emitted back to the client and appended to the live feed.
7. When the user stops recording, any remaining audio in the buffer is flushed and transcribed as a final segment.

This design gives a good balance between latency (~2–4 s delay) and accuracy, since Whisper performs best on segments of at least 1–2 seconds.

---

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Serves the web UI |
| `GET` | `/health` | Health check — returns `{"status": "ok"}` |
| `POST` | `/transcribe` | Upload a file for transcription (multipart form) |
| `POST` | `/switch_model` | Switch the active Whisper model (`{"model": "small"}`) |
| `GET` | `/download/<filename>` | Download a saved transcript file |

### WebSocket Events

| Direction | Event | Payload |
|-----------|-------|---------|
| Client → Server | `audio_chunk` | `{ audio: Float32Array, model: string }` |
| Client → Server | `stop_live` | (no payload) — flushes remaining audio |
| Server → Client | `live_transcript` | `{ text: string, timestamp: number }` |
| Server → Client | `live_error` | `{ error: string }` |
| Server → Client | `model_ready` | `{ model: string }` |
| Server → Client | `live_stopped` | (no payload) |

---

## License

MIT — do whatever you want with it.
