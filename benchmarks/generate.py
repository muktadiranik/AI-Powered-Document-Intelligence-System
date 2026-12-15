"""Generate explicitly synthetic stress inputs using the production benchmark writer."""

import argparse
import hashlib
import json
from pathlib import Path

from document_processor.benchmark import generate_pdf


def main() -> None:
    """Write one PDF at a time; the shared scan image is not an accuracy dataset."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--digital-pages", type=int, default=1000)
    parser.add_argument("--ocr-pages", type=int, default=8)
    args = parser.parse_args()
    if not 1 <= args.digital_pages <= 1000 or not 1 <= args.ocr_pages <= 1000:
        parser.error("Page counts must be between 1 and 1000")
    args.output.mkdir(parents=True, exist_ok=True)
    manifest = []
    for name, count, kind in [
        ("digital", args.digital_pages, "digital"),
        ("scan", args.ocr_pages, "scan"),
        ("mixed", args.ocr_pages, "mixed"),
        ("pilot", 16, "digital"),
        ("recovery", 24, "mixed"),
    ]:
        path = args.output / f"{name}.pdf"
        generate_pdf(path, count, kind)
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        manifest.append(
            {
                "path": path.name,
                "pages": count,
                "kind": kind,
                "bytes": path.stat().st_size,
                "sha256": digest,
            }
        )
    (args.output / "manifest.json").write_text(
        json.dumps(
            {
                "synthetic": True,
                "purpose": "Repeated-template stress only; no extraction accuracy claim",
                "files": manifest,
            },
            indent=2,
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
