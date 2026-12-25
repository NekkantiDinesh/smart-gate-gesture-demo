"""
Phase 1 Smart Gate Prototype - Backend Server
-------------------------------------------
Serves the webcam gesture recognition + animated smart gate webpage
and manages registered credentials, gate state, and access logs in SQLite.
"""

from datetime import datetime, timezone
import json
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
import os
from pathlib import Path
import sqlite3
import threading
import time
from urllib.parse import urlparse


BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DB_PATH = BASE_DIR / "gate_demo.db"
PORT = int(os.environ.get("PORT", "8765"))
AUTO_CLOSE_SECONDS = 6.0

DEFAULT_CREDENTIALS = [
    ("VICTORY", "Peace Sign (2 Fingers)", "Primary Driver", 1),
    ("OPEN_PALM", "Open Palm (5 Fingers)", "Backup Key", 0),
    ("THUMBS_UP", "Thumbs Up", "VIP Guest", 0),
    ("THREE_FINGERS", "Three Fingers", "Delivery Slot", 0),
    ("POINTING", "Index Finger Up", "Visitor Slot", 0),
    ("FIST", "Closed Fist", "Security Lock", 0),
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


class GateStore:
    """Thread-safe SQLite store and in-memory gate state controller."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._lock = threading.Lock()
        self._gate_state = "CLOSED"
        self._auto_close_at: float | None = None
        self._last_event: dict | None = None
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS authorized_credentials (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    code TEXT UNIQUE NOT NULL,
                    label TEXT NOT NULL,
                    owner_name TEXT NOT NULL,
                    is_authorized INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS access_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    credential_code TEXT NOT NULL,
                    confidence REAL,
                    decision TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            now = utc_now_iso()
            for code, label, owner_name, is_auth in DEFAULT_CREDENTIALS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO authorized_credentials
                        (code, label, owner_name, is_authorized, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (code, label, owner_name, is_auth, now),
                )
            conn.commit()

    def _refresh_auto_close_locked(self, conn: sqlite3.Connection) -> None:
        if (
            self._gate_state == "OPEN"
            and self._auto_close_at is not None
            and time.monotonic() >= self._auto_close_at
        ):
            self._gate_state = "CLOSED"
            self._auto_close_at = None
            now = utc_now_iso()
            conn.execute(
                """
                INSERT INTO access_logs (credential_code, confidence, decision, reason, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("SYSTEM", None, "AUTO_CLOSE", "Auto-close timer elapsed", now),
            )
            conn.commit()
            self._last_event = {
                "credential_code": "SYSTEM",
                "decision": "AUTO_CLOSE",
                "reason": "Auto-close timer elapsed",
                "timestamp": now,
            }

    def get_snapshot(self) -> dict:
        with self._lock, self._connect() as conn:
            self._refresh_auto_close_locked(conn)
            creds = [
                dict(row)
                for row in conn.execute(
                    "SELECT code, label, owner_name, is_authorized, updated_at "
                    "FROM authorized_credentials ORDER BY id ASC"
                ).fetchall()
            ]
            logs = [
                dict(row)
                for row in conn.execute(
                    "SELECT id, credential_code, confidence, decision, reason, created_at "
                    "FROM access_logs ORDER BY id DESC LIMIT 25"
                ).fetchall()
            ]
            remaining = 0.0
            if self._gate_state == "OPEN" and self._auto_close_at is not None:
                remaining = max(0.0, round(self._auto_close_at - time.monotonic(), 1))

            return {
                "gate_state": self._gate_state,
                "auto_close_remaining_sec": remaining,
                "auto_close_seconds": AUTO_CLOSE_SECONDS,
                "last_event": self._last_event,
                "credentials": creds,
                "logs": logs,
            }

    def verify_credential(self, code: str, confidence: float | None = None) -> dict:
        normalized = code.strip().upper()
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            self._refresh_auto_close_locked(conn)
            row = conn.execute(
                "SELECT code, label, owner_name, is_authorized FROM authorized_credentials WHERE code = ?",
                (normalized,),
            ).fetchone()

            if row is not None and row["is_authorized"] == 1:
                decision = "ALLOWED"
                reason = f"Matched registered gesture: {row['label']} ({row['owner_name']})"
                self._gate_state = "OPEN"
                self._auto_close_at = time.monotonic() + AUTO_CLOSE_SECONDS
            elif row is not None:
                decision = "DENIED"
                reason = f"Gesture '{row['label']}' is not authorized in database"
                if self._gate_state != "OPEN":
                    self._gate_state = "CLOSED"
            else:
                decision = "DENIED"
                reason = f"Unknown gesture '{normalized}' not found in database"
                if self._gate_state != "OPEN":
                    self._gate_state = "CLOSED"

            conn.execute(
                """
                INSERT INTO access_logs (credential_code, confidence, decision, reason, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (normalized, confidence, decision, reason, now),
            )
            conn.commit()

            self._last_event = {
                "credential_code": normalized,
                "confidence": confidence,
                "decision": decision,
                "reason": reason,
                "timestamp": now,
            }

        snapshot = self.get_snapshot()
        snapshot["result"] = self._last_event
        return snapshot

    def toggle_credential(self, code: str, is_authorized: bool, owner_name: str | None = None) -> dict | None:
        normalized = code.strip().upper()
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT code FROM authorized_credentials WHERE code = ?",
                (normalized,),
            ).fetchone()
            if existing is None:
                return None

            if owner_name is not None and owner_name.strip():
                conn.execute(
                    """
                    UPDATE authorized_credentials
                    SET is_authorized = ?, owner_name = ?, updated_at = ?
                    WHERE code = ?
                    """,
                    (1 if is_authorized else 0, owner_name.strip(), now, normalized),
                )
            else:
                conn.execute(
                    """
                    UPDATE authorized_credentials
                    SET is_authorized = ?, updated_at = ?
                    WHERE code = ?
                    """,
                    (1 if is_authorized else 0, now, normalized),
                )
            conn.commit()

        return self.get_snapshot()

    def manual_gate(self, action: str) -> dict | None:
        act = action.strip().upper()
        if act not in {"OPEN", "CLOSE"}:
            return None

        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            if act == "OPEN":
                self._gate_state = "OPEN"
                self._auto_close_at = None
                decision = "MANUAL_OPEN"
                reason = "Gate opened manually from dashboard"
            else:
                self._gate_state = "CLOSED"
                self._auto_close_at = None
                decision = "MANUAL_CLOSE"
                reason = "Gate closed manually from dashboard"

            conn.execute(
                """
                INSERT INTO access_logs (credential_code, confidence, decision, reason, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("OPERATOR", None, decision, reason, now),
            )
            conn.commit()
            self._last_event = {
                "credential_code": "OPERATOR",
                "decision": decision,
                "reason": reason,
                "timestamp": now,
            }

        return self.get_snapshot()

    def clear_logs(self) -> dict:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM access_logs")
            conn.commit()
        return self.get_snapshot()


STORE = GateStore(DB_PATH)


class GateRequestHandler(BaseHTTPRequestHandler):
    server_version = "SmartGateDemo/1.0"

    def log_message(self, fmt: str, *args) -> None:
        # Keep console output clean and readable
        print(f"[{utc_now_iso()}] {self.address_string()} - {fmt % args}")

    def _send_json(self, payload: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict | None:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1_000_000:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def _serve_static(self, rel_path: str) -> None:
        clean_path = rel_path.lstrip("/") or "index.html"
        target = (STATIC_DIR / clean_path).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
            return

        mime_type, _ = mimetypes.guess_type(str(target))
        content_type = mime_type or "application/octet-stream"
        if content_type.startswith("text/") or content_type in {"application/javascript", "application/json"}:
            content_type = f"{content_type}; charset=utf-8"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            self._send_json(STORE.get_snapshot())
            return
        if parsed.path in {"/", "/index.html"}:
            self._serve_static("index.html")
            return
        self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        body = self._read_json_body()
        if body is None:
            self._send_json({"error": "Invalid JSON body"}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/api/verify":
            code = body.get("code")
            if not isinstance(code, str) or not code.strip():
                self._send_json({"error": "Missing 'code' string"}, HTTPStatus.BAD_REQUEST)
                return
            confidence = body.get("confidence")
            if confidence is not None:
                try:
                    confidence = round(float(confidence), 3)
                except (TypeError, ValueError):
                    confidence = None
            self._send_json(STORE.verify_credential(code, confidence))
            return

        if parsed.path == "/api/credentials/toggle":
            code = body.get("code")
            is_auth = body.get("is_authorized")
            owner = body.get("owner_name")
            if not isinstance(code, str) or not isinstance(is_auth, bool):
                self._send_json(
                    {"error": "Expected 'code' (str) and 'is_authorized' (bool)"},
                    HTTPStatus.BAD_REQUEST,
                )
                return
            snapshot = STORE.toggle_credential(code, is_auth, owner if isinstance(owner, str) else None)
            if snapshot is None:
                self._send_json({"error": "Unknown credential code"}, HTTPStatus.NOT_FOUND)
                return
            self._send_json(snapshot)
            return

        if parsed.path == "/api/gate":
            action = body.get("action")
            if not isinstance(action, str):
                self._send_json({"error": "Missing 'action' ('OPEN' or 'CLOSE')"}, HTTPStatus.BAD_REQUEST)
                return
            snapshot = STORE.manual_gate(action)
            if snapshot is None:
                self._send_json({"error": "Invalid action; use 'OPEN' or 'CLOSE'"}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(snapshot)
            return

        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/logs":
            self._send_json(STORE.clear_logs())
            return
        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", PORT), GateRequestHandler)
    print(f"Smart Gate Prototype running at http://127.0.0.1:{PORT}")
    print(f"SQLite database: {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Smart Gate Prototype...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
