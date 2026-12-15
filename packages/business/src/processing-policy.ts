import { processingLimitsSchema, adapterOptionsSchema } from '@docintel/contracts';
import type { Config } from './config.js';

export function processingLimits(config: Config) {
  return processingLimitsSchema.parse({
    maxFileBytes: config.MAX_FILE_BYTES,
    maxPages: config.MAX_PAGES,
    maxDecompressedBytes: config.MAX_DECOMPRESSED_BYTES,
    maxZipEntries: config.MAX_ZIP_ENTRIES,
    maxCompressionRatio: config.MAX_COMPRESSION_RATIO,
    maxRows: config.MAX_ROWS,
    maxColumns: config.MAX_COLUMNS,
    maxSheets: config.MAX_SHEETS,
    maxCells: config.MAX_CELLS,
    rowsPerUnit: config.ROWS_PER_UNIT,
    maxPixels: config.MAX_PIXELS,
    maxArtifactBytes: config.MAX_ARTIFACT_BYTES,
    maxCellChars: config.MAX_CELL_CHARS,
    durationMs: config.UNIT_TIMEOUT_MS,
    memoryBytes: config.PROCESSOR_MEMORY_BYTES,
  });
}
export function adapterOptions(config: Config) {
  return adapterOptionsSchema.parse({
    ocrMode: config.OCR_MODE,
    dpi: config.OCR_DPI,
    language: config.OCR_LANGUAGE,
    orientation: config.OCR_ORIENTATION === 'true',
    orientationConfidence: config.OCR_ORIENTATION_CONFIDENCE,
    deskew: config.OCR_DESKEW === 'true',
    preprocess: config.OCR_PREPROCESS,
    minWordConfidence: config.OCR_MIN_CONFIDENCE,
    encoding: config.CSV_ENCODING,
    delimiter: config.CSV_DELIMITER,
    locale: config.SPREADSHEET_LOCALE,
    dateOrder: config.SPREADSHEET_DATE_ORDER,
  });
}
