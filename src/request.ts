import { badResponse, fromResponseBody, networkError } from './errors';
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

export function createRequest(config: { baseUrl: string; key: string }): RequestFn {
  return async ({ method, path, body, headers: extra, signal }) => {
    // Both of these throw before anything is sent.
    assertSamePath(config.baseUrl, path);
    const bodyText = body === undefined ? undefined : serialize(body);

    // The key goes into this header object and nowhere else: never into a URL, a message or a log.
    const headers: Record<string, string> = { apikey: config.key, 'x-client-info': 'funda-js/' + VERSION };
    if (bodyText !== undefined) headers['content-type'] = 'application/json';
    if (extra?.['if-none-match'] === '*') headers['if-none-match'] = '*';

    let res: Response;
    let replyText: string;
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
      replyText = res.status === 204 ? '' : await res.text();
    } catch (error) {
      // The caller cancelled or timed out: hand back exactly what fetch threw (AbortError, TimeoutError).
      if (signal?.aborted) throw error;
      throw networkError(error);
    }
    if (res.status === 204) return undefined;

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
