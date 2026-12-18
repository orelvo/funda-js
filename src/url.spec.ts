import { describe, expect, it } from 'vitest';
import { FundaUsageError } from './errors';
import { assertSamePath, baseUrl, checkCollection, checkId, collectionPath, docPath } from './url';

const BASE = 'https://funda.example/docs/v1';

describe('baseUrl', () => {
  it('appends /docs/v1 after dropping trailing slashes', () => {
    expect(baseUrl('https://funda.example')).toBe(BASE);
    expect(baseUrl('https://funda.example///')).toBe(BASE);
    expect(baseUrl('https://funda.example/data/')).toBe('https://funda.example/data/docs/v1');
  });

  it('refuses anything but an absolute http(s) URL', () => {
    for (const url of ['funda.example', 'ftp://funda.example', '']) {
      expect(() => baseUrl(url)).toThrow(FundaUsageError);
    }
  });

  it('refuses a query string, a fragment and credentials', () => {
    expect(() => baseUrl('https://funda.example?x=1')).toThrow(FundaUsageError);
    expect(() => baseUrl('https://funda.example/#top')).toThrow(FundaUsageError);
    expect(() => baseUrl('https://user:pw@funda.example')).toThrow(FundaUsageError);
    try {
      baseUrl('https://user:pw@funda.example');
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('pw');
    }
  });
});

describe('paths', () => {
  it('builds collection and document paths', () => {
    expect(collectionPath('tickets')).toBe('/tickets');
    expect(docPath('tickets', 't1')).toBe('/tickets/t1');
    expect(docPath('tickets', 'a/b c?#')).toBe('/tickets/a%2Fb%20c%3F%23');
  });

  it('does not check the name pattern locally', () => {
    expect(collectionPath('Tickets-1')).toBe('/Tickets-1');
  });

  it('refuses . and .. as a collection or an id (path traversal)', () => {
    expect(() => docPath('tickets', '.')).toThrow(FundaUsageError);
    expect(() => docPath('tickets', '..')).toThrow(FundaUsageError);
    expect(() => collectionPath('.')).toThrow(FundaUsageError);
    expect(() => collectionPath('..')).toThrow(FundaUsageError);
  });

  it('lets names through that only look like dot segments', () => {
    expect(docPath('tickets', '...')).toBe('/tickets/...');
    expect(docPath('tickets', '.a')).toBe('/tickets/.a');
    expect(docPath('tickets', '%2e%2e')).toBe('/tickets/%252e%252e');
  });

  it('refuses empty names', () => {
    expect(() => docPath('tickets', '')).toThrow(FundaUsageError);
    expect(() => collectionPath('')).toThrow(FundaUsageError);
  });

  it('refuses the reserved names', () => {
    expect(() => docPath('tickets', 'query')).toThrow(/reserved/);
    expect(() => docPath('tickets', 'aggregate')).toThrow(/reserved/);
    expect(() => docPath('tickets', 'query')).toThrow(FundaUsageError);
    expect(() => collectionPath('batch')).toThrow(FundaUsageError);
  });

  it('refuses a lone surrogate with a FundaUsageError, not a raw URIError', () => {
    for (const bad of ['\ud800', 'a\udfffb', 'x\ud83d']) {
      expect(() => collectionPath(bad)).toThrow(FundaUsageError);
      expect(() => docPath('tickets', bad)).toThrow(FundaUsageError);
      expect(() => checkCollection(bad)).toThrow(FundaUsageError);
      expect(() => checkId(bad)).toThrow(FundaUsageError);
    }
    expect(docPath('tickets', '\ud83d\ude00')).toBe('/tickets/%F0%9F%98%80');
  });

  it('refuses an id that is not a string', () => {
    expect(() => docPath('tickets', 42 as never)).toThrow(FundaUsageError);
  });
});

describe('assertSamePath', () => {
  it('passes a path the URL parser leaves alone', () => {
    expect(() => assertSamePath(BASE, '/tickets/t1')).not.toThrow();
  });

  it('refuses a path the URL parser would rewrite (path traversal)', () => {
    for (const path of ['/tickets/..', '/../x', '/tickets/./t1']) {
      expect(() => assertSamePath(BASE, path)).toThrow(FundaUsageError);
    }
  });
});
