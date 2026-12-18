import { describe, expect, it } from 'vitest';
import { badResponse, FundaError, fromResponseBody, FundaUsageError, networkError } from './errors';

describe('errors', () => {
  it('FundaError and FundaUsageError do not inherit from each other', () => {
    const server = badResponse(200);
    const usage = new FundaUsageError('x');
    expect(server).toBeInstanceOf(Error);
    expect(usage).toBeInstanceOf(Error);
    expect(server).toBeInstanceOf(FundaError);
    expect(server).not.toBeInstanceOf(FundaUsageError);
    expect(usage).not.toBeInstanceOf(FundaError);
    expect(server.name).toBe('FundaError');
    expect(usage.name).toBe('FundaUsageError');
  });

  it('fromResponseBody reads the top-level code', () => {
    const body = { code: 'version_conflict', message: 'version is 5' };
    const err = fromResponseBody(409, body, null);
    expect(err.code).toBe('version_conflict');
    expect(err.status).toBe(409);
    expect(err.message).toBe('version is 5');
    expect(err.body).toEqual(body);
  });

  it('fromResponseBody prefers failed.code', () => {
    const err = fromResponseBody(
      409,
      { ok: false, failed: { index: 2, code: 'condition_failed', message: 'stock is 1' } },
      null,
    );
    expect(err.code).toBe('condition_failed');
    expect(err.message).toBe('stock is 1');
    expect(err.failedIndex).toBe(2);
  });

  it('fromResponseBody keeps path and reason', () => {
    const err = fromResponseBody(
      400,
      { code: 'invalid_request', message: 'x', path: 'where.filters[1].operator', reason: 'unsupported' },
      null,
    );
    expect(err.path).toBe('where.filters[1].operator');
    expect(err.reason).toBe('unsupported');
  });

  it('fromResponseBody keeps fields as sent', () => {
    const fields = [{ index: 1, path: 'title', code: 'wrong_type', message: 'm' }];
    expect(fromResponseBody(422, { code: 'invalid', message: 'x', fields }, null).fields).toEqual(fields);

    const inner = [{ path: 'qty', code: 'wrong_type', message: 'm' }];
    const batch = fromResponseBody(
      422,
      { ok: false, failed: { index: 0, code: 'invalid', message: 'x', fields: inner } },
      null,
    );
    expect(batch.fields).toEqual(inner);
    expect(batch.failedIndex).toBe(0);
  });

  it('an unknown code is kept as is', () => {
    const err = fromResponseBody(400, { code: 'brand_new_code' }, null);
    expect(err.code).toBe('brand_new_code');
    expect(err.message).toBe('');

    const later = fromResponseBody(501, { code: 'not_implemented', message: 'm' }, null);
    expect(later.code).toBe('not_implemented');
    expect(later.status).toBe(501);
  });

  it('a JSON body without a code is bad_response', () => {
    const err = fromResponseBody(500, { hello: 1 }, null);
    expect(err.code).toBe('bad_response');
    expect(err.body).toEqual({ hello: 1 });
    expect(err.message).toContain('has no code');
    expect(err.message).not.toContain('data host');
  });

  it('wrongly typed members are dropped', () => {
    const err = fromResponseBody(
      400,
      { code: 'x', message: 42, path: 1, reason: {}, fields: 'title', failed: 'no' },
      null,
    );
    expect(err.message).toBe('');
    expect(err.path).toBeUndefined();
    expect(err.reason).toBeUndefined();
    expect(err.fields).toBeUndefined();
    expect(err.failedIndex).toBeUndefined();

    const batch = fromResponseBody(409, { failed: { index: '2', code: 'c' } }, null);
    expect(batch.code).toBe('c');
    expect(batch.failedIndex).toBeUndefined();
  });

  it('retryAfter is seconds or undefined', () => {
    const retryAfter = (header: string | null) => fromResponseBody(429, { code: 'scan_busy' }, header).retryAfter;
    expect(retryAfter('7')).toBe(7);
    for (const header of [null, 'Wed, 21 Oct 2026 07:28:00 GMT', '-1', '1.5']) {
      expect(retryAfter(header)).toBeUndefined();
    }
    expect(badResponse(429, '7').retryAfter).toBe(7);
    // Digits only, but no JavaScript number holds it exactly.
    expect(retryAfter('99999999999999999999999')).toBeUndefined();
    expect(retryAfter('9007199254740992')).toBeUndefined();
    expect(retryAfter('9007199254740991')).toBe(9007199254740991);
    expect(badResponse(429, '99999999999999999999999').retryAfter).toBeUndefined();
  });

  it('networkError keeps only the name', () => {
    const err = networkError(new TypeError('secret text', { cause: new Error('inner') }));
    expect(err.code).toBe('network');
    expect(err.status).toBeUndefined();
    expect(err.cause).toBeUndefined();
    expect(err.message).not.toContain('secret text');
    expect(err.message.endsWith('(TypeError)')).toBe(true);

    for (const thrown of [{ name: 'x y\n' }, 'str', null]) {
      expect(networkError(thrown).message.endsWith('(Error)')).toBe(true);
    }
  });

  it('FundaUsageError carries issues', () => {
    const issues = [{ path: 'where.filters[0].operator', kind: 'unsupported' as const, message: 'm' }];
    expect(new FundaUsageError('bad filter', issues).issues).toEqual(issues);
    expect(new FundaUsageError('bad filter').issues).toBeUndefined();
  });
});

describe('clip', () => {
  it('cuts by code point, so an emoji is never left as half a surrogate pair', async () => {
    const { clip } = await import('./errors');
    const cut = clip('abcdefghijk' + '😀'.repeat(6));
    expect(cut).toBe('abcdefghijk😀…');
    expect(/[\ud800-\udfff]/.test(cut.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))).toBe(false);
  });
});
