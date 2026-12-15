"""One-page digital extraction and selective OCR; no document-wide raster allocation."""

from contextlib import closing
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from document_processor.contracts import Limits, UnitOptions
from document_processor.intermediate import Cell, Intermediate, Row, SourceRef, Table, TextBlock, engine, export_ir
from document_processor.ocr import recognize
from document_processor.policy import ProcessingError, require


def digital_page(
    path: Path, ordinal: int
) -> tuple[list[TextBlock], list[Table], list[tuple[float, float, float, float]], dict[str, Any], list[str]]:
    """Select only one pdfplumber page; normalize displayed MediaBox coordinates."""
    import pdfplumber

    with pdfplumber.open(path, pages=[ordinal]) as document:
        require(bool(document.pages), "PDF page ordinal is outside the document")
        page = document.pages[0]
        page = page.dedupe_chars(tolerance=1)
        left, top, _, _ = page.bbox

        def box(value: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
            return (
                max(0.0, min(1.0, (value[0] - left) / page.width)),
                max(0.0, min(1.0, (value[1] - top) / page.height)),
                max(0.0, min(1.0, (value[2] - left) / page.width)),
                max(0.0, min(1.0, (value[3] - top) / page.height)),
            )

        source = SourceRef(page=ordinal)
        words = [
            TextBlock(
                text=word["text"],
                box=box((word["x0"], word["top"], word["x1"], word["bottom"])),
                method="digital",
                source=source,
            )
            for word in page.extract_words()
            if word["text"].strip()
        ]
        images = [box((item["x0"], item["top"], item["x1"], item["bottom"])) for item in page.images]
        tables: list[Table] = []
        warnings_out: list[str] = []
        try:
            found_tables = page.find_tables()
            require(len(found_tables) <= 100, "PDF table count exceeded")
            for table in found_tables:
                rows = []
                for row_index, row in enumerate(table.extract(), 1):
                    cells = []
                    for col, raw in enumerate(row, 1):
                        cell_box = table.rows[row_index - 1].cells[col - 1]
                        cells.append(
                            Cell(
                                raw=raw or "",
                                type="str" if raw else "empty",
                                column=col,
                                source=SourceRef(page=ordinal, row=row_index, column=col),
                                box=box(cell_box) if cell_box else None,
                            )
                        )
                    rows.append(Row(row=row_index, cells=cells, blank=not any(cell.raw for cell in cells)))
                tables.append(Table(source=source, rows=rows, box=box(table.bbox)))
        except Exception:
            warnings_out.append("TABLE_EXTRACTION_INCOMPLETE: digital text observations retained")
        return (
            words,
            tables,
            images,
            {
                "widthPoints": float(page.width),
                "heightPoints": float(page.height),
                "rotationDegrees": page.rotation,
                "coordinateSpace": "displayed_media_box_normalized_top_left",
            },
            warnings_out,
        )


def overlaps(first: tuple[float, float, float, float], second: tuple[float, float, float, float]) -> float:
    """Fraction of the smaller word box covered; useful for suppressing overlapping layers."""
    area = max(0.0, min(first[2], second[2]) - max(first[0], second[0])) * max(
        0.0, min(first[3], second[3]) - max(first[1], second[1])
    )
    smaller = min(
        max(0.0, first[2] - first[0]) * max(0.0, first[3] - first[1]),
        max(0.0, second[2] - second[0]) * max(0.0, second[3] - second[1]),
    )
    return area / max(smaller, 1e-12)


def pdf_unit(path: Path, options: UnitOptions, limits: Limits, identity: dict[str, Any]) -> dict[str, Any]:
    """Handle a single page, retaining digital observations when OCR alone fails."""
    import pypdfium2

    try:
        document = pypdfium2.PdfDocument(path)
    except pypdfium2.PdfiumError as error:
        code = "ENCRYPTED_DOCUMENT" if "password" in str(error).lower() else "CORRUPT_INPUT"
        raise ProcessingError(code, "PDF cannot be opened without a valid readable structure") from error
    with document:
        require(1 <= options.ordinal <= len(document), "PDF page ordinal is outside the document")
        with closing(document[options.ordinal - 1]) as native:
            native.set_cropbox(*native.get_mediabox())
            width, height = native.get_size()
            require(
                width > 0 and height > 0 and width * height * (options.adapter.dpi / 72) ** 2 <= limits.max_pixels,
                "PDF page dimensions exceed raster budget",
            )
            try:
                blocks, tables, images, metadata, warnings_out = digital_page(path, options.ordinal)
            except Exception:
                blocks, tables, images = [], [], []
                metadata = {"widthPoints": width, "heightPoints": height, "rotationDegrees": native.get_rotation()}
                warnings_out = ["DIGITAL_EXTRACTION_FAILED: attempting bounded OCR fallback"]
            chars = "".join(block.text for block in blocks)
            meaningful = sum(char.isalnum() for char in chars)
            suspect = bool(chars) and meaningful / max(1, len(chars)) < 0.5
            if suspect:
                blocks = []
                warnings_out.append("UNRELIABLE_DIGITAL_LAYER: OCR used instead of malformed text")
            needs_ocr = (
                not blocks
                or meaningful < 20
                or any((right - left) * (bottom - top) > 0.02 for left, top, right, bottom in images)
            )
            result = Intermediate(
                **identity,
                kind="pdf_page",
                text_blocks=blocks,
                tables=tables,
                engines=[engine("pdfplumber"), engine("pypdfium2")],
                metadata={
                    **metadata,
                    "page": options.ordinal,
                    "ocrNeeded": needs_ocr,
                    "ocrCandidateRegions": [list(box) for box in images]
                    if images
                    else ([[0, 0, 1, 1]] if needs_ocr else []),
                },
                warnings=warnings_out,
                quality={
                    "digitalCharacterCount": len(chars),
                    "digitalWordCount": len(blocks),
                    "digitalAlphanumericFraction": meaningful / max(1, len(chars)),
                },
            )
            if (needs_ocr or options.adapter.ocr_mode == "always") and options.adapter.ocr_mode != "never":
                bitmap = native.render(scale=options.adapter.dpi / 72)
                try:
                    with bitmap.to_pil() as raster:
                        # Mask existing digital words so full-page OCR cannot repeat a hidden text layer.
                        draw = ImageDraw.Draw(raster)
                        for block in blocks:
                            left, top, right, bottom = block.box
                            draw.rectangle(
                                (
                                    max(0, int(left * raster.width) - 1),
                                    max(0, int(top * raster.height) - 1),
                                    min(raster.width, int(right * raster.width) + 1),
                                    min(raster.height, int(bottom * raster.height) + 1),
                                ),
                                fill="white",
                            )
                        try:
                            recognized, warnings_ocr, measures, transforms, ocr_engine = recognize(
                                raster, options.adapter, limits, SourceRef(page=options.ordinal)
                            )
                            added = [
                                block
                                for block in recognized
                                if not any(overlaps(block.box, digital.box) > 0.5 for digital in blocks)
                            ]
                            result.text_blocks.extend(added)
                            result.warnings.extend(warnings_ocr)
                            result.quality.update(measures)
                            if blocks and measures.get("blank"):
                                result.quality["blank"] = False
                                result.quality["ocrCandidateBlankAfterMasking"] = True
                                result.warnings = [
                                    warning.replace("BLANK_SOURCE", "BLANK_OCR_CANDIDATE")
                                    for warning in result.warnings
                                ]
                            result.quality["suppressedOverlappingWords"] = len(recognized) - len(added)
                            result.transforms = transforms
                            if ocr_engine:
                                result.engines.append(ocr_engine)
                        except ProcessingError as error:
                            if not blocks:
                                raise
                            result.warnings.append(
                                f"{error.code}: digital text preserved; OCR content remains incomplete"
                            )
                            result.quality["ocrIncomplete"] = True
                finally:
                    bitmap.close()
            elif needs_ocr:
                result.warnings.append("OCR_DISABLED: page requires recognition")
            result.text_blocks.sort(key=lambda block: (round(block.box[1], 2), block.box[0]))
            require(
                sum(len(block.text) for block in result.text_blocks) <= limits.max_artifact_bytes,
                "Page text exceeds artifact budget",
            )
            payload = export_ir(result)
            payload["page"] = options.ordinal
            return payload


def image_unit(path: Path, options: UnitOptions, limits: Limits, identity: dict[str, Any]) -> dict[str, Any]:
    """Decode exactly one JPG/PNG/TIFF frame and preserve original pixel coordinates."""
    with Image.open(path) as image:
        image.seek(options.ordinal - 1)
        require(image.width * image.height <= limits.max_pixels, "Image pixel limit exceeded")
        require(
            image.width * image.height * 12 <= limits.max_decompressed_bytes, "Image preprocessing byte budget exceeded"
        )
        blocks, warnings_out, measures, transforms, ocr_engine = recognize(
            image, options.adapter, limits, SourceRef(frame=options.ordinal)
        )
        result = Intermediate(
            **identity,
            kind="image_frame",
            text_blocks=blocks,
            warnings=warnings_out,
            quality=measures,
            transforms=transforms,
            engines=[engine("pillow")],
            metadata={
                "frame": options.ordinal,
                "width": image.width,
                "height": image.height,
                "coordinateSpace": "original_pixels_normalized_top_left",
            },
        )
        if ocr_engine:
            result.engines.append(ocr_engine)
        payload = export_ir(result)
        payload["frame"] = options.ordinal
        return payload
