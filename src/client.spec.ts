import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFunda } from './client';
import { FundaUsageError } from './errors';
import { TEST_ANON_KEY, TEST_SVC_KEY } from './testing/keys';
import { leaks } from './testing/leaks';

const url = 'https://funda.example';
const TAIL = TEST_SVC_KEY.slice('fk_svc_test_'.length);

function usageError(run: () => unknown): FundaUsageError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FundaUsageError);
    return error as FundaUsageError;
  }
  throw new Error('expected a FundaUsageError');
}

function expectNoKey(error: Error, key: string): void {
  for (const text of [error.message, String(error), error.stack ?? '']) expect(leaks(text, key)).toBe(false);
}

describe('createFunda', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('createFunda() without arguments is not available yet', () => {
    // @ts-expect-error the signature takes one argument
    expect(usageError(() => createFunda()).message).toContain('not available in this version');
    expect(usageError(() => createFunda({} as never)).message).toContain('not available in this version');
  });

  it('a missing url or key is named', () => {
    const noKey = usageError(() => createFunda({ url } as never));
    expect(noKey.message).toContain('key');
    expect(noKey.message).not.toContain('not available in this version');
    const noUrl = usageError(() => createFunda({ key: TEST_ANON_KEY } as never));
    expect(noUrl.message).toContain('url');
    expect(noUrl.message).not.toContain('not available in this version');
  });

  it('a malformed key is refused without printing it', () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const half = TEST_SVC_KEY.length / 2;
    const malformed = [
      TEST_SVC_KEY + '\n' + 'x',
      TEST_SVC_KEY.slice(0, half) + '\u0000' + TEST_SVC_KEY.slice(half),
      TEST_SVC_KEY.slice(0, half) + ' ' + TEST_SVC_KEY.slice(half),
      TEST_SVC_KEY.slice(0, half) + '\t' + TEST_SVC_KEY.slice(half),
      ' ' + TEST_SVC_KEY + ' ',
      TEST_SVC_KEY.slice(0, half) + '鑰' + TEST_SVC_KEY.slice(half),
    ];
    for (const key of malformed) {
      const error = usageError(() => createFunda({ url, key }));
      expectNoKey(error, TEST_SVC_KEY);
      expectNoKey(error, key);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('root and preferMember are not available yet', () => {
    const root = usageError(() => createFunda({ url, key: TEST_ANON_KEY, root: '/x/' } as never));
    expect(root.message).toContain('not available in this version');
    expect(root.message).toContain('root');
    const prefer = usageError(() => createFunda({ url, key: TEST_ANON_KEY, preferMember: true } as never));
    expect(prefer.message).toContain('not available in this version');
    expect(prefer.message).toContain('preferMember');
  });

  it('accepts any key outside a browser', () => {
    expect(() => createFunda({ url, key: TEST_SVC_KEY })).not.toThrow();
  });

  it('a browser only takes an anon key', () => {
    vi.stubGlobal('document', {});
    for (const key of [TEST_SVC_KEY, 'fk_con_test_' + TAIL, 'fk_org_test_' + TAIL, 'whatever']) {
      usageError(() => createFunda({ url, key }));
    }
    expect(() => createFunda({ url, key: TEST_ANON_KEY })).not.toThrow();
  });

  it('a worker counts as a browser', () => {
    vi.stubGlobal('WorkerGlobalScope', class {});
    usageError(() => createFunda({ url, key: TEST_SVC_KEY }));
  });

  it('the refusal does not print the key', () => {
    vi.stubGlobal('document', {});
    expectNoKey(usageError(() => createFunda({ url, key: TEST_SVC_KEY })), TEST_SVC_KEY);
    vi.unstubAllGlobals();
    vi.stubGlobal('WorkerGlobalScope', class {});
    expectNoKey(usageError(() => createFunda({ url, key: TEST_SVC_KEY })), TEST_SVC_KEY);
  });

  it('url and key are checked', () => {
    usageError(() => createFunda({ url, key: '' }));
    usageError(() => createFunda({ url, key: 42 as never }));
    usageError(() => createFunda({ url: 'funda.example', key: TEST_ANON_KEY }));
  });

  it('collection() checks the name', () => {
    const funda = createFunda({ url, key: TEST_ANON_KEY });
    usageError(() => funda.collection(''));
    usageError(() => funda.collection('batch'));
    usageError(() => funda.collection('..'));
    usageError(() => funda.collection('bad\ud800name'));
    usageError(() => funda.collection(42 as never));
  });

  it('a runtime without fetch is refused at once', () => {
    for (const missing of [undefined, 'not a function']) {
      vi.stubGlobal('fetch', missing);
      const error = usageError(() => createFunda({ url, key: TEST_ANON_KEY }));
      expect(error.message).toContain('fetch');
      expectNoKey(error, TEST_ANON_KEY);
    }
  });

  it('warnTypeMismatch must be a boolean', () => {
    usageError(() => createFunda({ url, key: TEST_ANON_KEY, warnTypeMismatch: 'yes' as never }));
    expect(() => createFunda({ url, key: TEST_ANON_KEY, warnTypeMismatch: false })).not.toThrow();
    expect(() => createFunda({ url, key: TEST_ANON_KEY, warnTypeMismatch: true })).not.toThrow();
  });

  it('createFunda sends nothing', () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    createFunda({ url, key: TEST_ANON_KEY }).collection('tickets');
    expect(spy).not.toHaveBeenCalled();
  });
});
