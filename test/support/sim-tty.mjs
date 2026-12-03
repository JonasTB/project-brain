// TEST SUPPORT ONLY. NOT a real terminal (no PTY can be created in the sandbox). Injects process.stdin.isTTY=true and answers the
// read of /dev/tty with SIMTTY_INPUT. SIMTTY_REACHED is touched when the prompt is reached; the answer is given only once
// SIMTTY_WAIT_FILE exists, so a test can act while the "operator" is still thinking.
import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const input = Buffer.from(process.env.SIMTTY_INPUT ?? '', 'utf8'); const FD = 987654; let used = false;
Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
const open = fs.openSync, read = fs.readSync;
fs.openSync = (p, ...a) => (p === '/dev/tty' ? FD : open(p, ...a));
fs.readSync = (fd, buf, ...a) => {
  if (fd !== FD) return read(fd, buf, ...a);
  if (used) return 0; used = true;
  if (process.env.SIMTTY_REACHED) fs.writeFileSync(process.env.SIMTTY_REACHED, '1');
  const w = process.env.SIMTTY_WAIT_FILE;
  if (w) { const t0 = Date.now(); while (!fs.existsSync(w) && Date.now() - t0 < 30000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
  return input.copy(buf, 0, 0, Math.min(input.length, buf.length));
};
syncBuiltinESMExports();
