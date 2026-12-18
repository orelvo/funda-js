// Checks the build output. Plain Node, no packages. Prints every failed rule and exits non-zero.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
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
  const esm = read(ESM_BUNDLE);
  for (const pattern of [/\bfrom\s*["']/, /\bimport\s*["'(]/, /\brequire\s*\(/]) {
    if (pattern.test(esm)) fail(4, `dist/${ESM_BUNDLE} matches ${pattern}`);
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
const PUBLIC = ['FundaError', 'FundaUsageError', 'VERSION', 'createFunda'];
const loaders = {
  'index.js': () => import(new URL('index.js', dist).href),
  [ESM_BUNDLE]: () => import(new URL(ESM_BUNDLE, dist).href),
  'index.cjs': async () => createRequire(import.meta.url)(new URL('index.cjs', dist).pathname),
};
for (const [name, load] of Object.entries(loaders)) {
  if (missing.includes(name)) continue;
  try {
    const built = await load();
    const names = Object.keys(built).sort();
    if (names.join() !== PUBLIC.join()) fail(6, `dist/${name} exports [${names}], expected [${PUBLIC}]`);
    // A guard that only exists in src is no guard: the bundler once dropped this one as dead code.
    const refused = (call) => {
      try {
        call();
      } catch (error) {
        return error instanceof built.FundaUsageError;
      }
      return false;
    };
    const client = built.createFunda({ url: 'https://funda.example', key: 'fk_anon_test_checkdist' });
    if (!refused(() => client.collection('\ud800'))) fail(6, `dist/${name} accepts a lone surrogate as a collection name`);
    if (!refused(() => client.collection('..'))) fail(6, `dist/${name} accepts ".." as a collection name`);
  } catch (error) {
    fail(6, `dist/${name} does not load: ${error}`);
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

if (failures.length > 0) {
  for (const failure of failures) console.error(`check-dist: ${failure}`);
  process.exit(1);
}
console.log('check-dist: ok');
