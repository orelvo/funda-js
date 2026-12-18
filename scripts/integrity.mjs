// Writes dist/integrity.json: the Subresource Integrity value (sha384) of each single-file bundle.
// Plain Node, no packages. Runs right after the build, so the hashes are of the files that get packed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { ESM_BUNDLE, GLOBAL_BUNDLE } from './bundles.mjs';

const dist = new URL('../dist/', import.meta.url);
const integrity = {};
for (const name of [GLOBAL_BUNDLE, ESM_BUNDLE]) {
  integrity[name] = 'sha384-' + createHash('sha384').update(readFileSync(new URL(name, dist))).digest('base64');
}
writeFileSync(new URL('integrity.json', dist), JSON.stringify(integrity, null, 2) + '\n');
