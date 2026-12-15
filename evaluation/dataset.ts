import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { datasetSchema, headerNames } from './schema.js';
import type { Dataset } from './schema.js';
export const sha256 = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');
export function assertSplitIsolation(dataset: Dataset) {
  const identities = new Set<string>();
  for (const doc of dataset.documents) {
    if (identities.has(doc.id)) throw Error(`Duplicate document id: ${doc.id}`);
    identities.add(doc.id);
    for (const inv of doc.invoices)
      if (doc.annotationComplete && !headerNames.every((k) => Object.hasOwn(inv.headers, k)))
        throw Error(`Incomplete header label coverage: ${doc.id}/${inv.id}`);
  }
  for (let i = 0; i < dataset.documents.length; i++)
    for (let j = i + 1; j < dataset.documents.length; j++) {
      const a = dataset.documents[i]!,
        b = dataset.documents[j]!;
      if (a.split === b.split) continue;
      if (
        a.sha256 === b.sha256 ||
        a.templateFamily === b.templateFamily ||
        a.nearDuplicateGroup === b.nearDuplicateGroup
      )
        throw Error(`Split leakage: ${a.id}/${b.id}`);
      const tokens = (text: string) => {
        const words = text
          .toLowerCase()
          .normalize('NFKC')
          .replace(/[\d\W_]+/g, ' ')
          .trim()
          .split(/\s+/);
        return new Set(words.slice(0, -2).map((_, k) => words.slice(k, k + 3).join(' ')));
      };
      const x = tokens(a.transcripts.map((t) => t.text).join(' ')),
        y = tokens(b.transcripts.map((t) => t.text).join(' '));
      if (
        x.size >= 10 &&
        y.size >= 10 &&
        [...x].filter((v) => y.has(v)).length / new Set([...x, ...y]).size >= 0.8
      )
        throw Error(`Near-identical cross-split transcript: ${a.id}/${b.id}`);
    }
}
export function sourcePath(root: string, path: string) {
  const full = resolve(root, path),
    rel = relative(root, full);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../'))
    throw Error('Dataset source escapes workspace');
  const actual = realpathSync(full),
    base = realpathSync(root),
    physical = relative(base, actual);
  if (
    isAbsolute(physical) ||
    physical === '..' ||
    physical.startsWith('..\\') ||
    physical.startsWith('../')
  )
    throw Error('Dataset source symlink escapes workspace');
  return actual;
}
export async function loadDataset(path: string, root = process.cwd()) {
  const bytes = await readFile(path),
    dataset = datasetSchema.parse(JSON.parse(bytes.toString('utf8')));
  assertSplitIsolation(dataset);
  for (const d of dataset.documents)
    if (sha256(await readFile(sourcePath(root, d.path))) !== d.sha256)
      throw Error(`Source checksum changed: ${d.id}`);
  return { dataset, digest: sha256(bytes) };
}
