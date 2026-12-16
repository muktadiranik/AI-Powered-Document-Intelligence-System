import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { intermediateSchema, unitTaskSchema } from '@docintel/contracts';
import type { Intermediate, InvoiceOutput } from '@docintel/contracts';
import {
  FakeInvoiceProvider,
  OpenAiInvoiceProvider,
  GroqInvoiceProvider,
  InvoiceFailure,
  irAtoms,
  chunkAtoms,
  validateInvoiceOutput,
} from '@docintel/business';
import type {
  Config,
  Storage,
  InvoiceExtractionService,
  Logger,
  createRedis,
  CompletedPart,
  Atom,
  InvoiceProvider,
  LlmPolicy,
} from '@docintel/business';

function evidenceAtoms(output: InvoiceOutput, atoms: Atom[]) {
  const ids = new Set(
    output.invoices
      .flatMap((invoice) => [
        ...Object.values(invoice.fields),
        ...invoice.lineItems.flatMap((line) => Object.values(line.fields)),
      ])
      .flatMap((field) => [...field.evidence, ...field.candidates.flatMap((c) => c.evidence)])
      .map((e) => e.atomId),
  );
  return atoms.filter((atom) => ids.has(atom.id));
}

export function invoiceRunner(
  config: Config,
  storage: Storage,
  service: InvoiceExtractionService,
  redis: ReturnType<typeof createRedis>,
  logger: Logger,
  providerFactory: (policy: LlmPolicy) => InvoiceProvider = (policy) =>
    policy.provider === 'fake'
      ? new FakeInvoiceProvider()
      : policy.provider === 'groq'
        ? new GroqInvoiceProvider(config.LLM_API_KEY)
        : new OpenAiInvoiceProvider(config.LLM_API_KEY),
) {
  return async (value: unknown) => {
    const task = unitTaskSchema.parse(value);
    const owner = randomUUID();
    let slot: string | undefined;
    const leaseMs = 150000;
    for (let i = 0; i < config.LLM_CONCURRENCY; i++) {
      const key = `docintel:llm-slot:${i}`;
      if (await redis.set(key, owner, 'PX', leaseMs, 'NX')) {
        slot = key;
        break;
      }
    }
    if (!slot) return; // Durable dispatch retries after capacity becomes available.
    let timer: ReturnType<typeof setInterval> | undefined;
    const controller = new AbortController();
    let checking = false;
    try {
      const claim = await service.claim(task);
      if (!claim) return;
      const tick = async () => {
        if (checking) return;
        checking = true;
        try {
          const permit = await redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
            1,
            slot!,
            owner,
            leaseMs,
          );
          if (!permit || !(await service.heartbeat(task, claim.token))) controller.abort();
        } catch {
          controller.abort();
        } finally {
          checking = false;
        }
      };
      timer = setInterval(() => {
        void tick();
      }, 1000);
      const parts: CompletedPart[] = [];
      try {
        if (claim.policy.provider === 'disabled' || claim.policy.provider !== config.LLM_PROVIDER)
          throw new InvoiceFailure('PROVIDER_CONFIGURATION_CHANGED');
        if (Boolean(claim.policy.groqFreePlan) !== (config.LLM_GROQ_FREE_PLAN === 'true'))
          throw new InvoiceFailure('PROVIDER_CONFIGURATION_CHANGED');
        const provider = providerFactory(claim.policy);
        const read = async (artifactId: string): Promise<{ ir: Intermediate; atoms: Atom[] }> => {
          const artifact = await service.artifact(task.organizationId, task.documentId, artifactId);
          const raw = await storage.verifyArtifact(
            artifact.objectKey,
            artifact.objectVersion,
            artifact.sha256,
            Number(artifact.byteLength),
            config.MAX_ARTIFACT_BYTES,
            AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          );
          const ir = intermediateSchema.parse(raw);
          if (ir.documentId !== task.documentId || ir.unitId !== artifact.unitId)
            throw new InvoiceFailure('SOURCE_ID_MISMATCH');
          return { ir, atoms: irAtoms(ir, artifactId) };
        };
        let previous: Atom[] = [];
        if (claim.options.previousArtifactId) {
          const prior = await read(claim.options.previousArtifactId);
          previous = [...prior.atoms.slice(0, 8), ...prior.atoms.slice(-8)];
        }
        const current = await read(claim.options.artifactId);
        const inputs = chunkAtoms(
          current.atoms,
          previous,
          claim.policy.maxInputBytes,
          claim.policy.chunkingVersion ?? 'legacy-v1',
        );
        for (const [part, input] of inputs.entries()) {
          for (let retry = 0; ; retry++) {
            if (controller.signal.aborted) throw new InvoiceFailure('CANCELLED');
            const reserved = await service.reserve(
              task,
              claim.token,
              part,
              input,
              provider.version,
            );
            if (reserved.cached) {
              const output = validateInvoiceOutput(reserved.cached, input);
              parts.push({
                output,
                atoms: evidenceAtoms(output, input.atoms),
              });
              break;
            }
            const call = reserved.call!;
            let result;
            try {
              result = await provider.extract(
                input,
                claim.policy,
                AbortSignal.any([controller.signal, AbortSignal.timeout(claim.policy.timeoutMs)]),
              );
              const output = validateInvoiceOutput(result.output, input);
              await service.recordCall(task, call.id, result, null);
              parts.push({ output, atoms: evidenceAtoms(output, input.atoms) });
              break;
            } catch (error) {
              const failure =
                error instanceof InvoiceFailure
                  ? error
                  : new InvoiceFailure(
                      controller.signal.aborted ? 'CANCELLED' : 'PROVIDER_FAILURE',
                    );
              await service.recordCall(task, call.id, result ?? null, failure.code);
              if (
                !failure.retryable ||
                retry + 1 >= claim.policy.maxAttempts ||
                controller.signal.aborted
              )
                throw failure;
              await delay(Math.min(4000, 500 * 2 ** retry), undefined, {
                signal: controller.signal,
              });
            }
          }
        }
        await service.finish(task, claim.token, parts);
        logger.info(
          {
            jobId: task.jobId,
            documentId: task.documentId,
            unitId: task.unitId,
            parts: parts.length,
            provider: claim.policy.provider,
          },
          'Invoice extraction unit completed',
        );
      } catch (error) {
        const code =
          error instanceof InvoiceFailure
            ? error.code
            : error instanceof Error &&
                ['INPUT_ATOM_TOO_LARGE', 'TOO_MANY_CHUNKS'].includes(error.message)
              ? error.message
              : 'EXTRACTION_FAILED';
        await service.finish(task, claim.token, parts, code);
        logger.warn(
          { jobId: task.jobId, documentId: task.documentId, unitId: task.unitId, code },
          'Invoice extraction unit failed',
        );
      }
    } finally {
      controller.abort();
      if (timer) clearInterval(timer);
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        slot,
        owner,
      );
    }
  };
}
