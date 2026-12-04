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

## RE-QA r2 — REPROVADO

Base `622be7804`; staged do autor copiado sem alteração, SHA-256 do diff `3b75eee05db5d005723932a2132d1d53bd41f4e5df3db109df1cc2fdc5316aa4`. No momento da cópia havia 9 arquivos staged, não os 11 mencionados no relatório do autor; ao término o hash do índice do autor permanecia igual. A r1 está guardada em `r1/`.

**Bloqueante: troca de conta encerra sessão fora do escopo antes da recusa.** `sessions/account-switch-host.ts:119-124` decide o caminho de mesmo harness sem checar escopo; `:164` chama `killAndRetire`, `:195` só então chama resume, e `:184` tenta o fallback. No host real `cli-start.ts:4540-4549`, ambos os resumes chamam `resumeSessionLocked`, que recusa Claude no edge (`cli-start.ts:3095-3099`). Resultado: uma sessão Claude viva pode ser encerrada e aposentada antes da recusa, e nem a conta anterior pode ser retomada. Reproduza aplicando `qa-r2-account.patch` no worktree QA e executando `env AGENTISTICS_HEAVY_JOB=1 agentop run --rm -- env -u AGENTISTICS_FLOWS env AGENTISTICS_RUNTIME=edge bun test packages/server/server/sessions/account-switch-host.test.ts -t 'QA edge refuses'`. A fixture usa backend e IO falsos e uma função resume que aplica a mesma `harnessScopeMessage` real: o registro de chamadas mostra `kill m1`, depois recusa no destino e no fallback (`qa-r2-account.log`). Não foi necessário nem executado tmux real. A prova reproduz a ordem na função real, com o resume simulado; a ligação do host real foi confirmada estaticamente.

**Correção parcial do achado r1.** `spawnManaged` recusa no início; `resumeSessionLocked`, `backToStructured` e `forkSession` checam antes dos efeitos locais, e `reopenFell` filtra antes de reabrir. A prova r1 adaptada com host real e backend falso (`qa-r2.test.ts`) passou: resume de Claude no edge recusado antes de consultar ou matar backend (`qa-r2-resume.log`). A prova de r1 que substituía TODO o host por um falso não pode validar guard dentro do host real.

**Mutante sobrevivente do autor:** é possível matá-lo sem tmux. Ao remover apenas o guard antecipado de `resumeSessionLocked`, `qa-r2.test.ts` falha pois o backend falso é consultado uma vez antes da recusa tardia (guard íntegro: zero consultas); ver `qa-r2-mutant.log`. Essa prova verifica a ordem, não simula efetivamente um detentor morto. A ausência de teste da ordem é uma lacuna relevante para essa proteção destrutiva; não é por si só um defeito funcional no código r2, que contém o guard antecipado. O defeito real de account-switch acima é bloqueante.

Focados: 124 pass / 0 fail em seis arquivos (`qa-r2-suite.log`), incluindo testes do autor para edge/full, Hermes e rotas HTTP. Esses testes verificam que Hermes não é recusado por escopo, mas não provam que todos os seus fluxos iniciam com sucesso. Tsc não repetido por instrução do líder; resultado da r1 não é atribuído à r2.
