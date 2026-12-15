"""Generate small synthetic format fixtures; never overwrite an existing fixture."""

from pathlib import Path

from openpyxl import Workbook
from PIL import Image, ImageDraw
import xlwt

ROOT = Path(__file__).resolve().parent


def write_pdf(path: Path) -> None:
    """Write a minimal digital PDF with explicit xref offsets."""
    stream = b"BT /F1 14 Tf 40 760 Td (Invoice INV-0001 - Example Supplier - USD 105.00) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length "
        + str(len(stream)).encode()
        + b" >>\nstream\n"
        + stream
        + b"\nendstream",
    ]
    output = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, obj in enumerate(objects, 1):
        offsets.append(len(output))
        output.extend(f"{number} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(output)
    output.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        output.extend(f"{offset:010d} 00000 n \n".encode())
    output.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    path.write_bytes(output)


def main() -> None:
    """Create only missing fixtures using the locked parser environment."""
    if not (ROOT / "digital-invoice.pdf").exists():
        write_pdf(ROOT / "digital-invoice.pdf")
    if not (ROOT / "legacy.xls").exists():
        legacy = xlwt.Workbook()
        sheet = legacy.add_sheet("Invoices")
        for row, values in enumerate([["invoice_number", "total"], ["INV-0001", "105.00"]]):
            for col, value in enumerate(values):
                sheet.write(row, col, value)
        legacy.save(str(ROOT / "legacy.xls"))
    image = Image.new("RGB", (800, 300), "white")
    ImageDraw.Draw(image).text(
        (25, 35),
        "Invoice INV-0001  Example Supplier  USD 105.00",
        fill="black",
        font_size=26,
    )
    for name, fmt in [("invoice.png", "PNG"), ("invoice.jpg", "JPEG")]:
        if not (ROOT / name).exists():
            image.save(ROOT / name, format=fmt)
    if not (ROOT / "two-frames.tiff").exists():
        image.save(
            ROOT / "two-frames.tiff",
            save_all=True,
            append_images=[image.copy()],
            format="TIFF",
            compression="tiff_deflate",
        )
    image.close()
    if not (ROOT / "two-sheets.xlsx").exists():
        workbook = Workbook()
        sheet = workbook.active
        assert sheet is not None
        sheet.title = "Invoices"
        sheet.append(["invoice_number", "currency", "subtotal", "tax", "total"])
        sheet.append(["INV-0001", "USD", "100.00", "5.00", "105.00"])
        notes = workbook.create_sheet("Formula notes")
        notes.append(["Formula caches are not recalculated by openpyxl", "=1+1"])
        workbook.save(ROOT / "two-sheets.xlsx")
        workbook.close()
    if not (ROOT / "corrupted.pdf").exists():
        (ROOT / "corrupted.pdf").write_bytes(
            b"%PDF-1.7\ntruncated synthetic corrupt input"
        )
    print("Synthetic PDF, JPEG, PNG, TIFF, XLSX and CSV fixtures are available.")


if __name__ == "__main__":
    main()
