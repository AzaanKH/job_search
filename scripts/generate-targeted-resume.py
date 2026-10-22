"""Render a structured resume variant to PDF.

Usage:
    python scripts/generate-targeted-resume.py --variant variant.json --out resume.pdf

The variant JSON is produced by the app (resume_variants.content_json) or
written by hand; see scripts/resume-variants/backend-platform.json. Every
string is rendered as text (escaped), never as markup, so the PDF says exactly
what the variant says. Requires: pip install reportlab
"""

import argparse
import json
import sys
from pathlib import Path
from xml.sax.saxutils import escape

try:
    from reportlab.lib.colors import HexColor
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
except ImportError:
    sys.stderr.write("reportlab is not installed. Run: pip install reportlab\n")
    sys.exit(2)


NAVY = HexColor("#17324D")
GRAY = HexColor("#4B5563")

STYLES = {
    "name": ParagraphStyle("name", fontName="Helvetica-Bold", fontSize=18, leading=20, textColor=NAVY, alignment=TA_CENTER),
    "contact": ParagraphStyle("contact", fontName="Helvetica", fontSize=8.5, leading=11, textColor=GRAY, alignment=TA_CENTER),
    "section": ParagraphStyle("section", fontName="Helvetica-Bold", fontSize=10.2, leading=12, textColor=NAVY, spaceBefore=5, spaceAfter=2),
    "body": ParagraphStyle("body", fontName="Helvetica", fontSize=8.5, leading=10.4, textColor=HexColor("#111827")),
    "bullet": ParagraphStyle("bullet", fontName="Helvetica", fontSize=8.35, leading=10.25, leftIndent=10, firstLineIndent=-6, bulletIndent=2, spaceAfter=1.2),
    "role": ParagraphStyle("role", fontName="Helvetica-Bold", fontSize=8.8, leading=10.5),
    "date": ParagraphStyle("date", fontName="Helvetica", fontSize=8.5, leading=10.5, alignment=2),
}


def text(value):
    return escape(str(value or ""))


def section(title):
    rule = Table(
        [[""]],
        colWidths=[7.15 * inch],
        rowHeights=[0.7],
        style=TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("LINEBELOW", (0, 0), (-1, -1), 0, NAVY)]),
    )
    return [Paragraph(text(title).upper(), STYLES["section"]), rule]


def heading(left, right):
    cell_style = TableStyle(
        [
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
        ]
    )
    return Table(
        [[Paragraph(text(left), STYLES["role"]), Paragraph(text(right), STYLES["date"])]],
        colWidths=[5.55 * inch, 1.6 * inch],
        style=cell_style,
    )


def build_story(variant):
    story = [Paragraph(text(variant.get("name")), STYLES["name"])]
    if variant.get("contact"):
        story.append(Paragraph(text(variant["contact"]), STYLES["contact"]))
    story.append(Spacer(1, 3))
    summary = variant.get("summary")
    if summary:
        story.append(Paragraph(text(summary["text"] if isinstance(summary, dict) else summary), STYLES["body"]))

    for block in variant.get("sections", []):
        story += section(block["heading"])
        for entry in block.get("entries") or []:
            story.append(heading(entry.get("heading"), entry.get("dates") or ""))
            for bullet in entry.get("bullets") or []:
                story.append(Paragraph("• " + text(bullet["text"] if isinstance(bullet, dict) else bullet), STYLES["bullet"]))
            for line in entry.get("lines") or []:
                story.append(Paragraph(text(line["text"] if isinstance(line, dict) else line), STYLES["body"]))
        for line in block.get("lines") or []:
            label = line.get("label") if isinstance(line, dict) else None
            body = line["text"] if isinstance(line, dict) else line
            markup = f"<b>{text(label)}:</b> {text(body)}" if label else text(body)
            story.append(Paragraph(markup, STYLES["body"]))
    return story


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--variant", required=True, help="Path to a variant JSON file, or - for stdin")
    parser.add_argument("--out", required=True, help="Output PDF path")
    parser.add_argument("--title", default=None)
    args = parser.parse_args()

    raw = sys.stdin.read() if args.variant == "-" else Path(args.variant).read_text(encoding="utf-8")
    variant = json.loads(raw)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    name = variant.get("name") or "Resume"
    doc = SimpleDocTemplate(
        str(out),
        pagesize=letter,
        rightMargin=0.48 * inch,
        leftMargin=0.48 * inch,
        topMargin=0.34 * inch,
        bottomMargin=0.32 * inch,
        title=args.title or f"{name} - Resume",
        author=name,
    )
    doc.build(build_story(variant))
    print(out.resolve())


if __name__ == "__main__":
    main()
