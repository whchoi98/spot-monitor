import type { FastifyInstance } from 'fastify';
import { currentUser } from '../plugins/session.js';

/** Registered inside the /api scope. */
export function registerMe(api: FastifyInstance): void {
  api.get('/me', async (request) => currentUser(request));
}
