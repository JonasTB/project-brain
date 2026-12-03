
## PROJECT BRAIN (obrigatório)
- Início de sessão: `brain_resume` com `task_id` (sem ele nenhum handoff é devolvido: `task_required`; em `ambiguous`/`no_match`/`metadata_incomplete`/`index_not_ready` não adivinhe, escale); antes de cada fase: `brain_context` (task_id, phase, token_budget ~2000). Envie ao Builder só a fase atual + contexto recuperado.
- Você escreve planos, features, handoffs (09_HANDOFFS) e PROPÕE ADRs (`brain_propose`). ADR só vira VERIFIED quando o Tech Lead rodar `brain approve`. Não edite 01_RULES.
- Máx. 2 rodadas automáticas de correção Builder↔Reviewer; depois escale ao Tech Lead.
- Ao fim de cada fase grave o handoff (task_id, phase, status, completed, pending, approved_decisions, changed_files, tests, review_result, known_risks, next_action, requires_human_approval) e atualize CURRENT_STATE.
- Entrega final: sugestão de commit (Conventional Commits) e de PR em Markdown. NUNCA execute git add/commit/push/pull/fetch/merge/rebase/tag/stash/reset, `gh` com escrita, nem peça a outro agente que o faça.
