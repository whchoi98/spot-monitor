import { CHAT, parseChatRequest, type ChatEvent } from '@spot-monitor/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ChatLimits } from '../chat/limits.js';
import { runChat, type ChatResult } from '../chat/loop.js';
import type { ChatModel } from '../chat/model.js';
import { HEARTBEAT, encodeEvent } from '../chat/sse.js';
import type { ToolData } from '../chat/toolData.js';
import type { Config } from '../config.js';
import { VISITOR_PASS_HEADER, type VisitorPass } from '../data/visitorPass.js';
import { clientAddress } from '../plugins/rateLimit.js';

/** The body of a question: six earlier turns of 4,000 characters and a question of 500 fit several times over. */
const BODY_BYTES = 16 * 1024;
/**
 * no-transform and x-accel-buffering: a proxy on the way must hand each event on as it comes,
 * neither compressed nor collected. The app registers no compression of its own.
 */
const STREAM_HEADERS = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' };
/** A page of another site cannot add this header to a request without the browser asking this server first. */
const OWN_HEADER = 'x-spot-monitor';

/** A request of this app's own page: it carries the header, and a browser that says where the request comes from says this origin. */
function ownRequest(request: FastifyRequest): boolean {
  const site = request.headers['sec-fetch-site'];
  return request.headers[OWN_HEADER] === '1' && (site === undefined || site === 'same-origin');
}

/** An answer that is being written. */
interface OpenStream {
  /** writes a last event, if one is given, and ends the answer; a second call does nothing */
  finish(last?: ChatEvent): void;
  /** settles when the question is over and counted */
  over: Promise<void>;
}

/**
 * Registered inside the /api scope. POST /chat answers one question as server-sent events.
 *
 * A request is refused with a status code and `{ error }` as long as nothing was written: 403 from
 * another site, 503 `chat-off`, 401 `no-visitor` without a pass of this app, 413 and 400 for a
 * body that is no request, 429 with `retry-after` at a limit (503 when the limit cannot be
 * counted). The pass is read before the body, the body before the limits and the limits before
 * the model, so a request that is refused costs nothing and uses up nothing.
 *
 * After that the status is 200 and the answer ends with one `done` or `error` event: of the model
 * loop, of the 40 seconds a question may take (`timeout`) or of the app closing (`restarting`).
 * A browser that goes away ends it without an event. However it ends, the model call is aborted,
 * both timers are cleared and the visitor's stream is given back.
 *
 * The log gets one line for a question: how it ended, its model calls and its time. No text of
 * the question or the answer, no pass, cookie or address is logged.
 */
export function registerChat(api: FastifyInstance, o: { limits: ChatLimits; pass: VisitorPass; model: ChatModel; data: ToolData; chat: Config['chat']; now(): number }): void {
  const { limits, pass, chat } = o;
  const visitors = new WeakMap<FastifyRequest, string>();
  const open = new Set<OpenStream>();

  // The server waits for open responses before it closes, and an answer can take 40 seconds: each
  // open stream is told that the app restarts and is ended here, before the server stops listening.
  api.addHook('preClose', async () => {
    const streams = [...open];
    for (const stream of streams) stream.finish({ event: 'error', reason: 'restarting' });
    await Promise.all(streams.map((stream) => stream.over));
  });

  api.post(
    '/chat',
    {
      bodyLimit: BODY_BYTES,
      // before the body is read: a request that may not ask is not parsed
      onRequest: async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (!ownRequest(request)) return reply.code(403).send({ error: 'cross-site' });
        if (!chat.enabled) return reply.code(503).send({ error: 'chat-off' });
        const header = request.headers[VISITOR_PASS_HEADER];
        const visitor = pass.visitorOf(typeof header === 'string' ? header : undefined);
        if (visitor === null) return reply.code(401).send({ error: 'no-visitor' });
        visitors.set(request, visitor);
        return undefined;
      },
    },
    async (request, reply) => {
      const visitor = visitors.get(request);
      if (visitor === undefined) return reply.code(401).send({ error: 'no-visitor' });
      const parsed = parseChatRequest(request.body);
      if (!parsed) return reply.code(400).send({ error: 'bad-request' });
      const address = clientAddress(request);
      const admitted = await limits.admit(visitor, address);
      if (!admitted.ok) {
        return reply
          .code(admitted.reason === 'unavailable' ? 503 : 429)
          .header('retry-after', String(admitted.retryAfterSec))
          .send({ error: admitted.reason });
      }

      // From here on the response is written by hand: the headers the hooks set, then events.
      reply.hijack();
      const raw = reply.raw;
      const began = Date.now();
      const controller = new AbortController();
      let end: string | null = null;
      // An answer is a few kilobytes at most, so a slow reader is not waited for: what it has not read stays in the buffer of the response.
      const write = (chunk: string): void => {
        if (end === null && !raw.destroyed) raw.write(chunk);
      };
      const finish = (last?: ChatEvent): void => {
        if (end !== null) return;
        if (last) write(encodeEvent(last));
        end = last?.event === 'done' ? last.stop : last?.event === 'error' ? last.reason : 'closed';
        clearInterval(heartbeat);
        clearTimeout(deadline);
        controller.abort();
        if (!raw.destroyed && !raw.writableEnded) raw.end();
      };
      const heartbeat = setInterval(() => write(HEARTBEAT), CHAT.heartbeatSec * 1000);
      const deadline = setTimeout(() => finish({ event: 'error', reason: 'timeout' }), CHAT.totalTimeoutSec * 1000);
      // the browser went away, or the answer was written to its end
      raw.on('close', () => finish());
      // The listener hears nothing of a connection that closed before it was there (a browser that
      // left while its question was being admitted): that one is ended here, before the model is called.
      // The response and the socket say so; the request does not, it is destroyed as soon as its body is read.
      if (raw.destroyed || request.raw.socket?.destroyed === true) finish();
      const ended = (): boolean => end !== null;

      let settle = (): void => undefined;
      const stream: OpenStream = { finish, over: new Promise((resolve) => (settle = resolve)) };
      open.add(stream);

      let result: ChatResult = { calls: 0 };
      try {
        if (!ended()) {
          // what the hooks of the app set for every answer (the security headers), then the headers of a stream
          for (const [name, value] of Object.entries(reply.getHeaders())) if (value !== undefined) raw.setHeader(name, value);
          for (const [name, value] of Object.entries(STREAM_HEADERS)) raw.setHeader(name, value);
          raw.writeHead(200);
          write(encodeEvent({ event: 'status', phase: 'start' }));
          result = await runChat({
            request: parsed,
            model: o.model,
            data: o.data,
            address,
            now: o.now,
            signal: controller.signal,
            // the event that ends the answer ends the response with it: nothing can be written after it
            emit: (e) => (e.event === 'done' || e.event === 'error' ? finish(e) : write(encodeEvent(e))),
          });
        }
      } catch (err) {
        result = { calls: result.calls, failure: `route:${err instanceof Error ? err.name.replace(/[^\w.-]/g, '').slice(0, 40) : 'unknown'}` };
        finish({ event: 'error', reason: 'model' });
      } finally {
        finish();
        await admitted.done(result.calls);
        request.log.info({ end, calls: result.calls, ms: Date.now() - began, ...(result.failure ? { failure: result.failure } : {}) }, 'chat question ended');
        open.delete(stream);
        settle();
      }
      return undefined;
    },
  );
}
