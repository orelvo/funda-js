import { badResponse, FundaError, fromResponseBody, FundaUsageError, networkError } from './errors';
import { serialize } from './serialize';
import { assertSamePath } from './url';
import { VERSION } from './version';

export interface RequestInput {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Appended to the base URL; already encoded. */
  path: string;
  /** A body and content-type are sent only when this is given. */
  body?: unknown;
  /** The one header a caller can add. */
  headers?: { 'if-none-match'?: '*' };
  signal?: AbortSignal;
}

/** Resolves to the reply's JSON object, or `undefined` on 204. */
export type RequestFn = (input: RequestInput) => Promise<unknown>;

/** Without this, a missing fetch would surface as a `network` error with a misleading hint. */
export function assertFetch(): void {
  if (typeof globalThis.fetch !== 'function') {
    throw new FundaUsageError('This runtime has no global fetch; funda-js needs one (Node 22 or later, or a browser).');
  }
}

/** A 409 `retry` is the server saying it wrote nothing, so the same request can go out again. */
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 100;
/** A longer Retry-After is not waited out inside the call: the caller gets the error and its `retryAfter`. */
const MAX_RETRY_AFTER_S = 10;

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export function createRequest(config: { baseUrl: string; key: string }): RequestFn {
  return async ({ method, path, body, headers: extra, signal }) => {
    // Both of these throw before anything is sent.
    assertSamePath(config.baseUrl, path);
    const bodyText = body === undefined ? undefined : serialize(body);

    // The key goes into this header object and nowhere else: never into a URL, a message or a log.
    const headers: Record<string, string> = { apikey: config.key, 'x-client-info': 'funda-js/' + VERSION };
    if (bodyText !== undefined) headers['content-type'] = 'application/json';
    if (extra?.['if-none-match'] === '*') headers['if-none-match'] = '*';

    assertFetch();
    const send = async (): Promise<unknown> => {
      // The caller cancelled or timed out: hand back exactly what fetch threw (AbortError, TimeoutError).
      const transportError = (error: unknown): unknown => (signal?.aborted ? error : networkError(error));

      let res: Response;
      try {
        res = await fetch(config.baseUrl + path, {
          method,
          headers,
          body: bodyText,
          signal,
          credentials: 'omit',
          // A redirect would hand the apikey header (and on 307/308 the body) to another origin.
          redirect: 'error',
        });
      } catch (error) {
        throw transportError(error);
      }
      if (res.status === 204) return undefined;

      let replyText: string;
      try {
        replyText = await res.text();
      } catch (error) {
        // The connection was cut while the body was coming in.
        throw transportError(error);
      }

      const retryAfter = res.headers.get('retry-after');
      let reply: unknown;
      try {
        reply = JSON.parse(replyText);
      } catch {
        throw badResponse(res.status, retryAfter);
      }
      if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) throw badResponse(res.status, retryAfter);
      if (!res.ok) throw fromResponseBody(res.status, reply as Record<string, unknown>, retryAfter);
      return reply;
    };

    for (let retries = 0; ; retries += 1) {
      try {
        return await send();
      } catch (error) {
        if (retries === MAX_RETRIES || !(error instanceof FundaError)) throw error;
        if (error.status !== 409 || error.code !== 'retry') throw error;
        const { retryAfter } = error;
        if (retryAfter !== undefined && retryAfter > MAX_RETRY_AFTER_S) throw error;
        // The random part keeps callers that collided from coming back together.
        const wait =
          retryAfter === undefined
            ? RETRY_BASE_MS * 2 ** retries * (1 + Math.random())
            : retryAfter * 1000 + RETRY_BASE_MS * Math.random();
        await pause(wait, signal);
      }
    }
  };
}
