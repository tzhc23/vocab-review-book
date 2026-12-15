"""SQLite persistence and spaced-review rules for the vocabulary book."""

from __future__ import annotations

import csv
import io
import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from dictionary import flatten_form_values


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RATINGS = {"again", "hard", "good", "easy"}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def validate_date(value: Any, field_name: str = "日期") -> str:
    text = str(value or "").strip()
    if not DATE_RE.fullmatch(text):
        raise ValueError(f"{field_name}格式应为 YYYY-MM-DD")
    try:
        date.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"{field_name}不是有效日期") from exc
    return text


def shift_date(day: str, days: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=days)).isoformat()


def _json_object(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}


def _status_for(mastery: int) -> str:
    if mastery >= 3:
        return "mastered"
    if mastery >= 1:
        return "learning"
    return "new"


class Database:
    def __init__(self, path: str | Path):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self.path, timeout=15.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 10000")
        try:
            yield connection
        finally:
            connection.close()

    def _initialize(self) -> None:
        with self._connect() as conn:
            if self.path != ":memory:":
                try:
                    conn.execute("PRAGMA journal_mode = WAL")
                    conn.execute("PRAGMA synchronous = NORMAL")
                except sqlite3.DatabaseError:
                    pass
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS words (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    word TEXT NOT NULL,
                    normalized_word TEXT NOT NULL UNIQUE,
                    entry_date TEXT NOT NULL,
                    meaning TEXT NOT NULL DEFAULT '',
                    phonetic TEXT NOT NULL DEFAULT '',
                    audio_url TEXT NOT NULL DEFAULT '',
                    dictionary_json TEXT NOT NULL DEFAULT '{}',
                    forms_json TEXT NOT NULL DEFAULT '{}',
                    forms_extra TEXT NOT NULL DEFAULT '',
                    mastery INTEGER NOT NULL DEFAULT 0 CHECK (mastery BETWEEN 0 AND 3),
                    review_count INTEGER NOT NULL DEFAULT 0,
                    last_reviewed_at TEXT,
                    next_review_at TEXT NOT NULL,
                    lookup_status TEXT NOT NULL DEFAULT 'pending',
                    looked_up_at TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS reviews (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
                    rating TEXT NOT NULL CHECK (rating IN ('again', 'hard', 'good', 'easy')),
                    reviewed_on TEXT NOT NULL,
                    reviewed_at TEXT NOT NULL,
                    previous_mastery INTEGER NOT NULL,
                    new_mastery INTEGER NOT NULL,
                    next_review_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS essays (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entry_date TEXT NOT NULL UNIQUE,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    word_count INTEGER NOT NULL DEFAULT 0,
                    score REAL NOT NULL DEFAULT 0,
                    score_1065 REAL NOT NULL DEFAULT 0,
                    band_json TEXT NOT NULL DEFAULT '{}',
                    feedback_json TEXT NOT NULL DEFAULT '{}',
                    corrected_text TEXT NOT NULL DEFAULT '',
                    revised_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_words_entry_date ON words(entry_date);
                CREATE INDEX IF NOT EXISTS idx_words_next_review ON words(next_review_at);
                CREATE INDEX IF NOT EXISTS idx_words_mastery ON words(mastery);
                CREATE INDEX IF NOT EXISTS idx_reviews_word ON reviews(word_id);
                CREATE INDEX IF NOT EXISTS idx_reviews_date ON reviews(reviewed_on);
                CREATE INDEX IF NOT EXISTS idx_essays_entry_date ON essays(entry_date);
                """
            )
            conn.commit()

    def _serialize(self, row: sqlite3.Row, today: str | None = None) -> dict[str, Any]:
        today = today or date.today().isoformat()
        dictionary = _json_object(row["dictionary_json"])
        forms = _json_object(row["forms_json"])
        mastery = int(row["mastery"])
        return {
            "id": row["id"],
            "word": row["word"],
            "entryDate": row["entry_date"],
            "meaning": row["meaning"],
            "translation": str(dictionary.get("translation") or ""),
            "phonetic": row["phonetic"],
            "audioUrl": row["audio_url"],
            "dictionary": dictionary,
            "forms": forms,
            "formsExtra": row["forms_extra"],
            "mastery": mastery,
            "status": _status_for(mastery),
            "reviewCount": int(row["review_count"]),
            "lastReviewedAt": row["last_reviewed_at"],
            "nextReviewAt": row["next_review_at"],
            "isDue": row["next_review_at"] <= today,
            "lookupStatus": row["lookup_status"],
            "lookedUpAt": row["looked_up_at"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    def add_words(self, entries: list[tuple[str, str]], entry_date: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Insert new words and report words that already exist in the library."""
        entry_date = validate_date(entry_date)
        now = utc_now()
        added_ids: list[int] = []
        duplicates: list[dict[str, Any]] = []
        with self._connect() as conn:
            with conn:
                for display, normalized in entries:
                    existing = conn.execute(
                        "SELECT id, word, entry_date FROM words WHERE normalized_word = ?",
                        (normalized,),
                    ).fetchone()
                    if existing:
                        duplicates.append(
                            {
                                "id": existing["id"],
                                "word": existing["word"],
                                "entryDate": existing["entry_date"],
                            }
                        )
                        continue
                    cursor = conn.execute(
                        """
                        INSERT INTO words (
                            word, normalized_word, entry_date, next_review_at,
                            created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (display, normalized, entry_date, entry_date, now, now),
                    )
                    added_ids.append(int(cursor.lastrowid))
        return self.get_words_by_ids(added_ids, entry_date), duplicates

    def get_words_by_ids(self, ids: list[int], today: str | None = None) -> list[dict[str, Any]]:
        if not ids:
            return []
        placeholders = ",".join("?" for _ in ids)
        with self._connect() as conn:
            rows = conn.execute(f"SELECT * FROM words WHERE id IN ({placeholders})", ids).fetchall()
        by_id = {row["id"]: row for row in rows}
        return [self._serialize(by_id[word_id], today) for word_id in ids if word_id in by_id]

    def get_word(self, word_id: int, today: str | None = None) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM words WHERE id = ?", (word_id,)).fetchone()
        return self._serialize(row, today) if row else None

    def list_words(
        self,
        *,
        today: str | None = None,
        entry_date: str | None = None,
        query: str = "",
        status: str = "all",
        sort: str = "newest",
        limit: int = 600,
    ) -> list[dict[str, Any]]:
        today = validate_date(today) if today else date.today().isoformat()
        where: list[str] = []
        params: list[Any] = []
        if entry_date:
            where.append("entry_date = ?")
            params.append(validate_date(entry_date))
        if query.strip():
            needle = f"%{query.strip().lower()}%"
            where.append(
                "(LOWER(word) LIKE ? OR LOWER(meaning) LIKE ? OR LOWER(dictionary_json) LIKE ?)"
            )
            params.extend([needle, needle, needle])
        if status == "due":
            where.append("next_review_at <= ?")
            params.append(today)
        elif status == "new":
            where.append("mastery = 0")
        elif status == "learning":
            where.append("mastery IN (1, 2)")
        elif status == "mastered":
            where.append("mastery = 3")

        order_by = {
            "newest": "entry_date DESC, id DESC",
            "oldest": "entry_date ASC, id ASC",
            "alpha": "word COLLATE NOCASE ASC",
            "due": "next_review_at ASC, mastery ASC, id ASC",
        }.get(sort, "entry_date DESC, id DESC")
        limit = max(1, min(int(limit), 1000))
        sql = "SELECT * FROM words"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += f" ORDER BY {order_by} LIMIT ?"
        params.append(limit)
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._serialize(row, today) for row in rows]

    def save_lookup(self, word_id: int, data: dict[str, Any]) -> dict[str, Any] | None:
        """Persist a dictionary refresh without wiping good data on a failed retry."""
        now = utc_now()
        with self._connect() as conn:
            with conn:
                row = conn.execute("SELECT * FROM words WHERE id = ?", (word_id,)).fetchone()
                if not row:
                    return None

                old_dictionary = _json_object(row["dictionary_json"])
                old_forms = _json_object(row["forms_json"])
                new_dictionary = data.get("dictionary") if isinstance(data.get("dictionary"), dict) else {}

                merged_dictionary = dict(old_dictionary)
                for key, value in new_dictionary.items():
                    if isinstance(value, (list, dict)) and not value:
                        continue
                    if isinstance(value, str) and not value.strip():
                        continue
                    if value is not None:
                        merged_dictionary[key] = value

                translation = str(data.get("translation") or old_dictionary.get("translation") or "").strip()
                if translation:
                    merged_dictionary["translation"] = translation

                new_forms = data.get("forms") if isinstance(data.get("forms"), dict) else {}
                forms_to_store = new_forms if new_forms else old_forms
                phonetic = str(data.get("phonetic") or row["phonetic"])
                audio_url = str(data.get("audioUrl") or row["audio_url"])
                meaning = row["meaning"]
                if not meaning.strip() and translation:
                    meaning = translation
                conn.execute(
                    """
                    UPDATE words
                       SET meaning = ?, phonetic = ?, audio_url = ?, dictionary_json = ?,
                           forms_json = ?, lookup_status = ?, looked_up_at = ?, updated_at = ?
                     WHERE id = ?
                    """,
                    (
                        meaning,
                        phonetic,
                        audio_url,
                        json.dumps(merged_dictionary, ensure_ascii=False),
                        json.dumps(forms_to_store, ensure_ascii=False),
                        str(data.get("lookupStatus") or "error"),
                        data.get("lookedUpAt") or now,
                        now,
                        word_id,
                    ),
                )
        return self.get_word(word_id)

    def update_word(self, word_id: int, fields: dict[str, Any]) -> dict[str, Any] | None:
        updates: list[str] = []
        params: list[Any] = []
        allowed = {"meaning", "forms_extra", "entry_date", "mastery"}
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "meaning":
                updates.append("meaning = ?")
                params.append(str(value or "").strip()[:2000])
            elif key == "forms_extra":
                updates.append("forms_extra = ?")
                params.append(str(value or "").strip()[:500])
            elif key == "entry_date":
                updates.append("entry_date = ?")
                params.append(validate_date(value, "录入日期"))
            elif key == "mastery":
                mastery = int(value)
                if mastery not in (0, 1, 2, 3):
                    raise ValueError("掌握程度必须是 0 到 3")
                updates.append("mastery = ?")
                params.append(mastery)
        if not updates:
            return self.get_word(word_id)
        updates.append("updated_at = ?")
        params.append(utc_now())
        params.append(word_id)
        with self._connect() as conn:
            with conn:
                cursor = conn.execute(
                    f"UPDATE words SET {', '.join(updates)} WHERE id = ?",
                    params,
                )
                if cursor.rowcount == 0:
                    return None
        return self.get_word(word_id)

    def delete_word(self, word_id: int) -> bool:
        with self._connect() as conn:
            with conn:
                cursor = conn.execute("DELETE FROM words WHERE id = ?", (word_id,))
                return cursor.rowcount > 0

    def review_word(self, word_id: int, rating: str, today: str | None = None) -> dict[str, Any] | None:
        if rating not in RATINGS:
            raise ValueError("复习评分无效")
        today = validate_date(today, "复习日期") if today else date.today().isoformat()
        now = utc_now()
        with self._connect() as conn:
            with conn:
                row = conn.execute("SELECT * FROM words WHERE id = ?", (word_id,)).fetchone()
                if not row:
                    return None
                previous = int(row["mastery"])
                if rating == "again":
                    new_mastery = max(0, previous - 1)
                    days = 0
                elif rating == "hard":
                    new_mastery = max(1, previous)
                    days = {1: 1, 2: 2, 3: 4}[new_mastery]
                elif rating == "good":
                    new_mastery = min(3, previous + 1)
                    days = {1: 2, 2: 5, 3: 10}[new_mastery]
                else:  # easy
                    new_mastery = 2 if previous == 0 else min(3, previous + 1)
                    days = {1: 3, 2: 7, 3: 14}[new_mastery]

                next_review_at = shift_date(today, days)
                conn.execute(
                    """
                    UPDATE words
                       SET mastery = ?, review_count = review_count + 1,
                           last_reviewed_at = ?, next_review_at = ?, updated_at = ?
                     WHERE id = ?
                    """,
                    (new_mastery, now, next_review_at, now, word_id),
                )
                conn.execute(
                    """
                    INSERT INTO reviews (
                        word_id, rating, reviewed_on, reviewed_at,
                        previous_mastery, new_mastery, next_review_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (word_id, rating, today, now, previous, new_mastery, next_review_at),
                )
        word = self.get_word(word_id, today)
        if word:
            word["review"] = {
                "rating": rating,
                "previousMastery": previous,
                "newMastery": new_mastery,
                "intervalDays": days,
                "nextReviewAt": next_review_at,
            }
        return word

    def review_queue(self, today: str | None = None, limit: int = 30, mode: str = "due") -> list[dict[str, Any]]:
        today = validate_date(today) if today else date.today().isoformat()
        limit = max(1, min(int(limit), 100))
        with self._connect() as conn:
            if mode == "all":
                rows = conn.execute(
                    """
                    SELECT * FROM words
                     ORDER BY (last_reviewed_at IS NOT NULL), COALESCE(last_reviewed_at, '') ASC, RANDOM()
                     LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM words
                     WHERE next_review_at <= ?
                     ORDER BY mastery ASC, next_review_at ASC, RANDOM()
                     LIMIT ?
                    """,
                    (today, limit),
                ).fetchall()
        return [self._serialize(row, today) for row in rows]

    def _serialize_essay(self, row: sqlite3.Row, summary: bool = False) -> dict[str, Any]:
        feedback = _json_object(row["feedback_json"])
        band = _json_object(row["band_json"])
        content = row["content"] if not summary else row["content"][:220]
        payload: dict[str, Any] = {
            "id": row["id"],
            "entryDate": row["entry_date"],
            "title": row["title"],
            "excerpt": re.sub(r"\s+", " ", row["content"][:220]).strip(),
            "wordCount": int(row["word_count"]),
            "score": float(row["score"]),
            "score1065": float(row["score_1065"]),
            "band": band,
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }
        if not summary:
            payload.update(
                {
                    "content": content,
                    "feedback": feedback,
                    "correctedText": row["corrected_text"],
                    "revisedText": row["revised_text"],
                }
            )
        return payload

    def save_essay(
        self,
        entry_date: str,
        title: str,
        content: str,
        grade: dict[str, Any],
    ) -> tuple[dict[str, Any], bool]:
        """Create or replace the single daily essay for entry_date."""
        entry_date = validate_date(entry_date, "作文日期")
        now = utc_now()
        band_json = json.dumps(grade.get("band") or {}, ensure_ascii=False)
        with self._connect() as conn:
            with conn:
                existing = conn.execute(
                    "SELECT id FROM essays WHERE entry_date = ?", (entry_date,)
                ).fetchone()
                values = (
                    entry_date,
                    title,
                    content,
                    int(grade.get("wordCount") or 0),
                    float(grade.get("score") or 0),
                    float(grade.get("score1065") or 0),
                    band_json,
                    json.dumps(grade, ensure_ascii=False),
                    str(grade.get("correctedText") or ""),
                    str(grade.get("revisedText") or ""),
                    now,
                )
                if existing:
                    essay_id = int(existing["id"])
                    conn.execute(
                        """
                        UPDATE essays
                           SET entry_date = ?, title = ?, content = ?, word_count = ?, score = ?,
                               score_1065 = ?, band_json = ?, feedback_json = ?, corrected_text = ?,
                               revised_text = ?, updated_at = ?
                         WHERE id = ?
                        """,
                        values + (essay_id,),
                    )
                    created = False
                else:
                    cursor = conn.execute(
                        """
                        INSERT INTO essays (
                            entry_date, title, content, word_count, score, score_1065,
                            band_json, feedback_json, corrected_text, revised_text, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        values[:-1] + (now, now),
                    )
                    essay_id = int(cursor.lastrowid)
                    created = True
        return self.get_essay(essay_id), created  # type: ignore[return-value]

    def update_essay(
        self,
        essay_id: int,
        entry_date: str,
        title: str,
        content: str,
        grade: dict[str, Any],
    ) -> dict[str, Any] | None:
        entry_date = validate_date(entry_date, "作文日期")
        now = utc_now()
        with self._connect() as conn:
            with conn:
                current = conn.execute("SELECT id FROM essays WHERE id = ?", (essay_id,)).fetchone()
                if not current:
                    return None
                conflict = conn.execute(
                    "SELECT id, title FROM essays WHERE entry_date = ? AND id <> ?",
                    (entry_date, essay_id),
                ).fetchone()
                if conflict:
                    raise ValueError(
                        f"{entry_date} 已经有一篇作文《{conflict['title']}》，请选择该日期编辑，或更换日期"
                    )
                conn.execute(
                    """
                    UPDATE essays
                       SET entry_date = ?, title = ?, content = ?, word_count = ?, score = ?,
                           score_1065 = ?, band_json = ?, feedback_json = ?, corrected_text = ?,
                           revised_text = ?, updated_at = ?
                     WHERE id = ?
                    """,
                    (
                        entry_date,
                        title,
                        content,
                        int(grade.get("wordCount") or 0),
                        float(grade.get("score") or 0),
                        float(grade.get("score1065") or 0),
                        json.dumps(grade.get("band") or {}, ensure_ascii=False),
                        json.dumps(grade, ensure_ascii=False),
                        str(grade.get("correctedText") or ""),
                        str(grade.get("revisedText") or ""),
                        now,
                        essay_id,
                    ),
                )
        return self.get_essay(essay_id)

    def get_essay(self, essay_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM essays WHERE id = ?", (essay_id,)).fetchone()
        return self._serialize_essay(row) if row else None

    def get_essay_by_date(self, entry_date: str) -> dict[str, Any] | None:
        entry_date = validate_date(entry_date, "作文日期")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM essays WHERE entry_date = ?", (entry_date,)).fetchone()
        return self._serialize_essay(row) if row else None

    def list_essays(self, query: str = "", limit: int = 100) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 300))
        params: list[Any] = []
        sql = "SELECT * FROM essays"
        if query.strip():
            needle = f"%{query.strip().lower()}%"
            sql += " WHERE LOWER(title) LIKE ? OR LOWER(content) LIKE ?"
            params.extend([needle, needle])
        sql += " ORDER BY entry_date DESC, id DESC LIMIT ?"
        params.append(limit)
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._serialize_essay(row, summary=True) for row in rows]

    def delete_essay(self, essay_id: int) -> bool:
        with self._connect() as conn:
            with conn:
                cursor = conn.execute("DELETE FROM essays WHERE id = ?", (essay_id,))
                return cursor.rowcount > 0

    def export_essays_csv(self) -> str:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM essays ORDER BY entry_date ASC, id ASC").fetchall()
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(
            ["日期", "题目", "字数", "四级得分(15)", "折算分(106.5)", "档次", "作文原文", "纠错稿", "润色稿", "主要建议"]
        )
        for row in rows:
            feedback = _json_object(row["feedback_json"])
            band = _json_object(row["band_json"])
            suggestions = feedback.get("suggestions") or []
            advice = "；".join(str(item.get("title") or "") for item in suggestions if isinstance(item, dict))
            writer.writerow(
                [
                    row["entry_date"],
                    row["title"],
                    row["word_count"],
                    row["score"],
                    row["score_1065"],
                    f"{band.get('label', '')}（{band.get('band', '')}）".strip("（）"),
                    row["content"],
                    row["corrected_text"],
                    row["revised_text"],
                    advice,
                ]
            )
        return "﻿" + buffer.getvalue()

    def stats(self, today: str | None = None) -> dict[str, Any]:
        today = validate_date(today) if today else date.today().isoformat()
        with self._connect() as conn:
            totals = conn.execute(
                """
                SELECT
                    COUNT(*) AS total,
                    SUM(CASE WHEN entry_date = ? THEN 1 ELSE 0 END) AS today_count,
                    SUM(CASE WHEN next_review_at <= ? THEN 1 ELSE 0 END) AS due_count,
                    SUM(CASE WHEN mastery = 3 THEN 1 ELSE 0 END) AS mastered_count,
                    SUM(CASE WHEN mastery IN (1, 2) THEN 1 ELSE 0 END) AS learning_count,
                    SUM(CASE WHEN mastery = 0 THEN 1 ELSE 0 END) AS new_count
                FROM words
                """,
                (today, today),
            ).fetchone()
            reviewed_today = conn.execute(
                "SELECT COUNT(*) AS count FROM reviews WHERE reviewed_on = ?",
                (today,),
            ).fetchone()["count"]
            daily_rows = conn.execute(
                "SELECT entry_date AS day, COUNT(*) AS count FROM words GROUP BY entry_date ORDER BY entry_date DESC LIMIT 60"
            ).fetchall()
            review_rows = conn.execute(
                "SELECT reviewed_on AS day, COUNT(*) AS count FROM reviews GROUP BY reviewed_on ORDER BY reviewed_on DESC LIMIT 60"
            ).fetchall()
            essay_totals = conn.execute(
                """
                SELECT COUNT(*) AS total,
                       SUM(CASE WHEN entry_date = ? THEN 1 ELSE 0 END) AS today_count,
                       AVG(score) AS average_score
                  FROM essays
                """,
                (today,),
            ).fetchone()

        daily_counts = [{"date": row["day"], "count": int(row["count"])} for row in daily_rows]
        review_counts = [{"date": row["day"], "count": int(row["count"])} for row in review_rows]
        active_dates = {item["date"] for item in daily_counts} | {item["date"] for item in review_counts}
        cursor = date.fromisoformat(today)
        if cursor.isoformat() not in active_dates:
            cursor -= timedelta(days=1)
        streak = 0
        while cursor.isoformat() in active_dates:
            streak += 1
            cursor -= timedelta(days=1)

        return {
            "total": int(totals["total"] or 0),
            "todayCount": int(totals["today_count"] or 0),
            "dueCount": int(totals["due_count"] or 0),
            "masteredCount": int(totals["mastered_count"] or 0),
            "learningCount": int(totals["learning_count"] or 0),
            "newCount": int(totals["new_count"] or 0),
            "reviewedToday": int(reviewed_today or 0),
            "essayTotal": int(essay_totals["total"] or 0),
            "essayTodayCount": int(essay_totals["today_count"] or 0),
            "essayAverageScore": round(float(essay_totals["average_score"] or 0), 1),
            "streak": streak,
            "dailyCounts": daily_counts,
            "reviewCounts": review_counts,
        }

    def export_csv(self) -> str:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM words ORDER BY entry_date ASC, id ASC").fetchall()
        words = [self._serialize(row) for row in rows]
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(
            [
                "单词", "录入日期", "中文释义与笔记", "音标", "英文释义",
                "相关变形", "掌握程度", "复习次数", "下次复习日期", "创建时间",
            ]
        )
        status_labels = {"new": "新词", "learning": "学习中", "mastered": "已掌握"}
        for word in words:
            definitions: list[str] = []
            for meaning in (word.get("dictionary") or {}).get("meanings", []):
                defs = [d.get("definition", "") for d in meaning.get("definitions", [])[:2]]
                if defs:
                    definitions.append(f"{meaning.get('partOfSpeechZh') or meaning.get('partOfSpeech')}: {' / '.join(defs)}")
            forms = flatten_form_values(word.get("forms"))
            if word.get("formsExtra"):
                forms.extend(part.strip() for part in re.split(r"[,，;；/]", word["formsExtra"]) if part.strip())
            writer.writerow(
                [
                    word["word"],
                    word["entryDate"],
                    word["meaning"],
                    word["phonetic"],
                    " | ".join(definitions),
                    "；".join(dict.fromkeys(forms)),
                    status_labels.get(word["status"], word["status"]),
                    word["reviewCount"],
                    word["nextReviewAt"],
                    word["createdAt"],
                ]
            )
        return "\ufeff" + buffer.getvalue()

    def export_cloud_state(self) -> dict[str, Any]:
        """Return raw SQLite rows for a complete cloud snapshot."""
        with self._connect() as conn:
            words = [dict(row) for row in conn.execute("SELECT * FROM words ORDER BY id").fetchall()]
            reviews = [dict(row) for row in conn.execute("SELECT * FROM reviews ORDER BY id").fetchall()]
            essays = [dict(row) for row in conn.execute("SELECT * FROM essays ORDER BY id").fetchall()]
        return {
            "format": "vocab-review-book/cloud-v1",
            "exportedAt": utc_now(),
            "words": words,
            "reviews": reviews,
            "essays": essays,
        }

    def import_cloud_state(self, state: dict[str, Any]) -> dict[str, int]:
        """Replace the local SQLite cache with a cloud snapshot after startup."""
        if not isinstance(state, dict) or not str(state.get("format") or "").startswith("vocab-review-book/cloud"):
            raise ValueError("云端数据结构无效")
        words = state.get("words") if isinstance(state.get("words"), list) else []
        reviews = state.get("reviews") if isinstance(state.get("reviews"), list) else []
        essays = state.get("essays") if isinstance(state.get("essays"), list) else []

        word_columns = [
            "id", "word", "normalized_word", "entry_date", "meaning", "phonetic", "audio_url",
            "dictionary_json", "forms_json", "forms_extra", "mastery", "review_count",
            "last_reviewed_at", "next_review_at", "lookup_status", "looked_up_at", "created_at", "updated_at",
        ]
        review_columns = [
            "id", "word_id", "rating", "reviewed_on", "reviewed_at", "previous_mastery",
            "new_mastery", "next_review_at",
        ]
        essay_columns = [
            "id", "entry_date", "title", "content", "word_count", "score", "score_1065",
            "band_json", "feedback_json", "corrected_text", "revised_text", "created_at", "updated_at",
        ]
        json_columns = {"dictionary_json", "forms_json", "band_json", "feedback_json"}

        def insert_rows(conn: sqlite3.Connection, table: str, columns: list[str], rows: list[Any]) -> int:
            inserted = 0
            sql = f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})"
            for row in rows:
                if not isinstance(row, dict):
                    continue
                values: list[Any] = []
                for column in columns:
                    value = row.get(column)
                    if column in json_columns and value is not None and not isinstance(value, str):
                        value = json.dumps(value, ensure_ascii=False)
                    values.append(value)
                conn.execute(sql, values)
                inserted += 1
            return inserted

        with self._connect() as conn:
            with conn:
                conn.execute("DELETE FROM reviews")
                conn.execute("DELETE FROM essays")
                conn.execute("DELETE FROM words")
                word_count = insert_rows(conn, "words", word_columns, words)
                review_count = insert_rows(conn, "reviews", review_columns, reviews)
                essay_count = insert_rows(conn, "essays", essay_columns, essays)
                for table in ("words", "reviews", "essays"):
                    row = conn.execute(f"SELECT COALESCE(MAX(id), 0) AS max_id FROM {table}").fetchone()
                    max_id = int(row["max_id"] or 0)
                    conn.execute("DELETE FROM sqlite_sequence WHERE name = ?", (table,))
                    if max_id:
                        conn.execute("INSERT INTO sqlite_sequence(name, seq) VALUES (?, ?)", (table, max_id))
        return {"words": word_count, "reviews": review_count, "essays": essay_count}

    def export_json(self) -> dict[str, Any]:
        with self._connect() as conn:
            words = [self._serialize(row) for row in conn.execute("SELECT * FROM words ORDER BY id").fetchall()]
            reviews = [dict(row) for row in conn.execute("SELECT * FROM reviews ORDER BY id").fetchall()]
            essays = [self._serialize_essay(row) for row in conn.execute("SELECT * FROM essays ORDER BY id").fetchall()]
        return {
            "format": "vocab-review-book/v1",
            "exportedAt": utc_now(),
            "words": words,
            "reviews": reviews,
            "essays": essays,
        }

    def health(self) -> bool:
        try:
            with self._connect() as conn:
                return conn.execute("SELECT 1").fetchone()[0] == 1
        except sqlite3.DatabaseError:
            return False
