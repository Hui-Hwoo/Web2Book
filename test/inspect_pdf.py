"""Prints facts about a PDF as JSON for the e2e test. Needs PyMuPDF."""
import json
import re
import sys

import pymupdf

doc = pymupdf.open(sys.argv[1])
toc = doc.get_toc()
text_pages = [p.get_text() for p in doc]
pages_with_number = sum(1 for i, t in enumerate(text_pages) if re.search(rf"\b{i + 1}\s*/\s*{len(doc)}\b", t))
toc_page_links = 0
for p in doc:
    t = p.get_text()
    if "Contents" in t[:200]:
        toc_page_links += sum(1 for l in p.get_links() if l.get("kind") == pymupdf.LINK_GOTO or l.get("kind") == pymupdf.LINK_NAMED)
    elif toc_page_links:
        # contents can span several pages; keep counting until links stop
        n = sum(1 for l in p.get_links() if l.get("kind") in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED))
        if n > 10:
            toc_page_links += n
        else:
            break
chapter_titles = [t for (lvl, t, _pg) in toc if lvl == 1]
starts = 0
for (lvl, title, pg) in toc:
    if lvl != 1 or pg < 1:
        continue
    blocks = [b for b in doc[pg - 1].get_text("blocks") if b[4].strip()]
    if blocks and blocks[0][4].strip().replace("\n", " ")[:20] == title.strip()[:20]:
        starts += 1
code_lines = []
indented = False
for p in doc:
    for b in p.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            spans = line["spans"]
            if spans and "Mono" in spans[0]["font"] or (spans and "Menlo" in spans[0]["font"]):
                code_lines.append("".join(s["text"] for s in spans))
                if spans[0]["text"].startswith("    "):
                    indented = True
vector_pages = sum(1 for p in doc if len(p.get_drawings()) > 20)
images = sum(len(p.get_images(full=True)) for p in doc)
print(json.dumps({
    "pages": len(doc),
    "pagesWithNumber": pages_with_number,
    "outline": len(toc),
    "outlineLevel1": len(chapter_titles),
    "internalLinksOnTocPages": toc_page_links,
    "chapterStartsAtTop": starts,
    "images": images,
    "vectorPages": vector_pages,
    "codeIndented": indented,
    "codeText": "\n".join(code_lines[:400]),
    "text": "\n".join(text_pages),
}))
