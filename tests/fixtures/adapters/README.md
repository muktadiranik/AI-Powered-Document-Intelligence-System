# Small adapter fixtures

These 28 source fixtures contain generated data, not customer documents or an
evaluation corpus. Generation preserves existing files. See
[`../generate_adapters.py`](../generate_adapters.py).

| Family                       | Fixtures / behavior                                                                                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Digital PDF                  | `digital.pdf`: known text/coordinates and a ruled table                                                                                                                                                                                                                                  |
| Scanned/mixed PDF            | `scan-and-mixed.pdf`, `mixed-document.pdf`: scans, same-page mixed content and blank pages                                                                                                                                                                                               |
| Layer suppression / rotation | `overlapping-layers.pdf`, `rotated.pdf`, `rotated.png`, `skewed.png`                                                                                                                                                                                                                     |
| Images                       | `scan.png`, `scan.jpg`, `frames.tiff` (text frame plus blank frame), `blank.png`, `unreadable.png` (very low contrast)                                                                                                                                                                   |
| Explicit failures            | `password.pdf` uses the test-only password `fixture-password`; damaged PDF/JPG/TIFF/XLSX/XLS/CSV sources have invalid/truncated content                                                                                                                                                  |
| XLSX                         | `provenance.xlsx`: two sheets, merged cells, repeated headers, blank row, locale numbers, dates and absent formula cache; `cached-formula.xlsx`: supplied but unverified cache; `array-formula.xlsx`: array formula; `incorrect-dimensions.xlsx`: deliberately wrong declared dimensions |
| Security                     | `macro.xlsx` has an inert macro-member marker and must be rejected; `external.xlsx` has an inert external-link member and must never trigger a fetch                                                                                                                                     |
| XLS                          | `provenance.xls`: BIFF8 formulas, formatting, date, merge and repeated headers; generated with dev-only xlwt and read using xlrd                                                                                                                                                         |
| CSV                          | `utf16.csv`: BOM UTF-16, semicolon delimiter, locale/date strings and blank/repeated rows; `cp1252.csv`: explicit Western encoding                                                                                                                                                       |

OCR integration asserts expected synthetic tokens, engine execution, geometry,
warnings and no duplicated invoice token. It does not measure held-out OCR or
financial extraction accuracy. The separately runnable benchmark generates its
large source incrementally; these small fixtures do not establish large-PDF capacity.
