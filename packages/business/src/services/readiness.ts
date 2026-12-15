import type { Readiness } from '@docintel/contracts';

export type DependencyChecks = Record<string, () => Promise<unknown>>;
export async function checkReadiness(
  checks: DependencyChecks,
  timeoutMs = 3000,
): Promise<Readiness> {
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(check),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Dependency timeout')), timeoutMs);
          }),
        ]);
        return [name, 'up'] as const;
      } catch {
        return [name, 'down'] as const;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );
  return {
    status: results.every(([, state]) => state === 'up') ? 'ready' : 'not_ready',
    checks: Object.fromEntries(results),
  };
}
