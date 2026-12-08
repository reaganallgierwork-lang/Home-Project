/* The build number lives in js/version.js; sw.js's CACHE must match it, or
   the resume-time update check (boot.js) would reload forever or never. */
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};
const { BUILD, BUILD_NUMBER } = await import('../js/version.js');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const cache = (sw.match(/const CACHE = '([^']+)'/) || [])[1];
console.log('\nBuild number');
ok('sw.js CACHE equals version.js BUILD', cache === BUILD, `${cache} vs ${BUILD}`);
ok('the build number parses', Number.isInteger(BUILD_NUMBER) && BUILD_NUMBER > 0);
ok('version.js is in the offline file list', sw.includes("'./js/version.js'"));
ok('the footer reads the shared number, not a hard-coded one', /build \$\{BUILD_NUMBER\}/.test(readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8')));
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
