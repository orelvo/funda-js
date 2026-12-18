import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFunda } from './client';
import type { Collection } from './collection';
import { FundaUsageError } from './errors';
import { expectRequest } from './testing/expect-request';
import { type FakeServer, startFakeServer } from './testing/fake-server';
import { TEST_ANON_KEY } from './testing/keys';

describe('whereDay', () => {
  let server: FakeServer;
  let tickets: Collection;
  beforeEach(async () => {
    server = await startFakeServer();
    tickets = createFunda({ url: server.url, key: TEST_ANON_KEY }).collection('tickets');
  });
  afterEach(() => server.close());

  it('a Taipei day', () => {
    const filters = tickets.whereDay('created', '2026-12-18', 'Asia/Taipei').toBody().where?.filters;
    expect(filters).toEqual([
      { field: 'created', operator: 'gte', value: '2026-12-17T16:00:00.000Z' },
      { field: 'created', operator: 'lt', value: '2026-12-18T16:00:00.000Z' },
    ]);
    for (const filter of filters ?? []) expect('dataType' in filter).toBe(false);
  });

  it('a day with a DST change', () => {
    const filters = tickets.whereDay('created', '2026-03-08', 'America/New_York').toBody().where?.filters;
    expect(filters).toMatchObject([{ value: '2026-03-08T05:00:00.000Z' }, { value: '2026-03-09T04:00:00.000Z' }]);
  });

  it('combines with other conditions', () => {
    const where = tickets.where('status', '=', 'open').whereDay('created', '2026-12-18', 'UTC').toBody().where;
    expect(where?.logic).toBe('and');
    expect(where?.filters).toHaveLength(3);
  });

  it('bad input', () => {
    const bad: Array<[unknown, unknown]> = [
      ['2026-02-30', 'UTC'],
      ['2026-12-18', 'Mars/Phobos'],
      ['2026-12-18', undefined],
      ['2026-12-18', ''],
      [20261218, 'UTC'],
      ['', 'UTC'],
    ];
    for (const [day, timeZone] of bad) {
      expect(() => tickets.whereDay('created', day as never, timeZone as never), `${day} ${timeZone}`).toThrow(
        FundaUsageError,
      );
    }
    expect(() => tickets.whereDay('', '2026-12-18', 'UTC')).toThrow(FundaUsageError);
  });

  it('sent as built', async () => {
    server.reply({ status: 200, json: { items: [], next: null } });
    await tickets.whereDay('created', '2026-12-18', 'Asia/Taipei').list();
    expectRequest(server.requests[0]!, 'query-where-day');
  });
});
