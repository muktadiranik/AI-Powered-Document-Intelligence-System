import { createHash } from 'node:crypto';
import type { Intermediate } from '@docintel/contracts';
export interface Atom {
  id: string;
  artifactId: string;
  text: string;
  locator: Record<string, unknown>;
  contextOnly: boolean;
  warnings: string[];
}
export interface InvoiceInput {
  schemaVersion: 'invoice-input-1.0';
  atoms: Atom[];
}
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function irAtoms(ir: Intermediate, artifactId: string): Atom[] {
  const atoms: Atom[] = [];
  // Text blocks retain their exact source boxes; no invented text or reading order.
  ir.textBlocks.forEach((block, index) =>
    atoms.push({
      id: `${artifactId}:b:${index}`,
      artifactId,
      text: block.text,
      locator: { ...block.source, box: block.box, polygon: block.polygon, method: block.method },
      contextOnly: false,
      warnings: [],
    }),
  );
  ir.tables.forEach((table, tableIndex) =>
    table.rows.forEach((row) => {
      if (row.blank || row.repeatedHeader) return;
      // PDF ruled tables duplicate digital blocks. Use blocks for PDF; spreadsheet rows retain cells.
      if (ir.textBlocks.length) return;
      const cells = row.cells.map((cell) => ({
        address: cell.address ?? null,
        column: cell.column,
        raw: cell.raw,
        normalized: cell.normalized ?? null,
        formula: cell.formula ?? null,
        cachedValue: cell.cachedValue ?? null,
        cachedStatus: cell.cachedStatus ?? null,
        source: cell.source,
        warnings: cell.warnings,
      }));
      atoms.push({
        id: `${artifactId}:t:${tableIndex}:r:${row.row}`,
        artifactId,
        text: row.cells.map((cell) => cell.raw).join('\t'),
        locator: { ...table.source, row: row.row, cells },
        contextOnly: false,
        warnings: row.cells.flatMap((cell) => cell.warnings),
      });
    }),
  );
  return atoms;
}
/** At most one IR artifact plus a bounded prior-artifact sample is held at a time. */
export function chunkAtoms(atoms: Atom[], previous: Atom[], maxBytes: number): InvoiceInput[] {
  const chunks: InvoiceInput[] = [];
  let overlap = [...previous.slice(0, 8), ...previous.slice(-8)].filter(
    (a, i, all) => all.findIndex((b) => b.id === a.id) === i,
  );
  let current: Atom[] = [];
  const encode = (values: Atom[]) =>
    Buffer.byteLength(JSON.stringify({ schemaVersion: 'invoice-input-1.0', atoms: values }));
  const context = () => overlap.map((a) => ({ ...a, contextOnly: true }));
  const emit = () => {
    const data = [...context(), ...current];
    chunks.push({ schemaVersion: 'invoice-input-1.0', atoms: data });
    overlap = [...data.slice(0, 8), ...current.slice(-8)].filter(
      (a, i, all) => all.findIndex((b) => b.id === a.id) === i,
    );
    current = [];
  };
  for (const atom of atoms) {
    while (overlap.length && encode([...context(), atom]) > maxBytes) overlap.pop();
    if (encode([atom]) > maxBytes) throw new Error('INPUT_ATOM_TOO_LARGE');
    if (current.length && encode([...context(), ...current, atom]) > maxBytes) emit();
    while (overlap.length && encode([...context(), ...current, atom]) > maxBytes) overlap.pop();
    current.push(atom);
  }
  if (current.length || !chunks.length) emit();
  if (chunks.length > 256) throw new Error('TOO_MANY_CHUNKS');
  return chunks;
}
