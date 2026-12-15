"""Online dictionary lookup and lightweight morphology helpers.

The application intentionally relies only on Python's standard library so the
same code can run locally and on a small public hosting instance.
"""

from __future__ import annotations

import html
import json
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any


USER_AGENT = "VocabReviewBook/1.0 (personal vocabulary review app)"
WORD_RE = re.compile(r"^[A-Za-z][A-Za-z' \-]{0,63}$")
CJK_RE = re.compile(r"[\u3400-\u9fff]")

POS_LABELS = {
    "noun": "名词",
    "verb": "动词",
    "adjective": "形容词",
    "adverb": "副词",
    "pronoun": "代词",
    "preposition": "介词",
    "conjunction": "连词",
    "interjection": "感叹词",
    "exclamation": "感叹词",
    "determiner": "限定词",
    "article": "冠词",
    "numeral": "数词",
    "auxiliary verb": "助动词",
    "modal verb": "情态动词",
    "proper noun": "专有名词",
}


def clean_display_word(raw: Any) -> str:
    """Clean user input while preserving its display casing."""
    text = unicodedata.normalize("NFKC", str(raw or ""))
    text = text.replace("’", "'").replace("‘", "'")
    text = re.sub(r"\s+", " ", text).strip(" -")
    return text


def normalize_word(raw: Any) -> str | None:
    """Return a lowercase lookup key, or None for invalid English words/phrases."""
    text = clean_display_word(raw)
    if not text or not WORD_RE.fullmatch(text):
        return None
    return text.lower()


def parse_words_text(text: str) -> list[tuple[str, str]]:
    """Split batch input by lines, commas, or semicolons.

    Spaces are deliberately not delimiters because phrases such as "look after"
    are valid vocabulary entries. Returns unique (display, normalized) pairs.
    """
    chunks = re.split(r"[,，;；\r\n]+", str(text or ""))
    result: list[tuple[str, str]] = []
    seen: set[str] = set()
    for chunk in chunks:
        display = clean_display_word(chunk)
        key = normalize_word(display)
        if not key or key in seen:
            continue
        seen.add(key)
        result.append((display, key))
    return result


# ---------------------------------------------------------------------------
# Morphology helpers
# ---------------------------------------------------------------------------

IRREGULAR_NOUNS = {
    "man": "men", "woman": "women", "child": "children", "person": "people",
    "foot": "feet", "tooth": "teeth", "mouse": "mice", "goose": "geese",
    "ox": "oxen", "leaf": "leaves", "life": "lives", "knife": "knives",
    "wife": "wives", "wolf": "wolves", "half": "halves", "shelf": "shelves",
    "thief": "thieves", "loaf": "loaves", "medium": "media", "datum": "data",
    "analysis": "analyses", "crisis": "crises", "basis": "bases",
    "phenomenon": "phenomena", "criterion": "criteria", "thesis": "theses",
    "hypothesis": "hypotheses", "cactus": "cacti", "focus": "foci",
    "index": "indices", "quiz": "quizzes",
}

# base: (third-person singular, present participle, past, past participle)
IRREGULAR_VERBS: dict[str, tuple[str, str, str, str]] = {
    "be": ("is", "being", "was/were", "been"),
    "have": ("has", "having", "had", "had"),
    "do": ("does", "doing", "did", "done"),
    "go": ("goes", "going", "went", "gone"),
    "say": ("says", "saying", "said", "said"),
    "get": ("gets", "getting", "got", "gotten/got"),
    "make": ("makes", "making", "made", "made"),
    "know": ("knows", "knowing", "knew", "known"),
    "think": ("thinks", "thinking", "thought", "thought"),
    "take": ("takes", "taking", "took", "taken"),
    "see": ("sees", "seeing", "saw", "seen"),
    "come": ("comes", "coming", "came", "come"),
    "give": ("gives", "giving", "gave", "given"),
    "find": ("finds", "finding", "found", "found"),
    "tell": ("tells", "telling", "told", "told"),
    "become": ("becomes", "becoming", "became", "become"),
    "leave": ("leaves", "leaving", "left", "left"),
    "feel": ("feels", "feeling", "felt", "felt"),
    "bring": ("brings", "bringing", "brought", "brought"),
    "begin": ("begins", "beginning", "began", "begun"),
    "keep": ("keeps", "keeping", "kept", "kept"),
    "hold": ("holds", "holding", "held", "held"),
    "write": ("writes", "writing", "wrote", "written"),
    "stand": ("stands", "standing", "stood", "stood"),
    "hear": ("hears", "hearing", "heard", "heard"),
    "let": ("lets", "letting", "let", "let"),
    "mean": ("means", "meaning", "meant", "meant"),
    "set": ("sets", "setting", "set", "set"),
    "meet": ("meets", "meeting", "met", "met"),
    "run": ("runs", "running", "ran", "run"),
    "pay": ("pays", "paying", "paid", "paid"),
    "sit": ("sits", "sitting", "sat", "sat"),
    "speak": ("speaks", "speaking", "spoke", "spoken"),
    "lie": ("lies", "lying", "lay", "lain"),
    "lay": ("lays", "laying", "laid", "laid"),
    "lead": ("leads", "leading", "led", "led"),
    "read": ("reads", "reading", "read", "read"),
    "grow": ("grows", "growing", "grew", "grown"),
    "lose": ("loses", "losing", "lost", "lost"),
    "fall": ("falls", "falling", "fell", "fallen"),
    "send": ("sends", "sending", "sent", "sent"),
    "build": ("builds", "building", "built", "built"),
    "understand": ("understands", "understanding", "understood", "understood"),
    "draw": ("draws", "drawing", "drew", "drawn"),
    "break": ("breaks", "breaking", "broke", "broken"),
    "spend": ("spends", "spending", "spent", "spent"),
    "cut": ("cuts", "cutting", "cut", "cut"),
    "rise": ("rises", "rising", "rose", "risen"),
    "drive": ("drives", "driving", "drove", "driven"),
    "buy": ("buys", "buying", "bought", "bought"),
    "wear": ("wears", "wearing", "wore", "worn"),
    "choose": ("chooses", "choosing", "chose", "chosen"),
    "eat": ("eats", "eating", "ate", "eaten"),
    "fly": ("flies", "flying", "flew", "flown"),
    "forget": ("forgets", "forgetting", "forgot", "forgotten"),
    "forgive": ("forgives", "forgiving", "forgave", "forgiven"),
    "freeze": ("freezes", "freezing", "froze", "frozen"),
    "hide": ("hides", "hiding", "hid", "hidden"),
    "ride": ("rides", "riding", "rode", "ridden"),
    "ring": ("rings", "ringing", "rang", "rung"),
    "shake": ("shakes", "shaking", "shook", "shaken"),
    "sing": ("sings", "singing", "sang", "sung"),
    "sink": ("sinks", "sinking", "sank", "sunk"),
    "steal": ("steals", "stealing", "stole", "stolen"),
    "swim": ("swims", "swimming", "swam", "swum"),
    "throw": ("throws", "throwing", "threw", "thrown"),
    "wake": ("wakes", "waking", "woke", "woken"),
    "teach": ("teaches", "teaching", "taught", "taught"),
    "catch": ("catches", "catching", "caught", "caught"),
    "fight": ("fights", "fighting", "fought", "fought"),
    "seek": ("seeks", "seeking", "sought", "sought"),
    "sell": ("sells", "selling", "sold", "sold"),
    "shine": ("shines", "shining", "shone", "shone"),
    "shoot": ("shoots", "shooting", "shot", "shot"),
    "show": ("shows", "showing", "showed", "shown"),
    "shut": ("shuts", "shutting", "shut", "shut"),
    "sleep": ("sleeps", "sleeping", "slept", "slept"),
    "slide": ("slides", "sliding", "slid", "slid"),
    "smell": ("smells", "smelling", "smelled", "smelled"),
    "spell": ("spells", "spelling", "spelled", "spelled"),
    "spread": ("spreads", "spreading", "spread", "spread"),
    "stick": ("sticks", "sticking", "stuck", "stuck"),
    "strike": ("strikes", "striking", "struck", "struck"),
    "sweep": ("sweeps", "sweeping", "swept", "swept"),
    "swing": ("swings", "swinging", "swung", "swung"),
    "tear": ("tears", "tearing", "tore", "torn"),
    "win": ("wins", "winning", "won", "won"),
    "wind": ("winds", "winding", "wound", "wound"),
}

DOUBLE_FINAL = {
    "admit", "begin", "chat", "commit", "control", "cut", "drop", "forget",
    "get", "hit", "let", "occur", "permit", "plan", "prefer", "put", "refer",
    "regret", "rob", "run", "set", "shop", "shut", "sit", "stop", "swim",
    "travel", "win",
}

IRREGULAR_ADJECTIVES = {
    "good": ("better", "best"),
    "bad": ("worse", "worst"),
    "ill": ("worse", "worst"),
    "far": ("farther/further", "farthest/furthest"),
    "little": ("less", "least"),
    "many": ("more", "most"),
    "much": ("more", "most"),
    "old": ("older/elder", "oldest/eldest"),
}


def _vowel_group_count(word: str) -> int:
    return len(re.findall(r"[aeiou]+", word.lower()))


def _should_double_final(word: str) -> bool:
    word = word.lower()
    if word in DOUBLE_FINAL:
        return True
    return bool(
        _vowel_group_count(word) == 1
        and re.search(r"[^aeiou][aeiou][^aeiouwxyr]$", word)
    )


def _pluralize(word: str) -> str:
    lower = word.lower()
    if lower in IRREGULAR_NOUNS:
        return IRREGULAR_NOUNS[lower]
    if lower.endswith("y") and len(lower) > 1 and lower[-2] not in "aeiou":
        return lower[:-1] + "ies"
    if lower.endswith(("s", "x", "z", "ch", "sh")):
        return lower + "es"
    if lower.endswith("o") and lower in {"tomato", "potato", "hero", "echo", "torpedo", "veto"}:
        return lower + "es"
    if lower.endswith("fe") and lower in {"life", "knife", "wife"}:
        return lower[:-2] + "ves"
    if lower.endswith("f") and lower in {"leaf", "half", "shelf", "thief", "loaf", "self"}:
        return lower[:-1] + "ves"
    return lower + "s"


def _third_person(word: str) -> str:
    lower = word.lower()
    if lower in IRREGULAR_VERBS:
        return IRREGULAR_VERBS[lower][0]
    if lower.endswith("y") and len(lower) > 1 and lower[-2] not in "aeiou":
        return lower[:-1] + "ies"
    if lower.endswith(("s", "x", "z", "ch", "sh", "o")):
        return lower + "es"
    return lower + "s"


def _present_participle(word: str) -> str:
    lower = word.lower()
    if lower in IRREGULAR_VERBS:
        return IRREGULAR_VERBS[lower][1]
    if lower.endswith("ie"):
        return lower[:-2] + "ying"
    if lower.endswith("e") and not lower.endswith(("ee", "oe", "ye")):
        return lower[:-1] + "ing"
    if _should_double_final(lower):
        return lower + lower[-1] + "ing"
    return lower + "ing"


def _past_forms(word: str) -> tuple[str, str]:
    lower = word.lower()
    if lower in IRREGULAR_VERBS:
        return IRREGULAR_VERBS[lower][2], IRREGULAR_VERBS[lower][3]
    if lower.endswith("y") and len(lower) > 1 and lower[-2] not in "aeiou":
        past = lower[:-1] + "ied"
    elif lower.endswith("e"):
        past = lower + "d"
    elif _should_double_final(lower):
        past = lower + lower[-1] + "ed"
    else:
        past = lower + "ed"
    return past, past


def _comparative_forms(word: str) -> tuple[str, str]:
    lower = word.lower()
    if lower in IRREGULAR_ADJECTIVES:
        return IRREGULAR_ADJECTIVES[lower]
    if _vowel_group_count(lower) > 2 or len(lower) > 9:
        return f"more {lower}", f"most {lower}"
    if lower.endswith("y") and len(lower) > 1 and lower[-2] not in "aeiou":
        stem = lower[:-1]
        return stem + "ier", stem + "iest"
    if lower.endswith("e"):
        return lower + "r", lower + "st"
    if _should_double_final(lower):
        return lower + lower[-1] + "er", lower + lower[-1] + "est"
    if _vowel_group_count(lower) <= 1:
        return lower + "er", lower + "est"
    return f"more {lower}", f"most {lower}"


def _adverb_form(word: str) -> str | None:
    lower = word.lower()
    if lower == "good":
        return "well"
    if lower in {"fast", "hard", "late", "early", "high", "low", "near", "far", "straight"}:
        return None
    if lower.endswith("y") and len(lower) > 1 and lower[-2] not in "aeiou":
        return lower[:-1] + "ily"
    if lower.endswith("le"):
        return lower[:-1] + "y"
    if lower.endswith("ic"):
        return lower + "ally"
    if lower.endswith("ll"):
        return lower + "y"
    return lower + "ly"


def generate_forms(word: str, parts_of_speech: set[str] | list[str]) -> dict[str, list[dict[str, Any]]]:
    """Generate common inflections according to dictionary parts of speech.

    These are assisted suggestions; learners can append their own forms for
    irregular or subject-specific cases.
    """
    lower = clean_display_word(word).lower()
    if not lower or " " in lower or not lower.isalpha():
        return {}
    pos = {p.lower() for p in parts_of_speech}
    groups: dict[str, list[dict[str, Any]]] = {}

    if "noun" in pos:
        groups["noun"] = [{"label": "复数", "values": [_pluralize(lower)]}]

    if "verb" in pos:
        past, past_participle = _past_forms(lower)
        groups["verb"] = [
            {"label": "第三人称单数", "values": [_third_person(lower)]},
            {"label": "现在分词", "values": [_present_participle(lower)]},
            {"label": "过去式", "values": [past]},
            {"label": "过去分词", "values": [past_participle]},
        ]

    if "adjective" in pos:
        comparative, superlative = _comparative_forms(lower)
        groups["adjective"] = [
            {"label": "比较级", "values": [comparative]},
            {"label": "最高级", "values": [superlative]},
        ]
        adverb = _adverb_form(lower)
        if adverb and adverb != lower:
            groups["adjective"].append({"label": "副词形式", "values": [adverb]})

    return groups


def flatten_form_values(forms: Any) -> list[str]:
    values: list[str] = []
    seen: set[str] = set()
    if not isinstance(forms, dict):
        return values
    for groups in forms.values():
        if not isinstance(groups, list):
            continue
        for group in groups:
            if not isinstance(group, dict):
                continue
            raw_values = group.get("values", [])
            if isinstance(raw_values, str):
                raw_values = [raw_values]
            for value in raw_values:
                for piece in str(value).split("/"):
                    piece = piece.strip()
                    if piece and piece.lower() not in seen:
                        seen.add(piece.lower())
                        values.append(piece)
    return values


# ---------------------------------------------------------------------------
# Upstream API calls
# ---------------------------------------------------------------------------


def _get_json(url: str, timeout: float = 9.0) -> Any:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = response.read(2_000_000)
        return json.loads(payload.decode("utf-8"))


def _audio_label(url: str) -> str:
    lower = url.lower()
    if any(token in lower for token in ("-uk.", "_uk_", "-gb.", "_gb_")):
        return "英音"
    if any(token in lower for token in ("-us.", "_us_", "-usa.", "_usa_")):
        return "美音"
    if any(token in lower for token in ("-au.", "_au_")):
        return "澳音"
    return "发音"


def parse_dictionary_entries(entries: list[dict[str, Any]], word: str = "") -> dict[str, Any]:
    """Reduce a Free Dictionary API response to the fields used by the UI."""
    phonetic = ""
    audios: list[dict[str, str]] = []
    seen_audio: set[str] = set()
    meanings_by_pos: dict[str, dict[str, Any]] = {}
    examples: list[str] = []
    synonyms: list[str] = []
    antonyms: list[str] = []
    source_urls: list[str] = []
    license_info: dict[str, str] = {}

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if not phonetic and isinstance(entry.get("phonetic"), str):
            phonetic = entry["phonetic"].strip()

        for item in entry.get("phonetics", []) or []:
            if not isinstance(item, dict):
                continue
            if not phonetic and isinstance(item.get("text"), str) and item["text"].strip():
                phonetic = item["text"].strip()
            audio = str(item.get("audio") or "").strip()
            if audio.startswith("//"):
                audio = "https:" + audio
            if audio.startswith(("http://", "https://")) and audio not in seen_audio:
                seen_audio.add(audio)
                audios.append({"label": _audio_label(audio), "url": audio})

        for meaning in entry.get("meanings", []) or []:
            if not isinstance(meaning, dict):
                continue
            pos = str(meaning.get("partOfSpeech") or "other").strip().lower()
            pos_bucket = meanings_by_pos.setdefault(
                pos,
                {
                    "partOfSpeech": pos,
                    "partOfSpeechZh": POS_LABELS.get(pos, pos or "释义"),
                    "definitions": [],
                    "_seen": set(),
                },
            )
            for definition in meaning.get("definitions", []) or []:
                if not isinstance(definition, dict):
                    continue
                text = re.sub(r"\s+", " ", str(definition.get("definition") or "")).strip()
                if not text or text.lower() in pos_bucket["_seen"]:
                    continue
                pos_bucket["_seen"].add(text.lower())
                example = re.sub(r"\s+", " ", str(definition.get("example") or "")).strip()
                if example and example not in examples:
                    examples.append(example)
                if len(pos_bucket["definitions"]) < 4:
                    item = {"definition": text}
                    if example:
                        item["example"] = example
                    pos_bucket["definitions"].append(item)

            for key, target in (("synonyms", synonyms), ("antonyms", antonyms)):
                for value in meaning.get(key, []) or []:
                    value = str(value).strip()
                    if value and value.lower() not in {v.lower() for v in target}:
                        target.append(value)

        for value in entry.get("sourceUrls", []) or []:
            value = str(value).strip()
            if value and value not in source_urls:
                source_urls.append(value)
        if not license_info and isinstance(entry.get("license"), dict):
            lic = entry["license"]
            license_info = {
                "name": str(lic.get("name") or ""),
                "url": str(lic.get("url") or ""),
            }

    meanings: list[dict[str, Any]] = []
    for bucket in list(meanings_by_pos.values())[:5]:
        bucket.pop("_seen", None)
        if bucket["definitions"]:
            meanings.append(bucket)

    return {
        "phonetic": phonetic,
        "audios": audios[:5],
        "meanings": meanings,
        "dictionaryExamples": examples[:10],
        "synonyms": synonyms[:15],
        "antonyms": antonyms[:8],
        "sourceUrls": source_urls[:3],
        "license": license_info,
    }


def _fetch_dictionary(word: str) -> tuple[list[dict[str, Any]] | None, str]:
    encoded = urllib.parse.quote(word, safe="'")
    url = f"https://api.dictionaryapi.dev/api/v2/entries/en/{encoded}"
    try:
        data = _get_json(url, timeout=9.0)
        if isinstance(data, list):
            return data, "ok"
        return None, "not_found"
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None, "not_found"
        return None, "error"
    except Exception:
        return None, "error"


def _fetch_translation(word: str) -> str:
    params = urllib.parse.urlencode({"q": word, "langpair": "en|zh-CN"})
    url = f"https://api.mymemory.translated.net/get?{params}"
    try:
        data = _get_json(url, timeout=8.0)
        text = html.unescape(str(data.get("responseData", {}).get("translatedText") or ""))
        text = re.sub(r"\s+", " ", text).strip().strip('"')
        if text and text.lower() != word.lower() and CJK_RE.search(text) and len(text) <= 160:
            return text
    except Exception:
        pass
    return ""


def _translation_text(item: dict[str, Any]) -> str:
    lang = str(item.get("lang") or "").lower()
    if lang in {"cmn", "zho", "chi", "zho-cn", "cmn-hans"} or lang.startswith("cmn"):
        text = re.sub(r"\s+", " ", str(item.get("text") or "")).strip()
        if text and CJK_RE.search(text):
            return text
    return ""


def _fetch_tatoeba_examples(word: str) -> list[dict[str, str]]:
    params = urllib.parse.urlencode(
        {
            "from": "eng",
            "query": word,
            "trans_filter": "limit",
            "trans_to": "cmn",
            "word_count_min": "3",
            "word_count_max": "16",
            "sort": "relevance",
        }
    )
    url = f"https://tatoeba.org/en/api_v0/search?{params}"
    try:
        data = _get_json(url, timeout=10.0)
    except Exception:
        return []

    with_translation: list[dict[str, str]] = []
    without_translation: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in data.get("results", []) or []:
        if not isinstance(item, dict):
            continue
        sentence = re.sub(r"\s+", " ", str(item.get("text") or "")).strip()
        if not sentence or sentence.lower() in seen or len(sentence) > 190:
            continue
        seen.add(sentence.lower())
        translations = item.get("translations") or []
        chinese_text = ""
        groups = translations if translations and isinstance(translations[0], list) else [translations]
        for group in groups:
            if not isinstance(group, list):
                continue
            for translation in group:
                if isinstance(translation, dict):
                    chinese_text = _translation_text(translation)
                    if chinese_text:
                        break
            if chinese_text:
                break
        sentence_id = item.get("id")
        entry = {
            "en": sentence,
            "zh": chinese_text,
            "source": "Tatoeba",
            "sourceUrl": f"https://tatoeba.org/en/sentences/show/{sentence_id}" if sentence_id else "https://tatoeba.org/",
            "license": "CC BY 2.0 FR",
        }
        if chinese_text:
            with_translation.append(entry)
        else:
            without_translation.append(entry)

    combined = with_translation[:5]
    if len(combined) < 5:
        combined.extend(without_translation[: 5 - len(combined)])
    return combined


def fetch_word_data(word: str) -> dict[str, Any]:
    """Fetch definitions, pronunciation, Chinese gloss, examples, and forms.

    Network failures are represented in ``lookupStatus`` instead of raising, so
    a word can always be saved first and enriched later.
    """
    key = normalize_word(word)
    if not key:
        raise ValueError("请输入有效的英文单词或短语")

    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="vocab-lookup") as pool:
        dictionary_future = pool.submit(_fetch_dictionary, key)
        translation_future = pool.submit(_fetch_translation, key)
        examples_future = pool.submit(_fetch_tatoeba_examples, key)

        raw_entries, dictionary_status = dictionary_future.result()
        translation = translation_future.result()
        tatoeba_examples = examples_future.result()

    parsed: dict[str, Any] = {
        "phonetic": "",
        "audios": [],
        "meanings": [],
        "dictionaryExamples": [],
        "synonyms": [],
        "antonyms": [],
        "sourceUrls": [],
        "license": {},
    }
    if raw_entries:
        parsed = parse_dictionary_entries(raw_entries, key)

    pos = {m.get("partOfSpeech", "") for m in parsed.get("meanings", []) if isinstance(m, dict)}
    forms = generate_forms(key, pos)

    examples = tatoeba_examples
    if not examples:
        source_url = parsed.get("sourceUrls", [""])[0] if parsed.get("sourceUrls") else ""
        examples = [
            {
                "en": sentence,
                "zh": "",
                "source": "Free Dictionary API",
                "sourceUrl": source_url,
                "license": parsed.get("license", {}).get("name", ""),
            }
            for sentence in parsed.get("dictionaryExamples", [])[:5]
        ]

    audios = parsed.get("audios", [])
    main_audio = audios[0]["url"] if audios else ""
    if parsed.get("meanings") and dictionary_status == "ok":
        lookup_status = "ok"
    elif translation or examples or parsed.get("meanings"):
        lookup_status = "partial"
    elif dictionary_status == "not_found":
        lookup_status = "not_found"
    else:
        lookup_status = "error"

    return {
        "word": key,
        "phonetic": parsed.get("phonetic", ""),
        "audioUrl": main_audio,
        "translation": translation,
        "dictionary": {
            "meanings": parsed.get("meanings", []),
            "examples": examples,
            "synonyms": parsed.get("synonyms", []),
            "antonyms": parsed.get("antonyms", []),
            "audios": audios,
            "sourceUrls": parsed.get("sourceUrls", []),
            "license": parsed.get("license", {}),
        },
        "forms": forms,
        "lookupStatus": lookup_status,
        "lookedUpAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def build_search_links(word: str) -> dict[str, str]:
    """Return public dictionary/search links for the word."""
    encoded = urllib.parse.quote_plus(word)
    encoded_path = urllib.parse.quote(word, safe="")
    return {
        "bing": f"https://www.bing.com/search?q={encoded}+example+sentences",
        "cambridge": f"https://dictionary.cambridge.org/dictionary/english-chinese-simplified/{encoded_path}",
        "youdao": f"https://dict.youdao.com/result?word={encoded}&lang=en",
    }
