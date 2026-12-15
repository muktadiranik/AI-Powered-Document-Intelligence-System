"""Create deterministic, explicitly synthetic evaluation sources and frozen labels."""

import hashlib
import io
import json
import subprocess
from pathlib import Path
from typing import Any

from reportlab.pdfgen.canvas import Canvas

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests/fixtures/evaluation"
HEADERS = (
    "invoiceNumber",
    "invoiceDate",
    "supplierName",
    "customerName",
    "subtotal",
    "tax",
    "total",
    "currency",
)
LINES = (
    "description",
    "code",
    "quantity",
    "unit",
    "unitPrice",
    "discount",
    "tax",
    "lineAmount",
)


def frozen(path: Path, value: bytes) -> None:
    """Refuse to mutate an existing fixture or manifest without an explicit version change."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_bytes() != value:
        raise ValueError(
            f"Frozen artifact differs: {path.relative_to(ROOT)}; create a new dataset version"
        )
    path.write_bytes(value)


def label(value: str | None, source: str = "page:1") -> dict[str, Any]:
    """Represent source observations, including explicit absence."""
    return {
        "state": "present" if value is not None else "missing",
        "value": value,
        "candidates": [],
        "evidence": [source] if value is not None else [],
    }


def invoice(
    identity: str,
    units: list[str],
    values: dict[str, str],
    lines: list[dict[str, str]],
    category: str = "invoice",
) -> dict[str, Any]:
    """Define independently authored gold labels, never generated from model predictions."""
    return {
        "id": identity,
        "category": category,
        "units": units,
        "headers": {key: label(values.get(key), units[0]) for key in HEADERS},
        "lines": [
            {
                "id": f"{identity}-line-{i + 1}",
                "fields": {
                    key: label(row.get(key), units[min(i, len(units) - 1)])
                    for key in LINES
                },
            }
            for i, row in enumerate(lines)
        ],
    }


def pdf(name: str, pages: list[list[str]], landscape: bool = False) -> None:
    """Use different fonts, page shapes and layout origins for separate template families."""
    buffer = io.BytesIO()
    canvas = Canvas(
        buffer, pagesize=(760, 420) if landscape else (500, 700), invariant=1
    )
    canvas.setTitle("SYNTHETIC EVALUATION FIXTURE - NOT A BUSINESS DOCUMENT")
    for page in pages:
        canvas.setFont("Courier" if landscape else "Helvetica", 12)
        for index, text in enumerate(page):
            canvas.drawString(
                230 if landscape else 32, (385 if landscape else 660) - index * 27, text
            )
        canvas.showPage()
    canvas.save()
    frozen(OUT / name, buffer.getvalue())


def main() -> None:
    """Preserve old fixtures and record checksums, provenance and disjoint split groups."""
    development_pages = [
        [
            "SYNTHETIC - DEVELOPMENT ONLY",
            "Invoice DEV-778",
            "Supplier: Northwind Digital",
            "Customer: Juniper Works",
            "Invoice date: 2026-10-18",
            "Currency: USD",
            "Subtotal: 100.00",
            "Tax: 20.00",
            "Total: 120.00",
            "Description | Code | Qty | Unit price | Line amount",
            "Consulting | CON | 1 | 60.00 | 60.00",
            "Continues on page 2",
        ],
        [
            "SYNTHETIC - DEVELOPMENT ONLY",
            "Continuation of Invoice DEV-778",
            "Description | Code | Qty | Unit price | Line amount",
            "Training | TRN | 2 | 20.00 | 40.00",
            "End of invoice DEV-778",
        ],
        [
            "SYNTHETIC - DEVELOPMENT ONLY",
            "Receipt RCPT-779",
            "Supplier: Cedar Cafe",
            "Date: 2026-10-19",
            "Total: USD 20.00",
            "Coffee | quantity 4 | unit price 5.00 | amount 20.00",
        ],
    ]
    held_pages = [
        [
            "SYNTHETIC HELD-OUT DIAGNOSTIC",
            "RETURN AUTHORIZATION / CREDIT NOTE",
            "Credit note: CN-HARBOR-09",
            "Issued by: Harbor Logistics",
            "Account: Pine Workshop",
            "Issued: 2026-09-08",
            "Currency: USD",
            "Refund subtotal: -45.00",
            "Tax: 0.00",
            "Gross refund: -45.00",
            "Returned crates | CRATE | -3 crates x 15.00 = -45.00",
        ],
        [
            "SYNTHETIC HELD-OUT DIAGNOSTIC",
            "Settlement conditions for CN-HARBOR-09",
            "This page continues the preceding credit note.",
            "Refunds settle through the original payment method.",
            "No additional goods or monetary adjustments.",
        ],
    ]
    pdf("development-multiple.pdf", development_pages)
    pdf("held-credit.pdf", held_pages, landscape=True)
    frozen(
        OUT / "held-receipt.csv",
        b"receipt_id;vendor;buyer;date;currency;gross\nRCPT-COPPER-42;Copper Bakery;;2026-08-22;EUR;7.50\n",
    )
    documents: list[dict[str, Any]] = []

    def add(
        identity: str,
        path: str,
        fmt: str,
        quality: str,
        family: str,
        *,
        split: str = "development",
        invoices: list[dict[str, Any]] | None = None,
        complete: bool = False,
        failed: bool = False,
        transcripts: list[dict[str, str]] | None = None,
        category: str = "invoice",
        notes: list[str] | None = None,
    ) -> None:
        documents.append(
            {
                "id": identity,
                "path": path,
                "sha256": hashlib.sha256((ROOT / path).read_bytes()).hexdigest(),
                "format": fmt,
                "quality": quality,
                "category": category,
                "split": split,
                "templateFamily": family,
                "nearDuplicateGroup": family,
                "provenance": {
                    "kind": "synthetic",
                    "source": "repository-authored fixture",
                    "license": "project test fixture; no third-party business data",
                    "author": "project implementation fixtures",
                    "annotationVersion": "1.0",
                    "reviewedBy": [],
                    "generatedBy": "evaluation/generate_fixtures.py or tests/fixtures/generate_adapters.py; source bytes frozen by SHA-256",
                },
                "annotationComplete": complete,
                "expectedStatus": "failed" if failed else "succeeded",
                "invoices": invoices or [],
                "transcripts": transcripts or [],
                "notes": notes
                or [
                    "Synthetic diagnostic only; annotations have not received independent human adjudication."
                ],
            }
        )

    digital = invoice(
        "digital-1001",
        ["page:1"],
        {
            "invoiceNumber": "INV-DIG-1001",
            "supplierName": "Example Limited",
            "customerName": "Example Company",
            "currency": "USD",
            "total": "123.45",
        },
        [
            {"description": "Office supplies", "quantity": "2", "lineAmount": "100.00"},
            {"description": "Service fee", "quantity": "1", "lineAmount": "23.45"},
        ],
    )
    add(
        "digital",
        "tests/fixtures/adapters/digital.pdf",
        "pdf",
        "digital",
        "legacy-adapter-family",
        invoices=[digital],
        complete=True,
    )
    scan_text = "INVOICE INV-OCR-2047\nExample Supplier Limited\nCustomer Example Company\nOffice supplies quantity 2\nSubtotal USD 100.00\nTax USD 23.45\nTotal USD 123.45\nPayment due 2026-12-31"
    for identity, name, fmt in [
        ("png", "scan.png", "png"),
        ("jpeg", "scan.jpg", "jpeg"),
        ("tiff", "frames.tiff", "tiff"),
    ]:
        unit = "frame:1"
        scan_invoice = invoice(
            "ocr-2047",
            [unit],
            {
                "invoiceNumber": "INV-OCR-2047",
                "supplierName": "Example Supplier Limited",
                "customerName": "Example Company",
                "subtotal": "100.00",
                "tax": "23.45",
                "total": "123.45",
                "currency": "USD",
            },
            [{"description": "Office supplies", "quantity": "2"}],
        )
        add(
            identity,
            f"tests/fixtures/adapters/{name}",
            fmt,
            "scanned",
            "legacy-adapter-family",
            invoices=[scan_invoice],
            complete=True,
            transcripts=[{"unit": unit, "text": scan_text}],
        )
    add(
        "mixed",
        "tests/fixtures/adapters/mixed-document.pdf",
        "pdf",
        "mixed",
        "legacy-adapter-family",
        transcripts=[{"unit": "page:2", "text": scan_text}],
        notes=[
            "Deliberately conflicting mixed-page identifiers; invoice boundaries not adjudicated. Excluded only from invoice label metrics, included in processing outcomes and OCR."
        ],
    )
    for identity, name, fmt in [
        ("xlsx", "provenance.xlsx", "xlsx"),
        ("xls", "provenance.xls", "xls"),
        ("csv", "utf16.csv", "csv"),
    ]:
        add(
            identity,
            f"tests/fixtures/adapters/{name}",
            fmt,
            "digital",
            "legacy-adapter-family",
            category="raw_spreadsheet",
            notes=[
                "Raw provenance fixture, not adjudicated invoice interpretation; absent formula caches and multiple sheets are tested independently."
            ],
        )
    add(
        "poor",
        "tests/fixtures/adapters/unreadable.png",
        "png",
        "poor",
        "legacy-adapter-family",
        category="unreadable",
        notes=[
            "No reliable transcript; CER/WER not scored. Warnings required by parser tests."
        ],
    )
    for identity, name in [("corrupt", "damaged.pdf"), ("password", "password.pdf")]:
        add(
            identity,
            f"tests/fixtures/adapters/{name}",
            "pdf",
            "invalid",
            "legacy-adapter-family",
            failed=True,
            category=identity,
        )
    dev_inv = invoice(
        "dev-778",
        ["page:1", "page:2"],
        {
            "invoiceNumber": "DEV-778",
            "invoiceDate": "2026-10-18",
            "supplierName": "Northwind Digital",
            "customerName": "Juniper Works",
            "subtotal": "100",
            "tax": "20",
            "total": "120",
            "currency": "USD",
        },
        [
            {
                "description": "Consulting",
                "code": "CON",
                "quantity": "1",
                "unitPrice": "60",
                "lineAmount": "60",
            },
            {
                "description": "Training",
                "code": "TRN",
                "quantity": "2",
                "unitPrice": "20",
                "lineAmount": "40",
            },
        ],
    )
    receipt = invoice(
        "dev-779",
        ["page:3"],
        {
            "invoiceNumber": "RCPT-779",
            "invoiceDate": "2026-10-19",
            "supplierName": "Cedar Cafe",
            "total": "20",
            "currency": "USD",
        },
        [
            {
                "description": "Coffee",
                "quantity": "4",
                "unitPrice": "5",
                "lineAmount": "20",
            }
        ],
        "receipt",
    )
    add(
        "multi",
        "tests/fixtures/evaluation/development-multiple.pdf",
        "pdf",
        "digital",
        "northwind-development-vertical",
        invoices=[dev_inv, receipt],
        complete=True,
    )
    credit = invoice(
        "held-credit",
        ["page:1", "page:2"],
        {
            "invoiceNumber": "CN-HARBOR-09",
            "invoiceDate": "2026-09-08",
            "supplierName": "Harbor Logistics",
            "customerName": "Pine Workshop",
            "subtotal": "-45",
            "tax": "0",
            "total": "-45",
            "currency": "USD",
        },
        [
            {
                "description": "Returned crates",
                "code": "CRATE",
                "quantity": "-3",
                "unit": "crates",
                "unitPrice": "15",
                "lineAmount": "-45",
            }
        ],
        "credit_note",
    )
    add(
        "held_credit",
        "tests/fixtures/evaluation/held-credit.pdf",
        "pdf",
        "digital",
        "harbor-held-landscape-courier",
        split="held_out",
        invoices=[credit],
        complete=True,
        category="credit_note",
    )
    held_receipt = invoice(
        "held-receipt",
        ["sheet:1:row:2"],
        {
            "invoiceNumber": "RCPT-COPPER-42",
            "supplierName": "Copper Bakery",
            "invoiceDate": "2026-08-22",
            "currency": "EUR",
            "total": "7.50",
        },
        [],
        "receipt",
    )
    add(
        "held_receipt",
        "tests/fixtures/evaluation/held-receipt.csv",
        "csv",
        "digital",
        "copper-held-delimited-receipt",
        split="held_out",
        invoices=[held_receipt],
        complete=True,
        category="receipt",
    )
    # One explicitly uncertain field demonstrates null policy without inferring currency from '$'.
    frozen(
        OUT / "ambiguous.csv",
        b"invoice_number,supplier,total,currency\nAMB-12,Maple Repair,12.00,$\n",
    )
    ambiguous = invoice(
        "amb-12",
        ["sheet:1:row:2"],
        {"invoiceNumber": "AMB-12", "supplierName": "Maple Repair", "total": "12.00"},
        [],
    )
    ambiguous["headers"]["currency"] = {
        "state": "uncertain",
        "value": None,
        "candidates": ["USD", "CAD"],
        "evidence": ["sheet:1:row:2:column:4"],
    }
    add(
        "uncertain",
        "tests/fixtures/evaluation/ambiguous.csv",
        "csv",
        "digital",
        "maple-development-ambiguous",
        invoices=[ambiguous],
        complete=True,
        category="ambiguous_currency",
    )
    dataset = {
        "schemaVersion": "evaluation-dataset-1.0",
        "id": "synthetic-diagnostics",
        "version": "1.0.0",
        "policyVersion": "evaluation-policy-1.0",
        "documents": documents,
    }
    serialized = subprocess.run(
        [
            "node",
            str(ROOT / "node_modules/prettier/bin/prettier.cjs"),
            "--parser",
            "json",
        ],
        input=json.dumps(dataset, ensure_ascii=False, indent=2, sort_keys=True),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    ).stdout
    frozen(ROOT / "evaluation/datasets/synthetic-v1.json", serialized.encode())
    print(
        json.dumps(
            {
                "documents": len(documents),
                "development": sum(d["split"] == "development" for d in documents),
                "heldOut": sum(d["split"] == "held_out" for d in documents),
            }
        )
    )


if __name__ == "__main__":
    main()
