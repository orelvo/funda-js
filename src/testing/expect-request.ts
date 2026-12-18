// Test-only: compares a recorded request with src/__fixtures__/requests/<name>.json.
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { VERSION } from '../version';
import type { RecordedRequest } from './fake-server';
import { TEST_ANON_KEY } from './keys';

interface Fixture {
  method: string;
  path: string;
  headers?: Record<string, string>;
  /** Compared after JSON.parse. */
  body?: unknown;
  /** Compared character for character (big integers). */
  bodyText?: string;
}

/** Every header the SDK may set. Headers fetch adds itself (host, accept, ...) are not compared. */
const SDK_HEADERS = ['apikey', 'content-type', 'x-client-info', 'if-none-match'];
const NEVER_SENT = ['authorization', 'if-match', 'cookie'];

export function expectRequest(recorded: RecordedRequest, name: string, key: string = TEST_ANON_KEY): void {
  const file = new URL(`../__fixtures__/requests/${name}.json`, import.meta.url);
  const fixture = JSON.parse(readFileSync(file, 'utf8')) as Fixture;

  expect(recorded.method, `${name}: method`).toBe(fixture.method);
  expect(recorded.path, `${name}: path`).toBe(fixture.path);

  for (const header of SDK_HEADERS) {
    const expected = fixture.headers?.[header]?.replace('<key>', key).replace('<version>', VERSION);
    expect(recorded.headers[header], `${name}: header ${header}`).toBe(expected);
  }
  for (const header of Object.keys(recorded.headers)) {
    expect(header.startsWith('x-funda-') || NEVER_SENT.includes(header), `${name}: header ${header} sent`).toBe(false);
  }

  if (fixture.bodyText !== undefined) {
    expect(recorded.bodyText, `${name}: body text`).toBe(fixture.bodyText);
  } else if (fixture.body !== undefined) {
    expect(JSON.parse(recorded.bodyText), `${name}: body`).toEqual(fixture.body);
  } else {
    expect(recorded.bodyText, `${name}: body`).toBe('');
  }
}
