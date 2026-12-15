import type { Identity } from '@docintel/contracts';

declare global {
  namespace Express {
    interface Locals {
      requestId: string;
      identity: Identity;
      validatedBody: unknown;
    }
  }
}
export {};
