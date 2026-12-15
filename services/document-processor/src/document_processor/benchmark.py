"""Separately runnable PDF adapter benchmark with bounded subprocesses and actual RSS samples."""

import argparse
import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from typing import Any
from uuid import uuid4

from document_processor.contracts import AdapterOptions, Limits, UnitOptions
from document_processor.processing_api import stop_process


def generate_pdf(path: Path, pages: int, kind: str) -> None:
    """Generate a synthetic source incrementally; no array of page rasters is retained."""
    from PIL import Image, ImageDraw, ImageFont

    image_stream = b""
    if kind != "digital":
        with Image.new("RGB", (1200, 800), "white") as image:
            draw = ImageDraw.Draw(image)
            font = ImageFont.load_default(size=36)
            for index, text in enumerate(
                [
                    "INVOICE BENCHMARK-1000",
                    "Example supplier",
                    "Subtotal USD 100.00",
                    "Tax USD 5.00",
                    "Total USD 105.00",
                ]
            ):
                draw.text((60, 60 + index * 100), text, font=font, fill="black")
            buffer = io.BytesIO()
            image.save(buffer, format="JPEG")
            image_stream = buffer.getvalue()
    with path.open("wb") as stream:
        offsets = [0]
        stream.write(b"%PDF-1.4\n")

        def write(number: int, value: bytes) -> None:
            offsets.append(stream.tell())
            stream.write(f"{number} 0 obj\n".encode() + value + b"\nendobj\n")

        write(1, b"<< /Type /Catalog /Pages 2 0 R >>")
        write(
            2,
            f"<< /Type /Pages /Count {pages} /Kids [{' '.join(f'{5 + i * 2} 0 R' for i in range(pages))}] >>".encode(),
        )
        write(3, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
        write(
            4,
            f"<< /Type /XObject /Subtype /Image /Width 1200 /Height 800 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(image_stream)} >>\nstream\n".encode()
            + image_stream
            + b"\nendstream",
        )
        for index in range(pages):
            page_id = 5 + index * 2
            write(
                page_id,
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents {page_id + 1} 0 R >>".encode(),
            )
            content = (
                b"q 600 0 0 400 0 0 cm /Im1 Do Q"
                if kind == "scan" or (kind == "mixed" and index % 2)
                else f"BT /F1 18 Tf 40 350 Td (Synthetic digital invoice page {index + 1} total USD 105.00) Tj ET".encode()
            )
            write(page_id + 1, f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream")
        position = stream.tell()
        stream.write(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
        for offset in offsets[1:]:
            stream.write(f"{offset:010d} 00000 n \n".encode())
        stream.write(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{position}\n%%EOF\n".encode())


def rss_tree(pid: int) -> int:
    """Sample Linux child-tree RSS bytes; shared pages may be counted more than once."""
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        own = next((int(line.split()[1]) * 1024 for line in status.splitlines() if line.startswith("VmRSS:")), 0)
        children = Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
        return own + sum(rss_tree(int(child)) for child in children)
    except (FileNotFoundError, PermissionError, ProcessLookupError):
        return 0


def run_unit(source: Path, options: UnitOptions, limits: Limits, document_id: str) -> dict[str, Any]:
    """Use the exact production sandbox entrypoint and kill the entire unit process group on timeout."""
    started = time.monotonic()
    peak = 0
    with tempfile.TemporaryDirectory(prefix="bench-unit-") as name:
        scratch = Path(name)
        unit_id = str(uuid4())
        (scratch / "request.json").write_text(
            json.dumps(
                {
                    "source": str(source),
                    "sourceName": source.name,
                    "documentId": document_id,
                    "unitId": unit_id,
                    "format": "pdf",
                    "options": options.model_dump(by_alias=True),
                    "limits": limits.model_dump(by_alias=True),
                }
            )
        )
        env = {
            "PATH": os.environ["PATH"],
            "PYTHONDONTWRITEBYTECODE": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "OMP_THREAD_LIMIT": "2",
            "HOME": name,
            "TMPDIR": name,
            "LANG": "C.UTF-8",
        }
        process = subprocess.Popen(
            [sys.executable, "-m", "document_processor.unit_runner", name],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            while process.poll() is None:
                peak = max(peak, rss_tree(process.pid))
                if time.monotonic() - started > limits.duration_ms / 1000 + 2:
                    stop_process(process)
                    process.wait(timeout=5)
                    return {
                        "page": options.ordinal,
                        "status": "failed",
                        "error": {"code": "DEADLINE_EXCEEDED"},
                        "seconds": time.monotonic() - started,
                        "sampledPeakChildTreeRssBytes": peak,
                    }
                time.sleep(0.05)
            result_path = scratch / "result.json"
            result = (
                json.loads(result_path.read_text())
                if result_path.exists()
                else {"status": "failed", "error": {"code": "PROCESSOR_CRASH"}}
            )
            result.update(page=options.ordinal, seconds=time.monotonic() - started, sampledPeakChildTreeRssBytes=peak)
            if result["status"] == "succeeded":
                data = json.loads((scratch / "artifact.json").read_text())
                result["structure"] = data if options.kind == "probe" else None
                result["ocrWords"] = sum(block["method"] == "ocr" for block in data.get("textBlocks", []))
            return result
        finally:
            if process.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    stop_process(process)
                process.wait(timeout=5)


def main() -> None:
    """Record a report only for pages actually run; interrupted/short runs never become 1,000-page claims."""
    parser = argparse.ArgumentParser(description=__doc__)
    source_group = parser.add_mutually_exclusive_group(required=True)
    source_group.add_argument("--input", type=Path)
    source_group.add_argument("--generate-pages", type=int, choices=range(1, 1001), metavar="1..1000")
    parser.add_argument("--generated-kind", choices=["digital", "scan", "mixed"], default="digital")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, choices=[1, 2], default=1)
    parser.add_argument("--ocr-mode", choices=["auto", "always", "never"], default="auto")
    parser.add_argument("--unit-timeout-seconds", type=int, default=30)
    args = parser.parse_args()
    if sys.platform != "linux":
        parser.error("Run inside the Linux document-processor image")
    limits = Limits(
        max_file_bytes=536870912,
        max_pages=1000,
        max_decompressed_bytes=536870912,
        max_zip_entries=10000,
        max_compression_ratio=200,
        max_rows=500000,
        max_columns=512,
        max_sheets=100,
        max_cells=5000000,
        rows_per_unit=500,
        max_pixels=40000000,
        max_artifact_bytes=2097152,
        max_cell_chars=32768,
        duration_ms=args.unit_timeout_seconds * 1000,
        memory_bytes=1073741824,
    )
    adapter = AdapterOptions(ocr_mode=args.ocr_mode)
    document_id = str(uuid4())
    started = time.monotonic()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pdf-benchmark-") as name:
        source = args.input.resolve() if args.input else Path(name) / "synthetic.pdf"
        if args.generate_pages:
            generate_pdf(source, args.generate_pages, args.generated_kind)
        if source.stat().st_size > limits.max_file_bytes:
            parser.error("Input exceeds file policy")
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        discovery = run_unit(source, UnitOptions(kind="probe", adapter=adapter), limits, document_id)
        if discovery["status"] != "succeeded":
            raise RuntimeError(f"Probe failed: {discovery.get('error')}")
        pages = discovery["structure"]["pageCount"]
        counts = {"succeeded": 0, "failed": 0}
        peak = 0
        ocr_words = 0
        with (
            args.output.with_suffix(".pages.jsonl").open("w") as log,
            ThreadPoolExecutor(max_workers=args.workers) as pool,
        ):
            next_page = 1
            pending = {}
            while next_page <= pages or pending:
                while next_page <= pages and len(pending) < args.workers:
                    future = pool.submit(
                        run_unit,
                        source,
                        UnitOptions(kind="pdf_page", ordinal=next_page, adapter=adapter),
                        limits,
                        document_id,
                    )
                    pending[future] = next_page
                    next_page += 1
                completed, _ = wait(pending, return_when=FIRST_COMPLETED)
                for future in completed:
                    result = future.result()
                    pending.pop(future)
                    counts[result["status"]] += 1
                    peak = max(peak, result["sampledPeakChildTreeRssBytes"])
                    ocr_words += result.get("ocrWords", 0)
                    log.write(json.dumps(result) + "\n")
                    log.flush()
        report = {
            "scope": "adapter subprocesses; excludes upload/queue/LLM overhead",
            "synthetic": bool(args.generate_pages),
            "generatedKind": args.generated_kind if args.generate_pages else None,
            "sourceSha256": digest,
            "sourceBytes": source.stat().st_size,
            "pagesDiscovered": pages,
            "pagesExecuted": sum(counts.values()),
            "outcomes": counts,
            "workers": args.workers,
            "ocrWords": ocr_words,
            "wallSeconds": time.monotonic() - started,
            "maximumSampledPerUnitChildTreeRssBytes": peak,
            "rssSamplingIntervalMs": 50,
            "rssCaveat": "Per-unit child-tree RSS samples include Tesseract; shared pages can be counted twice; excludes source cache/container total and may miss transient peaks",
            "adapter": adapter.model_dump(by_alias=True),
            "limits": limits.model_dump(by_alias=True),
        }
        args.output.write_text(json.dumps(report, indent=2))
        print(json.dumps(report))


if __name__ == "__main__":
    main()
