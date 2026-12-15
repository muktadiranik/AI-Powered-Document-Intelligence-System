import type { DocumentFormat } from '@docintel/contracts';
import { AppError } from './errors.js';

export const mediaTypes: Record<DocumentFormat, string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  tiff: 'image/tiff',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};
export function inspectSignature(bytes: Buffer): DocumentFormat {
  if (!bytes.length) throw new AppError(422, 'EMPTY_FILE', 'File is empty');
  if (
    bytes.subarray(0, 2).equals(Buffer.from('fffe', 'hex')) ||
    bytes.subarray(0, 2).equals(Buffer.from('feff', 'hex'))
  )
    return 'csv';
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (
    ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].some((hex) =>
      bytes.subarray(0, 4).equals(Buffer.from(hex, 'hex')),
    )
  )
    return 'tiff';
  if (bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) return 'xls';
  if (bytes.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'))) return 'xlsx';
  try {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    } catch {
      text = new TextDecoder('windows-1252', { fatal: true }).decode(bytes);
    }
    if (
      !text.trim() ||
      Array.from(text).some(
        (char) =>
          (char.charCodeAt(0) < 32 && ![9, 10, 13].includes(char.charCodeAt(0))) ||
          (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159),
      ) ||
      /^\s*(?:<!doctype|<html|<script|\{\s*"|\[\s*\{)/i.test(text)
    )
      throw new Error('Not CSV text');
    return 'csv';
  } catch {
    throw new AppError(
      415,
      'UNSUPPORTED_FORMAT',
      'Content is not a supported document or supported-encoding CSV candidate',
    );
  }
}
