# Synthetic foundation fixtures

These tiny files contain invented sample business data, not measurements or real
company documents. `generate.py` creates missing PDF, PNG, JPG, two-frame TIFF,
two-sheet XLSX, a small legacy XLS and corrupt PDF fixtures. Run it using the locked processor
environment:

```powershell
uv run --project services/document-processor --frozen python tests/fixtures/generate.py
```

The generator preserves existing files. The CSV includes a quoted comma and a
credit note. XLSX includes a formula without a recalculated cache. The development-only
xlwt writer generates the XLS fixture, which is read through xlrd in actual tests.
`scripts/pdf-fixture.ts` generates synthetic multi-page, 1,000-page and oversized-page
PDFs for partial-success, cancellation, page-limit and recovery acceptance checks.
These are functional fixtures; a representative legacy XLS corpus, poor scans,
annotated evidence and full-scale workload evaluation remain future work.
