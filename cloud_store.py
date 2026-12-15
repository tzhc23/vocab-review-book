"""Supabase REST persistence for a single personal application state row.

The app keeps using SQLite for fast local queries, while this module mirrors a
snapshot to Supabase after each mutation and restores it when an ephemeral
container (for example a Render free instance) starts again.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any


class CloudStoreError(RuntimeError):
    pass


class SupabaseStateStore:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        state_id: str = "vocab_review_book_v1",
        table: str = "vocab_cloud_state",
        timeout: float = 15.0,
    ):
        self.base_url = str(base_url).strip().rstrip("/")
        self.api_key = str(api_key).strip()
        self.state_id = str(state_id).strip() or "vocab_review_book_v1"
        self.table = str(table).strip()
        self.timeout = timeout
        if not self.base_url.startswith(("http://", "https://")):
            raise ValueError("SUPABASE_URL 格式无效")
        if not self.api_key:
            raise ValueError("SUPABASE_ANON_KEY 不能为空")
        if not self.table or not all(ch.isalnum() or ch == "_" for ch in self.table):
            raise ValueError("云端状态表名无效")

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "apikey": self.api_key,
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "User-Agent": "VocabReviewBook/1.0",
        }
        if extra:
            headers.update(extra)
        return headers

    def _endpoint(self, query: dict[str, str] | None = None) -> str:
        url = f"{self.base_url}/rest/v1/{self.table}"
        if query:
            url += "?" + urllib.parse.urlencode(query)
        return url

    @staticmethod
    def _error_message(exc: urllib.error.HTTPError, raw: bytes) -> str:
        try:
            payload = json.loads(raw.decode("utf-8"))
            message = str(payload.get("message") or payload.get("hint") or payload)
            code = str(payload.get("code") or "")
        except Exception:
            message = raw.decode("utf-8", errors="replace")[:500]
            code = ""
        if code == "PGRST205":
            return "Supabase 中还没有 vocab_cloud_state 表，请先在 SQL Editor 运行 supabase-setup.sql"
        return f"Supabase HTTP {exc.code}: {message}"

    def load(self) -> dict[str, Any] | None:
        query = {
            "id": f"eq.{self.state_id}",
            "select": "payload,updated_at",
            "limit": "1",
        }
        request = urllib.request.Request(self._endpoint(query), headers=self._headers())
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                rows = json.loads(response.read(10_000_000).decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise CloudStoreError(self._error_message(exc, exc.read())) from exc
        except Exception as exc:
            raise CloudStoreError(f"无法连接 Supabase：{type(exc).__name__}: {exc}") from exc
        if isinstance(rows, list) and rows:
            payload = rows[0].get("payload")
            if isinstance(payload, dict) and payload:
                return payload
        return None

    def save(self, state: dict[str, Any]) -> None:
        payload = {
            "id": self.state_id,
            "payload": state,
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        request = urllib.request.Request(
            self._endpoint({"on_conflict": "id"}),
            data=json.dumps([payload], ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers=self._headers(
                {
                    "Content-Type": "application/json",
                    "Prefer": "resolution=merge-duplicates,return=minimal",
                }
            ),
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                if response.status not in (200, 201, 204):
                    raise CloudStoreError(f"Supabase 保存失败，HTTP {response.status}")
                response.read()
        except urllib.error.HTTPError as exc:
            raise CloudStoreError(self._error_message(exc, exc.read())) from exc
        except CloudStoreError:
            raise
        except Exception as exc:
            raise CloudStoreError(f"无法连接 Supabase：{type(exc).__name__}: {exc}") from exc

    def check(self) -> bool:
        self.load()
        return True
