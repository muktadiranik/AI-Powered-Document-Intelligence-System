/** One drain shared by repeated signals; a deadline leaves durable leases recoverable. */
export function shutdownOnce(work: () => Promise<void>, milliseconds: number, expired: () => void) {
  let pending: Promise<void> | undefined;
  return () => {
    if (pending) return pending;
    const timer = setTimeout(expired, milliseconds);
    timer.unref();
    pending = Promise.resolve()
      .then(work)
      .finally(() => clearTimeout(timer));
    return pending;
  };
}
