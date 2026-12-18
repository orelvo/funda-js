export type FundaIssueKind = 'invalid' | 'unsupported' | 'type_mismatch' | 'too_large';
export interface FundaIssue {
  path: string;
  kind: FundaIssueKind;
  message: string;
}

/**
 * For caller-supplied text that a local message echoes (an option name, a key, a path). Any run of 16 or
 * more characters is cut to its first 12: enough to recognise a typo, and a secret that was pasted where
 * a name belongs is never reproduced whole in an error.
 */
export function clip(text: string): string {
  // Cut by code point: slicing UTF-16 units could leave half of a surrogate pair.
  return text.replace(/[^\s"'.[\]]{16,}/gu, (run) => Array.from(run).slice(0, 12).join('') + '…');
}

/** One entry of the server's `fields[]` on a 422. `index` only appears for multi-document adds and batches. */
export interface FundaFieldError {
  index?: number;
  path: string;
  code: string;
  message: string;
  [key: string]: unknown;
}

interface FundaErrorInit {
  code: string;
  status?: number;
  path?: string;
  reason?: string;
  fields?: FundaFieldError[];
  failedIndex?: number;
  retryAfter?: number;
  body?: unknown;
}

/** An error reported by the server, or a failure to get a usable reply from it. */
export class FundaError extends Error {
  /** The server's error code as sent. Made locally only for `network` and `bad_response`. */
  readonly code: string;
  /** HTTP status; `undefined` when there was no reply. */
  readonly status?: number;
  readonly path?: string;
  readonly reason?: string;
  /** The server's `fields[]` on a 422, as sent. */
  readonly fields?: FundaFieldError[];
  readonly failedIndex?: number;
  /** Seconds from the Retry-After header; `undefined` when it could not be read. */
  readonly retryAfter?: number;
  /** The server's error body as sent. */
  readonly body?: unknown;

  // Takes no request, headers or key, so an error object can never carry the key.
  constructor(message: string, init: FundaErrorInit) {
    super(message);
    this.name = 'FundaError';
    this.code = init.code;
    this.status = init.status;
    this.path = init.path;
    this.reason = init.reason;
    this.fields = init.fields;
    this.failedIndex = init.failedIndex;
    this.retryAfter = init.retryAfter;
    this.body = init.body;
  }
}

/** A call that was refused locally; nothing was sent. */
export class FundaUsageError extends Error {
  readonly issues?: FundaIssue[];

  constructor(message: string, issues?: FundaIssue[]) {
    super(message);
    this.name = 'FundaUsageError';
    this.issues = issues;
  }
}

/**
 * Runs a recursive step over caller data. When the data is nested so deeply that the engine runs out of
 * stack, that becomes a FundaUsageError. There is no depth limit of our own: the engine's is the limit.
 */
export function refuseTooDeep<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    // V8 and JavaScriptCore throw a RangeError, SpiderMonkey an InternalError; only the stack kind is ours.
    const { name, message } = (typeof error === 'object' && error !== null ? error : {}) as { name?: unknown; message?: unknown };
    if ((name === 'RangeError' || name === 'InternalError') && /call stack|recursion/i.test(String(message))) {
      throw new FundaUsageError('The value is nested too deeply to check and send.');
    }
    throw error;
  }
}

const HINT = 'On a direct connection, first check that the data host is reachable from outside';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Whole seconds a number can hold exactly; anything else is `undefined`. */
function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (typeof header !== 'string' || !/^\d+$/.test(header)) return undefined;
  const seconds = Number(header);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

/** `body` is the parsed JSON object of a failed reply. */
export function fromResponseBody(
  status: number,
  body: Record<string, unknown>,
  retryAfterHeader: string | null,
): FundaError {
  const failed = isObject(body.failed) ? body.failed : undefined;
  const code = text(failed?.code) ?? text(body.code);
  const fields = [failed?.fields, body.fields].find(Array.isArray) as FundaFieldError[] | undefined;
  const message =
    code === undefined ? "The server's error body has no code." : (text(failed?.message) ?? text(body.message) ?? '');
  return new FundaError(message, {
    code: code ?? 'bad_response',
    status,
    path: text(body.path),
    reason: text(body.reason),
    fields,
    failedIndex: typeof failed?.index === 'number' ? failed.index : undefined,
    retryAfter: parseRetryAfter(retryAfterHeader),
    body,
  });
}

/**
 * The request got no reply. Only the thrown error's name is kept: fetch's own message
 * can quote a header value (the key), so neither its text nor the error itself is carried.
 */
export function networkError(thrown: unknown): FundaError {
  const given = isObject(thrown) ? thrown.name : undefined;
  const name = typeof given === 'string' && /^[A-Za-z]{1,40}$/.test(given) ? given : 'Error';
  return new FundaError(`The request got no reply. ${HINT}. (${name})`, { code: 'network' });
}

/** There was a reply, but its body is not a JSON object. */
export function badResponse(status: number, retryAfterHeader?: string | null): FundaError {
  return new FundaError(`The reply is not a JSON object. ${HINT}, or the sign-in has expired.`, {
    code: 'bad_response',
    status,
    retryAfter: parseRetryAfter(retryAfterHeader),
  });
}
