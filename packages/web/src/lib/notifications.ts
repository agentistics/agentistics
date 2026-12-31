import { useSyncExternalStore } from 'react'
import { bytesText } from './dockerEnv'
import { accountName, noticeSubject, switchFailureSentence } from '@agentistics/core'
import { refusalSentence } from './ownerProof'
import { liveDeepLink } from './liveDeepLink'
import { idleSessionNoun } from './idleExecution'
import { cloudNoticeHidden, notificationMuted } from './notificationCategories'
import { cloudLaunched } from './cloudLaunch'
import { limitNoticeMeta, limitNoticeText, segmentNoticeText } from './planLimits'
import { loadingNotificationDetail } from './loadingNotifications'
import { pressureRecommendation, type ResourcePressure } from './hardwarePressure'
import { formatClock } from './voiceRecorder'

export type NotificationType = 'error' | 'warning' | 'info' | 'success'

export interface AppNotification {
  id: string
  type: NotificationType
  /** Localization code — when set, the title/message are resolved at render time
   *  from NOTIFICATION_TEXT so they follow the language toggle. */
  code?: string
  /** Interpolation values for the localized copy (e.g. an HTTP status). */
  meta?: Record<string, unknown>
  /** Raw pre-localized strings — used as a fallback when there is no `code`. */
  title?: string
  message?: string
  ts: number
  read: boolean
}

type Localized = { title: string; message?: string }

/** Retire plan reason codes, translated here alongside the notification that uses them. */
export const RETIRE_REASON_TEXT: Record<string, { pt: string; en: string }> = {
  working: { pt: 'ainda está trabalhando', en: 'still working' },
  'waiting-approval': { pt: 'aguarda uma resposta no diálogo de permissão', en: 'waiting on a permission dialog' },
  'activity-unknown': { pt: 'não foi possível ler seu estado', en: 'its state could not be read' },
  'not-confirmed': { pt: 'a inatividade ainda não foi confirmada', en: 'idle has not been confirmed yet' },
  'quiet-too-short': { pt: 'o período de inatividade foi curto demais', en: 'the quiet period was too short' },
  'bg-tasks': { pt: 'há tarefas em segundo plano em execução', en: 'background tasks are still running' },
  'bg-unknown': { pt: 'não foi possível ler as tarefas em segundo plano', en: 'its background tasks could not be read' },
  'children-unreadable': { pt: 'não foi possível ler os processos filhos', en: 'its child processes could not be read' },
  'successor-unknown': { pt: 'a sessão sucessora ainda não foi observada', en: 'its successor has not been observed yet' },
  'work-child': { pt: 'há processos filhos em execução', en: 'child processes are still running' },
  'in-use': { pt: 'ela está em uso agora', en: 'it is in use right now' },
  'hold-unknown': { pt: 'não foi possível ler se algo a está usando', en: 'whether something is using it could not be read' },
  deadline: { pt: 'só ficou inativa após o prazo', en: 'it was quiet only after the deadline' },
}

/** Localized copy for server- and client-emitted notification codes. Resolved at
 *  render time by resolveNotification so switching the language re-translates. */
export const NOTIFICATION_TEXT: Record<string, { pt: Localized; en: Localized }> = {
  // Progress facts are stored in meta; the full detail is composed at display time.
  'loading.startup.running': {
    pt: { title: 'Carregamento em andamento', message: 'Ainda carregando projetos, sessões e repositórios. Pode usar o app enquanto isso.' },
    en: { title: 'Loading in progress', message: 'Still loading projects, sessions and repositories. You can use the app meanwhile.' },
  },
  'loading.journal.running': {
    pt: { title: 'Importação do histórico', message: 'Atualizando o histórico desta máquina — parte do histórico ainda pode estar faltando.' },
    en: { title: 'History import', message: "Updating this machine's history — some history may still be missing." },
  },
  'voice.recovered': {
    pt: { title: 'Áudio recuperado ({clock})', message: 'Ele está guardado, sem enviar, na conversa dele.' },
    en: { title: 'Recovered audio ({clock})', message: 'It is kept as an unsent clip in its chat.' },
  },
  // The end of the initial load / history import (lib/loadingNotifications.ts `loadingDoneNotification`).
  'loading.startup.done': {
    pt: { title: 'Carregamento concluído', message: 'Os dados estão atualizados.' },
    en: { title: 'Loading complete', message: 'The data is up to date.' },
  },
  'loading.journal.done': {
    pt: { title: 'Importação concluída', message: 'O histórico foi importado.' },
    en: { title: 'Import complete', message: 'The history was imported.' },
  },
  // A piece waited in leader review for over 24 h with no live leader on its task (sessions/orphan-review-notice.ts).
  'env.docker_found': {
    pt: { title: 'Docker encontrado', message: 'Os agentes podem rodar em caixas isoladas, apagadas depois da entrega.' },
    en: { title: 'Docker found', message: 'Agents can run in isolated boxes, removed after delivery.' },
  },
  'env.docker_declined': {
    pt: { title: 'Docker recusado', message: 'Os agentes usam o isolamento padrão. Mude a qualquer momento clicando no chip da sessão.' },
    en: { title: 'Docker declined', message: 'Agents use default isolation. Change it any time by clicking the session chip.' },
  },
  // Server-originated (env-lifecycle/session.ts): {freed} and {copy} are worded in `resolveNotification`.
  'env.cleaned': {
    pt: { title: 'Ambiente da sessão limpo', message: '{name}{freed}{copy}' },
    en: { title: 'Session environment cleaned', message: '{name}{freed}{copy}' },
  },
  'delivery.orphan-review': {
    pt: { title: 'Entrega esperando revisão sem líder', message: '"{title}" está em revisão há mais de {hours} h e nenhum líder vivo a acompanha. Ação: revisar e concluir, ou abandonar.' },
    en: { title: 'Delivery waiting for review with no leader', message: '"{title}" has been in review for over {hours} h and no live leader follows it. Action: review and finish, or abandon.' },
  },
  // The same, for the old pile summarised in ONE notice instead of one per piece.
  'delivery.orphan-review-many': {
    pt: { title: 'Entregas antigas esperando revisão sem líder', message: '{count} peças estão em revisão há mais de {hours} h sem líder vivo. Ação: revisar e concluir, ou abandonar cada uma.' },
    en: { title: 'Old deliveries waiting for review with no leader', message: '{count} pieces have been in review for over {hours} h with no live leader. Action: review and finish, or abandon each.' },
  },
  // A live worker whose leader ended with no successor and no live leader on its task (sessions/orphan-worker-notice.ts).
  'session.orphan_worker': {
    pt: { title: 'Worker sem líder', message: '"{title}" ficou sem líder desde {since}: a sessão que o iniciou terminou e nenhum líder vivo acompanha a tarefa. Abra a sessão para decidir o que fazer com ela.' },
    en: { title: 'Worker with no leader', message: '"{title}" has had no leader since {since}: the session that started it ended and no live leader follows its task. Open the session to decide what to do with it.' },
  },
  // A task or subtask is past its due day and no live leader holds the task (sessions/overdue-reaction.ts).
  'task.overdue': {
    pt: { title: 'Entrega atrasada', message: '"{title}" venceu em {dueDate} ({daysLate} dia(s) de atraso) e nenhum líder vivo acompanha a tarefa. Ação: definir uma nova data com justificativa, ou retomar o trabalho.' },
    en: { title: 'Delivery overdue', message: '"{title}" was due {dueDate} ({daysLate} day(s) late) and no live leader follows the task. Action: set a new date with a reason, or resume the work.' },
  },
  // The same sweep for a day the server only ESTIMATED: nobody typed it, so it is not called late.
  'task.estimate_passed': {
    pt: { title: 'Estimativa vencida', message: '"{title}" passou da data estimada ({dueDate}, há {daysLate} dia(s)) e nenhum líder vivo acompanha a tarefa. Ação: estimar de novo com justificativa, ou retomar o trabalho.' },
    en: { title: 'Estimate passed', message: '"{title}" passed its estimated date ({dueDate}, {daysLate} day(s) ago) and no live leader follows the task. Action: re-estimate with a reason, or resume the work.' },
  },
  // Spawn-filing refusals (spawn-filing-io.ts): shown when a session could not be started.
  'subtask_refused': {
    pt: { title: 'Sessão não iniciada', message: 'A subtarefa escolhida não pode receber uma sessão.' },
    en: { title: 'Session not started', message: 'The chosen subtask cannot take a session.' },
  },
  'worker_needs_subtask': {
    pt: { title: 'Sessão não iniciada', message: 'Um worker precisa ir para uma subtarefa; só sessões líderes ficam direto na tarefa.' },
    en: { title: 'Session not started', message: 'A worker must go on a subtask; only leader sessions sit directly on a task.' },
  },
  'board_unreadable': {
    pt: { title: 'Sessão não iniciada', message: 'Não foi possível ler o quadro para arquivar a sessão.' },
    en: { title: 'Session not started', message: 'The board could not be read to file the session.' },
  },
  // Antigas publish (delivery/service.ts): a piece with no session filed cannot be marked done.
  'no_session': {
    pt: { title: 'Peça sem sessão', message: 'Nenhuma sessão está arquivada nesta peça, então o quadro não a marca como concluída. Arquive a peça, ou abra a tarefa e arquive a conversa que a entregou.' },
    en: { title: 'Piece has no session', message: 'No session is filed on this piece, so the board cannot mark it done. Archive it, or open the task and file the conversation that delivered it.' },
  },
  'account.auto_switched': {
    pt: { title: 'Conta trocada', message: '{who} parou no limite da conta {from} (volta às {until}) e continua na conta {to}, de onde parou.' },
    en: { title: 'Account switched', message: '{who} stopped at the limit of account {from} (back at {until}) and carries on with account {to}, where it left off.' },
  },
  'account.auto_failed': {
    pt: { title: 'Troca de conta falhou', message: '{who} parou no limite da conta {from} e a troca para {to} falhou. {reason}' },
    en: { title: 'Account switch failed', message: '{who} stopped at the limit of account {from} and the switch to {to} failed. {reason}' },
  },
  'account.auto_deferred': {
    pt: { title: 'Troca de conta adiada', message: '{who} está no limite da conta {from}, mas ela está em uso agora: a troca de conta espera terminar, para não cortar o que a usa.' },
    en: { title: 'Account switch deferred', message: '{who} is at the limit of account {from}, but it is in use right now: the account switch waits until that ends, so nothing in use is cut off.' },
  },
  'account.auto_none': {
    pt: { title: 'Sessão parada no limite', message: '{who} parou no limite da conta {from} e nenhuma outra conta tem folga agora. A janela abre às {until}; um minuto depois o agentistics reenvia a última mensagem, uma única vez.' },
    en: { title: 'Session stopped at the limit', message: '{who} stopped at the limit of account {from} and no other account has room right now. The window opens at {until}; a minute later agentistics re-sends the last message, once.' },
  },
  'account.auto_none_manual': {
    pt: { title: 'Sessão parada no limite', message: '{who} parou no limite da conta {from} e nenhuma outra conta tem folga agora. Não há previsão de quando a conta volta: ela só continua quando você mandar uma mensagem.' },
    en: { title: 'Session stopped at the limit', message: '{who} stopped at the limit of account {from} and no other account has room right now. There is no sign of when the account comes back: it only carries on when you send it a message.' },
  },
  'account.handoff_no_room': {
    pt: { title: 'Passagem sem conta com folga', message: 'Nenhuma conta tem folga agora: a passagem do líder abriu na conta com a janela que reabre primeiro, nunca na conta limitada do antecessor.' },
    en: { title: 'Hand-off with no account that has room', message: 'No account has room right now: the leader hand-off opened on the account whose window reopens first, never on the predecessor\'s limit-blocked one.' },
  },
  // ENTREGA.GARANTIDA (S0b/S1a) refusal codes. They are returned to the calling door; the copy exists so a card can
  // never render blank if one is ever surfaced.
  evidence_invalid: {
    pt: { title: 'Evidência recusada', message: 'O anexo não passou na verificação: {rule}.' },
    en: { title: 'Evidence rejected', message: 'The attachment did not pass the check: {rule}.' },
  },
  evidence_reused: {
    pt: { title: 'Evidência já usada', message: 'Esse mesmo arquivo já comprova outra peça ou revisão. Faça uma nova captura.' },
    en: { title: 'Evidence already used', message: 'This exact file already backs another piece or revision. Capture it again.' },
  },
  guarantees_unreadable: {
    pt: { title: 'Garantias ilegíveis', message: 'O arquivo de garantias não pôde ser lido; nada foi alterado e as regras mantêm o último estado selado.' },
    en: { title: 'Guarantees unreadable', message: 'The guarantees file could not be read; nothing was changed and the rules keep their last sealed state.' },
  },
  // S0d.2: guards.json is not what agentop sealed (deleted, edited by hand, or its key is gone) — fail closed.
  guards_unreadable: {
    pt: { title: 'Pontos de controle adulterados', message: 'O arquivo de pontos de controle das entregas (guards.json) não é o que o agentistics selou. Nenhuma mudança protegida é aceita até ele ser reparado.' },
    en: { title: 'Checkpoints tampered with', message: 'The delivery checkpoint file (guards.json) is not what agentistics sealed. No guarded change is accepted until it is repaired.' },
  },
  migration_missing: {
    pt: { title: 'Migração pendente', message: 'Esta garantia só pode ser ativada depois da migração.' },
    en: { title: 'Migration pending', message: 'This guarantee can only be activated after the migration.' },
  },
  owner_required: {
    pt: { title: 'Só o dono pode fazer isso', message: 'Mudar uma garantia é uma ação exclusiva do dono.' },
    en: { title: 'Owner only', message: 'Changing a guarantee is an owner-only action.' },
  },
  prerequisite_capability: {
    pt: { title: 'Recurso ausente', message: 'Esta versão ainda não tem tudo o que a garantia exige.' },
    en: { title: 'Capability missing', message: 'This build does not yet have everything the guarantee requires.' },
  },
  prerequisite_rule: {
    pt: { title: 'Regra anterior necessária', message: 'Outra garantia precisa estar ativa antes desta.' },
    en: { title: 'Earlier rule required', message: 'Another guarantee must be on before this one.' },
  },
  shadow_required: {
    pt: { title: 'Modo sombra necessário', message: 'A garantia precisa rodar em modo sombra antes de ser ativada.' },
    en: { title: 'Shadow mode required', message: 'The guarantee must run in shadow mode before it is activated.' },
  },
  shadow_too_short: {
    pt: { title: 'Sombra curta demais', message: 'O modo sombra precisa rodar por pelo menos 24 horas antes da ativação.' },
    en: { title: 'Shadow period too short', message: 'Shadow mode must run for at least 24 hours before activation.' },
  },
  unexplained_would_refuse: {
    pt: { title: 'Recusas sem explicação', message: 'O modo sombra registrou recusas ainda não explicadas; revise antes de ativar.' },
    en: { title: 'Unexplained refusals', message: 'Shadow mode recorded refusals nobody has explained yet; review them before activating.' },
  },
  // ENTREGA.GARANTIDA S1b — classification and the evidence requirement (refusals returned to the calling door).
  classification_required: {
    pt: { title: 'Checkout não resolvido', message: 'Não foi possível saber onde esta peça foi feita. Arquive a sessão que fez o trabalho ou declare um resultado fora de código.' },
    en: { title: 'Checkout not resolved', message: 'We could not tell where this piece was built. File the session that did the work, or declare a non-code outcome.' },
  },
  uncommitted_changes: {
    pt: { title: 'Alterações não commitadas', message: 'O checkout tem alterações não commitadas. Faça o commit antes de enviar para revisão.' },
    en: { title: 'Uncommitted changes', message: 'The checkout has uncommitted changes. Commit them before moving to review.' },
  },
  evidence_required: {
    pt: { title: 'Falta evidência', message: 'Esta peça ainda não pode ir para revisão: faltam {missing}.' },
    en: { title: 'Evidence required', message: 'This piece cannot move to review yet: {missing} is missing.' },
  },
  evidence_stale: {
    pt: { title: 'Evidência desatualizada', message: 'A evidência foi tirada em outro commit, ou a peça mudou durante o envio. Capture de novo no estado atual.' },
    en: { title: 'Evidence out of date', message: 'The evidence was taken at another commit, or the piece changed during the upload. Capture it again at the current state.' },
  },
  declaration_invalid: {
    pt: { title: 'Declaração inválida', message: 'Informe o repositório e um commit (de 7 a 40 caracteres) para declarar a classificação.' },
    en: { title: 'Invalid declaration', message: 'Give a repository and a commit (7–40 characters) to declare the classification.' },
  },
  declaration_repo_unresolved: {
    pt: { title: 'Repositório não encontrado', message: 'Não encontramos esse repositório aqui. Informe o caminho de um checkout, ou um remoto que um dos checkouts da peça use.' },
    en: { title: 'Repository not found', message: 'We could not find that repository here. Give the path of a checkout, or a remote one of the piece\'s checkouts uses.' },
  },
  declaration_commit_missing: {
    pt: { title: 'Commit inexistente', message: 'Esse commit não existe no repositório informado.' },
    en: { title: 'Commit not found', message: 'That commit does not exist in the repository you named.' },
  },
  declaration_unpushed: {
    pt: { title: 'Commit não enviado', message: 'Esse commit ainda não está em nenhuma branch remota. Faça o push antes de declarar.' },
    en: { title: 'Commit not pushed', message: 'That commit is not on any remote branch yet. Push it before declaring.' },
  },
  classify_unavailable: {
    pt: { title: 'Classificação indisponível', message: 'Este servidor não consegue classificar peças agora.' },
    en: { title: 'Classification unavailable', message: 'This server cannot classify pieces right now.' },
  },
  classify_leader_only: {
    pt: { title: 'Só o líder declara', message: 'Apenas o líder da tarefa (ou o dono) pode dizer onde está o checkout de uma peça.' },
    en: { title: 'Leader only', message: 'Only the task leader (or the owner) can say where a piece\'s checkout is.' },
  },
  // The local Cloud proxy (/api/cloud/proxy).
  session_cannot_write: {
    pt: { title: 'Uma sessão não pode fazer isso', message: 'Nada mudou. Faça isso na tela do agentistics.' },
    en: { title: 'A session cannot do this', message: 'Nothing changed. Do this on the agentistics screen.' },
  },
  caller_unidentified: {
    pt: { title: 'Pedido não confirmado', message: 'Não foi possível confirmar que o pedido vem de você (e não de uma sessão), então nada mudou. Use a tela do agentistics.' },
    en: { title: 'Request not confirmed', message: 'Could not confirm that this request comes from you (not from a session), so nothing changed. Use the agentistics screen.' },
  },
  not_proxied: {
    pt: { title: 'Indisponível nesta instalação', message: 'Esta versão não oferece essa ação da nuvem. Atualize o agentistics.' },
    en: { title: 'Not available here', message: 'This version does not offer that Cloud action. Update agentistics.' },
  },
  pair_again: {
    pt: { title: 'Conecte esta máquina de novo', message: 'A nuvem não reconhece mais esta máquina. Entre novamente em Ajustes → Cloud.' },
    en: { title: 'Connect this machine again', message: 'The Cloud no longer recognises this machine. Sign in again in Settings → Cloud.' },
  },
  vault_locked: {
    pt: { title: 'Cofre fechado', message: 'Destrave o cofre para falar com a nuvem.' },
    en: { title: 'Vault locked', message: 'Unlock the vault to reach the Cloud.' },
  },
  cloud_unreachable: {
    pt: { title: 'Nuvem fora de alcance', message: 'Não foi possível falar com a nuvem agora. Confira sua conexão e tente de novo.' },
    en: { title: 'Cloud unreachable', message: 'The Cloud could not be reached just now. Check your connection and try again.' },
  },
  // ENTREGA.GARANTIDA S1c — the evidence doors.
  evidence_too_large: {
    pt: { title: 'Arquivo grande demais', message: 'Um anexo de evidência pode ter no máximo 8 MB.' },
    en: { title: 'File too large', message: 'An evidence upload can be at most 8 MB.' },
  },
  evidence_forbidden: {
    pt: { title: 'Sem permissão para anexar', message: 'Só a sessão da própria peça, o líder da tarefa ou o dono mexem na evidência.' },
    en: { title: 'Not allowed to attach', message: 'Only the piece\'s own session, the task leader or the owner can change its evidence.' },
  },
  evidence_in_use: {
    pt: { title: 'Evidência em uso', message: 'Esta evidência sustenta uma autorização de revisão (ou uma autorização pendente), ou o índice de evidências não pôde ser lido; ela (e o arquivo dela) não pode ser apagada agora.' },
    en: { title: 'Evidence in use', message: 'This evidence backs a review authorization (or a pending one), or the evidence index could not be read; it (and its file) cannot be deleted now.' },
  },
  // QA S1c r2 R7 — reachable from the task and file delete doors (and every guarded write) when another process holds a lock.
  invalid: {
    pt: { title: 'Pedido remoto inválido', message: 'O pedido recebido pelo acesso remoto não é válido e foi recusado.' },
    en: { title: 'Invalid remote request', message: 'The request received through remote access is not valid and was refused.' },
  },
  not_allowed: {
    pt: { title: 'Pedido remoto não permitido', message: 'Este pedido não é permitido pelo acesso remoto e foi recusado.' },
    en: { title: 'Remote request not allowed', message: 'This request is not allowed through remote access and was refused.' },
  },
  not_found: {
    pt: { title: 'Rota remota não encontrada', message: 'O acesso remoto não oferece essa rota.' },
    en: { title: 'Remote route not found', message: 'Remote access does not offer that route.' },
  },
  // V1V.7 E12 — refusals of the remote-viewer approval doors (`/api/remote-viewers`, op `cloud-tunnel`).
  local_only: {
    pt: { title: 'Só nesta máquina', message: 'Aprovar ou revogar aparelhos de acesso remoto só pode ser feito nesta própria máquina.' },
    en: { title: 'This machine only', message: 'Approving or revoking remote-access devices can only be done on this machine itself.' },
  },
  not_paired: {
    pt: { title: 'Máquina não conectada', message: 'Esta máquina ainda não está conectada à nuvem, então não há aparelhos para aprovar.' },
    en: { title: 'Machine not connected', message: 'This machine is not connected to the Cloud yet, so there are no devices to approve.' },
  },
  refused: {
    pt: { title: 'Confirmação recusada', message: 'O cofre não confirmou esta aprovação. Nada foi aprovado.' },
    en: { title: 'Confirmation refused', message: 'The vault did not confirm this approval. Nothing was approved.' },
  },
  vault: {
    pt: { title: 'Cofre indisponível', message: 'O cofre não pôde ler ou gravar a lista de aparelhos aprovados. Nada mudou.' },
    en: { title: 'Vault unavailable', message: 'The vault could not read or write the list of approved devices. Nothing changed.' },
  },
  tunnel_unavailable: {
    pt: { title: 'Acesso remoto indisponível', message: 'O túnel de acesso remoto não está rodando neste serviço.' },
    en: { title: 'Remote access unavailable', message: 'The remote-access tunnel is not running in this service.' },
  },
  guard_busy: {
    pt: { title: 'Quadro ocupado', message: 'Outro processo do agentistics está gravando o quadro agora. Tente de novo em instantes.' },
    en: { title: 'Board busy', message: 'Another agentistics process is writing the board right now. Try again in a moment.' },
  },
  // E-PUB-1 — the edge runtime's refusals (`runtime-profile.ts`).
  harness_out_of_scope: {
    pt: { title: 'Assistente não disponível', message: 'Este servidor não inicia esse assistente: só os do perfil de execução dele.' },
    en: { title: 'Assistant not available', message: 'This server does not start that assistant: only the ones its runtime profile serves.' },
  },
  service_disabled: {
    pt: { title: 'Recurso desligado neste servidor', message: 'O perfil de execução deste servidor não oferece este recurso.' },
    en: { title: 'Feature off on this server', message: 'This server\'s runtime profile does not offer this feature.' },
  },
  no_such_evidence: {
    pt: { title: 'Evidência não encontrada', message: 'Não há essa evidência nesta peça.' },
    en: { title: 'Evidence not found', message: 'There is no such evidence on this piece.' },
  },
  evidence_store_failed: {
    pt: { title: 'Falha ao guardar o anexo', message: 'O arquivo não pôde ser guardado. Tente de novo.' },
    en: { title: 'Could not store the upload', message: 'The file could not be stored. Try again.' },
  },
  evidence_id_required: {
    pt: { title: 'Falta o id da evidência', message: 'Informe qual evidência remover.' },
    en: { title: 'Evidence id required', message: 'Say which evidence to remove.' },
  },
  wrong_task: {
    pt: { title: 'Peça de outra tarefa', message: 'Essa peça pertence a outra tarefa.' },
    en: { title: 'Piece of another task', message: 'That piece belongs to a different task.' },
  },
  declaration_unclassifiable: {
    pt: { title: 'Não foi possível classificar', message: 'O servidor não conseguiu classificar a peça a partir desse commit.' },
    en: { title: 'Could not classify', message: 'The server could not classify the piece from that commit.' },
  },
  'retire.done': {
    pt: { title: 'Sessão encerrada', message: 'A sessão {label} ({id}) foi encerrada.' },
    en: { title: 'Session retired', message: 'Session {label} ({id}) was retired.' },
  },
  'retire.cancelled': {
    pt: { title: 'Encerramento cancelado', message: 'A sucessora {successorId} parou. A sessão {label} ({id}) foi mantida.' },
    en: { title: 'Retire cancelled', message: 'Successor {successorId} stopped. Session {label} ({id}) was kept.' },
  },
  'retire.expired': {
    pt: { title: 'Prazo de encerramento expirado', message: 'A sessão {label} ({id}) foi mantida: {reason}. Nenhum processo foi encerrado.' },
    en: { title: 'Retire expired', message: 'Session {label} ({id}) was kept: {reason}. Nothing was killed.' },
  },
  'retire.held': {
    pt: { title: 'Encerramento em espera', message: 'A sessão {label} ({id}) continua aberta: ela está em uso agora. Será encerrada quando terminar.' },
    en: { title: 'Retire on hold', message: 'Session {label} ({id}) stays open: it is in use right now. It will be retired when that ends.' },
  },
  'clean.suggestion': {
    pt: { title: 'Há espaço para liberar', message: '{count} item(ns) concluído(s) ou parado(s) podem ser removido(s). Veja o que dá para limpar.' },
    en: { title: 'You can free some space', message: '{count} completed or idle item(s) can be removed. See what can be cleaned.' },
  },
  'clean.disk-low': {
    pt: { title: 'Pouco espaço em disco', message: '{free} livres (limite {floor}). A limpeza segura pode liberar {freed} ({count} item(ns)). Veja a lista e confirme o que deseja limpar.' },
    en: { title: 'Disk space is low', message: '{free} free (floor {floor}). A safe cleanup can free {freed} ({count} item(s)). See the list and confirm what to clean.' },
  },
  'clean.disk-low-wsl': {
    pt: { title: 'Pouco espaço em disco', message: '{free} livres (limite {floor}). A limpeza segura pode liberar {freed} ({count} item(ns)). No WSL, o espaço só volta para o Windows com o VHD esparso ligado ou depois de compactar o disco virtual.' },
    en: { title: 'Disk space is low', message: '{free} free (floor {floor}). A safe cleanup can free {freed} ({count} item(s)). On WSL the space returns to Windows only with sparse VHD on, or after compacting the virtual disk.' },
  },
  'clean.started':{ pt: { title: 'Limpeza em andamento', message: 'Verificando novamente antes de remover. Nada em andamento será tocado.' }, en: { title: 'Cleanup started', message: 'Checking again before removal. Nothing in progress will be touched.' } },
  'clean.failed': { pt: { title: 'Não foi possível iniciar a limpeza', message: 'Tente novamente.' }, en: { title: 'Cleanup could not start', message: 'Try again.' } },
  'clean.done': { pt: { title: 'Limpeza concluída', message: '{freed} liberados. {worktrees} worktree(s) e {nodeModules} pasta(s) de dependências removidos.' }, en: { title: 'Cleanup complete', message: '{freed} freed. Removed {worktrees} worktree(s) and {nodeModules} dependency folder(s).' } },
  'clean.partial': { pt: { title: 'Limpeza concluída com itens mantidos', message: '{freed} liberados. {skipped} item(ns) foram mantidos por segurança; {errors} erro(s).' }, en: { title: 'Cleanup finished with items kept', message: '{freed} freed. {skipped} item(s) were kept for safety; {errors} error(s).' } },
  unverified_sender: {
    pt: { title: 'Sessão não verificada', message: 'Só uma sessão iniciada pelo agentistics pode definir papéis de sessão; esta chamada não conseguiu provar de qual sessão vem.' },
    en: { title: 'Unverified session', message: 'Only a session started by agentistics can set session roles; this request could not prove which session it comes from.' },
  },
  accepted_members: {
    pt: { title: 'Grupo com membros aceitos', message: 'Um grupo com membros já aceitos não pode ser alterado desta forma.' },
    en: { title: 'Group has accepted members', message: 'A group whose members are already accepted cannot be changed this way.' },
  },
  evidence_binding_protected: {
    pt: { title: 'Evidência protegida', message: 'A evidência ligada a esta entrega está protegida e não pode ser alterada por aqui.' },
    en: { title: 'Evidence is protected', message: 'The evidence bound to this delivery is protected and cannot be changed here.' },
  },
  guard_context_required: {
    pt: { title: 'Contexto da verificação ausente', message: 'Esta mudança precisa passar pela verificação da entrega e não pode ser gravada direto.' },
    en: { title: 'Check context missing', message: 'This change has to go through the delivery check and cannot be written directly.' },
  },
  guard_unverified: {
    pt: { title: 'Mudança não verificada', message: 'A verificação da entrega não conseguiu confirmar esta mudança, então ela não foi gravada.' },
    en: { title: 'Change not verified', message: 'The delivery check could not confirm this change, so it was not saved.' },
  },
  sweep_changed: {
    pt: { title: 'A entrega mudou durante a varredura', message: 'Algo mudou enquanto a varredura rodava; ela tenta de novo sozinha.' },
    en: { title: 'Delivery changed during the sweep', message: 'Something changed while the sweep was running; it will retry on its own.' },
  },
  repo_person_only: {
    pt: { title: 'Repositório só pela pessoa', message: 'Só a pessoa define o repositório de uma tarefa, na tela da tarefa.' },
    en: { title: 'Repository set by the person', message: 'Only the person sets a task\'s repository, from the task screen.' },
  },
  'tasks.thread_resolved': {
    pt: { title: 'Tópico resolvido', message: 'O tópico foi movido para Resolvidos.' },
    en: { title: 'Topic resolved', message: 'The topic was moved to Resolved.' },
  },
  'tasks.status_failed': {
    pt: { title: 'Não foi possível mudar o status', message: 'A alteração não foi salva. Confira a conexão e os requisitos do status e tente novamente.' },
    en: { title: 'Could not change status', message: 'The change was not saved. Check the connection and status requirements, then try again.' },
  },
  // PLAN.LIMITS — the generic copy; `resolveNotification` composes the real sentence from `meta`
  // (harness, window, percentage, renewal) through `limitNoticeText`.
  'limits.threshold': {
    pt: { title: 'Limite do plano se aproximando', message: 'Uma janela do plano passou de um limite de uso.' },
    en: { title: 'Plan limit approaching', message: 'A plan window crossed a usage threshold.' },
  },
  'limits.exhausted': {
    pt: { title: 'Limite do plano esgotado', message: 'Uma janela do plano chegou a 100%.' },
    en: { title: 'Plan limit used up', message: 'A plan window reached 100%.' },
  },
  // PLAN.ACCOUNTS §5 — generic copy; `segmentNoticeText` names the harness from `meta.harness`.
  'plan.segment': {
    pt: { title: 'Uso do plano caiu de repente', message: 'O uso caiu bruscamente — contando do zero para esta conta.' },
    en: { title: 'Plan usage dropped sharply', message: 'Usage dropped sharply — counting from zero for this account.' },
  },
  'backup.started': {
    pt: { title: 'Backup em andamento', message: 'Salvando {layers}. Você pode continuar usando a máquina.' },
    en: { title: 'Backup running', message: 'Saving {layers}. You can keep using the machine.' },
  },
  'backup.done': {
    pt: { title: 'Backup concluído', message: '{layers} · {size}.' },
    en: { title: 'Backup complete', message: '{layers} · {size}.' },
  },
  // A clean run and a partial one are different facts, so they are different codes — one sentence
  // covering both would let a backup quietly stop carrying something.
  'backup.done.skipped': {
    pt: { title: 'Backup concluído, com ressalvas', message: '{layers} · {size}. {skipped} caminho(s) não puderam ser lidos e ficaram de fora — veja o log.' },
    en: { title: 'Backup complete, with caveats', message: '{layers} · {size}. {skipped} path(s) could not be read and were left out — see the log.' },
  },
  'backup.failed': {
    pt: { title: 'Backup FALHOU', message: 'Nada foi gravado. Motivo: {reason}' },
    en: { title: 'Backup FAILED', message: 'Nothing was written. Reason: {reason}' },
  },
  'backup.uploaded': {
    pt: { title: 'Backup versionado no GitHub', message: 'Release {tag} — conferido byte a byte.' },
    en: { title: 'Backup versioned on GitHub', message: 'Release {tag} — confirmed byte for byte.' },
  },
  // A WARNING, deliberately, not an error: the archive was written and is on disk and restores.
  // Calling this a failed backup would tell someone they have nothing when they have everything
  // except the copy on GitHub.
  'backup.upload_failed': {
    pt: { title: 'Backup salvo, envio falhou', message: 'O arquivo está no disco desta máquina e restaura normalmente — só a cópia no GitHub não foi feita. Motivo: {reason}' },
    en: { title: 'Backup saved, upload failed', message: 'The archive is on this machine and restores normally — only the GitHub copy was not made. Reason: {reason}' },
  },
  'backup.cloud_uploaded': {
    pt: { title: 'Backup enviado para a Cloud', message: 'Cifrado nesta máquina antes de sair. Identificador: {tag}' },
    en: { title: 'Backup sent to the Cloud', message: 'Sealed on this machine before it left. Snapshot: {tag}' },
  },
  // A WARNING like the GitHub one: the archive is on this machine and restores; only the Cloud copy was not made.
  'backup.cloud_upload_failed': {
    pt: { title: 'Backup salvo, envio para a Cloud falhou', message: 'O arquivo está no disco desta máquina e restaura normalmente — só a cópia na Cloud não foi feita. Motivo: {reason}' },
    en: { title: 'Backup saved, Cloud upload failed', message: 'The archive is on this machine and restores normally — only the Cloud copy was not made. Reason: {reason}' },
  },
  'backup.cloud_notice_recovery': {
    pt: { title: 'Um backup na Cloud vai sair da janela ativa', message: 'O backup {tag} passa a só poder ser recuperado com upgrade em até {days} dia(s).' },
    en: { title: 'A Cloud backup is leaving the active window', message: 'Backup {tag} can only be recovered with an upgrade in {days} day(s) or less.' },
  },
  'backup.cloud_notice_deletion': {
    pt: { title: 'Um backup na Cloud vai ser apagado', message: 'O backup {tag} será destruído em até {days} dia(s). Restaure antes se ainda precisar dele.' },
    en: { title: 'A Cloud backup will be destroyed', message: 'Backup {tag} will be destroyed in {days} day(s) or less. Restore it before then if you still need it.' },
  },
  // B·S1 — the board refused to finish a task because acceptance criteria are still open.
  criteria_open: {
    pt: { title: 'Critérios de aceite em aberto', message: 'A tarefa não foi concluída: ainda faltam critérios de aceite. {detail}' },
    en: { title: 'Acceptance criteria still open', message: 'The task was not finished: some acceptance criteria are still open. {detail}' },
  },
  // PV.7b/9d — a sign-in that is no longer waiting, and the background service being off.
  no_pairing: {
    pt: { title: 'Entrada não está mais esperando', message: 'Essa entrada não está mais esperando (o serviço pode ter reiniciado). Comece de novo.' },
    en: { title: 'Sign-in is no longer waiting', message: 'That sign-in is no longer waiting (the service may have restarted). Start it again.' },
  },
  service_down: {
    pt: { title: 'Serviço do agentistics parado', message: 'O serviço do agentistics não está rodando neste computador. Inicie-o e tente de novo.' },
    en: { title: 'agentistics service is not running', message: 'The agentistics service is not running on this computer. Start it and try again.' },
  },
  // PV.9c — backups on by themselves once the person is signed in (spec §7.4–7.8).
  'backup.cloud_signed_in': {
    pt: { title: 'Conectado à Cloud', message: 'Este computador está conectado. Veja em Configurações → Cloud.' },
    en: { title: 'Signed in to Cloud', message: 'This computer is signed in. See Settings → Cloud.' },
  },
  'account.signed_in': {
    pt: { title: 'Conectado à sua conta', message: 'Este computador está conectado à sua conta. Veja em Configurações → Cloud.' },
    en: { title: 'Signed in to your account', message: 'This computer is signed in to your account. See Settings → Cloud.' },
  },
  'backup.cloud_words_unsaved': {
    pt: { title: 'Anote suas 24 palavras', message: 'Seus backups já estão indo para a Cloud. Falta uma coisa: anote suas 24 palavras de recuperação (`agentop cloud keys words`). Sem elas, se você perder este computador, ninguém abre esses backups — nem nós.' },
    en: { title: 'Write down your 24 words', message: 'Your backups are already going to Cloud. One thing left: write down your 24 recovery words (`agentop cloud keys words`). Without them, if you lose this computer, nobody can open these backups — not even us.' },
  },
  'backup.cloud_waiting_for_key': {
    pt: { title: 'Falta abrir sua chave de backup', message: 'Seus backups ficam cifrados com uma chave que só você tem. Até abrir (`agentop cloud keys recover`), os backups daqui ficam só no disco.' },
    en: { title: 'Unlock your backup key on this computer', message: 'Your backups are encrypted with a key only you have. Until you unlock it (`agentop cloud keys recover`), backups from here stay on this disk only.' },
  },
  'backup.github_migration': {
    pt: { title: 'Seus backups agora vão para a Cloud', message: 'O GitHub parou de receber backups novos; os que já estão em {repo} continuam lá e você pode restaurá-los quando quiser. Se sair da Cloud, o GitHub volta a ser usado.' },
    en: { title: 'Your backups now go to Cloud', message: 'GitHub no longer receives new backups; the ones already in {repo} stay there and you can restore them anytime. If you sign out of Cloud, GitHub is used again.' },
  },
  'backup.cloud_left': {
    pt: { title: 'Este computador saiu da Cloud', message: 'Os próximos backups voltam para o GitHub (se configurado) e para o disco. Entre de novo com `agentop cloud login`.' },
    en: { title: 'This computer is no longer connected to Cloud', message: 'The next backups go to GitHub (if configured) and to this disk. Sign in again with `agentop cloud login`.' },
  },
  'backup.cloud_full': {
    pt: { title: 'Sua Cloud está cheia', message: 'Apagamos o backup mais antigo deste computador para caber o novo; o plano guarda até 15 dias ou 2 GB, o que vier primeiro. {reason}' },
    en: { title: 'Your Cloud is full', message: 'We removed this computer\'s oldest backup to fit the new one; the plan keeps up to 15 days or 2 GB, whichever comes first. {reason}' },
  },
  // RES.1 — the process governor (resources/governor.ts). A stop is said once; an alert once per
  // (process, reason) for as long as it holds. {label} is `agentop mcp`, a helper's name, …
  'hardware.orphan_stopped': {
    pt: { title: 'Processo órfão encerrado', message: '{label} (pid {pid}, {size}) não servia mais ninguém — a sessão dona tinha acabado — e foi encerrado.' },
    en: { title: 'Orphaned process stopped', message: '{label} (pid {pid}, {size}) no longer served anyone — its owner session had ended — and was stopped.' },
  },
  'hardware.process_orphan': {
    pt: { title: 'Processo órfão que você pode encerrar', message: '{label} (pid {pid}, {size}) ficou para trás: quem o iniciou já acabou. Abra Hardware → Recursos e use "Encerrar órfãos".' },
    en: { title: 'Orphaned process you can end', message: '{label} (pid {pid}, {size}) was left behind: whoever started it is gone. Open Hardware → Resources and use "End orphans".' },
  },
  'hardware.helper_stopped': {
    pt: { title: 'Processo auxiliar encerrado', message: '{label} (pid {pid}, {size}) ficou ocioso além do tempo que ele mesmo declarou, ou seu dono acabou, e foi encerrado.' },
    en: { title: 'Helper process stopped', message: '{label} (pid {pid}, {size}) sat idle past its own declared timeout, or its owner ended, and was stopped.' },
  },
  'hardware.process_over_budget': {
    pt: { title: 'Processo acima do orçamento de memória', message: '{label} (pid {pid}) está usando {size} de RAM+swap, acima do limite de {budget}. Abra Hardware → Recursos para a correção.' },
    en: { title: 'Process over its memory budget', message: '{label} (pid {pid}) is using {size} of RAM+swap, over its {budget} budget. Open Hardware → Resources for the fix.' },
  },
  'hardware.memory_critical': {
    pt: { title: 'Memória crítica', message: 'Só {available} de memória livre. O que mais usa memória agora é {label} ({size}). Novas sessões esperam a memória voltar.' },
    en: { title: 'Memory critical', message: 'Only {available} of memory free. Using the most right now: {label} ({size}). New sessions wait until memory recovers.' },
  },
  'hardware.process_stale': {
    pt: { title: 'Processo rodando um binário antigo', message: '{label} (pid {pid}) ainda roda um agentop que uma atualização já substituiu. Abra Hardware → Recursos para a correção.' },
    en: { title: 'Process running an old binary', message: '{label} (pid {pid}) still runs an agentop an upgrade already replaced. Open Hardware → Resources for the fix.' },
  },
  'hardware.mcp_stale': {
    pt: { title: 'Servidores MCP numa versão antiga', message: '{count} servidor(es) MCP de sessões abertas ainda rodam o agentop anterior à atualização. Continuam funcionando; para usar a versão nova, reconecte o MCP na sessão (/mcp) ou reabra-a.' },
    en: { title: 'MCP servers on an old version', message: '{count} MCP server(s) of open sessions still run the agentop from before the upgrade. They keep working; to use the new version, reconnect the MCP in the session (/mcp) or reopen it.' },
  },
  'hardware.spawn_started': {
    pt: { title: 'Sessão da fila iniciada', message: 'Liberou memória e a sessão que estava na fila começou: {label} (esperou {waitedMin} min).' },
    en: { title: 'Queued session started', message: 'Memory freed up and the queued session started: {label} (waited {waitedMin} min).' },
  },
  'hardware.spawn_failed': {
    pt: { title: 'Sessão da fila não iniciou', message: 'Havia memória, mas a sessão da fila não pôde iniciar: {label}. Motivo: {reason}' },
    en: { title: 'Queued session did not start', message: 'There was room, but the queued session could not start: {label}. Reason: {reason}' },
  },
  'hardware.process_spinning': {
    pt: { title: 'Processo sem dono consumindo CPU', message: '{label} (pid {pid}) está com CPU alta e quem o iniciou já não existe. Abra Hardware → Recursos para encerrá-lo.' },
    en: { title: 'Ownerless process burning CPU', message: '{label} (pid {pid}) is using a lot of CPU and whoever started it is gone. Open Hardware → Resources to stop it.' },
  },
  // Raised once per retroactive removal (never once per cycle — the uploader guards the
  // transition), so a rules change that takes several cycles to land is one "removing" toast and
  // one "done", not a stream of them.
  // APP.LENTO: `vigia-desempenho` saw a performance budget stay broken. It changed nothing; the profile
  // it kept (when it could) is the evidence for whoever fixes it.
  'perf.budget_broken': {
    pt: { title: 'O agentistics está lento', message: '{whatPt}. Nada foi reiniciado; um perfil de CPU foi guardado em {profile}.' },
    en: { title: 'agentistics is running slow', message: '{what}. Nothing was restarted; a CPU profile was kept at {profile}.' },
  },
  // Same failure mode COPY.peersTitle had: "will receive your rules" reads as "will apply them".
  // A newly pinned machine is only TOLD when these rules change; whoever owns it decides.
  // Shown once after the page dropped a stale service-worker bundle and reloaded onto the
  // server's own version (`bundleVersion.ts`).
  'app.updated': {
    pt: { title: 'Agentistics atualizado para {version}' },
    en: { title: 'Agentistics updated to {version}' },
  },
  // Raised instead of `app.updated` when the new version has curated release notes: clicking it
  // opens the What's-new modal (`whatsNew/`). `{version}` is the running one, already "v"-prefixed.
  'app.whats_new': {
    pt: { title: 'Atualizado para {version} — clique para ver as novidades' },
    en: { title: 'Updated to {version} — see what\'s new' },
  },
  'app.update_available': {
    pt: { title: 'Atualização disponível', message: 'A versão {version} do Agentistics está pronta. Toque para instalar.' },
    en: { title: 'Update available', message: 'Agentistics {version} is ready. Tap to install.' },
  },
  // The rail's own Hardware icon turning red (right-icon-rail spec, addendum item 6) — client-
  // originated, from `useHardwarePressureWatch`, on the crossing into critical only (never once per
  // poll). Raw `meta.pressures` is localized through `pressureRecommendation` at display time,
  // naming the specific resource and figure ("RAM at 92%"). Old `meta.detail` remains a fallback.
  'hardware.pressure': {
    pt: { title: 'Hardware sob pressão', message: '{detail}.' },
    en: { title: 'Hardware under pressure', message: '{detail}.' },
  },
  // The idle-sessions watch (`useIdleSessions.ts`), fired once per newly-idle batch. `meta` is
  // deliberately LANGUAGE-NEUTRAL — `count` (number), `names` (the first 3 titles joined by ", "),
  // `more` (how many were left out, 0 when none) and `freed` (a pre-formatted amount like "2.1 GB",
  // or absent when unknown) — so a notification fired in one language still reads correctly after
  // the language toggle flips. `{sessionsNoun}`, `{more}` and `{freed}` cannot be plain
  // placeholders: the singular/plural noun, "and N more" and an optional "Frees ~X. " sentence are
  // WORDING, not a bare value, so `resolveNotification` fills them through
  // `idleSessionNoun`/`idleMoreSuffix`/`idleFreedSentence` before the generic pass ever sees them.
  // AUTONOMOUS MODE: a leader's notice to the owner while they are out (`POST /api/away/notice`) — the
  // warning or decision that cannot wait, sent instead of a question that would block the turn.
  // `{text}` is the leader's own sentence (secrets redacted by the server).
  'away.notice': {
    pt: { title: 'Aviso do líder (modo autônomo)', message: '{text}' },
    en: { title: 'Leader notice (autonomous mode)', message: '{text}' },
  },
  'sessions.idle': {
    pt: { title: 'Sessões ociosas', message: '{count} {sessionsNoun} sem mensagem sua há um tempo: {names}{more}. {freed}Clique para revisar.' },
    en: { title: 'Idle sessions', message: '{count} {sessionsNoun} you have not messaged in a while: {names}{more}. {freed}Click to review.' },
  },
  // Client-originated, from the three `/api/fleet/new` callers (`NewSessionModal.tsx`,
  // `SessionsPage.tsx`'s `confirmPresetLaunch`, `DeliveryDetail.tsx`'s `confirmFire`) — raised only
  // when a session was started with `force: true` over the machine's own memory-budget refusal
  // (`spawnAdmission.ts`'s `forcedNote`). `{note}` is the server's own already-localized sentence
  // naming what was overridden (available RAM, swap, per-session cost) — never composed here, the
  // same reason `hardware.pressure`'s `{detail}` is not.
  'sessions.forced_start': {
    pt: { title: 'Sessão iniciada apesar do aviso de memória', message: '{note}' },
    en: { title: 'Session started despite the memory warning', message: '{note}' },
  },
  // Client-originated, from the wizard's NATIVE start (`NewSessionModal.tsx`): the session started but
  // the board refused its filing (a subtask blocked since it was picked, a task deleted meanwhile).
  // `{note}` is `filingSentence`'s already-localized sentence. The session is unfiled, not lost.
  // The wizard's NATIVE first message was refused by the engine (an attachment its provider does not
  // take, …): the session exists; `{note}` is the engine's own sentence.
  'sessions.native_first_message': {
    pt: { title: 'Primeira mensagem não enviada', message: '{note}' },
    en: { title: 'First message not sent', message: '{note}' },
  },
  'sessions.native_unfiled': {
    pt: { title: 'Sessão não arquivada', message: '{note}' },
    en: { title: 'Session not filed', message: '{note}' },
  },
  // The session notifications (`sessionNotifications.ts`): written to the bell from the browser that
  // saw the transition, so the history keeps what the Nay button's card showed (and what
  // do-not-disturb kept quiet). `{name}` is the session's title and `{harness}` the assistant, both
  // already words; `{at}` is never printed — it only makes each occurrence its own row.
  'session.turn_ended': {
    pt: { title: 'Sessão respondeu', message: '{name} ({harness}) terminou o turno e espera por você.' },
    en: { title: 'Session replied', message: '{name} ({harness}) finished its turn and is waiting for you.' },
  },
  'session.needs_approval': {
    pt: { title: 'Sessão pede aprovação', message: '{name} ({harness}) está parada num diálogo esperando você escolher.' },
    en: { title: 'Session needs approval', message: '{name} ({harness}) is stopped on a dialog waiting for you to choose.' },
  },
  'session.stale': {
    pt: { title: 'Sessão sem abrir', message: '{name} ({harness}) espera por você há um tempo e ninguém a abriu.' },
    en: { title: 'Session not opened', message: '{name} ({harness}) has been waiting for you for a while and nobody opened it.' },
  },
  'session.working': {
    pt: { title: 'Sessão trabalhando', message: '{name} ({harness}) voltou a trabalhar.' },
    en: { title: 'Session working', message: '{name} ({harness}) started working again.' },
  },
  'session.exited': {
    pt: { title: 'Sessão encerrada', message: '{name} ({harness}) foi encerrada.' },
    en: { title: 'Session closed', message: '{name} ({harness}) was closed.' },
  },
  'session.muted': {
    pt: { title: 'Sessão silenciada', message: 'As notificações desta sessão foram desativadas.' },
    en: { title: 'Session muted', message: 'Notifications for this session are now off.' },
  },
  // A staged session fired from the task TABLE started, but its filing under the subtask was
  // refused because the subtask is blocked. The session runs either way; this says where it is NOT.
  'tasks.fire_filing_blocked': {
    pt: { title: 'Sessão iniciada, mas não arquivada', message: 'A subtarefa está bloqueada por {blockedBy} — arquive a sessão quando o bloqueio sair.' },
    en: { title: 'Session started, but not filed', message: 'The subtask is blocked by {blockedBy} — file the session once the block lifts.' },
  },
}

/**
 * `sessions.idle`'s `{more}` — "and N more"/"e mais N", never rendered for `more <= 0`.
 *
 * Exported (not inlined into `resolveNotification`) so the wording is one function both this
 * module's placeholder fill and its own test can check — a hand-duplicated "and N more" in two
 * places is how a `{count}` placeholder drifts apart between two copies.
 */
export function idleMoreSuffix(more: number, lang: 'pt' | 'en'): string {
  if (!Number.isFinite(more) || more <= 0) return ''
  return lang === 'pt' ? ` e mais ${more}` : ` and ${more} more`
}

/**
 * `sessions.idle`'s `{freed}` — the optional "this frees ~X" sentence. `null`/absent means the hook
 * could not measure any candidate's memory (`freedBytes` in `@agentistics/core` returns `null` on an
 * empty sample rather than a confident `0`), and the sentence disappears entirely rather than
 * printing "Frees ~. ".
 */
export function idleFreedSentence(freed: string | null | undefined, lang: 'pt' | 'en'): string {
  if (!freed) return ''
  return lang === 'pt' ? `Libera ~${freed}. ` : `Frees ~${freed}. `
}

/** Resolve a notification to display strings in the CURRENT language. Localizes by
 *  `code` (interpolating `meta`, e.g. an HTTP status) and falls back to the raw
 *  title/message baked in at creation time. */
export function resolveNotification(n: AppNotification, lang: 'pt' | 'en'): Localized {
  if (n.code === 'clean.done' || n.code === 'clean.partial') {
    const pt = lang === 'pt'
    const count = (key: string) => Math.max(0, Number(n.meta?.[key]) || 0)
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
    const removed: string[] = []
    const worktrees = count('worktrees'), folders = count('nodeModules')
    if (worktrees) removed.push(plural(worktrees, 'worktree', 'worktrees'))
    if (folders) removed.push(plural(folders, pt ? 'pasta de dependências' : 'dependency folder', pt ? 'pastas de dependências' : 'dependency folders'))
    const parts = [`${String(n.meta?.freed ?? '0 B')} ${pt ? 'liberados' : 'freed'}.`]
    if (removed.length) parts.push(pt ? `Removidos: ${removed.join(' e ')}.` : `Removed: ${removed.join(' and ')}.`)
    const skipped = count('skipped'), errors = count('errors')
    if (skipped) parts.push(pt ? `${plural(skipped, 'item mantido', 'itens mantidos')} por segurança.` : `${plural(skipped, 'item kept', 'items kept')} for safety.`)
    if (errors) parts.push(`${plural(errors, pt ? 'erro' : 'error', pt ? 'erros' : 'errors')}.`)
    return { title: NOTIFICATION_TEXT[n.code]![lang].title, message: parts.join(' ') }
  }
  if (n.code === 'limits.threshold' || n.code === 'limits.exhausted') {
    const m = limitNoticeMeta(n.meta)
    if (m) return limitNoticeText(m, lang)
  }
  if (n.code === 'plan.segment' && typeof n.meta?.harness === 'string') return segmentNoticeText(n.meta.harness, lang)
  const loc = n.code ? NOTIFICATION_TEXT[n.code]?.[lang] : undefined
  if (loc && (n.code === 'loading.startup.running' || n.code === 'loading.journal.running')) {
    return { title: loc.title, message: loadingNotificationDetail(n.code, n.meta, lang) ?? loc.message }
  }
  if (loc && n.code === 'voice.recovered') {
    const duration = typeof n.meta?.durationMs === 'number' ? n.meta.durationMs : 0
    return { title: loc.title.replace('{clock}', formatClock(duration)), message: loc.message }
  }
  // A refused/unanswered board write names WHY: the server's own refusal, or that it could not be reached.
  if (n.code === 'tasks.status_failed' && loc && typeof n.meta?.reason === 'string' && n.meta.reason !== 'write_failed') {
    const pt = lang === 'pt'
    const reason = n.meta.reason
    return { title: loc.title, message: reason === 'network_error'
      ? (pt ? 'O servidor não pôde ser alcançado. A alteração não foi salva.' : 'The server could not be reached. The change was not saved.')
      : (refusalSentence(reason, pt) ?? (pt ? 'O servidor recusou a alteração. Confira os requisitos do status e tente de novo.' : 'The server refused the change. Check the status requirements and try again.')) }
  }
  // A CODE WITH NO TEXT MUST NOT RENDER AS A BLANK CARD.
  //
  // Only `code` + `meta` are stored, so a code this table has not met resolves to empty strings —
  // and both surfaces then draw a card with an icon, a timestamp, a dismiss button and NOTHING to
  // read. It is the worst possible failure for a notification: the product is telling the user
  // something happened and refusing to say what, and it is indistinguishable from a rendering bug.
  //
  // `notificationCoverage.test.ts` makes an unmapped code fail the build, so this should never
  // fire. It exists anyway because that test can only see the codes the server emits TODAY, and a
  // notification stored by a newer build and read by an older one is the case no lint can reach.
  // The code itself is a poor title and an honest one.
  const fallbackTitle = n.code
    ? (lang === 'pt' ? `Evento: ${n.code}` : `Event: ${n.code}`)
    : ''
  let title = loc?.title ?? n.title ?? fallbackTitle
  // Titles carry placeholders too ("Agentistics atualizado para {version}") — fill them like messages.
  if (title && n.meta?.version) title = title.replace('{version}', `v${String(n.meta.version).replace(/^v/, '')}`)
  let message = loc?.message ?? n.message
  if (message && n.code === 'hardware.pressure' && Array.isArray(n.meta?.pressures)) {
    const pressures = n.meta.pressures.filter((p): p is ResourcePressure => p !== null && typeof p === 'object'
      && ['ram', 'disk', 'cpu'].includes(p.resource) && typeof p.pct === 'number' && Number.isFinite(p.pct)
      && ['ok', 'warn', 'critical'].includes(p.level))
    const detail = pressureRecommendation(pressures, lang)
    if (detail) message = message.replace('{detail}', detail)
  }
  // Interpolate {version} from meta (e.g. "A new version ({version}) is available").
  if (message && n.meta?.version) {
    message = message.replace('{version}', `v${String(n.meta.version).replace(/^v/, '')}`)
  }
  // Interpolate {count} from meta (the retroactive-removal notifications).
  if (message && n.meta?.count !== undefined) {
    message = message.replace('{count}', String(n.meta.count))
  }
  // sessions.idle's {sessionsNoun}/{more}/{freed}: WORDING, not a bare value, so they are composed
  // here rather than left to the generic pass below — see idleSessionNoun/idleMoreSuffix/
  // idleFreedSentence for why. `{sessionsNoun}` is the proper singular/plural noun for `count`
  // ("session"/"sessions", "sessão"/"sessões") — the literal "{count} session(s)" this replaced
  // never read right for a single idle session.
  if (message && n.code === 'sessions.idle') {
    const count = typeof n.meta?.count === 'number' ? n.meta.count : 0
    message = message.replace('{sessionsNoun}', idleSessionNoun(count, lang))
    const more = typeof n.meta?.more === 'number' ? n.meta.more : 0
    message = message.replace('{more}', idleMoreSuffix(more, lang))
    const freed = typeof n.meta?.freed === 'string' ? n.meta.freed : null
    message = message.replace('{freed}', idleFreedSentence(freed, lang))
  }

  if (message && n.code === 'env.cleaned') {
    const freed = typeof n.meta?.freed === 'number' && n.meta.freed > 0 ? ` · ${bytesText(n.meta.freed, lang)} ${lang === 'pt' ? 'liberados' : 'freed'}` : ''
    message = message.replace('{freed}', () => freed).replace('{copy}', n.meta?.copy === true ? (lang === 'pt' ? ' · cópia de segurança conferida' : ' · safety copy verified') : '')
  }

  if (message && n.code === 'retire.expired') {
    const reasons = Array.isArray(n.meta?.reasons) && n.meta.reasons.length
      ? n.meta.reasons : [n.meta?.reason ?? 'deadline']
    const fallback = lang === 'pt' ? 'não foi possível confirmar o encerramento seguro' : 'safe retirement could not be confirmed'
    message = message.replace('{reason}', reasons.map(code => RETIRE_REASON_TEXT[String(code)]?.[lang] ?? fallback).join('; '))
  }

  // account.auto_*: composed here so the viewer's language wins, and so a stored notice can never print an id or a raw
  // error (an unnamed session or account is said in words; the reason is one of the closed sentences).
  let values = n.meta
  if (message && n.code?.startsWith('account.auto_')) {
    const str = (k: string) => typeof n.meta?.[k] === 'string' ? n.meta[k] as string : ''
    const session = str('session')
    values = {
      ...n.meta,
      who: noticeSubject(lang, session === str('id') || /^(?:[0-9a-f]{10,}|[0-9a-f-]{36})$/i.test(session) ? '' : session, str('harness') || undefined),
      from: accountName(lang, str('from')),
      to: accountName(lang, str('to')),
      reason: switchFailureSentence(lang, str('reasonKind'), str('outcome')),
    }
  }

  // EVERY remaining {placeholder}, from `meta` under the same name.
  //
  // The cases above are the ones that TRANSFORM their value — a `v` prefix, a fallback noun when
  // the fact is missing, a whole different sentence for the peer codes — and they run first so
  // this never overrides them. What was missing was the ordinary case, and its absence was a bug
  // factory: interpolation was a hand-written list, so every new code with a new placeholder
  // shipped showing its own braces. Seen on screen as "Salvando {layers}." and "Motivo: {reason}".
  //
  // A placeholder with NO value in `meta` is LEFT ALONE rather than replaced: printing the word
  // `undefined` inside a sentence a person reads is worse than a visible brace, because it looks
  // like the value.
  if (message && values) {
    const meta = values
    message = message.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (whole, key: string) => {
      const v = meta[key]
      return v === undefined || v === null ? whole : String(v)
    })
  }
  return { title, message }
}

/**
 * Where a notification LEADS, or `null` when it is only news.
 *
 * PURE and total: an unknown code leads nowhere rather than to a screen that does not exist.
 */
export function notificationLink(n: Pick<AppNotification, 'code' | 'meta'>): string | null {
  // A session notification leads to the session itself.
  if (n.code?.startsWith('session.')) {
    const sid = String(n.meta?.sessionId ?? '').trim()
    return sid ? `/sessions/${encodeURIComponent(sid)}` : null
  }
  if (n.code === 'env.cleaned') { const sid = String(n.meta?.session ?? '').trim(); return sid ? `/sessions/${encodeURIComponent(sid)}` : null }
  // A delivery waiting for review with no leader leads to its card on the Live (the one-click action lives there).
  if (n.code === 'delivery.orphan-review') {
    const key = String(n.meta?.key ?? '').trim()
    return key ? liveDeepLink({ card: key }) : null
  }
  if (n.code === 'delivery.orphan-review-many') return liveDeepLink({ orphans: true })
  return null
}

/**
 * PERSISTENCE — the server is the source of truth.
 *
 * The history lives on the machine at ~/.agentistics/notifications*.json and
 * is reached over /api/notifications. It is deliberately NOT localStorage: the bell is the user's
 * inbox, and opening the dashboard from a phone has to show the same notifications the desktop
 * shows — a per-browser store would always start empty there.
 *
 * The in-memory list below is a CACHE of the server's list, replaced by every response. Ids are
 * minted by the server, which is what lets a phone dismiss the same row the desktop is showing.
 * Only `code` + `meta` are ever stored — never the rendered text — so `resolveNotification` keeps
 * localizing at render time and the language toggle still re-translates old notifications.
 */
const API = '/api/notifications'

// External store — a single immutable array reference that changes on every mutation,
// so useSyncExternalStore re-renders subscribers without extra bookkeeping.
let items: AppNotification[] = []
/** What the bell and the toasts SHOW: `items` minus the categories turned off in Settings. */
let visible: AppNotification[] = []
let muted: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function emit() {
  const launched = cloudLaunched()
  visible = items.filter(n => !notificationMuted(n.code, muted) && !cloudNoticeHidden(n.code, launched))
  for (const l of listeners) l()
}

/** The categories turned off (`NotificationSettings.mutedCategories`); set by `sessionNotifications.ts`. */
export function setMutedCategories(ids: readonly string[]): void {
  const next = new Set(ids)
  if (next.size === muted.size && [...next].every(x => muted.has(x))) return
  muted = next
  emit()
}

/** Rows an older version left in the history that no surface shows any more (the usage notice is a modal now). */
const RETIRED_CODES: ReadonlySet<string> = new Set(['telemetry.first_use'])

/** Replace the cache with the server's list. Every endpoint answers with the full list, so one
 *  code path covers add / read / dismiss / clear and two devices converge on the same state. */
function apply(next: unknown): void {
  if (!Array.isArray(next)) return
  const valid = next.filter((x): x is AppNotification =>
    !!x && typeof x === 'object'
    && !RETIRED_CODES.has((x as AppNotification).code ?? '')
    && typeof (x as AppNotification).id === 'string'
    && typeof (x as AppNotification).ts === 'number'
    && typeof (x as AppNotification).type === 'string')
  const incoming = valid.map(x => ({ ...x, read: x.read === true }))
  // APP.LENTO: the bell refreshes on every SSE notification, and the answer is usually the list it
  // already has. A new array re-rendered every subscriber (the whole Sessions workspace among them,
  // a ~300 ms long task) for nothing; an identical answer now keeps the identity and emits nothing.
  if (incoming.length === items.length && JSON.stringify(incoming) === JSON.stringify(items)) return
  items = incoming
  emit()
}

async function call(init?: RequestInit, query = ''): Promise<void> {
  try {
    const r = await fetch(`${API}${query}`, init)
    if (!r.ok) return
    apply(await r.json())
  } catch {
    // Server unreachable (offline, restarting). The cache keeps rendering what it has; the next
    // refresh reconciles. Never throws — a failed bell must not break the page.
  }
}

/** Load the history from the server. Called on mount and whenever an SSE notification arrives. */
export async function refreshNotifications(): Promise<void> {
  await call()
}

/**
 * Add a notification. Client-originated only (an update detected in the browser, a failed request): notifications the SERVER raises are already persisted by broadcastNotification, and
 * the client just refreshes when the SSE event lands — otherwise every open tab would re-report
 * the same event.
 *
 * De-dupe happens server-side against the whole history, read items included, so the same event
 * re-reported on every page load updates one row instead of stacking copies.
 *
 * Pass a `code` for render-time i18n, or raw title/message for already-localized copy.
 */
export function pushNotification(n: {
  type: NotificationType
  code?: string
  meta?: Record<string, unknown>
  title?: string
  message?: string
}): void {
  void call({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(n),
  })
}

/**
 * Feedback that must reach the existing toast even when the server is unreachable.
 *
 * It is PERSISTED first (the server is the bell's source of truth: every refresh replaces the
 * in-memory list with the server's, so a purely local entry vanished from the bell — and could
 * lose the race against that refresh before the toast saw it). The toast then comes from the
 * server's answer, once. Only when the server cannot take it does the entry live locally.
 */
export function pushLocalNotification(n: Parameters<typeof pushNotification>[0]): void {
  const local = () => apply([{ ...n, id: crypto.randomUUID(), ts: Date.now(), read: false }, ...items])
  void (async () => {
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(n) })
      if (!r.ok) return local()
      const list: unknown = await r.json()
      if (!Array.isArray(list)) return local()
      apply(list)
    } catch { local() }
  })()
}

export function markAllRead(): void {
  if (!items.some(x => !x.read)) return
  // Optimistic: the badge clears the instant the panel opens, then the server response confirms.
  items = items.map(x => (x.read ? x : { ...x, read: true }))
  emit()
  void call({ method: 'PATCH' })
}

/** Remove ONE notification. */
export function dismissNotification(id: string): void {
  const next = items.filter(x => x.id !== id)
  if (next.length !== items.length) { items = next; emit() }
  void call({ method: 'DELETE' }, `?id=${encodeURIComponent(id)}`)
}

/** Remove every notification. */
export function clearNotifications(): void {
  if (items.length > 0) { items = []; emit() }
  void call({ method: 'DELETE' })
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Non-reactive snapshot of the cached list (newest first) — for tests and for callers outside
 *  React. Components must use `useNotifications()` so they re-render on change. */
export function readNotifications(): AppNotification[] {
  return items
}

/** Reactive count of the unread notifications to SHOW — re-renders only when the NUMBER changes. */
export function useUnreadNotificationCount(): number {
  const count = () => visible.reduce((n, x) => n + (x.read ? 0 : 1), 0)
  return useSyncExternalStore(subscribe, count, count)
}

/** Reactive list of the notifications to SHOW (newest first) — muted categories left out. */
export function useNotifications(): AppNotification[] {
  return useSyncExternalStore(subscribe, () => visible, () => visible)
}
