"""Vercel Python Serverless Function entry point."""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app  # noqa: E402


os.environ.setdefault("CLOUD_REFRESH_EACH_REQUEST", "1")
os.environ.setdefault("DB_PATH", "/tmp/vocab.db")

_context = app.build_app_context(
    db_path=os.environ.get("DB_PATH") or "/tmp/vocab.db",
    password=os.environ.get("APP_PASSWORD", ""),
    static_dir=app.STATIC_DIR,
)

# Vercel's Python runtime invokes the exported BaseHTTPRequestHandler subclass.
handler = app.make_handler(_context)
