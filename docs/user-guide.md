# Document Intelligence user guide

Use Document Intelligence to upload business documents, inspect extracted financial
data against its source, correct and approve invoices, search records, and compare
PDF invoices with other PDFs or spreadsheets. This guide describes the current web
interface. For installation and service startup, follow the [README](../README.md#start-locally).

The local application opens at [http://localhost:15173](http://localhost:15173).
Use your organization's application address for a hosted installation.
Open **Help** in the sidebar to read this guide inside the application, including
before signing in. Its contents links jump to individual workflows. Related
repository documents open in a separate tab.

## Contents

- [Quick start](#quick-start)
- [Sign in, roles and appearance](#sign-in-roles-and-appearance)
- [Find your way around](#find-your-way-around)
- [Upload documents](#upload-documents)
- [Understand processing and review states](#understand-processing-and-review-states)
- [Extract and inspect invoices](#extract-and-inspect-invoices)
- [Review financial validation and duplicates](#review-financial-validation-and-duplicates)
- [Correct invoice data](#correct-invoice-data)
- [Approve or reject an invoice](#approve-or-reject-an-invoice)
- [Search documents and invoices](#search-documents-and-invoices)
- [Compare a PDF invoice with Excel](#compare-a-pdf-invoice-with-excel)
- [Compare PDFs and review reconciliation results](#compare-pdfs-and-review-reconciliation-results)
- [Recover from failures](#recover-from-failures)
- [Troubleshooting and support](#troubleshooting-and-support)

## Quick start

1. Sign in with Google and check your workspace and role in the top bar.
2. Open **Upload files**, select your documents and click **Upload selected files**.
3. Wait for upload outcomes and processing progress, then open a document.
4. For invoice interpretation, click **Extract invoices** and wait for its job.
5. Select an invoice under **Invoice in this file**. Compare its fields with
   **Source evidence**, then inspect **Line items** and **Validation**.
6. Save evidence-backed corrections with a reason when needed.
7. Use **Record review decision** to approve, reject or keep the invoice in review.
8. Use **Search** to locate records or **Reconciliation** to compare selected sources.

AI invoice extraction requires an operator-configured provider. Semantic search
requires a configured embedding service. Raw text extraction, OCR and spreadsheet
ingestion can run without either provider. Live AI calls may incur provider charges;
ask your operator about the configured model, quotas and application spending policy
before starting large extraction runs.

## Sign in, roles and appearance

Click **Sign in with Google** and select your Google account. No invitation is
required in the default configuration. New accounts receive their own private
workspace with admin access; existing accounts keep their assigned workspace and
role. Your account does not gain access to another account's documents.

**Choose another organization** is for accounts that already have membership in
another organization. Entering an organization ID does not grant membership.

| Role     | What you can do in the web interface                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------ |
| Viewer   | Read authorized documents, evidence, findings, searches and comparison history                         |
| Reviewer | Viewer access plus uploads, extraction, corrections, review decisions, reprocessing and reconciliation |
| Admin    | All reviewer actions; additional administrative operations use the configured operator/API tools       |

Google sessions survive reloads and normally renew their inactivity timeout while
you use the application. Click **Disconnect** to sign out, especially on a shared
computer. If your access is revoked or a session cannot be restored, sign in again
or contact your administrator. Explicit local token mode has a different, short-lived
session workflow; see [local authentication](../README.md#connect-with-an-existing-token-instead).

Use the top-bar **Theme** selector to choose **Light**, **Dark** or **System**.
System follows your device appearance. The preference is remembered in the browser
and shared between tabs when storage is available. Original PDF/image pixels retain
their source colors.

## Find your way around

| Navigation item    | Use it for                                                                         |
| ------------------ | ---------------------------------------------------------------------------------- |
| Documents          | Find source files, apply filename/status/format filters, and open document details |
| Upload files       | Upload a batch and see individual file outcomes                                    |
| Review queue       | Find invoices by review status and inspect missing values/findings                 |
| Search             | Keyword, semantic or hybrid retrieval with financial and status filters            |
| Reconciliation     | Create comparisons and reopen comparison history/results                           |
| Activity & history | Inspect background jobs and run the infrastructure connection check                |
| Help               | Read this user guide and jump to a workflow using its contents links               |

In **Documents**, enter **Document name** and/or choose **Processing status** and
**File format**, then click **Apply filters**. Use **Clear** to remove applied
filters. **Previous page** and **Next page** navigate server-paginated lists.

The **API ready** indicator reports API dependency readiness. A reviewer/admin can
also open **Activity & history → Run infrastructure check** for a background-worker
round trip. A ready indicator does not establish invoice extraction accuracy.

## Upload documents

Supported formats are PDF, JPG/JPEG, PNG, TIFF, XLSX, XLS and CSV. The application
checks actual file content; changing a filename extension does not convert a file.

1. Open **Upload files**.
2. Use **Select multiple files** to select up to 20 files per selection.
3. Click **Upload selected files**. Keep the page open until the file transfers finish.
4. Review the individual outcomes. One corrupted or unsupported file does not mean
   every file in the batch failed.
5. Open **Open persisted batch outcomes →** or the resulting batch page to monitor
   processing and open individual documents.

Size, page, decompression and processing limits are configured by the operator.
Prepare readable originals and provide an unlocked PDF when a file is password
protected. Multi-sheet workbooks and multi-frame TIFFs are processed as bounded units;
inspect individual units when part of a file fails.

After a file has uploaded and its job is persisted, processing continues on the
server. Closing the browser is not the same as cancelling that job. Interrupting an
active file transfer can leave that file's upload incomplete.

Original files are preserved. **Download original** is available in document detail;
the streamed download currently requires a compatible Chromium desktop browser and
may prompt you to choose where to save the file.

## Understand processing and review states

Keep the upload outcome, document-processing state, invoice-extraction job and
invoice-review state separate. Successful raw processing means source text/rows
were processed; it does not mean an invoice was extracted, approved or financially
verified.

The upload badge tracks file transfer separately, such as **Pending**, **Receiving**,
**Stored** or **Rejected**. Check it alongside the processing badge.

| Processing state    | Meaning and next action                                                           |
| ------------------- | --------------------------------------------------------------------------------- |
| Queued              | Waiting for background execution; inspect upload/job details                      |
| Running             | Work is in progress; monitor persisted unit counts                                |
| Succeeded           | This stage completed; inspect its results and warnings                            |
| Partially succeeded | Useful results are retained, but some work failed; inspect unit errors            |
| Failed              | This run could not complete successfully; inspect the error and recovery controls |
| Cancelled           | Cancellation was requested; inspect history and any retained results              |

Invoice review badges include **Unreviewed**, **Needs review**, **Approved** and
**Rejected**. A document's review badge is a separate record; use the selected
invoice's badge and **Review queue** to check invoice approval.

## Extract and inspect invoices

1. Open a file from **Documents**.
2. Check its processing state and **Processing details**. Resolve raw-processing
   failures before relying on a complete extraction.
3. Click **Extract invoices**. This schedules a separate background job using the
   configured invoice provider; monitor its status and errors.
4. Use **Invoice in this file** to select an extracted invoice. A file can contain
   multiple invoices, and an invoice can span source pages.
5. Inspect the **Header fields**, **Line items**, **Validation** and **Revision history** tabs.

For a header field, **Source evidence** opens saved evidence choices. Select a quote
to inspect the associated page or spreadsheet cells in the preview. Use source-page,
frame, sheet and pagination controls to move through large documents progressively.
The preview may show extracted text and coordinates alongside a rendered PDF page;
OCR text should be checked against the original when image quality is poor.

Each field can show its normalized value, raw source text, unavailable reason and
conflicting candidates. **Unavailable** is an explicit result, not zero or an empty
supplier name. Keep missing, ambiguous, unreadable or unsupported values unresolved
unless the source supports a correction. A currency symbol such as `$` alone is
ambiguous, and a percentage-only discount is not an observed monetary discount.

No extracted invoice can also be a valid outcome for an unsupported financial
document. A successful source-processing job does not guarantee that the provider
will identify an invoice. Clearly labelled **Demo / controlled extraction fixture**
records are test data, not verified customer invoices or accuracy evidence.

## Review financial validation and duplicates

Open **Validation** in the selected invoice. Review each finding's rule, severity,
affected fields, expected and observed values, difference, tolerance and source
evidence where available.

Calculations run independently of the extraction model. Missing operands, ambiguous
currency or an unsupported tax/discount convention can produce **Insufficient evidence**.
That result does not establish that a calculation passed or failed. Validation
findings do not silently alter extracted values.

**Identical source content detected** refers to identical uploaded file bytes.
Potential duplicate invoice findings concern business identifiers and supporting
financial fields. Inspect the source and history before deciding what to do;
suspected duplicates are not automatically deleted or merged.

## Correct invoice data

Only reviewer/admin accounts can edit the current version. Historical versions are
read-only.

1. For a header, click its **Edit …** button. For a line item, open **Line items**,
   choose **Line field to edit**, then use that row's edit action.
2. Enter **Normalized value** and **Raw source value**, or select an appropriate
   **Unavailable reason** if the information cannot be supported.
3. Select **Evidence for this correction**. Use **Show all version evidence** when
   the appropriate saved evidence is not listed under this field.
4. Enter a specific **Reason for correction**, for example, which source page/cell
   supports the change. Enter monetary values/quantities as plain decimal strings,
   such as `1234.50`, and unambiguous dates as `YYYY-MM-DD`.
5. Click **Save correction** and inspect the new version and refreshed validation.

Saving appends an audited revision with the actor, time, reason and old/new values.
It preserves the original extraction, returns invoice review to **Needs review**,
and invalidates dependent comparison/search representations.

If **Concurrent edit detected** appears, your draft remains visible. Copy anything
you need to retain, click **Discard draft and load latest**, and review the current
revision before editing again. Repeatedly submitting an outdated draft does not
overwrite another reviewer's changes.

The editor corrects existing extracted fields/line items; it is not a general
invoice creation or accounting-convention editor. If a required observation or
supported evidence cannot be supplied through the current controls, keep the
invoice in review and report the limitation to your operator.

## Approve or reject an invoice

1. Open **Review queue** and select the appropriate **Invoice review status** filter.
2. Click **Review invoice →** and inspect the selected invoice's source, fields,
   line items and validation findings.
3. Make any supported corrections and review the updated validation results.
4. Expand **Record review decision** at the bottom of the invoice panel.
5. Choose **Approve**, **Keep in review** or **Reject**.
6. Enter a **Review reason** and click **Save review decision**.

The invoice badge updates and the decision is recorded under **Revision history →
Review decisions**, including the actor and timestamp. Select **Approved** in the
review-queue filter to find approved invoices.

Approval records a human decision; it does not repair financial values or remove
unresolved findings. Later corrections require another review. If the decision
control is missing, check your role and whether you are viewing a historical version.
If the invoice changed during review, refresh and reassess its latest revision.

## Search documents and invoices

1. Open **Search** and enter source text, an invoice number or a supplier name.
2. Choose a **Search mode**:

   | Mode     | Behavior                                                                     |
   | -------- | ---------------------------------------------------------------------------- |
   | Keyword  | Searches indexed source/current-invoice text                                 |
   | Semantic | Uses a configured embedding service and compatible indexed embeddings        |
   | Hybrid   | Combines keyword and semantic retrieval; shows when it falls back to keyword |

3. Expand **Financial and status filters** to narrow by invoice number, supplier,
   customer, date range, currency, minimum/maximum total, processing status or review status.
4. Click **Search**, inspect the snippets and use **Open document evidence** to
   open a result's source. Use the paging controls for additional results.

Semantic-only search can be unavailable if embeddings are not configured or ready.
Hybrid fallback is shown explicitly; choose **Keyword** when embeddings are unavailable.
Semantic similarity is a retrieval aid and does not verify financial equality.

After corrections or reprocessing, older representations are invalidated. Check
**Search representation** in document detail and, with reviewer/admin access, click
**Refresh search index** if needed. Wait for the current indexing generation and
use **Refresh results** or **Restart search without cursor** when appropriate.
Original source text and current invoice fields are distinguished in results.

## Compare a PDF invoice with Excel

Use a reviewer/admin account. For a straightforward comparison, prepare one complete
invoice record per spreadsheet row.

1. Open **Upload files**, upload the PDF and Excel workbook (`.xlsx` or `.xls`),
   and wait for both raw-processing states to show **Succeeded**. Open the PDF
   under **Documents**, run **Extract invoices**, and review **Header fields**,
   **Line items** and **Validation** against the source preview. Correct errors
   with a reason before comparing. Successful raw processing alone does not create
   invoice observations.
2. Open **Reconciliation → New reconciliation**.
3. Select the PDF in **Left sources (reference)** and the workbook in **Right
   sources (comparison)**. The filename filter and paging controls preserve selected
   files and their configuration. Hold Ctrl / Command to select multiple files.
4. Under **Configure selected sources**, find the PDF and **tick the invoice-version
   checkbox** you want to compare. Selecting the file alone is insufficient. If no
   versions appear, open the document and extract invoices first.
5. In the spreadsheet section, explicitly choose **Spreadsheet sheet**, **Header row**,
   **Number locale** and **Date convention** to match the workbook. Set **Each source
   row represents** to **An invoice record** when each row contains one complete
   invoice. Header row `1` is common; `0` means headerless. **Changing sheets clears
   the old column mappings.**
6. Map the workbook columns. For example:

   | Application field | Example column header |
   | ----------------- | --------------------- |
   | `invoiceNumber`   | Invoice No            |
   | `supplier`        | Supplier              |
   | `customer`        | Customer              |
   | `date`            | Invoice Date          |
   | `currency`        | Currency              |
   | `subtotal`        | Subtotal              |
   | `tax`             | Tax                   |
   | `total`           | Total                 |

   Choose the matching **Column N — header** in each field's dropdown. Leave absent
   fields unmapped. Use explicit currency codes such as `USD` or `BDT`; an ambiguous
   symbol such as `$` alone cannot establish the PDF's currency.

7. Set **Profile name**, **Profile version**, required fields and **Monetary tolerance (decimal)**.
   Use a distinct profile name for a new profile, or increment the version when
   changing an existing profile's rules.
   `0.00` requires exact monetary agreement; use another tolerance only when explicitly
   intended. Invoice number, currency and total are required for verification;
   supplier is required by default. Keep **No aggregation** for one complete invoice
   per row. Enable **Compare observed
   line items** only when both sides supply that data, and choose product/service
   codes or the **Exact normalized description** fallback.
8. Check that every selected file shows **Source configured**, then click **Start
   reconciliation**. If the button is disabled, follow the unfinished-file links in
   the **Source setup** summary and complete the indicated configuration. **Source
   configured** means setup is ready; it does not verify financial equality.
9. Review the background job's results. Expand differences to inspect observed
   values, differences, tolerances and **Left source / Right source** evidence links.
   **Matched** means the selected records agree under the profile's required fields
   and tolerances. Ambiguous matches still require review and stay out of verified
   totals.

Mapping at least one column makes a spreadsheet source configurable, but does not
establish sufficient evidence for verification. Map the business identifiers and
required financial fields wherever the source contains them.

Unmapped values stay unavailable. Currency is not inferred or automatically converted.
Workbook formulas are not executed; absent or unverified cached results can require
review. For a line-per-row sheet, choose **A line record** and configure aggregation
explicitly; repeated invoice totals must not be summed as though they were line totals.

After correcting an invoice, open the stale comparison and select **Recalculate
with latest sources**. Previous comparisons remain in history.

The same mapping workflow supports XLSX, XLS and CSV. For advanced mapping and
aggregation details, see [reconciliation rules](reconciliation.md).

## Compare PDFs and review reconciliation results

For PDF-to-PDF comparison, process and extract both PDFs, then select their explicit
invoice versions on the left and right of **New reconciliation**. You can select
multiple source documents for a batch comparison with Ctrl/Command in the source
selectors. Comparison sources must have successfully completed raw processing.

| Result                    | What to review                                                             |
| ------------------------- | -------------------------------------------------------------------------- |
| Matched                   | Selected records agree under this profile's required fields and tolerances |
| Mismatched                | Inspect the field-level differences and evidence on both sides             |
| Missing from left / right | A record lacks a counterpart on the named side                             |
| Ambiguous                 | More than one plausible match remains unresolved                           |
| Duplicate candidate       | Potentially repeated business records require review                       |
| Insufficient evidence     | Missing or unsupported observations prevent verification                   |

Expand a result's differences to inspect raw/normalized values, differences and
tolerances. Follow **Left source …** and **Right source …** links to inspect the
specific source page/cell. Unresolved ambiguous records stay out of verified totals.

The **Manual resolution workspace** lets reviewers record an investigation,
source-correction requirement, unrelated-record decision or proposed candidate
pair with a reason. A proposed pair is not automatically a verified match. Correct
the source or create an appropriate new profile and recalculate to reassess equality.

Source corrections mark affected comparisons **Stale**. Open the comparison and
click **Recalculate with latest sources** to create a new comparison run. Prior
versions/results remain in comparison history.

## Recover from failures

### Retry failed source-processing units

1. Open the document's **Processing details**, or open the job from **Activity & history**.
2. Inspect **Processing units and page errors** and **Attempt history**.
3. For an eligible failed/partially succeeded document-processing run, enter a
   **Reason for cancellation or reprocessing** and click **Retry failed units**.
4. Watch the new attempts and retained successful units. If the source itself is
   corrupted, provide a valid replacement file rather than repeatedly retrying it.

These controls apply to source-document processing. An invoice-extraction failure
uses the separate recovery path below. Failed-unit retry applies to the current
completed source-processing run; earlier runs remain available as history.

### Start a new invoice extraction

For a failed invoice-extraction job, inspect its error and confirm the source and
provider configuration with your operator. After resolving the cause, return to the
document and click **Extract invoices** to create a new run over the saved source
observations. Old failed history remains visible. A new run can create new invoice
records, so inspect the invoice selector and duplicate findings before approving.

### Reprocess the full source

Open **Processing history**, enter **Reason for full reprocessing**, then click
**Start versioned reprocessing**. This creates a new source-processing run and
preserves previous history. Review the new outputs, run invoice extraction as
needed, and refresh/recalculate dependent search and comparison representations.

### Cancel source processing

For an active document-processing job, enter a reason in **Processing details**
and click **Cancel processing**. Cancellation stops further scheduling but is not
an erasure action; originals and retained history/results remain subject to the
installation's retention policy. The current web panel exposes this control for
source-processing jobs, not every background job type.

## Troubleshooting and support

| Symptom                                     | What to do                                                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API unavailable                             | Check the application connection; ask the operator to check service readiness. Use Activity & history for an infrastructure check when available.                                                               |
| Google sign-in is not configured            | Ask the operator to configure the Google Web client ID and permitted application origin. Keep provider keys out of the browser.                                                                                 |
| A write action is hidden or disabled        | Check your role, the current/historical version and whether another job is active.                                                                                                                              |
| Processing succeeded but no invoice appears | Run invoice extraction and inspect its status/classification. Unsupported content may legitimately have no invoice.                                                                                             |
| Invoice provider is not configured          | Ask the operator to configure it; raw parsing/OCR is a separate stage.                                                                                                                                          |
| `INVALID_EVIDENCE` or `INVALID_DECIMAL`     | Inspect the failed extraction and report its IDs. These guards reject unsupported citations/values; do not invent evidence or amounts to bypass them. Start a new extraction only after the cause is addressed. |
| A comparison source is missing              | Check that raw processing succeeded. A PDF also needs selectable invoice versions; a spreadsheet needs a chosen sheet and mappings.                                                                             |
| Results are insufficient or ambiguous       | Check identifiers, supplier, currency, mapping and required fields. Inspect source evidence before changing rules.                                                                                              |
| A correction conflicts                      | Preserve any draft text you need, discard the stale draft, load the latest revision and review again.                                                                                                           |
| Search returns nothing or is unavailable    | Check filters and indexing state, then try Keyword. Semantic search needs available compatible embeddings.                                                                                                      |
| Preview is unavailable                      | Inspect extracted text/errors and download the original with a supported browser. Unsupported/damaged/password-protected inputs may require a replacement.                                                      |
| A comparison is stale                       | Open it and use Recalculate with latest sources after reviewing the corrected inputs.                                                                                                                           |

When reporting a problem, include the document/job/comparison ID, error code,
request reference if displayed, the action you attempted and its approximate time.
Share source documents only through an authorized channel. Do not include API keys,
access tokens or session cookies.

This guide does not establish extraction accuracy or production capacity. For
measured capabilities, known gaps and operator procedures, see the
[acceptance report](acceptance-report.md), [frontend notes](frontend.md) and
[operations guide](operations.md).
