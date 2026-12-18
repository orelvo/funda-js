import { Batch } from './batch';
import { Collection } from './collection';
import { FundaUsageError } from './errors';
import { assertFetch, createRequest } from './request';
import { baseUrl, checkCollection } from './url';

export interface FundaOptions {
  /** The data host, for example `https://funda.example`. */
  url: string;
  /** Sent in the `apikey` header and nowhere else. A browser only takes an anon key. */
  key: string;
  /** Print one console warning per collection and field when a reply reports a type mismatch. Off by default. */
  warnTypeMismatch?: boolean;
}

export interface Funda {
  collection<T = Record<string, unknown>>(name: string): Collection<T>;
  /** Starts a batch: several writes in one transaction. */
  batch(): Batch;
}

/** Conservative on purpose: anything with a `document` or a worker scope counts as a browser. */
export function isBrowser(): boolean {
  return typeof document !== 'undefined' || typeof WorkerGlobalScope !== 'undefined';
}

const NOT_YET = 'is not available in this version';
/** After this many distinct collection and field pairs a client stops warning about new ones. */
const WARNED_CAP = 1000;

export function createFunda(options: FundaOptions): Funda {
  const given = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>;
  if (given.url === undefined && given.key === undefined) {
    throw new FundaUsageError(`createFunda() without url and key (the same-site connection) ${NOT_YET}; pass { url, key }.`);
  }
  for (const option of ['root', 'preferMember']) {
    if (option in given) throw new FundaUsageError(`The ${option} option ${NOT_YET}.`);
  }
  if (given.key === undefined) throw new FundaUsageError('createFunda() needs a key next to the url.');
  if (given.url === undefined) throw new FundaUsageError('createFunda() needs a url next to the key.');

  const { url, key } = given;
  if (typeof url !== 'string') throw new FundaUsageError('url must be a string.');
  const base = baseUrl(url);
  // None of the messages below may contain any part of the key.
  if (typeof key !== 'string' || key === '') throw new FundaUsageError('key must be a non-empty string.');
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new FundaUsageError('key contains characters that cannot go in a header (only visible ASCII is allowed).');
  }
  if (isBrowser() && !key.startsWith('fk_anon_')) {
    throw new FundaUsageError('In a browser only an anon key (one that starts with fk_anon_) can be used.');
  }

  const { warnTypeMismatch } = given;
  if (warnTypeMismatch !== undefined && typeof warnTypeMismatch !== 'boolean') {
    throw new FundaUsageError('warnTypeMismatch must be true or false.');
  }
  // Per client, not per module: two clients each warn once. The only place the package writes to the console.
  const warned = new Set<string>();
  // The field names come from the server: they are printed as JSON strings (a newline cannot start a
  // line of its own), cut to a sane length, and remembered only up to a fixed number.
  const shown = (text: string): string => JSON.stringify(text.slice(0, 200));
  const onPage = (collection: string, page: Record<string, unknown>): void => {
    for (const entry of Array.isArray(page.type_mismatch) ? (page.type_mismatch as unknown[]) : []) {
      const field = typeof entry === 'object' && entry !== null ? (entry as { field?: unknown }).field : undefined;
      if (typeof field !== 'string') continue;
      const key = collection + '\u0000' + field;
      if (warned.has(key) || warned.size >= WARNED_CAP) continue;
      warned.add(key);
      console.warn(
        `funda-js: collection ${shown(collection)}, field ${shown(field)}: some stored values do not have the type this query compares with, so they are never matched (see type_mismatch in the reply).`,
      );
    }
  };

  assertFetch();
  const request = createRequest({ baseUrl: base, key });
  return {
    collection<T = Record<string, unknown>>(name: string) {
      checkCollection(name);
      return new Collection<T>(request, name, warnTypeMismatch ? onPage : undefined);
    },
    batch: () => new Batch(request),
  };
}
