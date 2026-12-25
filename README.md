# Smart Gate Access Controller (Phase 1: Webcam Gesture Prototype)

A local-first Phase 1 prototype for an automated gate access-control system. It uses a live webcam feed and MediaPipe `HandLandmarker` in the browser to recognize hand gestures, verifies them against a local SQLite database via a zero-dependency Python HTTP API, and animates a smart boom-barrier gate in real time.

## Privacy & Local-Only Design

- **Webcam video stays on your device:** Hand-landmark detection runs inside your browser; no camera frames or images are uploaded or saved to disk.
- **Local database & server:** Binds to `127.0.0.1` only. Your SQLite database (`gate_demo.db`) is created automatically on first run on your own machine and is excluded from Git.
- **No third-party accounts or API keys required:** Only standard browser access to the MediaPipe WebAssembly/model CDN (`jsdelivr` / `storage.googleapis.com`) is used when starting the camera.

## Requirements

- **Python 3.10+** (standard library only — no `pip install` needed)
- A modern browser (**Chrome** or **Edge** recommended) with webcam permission (or use the built-in simulation buttons without a camera)

## Quick Start

```bash
git clone https://github.com/NekkantiDinesh/smart-gate-gesture-demo.git
cd smart-gate-gesture-demo
python server.py
```

*(On macOS/Linux, use `python3 server.py`. To use a custom port: `PORT=9000 python server.py`.)*

Then open **http://127.0.0.1:8765** in your browser and click **Start Camera**.

## Features

- **Live Webcam Hand Tracking:** Browser-based MediaPipe `HandLandmarker` with 21-point skeleton overlay.
- **Hold-to-Confirm Guard:** Multi-frame smoothing + 0.8s hold progress bar to avoid accidental triggers.
- **SQLite Credential Store:** Toggle which gestures are authorized (`VICTORY`, `OPEN_PALM`, `THUMBS_UP`, `THREE_FINGERS`, `POINTING`, `FIST`) live from the UI.
- **Animated Gate UI:** Boom barrier arm, traffic signal lamps, vehicle animation, auto-close countdown (6s), manual overrides, Web Audio chime, and live access logs.
- **Quick Simulation Mode:** Test allow/deny flows with one-click gesture buttons even without a camera.

## Project Structure

- `server.py` — Zero-dependency Python 3 backend (`http.server` + `sqlite3`) serving static files and REST endpoints (`/api/state`, `/api/verify`, `/api/credentials/toggle`, `/api/gate`, `/api/logs`).
- `static/index.html` — Dashboard layout.
- `static/styles.css` — Dark UI styling and gate/vehicle animations.
- `static/app.js` — Webcam capture, MediaPipe gesture classification, and backend sync.

## Next Phase (Phase 2)

Swap the browser hand-gesture detector for **Automatic Number Plate Recognition (ANPR)** (vehicle + plate detection + OCR + regional regex validation) while keeping the same SQLite database, API, and gate controller.
