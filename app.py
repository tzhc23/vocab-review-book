#!/usr/bin/env python3
"""HTTP server for 词笺 · 单词复习册.

Zero third-party dependencies: Python standard library + SQLite.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.parse
from collections import defaultdict, deque
from datetime import date
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

import database
import dictionary
import essay_grader
from cloud_store import SupabaseStateStore
from database import Database, utc_now, validate_date


BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
APP_VERSION = "1.2.0"
COOKIE_NAME = "vocab_session"
SESSION_MAX_AGE = 30 * 24 * 60 * 60
MAX_BODY_BYTES = 1_000_000
MAX_BATCH_WORDS = 100

STATIC_ROUTES = {
    "/": ("index.html", "text/html; charset=utf-8", "no-cache"),
    "/index.html": ("index.html", "text/html; charset=utf-8", "no-cache"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8", "no-cache"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8", "no-cache"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml", "public, max-age=86400"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json", "public, max-age=86400"),
}

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; media-src 'self' https:; connect-src 'self'; "
        "font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    ),
}


class ApiError(Exception):
    def __init__(self, status: int, message: str, code: str = "error"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


class AppContext:
    def __init__(
        self,
        *,
        db: Database,
        password: str,
        secret: str,
        static_dir: Path,
        cloud_store: SupabaseStateStore | None = None,
        cloud_refresh_each_request: bool = False,
        login_limit: int = 10,
        login_window: int = 300,
    ):
        self.db = db
        self.password = password
        self.auth_required = bool(password)
        self.secret = secret
        self.static_dir = static_dir
        self.cloud_store = cloud_store
        self.cloud_refresh_each_request = cloud_refresh_each_request
        self.cloud_last_error = ""
        self.login_limit = login_limit
        self.login_window = login_window
        self._login_attempts: dict[str, deque[float]] = defaultdict(deque)
        self._login_lock = threading.Lock()
        self._cloud_lock = threading.Lock()

    def refresh_cloud(self) -> bool:
        if not self.cloud_store:
            return True
        with self._cloud_lock:
            try:
                state = self.cloud_store.load()
                if state:
                    self.db.import_cloud_state(state)
                self.cloud_last_error = ""
                return True
            except Exception as exc:
                self.cloud_last_error = str(exc)
                print(f"[cloud-refresh] {exc}", file=sys.stderr)
                return False

    def sync_cloud(self) -> bool:
        if not self.cloud_store:
            return True
        with self._cloud_lock:
            try:
                self.cloud_store.save(self.db.export_cloud_state())
                self.cloud_last_error = ""
                return True
            except Exception as exc:
                self.cloud_last_error = str(exc)
                print(f"[cloud-sync] {exc}", file=sys.stderr)
                return False

    def cloud_status(self) -> dict[str, Any]:
        return {
            "enabled": bool(self.cloud_store),
            "lastError": self.cloud_last_error or None,
        }

    def make_session(self) -> str:
        expires = int(time.time()) + SESSION_MAX_AGE
        payload = f"v1:{expires}"
        signature = hmac.new(self.secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{expires}.{signature}"

    def verify_session(self, token: str | None) -> bool:
        if not self.auth_required:
            return True
        if not token or "." not in token:
            return False
        expires_text, signature = token.split(".", 1)
        try:
            expires = int(expires_text)
        except ValueError:
            return False
        if expires < int(time.time()):
            return False
        payload = f"v1:{expires}"
        expected = hmac.new(self.secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).hexdigest()
        return hmac.compare_digest(signature, expected)

    def check_password(self, candidate: str) -> bool:
        if not self.auth_required:
            return True
        return hmac.compare_digest(str(candidate).encode("utf-8"), self.password.encode("utf-8"))

    def login_allowed(self, client_key: str) -> bool:
        now = time.time()
        with self._login_lock:
            attempts = self._login_attempts[client_key]
            while attempts and now - attempts[0] > self.login_window:
                attempts.popleft()
            return len(attempts) < self.login_limit

    def record_login_failure(self, client_key: str) -> None:
        with self._login_lock:
            self._login_attempts[client_key].append(time.time())

    def clear_login_failures(self, client_key: str) -> None:
        with self._login_lock:
            self._login_attempts.pop(client_key, None)


class VocabHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _split_raw_words(text: str) -> tuple[list[tuple[str, str]], list[str]]:
    chunks = re.split(r"[,，;；\r\n]+", str(text or ""))
    valid: list[tuple[str, str]] = []
    invalid: list[str] = []
    seen: set[str] = set()
    for chunk in chunks:
        raw = chunk.strip()
        if not raw:
            continue
        display = dictionary.clean_display_word(raw)
        normalized = dictionary.normalize_word(display)
        if not normalized:
            if len(invalid) < 10:
                invalid.append(raw[:40])
            continue
        if normalized in seen:
            continue
        seen.add(normalized)
        valid.append((display, normalized))
    return valid, invalid


def _as_bool(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return str(value).strip().lower() not in {"0", "false", "no", "off", ""}


def make_handler(ctx: AppContext) -> type[BaseHTTPRequestHandler]:
    class VocabRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "VocabReviewBook"
        sys_version = ""

        # ------------------------------------------------------------------
        # Response helpers
        # ------------------------------------------------------------------
        def _client_ip(self) -> str:
            forwarded = self.headers.get("X-Forwarded-For", "")
            if forwarded:
                return forwarded.split(",", 1)[0].strip()
            return self.client_address[0] if self.client_address else "unknown"

        def _is_https(self) -> bool:
            return self.headers.get("X-Forwarded-Proto", "").lower() == "https" or os.environ.get("COOKIE_SECURE") == "1"

        def _send_bytes(
            self,
            status: int,
            body: bytes,
            content_type: str,
            *,
            cache_control: str = "no-store",
            extra_headers: list[tuple[str, str]] | None = None,
            head_only: bool = False,
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            for key, value in SECURITY_HEADERS.items():
                self.send_header(key, value)
            if status >= 400:
                self.send_header("Connection", "close")
                self.close_connection = True
            if self._is_https():
                self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
            if extra_headers:
                for key, value in extra_headers:
                    self.send_header(key, value)
            self.end_headers()
            if not head_only:
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def _send_json(
            self,
            status: int,
            payload: Any,
            *,
            extra_headers: list[tuple[str, str]] | None = None,
            head_only: bool = False,
        ) -> None:
            body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self._send_bytes(
                status,
                body,
                "application/json; charset=utf-8",
                extra_headers=extra_headers,
                head_only=head_only,
            )

        def _send_error_json(self, status: int, message: str, code: str = "error") -> None:
            self._send_json(status, {"error": message, "code": code})

        # ------------------------------------------------------------------
        # Request helpers
        # ------------------------------------------------------------------
        def _parsed_path(self) -> tuple[str, dict[str, list[str]]]:
            parsed = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(parsed.path)
            return path, urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        def _query(self, query: dict[str, list[str]], key: str, default: str = "") -> str:
            values = query.get(key)
            return values[0] if values else default

        def _read_json(self) -> dict[str, Any]:
            content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                raise ApiError(415, "请求必须使用 application/json", "unsupported_media_type")
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "")
            if origin and host:
                origin_netloc = urllib.parse.urlsplit(origin).netloc.lower()
                if origin_netloc != host.lower():
                    raise ApiError(403, "跨站请求已被拒绝", "forbidden_origin")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError as exc:
                raise ApiError(400, "请求长度无效") from exc
            if length < 0 or length > MAX_BODY_BYTES:
                raise ApiError(413, "请求内容过大", "payload_too_large")
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ApiError(400, "请求内容不是有效的 JSON") from exc
            if not isinstance(data, dict):
                raise ApiError(400, "请求内容格式错误")
            return data

        def _authenticated(self) -> bool:
            if not ctx.auth_required:
                return True
            cookie_header = self.headers.get("Cookie", "")
            if not cookie_header:
                return False
            cookie = SimpleCookie()
            try:
                cookie.load(cookie_header)
            except Exception:
                return False
            morsel = cookie.get(COOKIE_NAME)
            return ctx.verify_session(morsel.value if morsel else None)

        def _require_auth(self) -> None:
            if not self._authenticated():
                raise ApiError(401, "请先输入访问密码", "unauthorized")

        def _cookie_header(self, value: str, max_age: int) -> str:
            parts = [
                f"{COOKIE_NAME}={value}",
                "Path=/",
                "HttpOnly",
                "SameSite=Lax",
                f"Max-Age={max_age}",
            ]
            if self._is_https():
                parts.append("Secure")
            return "; ".join(parts)

        # ------------------------------------------------------------------
        # Routing
        # ------------------------------------------------------------------
        def do_GET(self) -> None:
            self._dispatch(lambda: self._handle_get())

        def do_HEAD(self) -> None:
            self._dispatch(lambda: self._handle_get(head_only=True))

        def do_POST(self) -> None:
            self._dispatch(lambda: self._handle_post())

        def do_PATCH(self) -> None:
            self._dispatch(lambda: self._handle_patch())

        def do_PUT(self) -> None:
            self._dispatch(lambda: self._handle_put())

        def do_DELETE(self) -> None:
            self._dispatch(lambda: self._handle_delete())

        def do_OPTIONS(self) -> None:
            self._send_bytes(204, b"", "text/plain", extra_headers=[("Allow", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")])

        def _dispatch(self, action: Callable[[], None]) -> None:
            try:
                if ctx.cloud_refresh_each_request:
                    raw_path = urllib.parse.urlsplit(self.path).path
                    if raw_path.startswith("/api/") and raw_path not in {
                        "/api/health", "/api/auth/status", "/api/auth/login", "/api/auth/logout"
                    }:
                        ctx.refresh_cloud()
                action()
            except ApiError as exc:
                self._send_error_json(exc.status, exc.message, exc.code)
            except ValueError as exc:
                self._send_error_json(400, str(exc), "invalid_input")
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:  # pragma: no cover - last-resort safety net
                print(f"[error] {type(exc).__name__}: {exc}", file=sys.stderr)
                try:
                    self._send_error_json(500, "服务器暂时无法处理请求，请稍后重试", "internal_error")
                except Exception:
                    pass

        def _handle_get(self, *, head_only: bool = False) -> None:
            path, query = self._parsed_path()

            if path in STATIC_ROUTES:
                self._serve_static(path, head_only=head_only)
                return

            if path == "/api/health":
                healthy = ctx.db.health()
                self._send_json(
                    200 if healthy else 503,
                    {
                        "status": "ok" if healthy else "error",
                        "version": APP_VERSION,
                        "authRequired": ctx.auth_required,
                        "storage": "supabase" if ctx.cloud_store else "sqlite",
                        "cloudSync": ctx.cloud_status(),
                        "time": utc_now(),
                    },
                    head_only=head_only,
                )
                return

            if path == "/api/auth/status":
                self._send_json(
                    200,
                    {"authRequired": ctx.auth_required, "authenticated": self._authenticated()},
                    head_only=head_only,
                )
                return

            if not path.startswith("/api/"):
                raise ApiError(404, "页面不存在", "not_found")

            self._require_auth()

            if path == "/api/stats":
                today = self._query(query, "today") or date.today().isoformat()
                stats = ctx.db.stats(validate_date(today, "今日日期"))
                self._send_json(200, stats, head_only=head_only)
                return

            if path == "/api/words":
                today = self._query(query, "today") or date.today().isoformat()
                status = self._query(query, "status", "all")
                if status not in {"all", "due", "new", "learning", "mastered"}:
                    raise ValueError("筛选状态无效")
                sort = self._query(query, "sort", "newest")
                if sort not in {"newest", "oldest", "alpha", "due"}:
                    raise ValueError("排序方式无效")
                entry_date = self._query(query, "date") or None
                try:
                    limit = int(self._query(query, "limit", "600"))
                except ValueError as exc:
                    raise ValueError("limit 参数无效") from exc
                words = ctx.db.list_words(
                    today=validate_date(today),
                    entry_date=entry_date,
                    query=self._query(query, "q"),
                    status=status,
                    sort=sort,
                    limit=limit,
                )
                self._send_json(200, {"words": words, "count": len(words)}, head_only=head_only)
                return

            word_match = re.fullmatch(r"/api/words/(\d+)", path)
            if word_match:
                today = self._query(query, "today") or date.today().isoformat()
                word = ctx.db.get_word(int(word_match.group(1)), validate_date(today))
                if not word:
                    raise ApiError(404, "这个单词不存在", "word_not_found")
                self._send_json(200, word, head_only=head_only)
                return

            if path == "/api/essays/export.csv":
                today = self._query(query, "today") or date.today().isoformat()
                csv_text = ctx.db.export_essays_csv()
                headers = [("Content-Disposition", f'attachment; filename="essays-{validate_date(today)}.csv"')]
                self._send_bytes(
                    200,
                    csv_text.encode("utf-8"),
                    "text/csv; charset=utf-8",
                    extra_headers=headers,
                    head_only=head_only,
                )
                return

            if path == "/api/essays":
                try:
                    limit = int(self._query(query, "limit", "100"))
                except ValueError as exc:
                    raise ValueError("limit 参数无效") from exc
                essays = ctx.db.list_essays(query=self._query(query, "q"), limit=limit)
                self._send_json(200, {"essays": essays, "count": len(essays)}, head_only=head_only)
                return

            if path == "/api/essays/by-date":
                entry_date = validate_date(self._query(query, "date"), "作文日期")
                essay = ctx.db.get_essay_by_date(entry_date)
                self._send_json(200, {"essay": essay}, head_only=head_only)
                return

            essay_match = re.fullmatch(r"/api/essays/(\d+)", path)
            if essay_match:
                essay = ctx.db.get_essay(int(essay_match.group(1)))
                if not essay:
                    raise ApiError(404, "这篇作文不存在", "essay_not_found")
                self._send_json(200, essay, head_only=head_only)
                return

            if path == "/api/review/queue":
                today = self._query(query, "today") or date.today().isoformat()
                mode = self._query(query, "mode", "due")
                if mode not in {"due", "all"}:
                    raise ValueError("复习模式无效")
                try:
                    limit = int(self._query(query, "limit", "30"))
                except ValueError as exc:
                    raise ValueError("limit 参数无效") from exc
                words = ctx.db.review_queue(validate_date(today), limit=limit, mode=mode)
                self._send_json(200, {"words": words, "count": len(words)}, head_only=head_only)
                return

            if path == "/api/export.csv":
                today = self._query(query, "today") or date.today().isoformat()
                csv_text = ctx.db.export_csv()
                headers = [("Content-Disposition", f'attachment; filename="vocab-review-{validate_date(today)}.csv"')]
                self._send_bytes(
                    200,
                    csv_text.encode("utf-8"),
                    "text/csv; charset=utf-8",
                    extra_headers=headers,
                    head_only=head_only,
                )
                return

            if path == "/api/export.json":
                today = self._query(query, "today") or date.today().isoformat()
                payload = ctx.db.export_json()
                body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
                headers = [("Content-Disposition", f'attachment; filename="vocab-backup-{validate_date(today)}.json"')]
                self._send_bytes(
                    200,
                    body,
                    "application/json; charset=utf-8",
                    extra_headers=headers,
                    head_only=head_only,
                )
                return

            raise ApiError(404, "接口不存在", "not_found")

        def _handle_post(self) -> None:
            path, query = self._parsed_path()
            if path == "/api/auth/login":
                self._login()
                return
            if path == "/api/auth/logout":
                self._logout()
                return

            self._require_auth()

            if path == "/api/words":
                body = self._read_json()
                raw_text = str(body.get("text") or "")
                entries, invalid = _split_raw_words(raw_text)
                if not entries:
                    raise ApiError(400, "没有识别到有效的英文单词。请输入英文单词或短语，每行一个。", "no_valid_words")
                if len(entries) > MAX_BATCH_WORDS:
                    raise ApiError(400, f"一次最多录入 {MAX_BATCH_WORDS} 个单词", "batch_too_large")
                entry_date = body.get("entryDate") or body.get("date") or date.today().isoformat()
                today = body.get("today") or date.today().isoformat()
                added, duplicates = ctx.db.add_words(entries, validate_date(entry_date, "录入日期"))
                # Re-serialize with the browser's local "today" so due flags are consistent.
                added = ctx.db.get_words_by_ids([w["id"] for w in added], validate_date(today, "今日日期"))
                if added:
                    ctx.sync_cloud()
                self._send_json(
                    201,
                    {
                        "words": added,
                        "duplicates": duplicates,
                        "addedCount": len(added),
                        "duplicateCount": len(duplicates),
                        "invalid": invalid,
                    },
                )
                return

            if path == "/api/essays":
                body = self._read_json()
                entry_date = validate_date(body.get("entryDate") or body.get("date") or date.today().isoformat(), "作文日期")
                title = re.sub(r"\s+", " ", str(body.get("title") or "")).strip()
                content = re.sub(r"\r\n?", "\n", str(body.get("content") or "")).strip()
                online = _as_bool(body.get("online", True))
                grade = essay_grader.grade_essay(title, content, online=online)
                essay, created = ctx.db.save_essay(entry_date, title, content, grade)
                ctx.sync_cloud()
                essay["updatedExisting"] = not created
                self._send_json(201 if created else 200, essay)
                return

            lookup_match = re.fullmatch(r"/api/words/(\d+)/lookup", path)
            if lookup_match:
                self._read_json()
                word_id = int(lookup_match.group(1))
                existing = ctx.db.get_word(word_id)
                if not existing:
                    raise ApiError(404, "这个单词不存在", "word_not_found")
                try:
                    fetched = dictionary.fetch_word_data(existing["word"])
                except ValueError as exc:
                    raise ApiError(400, str(exc), "invalid_word") from exc
                updated = ctx.db.save_lookup(word_id, fetched)
                if updated and self._query(query, "today"):
                    client_today = validate_date(self._query(query, "today"), "今日日期")
                    updated["isDue"] = updated["nextReviewAt"] <= client_today
                if updated:
                    ctx.sync_cloud()
                self._send_json(200, updated)
                return

            review_match = re.fullmatch(r"/api/words/(\d+)/review", path)
            if review_match:
                body = self._read_json()
                word_id = int(review_match.group(1))
                rating = str(body.get("rating") or "")
                today = body.get("today") or date.today().isoformat()
                updated = ctx.db.review_word(word_id, rating, validate_date(today, "复习日期"))
                if not updated:
                    raise ApiError(404, "这个单词不存在", "word_not_found")
                ctx.sync_cloud()
                self._send_json(200, updated)
                return

            raise ApiError(404, "接口不存在", "not_found")

        def _handle_patch(self) -> None:
            path, query = self._parsed_path()
            self._require_auth()
            word_match = re.fullmatch(r"/api/words/(\d+)", path)
            if not word_match:
                raise ApiError(404, "接口不存在", "not_found")
            body = self._read_json()
            fields = {key: body[key] for key in ("meaning", "forms_extra", "entry_date", "mastery") if key in body}
            updated = ctx.db.update_word(int(word_match.group(1)), fields)
            if not updated:
                raise ApiError(404, "这个单词不存在", "word_not_found")
            if self._query(query, "today"):
                client_today = validate_date(self._query(query, "today"), "今日日期")
                updated["isDue"] = updated["nextReviewAt"] <= client_today
            ctx.sync_cloud()
            self._send_json(200, updated)

        def _handle_put(self) -> None:
            path, _ = self._parsed_path()
            self._require_auth()
            essay_match = re.fullmatch(r"/api/essays/(\d+)", path)
            if not essay_match:
                raise ApiError(404, "接口不存在", "not_found")
            body = self._read_json()
            essay_id = int(essay_match.group(1))
            if not ctx.db.get_essay(essay_id):
                raise ApiError(404, "这篇作文不存在", "essay_not_found")
            entry_date = validate_date(body.get("entryDate") or body.get("date") or date.today().isoformat(), "作文日期")
            title = re.sub(r"\s+", " ", str(body.get("title") or "")).strip()
            content = re.sub(r"\r\n?", "\n", str(body.get("content") or "")).strip()
            online = _as_bool(body.get("online", True))
            grade = essay_grader.grade_essay(title, content, online=online)
            updated = ctx.db.update_essay(essay_id, entry_date, title, content, grade)
            if not updated:
                raise ApiError(404, "这篇作文不存在", "essay_not_found")
            ctx.sync_cloud()
            updated["updatedExisting"] = True
            self._send_json(200, updated)

        def _handle_delete(self) -> None:
            path, _ = self._parsed_path()
            self._require_auth()
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "")
            if origin and host and urllib.parse.urlsplit(origin).netloc.lower() != host.lower():
                raise ApiError(403, "跨站请求已被拒绝", "forbidden_origin")
            essay_match = re.fullmatch(r"/api/essays/(\d+)", path)
            if essay_match:
                essay_id = int(essay_match.group(1))
                if not ctx.db.delete_essay(essay_id):
                    raise ApiError(404, "这篇作文不存在", "essay_not_found")
                ctx.sync_cloud()
                self._send_json(200, {"deleted": True, "id": essay_id})
                return
            word_match = re.fullmatch(r"/api/words/(\d+)", path)
            if not word_match:
                raise ApiError(404, "接口不存在", "not_found")
            word_id = int(word_match.group(1))
            if not ctx.db.delete_word(word_id):
                raise ApiError(404, "这个单词不存在", "word_not_found")
            ctx.sync_cloud()
            self._send_json(200, {"deleted": True, "id": word_id})

        # ------------------------------------------------------------------
        # Auth and static files
        # ------------------------------------------------------------------
        def _login(self) -> None:
            body = self._read_json()
            if not ctx.auth_required:
                self._send_json(200, {"ok": True, "authRequired": False})
                return
            client_key = self._client_ip()
            if not ctx.login_allowed(client_key):
                raise ApiError(429, "尝试次数过多，请 5 分钟后再试", "rate_limited")
            if not ctx.check_password(str(body.get("password") or "")):
                ctx.record_login_failure(client_key)
                raise ApiError(401, "访问密码不正确", "invalid_password")
            ctx.clear_login_failures(client_key)
            token = ctx.make_session()
            self._send_json(
                200,
                {"ok": True},
                extra_headers=[("Set-Cookie", self._cookie_header(token, SESSION_MAX_AGE))],
            )

        def _logout(self) -> None:
            # Logout is idempotent and deliberately requires no JSON body.
            self._send_json(
                200,
                {"ok": True},
                extra_headers=[("Set-Cookie", self._cookie_header("", 0))],
            )

        def _serve_static(self, route: str, *, head_only: bool = False) -> None:
            filename, content_type, cache = STATIC_ROUTES[route]
            file_path = (ctx.static_dir / filename).resolve()
            try:
                file_path.relative_to(ctx.static_dir.resolve())
            except ValueError as exc:
                raise ApiError(404, "页面不存在", "not_found") from exc
            if not file_path.is_file():
                raise ApiError(404, "页面文件尚未准备好", "not_found")
            self._send_bytes(200, file_path.read_bytes(), content_type, cache_control=cache, head_only=head_only)

        def log_message(self, fmt: str, *args: Any) -> None:
            stamp = time.strftime("%Y-%m-%d %H:%M:%S")
            print(f"[{stamp}] {self.address_string()} {fmt % args}", file=sys.stderr)

    return VocabRequestHandler


def build_app_context(
    *,
    db_path: str | Path | None = None,
    password: str | None = None,
    secret: str | None = None,
    static_dir: str | Path | None = None,
    cloud_store: SupabaseStateStore | None = None,
    supabase_url: str | None = None,
    supabase_key: str | None = None,
    cloud_state_id: str | None = None,
) -> AppContext:
    db_file = Path(db_path) if db_path else BASE_DIR / "data" / "vocab.db"
    app_password = os.environ.get("APP_PASSWORD", "") if password is None else password
    app_password = app_password.strip()
    if secret is None:
        configured_secret = os.environ.get("APP_SECRET", "").strip()
        if configured_secret:
            app_secret = configured_secret
        elif app_password:
            app_secret = hashlib.sha256(f"vocab-review-book::{app_password}".encode("utf-8")).hexdigest()
        else:
            app_secret = secrets.token_hex(32)
    else:
        app_secret = secret
    database = Database(db_file)
    configured_cloud_url = (supabase_url if supabase_url is not None else os.environ.get("SUPABASE_URL", "")).strip()
    configured_cloud_key = (supabase_key if supabase_key is not None else os.environ.get("SUPABASE_ANON_KEY", "")).strip()
    configured_state_id = (cloud_state_id if cloud_state_id is not None else os.environ.get("CLOUD_STATE_ID", "vocab_review_book_v1")).strip()
    if cloud_store is None and configured_cloud_url and configured_cloud_key:
        try:
            cloud_store = SupabaseStateStore(configured_cloud_url, configured_cloud_key, configured_state_id)
        except ValueError as exc:
            print(f"[cloud] Supabase 配置无效，继续使用本地 SQLite：{exc}", file=sys.stderr)
            cloud_store = None
    if cloud_store is not None:
        try:
            cloud_state = cloud_store.load()
            if cloud_state:
                restored = database.import_cloud_state(cloud_state)
                print(
                    f"[cloud] 已从 Supabase 恢复：单词 {restored['words']}、复习 {restored['reviews']}、作文 {restored['essays']}",
                    flush=True,
                )
            else:
                print("[cloud] Supabase 已连接，暂无历史数据", flush=True)
        except Exception as exc:
            print(f"[cloud] 启动恢复失败，先使用本地 SQLite：{exc}", file=sys.stderr)
    refresh_each_request = _as_bool(os.environ.get("CLOUD_REFRESH_EACH_REQUEST", "0"), False)
    return AppContext(
        db=database,
        password=app_password,
        secret=app_secret,
        static_dir=Path(static_dir) if static_dir else STATIC_DIR,
        cloud_store=cloud_store,
        cloud_refresh_each_request=refresh_each_request,
    )


def create_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    *,
    db_path: str | Path | None = None,
    password: str | None = None,
    secret: str | None = None,
    static_dir: str | Path | None = None,
    cloud_store: SupabaseStateStore | None = None,
    supabase_url: str | None = None,
    supabase_key: str | None = None,
    cloud_state_id: str | None = None,
) -> VocabHTTPServer:
    ctx = build_app_context(
        db_path=db_path,
        password=password,
        secret=secret,
        static_dir=static_dir,
        cloud_store=cloud_store,
        supabase_url=supabase_url,
        supabase_key=supabase_key,
        cloud_state_id=cloud_state_id,
    )
    server = VocabHTTPServer((host, int(port)), make_handler(ctx))
    server.app_context = ctx  # type: ignore[attr-defined]
    return server


def main() -> None:
    host = os.environ.get("HOST", "0.0.0.0")
    try:
        port = int(os.environ.get("PORT", "8000"))
    except ValueError:
        print("PORT 必须是整数", file=sys.stderr)
        raise SystemExit(2)
    db_path = os.environ.get("DB_PATH") or str(BASE_DIR / "data" / "vocab.db")
    password = os.environ.get("APP_PASSWORD", "").strip()
    server = create_server(host, port, db_path=db_path, password=password)
    print(f"词笺 · 单词复习册 v{APP_VERSION}")
    print(f"本地访问: http://127.0.0.1:{port}")
    print(f"数据库:   {Path(db_path).resolve()}")
    print("访问保护: " + ("已开启（APP_PASSWORD）" if password else "未开启（本地/演示模式）"))
    print("云端同步: " + ("Supabase 已启用" if getattr(server, "app_context", None) and server.app_context.cloud_store else "未配置（仅本地 SQLite）"))
    if host == "0.0.0.0" and not password:
        print("提示: 绑定到 0.0.0.0 且未设置 APP_PASSWORD，部署到公网前请务必设置 APP_PASSWORD。")
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("\n正在停止服务…")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
