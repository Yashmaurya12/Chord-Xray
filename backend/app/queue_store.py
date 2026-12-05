"""Tiny durable local job broker backed by SQLite; no separate service required."""
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path


_initialized = set()
_init_lock = threading.Lock()


def initialize(path: Path):
    key = str(path)
    with _init_lock:
        if key in _initialized:
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(key, timeout=30)
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE IF NOT EXISTS analysis_queue ("
                           "job_id TEXT PRIMARY KEY, created_at REAL NOT NULL, status TEXT NOT NULL)")
        connection.commit()
        connection.close()
        _initialized.add(key)


@contextmanager
def _connect(path):
    initialize(path)
    connection = sqlite3.connect(str(path), timeout=30)
    connection.execute("PRAGMA busy_timeout=30000")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def enqueue(path: Path, job_id: str, *, reset=False):
    with _connect(path) as db:
        if reset:
            db.execute("INSERT INTO analysis_queue(job_id, created_at, status) VALUES (?, ?, 'queued') "
                       "ON CONFLICT(job_id) DO UPDATE SET status='queued'", (job_id, time.time()))
        else:
            db.execute("INSERT OR IGNORE INTO analysis_queue(job_id, created_at, status) VALUES (?, ?, 'queued')",
                       (job_id, time.time()))


def claim(path: Path):
    with _connect(path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT job_id FROM analysis_queue WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
        if row:
            db.execute("UPDATE analysis_queue SET status='processing' WHERE job_id=?", (row[0],))
        return row[0] if row else None


def set_status(path: Path, job_id: str, status: str):
    with _connect(path) as db:
        db.execute("UPDATE analysis_queue SET status=? WHERE job_id=?", (status, job_id))
