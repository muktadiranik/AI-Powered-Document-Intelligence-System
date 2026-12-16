import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  loadConfig,
  createDatabase,
  inOrganization,
  InvoiceExtractionService,
  invoicePolicy,
} from '@docintel/business';
const config = loadConfig(),
  owner = createDatabase(process.env.MIGRATION_DATABASE_URL!),
  database = createDatabase(config.DATABASE_URL);
const organizationId = randomUUID(),
  actorId = randomUUID(),
  documentId = randomUUID();
const service = new InvoiceExtractionService(database.db, config),
  results = [];
try {
  await owner.db.organization.create({
    data: { id: organizationId, name: 'SYNTHETIC invoice policy test; no inference' },
  });
  await owner.db.user.create({
    data: {
      id: actorId,
      issuer: 'docintel-policy-test',
      subject: randomUUID(),
      displayName: 'SYNTHETIC policy operator',
    },
  });
  await owner.db.membership.create({ data: { organizationId, userId: actorId, role: 'admin' } });
  await owner.db.document.create({
    data: {
      id: documentId,
      organizationId,
      name: 'SYNTHETIC no-source policy test',
      mediaType: 'application/pdf',
    },
  });
  for (const [index, mode] of ['limited', 'legacy', 'unlimited'].entries()) {
    const policy = {
      ...invoicePolicy(config),
      groqFreePlan: false,
      spendingLimitsEnabled: mode !== 'unlimited',
      runBudgetUsd: '0',
      dailyBudgetUsd: '0',
    };
    if (mode === 'legacy')
      delete (policy as { spendingLimitsEnabled?: boolean }).spendingLimitsEnabled;
    const job = await inOrganization(database.db, organizationId, async (tx) => {
      const job = await tx.processingJob.create({
        data: {
          organizationId,
          documentId,
          runVersion: index + 1,
          kind: 'invoice_extraction',
          pipelineVersion: 'SYNTHETIC-policy-no-network',
          requestId: randomUUID(),
          idempotencyKey: randomUUID(),
          options: { sourceJobId: randomUUID(), policy },
        },
      });
      const unit = await tx.processingUnit.create({
        data: {
          organizationId,
          documentId,
          jobId: job.id,
          stage: 'invoice',
          unitKey: 'policy-test',
          inputChecksum: '0'.repeat(64),
          options: { artifactId: randomUUID(), previousArtifactId: null, ordinal: 0 },
        },
      });
      return { ...job, unitId: unit.id };
    });
    // No outbox or queue delivery is created: only the real DB reservation service executes.
    const task = {
      contractVersion: '2.0' as const,
      organizationId,
      documentId,
      jobId: job.id,
      unitId: job.unitId,
      requestId: job.requestId,
      dispatchGeneration: 0,
    };
    const claim = await service.claim(task);
    assert(claim);
    let code = 'ALLOWED',
      reservedUsd = null;
    try {
      const reserved = await service.reserve(
        task,
        claim.token,
        0,
        { schemaVersion: 'invoice-input-1.0', atoms: [] },
        'SYNTHETIC-no-network-v1',
      );
      assert(reserved.call);
      reservedUsd = reserved.call.reservedUsd.toString();
      await service.recordCall(
        task,
        reserved.call.id,
        {
          output: {},
          model: 'SYNTHETIC-NO-NETWORK',
          responseId: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        },
        'SYNTHETIC_NO_NETWORK',
      );
    } catch (error) {
      code = (error as { code?: string }).code ?? 'UNKNOWN';
    }
    assert.equal(code, mode === 'unlimited' ? 'ALLOWED' : 'SPENDING_LIMIT');
    if (mode === 'unlimited')
      assert(Number(reservedUsd) > 0, 'Unlimited mode must retain cost accounting');
    await service.cancel(organizationId, job.id, actorId, randomUUID());
    results.push({ mode, code, reservedUsd });
  }
  await mkdir('test-results/invoice-policy', { recursive: true });
  await writeFile(
    'test-results/invoice-policy/results.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        organizationId,
        actualProviderCalls: 0,
        results,
        scope:
          'Real PostgreSQL claim/reservation/accounting/cancellation; synthetic isolated data, no source processing or inference.',
      },
      null,
      2,
    ),
  );
  console.log(
    'Invoice spending policy acceptance passed: test-results/invoice-policy/results.json',
  );
} finally {
  await database.close();
  await owner.close();
}
