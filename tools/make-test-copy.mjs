// Builds a DISPOSABLE test copy: operational artifact + test suite (from the pilot base copy) + failure injector swapped into the seam.
// Usage: node make-test-copy.mjs <operational-dir> <base-dir> <dest-dir>   (dest must not exist; place it under a temp directory)
import * as fs from 'node:fs'; import * as path from 'node:path'; import { fileURLToPath } from 'node:url';
const [op, base, dest] = process.argv.slice(2); const here = path.dirname(fileURLToPath(import.meta.url));
if (!op || !base || !dest) { console.error('usage: make-test-copy.mjs <operational> <base> <dest>'); process.exit(2); }
if (fs.existsSync(dest)) { console.error('dest exists'); process.exit(2); }
fs.cpSync(op, dest, { recursive: true }); fs.cpSync(path.join(base, 'test'), path.join(dest, 'test'), { recursive: true });
const f = path.join(dest, 'src/coord.ts'); const s = fs.readFileSync(f, 'utf8'); const re = /\/\/ BEGIN-SEAM[\s\S]*?\/\/ END-SEAM\n/;
if (!re.test(s)) { console.error('seam not found'); process.exit(1); }
fs.writeFileSync(f, s.replace(re, () => fs.readFileSync(path.join(here, 'seam-test-impl.txt'), 'utf8')));
fs.writeFileSync(path.join(dest, 'TEST-COPY-DO-NOT-SHIP'), 'disposable copy with failure injection enabled\n');
for (const d of fs.readdirSync(dest, { recursive: true })) { if (String(d).endsWith('.claude')) fs.rmSync(path.join(dest, String(d)), { recursive: true, force: true }); }
console.log('test copy ready:', dest);
