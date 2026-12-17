"""Read a bounded manufacturer PDF from stdin. Output only page-tagged candidate evidence."""
import json
import re
import sys
from hashlib import sha256
from io import BytesIO

from pypdf import PdfReader

LIMIT = 10 * 1024 * 1024
TOPICS = {
    "supply": re.compile(r"supply voltage|operating voltage|input voltage|recommended operating|VDD.{0,35}\d[.]\d", re.I),
    "pins": re.compile(r"pin (?:name|function|description|configuration)|pinout|pin no\.", re.I),
    "application": re.compile(r"decoupl|bypass capac|application circuit|layout guideline|layout recommendation", re.I),
}


def extract(model, pages):
    if not re.fullmatch(r"[\w.+-]{3,90}", model, re.ASCII):
        return None
    identity = re.compile(r"(?<![A-Za-z0-9])" + re.escape(model) + r"(?![A-Za-z0-9])", re.I)
    found, scores = {}, {}
    matched = False
    for index, text in enumerate(pages, 1):
        normalized = " ".join(text.split())
        if index <= 3 and identity.search(normalized):
            matched = True
        if index == 3 and not matched:
            return None
        for name, pattern in TOPICS.items():
            hit = pattern.search(normalized)
            if hit:
                context = normalized[max(0, hit.start()-28):hit.end()+120]
                score = int(index > 1) + int("table" in context.lower())
                if name == "pins" and re.search(r"pin (?:function|description)", context, re.I):
                    score += 3
                if "..." in context or "…" in context:
                    score -= 5
                if name == "pins" and re.search(r"\b(?:GND|VDD|DIN|VSS)\b", normalized):
                    score += 2
                if name == "supply" and re.search(r"\d\.\d", context):
                    score += 2
                if score > scores.get(name, -1):
                    found[name] = f"p.{index} {name} · " + context
                    scores[name] = score
        if index >= 16 and len(found) == len(TOPICS):
            break
    return list(found.values()) if matched and found else None


def main():
    data = sys.stdin.buffer.read(LIMIT + 1)
    if not data.startswith(b"%PDF-") or len(data) > LIMIT:
        raise ValueError("Invalid PDF input")
    reader = PdfReader(BytesIO(data))
    # Public read-only PDFs can declare encryption. PdfReader rejects inaccessible pages.
    excerpts = extract(sys.argv[1], (page.extract_text()[:30000] for page in reader.pages[:48]))
    print(json.dumps({"sha256": sha256(data).hexdigest(), "excerpts": excerpts}))


if __name__ == "__main__":
    main()
