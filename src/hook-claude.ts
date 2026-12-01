// Claude Code PreToolUse hook (Builder). stdin = hook JSON; exit 2 blocks. Logic lives in hookpolicy.ts.
import * as fs from 'node:fs';
import { audit } from './lib.ts';
import { decide } from './hookpolicy.ts';
let input: any = {}; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.stderr.write('BLOCKED: unreadable hook input\n'); process.exit(2); }
let d; try { d = decide(input); } catch (e: any) { d = { block: true, why: 'policy error: ' + e.message }; }
if (d.block) {
  audit({ op: 'blocked', tool: 'claude-hook', name: input.tool_name, cmd: String(input.tool_input?.command || input.tool_input?.file_path || '').slice(0, 200), why: d.why, result: 'DENIED' });
  process.stderr.write(`BLOCKED by Project Brain policy: ${d.why}.\nOnly the Tech Lead runs Git/GitHub write operations and edits the vault/policy files directly. If this is a read-only need, rephrase it (e.g. cat/ls/grep for vault reads, brain_get/brain_search) or ask the Tech Lead.\n`);
  process.exit(2);
}
process.exit(0);
