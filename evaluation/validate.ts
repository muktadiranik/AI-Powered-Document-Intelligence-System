import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadDataset } from './dataset.js';
import { datasetSchema, predictionSchema } from './schema.js';
import { rulesSchema } from './rules.js';
const { dataset, digest } = await loadDataset(
  process.argv.slice(2).find((a) => a !== '--export') ?? 'evaluation/datasets/synthetic-v1.json',
);
await mkdir('evaluation/contracts/v1', { recursive: true });
for (const [name, schema] of Object.entries({
  dataset: datasetSchema,
  predictions: predictionSchema,
  rules: rulesSchema,
})) {
  const path = `evaluation/contracts/v1/${name}.schema.json`,
    expected = z.toJSONSchema(schema);
  if (process.argv.includes('--export'))
    await writeFile(path, JSON.stringify(expected, null, 2) + '\n');
  else if (JSON.stringify(JSON.parse(await readFile(path, 'utf8'))) !== JSON.stringify(expected))
    throw Error(`Contract drift: ${name}; version changes before exporting are required`);
}
console.log(
  JSON.stringify(
    {
      schemaVersion: dataset.schemaVersion,
      sha256: digest,
      documents: dataset.documents.length,
      splits: Object.fromEntries(
        ['development', 'held_out'].map((s) => [
          s,
          dataset.documents.filter((d) => d.split === s).length,
        ]),
      ),
      provenance: 'synthetic diagnostics; no independently adjudicated business corpus',
    },
    null,
    2,
  ),
);
