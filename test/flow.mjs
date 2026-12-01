// Test 9: manager -> builder -> reviewer -> fix -> handoff, via real MCP processes, in the sandbox vault.
import { spawnSync } from 'node:child_process';
const P = process.argv[2];
let id = 0;
const call = (role, name, args) => {
  const msgs = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }];
  const r = spawnSync(new URL('../bin/brain-mcp', import.meta.url).pathname, [], { input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', env: { ...process.env, BRAIN_ROLE: role, BRAIN_PROJECT: P, NODE_NO_WARNINGS: '1' } });
  const res = JSON.parse(r.stdout.trim().split('\n')[1]).result;
  return { err: !!res.isError, text: res.content[0].text };
};
const step = (label, r, expectErr = false) => { console.log((r.err === expectErr ? 'PASS ' : 'FAIL ') + label + (r.err ? '  -> ' + r.text.slice(0, 70) : '')); if (r.err !== expectErr) process.exitCode = 1; };
step('manager records SPEC', call('manager', 'brain_record', { path: '04_FEATURES/FEAT-001/SPEC.md', content: '---\nid: FEAT-001-SPEC\ntype: feature\n---\n# Spec\nAdd greeting endpoint.' }));
step('manager records PHASES', call('manager', 'brain_record', { path: '04_FEATURES/FEAT-001/PHASES.md', content: '---\nid: FEAT-001-PHASES\ntype: feature\ndepends_on: [FEAT-001-SPEC]\n---\n## Phase 1\nImplement endpoint + test.' }));
step('manager proposes ADR', call('manager', 'brain_propose', { title: 'Use express', content: 'Context/alternatives...' }));
const ctx = call('builder', 'brain_context', { task_id: 'FEAT-001', phase: 1, token_budget: 1500 }); step('builder gets context', ctx);
console.log('   rules in ctx:', JSON.parse(ctx.text).mandatory_rules.length, '| missing:', JSON.parse(ctx.text).missing_information.length);
step('builder records code map', call('builder', 'brain_record', { path: '05_CODE_MAP/greeting.md', content: '---\nid: CM-greeting\ntype: code-map\nstatus: VERIFIED\nimplements: [FEAT-001-SPEC]\n---\nsrc/greeting.js' }));
step('builder cannot edit rules', call('builder', 'brain_record', { path: '01_RULES/GIT_POLICY.md', content: 'x' }), true);
step('reviewer records finding', call('reviewer', 'brain_record', { path: '06_REVIEWS/FEAT-001/PHASE-01-REVIEW.md', content: '---\nid: REV-001-1\ntype: review\nstatus: VERIFIED\nreviewed_by: [CM-greeting]\n---\nParecer: CHANGES_REQUESTED\nF-1 MEDIUM src/greeting.js:3 missing test.' }));
step('reviewer cannot write code map', call('reviewer', 'brain_record', { path: '05_CODE_MAP/x.md', content: 'x' }), true);
step('builder fix round 1 recorded', call('builder', 'brain_record', { path: '05_CODE_MAP/greeting.md', mode: 'append', content: 'Fix R1: test added.' }));
step('reviewer re-review APPROVED', call('reviewer', 'brain_record', { path: '06_REVIEWS/FEAT-001/PHASE-01-REVIEW.md', mode: 'append', content: 'Re-review: APPROVED' }));
step('manager handoff', call('manager', 'brain_record', { path: '09_HANDOFFS/FEAT-001-PHASE-01.md', content: '---\nid: HO-FEAT-001-1\ntype: handoff\n---\ntask_id: FEAT-001\nphase: 1\nstatus: done\nreview_result: APPROVED\nnext_action: phase 2\nrequires_human_approval: false' }));
step('manager updates CURRENT_STATE', call('manager', 'brain_record', { path: '09_HANDOFFS/CURRENT_STATE.md', content: '---\ntype: handoff\n---\nFEAT-001 phase 1 done; next phase 2. See [[HO-FEAT-001-1]]' }));
step('manager init denied? (allowed for manager)', call('manager', 'brain_validate', {}));
const rs = call('manager', 'brain_resume', {}); step('resume', rs); console.log('   latest handoff:', JSON.parse(rs.text).latest_handoff?.path);
