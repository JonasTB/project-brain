// Onboarding tests (install.sh, tools/onboarding). Every test runs in a throwaway HOME under the OS temp dir; nothing touches the real home.
// Real `claude` and `codex` binaries are used only for configuration commands (no credentials, no sessions); tests that need them skip when absent.
// Run: node --test test/onboarding.test.mjs   (Node 24.4.1)
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const which = (n) => { const r = spawnSync('/usr/bin/which', [n], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
const NODE = process.execPath, CLAUDE = which('claude'), CODEX = which('codex');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const mk = (p) => fs.mkdirSync(p, { recursive: true });

function sandbox(extraPath = []) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-onb-')));
  const dirs = [...extraPath, path.dirname(NODE), ...(CLAUDE ? [path.dirname(CLAUDE)] : []), ...(CODEX ? [path.dirname(CODEX)] : []), '/usr/bin', '/bin'];
  const env = { HOME: home, PATH: [...new Set(dirs)].join(':'), SHELL: '/bin/zsh', TMPDIR: os.tmpdir(), NO_COLOR: '1', LANG: 'en_US.UTF-8' };
  const pb = path.join(home, '.local/share/project-brain');
  return { home, env, pb, bin: path.join(pb, 'bin') };
}
const run = (cmd, args, { env, cwd, input } = {}) => spawnSync(cmd, args, { env, cwd, input, encoding: 'utf8', timeout: 120000 });
const install = (sb, args = ['--yes', '--no-color'], src = ROOT) => run('/bin/sh', [path.join(src, 'install.sh'), ...args], { env: sb.env, cwd: sb.home });
const project = (sb, name) => { const d = path.join(sb.home, 'work', name); mk(d); run('/usr/bin/git', ['init', '-q'], { cwd: d, env: sb.env }); return fs.realpathSync(d); };
const brain = (sb, args, cwd, extraEnv = {}) => run(path.join(sb.bin, 'brain'), args, { env: { ...sb.env, ...extraEnv }, cwd });
const claudeJson = (sb) => JSON.parse(fs.readFileSync(path.join(sb.home, '.claude.json'), 'utf8'));
const copyTree = (to) => { run('/bin/cp', ['-R', ROOT, to]); return to; };

describe('installer', () => {
  test('clean install: verified, read-only, commands present, shell untouched without consent', () => {
    const sb = sandbox(); const r = install(sb);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Static gate passed/);
    const rt = path.join(sb.pb, 'runtime-0.1.1');
    assert.equal(fs.statSync(rt).mode & 0o222, 0, 'runtime directory is read-only');
    const manifest = fs.readFileSync(path.join(ROOT, 'tools/onboarding/operational-0.1.1.sha256'), 'utf8').trim().split('\n');
    assert.equal(manifest.length, 26);
    for (const l of manifest) { const [h, ...rel] = l.split('  '); assert.equal(sha(path.join(rt, rel.join('  '))), h); }
    for (const c of ['brain', 'project-brain']) assert.ok(fs.existsSync(path.join(sb.bin, c)));
    assert.ok(!fs.existsSync(path.join(sb.home, '.zshrc')), 'no shell file created without consent');
  });
  test('second run with everything present reuses the verified install and keeps files byte-identical', () => {
    const sb = sandbox(); install(sb);
    const before = ['onboarding.conf', 'bin/brain', 'onboarding/pb_init.py'].map((f) => sha(path.join(sb.pb, f)));
    const r = install(sb);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already installed and verified/);
    assert.deepEqual(['onboarding.conf', 'bin/brain', 'onboarding/pb_init.py'].map((f) => sha(path.join(sb.pb, f))), before);
  });
  test('divergent source file: stops before installing anything', () => {
    const sb = sandbox(); const copy = copyTree(path.join(sb.home, 'src'));
    fs.chmodSync(path.join(copy, 'src/lib.ts'), 0o644); fs.appendFileSync(path.join(copy, 'src/lib.ts'), '\n// tampered\n');
    const r = install(sb, ['--yes', '--no-color'], copy);
    assert.equal(r.status, 1); assert.match(r.stderr, /does not match the manifest/);
    assert.ok(!fs.existsSync(path.join(sb.pb, 'runtime-0.1.1')));
  });
  test('divergent bundled manifest: stops', () => {
    const sb = sandbox(); const copy = copyTree(path.join(sb.home, 'src'));
    const m = path.join(copy, 'tools/onboarding/operational-0.1.1.sha256'); fs.chmodSync(m, 0o644); fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replace(/^./, (c) => (c === '0' ? '1' : '0')));
    const r = install(sb, ['--yes', '--no-color'], copy);
    assert.equal(r.status, 1); assert.match(r.stderr, /manifest does not match/);
    assert.ok(!fs.existsSync(path.join(sb.pb, 'runtime-0.1.1')));
  });
  test('existing destination that is not a clean Stable is left untouched', () => {
    const sb = sandbox(); const dest = path.join(sb.pb, 'runtime-0.1.1'); mk(dest); fs.writeFileSync(path.join(dest, 'mine.txt'), 'keep');
    const r = install(sb);
    assert.equal(r.status, 1); assert.match(r.stderr, /left untouched/);
    assert.equal(fs.readFileSync(path.join(dest, 'mine.txt'), 'utf8'), 'keep');
  });
  test('bad or unreachable --ref stops safely; a real commit without the installer is rejected', () => {
    const sb = sandbox();
    let r = run('/bin/sh', [path.join(ROOT, 'install.sh'), '--ref', 'abc', '--yes'], { env: sb.env, cwd: sb.home });
    assert.equal(r.status, 2);
    r = run('/bin/sh', [path.join(ROOT, 'install.sh'), '--ref', 'a'.repeat(40), '--repo', '/nonexistent/repo.git', '--yes'], { env: sb.env, cwd: sb.home });
    assert.equal(r.status, 1); assert.match(r.stderr, /could not fetch/);
    const ref = process.env.PB_TEST_REPO;   // optional: path of a local clone that has a commit WITHOUT the installer (for example the pre-onboarding base)
    if (ref && fs.existsSync(ref)) {
      const sha40 = run('/usr/bin/git', ['-C', ref, 'rev-parse', process.env.PB_TEST_REF || 'HEAD~0'], { env: sb.env }).stdout.trim();
      if (/^[0-9a-f]{40}$/.test(sha40)) {
        r = run('/bin/sh', [path.join(ROOT, 'install.sh'), '--ref', sha40, '--repo', ref, '--yes'], { env: sb.env, cwd: sb.home });
        assert.equal(r.status, 1); assert.match(r.stderr, /does not contain the onboarding installer/);
        assert.ok(!fs.existsSync(path.join(sb.pb, 'runtime-0.1.1')));
      }
    }
  });
});

describe('PATH and foreign `brain`', () => {
  const foreign = (sb) => { const d = path.join(sb.home, 'foreign'); mk(d); fs.writeFileSync(path.join(d, 'brain'), '#!/bin/sh\necho FOREIGN\n', { mode: 0o755 }); return d; };
  const resolve = (sb, rc, pathDirs) => run('/bin/zsh', ['-fc', `export PATH="${pathDirs}:/usr/bin:/bin"; . "${rc}"; command -v brain`], { env: sb.env }).stdout.trim();
  test('conflict without consent: PATH and rc untouched, user is told', () => {
    const sb = sandbox(); const fd = foreign(sb); sb.env.PATH = fd + ':' + sb.env.PATH; fs.writeFileSync(path.join(sb.home, '.zshrc'), '# mine\n');
    const r = install(sb);
    assert.equal(r.status, 0); assert.match(r.stdout, /Another `brain` command exists/);
    assert.equal(fs.readFileSync(path.join(sb.home, '.zshrc'), 'utf8'), '# mine\n');
    assert.match(r.stdout, /project-brain init/);
  });
  test('append mode keeps the foreign command first, with a private backup and an exact rollback block', () => {
    const sb = sandbox(); const fd = foreign(sb); const rc = path.join(sb.home, '.zshrc'); fs.writeFileSync(rc, '# mine\nalias ll="ls -l"\n');
    const r = install(sb, ['--yes', '--no-color', '--path', 'append']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(resolve(sb, rc, fd), path.join(fd, 'brain'));
    assert.ok(fs.readFileSync(rc, 'utf8').startsWith('# mine\nalias ll="ls -l"\n'));
    const bdir = path.join(sb.pb, 'backups'); const b = fs.readdirSync(bdir)[0]; const files = fs.readdirSync(path.join(bdir, b));
    assert.ok(files.some((f) => f.endsWith('__.zshrc')) && (fs.statSync(path.join(bdir, b)).mode & 0o777) === 0o700);
    const again = install(sb, ['--yes', '--no-color', '--path', 'append']);
    assert.equal((fs.readFileSync(rc, 'utf8').match(/>>> project-brain >>>/g) || []).length, 1, 'rerun does not duplicate the block');
    assert.match(again.stdout, /already has the Project Brain block/);
  });
  test('prepend mode (explicit) makes ours win', () => {
    const sb = sandbox(); const fd = foreign(sb); const rc = path.join(sb.home, '.zshrc');
    assert.equal(install(sb, ['--yes', '--no-color', '--path', 'prepend']).status, 0);
    assert.equal(resolve(sb, rc, fd), path.join(sb.bin, 'brain'));
  });
  test('alias in shell startup files is detected and reported', () => {
    const sb = sandbox(); fs.writeFileSync(path.join(sb.home, '.zshrc'), 'alias brain="echo other"\n');
    const r = install(sb); assert.match(r.stdout, /alias or function named `brain` is defined in: .zshrc/);
  });
  test('a non-ours file at the target command path is never overwritten', () => {
    const sb = sandbox(); mk(sb.bin); fs.writeFileSync(path.join(sb.bin, 'brain'), '#!/bin/sh\necho THEIRS\n', { mode: 0o755 });
    const r = install(sb); assert.equal(r.status, 0); assert.match(r.stdout, /is not ours; left untouched/);
    assert.match(fs.readFileSync(path.join(sb.bin, 'brain'), 'utf8'), /THEIRS/); assert.ok(fs.existsSync(path.join(sb.bin, 'project-brain')));
  });
  test('unreadable shell startup file: clear message, file untouched, no traceback, PATH not changed', () => {
    const sb = sandbox(); const rc = path.join(sb.home, '.zshrc'); const bytes = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]); fs.writeFileSync(rc, bytes);
    const r = install(sb, ['--yes', '--no-color', '--path', 'prepend']);
    assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stdout + r.stderr, /Traceback/);
    assert.match(r.stdout, /Could not read ~\/\.zshrc .*left untouched and PATH was not changed/);
    assert.match(r.stdout, /project-brain/); assert.ok(fs.readFileSync(rc).equals(bytes), 'file preserved byte for byte');
    if (process.getuid && process.getuid() !== 0) {
      const rc2 = path.join(sb.home, '.zshrc'); fs.writeFileSync(rc2, '# mine\n'); fs.chmodSync(rc2, 0o000);
      const r2 = install(sb, ['--yes', '--no-color', '--path', 'prepend']); fs.chmodSync(rc2, 0o600);
      assert.equal(r2.status, 0, r2.stderr); assert.doesNotMatch(r2.stdout + r2.stderr, /Traceback/); assert.match(r2.stdout, /Could not read ~\/\.zshrc/);
      assert.equal(fs.readFileSync(rc2, 'utf8'), '# mine\n');
    }
  });
  test('unreadable onboarding.conf: installer stops with a clear message, file preserved, rerun recovers', () => {
    const sb = sandbox(); assert.equal(install(sb).status, 0);
    const conf = path.join(sb.pb, 'onboarding.conf'); const bytes = Buffer.from([0x76, 0x3d, 0xff, 0xfe, 0x0a]); fs.writeFileSync(conf, bytes);
    const r = install(sb);
    assert.equal(r.status, 1); assert.doesNotMatch(r.stdout + r.stderr, /Traceback/);
    assert.match(r.stdout + r.stderr, /cannot read the settings file .*onboarding\.conf/); assert.match(r.stdout + r.stderr, /left untouched/);
    assert.ok(fs.readFileSync(conf).equals(bytes), 'file preserved byte for byte');
    fs.unlinkSync(conf); assert.equal(install(sb).status, 0); assert.match(fs.readFileSync(conf, 'utf8'), /^version=/);
  });
  test('brain wrapper and init tolerate an unreadable onboarding.conf without a traceback', () => {
    const sb = sandbox(); assert.equal(install(sb).status, 0); const conf = path.join(sb.pb, 'onboarding.conf'); fs.writeFileSync(conf, Buffer.from([0xff, 0xfe, 0x0a]));
    const r = brain(sb, ['init', '--yes', '--no-color'], project(sb, 'confbad')); assert.doesNotMatch(r.stdout + r.stderr, /Traceback/);
  });
});

describe('brain init', { skip: !CLAUDE && 'claude binary not available' }, () => {
  const ready = () => { const sb = sandbox(); assert.equal(install(sb).status, 0); return sb; };
  test('provisions vault, Claude local entry, Codex project config and instructions; rerun reuses everything', () => {
    const sb = ready(); const p = project(sb, 'My App');
    const r = brain(sb, ['init', '--yes', '--no-color'], p);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const id = 'my-app-' + crypto.createHash('sha1').update(p).digest('hex').slice(0, 6);
    const conf = fs.readFileSync(path.join(sb.pb, 'onboarding.conf'), 'utf8');
    const vroot = /vault_root=(.*)/.exec(conf)[1];
    assert.ok(fs.existsSync(path.join(vroot, id, '00_HOME/INDEX.md')));
    const e = claudeJson(sb).projects[p].mcpServers['project-brain'];
    assert.equal(e.env.BRAIN_PROJECT, id); assert.equal(e.env.BRAIN_ROLE, 'builder'); assert.equal(e.env.BRAIN_REPO, p);
    const toml = fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8');
    assert.match(toml, new RegExp(`BRAIN_PROJECT = "${id}"`)); assert.match(toml, /BRAIN_ROLE = "builder"/);
    for (const f of ['CLAUDE.local.md', 'AGENTS.md']) assert.match(fs.readFileSync(path.join(p, f), 'utf8'), /project-brain:begin v1/);
    assert.match(fs.readFileSync(path.join(p, '.git/info/exclude'), 'utf8'), /\.codex\/config\.toml\nCLAUDE\.local\.md/);
    assert.ok(!fs.existsSync(path.join(sb.home, '.codex/config.toml')), 'no global Codex config written');
    const snap = () => ['CLAUDE.local.md', 'AGENTS.md', '.codex/config.toml', '.git/info/exclude'].map((f) => sha(path.join(p, f)));
    const before = snap(), cj = JSON.stringify(claudeJson(sb).projects[p]);
    const r2 = brain(sb, ['init', '--yes', '--no-color'], p);
    assert.equal(r2.status, 0, r2.stderr); assert.match(r2.stdout, /Vault reused/); assert.match(r2.stdout, /already set for this project/);
    assert.deepEqual(snap(), before); assert.equal(JSON.stringify(claudeJson(sb).projects[p]), cj);
  });
  test('preserves existing JSON/TOML/Markdown, backs them up privately', () => {
    const sb = ready(); const p = project(sb, 'keeper');
    run(CLAUDE, ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', 'other-tool', '--', '/usr/bin/true'], { env: sb.env, cwd: p });
    fs.writeFileSync(path.join(p, 'AGENTS.md'), '# Team rules\nBe nice.\n');
    mk(path.join(p, '.codex')); fs.writeFileSync(path.join(p, '.codex/config.toml'), '[mcp_servers.other]\ncommand = "x"\n');
    const r = brain(sb, ['init', '--yes', '--no-color'], p); assert.equal(r.status, 0, r.stderr);
    assert.ok(claudeJson(sb).mcpServers['other-tool']);
    assert.ok(fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8').startsWith('# Team rules\nBe nice.\n'));
    const t = fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8'); assert.ok(t.startsWith('[mcp_servers.other]\ncommand = "x"\n')); assert.match(t, /\[mcp_servers\.project-brain\]/);
    const bdir = path.join(sb.pb, 'backups'); const b = fs.readdirSync(bdir).find((x) => x.includes('-init-')); const files = fs.readdirSync(path.join(bdir, b));
    for (const needle of ['AGENTS.md', 'config.toml', '.claude.json']) assert.ok(files.some((f) => f.endsWith(needle)), 'backup of ' + needle);
    assert.equal(fs.statSync(path.join(bdir, b)).mode & 0o777, 0o700);
    assert.equal(fs.readFileSync(path.join(bdir, b, files.find((f) => f.endsWith('AGENTS.md'))), 'utf8'), '# Team rules\nBe nice.\n');
  });
  test('conflicting existing entries are reported and left untouched', () => {
    const sb = ready(); const p = project(sb, 'clash');
    mk(path.join(p, '.codex')); const mine = '[mcp_servers.project-brain]\ncommand = "/other/thing"\n'; fs.writeFileSync(path.join(p, '.codex/config.toml'), mine);
    run(CLAUDE, ['mcp', 'add', '--scope', 'local', '--transport', 'stdio', 'project-brain', '--', '/usr/bin/true'], { env: sb.env, cwd: p });
    const r = brain(sb, ['init', '--yes', '--no-color'], p);
    assert.equal(r.status, 1); assert.match(r.stderr, /different `project-brain` entry/g);
    assert.equal(fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8'), mine);
    assert.equal(claudeJson(sb).projects[p].mcpServers['project-brain'].command, '/usr/bin/true');
  });
  test('partial failure is reported and a rerun resumes without redoing finished parts', () => {
    const sb = ready(); const p = project(sb, 'partial');
    fs.writeFileSync(path.join(p, '.codex'), 'a file where a directory must go');
    const r = brain(sb, ['init', '--yes', '--no-color'], p);
    assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /Finished with problems|error/);
    assert.ok(claudeJson(sb).projects[p].mcpServers['project-brain'], 'Claude part finished');
    fs.rmSync(path.join(p, '.codex'));
    const r2 = brain(sb, ['init', '--yes', '--no-color'], p);
    assert.equal(r2.status, 0, r2.stderr + r2.stdout); assert.match(r2.stdout, /Vault reused/); assert.match(r2.stdout, /Claude Code entry `project-brain` already set/);
    assert.ok(fs.existsSync(path.join(p, '.codex/config.toml')));
  });
  test('legacy routing is preserved: init NAME and explicit BRAIN_* are forwarded unchanged', () => {
    const sb = ready(); const vr = path.join(sb.home, 'legacy-vaults'), au = path.join(sb.home, 'legacy-audit'); mk(vr); mk(au);
    const env = { BRAIN_ROLE: 'manager', BRAIN_PROJECT: 'legacy', BRAIN_ROOT: vr, BRAIN_HOME: au };
    const r = brain(sb, ['init', 'legacy'], sb.home, env);
    assert.equal(r.status, 0, r.stderr); assert.ok(fs.existsSync(path.join(vr, 'legacy/00_HOME/INDEX.md')));
    const bare = brain(sb, ['init'], sb.home, env);   // explicit BRAIN_* + no name: the CLI answers, onboarding does not start
    assert.equal(bare.status, 1); assert.match(bare.stderr, /NAME required/); assert.doesNotMatch(bare.stdout, /initialize your project/);
    const noEnv = brain(sb, ['init', 'legacy'], sb.home);   // legacy NAME without BRAIN_*: same error the CLI always gave
    assert.equal(noEnv.status, 2); assert.match(noEnv.stderr, /BRAIN_ROLE is required/);
    const st = brain(sb, ['status'], sb.home); assert.equal(st.status, 2);
  });
  test('second project gets its own vault and entries; nothing is visible outside initialized projects', () => {
    const sb = ready(); const a = project(sb, 'alpha'), b = project(sb, 'beta');
    assert.equal(brain(sb, ['init', '--yes', '--no-color'], a).status, 0); assert.equal(brain(sb, ['init', '--yes', '--no-color'], b).status, 0);
    const cj = claudeJson(sb); const ea = cj.projects[a].mcpServers['project-brain'], eb = cj.projects[b].mcpServers['project-brain'];
    assert.notEqual(ea.env.BRAIN_PROJECT, eb.env.BRAIN_PROJECT); assert.notEqual(ea.env.BRAIN_HOME, eb.env.BRAIN_HOME);
    assert.equal(cj.mcpServers && cj.mcpServers['project-brain'], undefined, 'no user-scope entry');
    const outside = path.join(sb.home, 'elsewhere'); mk(outside);
    const lo = run(CLAUDE, ['mcp', 'list'], { env: sb.env, cwd: outside, timeout: 60000 }); assert.doesNotMatch(lo.stdout + lo.stderr, /project-brain/);
    const la = run(CLAUDE, ['mcp', 'list'], { env: sb.env, cwd: a }); assert.match(la.stdout, /project-brain: .*Connected/);   // local connection by the real client (no session, no credentials)
    assert.ok(!fs.existsSync(path.join(sb.home, '.codex/config.toml')) && !fs.existsSync(path.join(outside, '.codex')));
    const st = brain(sb, ['status'], path.join(a)); assert.equal(st.status, 0); assert.equal(JSON.parse(st.stdout).project, ea.env.BRAIN_PROJECT);
  });
  test('Codex sees the project entry only inside the trusted project root', { skip: !CODEX && 'codex binary not available' }, () => {
    const sb = ready(); const p = project(sb, 'codexed'); assert.equal(brain(sb, ['init', '--yes', '--no-color'], p).status, 0);
    const list = (cwd) => run(CODEX, ['mcp', 'list'], { env: sb.env, cwd, timeout: 60000 }).stdout;
    assert.doesNotMatch(list(p), /project-brain/, 'untrusted project: the client decides, nothing is loaded');
    mk(path.join(sb.home, '.codex')); fs.writeFileSync(path.join(sb.home, '.codex/config.toml'), `[projects."${p}"]\ntrust_level = "trusted"\n`);   // fixture only: simulates the user's own decision
    assert.match(list(p), /project-brain/);
    assert.doesNotMatch(list(sb.home), /project-brain/);
  });
});

describe('synthetic MCP session over STDIO (simulated client; not a Claude Code or Codex session)', { skip: !CLAUDE && 'claude binary not available' }, () => {
  test('handshake, identity, record, search, idempotent replay, reindex', async () => {
    const sb = sandbox(); assert.equal(install(sb).status, 0); const p = project(sb, 'synth'); assert.equal(brain(sb, ['init', '--yes', '--no-color'], p).status, 0);
    const e = claudeJson(sb).projects[p].mcpServers['project-brain'];
    const child = spawn(e.command, e.args, { env: { PATH: '/usr/bin:/bin', ...e.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = ''; const waiters = new Map(); child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); waiters.get(m.id)?.(m); } catch { /* noise */ } } });
    let n = 0; const rpc = (method, params) => new Promise((res) => { const id = ++n; waiters.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    const call = async (name, args) => { const m = await rpc('tools/call', { name, arguments: args }); const t = m.result.content[0].text; try { return { err: !!m.result.isError, json: JSON.parse(t) }; } catch { return { err: !!m.result.isError, text: t }; } };
    try {
      const init = await rpc('initialize', {}); assert.equal(init.result.serverInfo.version, '0.1.1+2788fe4c8a53');
      assert.equal((await rpc('tools/list', {})).result.tools.length, 10);
      const w = (await call('brain_whoami', {})).json; assert.equal(w.role, 'builder'); assert.equal(w.project, e.env.BRAIN_PROJECT); assert.equal(w.stale, false);
      const rec = { path: '08_LEARNINGS/SYNTHETIC-ONBOARDING.md', content: '---\nid: SYN-1\ntype: learning\n---\n# Synthetic\nonboardingsyntheticmarker', operation_key: 'onboarding-synth-0001' };
      const r1 = await call('brain_record', rec); assert.equal(r1.err, false, JSON.stringify(r1));
      const s = (await call('brain_search', { query: 'onboardingsyntheticmarker' })).json; assert.equal(JSON.stringify(s).split('SYNTHETIC-ONBOARDING').length > 1, true);
      const r2 = await call('brain_record', rec); assert.equal(r2.json.replayed, true);
      const notes = fs.readdirSync(path.join(e.env.BRAIN_ROOT, e.env.BRAIN_PROJECT, '08_LEARNINGS')).filter((f) => f.startsWith('SYNTHETIC')); assert.equal(notes.length, 1, 'replay created no second note');
      const v = (await call('brain_validate', {})).json; assert.equal(v.ok, true);
      const ri = brain(sb, ['reindex'], p); assert.equal(ri.status, 0, ri.stderr); assert.deepEqual(JSON.parse(ri.stdout).errors, []);
    } finally { child.stdin.end(); child.kill(); }
  });
});

test('static: installer scripts parse and the package manifest is the Stable one', () => {
  assert.equal(run('/bin/sh', ['-n', path.join(ROOT, 'install.sh')]).status, 0);
  assert.equal(run('/bin/sh', ['-n', path.join(ROOT, 'tools/onboarding/brain')]).status, 0);
  for (const f of ['pb_install.py', 'pb_init.py', 'pbui.py']) assert.equal(run('/usr/bin/python3', ['-B', '-c', `import sys;compile(open(sys.argv[1]).read(), sys.argv[1], 'exec')`, path.join(ROOT, 'tools/onboarding', f)]).status, 0);
  assert.equal(sha(path.join(ROOT, 'tools/onboarding/operational-0.1.1.sha256')), '42bbde269d7736e14274c310c5b05cd55d1f7b6e5420987840e965ee10999a28');
});

describe('interactive prompts (scripted through PB_FORCE_INTERACTIVE; a real terminal is not available to the test runner)', () => {
  const ask = (sb, answers, extra = []) => run('/bin/sh', [path.join(ROOT, 'install.sh'), '--no-color', ...extra], { env: { ...sb.env, PB_FORCE_INTERACTIVE: '1' }, cwd: sb.home, input: answers });
  test('Enter everywhere takes the recommended defaults (both clients, default vault root, PATH put first when no conflict)', () => {
    const sb = sandbox(); const r = ask(sb, '\n\n\n\n');
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Vault root: .*Obsidian\/ProjectBrain/);
    if (CLAUDE && CODEX) assert.match(r.stdout, /Clients: claude, codex/);
    assert.match(fs.readFileSync(path.join(sb.home, '.zshrc'), 'utf8'), /export PATH="[^"]*project-brain\/bin:\$PATH"/);
  });
  test('with a foreign `brain` the recommended answer keeps it first; prepend needs a second explicit consent', () => {
    const sb = sandbox(); const d = path.join(sb.home, 'foreign'); mk(d); fs.writeFileSync(path.join(d, 'brain'), '#!/bin/sh\n', { mode: 0o755 }); sb.env.PATH = d + ':' + sb.env.PATH;
    let r = ask(sb, '\n\n\n\n'); assert.equal(r.status, 0, r.stderr); assert.match(fs.readFileSync(path.join(sb.home, '.zshrc'), 'utf8'), /export PATH="\$PATH:[^"]*project-brain\/bin"/);
    const sb2 = sandbox(); sb2.env.PATH = d + ':' + sb2.env.PATH;
    r = ask(sb2, '\n\nprepend\nn\n'); assert.equal(r.status, 0, r.stderr); assert.ok(!fs.existsSync(path.join(sb2.home, '.zshrc')), 'declined takeover writes nothing (treated as none)'); assert.match(r.stdout, /Declined: your startup file will not be changed/); assert.match(r.stdout, /run\s+\S*\/project-brain init/, 'next step uses the full path');
    const sb3 = sandbox(); sb3.env.PATH = d + ':' + sb3.env.PATH;
    r = ask(sb3, '\n\nprepend\ny\n'); assert.equal(r.status, 0, r.stderr); assert.match(fs.readFileSync(path.join(sb3.home, '.zshrc'), 'utf8'), /export PATH="[^"]*project-brain\/bin:\$PATH"/);
  });
  test('declining the takeover leaves an existing startup file byte-identical (no backup needed, no append)', () => {
    const sb = sandbox(); const d = path.join(sb.home, 'foreign'); mk(d); fs.writeFileSync(path.join(d, 'brain'), '#!/bin/sh\n', { mode: 0o755 }); sb.env.PATH = d + ':' + sb.env.PATH;
    const rc = path.join(sb.home, '.zshrc'); const before = Buffer.from('# mine\nalias ll="ls -l"\n'); fs.writeFileSync(rc, before);
    const r = ask(sb, '\n\nprepend\nn\n'); assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.readFileSync(rc).equals(before), 'rc unchanged'); assert.doesNotMatch(fs.readFileSync(rc, 'utf8'), /project-brain/);
    // a later explicit append works
    const r2 = install(sb, ['--yes', '--no-color', '--path', 'append']); assert.equal(r2.status, 0, r2.stderr); assert.match(fs.readFileSync(rc, 'utf8'), /export PATH="\$PATH:[^"]*project-brain\/bin"/);
  });
  test('choosing "none" and declining client setup change nothing outside the install folder', () => {
    const sb = sandbox(); const r = ask(sb, '\n' + 'n\n' + 'none\n'); assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(path.join(sb.home, '.zshrc'))); assert.match(r.stdout, /Clients: none/);
  });
  test('brain init asks one confirmation and "n" changes nothing', { skip: !CLAUDE && 'claude binary not available' }, () => {
    const sb = sandbox(); assert.equal(install(sb).status, 0); const p = project(sb, 'declined');
    const r = run(path.join(sb.bin, 'brain'), ['init', '--no-color'], { env: { ...sb.env, PB_FORCE_INTERACTIVE: '1' }, cwd: p, input: 'n\n' });
    assert.equal(r.status, 0); assert.match(r.stdout, /Nothing changed/); assert.ok(!fs.existsSync(path.join(p, 'AGENTS.md')) && !fs.existsSync(path.join(sb.home, '.claude.json')));
  });
});

describe('follow-up commands name the command that is really ours', { skip: !CLAUDE && 'claude binary not available' }, () => {
  const initOut = (sb, shellCmd, cwd) => run('/bin/sh', ['-c', shellCmd], { env: sb.env, cwd });
  test('PATH not consented: init output shows the absolute path for reindex, never the bare `brain`', () => {
    const sb = sandbox(); assert.equal(install(sb, ['--yes', '--no-color', '--path', 'none']).status, 0);
    const r = brain(sb, ['init', '--yes', '--no-color'], project(sb, 'nopath')); assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = r.stdout.match(/run\s+(\S+) reindex/); assert.ok(m, r.stdout); assert.equal(m[1], path.join(sb.bin, 'brain')); assert.ok(path.isAbsolute(m[1]));
  });
  test('foreign `brain` first on PATH, ours appended: `project-brain init` shows `project-brain reindex`', () => {
    const sb = sandbox(); const d = path.join(sb.home, 'foreign'); mk(d); fs.writeFileSync(path.join(d, 'brain'), '#!/bin/sh\necho FOREIGN\n', { mode: 0o755 });
    sb.env.PATH = d + ':' + sb.env.PATH; assert.equal(install(sb, ['--yes', '--no-color', '--path', 'append']).status, 0);
    sb.env.PATH = sb.env.PATH + ':' + sb.bin; const p = project(sb, 'collide');
    const r = initOut(sb, 'project-brain init --yes --no-color', p); assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /run\s+project-brain reindex/); assert.doesNotMatch(r.stdout, /run\s+brain reindex/);
    const r2 = initOut(sb, 'brain init --yes --no-color', p); assert.equal(r2.status, 0); assert.match(r2.stdout + r2.stderr, /FOREIGN/, 'the foreign brain still answers `brain`');
  });
  test('normal flow: ours first on PATH keeps `brain reindex`', () => {
    const sb = sandbox(); assert.equal(install(sb, ['--yes', '--no-color', '--path', 'prepend']).status, 0);
    sb.env.PATH = sb.bin + ':' + sb.env.PATH; const r = initOut(sb, 'brain init --yes --no-color', project(sb, 'normal'));
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /run\s+brain reindex/);
  });
  test('foreign `brain` first and project-brain run by its full path (PATH lacks ours): shows the full path', () => {
    const sb = sandbox(); assert.equal(install(sb, ['--yes', '--no-color', '--path', 'none']).status, 0);
    const r = run(path.join(sb.bin, 'project-brain'), ['init', '--yes', '--no-color'], { env: sb.env, cwd: project(sb, 'fullp') });
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, new RegExp('run\\s+' + path.join(sb.bin, 'project-brain').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' reindex'));
  });
});

describe('client selection is persisted and honored by `brain init` (checked in the real client config, not the messages)', { skip: (!CLAUDE || !CODEX) && 'claude and codex binaries are both required' }, () => {
  const conf = (sb) => fs.readFileSync(path.join(sb.pb, 'onboarding.conf'), 'utf8');
  const state = (sb, p) => {
    const cj = path.join(sb.home, '.claude.json'); let claude = false;
    if (fs.existsSync(cj)) { const j = JSON.parse(fs.readFileSync(cj, 'utf8')); claude = Boolean(j.projects?.[p]?.mcpServers?.['project-brain']); }
    const cfg = path.join(p, '.codex/config.toml'); const toml = fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8') : '';
    return { claude, codexServer: (toml.match(/^\[mcp_servers\.project-brain\]/gm) || []).length, toml,
      claudeMd: fs.existsSync(path.join(p, 'CLAUDE.local.md')), agentsMd: fs.existsSync(path.join(p, 'AGENTS.md')) };
  };
  const setup = (clients, name) => { const sb = sandbox(); assert.equal(install(sb, ['--yes', '--no-color', '--path', 'none', '--clients', clients]).status, 0); const p = project(sb, name);
    const r = brain(sb, ['init', '--yes', '--no-color'], p); assert.equal(r.status, 0, r.stdout + r.stderr); return { sb, p, r }; };
  test('only Claude Code: onboarding.conf records it; Claude is configured and Codex is not touched', () => {
    const { sb, p, r } = setup('claude', 'only-claude'); assert.match(conf(sb), /^clients=claude$/m);
    const st = state(sb, p); assert.equal(st.claude, true); assert.equal(st.codexServer, 0); assert.equal(st.claudeMd, true); assert.equal(st.agentsMd, false); assert.equal(fs.existsSync(path.join(p, '.codex')), false);
    assert.match(r.stdout, /Codex was not selected/);
  });
  test('only Codex: Codex is configured and Claude Code is not touched', () => {
    const { sb, p } = setup('codex', 'only-codex'); assert.match(conf(sb), /^clients=codex$/m);
    const st = state(sb, p); assert.equal(st.claude, false); assert.equal(st.codexServer, 1); assert.equal(st.agentsMd, true); assert.equal(st.claudeMd, false);
  });
  test('both', () => {
    const { sb, p } = setup('both', 'both'); assert.match(conf(sb), /^clients=claude,codex$/m);
    const st = state(sb, p); assert.equal(st.claude, true); assert.equal(st.codexServer, 1); assert.equal(st.agentsMd && st.claudeMd, true);
  });
  test('none: the vault is created and no client file or entry is written', () => {
    const { sb, p } = setup('none', 'none'); assert.match(conf(sb), /^clients=none$/m);
    const st = state(sb, p); assert.equal(st.claude, false); assert.equal(st.codexServer, 0); assert.equal(st.agentsMd || st.claudeMd, false); assert.equal(fs.existsSync(path.join(p, '.codex')), false);
    assert.ok(fs.readdirSync(path.join(sb.home, 'Obsidian/ProjectBrain')).length >= 1, 'vault exists');
  });
  test('rerun: no duplicates, third-party entries and notes preserved', () => {
    const { sb, p } = setup('both', 'rerun');
    const cfg = path.join(p, '.codex/config.toml'); fs.appendFileSync(cfg, '\n[mcp_servers.thirdparty]\ncommand = "echo"\n');
    const cj = path.join(sb.home, '.claude.json'); const j = JSON.parse(fs.readFileSync(cj, 'utf8')); j.projects[p].mcpServers.thirdparty = { type: 'stdio', command: 'echo', args: [], env: {} }; fs.writeFileSync(cj, JSON.stringify(j));
    fs.appendFileSync(path.join(p, 'AGENTS.md'), '\n# my own note\n');
    const r = brain(sb, ['init', '--yes', '--no-color'], p); assert.equal(r.status, 0, r.stdout + r.stderr);
    const st = state(sb, p); assert.equal(st.codexServer, 1); assert.equal((st.toml.match(/\[mcp_servers\.thirdparty\]/g) || []).length, 1);
    const j2 = JSON.parse(fs.readFileSync(cj, 'utf8')).projects[p].mcpServers; assert.ok(j2['project-brain'] && j2.thirdparty);
    const am = fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8'); assert.match(am, /# my own note/); assert.equal((am.match(/project-brain:begin/g) || []).length, 1);
  });
  test('an install made before the setting existed (no clients line) still configures every installed client', () => {
    const sb = sandbox(); assert.equal(install(sb, ['--yes', '--no-color', '--path', 'none']).status, 0);
    const c = path.join(sb.pb, 'onboarding.conf'); fs.writeFileSync(c, conf(sb).replace(/^clients=.*\n/m, ''));
    const p = project(sb, 'legacy'); assert.equal(brain(sb, ['init', '--yes', '--no-color'], p).status, 0); const st = state(sb, p); assert.equal(st.claude && st.codexServer === 1, true);
  });
});
