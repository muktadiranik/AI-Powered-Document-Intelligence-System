"""Bounded Tesseract CLI adapter and reversible image preprocessing."""

import csv
import math
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps, ImageStat

from document_processor.contracts import AdapterOptions, Limits
from document_processor.intermediate import Engine, SourceRef, TextBlock
from document_processor.policy import ProcessingError, require

IDENTITY = np.eye(3)


def rotation_inverse(width: int, height: int, new_width: int, new_height: int, angle: float) -> np.ndarray:
    """Map Pillow's expanded counterclockwise rotation back to its input pixel edges."""
    radians = math.radians(angle)
    cosine, sine = math.cos(radians), math.sin(radians)
    return np.array(
        [
            [cosine, -sine, width / 2 - cosine * new_width / 2 + sine * new_height / 2],
            [sine, cosine, height / 2 - sine * new_width / 2 - cosine * new_height / 2],
            [0, 0, 1],
        ]
    )


def mapped_box(
    box: tuple[float, float, float, float], matrix: np.ndarray, size: tuple[int, int]
) -> tuple[tuple[float, float, float, float], list[tuple[float, float]]]:
    """Preserve all four mapped corners; axis-aligned box is a convenience envelope."""
    left, top, right, bottom = box
    polygon = []
    for x, y in [(left, top), (right, top), (right, bottom), (left, bottom)]:
        point = matrix @ np.array([x, y, 1])
        polygon.append((min(1.0, max(0.0, float(point[0] / size[0]))), min(1.0, max(0.0, float(point[1] / size[1])))))
    xs, ys = zip(*polygon, strict=True)
    return (min(xs), min(ys), max(xs), max(ys)), polygon


def quality(image: Image.Image) -> dict[str, Any]:
    """Descriptive image statistics, not an accuracy estimate."""
    with image.convert("L") as gray:
        gray.thumbnail((512, 512))
        array = np.asarray(gray, dtype=np.float32)
        return {
            "inkFraction": float(np.mean(array < 220)),
            "contrastStdDev": float(ImageStat.Stat(gray).stddev[0]),
            "edgeVariance": float(np.var(np.diff(array, axis=0))) if array.shape[0] > 1 else 0.0,
        }


def run_tesseract(image: Path, output: Path, arguments: list[str], timeout: float) -> None:
    """No shell, arbitrary arguments, network, or unbounded stdout/stderr capture."""
    executable = shutil.which("tesseract")
    if not executable:
        raise ProcessingError("OCR_UNAVAILABLE", "Tesseract executable is not installed", True)
    try:
        with output.with_suffix(".log").open("wb") as log:
            result = subprocess.run(
                [executable, str(image), str(output), *arguments],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=log,
                timeout=max(0.1, timeout),
                check=False,
            )
        if result.returncode:
            raise ProcessingError("OCR_FAILED", "OCR engine could not process this unit")
    except subprocess.TimeoutExpired as error:
        raise ProcessingError("OCR_TIMEOUT", "OCR engine exceeded its bounded deadline") from error


def skew_angle(image: Image.Image, maximum: float) -> float:
    """Projection-profile deskew on a tiny grayscale copy; ambiguous estimates stay at zero."""
    with image.convert("L") as gray:
        gray.thumbnail((512, 512))

        def score(angle: float) -> float:
            with gray.rotate(angle, expand=True, fillcolor=255) as rotated:
                counts = np.sum(np.asarray(rotated) < 160, axis=1)
                return float(np.sum(np.diff(counts.astype(float)) ** 2))

        baseline = score(0)
        angles = np.arange(-maximum, maximum + 0.25, 0.5)
        best = max(angles, key=lambda value: score(float(value))) if len(angles) else 0.0
        return float(best) if score(float(best)) > baseline * 1.15 else 0.0


def recognize(
    image: Image.Image, settings: AdapterOptions, limits: Limits, source: SourceRef
) -> tuple[list[TextBlock], list[str], dict[str, Any], list[dict[str, Any]], Engine | None]:
    """OCR one raster/frame and map observations back to the untouched original canvas."""
    started = time.monotonic()
    original_size = image.size
    require(image.width * image.height <= limits.max_pixels, "Image pixel limit exceeded")
    require(
        image.width * image.height * 12 <= limits.max_decompressed_bytes, "Image preprocessing byte budget exceeded"
    )
    warnings_out: list[str] = []
    measures = quality(image)
    measures["blank"] = measures["inkFraction"] < 0.0001
    if measures["blank"]:
        return [], ["BLANK_SOURCE: no visible text detected"], measures, [], None
    if measures["contrastStdDev"] < 1 and measures["edgeVariance"] < 0.5:
        return (
            [],
            ["UNREADABLE_SOURCE: insufficient source contrast", "LOW_CONTRAST: recognition withheld"],
            measures,
            [],
            None,
        )
    if settings.ocr_mode == "never":
        return [], ["OCR_DISABLED: non-digital content was not recognized"], measures, [], None
    processed = image.copy()
    matrix = IDENTITY.copy()
    operations: list[dict[str, Any]] = []
    try:
        orientation = int(image.getexif().get(274, 1))
        exif_matrices = {
            2: [[-1, 0, image.width], [0, 1, 0], [0, 0, 1]],
            3: [[-1, 0, image.width], [0, -1, image.height], [0, 0, 1]],
            4: [[1, 0, 0], [0, -1, image.height], [0, 0, 1]],
            5: [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
            6: [[0, 1, 0], [-1, 0, image.height], [0, 0, 1]],
            7: [[0, -1, image.width], [-1, 0, image.height], [0, 0, 1]],
            8: [[0, -1, image.width], [1, 0, 0], [0, 0, 1]],
        }
        if settings.orientation and orientation in exif_matrices:
            transformed = ImageOps.exif_transpose(processed)
            processed.close()
            processed = transformed
            matrix = matrix @ np.array(exif_matrices[orientation])
            operations.append({"operation": "exif", "orientation": orientation})
        if settings.preprocess != "none":
            transformed = ImageOps.autocontrast(processed.convert("L"))
            processed.close()
            processed = transformed
            operations.append({"operation": "grayscale_autocontrast"})
        with tempfile.TemporaryDirectory(prefix="ocr-") as directory:
            root = Path(directory)
            input_path = root / "input.png"
            output = root / "recognized"
            processed.save(input_path, dpi=(settings.dpi, settings.dpi))
            if settings.orientation:
                try:
                    run_tesseract(
                        input_path,
                        root / "orientation",
                        ["--psm", "0", "-l", "osd"],
                        min(5.0, settings.ocr_timeout_seconds),
                    )
                    osd = (root / "orientation.osd").read_text()
                    values = dict(line.split(":", 1) for line in osd.splitlines() if ":" in line)
                    angle = -float(values.get("Rotate", "0"))
                    confidence = float(values.get("Orientation confidence", "0"))
                    measures["orientationConfidence"] = confidence
                    if confidence >= settings.orientation_confidence and angle:
                        previous = processed.size
                        transformed = processed.rotate(angle, expand=True, fillcolor="white")
                        processed.close()
                        processed = transformed
                        matrix = matrix @ rotation_inverse(*previous, *processed.size, angle)
                        operations.append({"operation": "orientation", "counterclockwiseDegrees": angle})
                    elif confidence < settings.orientation_confidence:
                        warnings_out.append("ORIENTATION_UNCERTAIN: original orientation retained")
                except ProcessingError:
                    warnings_out.append("ORIENTATION_UNCERTAIN: OSD had insufficient reliable content")
            if settings.deskew and settings.max_skew_degrees:
                angle = skew_angle(processed, settings.max_skew_degrees)
                radians = math.radians(angle)
                estimate = (
                    abs(processed.width * math.cos(radians)) + abs(processed.height * math.sin(radians)) + 2
                ) * (abs(processed.height * math.cos(radians)) + abs(processed.width * math.sin(radians)) + 2)
                if angle and estimate <= min(limits.max_pixels, limits.max_decompressed_bytes / 12):
                    previous = processed.size
                    transformed = processed.rotate(angle, expand=True, fillcolor="white")
                    processed.close()
                    processed = transformed
                    matrix = matrix @ rotation_inverse(*previous, *processed.size, angle)
                    operations.append({"operation": "deskew", "counterclockwiseDegrees": angle})
            if settings.preprocess == "threshold":
                transformed = processed.convert("L").point(lambda pixel: 255 if pixel >= 160 else 0)
                processed.close()
                processed = transformed
                operations.append({"operation": "threshold", "threshold": 160})
            processed.save(input_path, dpi=(settings.dpi, settings.dpi))
            remaining = min(settings.ocr_timeout_seconds, limits.duration_ms / 1000) - (time.monotonic() - started)
            if remaining <= 0:
                raise ProcessingError("OCR_TIMEOUT", "Preprocessing exhausted the unit OCR deadline")
            run_tesseract(
                input_path,
                output,
                ["-l", settings.language, "--oem", "1", "--psm", str(settings.psm), "tsv"],
                remaining,
            )
            blocks: list[TextBlock] = []
            dropped = 0
            with output.with_suffix(".tsv").open(encoding="utf-8", newline="") as stream:
                for word in csv.DictReader(stream, delimiter="\t"):
                    if word["level"] != "5" or not word["text"].strip():
                        continue
                    confidence = float(word["conf"])
                    if confidence < settings.min_word_confidence:
                        dropped += 1
                        continue
                    left, top, width, height = (int(word[key]) for key in ["left", "top", "width", "height"])
                    box, polygon = mapped_box((left, top, left + width, top + height), matrix, original_size)
                    blocks.append(
                        TextBlock(
                            text=word["text"],
                            box=box,
                            polygon=polygon,
                            method="ocr",
                            confidence=confidence,
                            source=source,
                        )
                    )
                    require(len(blocks) <= 50000, "OCR word count exceeded")
            measures.update(
                acceptedWords=len(blocks),
                rejectedLowConfidenceWords=dropped,
                meanWordConfidence=sum(block.confidence or 0 for block in blocks) / len(blocks) if blocks else None,
            )
            if dropped:
                warnings_out.append("LOW_CONFIDENCE_WORDS_DROPPED: inspect source before interpretation")
            if not blocks:
                warnings_out.append("UNREADABLE_SOURCE: no reliable OCR text returned")
            if measures["contrastStdDev"] < 8:
                warnings_out.append("LOW_CONTRAST: OCR observations require review")
            executable = shutil.which("tesseract")
            actual_version = (
                subprocess.check_output([executable or "tesseract", "--version"], timeout=3, stderr=subprocess.DEVNULL)
                .decode()
                .splitlines()[0]
            )
            metadata = Engine(
                name="tesseract",
                version=actual_version,
                configuration={
                    **settings.model_dump(by_alias=True),
                    "oem": 1,
                    "outputFormat": "tsv",
                    "orientationPsm": 0 if settings.orientation else None,
                },
            )
            transform = {
                "sourceSize": list(original_size),
                "processedSize": list(processed.size),
                "processedToSource": matrix.tolist(),
                "operations": operations,
                "coordinates": "normalized_source_top_left",
            }
            return blocks, warnings_out, measures, [transform], metadata
    finally:
        processed.close()
