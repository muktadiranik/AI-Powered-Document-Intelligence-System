"""Create small real reconciliation spreadsheet sources without overwriting fixtures."""

import csv
from pathlib import Path

import xlwt
from openpyxl import Workbook

ROOT = Path(__file__).resolve().parent / "reconciliation"
HEADERS = ["total", "currency", "invoice_number", "supplier", "customer", "date", "subtotal", "tax"]
ROWS = [
    ["99.00", "USD", "INV-0099", "Other Supplier", "", "", "", ""],
    ["105.00", "USD", "INV-0001", "Example Supplier", "", "", "", ""],
]


def main() -> None:
    """Use reordered records/columns and a non-first sheet for mapping tests."""
    ROOT.mkdir(exist_ok=True)
    if not (ROOT / "records.csv").exists():
        with (ROOT / "records.csv").open("w", encoding="utf-8", newline="") as stream:
            csv.writer(stream).writerows([HEADERS, *ROWS])
    if not (ROOT / "records.xlsx").exists():
        workbook = Workbook()
        workbook.active.title = "Readme"
        workbook.active.append(["Synthetic controlled fixture; select Ledger sheet 2"])
        sheet = workbook.create_sheet("Ledger")
        for values in [HEADERS, *ROWS]:
            sheet.append(values)
        workbook.save(ROOT / "records.xlsx")
        workbook.close()
    if not (ROOT / "records.xls").exists():
        workbook_xls = xlwt.Workbook()
        workbook_xls.add_sheet("Readme").write(0, 0, "Synthetic fixture; select Ledger sheet 2")
        sheet_xls = workbook_xls.add_sheet("Ledger")
        for row, values in enumerate([HEADERS, *ROWS]):
            for column, value in enumerate(values):
                sheet_xls.write(row, column, value)
        workbook_xls.save(str(ROOT / "records.xls"))


if __name__ == "__main__":
    main()
