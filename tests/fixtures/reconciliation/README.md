# Reconciliation fixtures

`records.csv`, `records.xlsx` and `records.xls` are small synthetic sources generated
by `../generate_reconciliation.py`, which preserves existing files. Columns and
invoice rows are reordered. Workbooks contain a Readme sheet followed by Ledger
(sheet 2); CSV uses sheet 1. INV-0001/Example Supplier/USD 105.00 corresponds to the
existing `../digital-invoice.pdf` text. INV-0099 is a right-only record.

The integration test uploads the actual formats, verifies parser artifacts and
creates explicitly controlled extraction versions from real PDF text/coordinates.
It does not use an LLM or claim extraction accuracy. Engine tests separately cover
ambiguous names, duplicate rows, aggregation, FX, formulas and line differences.
