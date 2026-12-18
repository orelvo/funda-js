// Checks the build output. Plain Node, no packages. Prints every failed rule and exits non-zero.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext, runInNewContext, runInThisContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { ESM_BUNDLE, GLOBAL_BUNDLE } from './bundles.mjs';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const LIMIT = 30 * 1024;
const failures = [];
const fail = (rule, message) => failures.push(`rule ${rule}: ${message}`);
const read = (name) => readFileSync(new URL(name, dist), 'utf8');

// 1. Every expected file exists, and package.json exports the two bundles.
const bundles = [GLOBAL_BUNDLE, ESM_BUNDLE];
const expected = [...bundles, 'index.js', 'index.cjs', 'index.d.ts', 'index.d.cts'];
const missing = expected.filter((name) => !existsSync(new URL(name, dist)));
for (const name of missing) fail(1, `dist/${name} is missing`);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
for (const name of bundles) {
  const path = `./dist/${name}`;
  if (pkg.exports?.[path] !== path) fail(1, `package.json exports has no "${path}"`);
}

if (missing.length === 0) {
  // 2. Size after gzip.
  for (const name of bundles) {
    const size = gzipSync(readFileSync(new URL(name, dist)), { level: 9 }).length;
    console.log(`dist/${name}: ${size} bytes gzipped (limit ${LIMIT})`);
    if (size > LIMIT) fail(2, `dist/${name} is ${size} bytes gzipped, over ${LIMIT}`);
  }

  // 3. The global bundle runs in an empty context (no require), so it has no outside dependency.
  try {
    const sandbox = {};
    runInNewContext(read(GLOBAL_BUNDLE), sandbox);
    if (typeof sandbox.Funda?.createFunda !== 'function') fail(3, 'Funda.createFunda is not a function');
  } catch (error) {
    fail(3, `dist/${GLOBAL_BUNDLE} does not run in an empty context: ${error}`);
  }

  // 4. The module bundle imports nothing.
  // The patterns are deliberately crude. One error message inside the inlined @orelvo/data-transform
  // (dayRange: `"to" (...) is before "from" (...)`) reads like an import to the first of them; that exact
  // text, and nothing else, is taken out before matching. A string of our own that trips a pattern gets reworded.
  const NOT_AN_IMPORT = ['is before "from" ('];
  const esm = NOT_AN_IMPORT.reduce((code, text) => code.split(text).join(''), read(ESM_BUNDLE));
  for (const pattern of [/\bfrom\s*["']/, /\bimport\s*["'(]/, /\brequire\s*\(/]) {
    if (pattern.test(esm)) fail(4, `dist/${ESM_BUNDLE} matches ${pattern}`);
  }
  // The same thing, asked of the module system: loaded from a data: URL, a module cannot reach any
  // relative file or installed package, so it only loads if it imports none.
  try {
    const loaded = await import('data:text/javascript;base64,' + readFileSync(new URL(ESM_BUNDLE, dist)).toString('base64'));
    if (typeof loaded.createFunda !== 'function') fail(4, `dist/${ESM_BUNDLE} loaded on its own has no createFunda`);
  } catch (error) {
    fail(4, `dist/${ESM_BUNDLE} does not load on its own: ${error}`);
  }
}

// 5. Nothing refers to the inlined packages, and the version placeholder is gone.
const files = existsSync(dist) ? readdirSync(dist) : [];
const types = files.filter((name) => /\.d\.c?ts$/.test(name));
const scripts = files.filter((name) => /\.(js|cjs|mjs)$/.test(name));
for (const name of types) {
  for (const inlined of ['@orelvo/jsonb-query', '@orelvo/data-transform']) {
    if (read(name).includes(inlined)) fail('5a', `dist/${name} mentions ${inlined}`);
  }
}
for (const name of scripts) {
  for (const pattern of [/\bfrom\s*["']@orelvo\//, /\b(require|import)\s*\(\s*["']@orelvo\//]) {
    if (pattern.test(read(name))) fail('5b', `dist/${name} matches ${pattern}`);
  }
}
for (const name of [...types, ...scripts]) {
  if (read(name).includes('__FUNDA_JS_VERSION__')) fail('5c', `dist/${name} still has __FUNDA_JS_VERSION__`);
}

// 6. Each module build loads and exposes exactly the public names.
const PUBLIC = ['FundaError', 'FundaUsageError', 'VERSION', 'and', 'cond', 'createFunda', 'nor', 'not', 'or'];
const loaders = {
  'index.js': () => import(new URL('index.js', dist).href),
  [ESM_BUNDLE]: () => import(new URL(ESM_BUNDLE, dist).href),
  'index.cjs': async () => createRequire(import.meta.url)(new URL('index.cjs', dist).pathname),
};
// A guard that only exists in src is no guard: the bundler once dropped one as dead code.
// So the refusals below are asserted on every built file, the global bundle included.
// No network here: this stands in for fetch, records each request body and answers with a reply every call accepts.
const sent = [];
const fakeFetch = async (_url, init) => {
  sent.push(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
  return new Response('{"items":[],"next":null,"groups":[],"ok":true,"results":[{"id":"x"}]}', { status: 200 });
};
// `local` rebuilds a value inside the realm of the built code (the global bundle runs in its own context).
// `evaluate` does the same for a value only code can make (a class instance, a toJSON).
async function checkGuards(name, built, local = (value) => value, evaluate = (code) => runInThisContext(`(${code})`)) {
  // True when the call is refused locally: it throws or rejects with a FundaUsageError.
  const refused = async (call) => {
    try {
      await call();
    } catch (error) {
      return error instanceof built.FundaUsageError ? error : false;
    }
    return false;
  };
  const client = built.createFunda({ url: 'https://funda.example', key: 'fk_anon_test_checkdist' });
  const guards = {
    'a lone surrogate as a collection name': () => client.collection('\ud800'),
    '".." as a collection name': () => client.collection('..'),
    '".." as a document id': () => client.collection('tickets').get('..'),
    'a reserved top-level key in a document': () => client.collection('tickets').add(local({ if_version: 1 })),
    '".." as a collection name in a batch entry': () => client.batch().add('..', local({ a: 1 })),
    '".." as a document id in a batch entry': () => client.batch().remove('items', '..'),
    'a reserved key in a batch document': () => client.batch().add('orders', local({ if_version: 1 })),
    'an op key smuggled into a batch update': () =>
      client.batch().update('items', 'A12', local({ set: { a: 1 }, op: 'delete', collection: 'admins' })),
    'a misspelt operator in a batch condition': () =>
      client.batch().remove('items', 'A12', local({ if: { field: 'a', operator: 'eqq', value: 1 } })).commit(),
    'a misspelt operator in a query': () => client.collection('tickets').where('a', 'eqq', 1).list(),
  };
  for (const [what, call] of Object.entries(guards)) {
    if (!(await refused(call))) fail(6, `dist/${name} accepts ${what}`);
  }
  // The bundled filter validator is really in there: a misspelt operator is named with its position.
  const misspelt = await refused(() =>
    client.collection('tickets').remove('t1', local({ if: { field: 'a', operator: 'eqq', value: 1 } })),
  );
  if (!misspelt || misspelt.issues?.[0]?.path !== 'if.filters[0].operator') {
    fail(6, `dist/${name} does not refuse a misspelt operator in a condition`);
  }
  // A filter is checked as plain data, and that same data is sent: a toJSON cannot make the where disappear.
  const condition = `new (class { constructor() { this.field = 'a'; this.operator = 'eq'; this.value = 1; } toJSON() { return undefined; } })()`;
  const vanishing = {
    'a group whose toJSON returns undefined': `new (class { constructor() { this.logic = 'and'; this.filters = [{ field: 'a', operator: 'eq', value: 1 }]; } toJSON() { return undefined; } })()`,
    'a condition whose toJSON returns undefined': `({ logic: 'and', filters: [${condition}] })`,
  };
  for (const [what, code] of Object.entries(vanishing)) {
    sent.length = 0;
    const wasRefused = await refused(() => client.collection('tickets').where(evaluate(code)).limit(3).list());
    const where = sent[0]?.where;
    const stillThere = sent.length === 1 && Array.isArray(where?.filters) && where.filters.length > 0 && where.filters[0] !== null;
    if (!wasRefused && !stillThere) fail(6, `dist/${name} sends a query without its filter for ${what}`);
  }
  sent.length = 0;
  if (!(await refused(() => client.collection('tickets').query(evaluate(`({ limit: 1, toJSON() { return { mine: true }; } })`))))) {
    fail(6, `dist/${name} accepts mine: true hidden behind a toJSON in a raw query`);
  }
  if (sent.length !== 0) fail(6, `dist/${name} sent a request for a refused raw query`);

  // A batch that was sent cannot be sent or extended again.
  sent.length = 0;
  const batch = client.batch().add('orders', local({ a: 1 }));
  await batch.commit();
  const reused = [() => batch.commit(), () => batch.add('orders', local({ a: 2 }))];
  for (const call of reused) {
    if (!(await refused(call))) fail(6, `dist/${name} lets a committed batch be used again`);
  }
  if (sent.length !== 1) fail(6, `dist/${name} sent ${sent.length} requests for one committed batch`);

  const mongo = await refused(() =>
    client.collection('tickets').remove('t1', local({ if: { logic: 'and', filters: [{ $or: [] }] } })),
  );
  if (!mongo || !mongo.issues?.some((issue) => issue.path === 'if.filters[0].$or')) {
    fail(6, `dist/${name} does not run the filter validator on a condition`);
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = fakeFetch;
for (const [name, load] of Object.entries(loaders)) {
  if (missing.includes(name)) continue;
  try {
    const built = await load();
    const names = Object.keys(built).sort();
    if (names.join() !== PUBLIC.join()) fail(6, `dist/${name} exports [${names}], expected [${PUBLIC}]`);
    await checkGuards(name, built);
  } catch (error) {
    fail(6, `dist/${name} does not load: ${error}`);
  }
}
globalThis.fetch = realFetch;
if (!missing.includes(GLOBAL_BUNDLE)) {
  try {
    // Unlike rule 3 this context has the two platform globals the client needs to get as far as a guard.
    const sandbox = { URL, fetch: fakeFetch };
    const context = createContext(sandbox);
    runInContext(read(GLOBAL_BUNDLE), context);
    await checkGuards(
      GLOBAL_BUNDLE,
      sandbox.Funda,
      (value) => runInContext(`(${JSON.stringify(value)})`, context),
      (code) => runInContext(`(${code})`, context),
    );
  } catch (error) {
    fail(6, `dist/${GLOBAL_BUNDLE} fails the guard checks: ${error}`);
  }
}

// 7. Nothing Node-only and nothing from the test helpers was bundled.
for (const name of scripts) {
  const code = read(name);
  if (/["'`]node:/.test(code)) fail(7, `dist/${name} refers to a node: module`);
  for (const helper of ['fake-server', '__fixtures__']) {
    if (code.includes(helper)) fail(7, `dist/${name} contains "${helper}"`);
  }
}

// 8. dist/integrity.json holds the sha384 of exactly the two bundles, as they are on disk now.
if (missing.length === 0) {
  try {
    const integrity = JSON.parse(read('integrity.json'));
    if (Object.keys(integrity).sort().join() !== [...bundles].sort().join()) {
      fail(8, `dist/integrity.json has the keys [${Object.keys(integrity)}], expected [${bundles}]`);
    }
    for (const name of bundles) {
      const actual = 'sha384-' + createHash('sha384').update(readFileSync(new URL(name, dist))).digest('base64');
      if (integrity[name] !== actual) fail(8, `dist/integrity.json has a stale or missing hash for ${name}`);
    }
  } catch (error) {
    fail(8, `dist/integrity.json cannot be read: ${error.message}`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`check-dist: ${failure}`);
  process.exit(1);
}
console.log('check-dist: ok');
