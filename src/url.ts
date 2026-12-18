import { FundaUsageError } from './errors';

/** The normalised base every request path is appended to: `<origin><path>/docs/v1`. */
export function baseUrl(url: string): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    // reported below
  }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new FundaUsageError('url must be an absolute http: or https: URL.');
  }
  // Never echo the URL back: it may hold credentials.
  if (parsed.username !== '' || parsed.password !== '') {
    throw new FundaUsageError('url must not contain a user name or a password.');
  }
  if (parsed.search !== '' || parsed.hash !== '' || url.includes('?') || url.includes('#')) {
    throw new FundaUsageError('url must not contain a query string or a fragment.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '') + '/docs/v1';
}

/** Percent-encodes one path segment. The result is used, so a bundler cannot drop the check with the call. */
function encode(kind: string, name: string): string {
  try {
    return encodeURIComponent(name);
  } catch {
    // A lone surrogate cannot be written into a URL. The name is not echoed: it is not printable.
    throw new FundaUsageError(`The ${kind} is not well-formed text (it contains a lone surrogate).`);
  }
}

function checkName(kind: string, name: unknown, reserved: string[]): asserts name is string {
  if (typeof name !== 'string' || name === '') {
    throw new FundaUsageError(`The ${kind} must be a non-empty string.`);
  }
  // encodeURIComponent leaves dots alone, and the URL parser resolves "." and ".." segments away.
  if (name === '.' || name === '..') {
    throw new FundaUsageError(`The ${kind} cannot be "." or "..".`);
  }
  if (encode(kind, name) === '') throw new FundaUsageError(`The ${kind} must be a non-empty string.`);
  if (reserved.includes(name)) {
    throw new FundaUsageError(`"${name}" is reserved and cannot be used as the ${kind}.`);
  }
}

export function checkCollection(name: string): void {
  checkName('collection name', name, ['batch']);
}

export function checkId(id: string): void {
  checkName('document id', id, ['query', 'aggregate']);
}

export function collectionPath(name: string): string {
  checkCollection(name);
  return '/' + encode('collection name', name);
}

export function docPath(name: string, id: string): string {
  checkId(id);
  return collectionPath(name) + '/' + encode('document id', id);
}

/** Second guard: the URL parser must leave `base + path` exactly as written, or the request could land elsewhere. */
export function assertSamePath(base: string, path: string): void {
  if (new URL(base + path).pathname !== new URL(base).pathname + path) {
    throw new FundaUsageError('The request path does not stay under the document API; nothing was sent.');
  }
}
