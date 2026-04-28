/**
 * Node + jsdom で hubspot-clean.js を検証する（Golden は verify.py と同じ 編集後.txt）
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { JSDOM } from 'jsdom';
import { cleanHubSpotEmailHtml } from './hubspot-clean.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const { window } = new JSDOM('');
globalThis.DOMParser = window.DOMParser;

const before = readFileSync(join(__dirname, '編集前.txt'), 'utf8');
const expected = readFileSync(join(__dirname, '編集後.txt'), 'utf8');

const { html: got, warnings } = cleanHubSpotEmailHtml(before);

function normalizeForCompare(s) {
  return s
    .replace(/\r\n/g, '\n')
    .replace(/>\s+</g, '><')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const nGot = normalizeForCompare(got);
const nExp = normalizeForCompare(expected);

if (nGot === nExp) {
  console.log('verify: OK (jsdom, matches 編集後.txt)');
  if (warnings.length) console.log('warnings:', warnings);
  process.exit(0);
}

console.error('verify: MISMATCH (hubspot-clean.js vs 編集後.txt)');
console.error('warnings:', warnings);
let i = 0;
const max = Math.min(nGot.length, nExp.length);
for (; i < max; i++) {
  if (nGot[i] !== nExp[i]) break;
}
console.error(`first diff at index ${i}`);
console.error('got snippet:', nGot.slice(Math.max(0, i - 60), i + 80));
console.error('exp snippet:', nExp.slice(Math.max(0, i - 60), i + 80));
process.exit(1);
