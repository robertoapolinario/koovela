import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

export const paymentsPlugin = fp(
  async (_app: FastifyInstance): Promise<void> => {
    // Domain routes will be registered in user story phases
  },
  { name: 'payments' },
);

export * from './ledger/journal.js';
export * from './webhooks/receiver.js';
export * from './fees/config.js';
export * from './events.js';
