"""CET-4 argumentative essay grader and reviser.

The scorer follows the public CET-4 writing rubric (15-point scale) and adds
 online grammar checking through LanguageTool when available. If the online
service is unavailable, deterministic local checks keep the feature usable.
"""

from __future__ import annotations

import html
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from typing import Any


MAX_ESSAY_CHARS = 12_000
TARGET_MIN_WORDS = 120
TARGET_MAX_WORDS = 180

STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "if", "so", "because", "as", "of",
    "to", "in", "on", "at", "for", "from", "by", "with", "about", "into", "over",
    "after", "before", "between", "under", "through", "during", "without", "within",
    "is", "are", "was", "were", "be", "been", "being", "am", "do", "does", "did",
    "have", "has", "had", "will", "would", "can", "could", "should", "may", "might",
    "must", "shall", "this", "that", "these", "those", "it", "its", "they", "them",
    "their", "theirs", "we", "us", "our", "ours", "you", "your", "yours", "he", "him",
    "his", "she", "her", "hers", "i", "me", "my", "mine", "who", "whom", "whose",
    "which", "what", "when", "where", "why", "how", "not", "no", "nor", "too", "very",
    "also", "just", "only", "than", "then", "there", "here", "some", "any", "many",
    "much", "more", "most", "other", "others", "such", "each", "every", "all", "both",
    "few", "several", "one", "two", "first", "second", "third", "people", "person",
    "thing", "things", "make", "makes", "made", "get", "gets", "got", "take", "takes",
    "took", "use", "uses", "used", "using", "become", "becomes", "became", "need",
    "needs", "want", "wants", "think", "thinks", "believe", "believes", "argue",
    "argues", "say", "says", "said", "well", "really", "quite", "rather", "still",
    "even", "though", "although", "however", "therefore", "thus", "while", "whether",
}

ACADEMIC_WORDS = {
    "advantage", "disadvantage", "benefit", "beneficial", "drawback", "significant",
    "significance", "essential", "crucial", "vital", "phenomenon", "perspective",
    "consequently", "furthermore", "moreover", "nevertheless", "nonetheless", "whereas",
    "despite", "impact", "influence", "contribute", "enhance", "promote", "ensure",
    "sustainable", "sustainability", "efficiency", "efficient", "responsibility",
    "responsible", "evidence", "demonstrate", "illustrate", "analyze", "analyse",
    "emphasize", "potential", "challenge", "opportunity", "solution", "measure",
    "policy", "individual", "society", "social", "economic", "environment", "environmental",
    "educational", "technology", "technological", "development", "development", "improve",
    "improvement", "cultivate", "critical", "awareness", "aware", "conclusion", "conclude",
    "argument", "argumentative", "foundation", "fundamental", "comprehensive", "effective",
    "effectively", "appropriate", "appropriate", "reasonable", "perspective", "priority",
    "balance", "balanced", "cooperation", "competition", "innovation", "innovative",
    "initiative", "consequence", "positive", "negative", "obstacle", "barrier", "approach",
    "strategy", "implement", "implementation", "participate", "participation", "guarantee",
    "maintain", "preserve", "protect", "protection", "resource", "efficiently", "inevitable",
    "undoubtedly", "considerable", "substantial", "remarkable", "profound", "necessary",
    "necessity", "independent", "independence", "confidence", "confident", "discipline",
    "pressure", "motivation", "motivate", "encourage", "encouragement", "broaden", "horizon",
    "persistent", "persistence", "diligent", "diligence", "efficiently", "unavoidable",
}

TRANSITION_PHRASES = [
    "however", "therefore", "moreover", "furthermore", "in addition", "for example",
    "for instance", "firstly", "first of all", "to begin with", "secondly", "thirdly",
    "on the other hand", "in contrast", "as a result", "consequently", "finally",
    "in conclusion", "to conclude", "in summary", "all in all", "nevertheless",
    "admittedly", "besides", "meanwhile", "thus", "hence", "overall", "from my perspective",
    "in short", "taken together", "in other words",
]
SEQUENCE_MARKERS = [
    "first", "firstly", "first of all", "to begin with", "second", "secondly", "third",
    "thirdly", "next", "then", "finally", "last but not least",
]
CONTRAST_MARKERS = [
    "however", "on the other hand", "in contrast", "nevertheless", "nonetheless",
    "admittedly", "although", "though", "while", "whereas", "despite",
]
CAUSE_MARKERS = [
    "therefore", "thus", "consequently", "as a result", "hence", "because", "since",
]
CONCLUSION_PATTERNS = [
    r"\bin conclusion\b", r"\bto conclude\b", r"\bin summary\b", r"\ball in all\b",
    r"\bin short\b", r"\btaken together\b", r"\boverall\b", r"\bto sum up\b",
]
THESIS_PATTERNS = [
    r"\b(?:i|we)\s+(?:strongly\s+)?(?:believe|think|argue|hold|contend|maintain)\b",
    r"\b(?:in my (?:opinion|view)|from my perspective|as far as i am concerned)\b",
    r"\b(?:it is|it's)\s+(?:important|necessary|essential|vital|clear|obvious)\b",
    r"\bthere is no doubt\b", r"\bthe purpose of this essay\b", r"\bthis essay (?:argues|holds|aims)\b",
    r"\b(?:we|students|people|colleges|schools|parents|government|individuals)\s+(?:should|must|ought to)\b",
    r"\bplays?\s+an?\s+(?:important|vital|significant|crucial)\s+role\b",
]
SUPPORT_PATTERNS = [
    r"\bfor example\b", r"\bfor instance\b", r"\bsuch as\b", r"\ba case in point\b",
    r"\btake\b.{0,45}\bas an example\b", r"\baccording to\b", r"\b(?:research|studies|survey|data)\s+(?:show|shows|suggest|suggests|indicate|indicates)\b",
    r"\bstatistics\b", r"\bin my (?:experience|view)\b", r"\bfor one thing\b", r"\bto illustrate\b",
]
COUNTER_PATTERNS = [
    r"\bon the other hand\b", r"\badmittedly\b", r"\bopponents?\b", r"\bcritics?\b",
    r"\bsome people (?:may )?(?:argue|believe|think|claim)\b", r"\bwhile it is true\b",
    r"\balthough\b", r"\bhowever\b", r"\bnevertheless\b",
]

KEYWORD_VARIANTS = {
    "importance": ["important", "significance", "significant", "vital", "essential"],
    "important": ["importance", "significance", "significant", "vital", "essential"],
    "reading": ["read", "reader", "readers"],
    "education": ["educational", "educate", "learning", "learn"],
    "technology": ["technological", "technologies"],
    "environment": ["environmental", "environmental protection"],
    "health": ["healthy", "healthier"],
    "friendship": ["friends", "friend"],
    "success": ["successful", "succeed"],
    "failure": ["fail", "failed"],
    "money": ["financial", "income", "wealth"],
    "work": ["working", "job", "jobs", "career"],
    "study": ["studying", "learn", "learning"],
    "learning": ["learn", "study", "studying"],
    "online": ["internet", "digital"],
    "internet": ["online", "digital"],
    "social": ["society"],
    "society": ["social"],
}

COMMON_MISSPELLINGS = {
    "enviroment": "environment", "goverment": "government", "knowlege": "knowledge",
    "studing": "studying", "becuase": "because", "beacuse": "because", "importent": "important",
    "develope": "develop", "sucess": "success", "succesful": "successful", "responsability": "responsibility",
    "oppurtunity": "opportunity", "oportunity": "opportunity", "benifit": "benefit", "neccessary": "necessary",
    "necesary": "necessary", "recieve": "receive", "acheive": "achieve", "beleive": "believe",
    "definately": "definitely", "seperate": "separate", "adress": "address", "arguement": "argument",
    "comunicate": "communicate", "experiance": "experience", "independant": "independent",
    "persaude": "persuade", "recomend": "recommend", "society": "society", "tommorow": "tomorrow",
    "writting": "writing", "readed": "read", "choosed": "chose", "alot": "a lot",
}

CONTRACTIONS = [
    (r"\bcan't\b", "cannot"), (r"\bwon't\b", "will not"), (r"\bshan't\b", "shall not"),
    (r"\bdon't\b", "do not"), (r"\bdoesn't\b", "does not"), (r"\bdidn't\b", "did not"),
    (r"\bisn't\b", "is not"), (r"\baren't\b", "are not"), (r"\bwasn't\b", "was not"),
    (r"\bweren't\b", "were not"), (r"\bhaven't\b", "have not"), (r"\bhasn't\b", "has not"),
    (r"\bhadn't\b", "had not"), (r"\bwouldn't\b", "would not"), (r"\bcouldn't\b", "could not"),
    (r"\bshouldn't\b", "should not"), (r"\bmustn't\b", "must not"), (r"\bit's\b", "it is"),
    (r"\bthat's\b", "that is"), (r"\bthere's\b", "there is"), (r"\bthey're\b", "they are"),
    (r"\bwe're\b", "we are"), (r"\byou're\b", "you are"), (r"\bi'm\b", "I am"),
    (r"\bthey've\b", "they have"), (r"\bwe've\b", "we have"), (r"\bi've\b", "I have"),
    (r"\bthey'll\b", "they will"), (r"\bwe'll\b", "we will"), (r"\bi'll\b", "I will"),
]

SAFE_UPGRADES = [
    (r"\bwith the development of science and technology\b", "as science and technology advance"),
    (r"\bwith the development of society\b", "as society advances"),
    (r"\bevery coin has two sides\b", "this issue has both merits and drawbacks"),
    (r"\bmore and more people\b", "an increasing number of people"),
    (r"\blots of\b", "many"),
    (r"\bvery important\b", "vital"),
    (r"\bvery difficult\b", "challenging"),
    (r"\bvery necessary\b", "essential"),
    (r"\bin my opinion\b", "from my perspective"),
    (r"\bi think\b", "I believe"),
    (r"\bmany people think\b", "many people believe"),
    (r"\bget better\b", "improve"),
    (r"\bbecause of the fact that\b", "because"),
    (r"\bdue to the fact that\b", "because"),
    (r"\bfirst of all\b", "first and foremost"),
    (r"\bin a word\b", "in short"),
]

WEAK_PATTERNS = [
    (r"\bvery\b", "very", "可用更精确的形容词或副词替代"),
    (r"\ba lot of\b", "a lot of", "书面语可用 numerous / a considerable amount of"),
    (r"\blots of\b", "lots of", "书面语可用 many / much / numerous"),
    (r"\bgood\b", "good", "可换用 beneficial / effective / valuable 等更具体的词"),
    (r"\bbad\b", "bad", "可换用 harmful / detrimental / unfavorable 等更具体的词"),
    (r"\bthings?\b", "thing(s)", "可换成更具体的名词"),
    (r"\bevery coin has two sides\b", "every coin has two sides", "模板化表达，建议直接说明利弊"),
    (r"\bwith the development of\b", "with the development of", "可改用更简洁的动词表达"),
    (r"\bpeople think\b", "people think", "可用 it is widely believed that / many people believe"),
]

CATEGORY_ZH = {
    "GRAMMAR": "语法", "TYPOS": "拼写", "PUNCTUATION": "标点", "CASING": "大小写",
    "STYLE": "表达", "REDUNDANCY": "冗余", "CONFUSED_WORDS": "易混词",
    "TYPOGRAPHY": "格式", "PLAIN_ENGLISH": "简洁表达", "COLLOCATIONS": "搭配",
    "SEMANTICS": "语义", "MISC": "语言",
}

GRAMMAR_ISSUE_TYPES = {"grammar", "spelling", "punctuation", "casing"}
LT_COMPLEMENT_RULES = {
    "local_although_but", "local_because_so", "local_double_comparative", "local_there_have",
    "local_modal_to", "local_fragment", "local_end_punct", "local_contraction", "local_weak_phrase",
    "local_overlong_sentence",
}


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _round_half(value: float) -> float:
    return round(value * 2.0) / 2.0


def _word_tokens(text: str) -> list[str]:
    return re.findall(r"[A-Za-z]+(?:['’\-][A-Za-z]+)*", text or "")


def _lemma(word: str) -> str:
    word = word.lower().replace("’", "'")
    if word.endswith("'s"):
        word = word[:-2]
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 5 and word.endswith("ing"):
        base = word[:-3]
        if len(base) > 2 and base[-1] == base[-2] and base[-1] not in "lsz":
            base = base[:-1]
        if len(base) > 2 and base.endswith(("at", "bl")):
            base += "e"
        return base
    if len(word) > 4 and word.endswith("ied"):
        return word[:-3] + "y"
    if len(word) > 5 and word.endswith("ed"):
        base = word[:-2]
        if len(base) > 2 and base[-1] == base[-2]:
            base = base[:-1]
        if len(base) > 2 and base.endswith(("at", "bl")):
            base += "e"
        return base
    if len(word) > 4 and word.endswith("es") and word[:-2].endswith(("s", "x", "z", "ch", "sh", "o")):
        return word[:-2]
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    if len(word) > 5 and word.endswith("ly"):
        return word[:-2]
    return word


def _split_paragraphs(text: str) -> list[str]:
    normalized = re.sub(r"\r\n?", "\n", text.strip())
    if not normalized:
        return []
    parts = [part.strip() for part in re.split(r"\n\s*\n+", normalized) if part.strip()]
    if len(parts) == 1 and "\n" in normalized:
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        if len(lines) >= 2 and sum(len(_word_tokens(line)) for line in lines) / len(lines) >= 18:
            parts = lines
    return parts


def _split_sentences(text: str, paragraphs: list[str] | None = None) -> list[str]:
    paragraphs = paragraphs if paragraphs is not None else _split_paragraphs(text)
    sentences: list[str] = []
    for paragraph in paragraphs:
        flat = re.sub(r"\s+", " ", paragraph).strip()
        if not flat:
            continue
        pieces = re.split(r"(?<=[.!?])[\"”’')\]]*\s+", flat)
        for piece in pieces:
            piece = piece.strip()
            if piece and _word_tokens(piece):
                sentences.append(piece)
    return sentences


def _contains_any(text: str, patterns: list[str]) -> bool:
    return any(re.search(pattern, text, flags=re.IGNORECASE) for pattern in patterns)


def _count_regex(text: str, pattern: str) -> int:
    return len(re.findall(pattern, text, flags=re.IGNORECASE))


def _excerpt(text: str, start: int, length: int, radius: int = 34) -> str:
    left = max(0, start - radius)
    right = min(len(text), start + max(length, 0) + radius)
    snippet = re.sub(r"\s+", " ", text[left:right]).strip()
    prefix = "…" if left > 0 else ""
    suffix = "…" if right < len(text) else ""
    return f"{prefix}{snippet}{suffix}"


def _issue(
    issue_type: str,
    severity: str,
    excerpt: str,
    message: str,
    suggestion: str,
    *,
    offset: int | None = None,
    length: int | None = None,
    rule_id: str = "",
) -> dict[str, Any]:
    return {
        "type": issue_type,
        "severity": severity,
        "excerpt": excerpt[:180],
        "message": message,
        "suggestion": suggestion[:220],
        "offset": offset,
        "length": length,
        "ruleId": rule_id,
    }


def _fetch_languagetool(text: str) -> tuple[list[dict[str, Any]] | None, str]:
    if os.environ.get("ONLINE_GRAMMAR_CHECK", "1").strip().lower() in {"0", "false", "no", "off"}:
        return None, "在线语法检查已关闭"
    if len(text) > 19_000:
        return None, "作文过长，跳过在线语法检查"
    payload = urllib.parse.urlencode(
        {"text": text, "language": "en-US", "enabledOnly": "false", "level": "picky"}
    ).encode("utf-8")
    request = urllib.request.Request(
        "https://api.languagetool.org/v2/check",
        data=payload,
        headers={
            "User-Agent": "VocabReviewBook/1.0 (CET-4 essay assistant)",
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=14) as response:
            data = json.loads(response.read(2_000_000).decode("utf-8"))
        matches = data.get("matches")
        return (matches if isinstance(matches, list) else []), ""
    except Exception as exc:
        return None, f"{type(exc).__name__}: {exc}"


def _lt_issue_type(match: dict[str, Any]) -> tuple[str, str]:
    rule = match.get("rule") if isinstance(match.get("rule"), dict) else {}
    category = rule.get("category") if isinstance(rule.get("category"), dict) else {}
    issue_type = str(rule.get("issueType") or "").lower()
    category_id = str(category.get("id") or "").upper()
    if issue_type == "misspelling" or category_id == "TYPOS":
        return "spelling", "major"
    if issue_type == "grammar" or category_id in {"GRAMMAR", "CONFUSED_WORDS"}:
        return "grammar", "major"
    if issue_type in {"duplication", "redundancy"} or category_id == "REDUNDANCY":
        return "repetition", "minor"
    if category_id in {"PUNCTUATION", "CASING", "TYPOGRAPHY"} or issue_type in {"typographical", "whitespace"}:
        return ("casing", "minor") if category_id == "CASING" else ("punctuation", "minor")
    if issue_type == "style" or category_id in {"STYLE", "PLAIN_ENGLISH", "COLLOCATIONS", "SEMANTICS"}:
        return "style", "minor"
    return ("grammar", "minor") if issue_type in {"grammar", "uncategorized"} else ("style", "minor")


def _convert_lt_matches(text: str, matches: list[dict[str, Any]]) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    for match in matches[:60]:
        if not isinstance(match, dict):
            continue
        try:
            offset = int(match.get("offset", -1))
            length = int(match.get("length", 0))
        except (TypeError, ValueError):
            continue
        if offset < 0 or length <= 0 or offset + length > len(text):
            continue
        rule = match.get("rule") if isinstance(match.get("rule"), dict) else {}
        category = rule.get("category") if isinstance(rule.get("category"), dict) else {}
        issue_type, severity = _lt_issue_type(match)
        replacements = [
            str(item.get("value", ""))
            for item in (match.get("replacements") or [])[:3]
            if isinstance(item, dict) and str(item.get("value", "")) != ""
        ]
        category_id = str(category.get("id") or "").upper()
        category_zh = CATEGORY_ZH.get(category_id, "语言")
        original = text[offset : offset + length]
        message_en = re.sub(r"\s+", " ", str(match.get("message") or rule.get("description") or "")).strip()
        message = f"{category_zh}：{message_en}" if message_en else f"{category_zh}问题"
        if replacements:
            suggestion = "；".join(f"可改为 “{html.unescape(value)}”" for value in replacements)
        else:
            suggestion = "请结合上下文检查并修改"
        issues.append(
            _issue(
                issue_type,
                severity,
                _excerpt(text, offset, length),
                message,
                suggestion,
                offset=offset,
                length=length,
                rule_id=str(rule.get("id") or ""),
            )
        )
    return issues


def _apply_lt_corrections(text: str, matches: list[dict[str, Any]] | None) -> str:
    if not matches:
        return text
    editable: list[tuple[int, int, str]] = []
    for match in matches:
        if not isinstance(match, dict):
            continue
        try:
            offset = int(match.get("offset", -1))
            length = int(match.get("length", 0))
        except (TypeError, ValueError):
            continue
        replacements = match.get("replacements") or []
        if offset < 0 or length <= 0 or offset + length > len(text) or not replacements:
            continue
        replacement = str(replacements[0].get("value", "")) if isinstance(replacements[0], dict) else ""
        if replacement == "" or replacement == text[offset : offset + length]:
            continue
        rule = match.get("rule") if isinstance(match.get("rule"), dict) else {}
        category = rule.get("category") if isinstance(rule.get("category"), dict) else {}
        category_id = str(category.get("id") or "").upper()
        issue_type = _lt_issue_type(match)[0]
        if issue_type == "style" or category_id in {"STYLE", "PLAIN_ENGLISH", "COLLOCATIONS", "SEMANTICS"}:
            continue
        if category_id in {"TYPOS", "GRAMMAR", "PUNCTUATION", "CASING", "TYPOGRAPHY", "CONFUSED_WORDS", "REDUNDANCY"} or issue_type in {"spelling", "grammar", "punctuation", "casing", "repetition"}:
            editable.append((offset, length, html.unescape(replacement)))
    editable.sort(key=lambda item: item[0], reverse=True)
    result = text
    last_start = len(text) + 1
    applied = 0
    for offset, length, replacement in editable:
        if offset + length > last_start:
            continue
        result = result[:offset] + replacement + result[offset + length :]
        last_start = offset
        applied += 1
        if applied >= 28:
            break
    return result


def _match_case(original: str, replacement: str) -> str:
    if not replacement:
        return replacement
    if original.isupper() and len(original) > 1:
        return replacement.upper()
    if original[:1].isupper():
        return replacement[:1].upper() + replacement[1:]
    return replacement


def _local_issues(text: str) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []

    # Common spelling slips.
    for wrong, correction in COMMON_MISSPELLINGS.items():
        if wrong == correction:
            continue
        match = re.search(rf"\b{re.escape(wrong)}\b", text, flags=re.IGNORECASE)
        if match:
            issues.append(
                _issue(
                    "spelling", "major", _excerpt(text, match.start(), len(match.group(0))),
                    f"拼写：{wrong} 可能是拼写错误",
                    f"建议改为 “{_match_case(match.group(0), correction)}”",
                    offset=match.start(), length=len(match.group(0)), rule_id="local_misspelling",
                )
            )

    # Accidental repeated words.
    for index, match in enumerate(re.finditer(r"\b([A-Za-z]+)\s+\1\b", text, flags=re.IGNORECASE)):
        if index >= 5:
            break
        word = match.group(1)
        if word.lower() in {"that", "had"}:
            continue
        issues.append(
            _issue(
                "repetition", "minor", _excerpt(text, match.start(), len(match.group(0))),
                "词语重复：相邻位置出现了同一个词",
                f"保留一个 “{word}”",
                offset=match.start(), length=len(match.group(0)), rule_id="local_duplicate",
            )
        )

    # Punctuation spacing.
    for index, match in enumerate(re.finditer(r"\s+([,.;:!?])", text)):
        if index >= 5:
            break
        issues.append(
            _issue(
                "punctuation", "minor", _excerpt(text, match.start(), len(match.group(0))),
                "标点：标点符号前多了一个空格",
                f"改为 “{match.group(1)}” 并去掉前面的空格",
                offset=match.start(), length=len(match.group(0)), rule_id="local_space_before_punct",
            )
        )
    for index, match in enumerate(re.finditer(r"([,;:])(?=[A-Za-z])", text)):
        if index >= 4:
            break
        issues.append(
            _issue(
                "punctuation", "minor", _excerpt(text, match.start(), 2),
                "标点：逗号或分号后缺少空格",
                "在标点后补一个空格",
                offset=match.start(), length=1, rule_id="local_space_after_punct",
            )
        )
    for match in re.finditer(r"([.!?])\1+", text):
        if match.group(1) * 3 == match.group(0):
            continue
        issues.append(
            _issue(
                "punctuation", "minor", _excerpt(text, match.start(), len(match.group(0))),
                "标点：连续使用了多个句末标点",
                "只保留一个句末标点",
                offset=match.start(), length=len(match.group(0)), rule_id="local_double_punct",
            )
        )

    # Articles a / an.
    a_exceptions = {"university", "useful", "user", "users", "unique", "uniform", "universal", "european", "one", "once", "usual", "usually", "united", "unit", "union", "utility", "europe", "ukulele"}
    an_exceptions = {"hour", "hours", "honest", "honor", "honour", "heir", "honorable", "honourable", "hourly"}
    for match in re.finditer(r"\b(a)\s+([A-Za-z]+)", text, flags=re.IGNORECASE):
        word = match.group(2).lower()
        if word.startswith(tuple("aeiou")) and word not in a_exceptions:
            corrected = _match_case(match.group(1), "an") + " " + match.group(2)
            issues.append(
                _issue(
                    "grammar", "minor", _excerpt(text, match.start(), len(match.group(0))),
                    "冠词：元音音素开头的词前通常用 an",
                    f"建议改为 “{corrected}”",
                    offset=match.start(), length=len(match.group(0)), rule_id="local_article",
                )
            )
    for match in re.finditer(r"\b(an)\s+([A-Za-z]+)", text, flags=re.IGNORECASE):
        word = match.group(2).lower()
        if word and word[0] not in "aeiou" and word not in an_exceptions and not word.startswith(("hour", "honest", "honor", "heir")):
            corrected = _match_case(match.group(1), "a") + " " + match.group(2)
            issues.append(
                _issue(
                    "grammar", "minor", _excerpt(text, match.start(), len(match.group(0))),
                    "冠词：辅音音素开头的词前通常用 a",
                    f"建议改为 “{corrected}”",
                    offset=match.start(), length=len(match.group(0)), rule_id="local_article",
                )
            )

    # Frequent subject-verb agreement patterns.
    agreement_rules = [
        (r"\b(people|children|students|teachers|parents|workers|citizens)\s+(is|was|has|does)\b", {"is": "are", "was": "were", "has": "have", "does": "do"}, "主语为复数，谓语动词应使用复数形式"),
        (r"\b(he|she|it)\s+(don't|are|were|have|do)\b", {"don't": "doesn't", "are": "is", "were": "was", "have": "has", "do": "does"}, "第三人称单数主语应搭配相应的谓语形式"),
        (r"\b(we|they|you)\s+(is|was|has|doesn't)\b", {"is": "are", "was": "were", "has": "have", "doesn't": "don't"}, "复数或第二人称主语与谓语不一致"),
        (r"\b(everyone|everybody|someone|somebody|nobody)\s+(are|were|have|don't)\b", {"are": "is", "were": "was", "have": "has", "don't": "doesn't"}, "不定代词作主语时通常视为单数"),
        (r"\bthere\s+(is|was)\s+(many|several|a number of|a lot of|lots of)\b", {"is": "are", "was": "were"}, "there be 结构应与后面的复数名词保持一致"),
    ]
    for pattern, mapping, explanation in agreement_rules:
        for match in re.finditer(pattern, text, flags=re.IGNORECASE):
            first, verb = match.group(1), match.group(2)
            replacement = _match_case(verb, mapping.get(verb.lower(), verb))
            suggestion = f"建议改为 “{first} {replacement}”"
            issues.append(
                _issue(
                    "grammar", "major", _excerpt(text, match.start(), len(match.group(0))),
                    f"主谓一致：{explanation}", suggestion,
                    offset=match.start(), length=len(match.group(0)), rule_id="local_agreement",
                )
            )
            break

    # Connector and modal patterns common in CET-4 writing.
    match = re.search(r"\b(although|though)\b[^.!?]{0,140}\bbut\b", text, flags=re.IGNORECASE)
    if match:
        issues.append(
            _issue(
                "grammar", "major", _excerpt(text, match.start(), len(match.group(0)), 28),
                "连词：although / though 与 but 不应在同一句中同时使用",
                "保留 although / though，删去后面的 but",
                offset=match.start(), length=len(match.group(0)), rule_id="local_although_but",
            )
        )
    match = re.search(r"\b(because|since)\b[^.!?]{0,140}\bso\b", text, flags=re.IGNORECASE)
    if match:
        issues.append(
            _issue(
                "grammar", "major", _excerpt(text, match.start(), len(match.group(0)), 28),
                "连词：because / since 与 so 通常只保留一个",
                "保留 because / since 并删去 so，或只保留 so",
                offset=match.start(), length=len(match.group(0)), rule_id="local_because_so",
            )
        )
    match = re.search(r"\b(more|most)\s+(better|worse|easier|harder|bigger|smaller|happier|faster|slower|best|worst)\b", text, flags=re.IGNORECASE)
    if match:
        issues.append(
            _issue(
                "grammar", "major", _excerpt(text, match.start(), len(match.group(0))),
                "比较级：more / most 与比较级或最高级重复",
                f"直接使用 “{_match_case(match.group(2), match.group(2))}”",
                offset=match.start(), length=len(match.group(0)), rule_id="local_double_comparative",
            )
        )
    match = re.search(r"\b(can|could|should|would|must|may|might|will|shall)\s+to\s+([a-z]+)\b", text, flags=re.IGNORECASE)
    if match:
        issues.append(
            _issue(
                "grammar", "major", _excerpt(text, match.start(), len(match.group(0))),
                "情态动词：can / should / must 等后面直接接动词原形，不加 to",
                f"建议改为 “{match.group(1)} {match.group(2)}”",
                offset=match.start(), length=len(match.group(0)), rule_id="local_modal_to",
            )
        )
    match = re.search(r"\bthere\s+have\b", text, flags=re.IGNORECASE)
    if match:
        issues.append(
            _issue(
                "grammar", "major", _excerpt(text, match.start(), len(match.group(0))),
                "there be 句型：表示“有”时使用 there is / are / was / were，不用 there have",
                "根据时态和数改为 there are 或 there were",
                offset=match.start(), length=len(match.group(0)), rule_id="local_there_have",
            )
        )

    # Lowercase sentence starts and final punctuation.
    for match in re.finditer(r"(^|[.!?]\s+)([a-z])", text):
        letter_pos = match.start(2)
        # Ignore common abbreviations such as e.g. / i.e.
        prefix = text[max(0, letter_pos - 4) : letter_pos].lower()
        if prefix.endswith(("e.g. ", "i.e. ")):
            continue
        issues.append(
            _issue(
                "casing", "minor", _excerpt(text, letter_pos, 1),
                "大小写：句首字母应大写",
                f"改为大写 “{match.group(2).upper()}”",
                offset=letter_pos, length=1, rule_id="local_capitalization",
            )
        )
        break
    if text and text[-1] not in ".!?\"”’')]}":
        issues.append(
            _issue(
                "punctuation", "minor", _excerpt(text, max(0, len(text) - 2), 2),
                "标点：全文末尾缺少句末标点", "在最后一个句子末尾补上 . / ! / ?",
                offset=len(text), length=0, rule_id="local_end_punct",
            )
        )

    # Informal contractions and template-like expressions (style, not grammar penalty).
    for pattern, expanded in CONTRACTIONS:
        match = re.search(pattern, text, flags=re.IGNORECASE)
        if match:
            issues.append(
                _issue(
                    "style", "minor", _excerpt(text, match.start(), len(match.group(0))),
                    "书面语：四级议论文中建议少用缩写",
                    f"可改为 “{_match_case(match.group(0), expanded)}”",
                    offset=match.start(), length=len(match.group(0)), rule_id="local_contraction",
                )
            )
            if sum(1 for item in issues if item["ruleId"] == "local_contraction") >= 6:
                break
    for pattern, label, advice in WEAK_PATTERNS:
        match = re.search(pattern, text, flags=re.IGNORECASE)
        if match:
            issues.append(
                _issue(
                    "style", "minor", _excerpt(text, match.start(), len(match.group(0))),
                    f"表达：{label} 较笼统或偏口语化", advice,
                    offset=match.start(), length=len(match.group(0)), rule_id="local_weak_phrase",
                )
            )

    # Overlong sentences.
    sentences = _split_sentences(text)
    long_count = 0
    for sentence in sentences:
        if len(_word_tokens(sentence)) > 45:
            start = text.find(sentence)
            issues.append(
                _issue(
                    "style", "minor", _excerpt(text, max(0, start), min(len(sentence), 55)),
                    "句式：这个句子超过 45 个词，读者较难抓住主干",
                    "拆成两个句子，并用 however / because / which 等连接逻辑",
                    offset=max(0, start), length=len(sentence), rule_id="local_overlong_sentence",
                )
            )
            long_count += 1
            if long_count >= 3:
                break
    return issues


def _apply_local_corrections(text: str) -> str:
    result = text.replace("\r\n", "\n").replace("\r", "\n")

    for wrong, correction in COMMON_MISSPELLINGS.items():
        if wrong == correction:
            continue
        result = re.sub(
            rf"\b{re.escape(wrong)}\b",
            lambda match, value=correction: _match_case(match.group(0), value),
            result,
            flags=re.IGNORECASE,
        )

    result = re.sub(r"\b([A-Za-z]+)\s+\1\b", r"\1", result, flags=re.IGNORECASE)
    result = re.sub(r"\s+([,.;:!?])", r"\1", result)
    result = re.sub(r"([,;:])(?=[A-Za-z])", r"\1 ", result)
    result = re.sub(r"\b(more|most)\s+(better|worse|easier|harder|bigger|smaller|happier|faster|slower|best|worst)\b", r"\2", result, flags=re.IGNORECASE)
    result = re.sub(r"\b(can|could|should|would|must|may|might|will|shall)\s+to\s+([a-z]+)\b", r"\1 \2", result, flags=re.IGNORECASE)
    result = re.sub(r"\bthere\s+have\b", "there are", result, flags=re.IGNORECASE)

    a_exceptions = {"university", "useful", "user", "users", "unique", "uniform", "universal", "european", "one", "once", "usual", "usually", "united", "unit", "union", "utility", "europe"}
    an_exceptions = {"hour", "hours", "honest", "honor", "honour", "heir", "honorable", "honourable", "hourly"}

    def fix_article(match: re.Match[str]) -> str:
        article, word = match.group(1), match.group(2)
        lower = word.lower()
        if lower in an_exceptions or lower.startswith(("hour", "honest", "honor", "heir")):
            expected = "an"
        elif lower in a_exceptions:
            expected = "a"
        else:
            expected = "an" if lower[:1] in "aeiou" else "a"
        return f"{_match_case(article, expected)} {word}"

    result = re.sub(r"\b(a|an)\s+([A-Za-z]+)", fix_article, result, flags=re.IGNORECASE)

    # Capitalize paragraph starts and letters after sentence-ending punctuation.
    paragraphs = _split_paragraphs(result)
    fixed_paragraphs: list[str] = []
    for paragraph in paragraphs:
        clean = re.sub(r"[ \t]+", " ", paragraph)
        clean = re.sub(r"[ \t]*\n[ \t]*", " ", clean).strip()
        clean = re.sub(r"(^|[.!?]\s+)([a-z])", lambda m: m.group(1) + m.group(2).upper(), clean)
        fixed_paragraphs.append(clean)
    result = "\n\n".join(fixed_paragraphs)
    return result.strip()


def _formalize_and_upgrade(text: str) -> tuple[str, list[dict[str, str]]]:
    result = text
    applied: list[dict[str, str]] = []
    for pattern, replacement in CONTRACTIONS:
        match = re.search(pattern, result, flags=re.IGNORECASE)
        if match:
            original = match.group(0)
            result = re.sub(pattern, lambda m, value=replacement: _match_case(m.group(0), value), result, flags=re.IGNORECASE)
            applied.append({"from": original, "to": replacement, "kind": "formal"})
    for pattern, replacement in SAFE_UPGRADES:
        match = re.search(pattern, result, flags=re.IGNORECASE)
        if match:
            original = match.group(0)
            result = re.sub(pattern, lambda m, value=replacement: _match_case(m.group(0), value), result, flags=re.IGNORECASE)
            applied.append({"from": original, "to": replacement, "kind": "expression"})
    result = _apply_local_corrections(result)
    return result, applied


def _dedupe_issues(issues: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for issue in issues:
        excerpt_key = re.sub(r"\W+", " ", str(issue.get("excerpt") or "").lower()).strip()
        suggestion_key = re.sub(r"\W+", " ", str(issue.get("suggestion") or "").lower()).strip()
        key = (str(issue.get("type") or ""), excerpt_key[:100], suggestion_key[:45])
        if key in seen:
            continue
        seen.add(key)
        result.append(issue)
    return result


def _keyword_matches(title_keywords: list[str], words_lower: list[str], lemmas: set[str]) -> list[str]:
    raw_set = set(words_lower)
    matched: list[str] = []
    for keyword in title_keywords:
        variants = [keyword] + KEYWORD_VARIANTS.get(keyword, [])
        if any(variant in raw_set or _lemma(variant) in lemmas for variant in variants):
            matched.append(keyword)
    return matched


def _collect_metrics(title: str, text: str) -> dict[str, Any]:
    paragraphs = _split_paragraphs(text)
    sentences = _split_sentences(text, paragraphs)
    raw_words = _word_tokens(text)
    words_lower = [word.lower().replace("’", "'") for word in raw_words]
    lemmas_list = [_lemma(word) for word in words_lower]
    lemmas = set(lemmas_list)
    word_count = len(raw_words)
    paragraph_count = len(paragraphs)

    title_tokens = [word.lower() for word in _word_tokens(title)]
    title_keywords = list(dict.fromkeys(
        word for word in title_tokens
        if len(word) >= 3 and word not in STOPWORDS and word not in {"should", "write", "essay", "topic", "discuss"}
    ))
    matched_keywords = _keyword_matches(title_keywords, words_lower, lemmas)
    relevance = (len(matched_keywords) / len(title_keywords)) if title_keywords else (0.65 if word_count >= 40 else 0.3)

    first_part = " ".join(paragraphs[:2]) if paragraphs else text
    has_thesis = _contains_any(first_part, THESIS_PATTERNS)
    support_count = sum(_count_regex(text, pattern) for pattern in SUPPORT_PATTERNS)
    counter_count = sum(_count_regex(text, pattern) for pattern in COUNTER_PATTERNS)
    last_paragraph = paragraphs[-1] if paragraphs else text
    has_conclusion = _contains_any(last_paragraph, CONCLUSION_PATTERNS)

    transitions = [phrase for phrase in TRANSITION_PHRASES if re.search(rf"\b{re.escape(phrase)}\b", text, flags=re.IGNORECASE)]
    sequence_count = sum(1 for phrase in SEQUENCE_MARKERS if re.search(rf"\b{re.escape(phrase)}\b", text, flags=re.IGNORECASE))
    contrast_count = sum(_count_regex(text, pattern) for pattern in [rf"\b{re.escape(p)}\b" for p in CONTRAST_MARKERS])
    cause_count = sum(_count_regex(text, pattern) for pattern in [rf"\b{re.escape(p)}\b" for p in CAUSE_MARKERS])

    sentence_lengths = [len(_word_tokens(sentence)) for sentence in sentences if _word_tokens(sentence)]
    sentence_starts = []
    for sentence in sentences:
        tokens = _word_tokens(sentence)
        if tokens:
            sentence_starts.append(_lemma(tokens[0]))
    sentence_start_ratio = len(set(sentence_starts)) / min(max(len(sentence_starts), 1), 6)

    content_tokens = [lemma for word, lemma in zip(words_lower, lemmas_list) if word not in STOPWORDS and len(word) > 1]
    ttr = len(set(content_tokens)) / max(1, len(content_tokens))
    academic_unique = {word for word in lemmas if word in ACADEMIC_WORDS or word in {_lemma(item) for item in ACADEMIC_WORDS}}
    average_word_length = (sum(len(word) for word in raw_words) / word_count) if word_count else 0.0
    top_content = Counter(content_tokens).most_common(1)
    top_word, top_count = top_content[0] if top_content else ("", 0)
    top_ratio = top_count / max(1, word_count)

    weak_count = sum(len(re.findall(pattern, text, flags=re.IGNORECASE)) for pattern, _, _ in WEAK_PATTERNS)
    paragraph_word_counts = [len(_word_tokens(paragraph)) for paragraph in paragraphs]
    if len(paragraph_word_counts) >= 2 and sum(paragraph_word_counts) > 0:
        mean = sum(paragraph_word_counts) / len(paragraph_word_counts)
        variance = sum((count - mean) ** 2 for count in paragraph_word_counts) / len(paragraph_word_counts)
        paragraph_cv = math.sqrt(variance) / mean if mean else 0.0
    else:
        paragraph_cv = 1.0

    return {
        "paragraphs": paragraphs,
        "sentences": sentences,
        "sentenceLengths": sentence_lengths,
        "sentenceCount": len(sentences),
        "sentenceStartRatio": sentence_start_ratio,
        "wordCount": word_count,
        "paragraphCount": paragraph_count,
        "paragraphCv": paragraph_cv,
        "titleKeywords": title_keywords,
        "matchedKeywords": matched_keywords,
        "relevance": _clamp(relevance),
        "hasThesis": has_thesis,
        "supportCount": support_count,
        "counterCount": counter_count,
        "hasConclusion": has_conclusion,
        "transitions": transitions,
        "transitionCount": len(transitions),
        "sequenceCount": sequence_count,
        "contrastCount": contrast_count,
        "causeCount": cause_count,
        "ttr": ttr,
        "guiraud": len(set(content_tokens)) / math.sqrt(max(1, word_count)),
        "academicUnique": sorted(academic_unique),
        "averageWordLength": average_word_length,
        "topWord": top_word,
        "topCount": top_count,
        "topRatio": top_ratio,
        "weakCount": weak_count,
    }


def _length_factor(word_count: int) -> float:
    if TARGET_MIN_WORDS <= word_count <= 200:
        return 1.0
    if 100 <= word_count < TARGET_MIN_WORDS:
        return 0.82
    if 200 < word_count <= 240:
        return 0.88
    if 80 <= word_count < 100:
        return 0.58
    if 240 < word_count <= 300:
        return 0.72
    if 60 <= word_count < 80:
        return 0.38
    if word_count < 60:
        return 0.16
    return 0.55


def _dimension_scores(metrics: dict[str, Any], issues: list[dict[str, Any]], grammar_source: str) -> tuple[list[dict[str, Any]], dict[str, float]]:
    word_count = metrics["wordCount"]
    if word_count == 0:
        return (
            [
                {"key": "content", "name": "切题与内容", "score": 0, "max": 3.5, "comment": "没有可评分的英文内容"},
                {"key": "organization", "name": "结构与连贯", "score": 0, "max": 3.5, "comment": "没有可评分的段落"},
                {"key": "vocabulary", "name": "词汇与表达", "score": 0, "max": 4.0, "comment": "没有可评分的词汇"},
                {"key": "grammar", "name": "语法与规范", "score": 0, "max": 4.0, "comment": "没有可评分的句子"},
            ],
            {"contentRaw": 0.0, "organizationRaw": 0.0, "vocabularyRaw": 0.0, "grammarRaw": 0.0, "accuracy": 0.0},
        )

    relevance = metrics["relevance"]
    thesis_factor = 1.0 if metrics["hasThesis"] else 0.3
    support_factor = min(1.0, metrics["supportCount"] / 2.0) if metrics["supportCount"] else 0.1
    counter_factor = 1.0 if metrics["counterCount"] else 0.65
    length_factor = _length_factor(word_count)
    content_raw = (
        0.28 * relevance + 0.18 * thesis_factor + 0.24 * support_factor
        + 0.20 * length_factor + 0.10 * counter_factor
    )
    content_score = 3.5 * _clamp(content_raw)
    if metrics["titleKeywords"] and relevance < 0.15:
        content_score = min(content_score, 1.3)

    paragraph_count = metrics["paragraphCount"]
    if 3 <= paragraph_count <= 4:
        paragraph_factor = 1.0
    elif paragraph_count == 2:
        paragraph_factor = 0.72
    elif paragraph_count == 5:
        paragraph_factor = 0.68
    elif paragraph_count == 1:
        paragraph_factor = 0.25
    else:
        paragraph_factor = 0.5
    transition_target = min(6, max(3, paragraph_count + 2))
    transition_factor = min(1.0, metrics["transitionCount"] / transition_target)
    conclusion_factor = 1.0 if metrics["hasConclusion"] else 0.22
    balance_factor = _clamp(1.0 - max(0.0, metrics["paragraphCv"] - 0.45) / 0.9, 0.35, 1.0) if paragraph_count >= 2 else 0.2
    progression_factor = (
        0.35 * min(1.0, metrics["sequenceCount"] / 2.0)
        + 0.30 * min(1.0, metrics["contrastCount"] / 1.5)
        + 0.20 * min(1.0, metrics["causeCount"] / 1.5)
        + 0.15 * (1.0 if metrics["hasConclusion"] else 0.2)
    )
    organization_raw = (
        0.26 * paragraph_factor + 0.20 * transition_factor + 0.18 * conclusion_factor
        + 0.14 * balance_factor + 0.22 * progression_factor
    )
    organization_score = 0.15 + 3.35 * _clamp(organization_raw)
    if paragraph_count == 1:
        organization_score *= 0.68
    elif paragraph_count == 2:
        organization_score *= 0.88

    lexical_factor = _clamp((metrics["guiraud"] - 2.6) / 2.3)
    academic_target = max(6.0, word_count / 16.0)
    academic_factor = _clamp(len(metrics["academicUnique"]) / academic_target)
    length_word_factor = _clamp((metrics["averageWordLength"] - 4.0) / 1.2)
    repetition_factor = 1.0 - 0.5 * _clamp((metrics["topRatio"] - 0.045) / 0.09)
    weak_penalty = min(0.30, (metrics["weakCount"] / max(1, word_count)) * 3.0)
    vocabulary_raw = _clamp(
        0.30 * lexical_factor + 0.30 * academic_factor + 0.14 * length_word_factor
        + 0.26 * repetition_factor - weak_penalty
    )
    vocabulary_score = 0.25 + 3.75 * vocabulary_raw

    grammar_issues = [issue for issue in issues if issue.get("type") in GRAMMAR_ISSUE_TYPES]
    error_weight = sum(1.0 if issue.get("severity") == "major" else 0.4 for issue in grammar_issues)
    accuracy = _clamp(1.0 - error_weight / max(2.5, word_count / 22.0), 0.12, 1.0)
    if grammar_source == "local" and error_weight == 0:
        accuracy = min(accuracy, 0.88)

    sentence_count = metrics["sentenceCount"]
    if 4 <= sentence_count <= 12:
        count_factor = 1.0
    elif 13 <= sentence_count <= 15:
        count_factor = 0.78
    elif 2 <= sentence_count <= 3:
        count_factor = 0.6
    elif sentence_count == 1:
        count_factor = 0.2
    else:
        count_factor = 0.65
    starts_factor = _clamp(metrics["sentenceStartRatio"])
    sentence_lengths = metrics["sentenceLengths"]
    if len(sentence_lengths) >= 2:
        mean_len = sum(sentence_lengths) / len(sentence_lengths)
        variance = sum((length - mean_len) ** 2 for length in sentence_lengths) / len(sentence_lengths)
        cv = math.sqrt(variance) / mean_len if mean_len else 0.0
        variation_factor = 1.0 if 0.22 <= cv <= 0.85 else (0.68 if cv < 0.22 else 0.72)
    else:
        variation_factor = 0.2
    variety_raw = 0.35 * count_factor + 0.35 * starts_factor + 0.30 * variation_factor
    grammar_raw = 0.68 * accuracy + 0.32 * variety_raw
    grammar_score = 0.25 + 3.75 * _clamp(grammar_raw)

    content_score = round(content_score, 1)
    organization_score = round(organization_score, 1)
    vocabulary_score = round(vocabulary_score, 1)
    grammar_score = round(grammar_score, 1)

    content_comment = (
        ("主题关键词覆盖较好" if relevance >= 0.6 else "主题关键词覆盖不足")
        + ("，开头有明确观点" if metrics["hasThesis"] else "，中心论点不够明确")
        + (f"，有 {metrics['supportCount']} 处例证或论据" if metrics["supportCount"] else "，缺少具体例证")
    )
    organization_comment = (
        f"共 {paragraph_count} 段，" + (f"使用 {metrics['transitionCount']} 种衔接表达" if metrics["transitionCount"] else "衔接词偏少")
        + ("，结尾有总结" if metrics["hasConclusion"] else "，结尾缺少总结")
    )
    vocabulary_comment = (
        f"用词多样性 {metrics['ttr']:.0%}，四级议论文高频词 {len(metrics['academicUnique'])} 个"
        + (f"，高频重复词为 “{metrics['topWord']}”" if metrics["topWord"] and metrics["topCount"] >= 4 else "")
    )
    grammar_comment = (
        (f"检测到 {len(grammar_issues)} 处语法/拼写/标点问题" if grammar_issues else "未发现明显语法、拼写和标点问题")
        + ("（在线检查）" if grammar_source == "online" else "（本机规则检查）")
    )
    dimensions = [
        {"key": "content", "name": "切题与内容", "score": content_score, "max": 3.5, "comment": content_comment},
        {"key": "organization", "name": "结构与连贯", "score": organization_score, "max": 3.5, "comment": organization_comment},
        {"key": "vocabulary", "name": "词汇与表达", "score": vocabulary_score, "max": 4.0, "comment": vocabulary_comment},
        {"key": "grammar", "name": "语法与规范", "score": grammar_score, "max": 4.0, "comment": grammar_comment},
    ]
    raw = {
        "contentRaw": content_score, "organizationRaw": organization_score,
        "vocabularyRaw": vocabulary_score, "grammarRaw": grammar_score,
        "accuracy": accuracy, "contentScore": content_score, "organizationScore": organization_score,
        "vocabularyScore": vocabulary_score, "grammarScore": grammar_score,
    }
    return dimensions, raw


def _grade_band(score: float) -> dict[str, str]:
    if score >= 13:
        return {"label": "优秀", "band": "14 分档", "level": "excellent"}
    if score >= 10:
        return {"label": "良好", "band": "11 分档", "level": "good"}
    if score >= 7:
        return {"label": "中等", "band": "8 分档", "level": "average"}
    if score >= 4:
        return {"label": "及格边缘", "band": "5 分档", "level": "weak"}
    if score > 0:
        return {"label": "需重写", "band": "2 分档", "level": "poor"}
    return {"label": "无效", "band": "0 分档", "level": "invalid"}


def _build_strengths(metrics: dict[str, Any], issues: list[dict[str, Any]], accuracy: float) -> list[str]:
    strengths: list[str] = []
    word_count = metrics["wordCount"]
    grammar_issues = [issue for issue in issues if issue.get("type") in GRAMMAR_ISSUE_TYPES]
    if TARGET_MIN_WORDS <= word_count <= TARGET_MAX_WORDS + 20:
        strengths.append(f"篇幅为 {word_count} 词，达到四级议论文常见建议区间")
    if metrics["hasThesis"]:
        strengths.append("开头部分表达了明确的中心观点，读者容易把握立场")
    if metrics["supportCount"] >= 2:
        strengths.append(f"使用了 {metrics['supportCount']} 处例证、数据或解释来支撑论点")
    if 3 <= metrics["paragraphCount"] <= 4 and metrics["transitionCount"] >= 4:
        strengths.append("段落层次清楚，并使用了较丰富的逻辑衔接表达")
    elif 3 <= metrics["paragraphCount"] <= 4:
        strengths.append("段落数量合理，形成了较清楚的篇章结构")
    if metrics["hasConclusion"]:
        strengths.append("结尾有明确的总结句，结构相对完整")
    if len(metrics["academicUnique"]) >= 6:
        strengths.append("使用了较多四级议论文常用词汇，书面语色彩较好")
    if grammar_issues and accuracy >= 0.82:
        strengths.append("虽有少量语言问题，但整体不影响主要意思的表达")
    elif not grammar_issues:
        strengths.append("未发现明显语法、拼写或标点问题，语言准确性较好")
    if 4 <= metrics["sentenceCount"] <= 12 and metrics["sentenceStartRatio"] >= 0.7:
        strengths.append("句式长度有变化，句子开头较为多样")
    return strengths[:6]


def _build_suggestions(metrics: dict[str, Any], issues: list[dict[str, Any]], relevance: float) -> list[dict[str, str]]:
    suggestions: list[dict[str, str]] = []
    word_count = metrics["wordCount"]
    grammar_issues = [issue for issue in issues if issue.get("type") in GRAMMAR_ISSUE_TYPES]
    major_issues = [issue for issue in grammar_issues if issue.get("severity") == "major"]
    style_issues = [issue for issue in issues if issue.get("type") == "style"]

    if word_count < TARGET_MIN_WORDS:
        need = max(20, TARGET_MIN_WORDS - word_count)
        suggestions.append({
            "title": f"把篇幅扩展到 120–180 词（还差约 {need} 词）",
            "detail": "四级议论文通常需要 120–180 词。不要只写空话，可以给主体段补一个具体例子，并多用一两句解释“为什么这个例子能证明观点”。",
            "example": "For example, a recent survey conducted among college students shows that ... This clearly demonstrates that ...",
        })
    elif word_count > 240:
        suggestions.append({
            "title": "压缩重复表达，把篇幅控制在 120–220 词",
            "detail": "篇幅过长容易暴露语法错误，也会让论证显得重复。删除与中心论点关系不大的例子和重复总结。",
            "example": "合并两个意思相近的句子，只保留最有力的例证和最直接的解释。",
        })

    if metrics["titleKeywords"] and relevance < 0.5:
        keywords = "、".join(metrics["titleKeywords"][:4])
        suggestions.append({
            "title": "增加题目关键词的同义复现，避免偏题",
            "detail": f"题目核心词包括：{keywords}。建议在开头、主体段和结论中至少各回应一次，可用同义表达替换，避免机械重复。",
            "example": "Introduction: ... plays a vital role in ...; Body: ... is closely related to ...; Conclusion: Therefore, we should ...",
        })

    if not metrics["hasThesis"]:
        suggestions.append({
            "title": "在开头明确写出中心论点",
            "detail": "四级作文阅卷时间短，开头两句内最好直接表明立场。先引出争议，再给出自己的观点。",
            "example": "Some people believe that ..., while others argue that .... From my perspective, ... is more beneficial because ....",
        })

    if metrics["paragraphCount"] < 3:
        suggestions.append({
            "title": "采用“三段式”结构：开头—主体—结尾",
            "detail": "当前段落太少，观点容易堆在一起。建议至少写成三段：第一段引出话题并亮明观点；第二段用 1–2 个论据展开；第三段总结并给出建议或展望。",
            "example": "Para 1: background + thesis; Para 2: To begin with, ... Furthermore, ... For example, ...; Para 3: In conclusion, ...",
        })
    elif metrics["paragraphCount"] > 5:
        suggestions.append({
            "title": "合并过短的段落",
            "detail": "四级作文以 3–4 段最清晰。把功能相近的短段合并，并确保每段只集中表达一个中心意思。",
            "example": "将两个都举例的短段合并为一个主体段，用 Furthermore / Another example is that ... 连接。",
        })

    if metrics["transitionCount"] < 4:
        suggestions.append({
            "title": "补充逻辑衔接词，让论证更连贯",
            "detail": f"当前只识别到 {metrics['transitionCount']} 种衔接表达。可以按功能选择过渡词，不要每句都用同一个词。",
            "example": "递进：To begin with / Furthermore / In addition；转折：However / Admittedly；因果：Therefore / As a result；总结：In conclusion",
        })

    if metrics["supportCount"] < 2:
        suggestions.append({
            "title": "每个主体观点至少配一个例子或解释",
            "detail": "四级作文不能只重复观点。可以结合校园生活、社会现象、常识或简单数据，写出“观点—解释—例子—回扣”的链条。",
            "example": "For instance, many students who ... tend to ... . This example indicates that ... .",
        })

    if metrics["counterCount"] == 0:
        suggestions.append({
            "title": "加入一句让步或反方观点，体现思辨性",
            "detail": "议论文不一定要写成“一边倒”。先承认对方观点的一定合理性，再指出其局限，会让论证更成熟。",
            "example": "Admittedly, ... may bring some convenience. However, we should not ignore the fact that .... Therefore, ...",
        })

    if not metrics["hasConclusion"]:
        suggestions.append({
            "title": "在结尾用一句话回扣中心论点",
            "detail": "结尾不要突然提出新观点。应总结主体段，并回答题目中的问题。",
            "example": "In conclusion, although ... , ... plays a more important role in .... Therefore, it is advisable for us to ....",
        })

    if style_issues:
        style_names = "；".join(dict.fromkeys(issue.get("message", "") for issue in style_issues[:4]))
        suggestions.append({
            "title": "替换偏口语或模板化的表达",
            "detail": f"检测到一些可以润色的表达：{style_names}。优先使用准确、具体的书面语，不要只追求难词。",
            "example": "very important → vital；a lot of → numerous；I think → I believe；get better → improve",
        })

    if major_issues:
        categories = Counter(issue.get("type", "grammar") for issue in major_issues)
        focus = "、".join({"grammar": "语法", "spelling": "拼写", "punctuation": "标点", "casing": "大小写"}.get(key, key) for key in categories)
        suggestions.append({
            "title": f"优先修正 {len(major_issues)} 处较明显的语言错误",
            "detail": f"主要涉及{focus}。考试中严重语言错误会拉低档次；先保证主谓一致、句子只有一个谓语、冠词和拼写正确，再考虑高级句式。",
            "example": "写完预留 2–3 分钟，按“主谓一致 → 动词形式 → 单复数 → 拼写和标点”的顺序检查。",
        })

    if metrics["sentenceCount"] < 4 or metrics["sentenceStartRatio"] < 0.65:
        suggestions.append({
            "title": "增加句式变化，但先保证句子正确",
            "detail": "可以交替使用简单句、并列句和从句；每段至少有长短句变化。不要连续使用以 I / People / Students 开头的句子。",
            "example": "简单句 + 原因状语从句：Reading broadens our horizons because it allows us to experience different lives.",
        })

    if not suggestions:
        suggestions.append({
            "title": "继续打磨论证深度和语言精确度",
            "detail": "文章整体已经较完整。下一步可以减少空泛表达，把每个抽象观点都落到具体对象、原因或结果上。",
            "example": "把 “It is very important for students.” 改成 “It helps college students manage their time more effectively.”",
        })
    return suggestions[:6]


def grade_essay(title: str, content: str, *, online: bool = True, now: str | None = None) -> dict[str, Any]:
    """Score and revise a CET-4 argumentative essay.

    Scores use a 15-point scale and are converted to the 106.5-point weighted
    writing component. The grader stores no data; callers persist the result.
    """
    title = re.sub(r"\s+", " ", str(title or "")).strip()
    content = re.sub(r"\r\n?", "\n", str(content or "")).strip()
    if not title:
        raise ValueError("请输入作文题目")
    if len(title) > 300:
        raise ValueError("作文题目不能超过 300 个字符")
    if not content:
        raise ValueError("请输入英文作文内容")
    if len(content) > MAX_ESSAY_CHARS:
        raise ValueError(f"作文内容不能超过 {MAX_ESSAY_CHARS} 个字符")

    metrics = _collect_metrics(title, content)
    lt_matches, lt_error = _fetch_languagetool(content) if online else (None, "在线语法检查已关闭")
    online_ok = lt_matches is not None

    lt_issues = _convert_lt_matches(content, lt_matches or []) if online_ok else []
    local_issues = _local_issues(content)
    if online_ok:
        combined_issues = list(lt_issues)
        for issue in local_issues:
            if issue.get("ruleId") in LT_COMPLEMENT_RULES:
                combined_issues.append(issue)
        grammar_source = "online"
        corrected_text = _apply_lt_corrections(content, lt_matches)
    else:
        combined_issues = list(local_issues)
        grammar_source = "local"
        corrected_text = content

    corrected_text = _apply_local_corrections(corrected_text)
    combined_issues = _dedupe_issues(combined_issues)
    grammar_issues = [issue for issue in combined_issues if issue.get("type") in GRAMMAR_ISSUE_TYPES]
    style_issues = [issue for issue in combined_issues if issue.get("type") == "style"]
    major_issues = [issue for issue in grammar_issues if issue.get("severity") == "major"]

    revised_text, upgrades = _formalize_and_upgrade(corrected_text)
    dimensions, score_map = _dimension_scores(metrics, combined_issues, grammar_source)
    dimension_sum = round(sum(item["score"] for item in dimensions), 1)

    word_count = metrics["wordCount"]
    raw_total = dimension_sum
    penalties: list[str] = []
    score_cap = 15.0
    if word_count == 0:
        raw_total = 0.0
        score_cap = 0.0
        penalties.append("没有可评分的英文内容")
    elif word_count < 40:
        score_cap = 2.5
        penalties.append(f"篇幅仅 {word_count} 词，无法充分展开论点")
    elif word_count < 60:
        raw_total -= 2.0
        score_cap = min(score_cap, 4.0)
        penalties.append("词数少于 60，无法形成完整论证，按篇幅规则限制在较低档")
    elif word_count < 80:
        raw_total -= 1.5
        score_cap = min(score_cap, 6.0)
        penalties.append("词数少于 80，内容展开明显不足，按篇幅规则限制档次")
    elif word_count < 100:
        raw_total -= 0.9
        score_cap = min(score_cap, 9.0)
        penalties.append("词数少于 100，未达到常见 120–180 词区间")
    elif word_count < TARGET_MIN_WORDS:
        raw_total -= 0.4
        score_cap = min(score_cap, 12.0)
        penalties.append("词数略低于常见的 120 词参考线，按篇幅规则小幅限档")
    elif word_count > 300:
        raw_total -= 1.0
        penalties.append("篇幅超过 300 词，重复和失误风险增加")
    elif word_count > 240:
        raw_total -= 0.5
        penalties.append("篇幅偏长，建议压缩到 120–220 词")

    if metrics["paragraphCount"] == 1 and word_count >= 100:
        raw_total -= 0.5
        penalties.append("全文只有一段，段落层次不够清晰")

    if metrics["titleKeywords"] and metrics["relevance"] < 0.15:
        score_cap = min(score_cap, 5.0)
        penalties.append("正文几乎没有回应题目核心词，存在偏题风险")

    if len(major_issues) >= 10 and word_count <= 220:
        score_cap = min(score_cap, 7.5)
        penalties.append("较严重的语法或拼写错误较多，语言准确性限制在较低档")

    vocabulary_score = next(item["score"] for item in dimensions if item["key"] == "vocabulary")
    if vocabulary_score < 2.0:
        score_cap = min(score_cap, 10.0)
        penalties.append("词汇变化和学术表达不足，整体限制在中档以下")
    elif vocabulary_score < 2.5:
        score_cap = min(score_cap, 12.0)
        penalties.append("用词较基础且重复偏多，限制在高分档以下")

    final_value = _clamp(min(raw_total, score_cap), 0.0, 15.0)
    score = _round_half(final_value)
    score = max(0.0, min(15.0, score))
    band = _grade_band(score)
    score_106_5 = round(score * 7.1, 1)

    if score >= 13:
        grade_reason = "切题、结构完整、语言基本准确，达到四级写作高分档。"
    elif score >= 10:
        grade_reason = "基本切题且结构较完整，但内容深度、衔接或语言准确性仍有提升空间。"
    elif score >= 7:
        grade_reason = "基本切题，但论证展开、篇章连贯或语言错误控制还不够稳定。"
    elif score >= 4:
        grade_reason = "表达不够清楚，论证或语言错误较多，需要重写主体段并系统纠错。"
    elif score > 0:
        grade_reason = "篇幅或有效表达严重不足，尚未形成完整议论文。"
    else:
        grade_reason = "没有可评分的英文内容。"

    if word_count < TARGET_MIN_WORDS:
        word_count_note = f"当前 {word_count} 词，低于四级议论文常见建议区间 120–180 词。"
    elif word_count <= TARGET_MAX_WORDS + 20:
        word_count_note = f"当前 {word_count} 词，达到四级议论文常见建议区间 120–180 词。"
    else:
        word_count_note = f"当前 {word_count} 词，高于建议区间，建议压缩重复表达。"

    sort_order = {"major": 0, "minor": 1}
    display_issues = sorted(
        combined_issues,
        key=lambda issue: (
            0 if issue.get("type") in GRAMMAR_ISSUE_TYPES and issue.get("severity") == "major" else
            1 if issue.get("type") in GRAMMAR_ISSUE_TYPES else 2,
            sort_order.get(str(issue.get("severity")), 2),
        ),
    )[:24]

    strengths = _build_strengths(metrics, combined_issues, score_map["accuracy"])
    suggestions = _build_suggestions(metrics, combined_issues, metrics["relevance"])

    if online_ok:
        grammar_check = {
            "mode": "online",
            "provider": "LanguageTool",
            "available": True,
            "message": "已使用 LanguageTool 在线语法检查，并结合本机四级评分规则。",
        }
    else:
        grammar_check = {
            "mode": "local",
            "provider": "本地规则",
            "available": False,
            "message": "在线语法检查暂不可用，本次已自动改用本机规则；联网后可重新评分。",
            "error": lt_error,
        }

    if abs(score - dimension_sum) >= 0.1 or penalties:
        adjustment_note = f"四项维度合计 {dimension_sum:.1f} 分，结合篇幅与完整性规则后最终为 {score:.1f} 分。"
    else:
        adjustment_note = "四项维度合计与最终得分一致。"

    return {
        "engine": "builtin-cet4-v1",
        "exam": "CET-4 Writing",
        "scale": "15分制（折算写作满分106.5分）",
        "timeLimitMinutes": 30,
        "targetWords": "120–180",
        "score": score,
        "score1065": score_106_5,
        "band": band,
        "gradeReason": grade_reason,
        "dimensions": dimensions,
        "wordCount": word_count,
        "wordCountNote": word_count_note,
        "paragraphCount": metrics["paragraphCount"],
        "sentenceCount": metrics["sentenceCount"],
        "adjustmentNote": adjustment_note,
        "penalties": penalties,
        "strengths": strengths,
        "suggestions": suggestions,
        "issues": display_issues,
        "issueSummary": {
            "total": len(combined_issues),
            "major": len(major_issues),
            "grammar": len(grammar_issues),
            "style": len(style_issues),
        },
        "grammarCheck": grammar_check,
        "metrics": {
            "wordCount": word_count,
            "paragraphCount": metrics["paragraphCount"],
            "sentenceCount": metrics["sentenceCount"],
            "titleKeywords": metrics["titleKeywords"],
            "matchedKeywords": metrics["matchedKeywords"],
            "relevance": round(metrics["relevance"], 2),
            "transitionCount": metrics["transitionCount"],
            "supportCount": metrics["supportCount"],
            "hasThesis": metrics["hasThesis"],
            "hasConclusion": metrics["hasConclusion"],
            "lexicalDiversity": round(metrics["ttr"], 3),
            "academicWordCount": len(metrics["academicUnique"]),
            "topWord": metrics["topWord"],
            "topCount": metrics["topCount"],
        },
        "correctedText": corrected_text,
        "revisedText": revised_text,
        "upgrades": upgrades[:20],
        "revisionNote": "纠错稿修正语法、拼写和标点；润色稿在此基础上减少口语化/模板化表达并替换部分基础词。新增论据和更深入的论证仍需结合自己的真实观点补充。",
        "generatedAt": now or datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
