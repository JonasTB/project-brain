import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkGit, checkGh, block } from './gitpolicy.ts';
const tool = process.argv[2] as 'git' | 'gh';
const argv = process.argv.slice(3);
const shimDir = path.dirname(process.argv[1]).replace(/src$/, 'bin');
const real = (process.env.PATH || '').split(':').filter((d) => path.resolve(d) !== path.resolve(shimDir)).map((d) => path.join(d, tool)).find((p) => fs.existsSync(p)) || (tool === 'git' ? '/usr/bin/git' : '');
let args = argv;
if (tool === 'git') { const r = checkGit(argv); if (!r.ok) block('git', argv, r.why!); args = r.argv!; }
else { const r = checkGh(argv); if (!r.ok) block('gh', argv, r.why!); }
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^GIT_(EXTERNAL_DIFF|PAGER|SSH|ASKPASS|EXEC_PATH|CONFIG.*)$/.test(k)) delete env[k];
process.exit(spawnSync(real, args, { stdio: 'inherit', env }).status ?? 1);
