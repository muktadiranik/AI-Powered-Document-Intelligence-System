import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createDatabase, inOrganization, loadConfig } from '@docintel/business';
import { meteredEmbed } from '../packages/business/src/search/metered.js';
const config = loadConfig(),
  owner = createDatabase(process.env['MIGRATION_DATABASE_URL']!),
  app = createDatabase(config.DATABASE_URL),
  org = randomUUID();
try {
  await owner.db.organization.create({
    data: { id: org, name: 'Synthetic embedding budget acceptance' },
  });
  const vectors = await meteredEmbed(
    app.db,
    { ...config, EMBEDDING_PROVIDER: 'fake' },
    org,
    randomUUID(),
    ['synthetic zero-network vector'],
  );
  assert.equal(vectors.length, 1);
  const row = await owner.db.embeddingUsage.findFirstOrThrow({ where: { organizationId: org } });
  assert.equal(row.chargedUsd.toString(), '0');
  assert.equal(row.status, 'succeeded');
  await assert.rejects(
    inOrganization(app.db, org, (tx) =>
      tx.embeddingUsage.update({ where: { id: row.id }, data: { chargedUsd: '0' } }),
    ),
  );
  const original = globalThis.fetch;
  let network = false;
  globalThis.fetch = async () => {
    network = true;
    throw Error('UNEXPECTED_NETWORK');
  };
  try {
    await assert.rejects(
      meteredEmbed(
        app.db,
        {
          ...config,
          EMBEDDING_PROVIDER: 'openai',
          EMBEDDING_API_KEY: 'not-a-real-key',
          EMBEDDING_INPUT_USD_PER_MILLION: '1',
          EMBEDDING_DAILY_BUDGET_USD: '0.00000001',
        },
        org,
        randomUUID(),
        ['synthetic overspend'],
      ),
      /EMBEDDING_SPENDING_LIMIT/,
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(network, false);
  assert.equal(await owner.db.embeddingUsage.count({ where: { organizationId: org } }), 1);
  await mkdir('test-results/security', { recursive: true });
  await writeFile(
    'test-results/security/embedding-budget.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        synthetic: true,
        liveProviderCalls: 0,
        checks: [
          'fake usage persisted without text/vectors',
          'settled ledger immutable',
          'overspend rejected before network and reservation insertion',
        ],
      },
      null,
      2,
    ),
  );
  console.log('Embedding ledger and spending gate passed without live provider calls');
} finally {
  await app.close();
  await owner.close();
}
