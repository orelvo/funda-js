import { badResponse, fromResponseBody, FundaUsageError, networkError } from './errors';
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
}
