import type { RequestHandler } from 'express';
import { checkReadiness } from '@docintel/business';
import type { DependencyChecks } from '@docintel/business';

export function readinessController(checks: DependencyChecks, timeoutMs: number): RequestHandler {
  return async (_req, res) => {
    const report = await checkReadiness(checks, timeoutMs);
    res.status(report.status === 'ready' ? 200 : 503).json(report);
  };
}
