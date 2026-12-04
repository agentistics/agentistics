# QA independente — VM-EDGE E-PUB-1

Veredito: REPROVADO

Alvo: base 622be7804 com o diff staged da branch feat/vm-edge-e-pub-1 copiado para este worktree isolado. QA Codex gpt-6.1-terra, autor Claude Sonnet. O worktree do autor não foi editado.
SHA-256 do diff staged avaliado: `9e5c527a00cbdf546ed8d64126bc5526dcebea127ea8898443dfb495e292d612`.

## Achados

1. **Caminhos de reabertura/ramificação não atravessam o guard de harness.** O único guard do funil está em `sessions/fleet-web.ts:1590`; `index.ts:3335` permite `resume`, `reopenFell` e `fork` em public e os despacha por `fleet-web.ts:996`, `:1020` e `:1050` diretamente ao host. `cli-start.ts:4245` fork chama `this.spawnSession`, e `cli-start.ts:2722` reabertura chama `spawnManaged` diretamente. `/api/fleet/spawn` também chama `reopenFellFromWeb` em `index.ts:3805`. Nenhum desses caminhos passa por `runFleetSpawn`. Reproduza com `env AGENTISTICS_HEAVY_JOB=1 agentop run --rm -- env -u AGENTISTICS_FLOWS env AGENTISTICS_RUNTIME=edge bun test qa-reopen-scope.test.ts`: com host simulado, `resumeSession` recebe `harness: 'claude'`, ao invés de uma recusa (ver `qa-reopen.log`). Isso demonstra chamada ao host, não prova de processo estrangeiro iniciado. O mapeamento HTTP de `/api/fleet/act` não prevê esse código.

2. **Typecheck falha ao alterar o contrato de auditoria.** `audit.ts` acrescenta `service.denied` a `AuditAction`, mas a união espelhada do engine não acompanha. `bun tsc --noEmit` sob a trava falhou em `packages/server/server/engine/engine-api-mirrors.test.ts:79` com TS2344 (`Equal<AuditAction, EngineAuditAction>` é false). Saída completa em `qa-tsc.log`. O runner atingiu seu limite de 2 GB e usou swap, mas terminou com esse erro explícito, não por falta de memória.

## Observações

- Por decisão do líder, preflight `OPTIONS /api/browser/status` com 204 e `GET /api/exec/`, `/api/browser%2Fstatus` e `/API/browser/status` com 404 não são achados: essas requisições não alcançam o handler do serviço. Resultados em `qa-variants.log`.
- O autor delegou cloud a E-PUB-6. O capability guard atual bloqueia cloud no perfil public; não foi demonstrada abertura de URL no edge. A divisão com o desenho §2.2.1 fica registrada para integração.

## Verificações

- Quatro expectativas adicionais de resposta para variantes falharam no servidor real (28 pass / 4 fail), sem demonstração de acesso ao serviço; decisão do líder acima.
- Três mutantes independentes, um por vez e revertidos: inversão da política de serviço (3 falhas), aceitação de qualquer harness textual (2 falhas), transcrição classificada como browser (1 falha). Logs `qa-mutant-{1,2,3}.log`.
- `bun install --frozen-lockfile` e `ensure-type-stub.ts` executados em `agentop run --rm`; husky informou que a configuração Git estava em filesystem somente leitura, mas install concluiu exit 0. Slot do engine gerado no worktree.
- Testes originais e vizinhos: 417 pass, 0 fail, 14 arquivos em `qa-baseline.log`. O tsc terminou com exit 2, conforme achado 2. Logs ficam neste worktree; o líder pode copiá-los.

O worktree permanece para revisão. Sem modificações no worktree do autor nem no checkout da outra QA.
