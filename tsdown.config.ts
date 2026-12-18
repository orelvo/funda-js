import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const define = { __FUNDA_JS_VERSION__: JSON.stringify(pkg.version) };
const base = { target: 'es2023', platform: 'neutral', define, noExternal: [/^@orelvo\//] } as const;

// tsdown cleans once for all configs, before any of them writes, so only the first one asks for it.
// The bundle file names are also listed in scripts/bundles.mjs.
export default defineConfig([
  { ...base, entry: ['src/index.ts'], format: ['esm', 'cjs'], sourcemap: true, clean: true, dts: true },
  {
    ...base,
    entry: { funda: 'src/index.ts' },
    format: 'esm',
    minify: true,
    dts: false,
    clean: false,
    outExtensions: () => ({ js: '.mjs' }),
  },
  {
    ...base,
    entry: { 'funda.global': 'src/index.ts' },
    format: 'iife',
    globalName: 'Funda',
    minify: true,
    dts: false,
    clean: false,
    // tsdown appends ".iife" to the entry name for this format; name the file outright instead.
    outputOptions: { entryFileNames: 'funda.global.js' },
  },
]);
