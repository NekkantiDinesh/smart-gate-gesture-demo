# Smart Gate Access Controller (Phase 1: Webcam Gesture Prototype)

A Phase 1 prototype for an automated gate access-control system. It uses a live webcam feed and MediaPipe HandLandmarker in the browser to recognize hand gestures, verifies them against a local SQLite database via a Python HTTP API, and animates a smart boom-barrier gate in real time.

## Features

- **Live Webcam Hand Tracking**: Browser-based MediaPipe `HandLandmarker` with 21-point skeleton overlay.
- **Hold-to-Confirm Guard**: Multi-frame smoothing + 0.8s hold progress bar to avoid accidental triggers.
- **SQLite Credential Store**: Toggle which gestures are authorized (`VICTORY`, `OPEN_PALM`, `THUMBS_UP`, `THREE_FINGERS`, `POINTING`, `FIST`) without restarting.
- **Animated Gate UI**: Boom barrier arm, traffic signal lamps, vehicle animation, auto-close countdown (6s), manual overrides, Web Audio chime, and live access logs.
- **Quick Simulation Mode**: Test allow/deny flows with one-click gesture buttons even without a camera.

## Quick Start

```bash
python server.py
```

Then open **http://127.0.0.1:8765** in Chrome or Edge and click **Start Camera**.

## Project Structure

- `server.py` — Zero-dependency Python 3 backend (`http.server` + `sqlite3`) serving static files and REST endpoints (`/api/state`, `/api/verify`, `/api/credentials/toggle`, `/api/gate`, `/api/logs`).
- `static/index.html` — Dashboard layout.
- `static/styles.css` — Dark UI styling and gate/vehicle animations.
- `static/app.js` — Webcam capture, MediaPipe gesture classification, and backend sync.

## Next Phase (Phase 2)

Swap the browser hand-gesture detector for **Automatic Number Plate Recognition (ANPR)** (vehicle + plate detection + OCR + regional regex validation) while keeping the same SQLite database, API, and gate controller.
