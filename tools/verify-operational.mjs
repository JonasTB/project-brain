// Static gate for the operational / distribution artifact. Exit 1 on any violation.
// Scans EVERY entry: types via lstat (no links or special files), and EVERY byte of EVERY file (no extension or directory filter).
// Also checks the package identity: package.json version + build id of src/*.ts must equal the identity EXPECTED by the operator
// (taken from the release record, never from the artifact under test), and src/mcp.ts must report the same version.
// Usage: node verify-operational.mjs <operational-dir> --expect <version+build>   (for example 0.1.1+2788fe4c8a53)
import * as fs from 'node:fs'; import * as path from 'node:path'; import * as crypto from 'node:crypto';
const EXPECT = process.argv[3] === '--expect' ? process.argv[4] : undefined;
if (!process.argv[2] || !/^\d+\.\d+\.\d+\+[0-9a-f]{12}$/.test(EXPECT ?? '')) { console.error('usage: node verify-operational.mjs <operational-dir> --expect <version+build>'); process.exit(2); }
const dir = path.resolve(process.argv[2]); const bad = []; const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, e.name); const st = fs.lstatSync(p); const r = path.relative(dir, p);
  if (st.isSymbolicLink()) bad.push('symbolic link: ' + r); else if (st.isDirectory()) walk(p); else if (st.isFile()) files.push(p); else bad.push('unexpected file type: ' + r); } };
walk(dir);
const SWITCH = /BRAIN_TEST_FAULT|__brainFault|SIMTTY_|BEGIN-SEAM[\s\S]*process\.env/;
for (const f of files) {
  const r = path.relative(dir, f);
  if (/^test\//.test(r) || /sim-tty|faults?\.mjs|TEST-COPY/.test(r) || /probe-canary/.test(r)) bad.push('test/support file shipped: ' + r);
  if (SWITCH.test(fs.readFileSync(f).toString('latin1'))) bad.push('injection switch referenced in ' + r);
}
const coord = fs.readFileSync(path.join(dir, 'src/coord.ts'), 'utf8');
if (!/export function fault\(_point: string\): void \{ \/\* inert \*\/ \}/.test(coord)) bad.push('fault() is not the inert function');
const a = coord.indexOf('BEGIN-SEAM'), b = coord.indexOf('END-SEAM'); if (a < 0 || b < a) bad.push('seam markers missing'); else if (/process\.env/.test(coord.slice(a, b))) bad.push('seam reads the environment');
const h = crypto.createHash('sha256'); for (const f of fs.readdirSync(path.join(dir, 'src')).filter((x) => x.endsWith('.ts')).sort()) h.update(f).update(fs.readFileSync(path.join(dir, 'src', f)));
const build = h.digest('hex').slice(0, 12); let version = null; try { version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch { bad.push('package.json unreadable'); }
const reported = /version: '([^']+)\+' \+ LOADED_BUILD/.exec(fs.readFileSync(path.join(dir, 'src/mcp.ts'), 'utf8'))?.[1] ?? null;
if (reported !== version) bad.push(`src/mcp.ts reports version ${reported}, package.json says ${version}`);
const identity = `${version}+${build}`; if (identity !== EXPECT) bad.push(`identity ${identity} differs from the expected ${EXPECT}`);
console.log(JSON.stringify({ files: files.length, scanned_bytes: files.reduce((n, f) => n + fs.statSync(f).size, 0), identity, expected: EXPECT, violations: bad }, null, 1)); process.exit(bad.length ? 1 : 0);
