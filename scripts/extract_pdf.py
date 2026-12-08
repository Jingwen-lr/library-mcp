"""Extracts per-page text from the Dietary Guidelines PDF into data/corpus/dga-2020-2025.pages.json.

Usage: python3 scripts/extract_pdf.py Dietary_Guidelines_for_Americans-2020-2025.pdf data/corpus/dga-2020-2025.pages.json
The PDF is at https://www.dietaryguidelines.gov (public domain). Needs `pip install pypdf`.
"""
import json
import re
import sys

from pypdf import PdfReader

pages = []
for i, page in enumerate(PdfReader(sys.argv[1]).pages):
    text = re.sub(r"[ \t]+", " ", page.extract_text() or "")
    pages.append({"page": i + 1, "text": text.strip()})
json.dump(pages, open(sys.argv[2], "w"))
print(len(pages), "pages")
