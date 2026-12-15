from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app  # noqa: E402
import dictionary  # noqa: E402
import essay_grader  # noqa: E402
from cloud_store import CloudStoreError, SupabaseStateStore  # noqa: E402
from database import Database  # noqa: E402


class DictionaryTests(unittest.TestCase):
    def test_parse_words_text_supports_phrases_and_deduplicates(self):
        parsed = dictionary.parse_words_text("Study\ncurious, persistent；take care of, study")
        self.assertEqual(
            parsed,
            [
                ("Study", "study"),
                ("curious", "curious"),
                ("persistent", "persistent"),
                ("take care of", "take care of"),
            ],
        )
        self.assertEqual(dictionary.parse_words_text("123, 你好, hello!"), [])

    def test_generate_forms_regular_and_irregular(self):
        study_forms = dictionary.generate_forms("study", {"noun", "verb"})
        self.assertEqual(study_forms["noun"][0]["values"], ["studies"])
        verb_values = {item["label"]: item["values"] for item in study_forms["verb"]}
        self.assertEqual(verb_values["第三人称单数"], ["studies"])
        self.assertEqual(verb_values["现在分词"], ["studying"])
        self.assertEqual(verb_values["过去式"], ["studied"])
        self.assertEqual(verb_values["过去分词"], ["studied"])

        run_values = {item["label"]: item["values"] for item in dictionary.generate_forms("run", {"verb"})["verb"]}
        self.assertEqual(run_values["现在分词"], ["running"])
        self.assertEqual(run_values["过去式"], ["ran"])
        self.assertEqual(run_values["过去分词"], ["run"])

        begin_values = {item["label"]: item["values"] for item in dictionary.generate_forms("begin", {"verb"})["verb"]}
        self.assertEqual(begin_values["现在分词"], ["beginning"])
        self.assertEqual(begin_values["过去式"], ["began"])
        self.assertEqual(begin_values["过去分词"], ["begun"])

        child_forms = dictionary.generate_forms("child", {"noun"})
        self.assertEqual(child_forms["noun"][0]["values"], ["children"])

        good_forms = dictionary.generate_forms("good", {"adjective"})
        values = {item["label"]: item["values"] for item in good_forms["adjective"]}
        self.assertEqual(values["比较级"], ["better"])
        self.assertEqual(values["最高级"], ["best"])
        self.assertEqual(values["副词形式"], ["well"])

        happy_forms = dictionary.generate_forms("happy", {"adjective"})
        values = {item["label"]: item["values"] for item in happy_forms["adjective"]}
        self.assertEqual(values["比较级"], ["happier"])
        self.assertEqual(values["最高级"], ["happiest"])
        self.assertEqual(values["副词形式"], ["happily"])

    def test_parse_dictionary_entries_reduces_payload(self):
        entries = [
            {
                "word": "study",
                "phonetic": "/ˈstʌdi/",
                "phonetics": [
                    {"text": "/ˈstʌdi/", "audio": "https://example.test/study-uk.mp3"},
                    {"audio": "//example.test/study-us.mp3"},
                ],
                "meanings": [
                    {
                        "partOfSpeech": "verb",
                        "definitions": [
                            {"definition": "To learn.", "example": "I study English."},
                            {"definition": "To learn.", "example": "Duplicate should disappear."},
                        ],
                        "synonyms": ["learn", "learn", "read"],
                        "antonyms": [],
                    },
                    {
                        "partOfSpeech": "noun",
                        "definitions": [{"definition": "The act of learning."}],
                        "synonyms": [],
                        "antonyms": [],
                    },
                ],
                "license": {"name": "CC BY-SA 3.0", "url": "https://example.test/license"},
                "sourceUrls": ["https://en.wiktionary.org/wiki/study"],
            }
        ]
        parsed = dictionary.parse_dictionary_entries(entries, "study")
        self.assertEqual(parsed["phonetic"], "/ˈstʌdi/")
        self.assertEqual([a["label"] for a in parsed["audios"]], ["英音", "美音"])
        self.assertEqual(parsed["meanings"][0]["partOfSpeechZh"], "动词")
        self.assertEqual(len(parsed["meanings"][0]["definitions"]), 1)
        self.assertEqual(parsed["dictionaryExamples"], ["I study English."])
        self.assertEqual(parsed["synonyms"], ["learn", "read"])
        self.assertEqual(parsed["license"]["name"], "CC BY-SA 3.0")

    def test_flatten_form_values_splits_variants(self):
        forms = {
            "verb": [
                {"label": "过去分词", "values": ["gotten/got"]},
                {"label": "过去式", "values": ["got"]},
            ]
        }
        self.assertEqual(dictionary.flatten_form_values(forms), ["gotten", "got"])


class EssayGraderTests(unittest.TestCase):
    def setUp(self):
        self.medium_title = "The Importance of Reading Classics"
        self.medium_essay = """Nowadays, reading classics is becoming less popular among college students. In my opinion, reading classics is still very important for our growth.

First of all, classics help us understand human nature and history. For example, when we read great novels, we can learn how people deal with difficulties. Secondly, reading classics can improve our language ability. However, some students think classics are boring and difficult. They prefer short videos because they are easier. Although this is understandable, we should not give up deep reading.

In conclusion, reading classics is beneficial to college students. We should spend more time reading them because it can make us better thinkers."""

    def test_offline_scoring_ranges_and_report_shape(self):
        short_bad = "Nowadays, more and more people thinks reading is very important. Although reading is beneficial, but some people don't like it. For example, students who read every day can improve their knowlege. In conclusion, we should reading more books because it make us better."
        weak = essay_grader.grade_essay("Should Students Read More Books?", short_bad, online=False)
        self.assertGreater(weak["score"], 0)
        self.assertLessEqual(weak["score"], 4.0)
        self.assertEqual(weak["band"]["label"], "及格边缘")
        self.assertEqual(weak["grammarCheck"]["mode"], "local")
        self.assertEqual(len(weak["dimensions"]), 4)
        self.assertIn("knowledge", weak["correctedText"].lower())
        self.assertIn("knowledge", weak["revisedText"].lower())
        self.assertTrue(weak["issues"])

        medium = essay_grader.grade_essay(self.medium_title, self.medium_essay, online=False)
        self.assertGreaterEqual(medium["score"], 9.0)
        self.assertLessEqual(medium["score"], 12.5)
        self.assertEqual(medium["score1065"], round(medium["score"] * 7.1, 1))
        self.assertEqual(medium["wordCount"], 107)
        self.assertEqual(medium["paragraphCount"], 3)
        self.assertTrue(medium["strengths"])
        self.assertTrue(medium["suggestions"])
        self.assertTrue(medium["revisedText"])
        self.assertIn("reading classics", medium["revisedText"].lower())
        self.assertEqual(medium["targetWords"], "120–180")

    def test_online_languagetool_match_is_applied_and_explained(self):
        text = "People thinks reading is important. Students should to read every day. Their knowlege will improve."
        offset = text.index("thinks")
        matches = [
            {
                "offset": offset,
                "length": len("thinks"),
                "message": "Use the plural verb.",
                "replacements": [{"value": "think"}],
                "rule": {"id": "PEOPLE_VBZ", "issueType": "grammar", "category": {"id": "GRAMMAR", "name": "Grammar"}},
            },
            {
                "offset": text.index("knowlege"),
                "length": len("knowlege"),
                "message": "Possible spelling mistake.",
                "replacements": [{"value": "knowledge"}],
                "rule": {"id": "MORFOLOGIK_RULE_EN_US", "issueType": "misspelling", "category": {"id": "TYPOS", "name": "Possible Typo"}},
            },
        ]
        with mock.patch.object(essay_grader, "_fetch_languagetool", return_value=(matches, "")):
            result = essay_grader.grade_essay("Reading and Knowledge", text, online=True)
        self.assertEqual(result["grammarCheck"]["mode"], "online")
        self.assertIn("People think reading", result["correctedText"])
        self.assertIn("knowledge", result["correctedText"].lower())
        self.assertGreaterEqual(result["issueSummary"]["major"], 2)
        self.assertTrue(any("PEOPLE_VBZ" == issue["ruleId"] for issue in result["issues"]))

    def test_online_failure_falls_back_to_local_rules(self):
        text = "In my opinion, students should read more books. For example, reading can improve their knowlege. In conclusion, reading is useful."
        with mock.patch.object(essay_grader, "_fetch_languagetool", return_value=(None, "network unavailable")):
            result = essay_grader.grade_essay("The Importance of Reading", text, online=True)
        self.assertEqual(result["grammarCheck"]["mode"], "local")
        self.assertFalse(result["grammarCheck"]["available"])
        self.assertIn("在线语法检查暂不可用", result["grammarCheck"]["message"])
        self.assertIn("knowledge", result["correctedText"].lower())

    def test_invalid_inputs_are_rejected(self):
        with self.assertRaises(ValueError):
            essay_grader.grade_essay("", "Some English content.", online=False)
        with self.assertRaises(ValueError):
            essay_grader.grade_essay("A title", "", online=False)
        with self.assertRaises(ValueError):
            essay_grader.grade_essay("A title", "word " * 3000, online=False)


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp.name) / "vocab.db"
        self.db = Database(self.db_path)

    def tearDown(self):
        self.temp.cleanup()

    def test_add_filter_lookup_review_delete_and_persistence(self):
        added, duplicates = self.db.add_words(
            [("Study", "study"), ("curious", "curious")], "2026-12-15"
        )
        self.assertEqual([w["word"] for w in added], ["Study", "curious"])
        self.assertEqual(duplicates, [])

        more, duplicates = self.db.add_words(
            [("study", "study"), ("Focus", "focus")], "2026-12-16"
        )
        self.assertEqual(len(more), 1)
        self.assertEqual(duplicates[0]["word"], "Study")
        self.assertEqual(duplicates[0]["entryDate"], "2026-12-15")

        stats = self.db.stats("2026-12-15")
        self.assertEqual(stats["total"], 3)
        self.assertEqual(stats["todayCount"], 2)
        self.assertEqual(stats["dueCount"], 2)
        self.assertEqual(stats["newCount"], 3)

        study_id = added[0]["id"]
        lookup_payload = {
            "translation": "学习；研究",
            "phonetic": "/ˈstʌdi/",
            "audioUrl": "https://example.test/study.mp3",
            "dictionary": {
                "translation": "学习；研究",
                "meanings": [{"partOfSpeech": "verb", "partOfSpeechZh": "动词", "definitions": [{"definition": "To learn."}]}],
                "examples": [{"en": "I study English.", "zh": "我学习英语。"}],
                "audios": [{"label": "英音", "url": "https://example.test/study.mp3"}],
            },
            "forms": {"verb": [{"label": "过去式", "values": ["studied"]}]},
            "lookupStatus": "ok",
            "lookedUpAt": "2026-12-15T12:00:00+00:00",
        }
        updated = self.db.save_lookup(study_id, lookup_payload)
        self.assertEqual(updated["meaning"], "学习；研究")
        self.assertEqual(updated["phonetic"], "/ˈstʌdi/")
        self.assertEqual(updated["lookupStatus"], "ok")

        updated = self.db.update_word(study_id, {"meaning": "我的记忆笔记", "forms_extra": "studies, studying"})
        self.assertEqual(updated["meaning"], "我的记忆笔记")
        self.assertEqual(updated["formsExtra"], "studies, studying")

        lookup_payload["translation"] = "另一个在线翻译"
        updated = self.db.save_lookup(study_id, lookup_payload)
        self.assertEqual(updated["meaning"], "我的记忆笔记", "user edits must survive a later lookup refresh")

        failed_refresh = {
            "translation": "",
            "phonetic": "",
            "audioUrl": "",
            "dictionary": {"meanings": [], "examples": [], "audios": []},
            "forms": {},
            "lookupStatus": "error",
            "lookedUpAt": "2026-12-15T13:00:00+00:00",
        }
        updated = self.db.save_lookup(study_id, failed_refresh)
        self.assertEqual(updated["lookupStatus"], "error")
        self.assertEqual(updated["phonetic"], "/ˈstʌdi/", "a failed refresh must keep existing pronunciation")
        self.assertEqual(updated["dictionary"]["meanings"][0]["partOfSpeechZh"], "动词")
        self.assertEqual(updated["forms"]["verb"][0]["values"], ["studied"])
        self.assertEqual(updated["meaning"], "我的记忆笔记")

        self.assertTrue(self.db.list_words(query="记忆笔记", today="2026-12-15"))
        self.assertEqual(len(self.db.list_words(entry_date="2026-12-16", today="2026-12-15")), 1)
        self.assertEqual(len(self.db.list_words(status="due", today="2026-12-15")), 2)

        queue = self.db.review_queue(today="2026-12-15", mode="due")
        self.assertEqual({word["id"] for word in queue}, {added[0]["id"], added[1]["id"]})
        self.assertEqual(len(self.db.review_queue(today="2026-12-15", mode="all")), 3)

        reviewed = self.db.review_word(study_id, "easy", "2026-12-15")
        self.assertEqual(reviewed["mastery"], 2)
        self.assertEqual(reviewed["nextReviewAt"], "2026-12-22")
        self.assertEqual(reviewed["reviewCount"], 1)
        self.assertEqual(reviewed["review"]["intervalDays"], 7)

        reviewed = self.db.review_word(study_id, "good", "2026-12-22")
        self.assertEqual(reviewed["mastery"], 3)
        self.assertEqual(reviewed["nextReviewAt"], "2027-01-01")
        self.assertEqual(reviewed["status"], "mastered")

        reviewed = self.db.review_word(study_id, "again", "2027-01-01")
        self.assertEqual(reviewed["mastery"], 2)
        self.assertEqual(reviewed["nextReviewAt"], "2027-01-01")
        self.assertEqual(reviewed["reviewCount"], 3)

        csv_text = self.db.export_csv()
        self.assertIn("Study", csv_text)
        self.assertIn("我的记忆笔记", csv_text)
        self.assertIn("studies", csv_text)
        exported = self.db.export_json()
        self.assertEqual(exported["format"], "vocab-review-book/v1")
        self.assertEqual(len(exported["words"]), 3)
        self.assertEqual(len(exported["reviews"]), 3)

        reopened = Database(self.db_path)
        self.assertEqual(reopened.get_word(study_id)["meaning"], "我的记忆笔记")
        self.assertTrue(reopened.delete_word(study_id))
        self.assertIsNone(reopened.get_word(study_id))
        self.assertEqual(len(reopened.export_json()["reviews"]), 0)


    def test_essay_upsert_history_conflict_export_and_delete(self):
        grade_one = {
            "wordCount": 126,
            "score": 11.5,
            "score1065": 81.7,
            "band": {"label": "良好", "band": "11 分档", "level": "good"},
            "correctedText": "Corrected essay.",
            "revisedText": "Revised essay.",
            "suggestions": [{"title": "补充例证", "detail": "Add one example."}],
            "grammarCheck": {"mode": "local"},
        }
        essay, created = self.db.save_essay(
            "2026-12-15", "Reading Classics", "Original essay content for the first draft.", grade_one
        )
        self.assertTrue(created)
        self.assertEqual(essay["title"], "Reading Classics")
        self.assertIn("feedback", essay)
        self.assertEqual(essay["revisedText"], "Revised essay.")

        grade_two = {**grade_one, "score": 12.5, "score1065": 88.8, "revisedText": "Revised essay v2."}
        essay_again, created_again = self.db.save_essay(
            "2026-12-15", "Reading Classics", "Updated essay content with more detail.", grade_two
        )
        self.assertFalse(created_again)
        self.assertEqual(essay_again["id"], essay["id"])
        self.assertEqual(essay_again["score"], 12.5)
        self.assertEqual(essay_again["revisedText"], "Revised essay v2.")

        second, created_second = self.db.save_essay(
            "2026-12-16", "Part-time Jobs", "Another essay body for the next day.", grade_one
        )
        self.assertTrue(created_second)
        with self.assertRaises(ValueError):
            self.db.update_essay(second["id"], "2026-12-15", "Part-time Jobs", "Body", grade_one)
        moved = self.db.update_essay(second["id"], "2026-12-17", "Part-time Jobs", "Moved body", grade_two)
        self.assertEqual(moved["entryDate"], "2026-12-17")
        self.assertIsNone(self.db.get_essay_by_date("2026-12-16"))
        self.assertEqual(self.db.get_essay_by_date("2026-12-17")["id"], second["id"])

        listed = self.db.list_essays()
        self.assertEqual(len(listed), 2)
        self.assertNotIn("content", listed[0])
        self.assertIn("excerpt", listed[0])
        self.assertEqual(len(self.db.list_essays(query="part-time")), 1)

        stats = self.db.stats("2026-12-15")
        self.assertEqual(stats["essayTotal"], 2)
        self.assertEqual(stats["essayTodayCount"], 1)
        self.assertEqual(stats["essayAverageScore"], 12.5)

        essay_csv = self.db.export_essays_csv()
        self.assertIn("Reading Classics", essay_csv)
        self.assertIn("润色稿", essay_csv)
        exported = self.db.export_json()
        self.assertEqual(len(exported["essays"]), 2)
        self.assertTrue(self.db.delete_essay(essay["id"]))
        self.assertIsNone(self.db.get_essay(essay["id"]))

    def test_cloud_state_export_and_import_roundtrip(self):
        added, _ = self.db.add_words([("study", "study"), ("curious", "curious")], "2026-12-15")
        self.db.save_lookup(added[0]["id"], {
            "translation": "学习", "phonetic": "/ˈstʌdi/", "audioUrl": "",
            "dictionary": {"translation": "学习", "meanings": [{"partOfSpeech": "verb", "definitions": [{"definition": "To learn."}]}]},
            "forms": {"verb": [{"label": "过去式", "values": ["studied"]}]}, "lookupStatus": "ok", "lookedUpAt": "2026-12-15T00:00:00+00:00",
        })
        self.db.review_word(added[0]["id"], "good", "2026-12-15")
        grade = {"wordCount": 126, "score": 11.5, "score1065": 81.7, "band": {"label": "良好"}, "correctedText": "C", "revisedText": "R"}
        self.db.save_essay("2026-12-15", "Reading", "Essay body", grade)

        snapshot = self.db.export_cloud_state()
        self.assertEqual(snapshot["format"], "vocab-review-book/cloud-v1")
        self.assertEqual(len(snapshot["words"]), 2)
        self.assertEqual(len(snapshot["reviews"]), 1)
        self.assertEqual(len(snapshot["essays"]), 1)

        restored_path = Path(self.temp.name) / "restored.db"
        restored = Database(restored_path)
        counts = restored.import_cloud_state(snapshot)
        self.assertEqual(counts, {"words": 2, "reviews": 1, "essays": 1})
        self.assertEqual(restored.get_word(added[0]["id"])["meaning"], "学习")
        self.assertEqual(restored.get_essay_by_date("2026-12-15")["revisedText"], "R")
        self.assertEqual(restored.stats("2026-12-15")["essayTotal"], 1)
        exported_again = restored.export_cloud_state()
        self.assertEqual(len(exported_again["words"]), 2)
        self.assertEqual(len(exported_again["reviews"]), 1)
        self.assertEqual(len(exported_again["essays"]), 1)

        # Importing an empty valid snapshot clears the local cache.
        empty = {"format": "vocab-review-book/cloud-v1", "words": [], "reviews": [], "essays": []}
        self.assertEqual(restored.import_cloud_state(empty), {"words": 0, "reviews": 0, "essays": 0})
        self.assertEqual(restored.stats("2026-12-15")["total"], 0)


class CloudStoreTests(unittest.TestCase):
    class FakeResponse:
        def __init__(self, status=200, payload=None):
            self.status = status
            self._raw = json.dumps(payload if payload is not None else {}).encode("utf-8")

        def read(self, *_args):
            return self._raw

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

    def test_load_reads_single_state_row(self):
        store = SupabaseStateStore("https://demo.supabase.co", "sb_publishable_test", "vocab_review_book_v1")
        response = self.FakeResponse(200, [{"payload": {"format": "vocab-review-book/cloud-v1", "words": []}, "updated_at": "now"}])
        with mock.patch("urllib.request.urlopen", return_value=response) as mocked:
            state = store.load()
        self.assertEqual(state["format"], "vocab-review-book/cloud-v1")
        request = mocked.call_args.args[0]
        self.assertIn("vocab_cloud_state", request.full_url)
        self.assertIn("id=eq.vocab_review_book_v1", request.full_url)
        self.assertEqual(request.headers["Apikey"], "sb_publishable_test")
        self.assertEqual(request.headers["Authorization"], "Bearer sb_publishable_test")

    def test_save_uses_postgrest_upsert(self):
        store = SupabaseStateStore("https://demo.supabase.co", "sb_publishable_test")
        state = {"format": "vocab-review-book/cloud-v1", "words": [], "reviews": [], "essays": []}
        with mock.patch("urllib.request.urlopen", return_value=self.FakeResponse(201, {})) as mocked:
            store.save(state)
        request = mocked.call_args.args[0]
        self.assertEqual(request.method, "POST")
        self.assertIn("on_conflict=id", request.full_url)
        self.assertIn("resolution=merge-duplicates", request.headers["Prefer"])
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(body[0]["id"], "vocab_review_book_v1")
        self.assertEqual(body[0]["payload"]["format"], "vocab-review-book/cloud-v1")

    def test_missing_table_gives_actionable_error(self):
        store = SupabaseStateStore("https://demo.supabase.co", "sb_publishable_test")
        error = urllib.error.HTTPError(
            "https://demo.supabase.co/rest/v1/vocab_cloud_state", 404, "Not Found", {}, None
        )
        error.read = lambda: json.dumps({"code": "PGRST205", "message": "Could not find the table"}).encode("utf-8")
        with mock.patch("urllib.request.urlopen", side_effect=error):
            with self.assertRaises(CloudStoreError) as raised:
                store.load()
        self.assertIn("supabase-setup.sql", str(raised.exception))


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.db_path = Path(cls.temp.name) / "server.db"
        cls.server = app.create_server(
            "127.0.0.1",
            0,
            db_path=cls.db_path,
            password="test-pass-123",
            secret="unit-test-secret-key",
            static_dir=ROOT / "static",
        )
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.temp.cleanup()

    def request(self, method, path, body=None, cookie=None, headers=None):
        request_headers = {"Accept": "application/json", **(headers or {})}
        raw_body = None
        if body is not None:
            raw_body = json.dumps(body).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        if cookie:
            request_headers["Cookie"] = cookie
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=raw_body,
            method=method,
            headers=request_headers,
        )
        try:
            response = urllib.request.urlopen(request, timeout=8)
        except urllib.error.HTTPError as exc:
            response = exc
        raw = response.read()
        response.close()
        content_type = response.headers.get("Content-Type", "")
        if "application/json" in content_type:
            payload = json.loads(raw.decode("utf-8"))
        else:
            payload = raw.decode("utf-8", errors="replace")
        return response.status, payload, raw, response.headers

    def login_cookie(self):
        status, payload, raw, headers = self.request(
            "POST", "/api/auth/login", {"password": "test-pass-123"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        return headers["Set-Cookie"].split(";", 1)[0]

    def test_public_assets_and_auth_protection(self):
        status, payload, raw, headers = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("词笺", payload)
        self.assertIn("default-src 'self'", headers.get("Content-Security-Policy", ""))

        status, payload, _, _ = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "ok")
        self.assertTrue(payload["authRequired"])

        status, payload, _, _ = self.request("GET", "/api/stats")
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, payload, _, _ = self.request("POST", "/api/auth/login", {"password": "wrong"})
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "invalid_password")

        cookie = self.login_cookie()
        status, payload, _, _ = self.request("GET", "/api/stats?today=2026-12-15", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn("total", payload)

    def test_essay_workflow_uses_grading_storage_and_history(self):
        cookie = self.login_cookie()
        title = "Should College Students Take Part-time Jobs?"
        content = (
            "In my opinion, college students can benefit from suitable part-time jobs. "
            "For example, a part-time job helps students develop responsibility and communication skills. "
            "However, students should balance work and study carefully. "
            "In conclusion, part-time work is beneficial when it does not interfere with academic studies."
        )
        status, created, _, _ = self.request(
            "POST",
            "/api/essays",
            {"entryDate": "2026-12-18", "title": title, "content": content, "online": False},
            cookie=cookie,
        )
        self.assertEqual(status, 201)
        self.assertFalse(created["updatedExisting"])
        self.assertEqual(created["title"], title)
        self.assertEqual(created["entryDate"], "2026-12-18")
        self.assertGreater(created["score"], 0)
        self.assertEqual(created["feedback"]["grammarCheck"]["mode"], "local")
        self.assertEqual(len(created["feedback"]["dimensions"]), 4)
        self.assertTrue(created["revisedText"])
        essay_id = created["id"]

        status, updated, _, _ = self.request(
            "POST",
            "/api/essays",
            {"entryDate": "2026-12-18", "title": title, "content": content + " Reading also matters.", "online": False},
            cookie=cookie,
        )
        self.assertEqual(status, 200)
        self.assertTrue(updated["updatedExisting"])
        self.assertEqual(updated["id"], essay_id)

        status, by_date, _, _ = self.request(
            "GET", "/api/essays/by-date?date=2026-12-18", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertEqual(by_date["essay"]["id"], essay_id)

        status, listing, _, _ = self.request("GET", "/api/essays?q=part-time&today=2026-12-18", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(listing["count"], 1)
        self.assertNotIn("content", listing["essays"][0])

        status, empty_day, _, _ = self.request(
            "GET", "/api/essays/by-date?date=2026-12-19", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertIsNone(empty_day["essay"])

        status, fetched, _, _ = self.request("GET", f"/api/essays/{essay_id}", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn("feedback", fetched)

        status, put_result, _, _ = self.request(
            "PUT",
            f"/api/essays/{essay_id}",
            {
                "entryDate": "2026-12-18",
                "title": title,
                "content": content + " Students should also manage their time wisely.",
                "online": False,
            },
            cookie=cookie,
        )
        self.assertEqual(status, 200)
        self.assertGreaterEqual(put_result["wordCount"], fetched["wordCount"])

        status, blocked, _, _ = self.request(
            "PUT",
            f"/api/essays/{essay_id}",
            {"entryDate": "2026-12-18", "title": title, "content": content, "online": False},
            cookie=cookie,
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(blocked["code"], "forbidden_origin")

        status, stats, _, _ = self.request("GET", "/api/stats?today=2026-12-18", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertGreaterEqual(stats["essayTotal"], 1)
        self.assertEqual(stats["essayTodayCount"], 1)

        status, _, raw_csv, headers = self.request(
            "GET", "/api/essays/export.csv?today=2026-12-18", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertIn(title, raw_csv.decode("utf-8-sig"))
        self.assertIn("attachment;", headers.get("Content-Disposition", ""))

        status, payload, _, _ = self.request("DELETE", f"/api/essays/{essay_id}", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertTrue(payload["deleted"])
        status, payload, _, _ = self.request("GET", f"/api/essays/{essay_id}", cookie=cookie)
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "essay_not_found")

    def test_full_word_workflow_and_csrf_checks(self):
        cookie = self.login_cookie()

        status, payload, _, _ = self.request(
            "POST",
            "/api/words",
            {"text": "study\ncurious, persistent", "entryDate": "2026-12-15", "today": "2026-12-15"},
            cookie=cookie,
        )
        self.assertEqual(status, 201)
        self.assertEqual(payload["addedCount"], 3)
        self.assertEqual(payload["duplicateCount"], 0)
        study = next(word for word in payload["words"] if word["word"] == "study")

        status, payload, _, _ = self.request(
            "POST",
            "/api/words",
            {"text": "study, focus", "entryDate": "2026-12-16", "today": "2026-12-15"},
            cookie=cookie,
        )
        self.assertEqual(status, 201)
        self.assertEqual(payload["addedCount"], 1)
        self.assertEqual(payload["duplicateCount"], 1)
        self.assertEqual(payload["duplicates"][0]["word"], "study")

        status, stats, _, _ = self.request("GET", "/api/stats?today=2026-12-15", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(stats["total"], 4)
        self.assertEqual(stats["todayCount"], 3)
        self.assertEqual(stats["dueCount"], 3)

        status, listing, _, _ = self.request(
            "GET", "/api/words?today=2026-12-15&q=stud&status=due", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertEqual([word["word"] for word in listing["words"]], ["study"])

        status, updated, _, _ = self.request(
            "PATCH",
            f"/api/words/{study['id']}",
            {"meaning": "学习；研究", "forms_extra": "studies, studying"},
            cookie=cookie,
        )
        self.assertEqual(status, 200)
        self.assertEqual(updated["meaning"], "学习；研究")

        lookup_fixture = {
            "word": "study",
            "phonetic": "/ˈstʌdi/",
            "audioUrl": "https://example.test/study-us.mp3",
            "translation": "学习；研究",
            "dictionary": {
                "translation": "学习；研究",
                "meanings": [
                    {
                        "partOfSpeech": "verb",
                        "partOfSpeechZh": "动词",
                        "definitions": [{"definition": "To learn about a subject."}],
                    }
                ],
                "examples": [{"en": "I study English every day.", "zh": "我每天学习英语。", "source": "Tatoeba"}],
                "synonyms": ["learn"],
                "antonyms": [],
                "audios": [{"label": "美音", "url": "https://example.test/study-us.mp3"}],
                "sourceUrls": ["https://en.wiktionary.org/wiki/study"],
                "license": {"name": "CC BY-SA 3.0", "url": "https://creativecommons.org/licenses/by-sa/3.0"},
            },
            "forms": {"verb": [{"label": "过去式", "values": ["studied"]}]},
            "lookupStatus": "ok",
            "lookedUpAt": "2026-12-15T12:00:00+00:00",
        }
        with mock.patch.object(dictionary, "fetch_word_data", return_value=lookup_fixture):
            status, looked_up, _, _ = self.request(
                "POST", f"/api/words/{study['id']}/lookup", {}, cookie=cookie
            )
        self.assertEqual(status, 200)
        self.assertEqual(looked_up["phonetic"], "/ˈstʌdi/")
        self.assertEqual(looked_up["lookupStatus"], "ok")
        self.assertEqual(looked_up["meaning"], "学习；研究")

        status, queue, _, _ = self.request(
            "GET", "/api/review/queue?today=2026-12-15&mode=due", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertEqual(queue["count"], 3)

        status, reviewed, _, _ = self.request(
            "POST",
            f"/api/words/{study['id']}/review",
            {"rating": "easy", "today": "2026-12-15"},
            cookie=cookie,
        )
        self.assertEqual(status, 200)
        self.assertEqual(reviewed["mastery"], 2)
        self.assertEqual(reviewed["nextReviewAt"], "2026-12-22")

        status, payload, _, _ = self.request(
            "PATCH",
            f"/api/words/{study['id']}",
            {"meaning": "跨站修改"},
            cookie=cookie,
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload["code"], "forbidden_origin")

        status, _, raw_csv, headers = self.request(
            "GET", "/api/export.csv?today=2026-12-15", cookie=cookie
        )
        self.assertEqual(status, 200)
        csv_text = raw_csv.decode("utf-8-sig")
        self.assertIn("单词", csv_text)
        self.assertIn("study", csv_text)
        self.assertIn("attachment;", headers.get("Content-Disposition", ""))

        status, payload, _, _ = self.request(
            "GET", "/api/export.json?today=2026-12-15", cookie=cookie
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["format"], "vocab-review-book/v1")

        focus = next(word for word in self.request("GET", "/api/words?q=focus&today=2026-12-15", cookie=cookie)[1]["words"])
        status, payload, _, _ = self.request("DELETE", f"/api/words/{focus['id']}", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertTrue(payload["deleted"])

        status, payload, _, _ = self.request("GET", "/api/words/99999", cookie=cookie)
        self.assertEqual(status, 404)

        status, payload, _, headers = self.request("POST", "/api/auth/logout", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers.get("Set-Cookie", ""))


class CloudServerTests(unittest.TestCase):
    class FakeCloudStore:
        def __init__(self):
            self.saved = []

        def load(self):
            return None

        def save(self, state):
            self.saved.append(state)

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.cloud = cls.FakeCloudStore()
        cls.server = app.create_server(
            "127.0.0.1",
            0,
            db_path=Path(cls.temp.name) / "cloud-server.db",
            password="cloud-pass",
            secret="cloud-test-secret",
            static_dir=ROOT / "static",
            cloud_store=cls.cloud,
        )
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.temp.cleanup()

    def request(self, method, path, body=None, cookie=None):
        headers = {"Accept": "application/json"}
        raw_body = None
        if body is not None:
            raw_body = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if cookie:
            headers["Cookie"] = cookie
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}", data=raw_body, method=method, headers=headers
        )
        try:
            response = urllib.request.urlopen(req, timeout=8)
        except urllib.error.HTTPError as exc:
            response = exc
        raw = response.read()
        response.close()
        payload = json.loads(raw.decode("utf-8")) if raw else {}
        return response.status, payload, response.headers

    def test_mutations_trigger_cloud_snapshots(self):
        status, payload, headers = self.request("POST", "/api/auth/login", {"password": "cloud-pass"})
        self.assertEqual(status, 200)
        cookie = headers["Set-Cookie"].split(";", 1)[0]

        status, health, _ = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["storage"], "supabase")
        self.assertTrue(health["cloudSync"]["enabled"])

        before = len(self.cloud.saved)
        status, added, _ = self.request(
            "POST", "/api/words",
            {"text": "cloudword", "entryDate": "2026-12-15", "today": "2026-12-15"},
            cookie=cookie,
        )
        self.assertEqual(status, 201)
        self.assertEqual(len(self.cloud.saved), before + 1)
        self.assertEqual(self.cloud.saved[-1]["words"][0]["word"], "cloudword")

        status, essay, _ = self.request(
            "POST", "/api/essays",
            {
                "entryDate": "2026-12-15", "title": "Cloud Essay",
                "content": "In my opinion, cloud storage is useful. For example, it keeps data safe. In conclusion, it is important.",
                "online": False,
            },
            cookie=cookie,
        )
        self.assertEqual(status, 201)
        self.assertEqual(self.cloud.saved[-1]["essays"][0]["title"], "Cloud Essay")

        word_id = added["words"][0]["id"]
        status, deleted, _ = self.request("DELETE", f"/api/words/{word_id}", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(self.cloud.saved[-1]["words"], [])
        self.assertEqual(len(self.cloud.saved[-1]["essays"]), 1)


if __name__ == "__main__":
    unittest.main()
