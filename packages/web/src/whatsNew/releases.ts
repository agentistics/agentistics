/**
 * releases.ts — the curated "what's new" copy, one entry per release worth telling a person about.
 *
 * Source of truth for the modal opened from the "Updated to vX" notification. It is hand-written on
 * purpose: only changes a person can notice belong here (no refactors, tests or internal plumbing),
 * 3–8 short plain-language lines per group, in both languages. A version with no entry announces
 * nothing. EVERY RELEASE ADDS ITS ENTRY IN THE SAME COMMIT (CLAUDE.md release checklist).
 *
 * Agentistics Cloud pieces ship a little at a time and are not usable until the Cloud launches, so
 * they add NO line here until then (owner, 2026-11-29). A release whose only changes are such pieces
 * ships an `internal: true` entry: it announces nothing, yet still counts as the shipped version's
 * own entry. `releases.test.ts` refuses a line that announces a Cloud feature.
 */
export interface Line { pt: string; en: string }
export interface ReleaseNotes {
  features: Line[]
  fixes: Line[]
  /** Nothing a person can use yet (e.g. a Cloud-only release): carries no lines, announces nothing. */
  internal?: true
}

export const RELEASES: Record<string, ReleaseNotes> = {
  '2.275.0': {
    features: [
      { pt: 'Modelos 3D com acabamento melhor: relevo e brilho dos materiais, céu realista, reflexos, partículas, luz com volume, borrão de movimento e ajuste de cor. Cada efeito entra só quando combina com o que você pediu.', en: 'Better-looking 3D models: surface relief and sheen, realistic skies, reflections, particles, volumetric light, motion blur and colour grading. Each effect is used only when it suits what you asked for.' },
      { pt: 'O Estúdio 3D oficial agora vem com o agentop e abre igual em qualquer computador.', en: 'The official 3D Studio now ships with agentop and opens the same on any computer.' },
    ],
    fixes: [
      { pt: 'O texto interno dos pacotes não aparece mais no chat das sessões; no lugar fica um aviso curto.', en: 'The internal text of the packs no longer shows in the session chat; a short notice takes its place.' },
      { pt: 'O agentop não lê mais os arquivos .env e bunfig.toml da pasta onde é aberto. Se você usava um deles para configurar o agentop, defina as variáveis no ambiente.', en: 'agentop no longer reads the .env and bunfig.toml files of the folder it is opened in. If you used one of them to configure agentop, set the variables in the environment.' },
    ],
  },
  '2.274.0': {
    features: [],
    fixes: [
      { pt: 'Melhorias internas de estabilidade e preparação para recursos futuros.', en: 'Internal stability improvements and groundwork for future features.' },
    ],
  },
  '2.273.0': {
    features: [
      { pt: 'A Visão geral ganhou cara nova: horas dos agentes, a corrida entre assistentes e todas as métricas numa grade só, com as tarefas entregues no período. Em Ajustes › Preferências há uma tela de início experimental, desligada por padrão.', en: 'The Overview has a new look: agent hours, the assistants race and every metric in one grid, with the tasks delivered in the period. Settings › Preferences has an experimental home screen, off by default.' },
    ],
    fixes: [],
  },
  '2.272.0': {
    features: [
      { pt: 'O custo das sessões ficou mais preciso: cada conta é cobrada pelo seu tipo de plano e com os ajustes de preço de cada provedor. No chat, o resumo das ferramentas voltou a ser só uma linha, sem a faixa colorida. O Benchmark acompanha o quadro de tarefas sem mexer nele.', en: 'Session costs are more accurate: each account is priced by its plan type and each provider\'s price adjustments. In the chat, the tool summary is a single line again, without the coloured strip. The Benchmark follows the task board without changing it.' },
    ],
    fixes: [],
  },
  '2.271.0': {
    features: [
      { pt: 'O agentop abre mais rápido e a Visão geral não mostra mais números provisórios antes de carregar; commits e arquivos aparecem formatados.', en: 'agentop opens faster and the Overview no longer shows provisional numbers before loading; commits and files are formatted.' },
      { pt: 'A tela Assistentes de IA foi para Uso, com instalar, atualizar e entrar à vista, e Ajustes › Dados e fontes ficou mais clara. No chat, as ações do assistente aparecem numa linha viva que vira um resumo com a sequência de passos.', en: 'The AI assistants screen moved into Usage, with install, update and sign-in in view, and Settings › Data and sources is clearer. In the chat, the assistant\'s actions show as a live line that turns into a summary with the sequence of steps.' },
    ],
    fixes: [
      { pt: 'Correções do Benchmark e aviso quando o acesso pelo Tailscale falha.', en: 'Benchmark fixes and a notice when access over Tailscale fails.' },
    ],
  },
  '2.270.0': {
    features: [
      { pt: 'Nova sessão em uma tela só: escreva o pedido, confira assistente, modelo, permissões, pasta e tarefa numa linha e comece. O título sai da mensagem, a folga do plano aparece em cada conta e Enter inicia.', en: 'New session on a single screen: write the request, check assistant, model, permissions, folder and task on one line and start. The title comes from the message, plan headroom shows on each account and Enter starts.' },
    ],
    fixes: [],
  },
  '2.269.0': {
    features: [
      { pt: 'Visão geral: o card de tokens mostra, de brincadeira, quanto isso daria em água, árvores e energia.', en: 'Overview: the tokens card playfully shows what that adds up to in water, trees and energy.' },
      { pt: 'Contas dos assistentes são reconhecidas sozinhas (inclusive Gemini e Kimi com chave).', en: 'Assistant accounts are detected on their own (including Gemini and Kimi with a key).' },
      { pt: 'Live mais limpo: saem as colunas Revisão do líder e Sem líder.', en: 'A cleaner Live: the Leader review and No leader columns are gone.' },
    ],
    fixes: [],
  },
  '2.268.2': {
    features: [],
    fixes: [
      { pt: 'Sessões do Hermes e do OpenCode: o título digitado não some mais, o rodapé não se sobrepõe, dá para duplicar a sessão do Hermes e atualizar o Hermes, e o OpenCode 2.2.5 ou mais novo ganha a escolha de esforço.', en: 'Hermes and OpenCode sessions: a typed title no longer disappears, the footer no longer overlaps, Hermes sessions can be forked and Hermes updated, and OpenCode 2.2.5 or newer gets the effort picker.' },
    ],
  },
  '2.268.1': {
    features: [],
    fixes: [
      { pt: 'No cofre, cada aparelho é reconhecido pelo seu próprio cadastro (o Mac não aparece mais como celular).', en: 'In the vault, each device is recognised by its own enrolment (a Mac no longer shows up as the phone).' },
    ],
  },
  '2.268.0': {
    features: [
      { pt: 'O agente pode mostrar no chat uma imagem de fora da pasta de trabalho, com proteção para arquivos sensíveis.', en: 'The agent can show an image from outside the workspace in the chat, with sensitive files protected.' },
    ],
    fixes: [],
  },
  '2.267.10': {
    features: [],
    fixes: [
      { pt: 'Fila de trabalhos pesados mais robusta e testável em ambiente isolado.', en: 'Sturdier heavy-job queue that can be tested in isolation.' },
    ],
  },
  '2.267.9': {
    features: [],
    fixes: [
      { pt: 'Trabalhos pesados entram na primeira vaga livre.', en: 'Heavy jobs take the first free slot.' },
      { pt: 'Evidências de entrega olham o repositório certo da sessão.', en: "Delivery evidence reads the session's own repository." },
    ],
  },
  '2.267.8': {
    features: [],
    fixes: [
      { pt: 'Métricas sempre salvas, sem modo para escolher.', en: 'Metrics are always saved; no mode to choose.' },
      { pt: 'Comandos e skills do OpenCode e do Hermes na barra "/".', en: 'OpenCode and Hermes commands and skills in the "/" menu.' },
    ],
  },
  '2.267.7': {
    features: [],
    fixes: [
      { pt: 'Avisos de carregamento, áudio recuperado e memória no idioma da interface.', en: 'Loading, recovered audio and memory notices follow the interface language.' },
      { pt: 'Nomes legíveis das ferramentas nas Métricas.', en: 'Readable tool names in Metrics.' },
    ],
  },
  '2.267.6': {
    features: [],
    fixes: [
      { pt: 'Nomes das ferramentas em português no chat.', en: 'Tool names in your language in chat.' },
      { pt: 'Aviso de carregamento no idioma da interface.', en: 'Loading notice follows the interface language.' },
    ],
  },
  '2.267.5': {
    features: [],
    fixes: [{
      pt: 'Tempo das ferramentas no chat mais fiel e nomes legíveis.',
      en: 'More accurate tool timing in chat and readable tool names.',
    }],
  },
  '2.267.4': {
    features: [],
    fixes: [{
      pt: 'Nomes legíveis na fila de tarefas.',
      en: 'Readable names in the task queue.',
    }, {
      pt: 'Correções internas de estabilidade.',
      en: 'Internal stability fixes.',
    }],
  },
  '2.267.3': {
    features: [],
    fixes: [{
      pt: 'Textos de atividade mais claros.',
      en: 'Clearer activity texts.',
    }, {
      pt: 'Correções internas de estabilidade.',
      en: 'Internal stability fixes.',
    }],
  },
  '2.267.2': {
    features: [],
    fixes: [{
      pt: 'Textos em português e pequenos ajustes de toque.',
      en: 'Portuguese labels and small touch fixes.',
    }, {
      pt: 'Correções internas de estabilidade.',
      en: 'Internal stability fixes.',
    }],
  },
  '2.267.1': {
    features: [],
    fixes: [{
      pt: 'Correções internas de estabilidade.',
      en: 'Internal stability fixes.',
    }, {
      pt: 'Novo pacote de identidade de marca.',
      en: 'New brand identity pack.',
    }],
  },
  '2.267.0': {
    features: [],
    fixes: [{
      pt: 'Melhorias internas de segurança e estabilidade.',
      en: 'Internal security and stability improvements.',
    }],
  },
  // Nothing user-visible changes in this release: it only hardens how a credential is stored.
  '2.266.1': {
    features: [],
    fixes: [{
      pt: 'A lista de uso dos planos agora mostra o nome da conta em destaque e o tipo de plano logo abaixo.',
      en: 'The plan usage list now shows the account name first, with the plan type below it.',
    }, {
      pt: 'Um rascunho de áudio cujo som foi perdido agora explica o que houve e pode ser removido, em vez de o botão Enviar não fazer nada.',
      en: 'A voice draft whose sound was lost now explains why and can be removed, instead of the Send button doing nothing.',
    }],
  },
  '2.266.0': { features: [], fixes: [], internal: true },
  // Nothing about the Cloud is announced until it launches (owner, 2026-12-17): this release only
  // carries the cloud-side hardening and hides the Cloud's entries, so it announces nothing.
  '2.265.1': { features: [], fixes: [], internal: true },
  '2.265.0': {
    features: [],
    fixes: [{
      pt: 'Passagens de líder e briefs de worker agora aparecem como um cartão recolhido, e não mais como uma mensagem sua.',
      en: 'Leader handoffs and worker briefs now show as a collapsed card instead of a message from you.',
    }],
  },
  'PRÓXIMA': {
    features: [
      {
        pt: 'Quando um agente entrega o trabalho e a sessão dele é encerrada, a cópia de trabalho (worktree) já publicada e sem nada pendente é removida sozinha. A branch continua existindo.',
        en: 'When an agent hands its work back and its session is closed, its working copy (worktree) is removed on its own once merged and with nothing pending. The branch stays.',
      },
      {
        pt: 'Quando o disco está quase cheio, você e as sessões líder recebem um aviso dizendo quanto a limpeza segura liberaria. Nada é apagado sem a sua confirmação.',
        en: 'When the disk is nearly full, you and the leader sessions get a notice saying how much a safe cleanup would free. Nothing is deleted without your confirmation.',
      },
    ],
    fixes: [
      {
        pt: 'A limpeza agora reconhece trabalho mesclado por um pull request em um commit só. Trabalho publicado mas não mesclado só sai depois de 30 dias parado, com uma cópia dos commits guardada antes.',
        en: 'Cleanup now recognises work merged by a single squashed pull request. Published but unmerged work goes only after 30 idle days, with a copy of its commits saved first.',
      },
      {
        pt: 'A limpeza mantém por 3 dias o trabalho recém-mesclado, a não ser que a sessão dona já tenha sido encerrada. E, se ela desistir de apagar uma pasta, nada dentro dela é apagado antes.',
        en: 'Cleanup keeps freshly merged work for 3 days unless the session that owned it has been closed. When it backs off from a folder, nothing inside has been deleted first.',
      },
    ],
  },
  '2.264.0': { features: [], fixes: [], internal: true },
  '2.263.0': {
    features: [{
      pt: 'A caixa de mensagem avisa antes de enviar uma chave ou token colado por engano, com opções para remover, guardar no Cofre ou enviar mesmo assim.',
      en: 'The message box warns before sending a pasted key or token, with options to remove it, store it in the Vault or send anyway.',
    }],
    fixes: [],
  },
  '2.262.4': {
    features: [],
    fixes: [{
      pt: 'Pedir ajuda (--help ou -h) a qualquer comando do terminal que altera algo, em qualquer posição, só mostra a ajuda e nunca executa a ação.',
      en: 'Asking any terminal command that changes something for help (--help or -h), in any position, only prints the help and never runs the action.',
    }],
  },
  '2.262.3': {
    features: [],
    fixes: [{
      pt: 'O instalador do Windows volta a ser publicado a cada versão.',
      en: 'The Windows installer is published with every release again.',
    }, {
      pt: 'Pedir ajuda (--help ou -h) a qualquer comando de fluxo no terminal só mostra a ajuda, em qualquer posição, e nunca executa a ação.',
      en: 'Asking any flow command for help (--help or -h) in the terminal only prints the help, in any position, and never runs the action.',
    }],
  },
  '2.262.2': {
    features: [],
    fixes: [{
      pt: 'Uma mensagem que você envia fica guardada até a sessão confirmar que recebeu, e não se perde se o programa ou o computador cair.',
      en: 'A message you send is kept until the session confirms it, and is not lost if the app or the computer goes down.',
    }, {
      pt: 'Cada mensagem ainda não entregue mostra um só estado: na fila, aguardando confirmação ou ainda não enviada, com um botão para reenviar.',
      en: 'Each message not yet delivered shows a single state: queued, awaiting confirmation or not sent yet, with one button to resend.',
    }, {
      pt: 'Com pouca memória, o trabalho de fundo espera um pouco em vez de pesar ainda mais na máquina.',
      en: 'When memory runs low, background work waits a little instead of loading the machine even more.',
    }, {
      pt: 'Pedir ajuda (--help) a um fluxo no terminal agora só mostra a ajuda e não executa nada.',
      en: 'Asking a flow for help (--help) in the terminal now only prints the help and runs nothing.',
    }],
  },
  '2.262.1': {
    features: [],
    fixes: [{
      pt: 'A limpeza de disco agora roda sempre, com ou sem Docker, e nunca apaga uma pasta com trabalho que ainda não foi enviado.',
      en: 'Disk cleanup now always runs, with or without Docker, and never removes a folder holding work that has not been pushed yet.',
    }, {
      pt: 'A limpeza pode ser ligada, desligada ou executada pelo terminal mesmo com os fluxos experimentais desligados.',
      en: 'Cleanup can be turned on, off or run from the terminal even with experimental flows turned off.',
    }],
  },
  '2.262.0': {
    features: [{
      pt: 'Aprovar um visualizador agora exige confirmar um código de 6 dígitos nos dois lados, e você pode revogar um visualizador aprovado quando quiser.',
      en: 'Approving a viewer now takes confirming a 6-digit code on both sides, and you can revoke an approved viewer whenever you want.',
    }, {
      pt: 'Um visualizador remoto aprovado pode abrir as páginas de leitura desta máquina (continua desligado por padrão).',
      en: 'An approved remote viewer can open this machine\'s read-only pages (still off by default).',
    }],
    fixes: [],
  },
  '2.261.0': { features: [], fixes: [], internal: true },
  '2.260.0': {
    features: [],
    fixes: [{
      pt: 'Reabrir a janela de provedores mantém as conexões disponíveis mesmo quando alguns logos não carregam.',
      en: 'Reopening the providers window keeps connections available even when some logos cannot load.',
    }],
  },
  '2.259.1': {
    features: [],
    fixes: [{
      pt: 'No painel MCP do Claude, uma referência do cofre em cabeçalho de servidor remoto agora é recusada com orientação para usar um servidor local com a variável do cofre.',
      en: 'In the Claude MCP panel, a vault reference in a remote server header is now refused with guidance to use a local server with the vault variable.',
    }, {
      pt: 'Ao conectar um provedor personalizado, a escolha de "Usar em" no último passo agora é respeitada.',
      en: 'When connecting a custom provider, the "Use in" choice on the last step is now respected.',
    }, {
      pt: 'Abrir a janela de provedores várias vezes não bloqueia mais a conexão com "Too many attempts".',
      en: 'Opening the providers window many times no longer blocks the connection with "Too many attempts".',
    }, {
      pt: 'Uma sessão sem líder não mostra mais um erro no seu painel.',
      en: 'A session without a leader no longer shows an error in its panel.',
    }, {
      pt: 'Em "Criar uma tarefa", os menus de Tipo e Status agora abrem na frente do diálogo e podem ser escolhidos.',
      en: 'In "Create a task", the Type and Status menus now open in front of the dialog and can be picked.',
    }],
  },
  '2.259.0': {
    features: [{
      pt: 'Uma conexão de provedor pode ser adicionada a outro assistente (como OpenCode ou Hermes) com um clique, sem colar a chave de novo.',
      en: 'A provider connection can be added to another assistant (such as OpenCode or Hermes) in one click, without pasting the key again.',
    }, {
      pt: 'O painel MCP da sessão agora funciona também em sessões OpenCode e Hermes: listar, adicionar, editar, remover e testar os servidores de cada uma. O valor de uma referência do cofre não é gravado nos arquivos.',
      en: 'The session MCP panel now works for OpenCode and Hermes sessions too: list, add, edit, remove and test each one\'s servers. The value behind a vault reference is not written to their files.',
    }],
    fixes: [{
      pt: 'Com o uso no terminal ligado, o OpenCode fora do agentistics passa a reconhecer o provedor personalizado.',
      en: 'With terminal use turned on, OpenCode outside agentistics now recognizes your custom provider.',
    }],
  },
  // Cloud UI groundwork (inert until the Cloud launches) and the machine audit: announces nothing.
  // The tab list button left in 2.254.1 (4a177d274), so it is not announced again here.
  '2.258.0': { features: [], fixes: [], internal: true },
  // Cloud-only hardening (org/workspace vault names, the grant's /end, the host slot): announces nothing.
  '2.257.1': { features: [], fixes: [], internal: true },
  '2.257.0': {
    features: [{
      pt: 'Base do cofre da organização e do workspace: as sessões já entendem referências org., ws. e me., e os nomes que começam assim ficam reservados no cofre pessoal.',
      en: 'Groundwork for organization and workspace vaults: sessions understand org., ws. and me. references, and personal vault names starting with them are reserved.',
    }],
    fixes: [],
  },
  '2.256.1': {
    features: [],
    fixes: [{
      pt: 'O aviso de telemetria não é mais um pop-up no canto: uma única janela pergunta uma vez, e nada a mais é enviado até você dizer sim.',
      en: 'The telemetry notice is no longer a corner pop-up: a single window asks once, and nothing extra is sent until you say yes.',
    }],
  },
  '2.256.0': {
    features: [{
      pt: 'Hermes funciona de primeira pela tela: instalar, conectar um provedor de IA e começar a conversar.',
      en: 'Hermes now works on first run from the screen: install it, connect an AI provider and start chatting.',
    }, {
      pt: 'Pacote de personagem 3D: a renderização ficou mais estável e ele informa quanto tempo cada render levou.',
      en: '3D character pack: a more stable render route, and it reports how long renders take.',
    }],
    fixes: [{
      pt: 'Hermes sem provedor agora diz o motivo e oferece "Conectar provedor".',
      en: 'Hermes with no provider now says so and offers "Connect a provider".',
    }, {
      pt: 'Um assistente recém-instalado aparece na hora.',
      en: 'A newly installed assistant shows up at once.',
    }, {
      pt: 'Quando o Hermes não aceita um provedor personalizado, a tela avisa em vez de dizer que conectou.',
      en: 'When Hermes does not accept a custom provider, the screen says so instead of showing it as connected.',
    }],
  },
  '2.255.1': {
    features: [],
    fixes: [{
      pt: 'Só vale com a opção experimental do Docker ligada: interromper um comando agora remove a caixa Docker dele, em vez de deixá-la para trás.',
      en: 'Only matters with the experimental Docker option on: interrupting a command now removes its Docker box instead of leaving it behind.',
    }],
  },
  '2.255.0': {
    features: [{
      pt: 'Experimental, desligado por padrão: com o Docker escolhido, cada comando de um agente roda numa caixa Docker descartável, sem rede e sem ver os seus arquivos fora do projeto nem as suas chaves.',
      en: 'Experimental, off by default: with Docker chosen, each command an agent runs goes into a disposable Docker box, with no network and no view of your files outside the project or of your keys.',
    }],
    fixes: [],
  },
  '2.254.2': {
    features: [],
    fixes: [{
      pt: 'Atualização: a versão baixada não é mais recusada por demorar a responder; se algo falhar, a tela diz o que houve.',
      en: 'Updating: a downloaded version is no longer refused for answering slowly; if something fails, the screen says what happened.',
    }, {
      pt: 'Uso dos planos: o quadro abre colado em cima do botão, sem cobrir a conversa.',
      en: 'Plan usage: the panel opens right above its button, without covering the conversation.',
    }, {
      pt: 'Abas de sessão: saiu o botão de lista no começo da faixa; fechar as outras, as encerradas ou todas fica no clique direito da aba.',
      en: 'Session tabs: the list button at the start of the strip is gone; closing the others, the ended ones or all of them is on the tab’s right-click.',
    }],
  },
  '2.254.1': {
    features: [],
    fixes: [{
      pt: 'Os avisos de tarefa atrasada foram desligados: a 2.254.0 mandava um por tarefa, para as sessões e para o sino. O quadro e o Calendário continuam mostrando o que está atrasado.',
      en: 'Late-task notices are turned off: 2.254.0 sent one per task, to the sessions and to the bell. The board and the Calendar still show what is late.',
    }],
  },
  '2.254.0': {
    features: [{
      pt: 'Calendário: quando uma tarefa passa do prazo, o líder é avisado e reage; para mudar uma data atrasada é preciso dizer o motivo.',
      en: 'Calendar: when a task passes its due date, its leader is told and reacts; moving a late date now needs a reason.',
    }],
    fixes: [{
      pt: 'Calendário: estimativa vencida aparece como aviso (não como atraso), o cronograma mostra o prazo de cada peça e, no celular, a folha fica acima da barra inferior.',
      en: 'Calendar: a passed estimate shows as a warning (not as late), the schedule shows each piece\'s due day and, on a phone, the sheet sits above the bottom bar.',
    }, {
      pt: 'Aba Uso: assistentes desinstalados não aparecem mais, e cada provedor configurado no OpenCode aparece como uma conta com seu saldo.',
      en: 'Usage tab: uninstalled assistants no longer show up, and each provider configured in OpenCode shows as an account with its balance.',
    }, {
      pt: 'O navegador pessoal abre livre, sem pedir o Cofre, também no celular pela sua rede privada; sessões de agente continuam sem acesso a ele.',
      en: 'The personal browser opens freely, without asking for the Vault, also on your phone over your private network; agent sessions still cannot use it.',
    }, {
      pt: 'Telemetria: execuções de teste ficam em silêncio e, ao desinstalar, o agentistics se despede e para de enviar.',
      en: 'Telemetry: test runs stay silent and, on uninstall, agentistics says goodbye and stops sending.',
    }],
  },
  '2.253.3': {
    features: [],
    fixes: [{
      pt: 'Uma sessão do OpenCode que não abre em 90 segundos agora para e diz em qual passo travou.',
      en: 'An OpenCode session that does not open within 90 seconds now stops and says which step it was stuck on.',
    }, {
      pt: 'Depois de levar uma sessão do OpenCode para o terminal, há o botão "Voltar ao chat" e o histórico continua legível.',
      en: 'After moving an OpenCode session to the terminal, there is a "Back to chat" button and the history stays readable.',
    }, {
      pt: 'Uma sessão do OpenCode iniciada pela linha de comando volta a ser assumida pelo app: no modo "Sem perguntas" ela não fica mais parada esperando permissão.',
      en: 'An OpenCode session started from the command line is picked up by the app again: in "No questions" mode it no longer sits waiting for permission.',
    }, {
      pt: 'Ao conectar um provedor, a mensagem agora diz se o problema é o formato da chave ou uma falha ao salvar.',
      en: 'When connecting a provider, the message now says whether the problem is the key format or a failure to save.',
    }, {
      pt: 'A lista de sessões ficou mais resistente a travamentos quando uma sessão não responde.',
      en: 'The session list is more resistant to freezing when a session does not respond.',
    }, {
      pt: 'A sessão líder não é mais acordada a cada aviso de progresso dos workers: os avisos ficam numa fila e são lidos juntos.',
      en: 'A leader session is no longer woken by every progress notice from its workers: notices wait in a queue and are read together.',
    }, {
      pt: 'Pacotes atualizados, agora organizados por categoria.',
      en: 'Updated packs, now organised by category.',
    }],
  },
  '2.253.2': {
    features: [],
    fixes: [{
      pt: 'Motor mais estável: retorno mais rápido nas conversas ao vivo e instalação local mais confiável em mais sistemas.',
      en: 'Steadier engine: faster feedback in live conversations and a more reliable local install on more systems.',
    }, {
      pt: 'O agentistics não trava mais a lista de sessões quando uma sessão demora para reconectar, e uma reconexão abandonada não encerra mais uma sessão que estava viva.',
      en: 'agentistics no longer freezes the session list when a session is slow to reconnect, and an abandoned reconnect no longer ends a session that was still alive.',
    }],
  },
  '2.253.1': {
    features: [],
    fixes: [{
      pt: 'Ao criar uma sessão do OpenCode, cada provedor que você configurou (por exemplo o DeepSeek) aparece como uma conta: escolha-o e a sessão usa a sua chave e só os modelos dele.',
      en: 'When creating an OpenCode session, each provider you configured (DeepSeek, for example) shows up as an account: pick it and the session uses your key and only its models.',
    }, {
      pt: 'O seletor de habilidades ganhou capas de verdade: imagem ou vídeo curto sem som, com imagem parada no celular ou quando o movimento reduzido está ligado.',
      en: 'The skill picker now has real covers: an image or a short silent video, a still image on phones or when reduced motion is on.',
    }, {
      pt: 'A habilidade de vídeo, que já foi publicada, agora aparece no seletor em vez de "em breve".',
      en: 'The video skill, already published, now shows in the picker instead of "coming soon".',
    }, {
      pt: 'O envio de uso anônimo inclui o dia em andamento, atualizado de hora em hora.',
      en: 'Anonymous usage sharing now includes the current day, updated every hour.',
    }, {
      pt: 'OpenCode: conversas longas voltam a carregar o histórico, e quando o provedor recusa por cota o chat mostra o aviso e quando ele tenta de novo, em vez de ficar mudo.',
      en: 'OpenCode: long conversations load their history again, and when the provider refuses for quota the chat shows it and when it will retry, instead of going silent.',
    }, {
      pt: 'Uma chave do DeepSeek configurada no agentistics ou no OpenCode mostra o saldo disponível em Uso e no cartão de limites da sessão, atualizado enquanto você usa.',
      en: 'A DeepSeek key configured in agentistics or in OpenCode shows its available balance in Usage and in the session limits card, refreshed as you use it.',
    }],
  },
  '2.253.0': {
    features: [],
    fixes: [{
      pt: 'Uma sessão do Claude no terminal, trocada de modelo com /model, volta no mesmo modelo ao reabrir, e o topo da conversa mostra o modelo atual.',
      en: 'A Claude terminal session switched with /model now reopens on that model, and the chat shows the current model.',
    }, {
      pt: 'Quando o OpenCode faz uma pergunta, ela aparece no chat como cartão com as opções, e a sessão mostra "precisa de você" em vez de ficar "trabalhando" sem fim.',
      en: 'When OpenCode asks a question, it shows in the chat as a card with the options, and the session says "needs you" instead of staying "working" forever.',
    }, {
      pt: 'No modo Sem perguntas, uma pergunta do OpenCode é respondida sozinha (pedindo que ele decida e siga), mesmo que o modo seja ligado com a pergunta já aberta.',
      en: 'In No questions mode, an OpenCode question is answered on its own (telling it to decide and carry on), even if the mode is turned on while the question is open.',
    }, {
      pt: 'Avisos e botões abaixo do campo de mensagem voltaram a aparecer, e uma resposta escrita a uma pergunta deixa de ficar marcada como "ainda não lida".',
      en: 'Notices and buttons under the message box are visible again, and a written answer to a question no longer stays marked "not read yet".',
    }, {
      pt: 'Criar uma sessão de chat ficou cerca de 5 segundos mais rápido. Se o chat não iniciar, o Agentistics tenta de novo e abre pelo terminal quando possível, guardando o motivo.',
      en: 'Creating a chat session is about 5 seconds faster. If chat does not start, Agentistics retries and opens the terminal when possible, recording the reason.',
    }, {
      pt: 'Quando a atualização falha, a tela mostra o motivo e o próximo passo, inclusive depois de recarregar.',
      en: 'When an update fails, the screen shows the reason and the next step, including after a reload.',
    }, {
      pt: 'Líderes em OpenCode, Codex, Copilot e Hermes seguem as mesmas regras do Claude: escolhem uma conta ou assistente com folga, abrem sessões visíveis e, quando uma conta está desligada para agentes, já veem as outras opções.',
      en: 'Leaders on OpenCode, Codex, Copilot and Hermes follow the same rules as on Claude: they pick an account or assistant with room, open visible sessions and, when an account is off for agents, see the other options.',
    }, {
      pt: 'Algumas mensagens de erro ficaram mais claras, e há melhorias de confiabilidade.',
      en: 'Some error messages are clearer, with general reliability improvements.',
    }],
  },
  '2.252.0': {
    features: [],
    fixes: [{
      pt: 'Em um computador novo, sem histórico, "Nova sessão" mostra a lista completa e atual de modelos do Claude e do Codex, e não só alguns nomes antigos.',
      en: 'On a new computer with no history, "New session" shows the complete, current model list for Claude and Codex instead of a few old names.',
    }, {
      pt: 'Tocar em Enviar (ou apertar Enter) enquanto grava agora manda tudo junto: o áudio, o texto digitado e os anexos, numa mensagem só.',
      en: 'Pressing Send (or Enter) while recording now sends everything together: the audio, the typed text and the attachments, in one message.',
    }, {
      pt: 'No Mac, entrar de novo numa conta do Claude volta a ser confirmado.',
      en: 'On a Mac, signing in to a Claude account again is confirmed once more.',
    }, {
      pt: 'Contas extras do Claude não copiam mais a chave de gateway do seu Claude principal: ela vencia o login da conta e as mensagens falhavam. O seu Claude principal não muda, e as contas já criadas são limpas uma vez, com cópia de segurança.',
      en: 'Extra Claude accounts no longer inherit your main Claude’s gateway key: it beat the account’s login and messages failed. Your main Claude is not touched, and existing accounts are cleaned once, keeping a backup.',
    }, {
      pt: 'A tela de Contas avisa quando outra autenticação tem precedência sobre o login de uma conta e oferece removê-la da pasta daquela conta.',
      en: 'The Accounts screen now says when another sign-in takes precedence over an account’s login, and offers to remove it from that account’s folder.',
    }, {
      pt: 'Entrar numa conta não mostra mais erro antes de a última conferência do login terminar.',
      en: 'Signing in to an account no longer shows an error before the last check of the login finishes.',
    }],
  },
  '2.251.0': {
    features: [{
      pt: 'Mensagem de voz agora tem um som curto quando a gravação começa e outro quando o áudio é enviado direto; segue a opção de efeitos sonoros e o volume.',
      en: 'Voice messages now play a short sound when recording starts and another when the audio is sent straight away; it follows the sound effects switch and volume.',
    }, {
      pt: 'Na tela de Contas, instalar e desinstalar assistentes agora fica numa seção própria, "Harnesses", junto de "Adicionar conta".',
      en: 'On the Accounts screen, installing and uninstalling assistants now has its own "Harnesses" section next to "Add account".',
    }, {
      pt: 'Provedores de modelo do OpenCode e do Hermes pela tela, em Uso → Contas: OpenRouter, LiteLLM, OmniRoute, os que o OpenCode conhece e provedores personalizados, com escolha dos modelos e do modelo padrão, sem abrir o terminal.',
      en: 'OpenCode and Hermes model providers from the screen, in Usage → Accounts: OpenRouter, LiteLLM, OmniRoute, the ones OpenCode knows and custom providers, with the choice of models and default model, no terminal needed.',
    }, {
      pt: 'Uma chave colada uma vez serve aos dois assistentes, fica criptografada no cofre e cada conexão mostra se está funcionando. Assistentes também podem conectar provedores, usando só uma chave do cofre.',
      en: 'A key pasted once serves both assistants, stays encrypted in the vault, and every connection shows whether it works. Assistants can connect providers too, using only a key from the vault.',
    }],
    fixes: [{
      pt: 'Avisos de andamento entre sessões não se perdem nem acordam quem está parado: ficam guardados e chegam juntos na próxima mensagem. A reação a um aviso fica dentro do próprio aviso.',
      en: 'Progress notices between sessions are no longer lost and no longer wake an idle one: they are held and arrive together with its next message. The reaction to a notice sits inside the notice itself.',
    }, {
      pt: 'O popup "Uso dos planos" deixou de listar contas de assistentes que não estão instalados.',
      en: 'The "Plan usage" popup no longer lists accounts of assistants that are not installed.',
    }, {
      pt: 'O aviso de que o cofre vai trancar agora é proporcional ao tempo de tranca (com 5 minutos, só no último minuto) e mostra o tempo que falta em contagem regressiva.',
      en: 'The warning that the vault is about to lock is now proportional to the lock time (with 5 minutes, only in the last minute) and counts down the time left.',
    }, {
      pt: 'A contagem anônima de uso ficou mais confiável: registra a tela depois de cerca de 2 segundos (~2 s), mesmo que a página feche logo em seguida, não envia nada com a contagem desligada e não conta tarefas internas.',
      en: 'Anonymous usage counting is more reliable: it records a screen after about 2 seconds (~2 s), even if the page closes right after, sends nothing while counting is off and ignores internal tasks.',
    }, {
      pt: 'Trocar o modelo no meio da conversa agora continua valendo depois de reabrir a sessão, ou quando ela volta sozinha após uma queda.',
      en: 'A model switched mid-conversation now stays after you reopen the session, or when it comes back by itself after a crash.',
    }, {
      pt: 'O seletor de modelo funciona nas sessões do Claude e cada conta mostra a própria lista de modelos.',
      en: 'The model picker works in Claude sessions, and each account shows its own list of models.',
    }, {
      pt: 'Melhorias de segurança e estabilidade no modo servidor.',
      en: 'Security and stability improvements in server mode.',
    }],
  },
  '2.249.0': {
    features: [{
      pt: 'Um servidor publicado no perfil público agora pode manter o chat ligado: depois do seu login, você conversa com os assistentes só pelo chat, e o terminal, os arquivos, os processos e as contas da máquina continuam desligados.',
      en: 'A server published with the public profile can now keep the chat on: after your sign-in you talk to the assistants through the chat only, while the machine\'s terminal, files, processes and accounts stay off.',
    }],
    fixes: [],
  },
  '2.250.0': { features: [{ pt: 'Após um aviso, o Agentistics conta anonimamente as telas e comandos usados e os blocos de 5 minutos de atividade. Em Preferências você pode ver o envio, desligar a contagem ou apagar seus dados.', en: 'After a notice, Agentistics anonymously counts screens and commands used and 5-minute activity blocks. In Preferences you can inspect the upload, turn counting off or erase your data.' }], fixes: [] },
  '2.248.4': {
    features: [],
    fixes: [{
      pt: 'Imagens que o assistente mostra agora aparecem dentro da conversa; quando não dá para mostrar, aparece o nome em texto em vez de um quadro quebrado.',
      en: 'Images the assistant shows now appear inside the conversation; when one cannot be shown, its name appears as text instead of a broken box.',
    }, {
      pt: 'Ditado e mensagem de voz viraram um único botão de microfone; enquanto grava, Enviar manda na hora e "+" junta ao rascunho, e pausar não capta mais o que você fala.',
      en: 'Dictation and voice messages are now a single microphone button; while recording, Send sends right away and "+" adds to the draft, and pausing no longer picks up what you say.',
    }],
  },
  '2.248.3': {
    features: [],
    fixes: [{
      pt: 'Adicionar a conta do Claude Code no Mac volta a funcionar quando o login fica guardado no Keychain; se o Claude não responder, a verificação termina sozinha em vez de ficar presa.',
      en: 'Adding a Claude Code account on a Mac works again when the login is kept in the Keychain; if Claude does not answer, the check ends on its own instead of hanging.',
    }, {
      pt: 'O indicador de pacote ativo agora acende também quando o assistente carrega o pacote sozinho, numa resposta só com ferramentas.',
      en: 'The active pack indicator now also lights up when the assistant loads the pack by itself, in a reply that only uses tools.',
    }, {
      pt: 'O Hermes passa a ler também o export oficial de sessões e o uso acumulado de cada conversa, para métricas mais completas.',
      en: 'Hermes now also reads the official sessions export and the cumulative usage of each conversation, for more complete metrics.',
    }],
  },
  '2.248.2': {
    features: [],
    fixes: [{
      pt: 'O harness nativo do Agentistics foi desativado e removido dos seletores; os demais assistentes continuam disponíveis e o histórico foi preservado.',
      en: 'The native Agentistics harness is disabled and no longer appears in selectors; other assistants remain available and existing history is preserved.',
    }, {
      pt: 'A ajuda do Hermes ficou mais precisa: diz o que já foi conferido numa instalação real, como rodá-lo como chat estruturado e o que ainda não é medido.',
      en: 'The Hermes help is more accurate: it says what was checked against a real install, how to run it as a structured chat, and what is not measured yet.',
    }],
  },
  '2.248.1': {
    features: [],
    fixes: [{
      pt: 'Áudio em gravação não se perde mais ao trocar de tela, recarregar ou se a sessão for encerrada.',
      en: 'A voice message being recorded is no longer lost when you switch screens, reload, or the session is ended.',
    }],
  },
  '2.248.0': {
    features: [{
      pt: 'A janela de habilidades da conversa ficou mais compacta, com três por linha, e ganhou busca e filtro por tipo. As prévias 3D giram quando estão visíveis e param se você prefere menos movimento.',
      en: 'The skills window in the chat is more compact, three per row, and now has search and a type filter. 3D previews rotate while visible and stop if you prefer reduced motion.',
    }],
    fixes: [{
      pt: 'Avisos automáticos não aparecem mais como se fossem mensagens suas no chat.',
      en: 'Automatic notices no longer show up as if you had sent them in the chat.',
    }],
  },
  '2.247.0': {
    features: [{
      pt: 'Chat: o ícone da prancheta agora só liga e desliga. Ligado, a próxima mensagem vira tarefa no Agentask e ele desliga sozinho. Prazo e prioridade vêm do que você escreveu; se não disser, o líder define.',
      en: 'Chat: the clipboard icon now just switches on and off. When on, your next message becomes an Agentask task and it turns itself off. Due date and priority come from what you wrote; if you leave them out, the leader decides.',
    }, {
      pt: 'Novo `agentop doctor`: explica por que o agentistics não inicia ou não atualiza. Use `--fix` para reparar o que é seguro, sem apagar seus dados.',
      en: 'New `agentop doctor`: explains why agentistics cannot start or update. Use `--fix` to safely repair the installation without deleting your data.',
    }],
    fixes: [{
      pt: 'No macOS, corrigimos o início e a atualização quando outro servidor ocupa a pasta de dados. O agentistics só fecha um servidor que consegue identificar com segurança; nos demais casos, explica como resolver.',
      en: 'On macOS, fixed startup and updates when another server occupies the data folder. Agentistics only closes a server it can safely identify; otherwise it explains how to resolve the problem.',
    }],
  },
  '2.246.1': {
    features: [],
    fixes: [{
      pt: 'O navegador da barra lateral abre pronto para usar, sem pedir senha nem o Cofre.',
      en: 'The browser in the side bar opens ready to use, without asking for a password or the Vault.',
    }],
  },
  '2.246.0': {
    features: [{
      pt: 'Nova sessão: marque ★ ao lado do modelo para usá-lo como padrão desse assistente. Clique de novo para remover a escolha.',
      en: 'New session: mark ★ beside a model to use it by default for that assistant. Click again to clear the choice.',
    }],
    fixes: [],
  },
  '2.245.1': {
    features: [],
    fixes: [{
      pt: 'A pílula do pacote para de animar e mostra “esperando você” quando aguarda sua resposta, mantendo a etapa alcançada. Ao concluir, sai do rodapé do chat; a entrega continua no histórico e uma nova execução traz a pílula de volta.',
      en: 'The pack pill stops animating and says “waiting for you” when it needs your answer, keeping the current stage. On completion it leaves the bottom of the chat; delivery stays in the history and a new run brings the pill back.',
    }],
  },
  '2.245.0': {
    features: [
      {
        pt: 'Nova sessão: o primeiro passo já vem com o assistente, o modelo, o esforço e o modo da última sessão que você criou. Os demais passos e o título começam vazios.',
        en: 'New session: the first step now comes pre-filled with the assistant, model, effort and mode of the last session you created. The other steps and the title start empty.',
      },
    ],
    fixes: [
      {
        pt: 'A criação de sessão não mostra mais o botão de desinstalar o harness (ele continua nas Configurações).',
        en: 'Creating a session no longer shows the button to uninstall the harness (it is still in Settings).',
      },
    ],
  },
  '2.244.0': {
    features: [
      {
        pt: 'O ambiente isolado usado pelos testes e pelos artefatos agora esconde seus arquivos pessoais e seus segredos.',
        en: 'The isolated environment used by tests and artefacts now hides your own files and secrets.',
      },
    ],
    fixes: [],
  },
  '2.243.2': {
    features: [
      {
        pt: 'O pacote de personagens 3D agora pode começar de um rascunho em imagem feito por outro assistente (o Codex, quando disponível).',
        en: 'The 3D character pack can now start from an image draft made by another assistant (Codex, when available).',
      },
      {
        pt: 'O catálogo do pacote de sites agora usa os novos nomes das etapas.',
        en: "The site pack's catalog now uses its new step names.",
      },
    ],
    fixes: [],
  },
  '2.243.1': {
    features: [],
    fixes: [
      {
        pt: 'Mais proteção contra páginas de outros sites: um script antigo que envia arquivo ou pedido sem corpo para a API agora precisa do cabeçalho X-Agentistics-Request: 1 (sem ele, recebe 415 com a explicação). O app, o terminal, o MCP e a extensão do VS Code já mandam essa prova.',
        en: 'Stronger protection against pages from other sites: an old script that uploads a file or sends a bodiless request to the API now needs the header X-Agentistics-Request: 1 (without it, it gets a 415 that says why). The app, the CLI, the MCP server and the VS Code extension already send it.',
      },
    ],
  },
  '2.243.0': {
    features: [
      {
        pt: 'Base interna para os artefatos locais: novos tipos (site, vídeo, app, companheiro) e seus eventos no registro, ainda sem tela.',
        en: 'Internal groundwork for local artefacts: new kinds (site, video, app, companion) and their journal events, no screen yet.',
      },
    ],
    fixes: [],
  },
  '2.242.0': {
    features: [
      {
        pt: 'O `agentop run` ganhou a base do modo artefato (`--capabilities`, `--pass-fd`, `--ro-bind`, `--memory-max`), preparando os artefatos locais isolados.',
        en: '`agentop run` gained the groundwork of artefact mode (`--capabilities`, `--pass-fd`, `--ro-bind`, `--memory-max`), preparing isolated local artefacts.',
      },
    ],
    fixes: [],
  },
  '2.241.2': {
    features: [],
    fixes: [
      {
        pt: 'O indicador de progresso de um pacote (site, vídeo, 3D) agora mostra as etapas que cada pacote realmente segue.',
        en: 'The progress pill of a pack (site, video, 3D) now shows the steps each pack really follows.',
      },
    ],
  },
  '2.241.1': {
    features: [],
    fixes: [
      {
        pt: 'Pedidos vindos de outras páginas locais agora são recusados, a menos que venham do próprio agentistics.',
        en: 'Requests from other local pages are now refused unless they come from agentistics itself.',
      },
      {
        pt: 'A mensagem de voz enviada já aparece na largura certa, sem ficar espremida, e mostrar ou esconder a transcrição não muda mais o tamanho da bolha.',
        en: 'A sent voice message now shows at the right width instead of squeezed, and showing or hiding the transcription no longer resizes the bubble.',
      },
      {
        pt: 'Dá para apagar uma mensagem de voz antes de enviar: a lixeira da gravação travada (ou Esc) descarta o áudio.',
        en: 'You can delete a voice message before sending it: the locked recording’s trash button (or Esc) discards the audio.',
      },
      {
        pt: 'Atalho para gravar mensagem de voz: Ctrl+R (⌘R no Mac) no chat que está na tela começa a gravação e, apertado de novo, envia.',
        en: 'Shortcut to record a voice message: Ctrl+R (⌘R on a Mac) in the chat on screen starts recording and, pressed again, sends it.',
      },
      {
        pt: 'Quando o navegador não transcreve o áudio (como o Safari do iPhone), o computador transcreve com o whisper local, se estiver instalado, dentro de um limite de tamanho e duração. Áudio sem fala agora diz isso, em vez de inventar texto.',
        en: 'When the browser cannot transcribe the audio (like Safari on the iPhone), the computer transcribes it with the local whisper, if installed, within a size and length limit. A recording with no speech now says so instead of inventing text.',
      },
    ],
  },
  '2.241.0': {
    features: [
      {
        pt: 'Critérios de aceite no quadro: uma tarefa ou subtarefa pode ter frases testáveis (AC-1, AC-2…), cada uma com como será verificada — teste, evidência, print ou revisão.',
        en: 'Acceptance criteria on the board: a task or subtask can carry testable sentences (AC-1, AC-2…), each saying how it is checked — a test, evidence, a screenshot or a review.',
      },
      {
        pt: 'Uma peça com critério aberto não vai para concluído, e uma com teste, evidência ou print pendente não vai para revisão — no navegador, na linha de comando, pelos agentes e quando a tarefa se conclui sozinha. A recusa diz quais critérios faltam.',
        en: 'A piece with an open criterion cannot be marked done, and one still owing a test, evidence or screenshot cannot go to review — in the browser, on the command line, through the agents and when a task would close by itself. The refusal names the criteria still open.',
      },
      {
        pt: 'Marcar um critério como atendido pede a evidência da própria peça, na versão atual do código; um teste que ficou para trás depois de um novo commit volta a contar como aberto.',
        en: 'Marking a criterion as met asks for the piece\'s own evidence, at the current version of the code; a test left behind by a newer commit counts as open again.',
      },
      {
        pt: 'Renunciar a um critério é decisão sua, com motivo; quando você está ausente o líder da tarefa pode renunciar, e a renúncia fica listada para você confirmar.',
        en: 'Waiving a criterion is your call, with a reason; while you are away the task\'s leader may waive one, and the waiver is listed for you to confirm.',
      },
      {
        pt: 'Novo comando: agentop task criteria <tarefa> list mostra os critérios e o estado de cada um; cada mudança também aparece como uma linha nos comentários da peça.',
        en: 'New command: agentop task criteria <task> list shows the criteria and where each one stands; every change also shows up as one line in the piece\'s comments.',
      },
    ],
    fixes: [
      {
        pt: 'Encerrar uma tarefa pelo terminal (ao parar a sessão) não diz mais "finalizada" quando o quadro recusou: agora mostra quais critérios ainda estão abertos.',
        en: 'Finishing a task from the terminal (when stopping its session) no longer says "finished" when the board refused it: it now shows which criteria are still open.',
      },
    ],
  },
  '2.240.0': {
    features: [
      {
        pt: 'Contas: a agenda dos agentes agora abre numa grade com as 24 horas de cada dia — clique ou arraste para marcar quando eles podem usar a conta — e a aba Digitar mostra os mesmos horários para escrever à mão.',
        en: 'Accounts: the agents’ schedule now opens on a grid with all 24 hours of every day — click or drag to mark when they may use the account — and the Type tab shows the same hours to write by hand.',
      },
      {
        pt: 'Mensagem de voz no chat da sessão: segure o botão de ondas ao lado do Enviar para gravar (arraste para cima para travar, para o lado para cancelar); a bolha toca o áudio e tem "Mostrar transcrição", e a sessão recebe a transcrição.',
        en: 'Voice messages in the session chat: hold the waves button next to Send to record (drag up to lock, sideways to cancel); the bubble plays the audio and has "Show transcription", and the session receives the transcription.',
      },
    ],
    fixes: [
      {
        pt: 'A pílula de uma Agentiskill em execução agora avança de etapa: o agente é avisado de quais são as etapas e as informa, e quando o líder passa o trabalho para outra sessão, o andamento dela aparece na pílula do líder.',
        en: 'A running Agentiskill pill now moves from stage to stage: the agent is told what the stages are and reports them, and when a leader hands the work to another session, that session\'s progress shows on the leader\'s pill.',
      },
      {
        pt: 'Enquanto nenhuma etapa foi informada, a pílula mostra só "em execução" e há quanto tempo, em vez de "começando" e traços vazios parados.',
        en: 'Until a stage is reported, the pill shows only "running" and for how long, instead of "starting" over empty dashes that never moved.',
      },
      {
        pt: 'As Novidades deixam de anunciar recursos que ainda não estão disponíveis.',
        en: 'What\'s New no longer announces features that are not available yet.',
      },
      {
        pt: 'O Calendário de entregas só chama de "atrasada" o trabalho ainda aberto cujo prazo, digitado por alguém, já passou. Peças entregues esperando sua validação e peças com prazo estimado pelo sistema não entram mais nessa conta.',
        en: 'The Delivery calendar only calls "late" the work still open whose due date, typed by someone, has passed. Pieces delivered and waiting on your validation, and pieces whose date the system estimated, no longer count there.',
      },
      {
        pt: 'Peças já publicadas não ficam mais presas em "CI · publicando" no Live: a versão que as levou é encontrada sozinha.',
        en: 'Pieces already published no longer get stuck in "CI · publishing" on Live: the release that shipped them is found on its own.',
      },
      {
        pt: 'Os cartões em "Revisão do líder" mostram a porcentagem da etapa assim que o líder escreve na peça depois da entrega.',
        en: 'Cards in "Leader review" show the stage percentage as soon as the leader writes on the piece after the handback.',
      },
      {
        pt: 'Instalar o Hermes pelo agentistics agora funciona: ele já vem pronto para conversar e para usar as ferramentas do agentistics.',
        en: 'Installing Hermes from agentistics now works: it comes ready to chat and to use the agentistics tools.',
      },
    ],
  },
  '2.239.2': {
    features: [],
    fixes: [
      {
        pt: 'No macOS, o agentistics volta a iniciar em segundo plano pelo painel de serviços.',
        en: 'On macOS, agentistics starts in the background again from the services panel.',
      },
    ],
  },
  '2.239.1': {
    features: [],
    fixes: [
      {
        pt: 'Uma mensagem enviada enquanto o agente trabalhava não aparece mais repetida no fim da conversa como se estivesse sem resposta depois que o agentistics reinicia: ela fica uma vez só, no horário em que foi enviada, com a resposta logo abaixo.',
        en: 'A message sent while the agent was working no longer shows up again at the bottom of the chat, looking unanswered, after agentistics restarts: it appears once, at the time it was sent, with its reply right below.',
      },
      {
        pt: 'Uma mensagem enviada com Agentiskills mostra as etiquetas delas também enquanto a sessão ainda não leu, inclusive depois de recarregar a página.',
        en: 'A message sent with Agentiskills now shows their tags while the session has not read it yet, even after you reload the page.',
      },
      {
        pt: 'Os assistentes agora têm o mesmo nome em todas as telas (Ajustes, Contas, nova sessão...).',
        en: 'Assistants now have the same name on every screen (Settings, Accounts, new session...).',
      },
    ],
  },
  '2.239.0': { features: [], fixes: [], internal: true },
  '2.238.0': {
    features: [
      {
        pt: 'Agentiskills: um novo botão com a logo do agentistics no campo de mensagem abre as habilidades exclusivas que você pode dar ao agente, cada uma com o que ela permite fazer e resultados reais feitos com ela.',
        en: 'Agentiskills: a new button with the agentistics logo in the message field opens the exclusive skills you can give the agent, each with what it lets the agent do and real results made with it.',
      },
      {
        pt: 'As Agentiskills escolhidas aparecem como etiquetas acima da mensagem e seguem junto com ela; a mensagem enviada mostra quais foram usadas.',
        en: 'The Agentiskills you pick show as tags above your message and go along with it; the sent message shows which ones were used.',
      },
      {
        pt: 'O agente pode sugerir uma Agentiskill na própria resposta, com os botões Usar, Agora não e Ver detalhes.',
        en: 'The agent can suggest an Agentiskill right in its reply, with Use, Not now and See details buttons.',
      },
      {
        pt: 'Enquanto uma Agentiskill trabalha, a conversa mostra em que etapa ela está, e a sessão ganha um pequeno selo na lista e no Live.',
        en: 'While an Agentiskill works, the conversation shows which step it is on, and the session gets a small badge in the list and in Live.',
      },
    ],
    fixes: [],
  },
  '2.237.0': { features: [], fixes: [], internal: true },
  '2.236.0': { features: [], fixes: [], internal: true },
  '2.235.0': {
    features: [
      {
        pt: 'Ajustes → Assistentes de IA agora lista todos os assistentes que o agentistics suporta, inclusive Antigravity, Kimi, OpenCode e Hermes. Os que não conversam pela Nay aparecem marcados, em vez de sumirem.',
        en: 'Settings → AI assistants now lists every assistant agentistics supports, including Antigravity, Kimi, OpenCode and Hermes. The ones that do not chat through Nay are marked instead of hidden.',
      },
      {
        pt: 'Kimi e Antigravity agora podem ser instalados e desinstalados com um clique, pelo instalador oficial de cada um.',
        en: 'Kimi and Antigravity can now be installed and uninstalled with one click, using each one\'s official installer.',
      },
      {
        pt: 'O Hermes é instalado pelo próprio agentistics, numa pasta só dele, sem nenhum passo fora do app. Desinstalar remove só essa cópia; suas sessões e configurações do Hermes ficam.',
        en: 'Hermes is installed by agentistics itself, in a folder of its own, with no step outside the app. Uninstalling removes only that copy; your Hermes sessions and settings stay.',
      },
      {
        pt: 'Onde a instalação automática não existe (Windows), o assistente continua na lista com o link do site oficial para instalar.',
        en: 'Where automatic install is not available (Windows), the assistant stays on the list with a link to install it from the official site.',
      },
    ],
    fixes: [
      {
        pt: 'Quando a sessão líder termina e um worker dela continua rodando sem ninguém para quem entregar, agora você recebe um aviso (uma vez só, depois de 10 minutos) dizendo desde quando ele ficou sem líder. Se outro líder estiver acompanhando a mesma tarefa, é ele quem recebe o aviso.',
        en: 'When a leader session ends and one of its workers keeps running with nobody to report to, you now get a notice (only once, after 10 minutes) saying since when it has had no leader. If another leader is following the same task, that leader gets the notice instead.',
      },
      {
        pt: 'A lista de assistentes não diverge mais entre Ajustes, a janela de nova sessão e o MCP: todos leem a mesma lista.',
        en: 'The list of assistants no longer differs between Settings, the new-session window and the MCP: they all read the same list.',
      },
    ],
  },
  '2.234.0': {
    features: [
      {
        pt: 'Lista de sessões: no menu ⋮, a nova opção "Status" filtra pelo estado ao vivo de cada sessão, com o mesmo ícone da linha (trabalhando, rodando, na fila, esperando você, esperando workers…). Dá para marcar vários; "Todos" limpa, e a escolha fica salva.',
        en: 'Session list: in the ⋮ menu, the new "Status" option filters by each session\'s live state, with the same icon the row shows (working, running, queued, waiting for you, waiting on workers…). Pick several; "All" clears it, and the choice is remembered.',
      },
      {
        pt: 'Com o filtro, a equipe continua junta: se só os workers combinam, o líder aparece esmaecido em cima deles, e a aba Ativas mostra "2 de 9".',
        en: 'With the filter on, teams stay together: when only the workers match, their leader shows dimmed above them, and the Active tab reads "2 of 9".',
      },
    ],
    fixes: [
      {
        pt: 'As sessões agora sabem que, quando você pede para abrir, conferir ou testar uma página, devem usar o navegador integrado do agentistics, que você acompanha ao vivo no card da sessão. Vale para sessões novas ou reabertas, quando o navegador está ligado e disponível nesta máquina.',
        en: 'Sessions are now told that when you ask them to open, check or test a page, they must use the built-in agentistics browser, which you watch live in the session card. Applies to new or reopened sessions, when the browser is on and available on this machine.',
      },
      {
        pt: 'Sessões que leram um aviso agora têm ícone próprio na lista (envelope aberto).',
        en: 'Sessions that read a notice now have their own icon in the list (an open envelope).',
      },
      {
        pt: 'Quando uma conta de assinatura estava no ritmo acelerado, a recomendação de limites podia mandar todos os agentes pararem, mesmo com outras contas com folga. Agora ela escolhe uma conta com folga, e a pausa vale só para a conta pausada.',
        en: 'When one subscription account was going too fast, the usage-limits recommendation could tell every assistant to stop, even with other accounts to spare. It now picks an account with room, and the pause applies only to the paused account.',
      },
      {
        pt: 'Uma sessão nova ou trocada automaticamente de conta não vai mais para uma conta no ritmo acelerado quando outra tem folga. Sem nenhuma folga, a sessão que parou no limite ainda é trocada para uma conta que não esgotou.',
        en: 'A new session, or one moved to another account automatically, no longer lands on an account going too fast while another has room. With no room anywhere, a session stopped at its limit is still moved to an account that is not used up.',
      },
      {
        pt: 'Os assistentes não leem mais "nenhuma vaga livre" quando a vaga simplesmente ainda não foi medida.',
        en: 'Assistants no longer read "no free slot" when the number of free slots has simply not been measured yet.',
      },
    ],
  },
  '2.233.1': {
    features: [],
    fixes: [
      {
        pt: 'Uma sessão que pedia para trocar a própria conta era encerrada na hora e deixava o trabalho dela sem ninguém. Agora o pedido é recusado, nada muda, e a resposta mostra como passar o trabalho para uma sessão nova na outra conta.',
        en: 'A session that asked to switch its own account was ended on the spot and left its work with nobody. The request is now refused, nothing changes, and the answer shows how to hand the work to a new session on the other account.',
      },
      {
        pt: 'Quando um aviso entre sessões não chega a quem deveria, o Agentask não cria mais um tópico "Aviso" para ele.',
        en: 'When a notice between sessions does not reach its recipient, Agentask no longer creates a "Notice" topic for it.',
      },
      {
        pt: 'Uma sessão que só leu um aviso de outra não é mais sugerida para encerrar na revisão de sessões ociosas.',
        en: 'A session that only read a notice from another one is no longer suggested for closing in the idle sessions review.',
      },
    ],
  },
  '2.233.0': {
    features: [
      {
        pt: 'Agora dá para desinstalar um assistente que você não usa mais: o botão "Desinstalar" fica em Ajustes, junto dos assistentes, e na janela de nova sessão. Antes de remover, ele mostra o que sai e o que fica.',
        en: 'You can now uninstall an assistant you no longer use: the "Uninstall" button is in Settings, next to the assistants, and in the new-session window. Before removing anything it shows what goes and what stays.',
      },
      {
        pt: 'Suas sessões, configurações, login e o histórico de métricas são mantidos. Depois, o assistente volta a aparecer apenas como "Instalar".',
        en: 'Your sessions, settings, sign-in and metrics history are kept. Afterwards the assistant only shows up as "Install" again.',
      },
    ],
    fixes: [
      {
        pt: 'Campo de mensagem: enquanto uma ação está ativa, o botão que a encerra fica logo à esquerda do Enviar/Parar, em vez de no canto oposto.',
        en: 'Message field: while an action is active, the button that ends it now sits right to the left of Send/Stop, instead of at the opposite corner.',
      },
    ],
  },
  '2.232.1': {
    features: [],
    fixes: [
      {
        pt: 'Em Custos, um modelo do Ollama Cloud usado pelo Hermes aparecia com custo zero na tabela "Uso por modelo". Agora ele aparece como desconhecido, porque não tem preço publicado.',
        en: 'In Costs, an Ollama Cloud model used through Hermes showed a cost of zero in the "Usage by model" table. It now shows as unknown, because it has no published price.',
      },
      {
        pt: 'O total da tabela "Uso por modelo" agora avisa "+ uso sem preço" quando algum modelo não tem preço, como o resumo no topo já fazia.',
        en: 'The "Usage by model" table total now says "+ unpriced usage" when a model has no price, like the summary at the top already did.',
      },
    ],
  },
  '2.232.0': {
    features: [
      {
        pt: 'O Hermes agora aparece nas telas de métricas: as sessões dele entram em Uso, Comparar harnesses, Custos e na sequência de dias, com tokens, custo, modelo, ferramentas e tempo ativo.',
        en: 'Hermes now shows up in the metrics screens: its sessions count in Usage, Compare harnesses, Costs and your day streak, with tokens, cost, model, tools and active time.',
      },
      {
        pt: 'Quando o próprio Hermes informa o custo, vale o número dele e a tela diz de onde veio. Quando não informa, o custo é estimado pelo preço do modelo, e um modelo sem preço aparece como desconhecido, nunca como zero.',
        en: 'When Hermes states a cost, its figure is used and the screen says where it came from. When it does not, the cost is estimated from the model price, and a model with no price shows as unknown, never as zero.',
      },
      {
        pt: 'No Hermes, um modelo só custa zero quando o registro nomeia um provedor local (por exemplo, LM Studio). Ollama Cloud, um endpoint próprio (custom), mesmo em localhost, ou um provedor que não dá para confirmar aparecem sem preço.',
        en: 'In Hermes, a model costs zero only when the record names a local provider (LM Studio, for example). Ollama Cloud, a custom endpoint, even on localhost, or a provider that cannot be confirmed show with no price.',
      },
    ],
    fixes: [
      {
        pt: 'Melhorias internas no motor do app, com mais estabilidade e leitura mais precisa das sessões do Hermes.',
        en: 'Internal improvements to the app engine, with more stability and a more accurate reading of Hermes sessions.',
      },
    ],
  },
  '2.231.1': {
    features: [],
    fixes: [
      {
        pt: 'Quando uma sessão recebe um aviso de outra, ela não fica mais marcada como "precisa de você" e não toca a notificação: um aviso não é uma pergunta.',
        en: 'When a session receives a notice from another one, it no longer shows as "needs you" and does not ring: a notice is not a question.',
      },
      {
        pt: 'A reação de uma sessão a um aviso vai para a conversa do aviso na tarefa, e no chat aparece recolhida embaixo do "Aviso", em vez de parecer uma resposta para você.',
        en: 'A session\'s reaction to a notice goes to the notice\'s thread on the task, and in the chat it shows folded under the "Notice" row instead of looking like a reply to you.',
      },
    ],
  },
  '2.231.0': { features: [], fixes: [], internal: true },
  '2.230.9': {
    features: [],
    fixes: [
      {
        pt: 'Se a troca automática de conta falhar, agora aparece um aviso dizendo o motivo em linguagem simples, sem códigos nem caminhos de arquivo, e só pede para reabrir a sessão quando ela chegou a ser encerrada. A mesma conta não é tentada de novo no mesmo episódio. Antes a falha era silenciosa.',
        en: 'If the automatic account switch fails, a notice now says why in plain words, with no codes or file paths, and only asks you to reopen the session when it was actually closed. The same account is not tried again in the same episode. Before, the failure was silent.',
      },
    ],
  },
  '2.230.8': {
    features: [],
    fixes: [
      {
        pt: 'Quando uma sessão bate o limite da conta no meio da conversa, ela agora troca sozinha para outra conta liberada para agentes (dentro da agenda ou com a agenda sobrescrita) que ainda tem folga nas 5 horas, e continua de onde parou. Antes ela quase sempre dizia que nenhuma conta tinha vaga.',
        en: 'When a session hits its account limit mid-conversation, it now moves by itself to another account that is open to agents (inside its schedule, or with the schedule overridden) and still has room in its 5-hour window, and carries on where it stopped. Before, it almost always said no account had room.',
      },
    ],
  },
  '2.230.7': {
    features: [],
    fixes: [
      {
        pt: 'Um aviso entre sessões (por exemplo, "o líder mudou") agora aparece no chat como "Aviso", e não mais como "Tarefa entregue". Ele não marca nenhuma tarefa como entregue e diz à sessão que não precisa responder.',
        en: 'A notice between sessions (for example, "the leader changed") now shows in the chat as "Notice", no longer as "Task handed back". It marks no task as delivered and tells the session no reply is needed.',
      },
    ],
  },
  '2.230.6': {
    features: [],
    fixes: [
      {
        pt: 'Com muita atividade ao mesmo tempo, a tela e os agentes recebem os dados em até um quarto de segundo, mesmo enquanto uma atualização mais nova ainda está sendo montada. Antes podiam esperar alguns segundos.',
        en: 'Under heavy activity, the screen and agents now get their data within a quarter of a second, even while a newer update is still being built. Before, they could wait a few seconds.',
      },
    ],
  },
  '2.230.5': {
    features: [],
    fixes: [
      {
        pt: 'O número de mensagens do Claude Code deixa de sair inflado: os resultados de ferramentas eram contados como mensagens. Em todas as visões, inclusive sem filtro de datas, Mensagens e Tool calls caem (cerca de 20 a 35 %, conforme o período) e agora batem com o que as conversas realmente têm.',
        en: 'The Claude Code message count is no longer inflated: tool results were being counted as messages. In every view, including with no date filter, Messages and Tool calls go down (roughly 20 to 35 %, depending on the period) and now match what the conversations actually hold.',
      },
    ],
  },
  '2.230.4': {
    features: [],
    fixes: [
      {
        pt: 'Calendário, gráficos por dia e custo diário: uma conversa longa agora aparece em cada dia em que trabalhou, só com a parte daquele dia. Antes ia inteira para o dia em que começou. Vale para o Claude Code, o único que registra o uso dia a dia.',
        en: 'Calendar, per-day charts and daily cost: a long conversation now shows on each day it worked, with only that day\'s part. Before, it all went to the day it started. This applies to Claude Code, the only one that records usage day by day.',
      },
      {
        pt: 'Plano de assinatura: o trabalho feito dentro do período por uma conversa que começou antes dele volta a entrar na comparação.',
        en: 'Subscription plan: work done inside the period by a conversation that started before it is back in the comparison.',
      },
      {
        pt: 'Com um filtro de datas, as chamadas de ferramentas contam só a parte do período (estimada pelas mensagens de cada dia), e não mais a conversa inteira.',
        en: 'With a date filter, tool calls now count only the period\'s part (estimated from each day\'s messages), no longer the whole conversation.',
      },
    ],
  },
  '2.230.3': {
    features: [],
    fixes: [
      {
        pt: 'Navegador interno: em telas de alta densidade, a página parada aparece nítida. Antes a imagem era capturada menor e esticada, o que deixava texto e imagens borrados.',
        en: 'Built-in browser: on high-density screens, a still page now looks sharp. The picture used to be captured smaller and stretched, which blurred text and images.',
      },
      {
        pt: 'Navegador interno: enquanto a página se mexe, as imagens continuam leves; meio segundo depois que ela para, chega uma imagem de alta qualidade no lugar da última.',
        en: 'Built-in browser: while the page moves, frames stay light; half a second after it stops, a high-quality picture replaces the last one.',
      },
    ],
  },
  '2.230.2': {
    features: [],
    fixes: [
      {
        pt: 'Uma sessão que colocou workers para trabalhar e terminou a vez não aparece mais como "precisa de você": agora ela diz "esperando 2 workers", com um ícone próprio, e não entra no sino, nos avisos nem nos contadores. Volta a esperar você quando o último worker parar, ou quando houver uma pergunta ou aprovação.',
        en: 'A session that put workers to work and ended its turn no longer shows as "needs you": it now says "waiting on 2 workers", with its own icon, and is left out of the bell, notifications and counters. It waits on you again once the last worker stops, or when a question or approval is pending.',
      },
      {
        pt: 'Isso também vale para líderes de líderes: quem espera uma sessão que espera os próprios workers também aparece como "esperando workers", e o filtro "esperando" da lista de sessões deixa essas sessões de fora.',
        en: 'This also holds for leaders of leaders: a session waiting on one that waits on its own workers also shows as "waiting on workers", and the session list\'s "waiting" filter leaves these sessions out.',
      },
    ],
  },
  '2.230.1': {
    features: [],
    fixes: [
      {
        pt: 'O agentistics gasta menos processador quando você não está com o painel aberto: ele não recalcula mais todos os dados a cada poucos segundos enquanto suas sessões trabalham. Quando você (ou um agente) pede os dados, ele espera até 5 segundos pelo cálculo com as últimas mudanças; se demorar mais, responde com o cálculo anterior e avisa que ele está desatualizado.',
        en: 'agentistics uses less CPU when the dashboard is not open: it no longer recalculates all of its data every few seconds while your sessions work. When you (or an agent) ask for the data, it waits up to 5 seconds for a calculation that includes the latest changes; if that takes longer, it answers with the previous one and says it is out of date.',
      },
      {
        pt: 'No Mac, a procura por sessões abertas faz muito menos chamadas ao sistema: ela não examina mais, a cada poucos segundos, todos os programas Node e Electron do computador (VS Code, extensões) que não são assistentes, e uma procura lenta não é repetida logo em seguida.',
        en: 'On a Mac, looking for open sessions makes far fewer system calls: it no longer inspects, every few seconds, every Node and Electron program on the computer (VS Code, extensions) that is not an assistant, and a slow search is not repeated right away.',
      },
      {
        pt: 'Quando o serviço do OpenCode não responde, o agentistics espera cada vez mais antes de tentar de novo (até 5 minutos) em vez de tentar a cada poucos segundos, e volta a tentar na hora quando o serviço reinicia.',
        en: 'When the OpenCode service does not answer, agentistics waits longer and longer before trying again (up to 5 minutes) instead of every few seconds, and tries again at once when the service restarts.',
      },
      {
        pt: 'A fila de tarefas sem vaga não refaz a mesma verificação nem repete o mesmo aviso a cada minuto; uma peça sai da fila assim que uma sessão termina, a memória é liberada ou o limite do plano volta a ter folga.',
        en: 'The task queue with no free slot no longer repeats the same check and the same message every minute; a queued piece moves on as soon as a session ends, memory is freed or the plan limit has room again.',
      },
      {
        pt: 'A fila de entregas lê o quadro de tarefas uma vez por mudança, em vez de recarregá-lo inteiro para cada peça a cada minuto.',
        en: 'The delivery queue reads the task board once per change instead of reloading all of it for every queued piece every minute.',
      },
    ],
  },
  '2.230.0': {
    features: [
      {
        pt: 'Contas: quando uma conta volta a ficar disponível para agentes (abre a janela da agenda, você liga a conta ou o sobrescrito, refaz o login, ou o limite de 5 h/semana renova), as sessões líderes recebem um aviso uma vez só. A agenda continua valendo: conta ligada fora do horário, sem o sobrescrito, não gera aviso.',
        en: 'Accounts: when an account becomes available to agents again (its schedule window opens, you switch the account or the override on, you sign in again, or the 5 h/weekly limit renews), the leader sessions get one notice. The schedule still applies: an account switched on outside its hours, without the override, sends no notice.',
      },
    ],
    fixes: [],
  },
  '2.229.10': {
    features: [],
    fixes: [
      {
        pt: 'Filtro de datas na visão geral: conversas do Codex, OpenCode e outros assistentes agora contam só os tokens, o custo e as mensagens do período escolhido. Antes entravam por inteiro, com tudo o que já tinham gasto.',
        en: 'Date filter on the overall view: Codex, OpenCode and other assistant conversations now count only the tokens, cost and messages of the chosen period. Before, they came in whole, with everything they had ever spent.',
      },
    ],
  },
  '2.229.9': {
    features: [],
    fixes: [
      {
        pt: 'Cobrança: ao escolher um plano para uma conta nova, ele passa a valer desde o dia local em que a conta apareceu, e não mais desde o dia seguinte para quem usa à noite no Brasil.',
        en: 'Billing: picking a plan for a new account now starts it on the local day the account first appeared, instead of the next day for people working in the evening in Brazil.',
      },
      {
        pt: 'No seletor de datas da cobrança, "hoje" é o seu dia local: no Japão de manhã cedo já dá para escolher hoje, e no Brasil à noite não dá mais para escolher amanhã.',
        en: 'In the billing date picker, "today" is your local day: in Japan early in the morning you can now pick today, and in Brazil in the evening you can no longer pick tomorrow.',
      },
    ],
  },
  '2.229.8': {
    features: [],
    fixes: [
      {
        pt: 'Orçamento do mês: na última noite do mês, o valor dos planos continua sendo o do mês do seu calendário. Antes, das 21h à meia-noite no Brasil, já aparecia o do mês seguinte.',
        en: 'Monthly budget: on the last night of a month, the plan commitment is still the one for the month on your calendar. Before, in the last hours of the day it could already show the next month.',
      },
      {
        pt: 'Limites do plano: no dia da troca de plano, o nome mostrado segue a data do seu calendário.',
        en: 'Plan limits: on the day you change plans, the plan name shown follows the date on your calendar.',
      },
    ],
  },
  '2.229.7': {
    features: [],
    fixes: [
      {
        pt: 'Registrar tarefa no tema claro: os dias do calendário de prazo voltaram a aparecer (estavam brancos sobre fundo claro). Os dias que não podem ser escolhidos também ficaram legíveis, em todos os calendários do app.',
        en: 'Register a task in the light theme: the days in the due-date calendar are visible again (they were white on a light background). Days that cannot be picked are readable too, in every calendar of the app.',
      },
      {
        pt: 'No mesmo painel, a prioridade agora aparece em português, e o balão que cobria o valor escolhido saiu.',
        en: 'In the same panel, the priority now follows your language, and the tooltip that covered the chosen value is gone.',
      },
    ],
  },
  '2.229.6': {
    features: [],
    fixes: [
      {
        pt: 'Lista de sessões: o que a sessão está fazendo agora aparece como um ícone colorido à direita (rodando, na fila, trabalhando, esperando você…), ao lado de um tempo curto como "1 min". Passe o mouse, toque ou navegue com o teclado até o ícone para ler a frase completa, como "rodando há 1 min".',
        en: 'Session list: what a session is doing now shows as a coloured icon on the right (running, queued, working, waiting for you…), next to a short time such as "1 min". Hover, tap or tab to the icon to read the full sentence, like "running for 1 min".',
      },
      {
        pt: 'O nome da sessão ocupa uma linha só e termina em "…" quando não cabe, sem quebrar palavras no meio; o nome inteiro aparece ao passar o mouse.',
        en: 'The session name takes a single line and ends in "…" when it does not fit, without breaking words in the middle; the full name shows on hover.',
      },
    ],
  },
  '2.229.5': {
    features: [],
    fixes: [
      {
        pt: 'Comparação com o plano: o período medido agora é exatamente o que você escolheu no filtro de datas. Fora do fuso UTC ele podia contar um dia a mais, e perto da meia-noite o preset "Hoje" podia usar o dia errado.',
        en: 'Plan comparison: the measured period is now exactly what you picked in the date filter. Outside UTC it could count one extra day, and near midnight the "Today" preset could use the wrong day.',
      },
    ],
  },
  '2.229.4': {
    features: [],
    fixes: [
      {
        pt: 'Uso por modelo: com o filtro do OpenCode, cada modelo voltou a mostrar o próprio custo, e a soma da tabela agora bate com o total do topo. Antes o topo estava certo e todas as linhas apareciam com R$0,00. Um modelo sem preço conhecido continua aparecendo como "desconhecido".',
        en: 'Model usage: with the OpenCode filter, each model shows its own cost again, and the table now adds up to the total at the top. Before, the top was right and every row read $0.00. A model with no known price still shows as "unknown".',
      },
      {
        pt: 'A tabela de uso por modelo agora aparece toda em português quando o app está em português (cabeçalhos, busca, botões de ordenação e a nota de rodapé).',
        en: 'The model usage table is now fully in Portuguese when the app is set to Portuguese (headers, search, sort buttons and the footnote).',
      },
    ],
  },
  '2.229.3': {
    features: [],
    fixes: [
      {
        pt: 'Custos: o total no topo agora bate com a tabela por harness quando o harness informa o próprio custo (como o OpenCode). A 2.229.2 acertou a tabela por modelo, mas o topo ainda podia mostrar outro valor; agora isso vale também em máquinas que já tinham esses dados guardados.',
        en: 'Costs: the total at the top now matches the per-harness table when a harness reports its own cost (like OpenCode). 2.229.2 fixed the by-model table, but the top could still show a different figure; this now also holds on machines that already had that data stored.',
      },
      {
        pt: 'Ao filtrar por dias, o custo informado pelo próprio harness é recortado junto com os tokens daquele período, em vez de aparecer inteiro.',
        en: 'When you filter by days, the cost a harness reports itself is cut together with that period\'s tokens instead of showing in full.',
      },
      {
        pt: 'Nomes mais claros de modelos, sessões e ferramentas em alguns cartões, e rótulos de tokens que não são mais cortados no meio.',
        en: 'Clearer names for models, sessions and tools in a few cards, and token labels that are no longer cut in the middle.',
      },
    ],
  },
  '2.229.2': {
    features: [],
    fixes: [
      {
        pt: 'Custos por modelo: quando o harness informa o próprio custo (como o OpenCode), a tabela por modelo usa esse mesmo valor em vez de recalcular pela tabela de preços, então a soma das linhas bate com o total do topo.',
        en: 'Cost by model: when a harness reports its own cost (like OpenCode), the by-model table uses that same figure instead of repricing it from the price table, so the rows add up to the headline total.',
      },
      {
        pt: 'A verificação do Docker responde em até 10 segundos mesmo quando o Docker trava; antes podia levar até 32 segundos. Se o prazo estourar, ela diz que o Docker não respondeu e o motivo.',
        en: 'The Docker check now answers within 10 seconds even when Docker hangs; it could take up to 32 seconds before. If it times out, it says Docker did not respond and why.',
      },
    ],
  },
  '2.229.1': {
    features: [],
    fixes: [
      {
        pt: 'Custos e Comparar harnesses: o total não sobe mais a cada vez que você recarrega a página. Uma sessão de outro harness que usou um modelo Claude era somada de novo a cada carga; agora os valores batem com a Visão geral, e um total já inflado se corrige sozinho na próxima carga.',
        en: 'Costs and Compare harnesses: the total no longer climbs every time you reload the page. A session from another harness that used a Claude model was added again on each load; the figures now match the Overview, and an already inflated total fixes itself on the next load.',
      },
      {
        pt: 'O texto de novidades da 2.229.0 sobre Ambientes foi corrigido: ainda não existe tela para escolher onde os ambientes rodam.',
        en: 'The 2.229.0 notes about Environments were corrected: there is no screen yet to choose where environments run.',
      },
    ],
  },
  '2.229.0': {
    features: [
      {
        pt: 'Benchmark: Sonnet × Opus e "Entre harnesses" passam a ser calculados quando há peças suficientes em cada lado; quando faltam, o cartão diz quantas peças cada lado tem.',
        en: 'Benchmark: Sonnet × Opus and "Between harnesses" are now computed when each side has enough pieces; when not, the card says how many pieces each side has.',
      },
      {
        pt: 'Benchmark, por tarefa: quando nenhum dos dois lados tem peças, a linha mostra a mediana da tarefa inteira, marcada como "tarefa" (não é uma comparação).',
        en: 'Benchmark, by task: when neither side has pieces, the row shows the whole task\'s median, marked "task" (it is not a comparison).',
      },
      {
        pt: 'Calendário: tarefa ou subtarefa criada por uma sessão sem prazo agora ganha um prazo estimado, marcado como "estimado"; informar o prazo substitui a estimativa.',
        en: 'Calendar: a task or subtask a session files without a due date now gets an estimated one, marked "estimated"; setting the date replaces the estimate.',
      },
      {
        pt: 'Ambientes (experimental, desligado por padrão): a base que detecta se o Docker está disponível e orienta como instalá-lo. Ainda não há tela para isso — por enquanto só os assistentes e o terminal usam, com o recurso experimental ligado; a tela nas Configurações vem numa próxima versão. Nada é instalado nem executado por você.',
        en: 'Environments (experimental, off by default): the groundwork that detects whether Docker is available and explains how to install it. There is no screen for it yet — for now only the assistants and the terminal use it, with the experimental feature on; the Settings screen comes in a later release. Nothing is installed or run for you.',
      },
    ],
    fixes: [
      {
        pt: 'Uma sessão com um comando em execução agora aparece como "rodando há X" na lista, em vez de "parada há X horas"; se estiver esperando a vez na fila de trabalho pesado, aparece "na fila".',
        en: 'A session with a command running now shows "running X" in the list instead of "idle for X hours"; one waiting its turn in the heavy-job queue shows "queued".',
      },
      {
        pt: 'O aviso de "sem atividade há 30 min" não dispara mais para quem está executando um comando, um teste longo ou esperando a fila de trabalho pesado.',
        en: 'The "no activity for 30 min" alert no longer fires for a worker running a command, a long test or waiting in the heavy-job queue.',
      },
      {
        pt: 'Benchmark: "Resultado firme" só aparece com pelo menos 3 das 4 dimensões medidas; com menos, o cartão diz "Só custo medido" e o veredito é "Sem dados suficientes".',
        en: 'Benchmark: "Firm result" only appears with at least 3 of the 4 dimensions measured; with fewer, the card says "Only cost measured" and the verdict is "Not enough data".',
      },
      {
        pt: 'Benchmark: as peças mantêm suas sessões mesmo depois que o worker é fechado, então mais entregas passam a ter custo, tempo e tamanho.',
        en: 'Benchmark: pieces keep their sessions after the worker is closed, so more deliveries now have cost, time and size.',
      },
      {
        pt: 'Benchmark: o tempo de uma peça em revisão conta até a entrega do worker, as rodadas de revisão vêm do histórico de fases e "Aceita" segue a validação do dono.',
        en: 'Benchmark: the time of a piece in review counts up to the worker\'s handback, review rounds come from the phase history and "Accepted" follows the owner\'s validation.',
      },
      {
        pt: 'Benchmark: colunas sem medição agora dizem, ao passar o mouse, por que não há dado.',
        en: 'Benchmark: columns with no measurement now say, on hover, why there is no data.',
      },
      {
        pt: 'Navegador da sessão: ao abrir, ao reabrir depois de fechar e ao criar uma aba nova, ele agora mostra a página inicial em vez de uma tela vazia (about:blank), igual ao seu navegador.',
        en: 'Session browser: when it opens, reopens after being closed, or gets a new tab, it now shows the home page instead of an empty screen (about:blank), like your own browser.',
      },
    ],
  },
  '2.228.1': {
    features: [],
    fixes: [{
      pt: 'Cofre no Mac: uma falha ao configurar a proteção explica o que aconteceu e permite tentar de novo ou continuar com a senha do cofre e palavras de recuperação, sem Touch ID.',
      en: 'Vault on Mac: a setup failure explains what happened and lets you retry or continue with a vault password and recovery words, without Touch ID.',
    }],
  },
  '2.228.0': {
    features: [
      {
        pt: 'Navegador: ele sempre abre numa página inicial (por padrão, o Google; você muda em Ajustes → Navegador) — nada de tela vazia, e cada aba nova abre nela também.',
        en: 'Browser: it always opens on a home page (Google by default; change it in Settings → Browser) — no more empty screen, and every new tab opens on it too.',
      },
      {
        pt: 'Navegador: "Fechar navegador" fecha todas as abas e encerra o navegador; "Minimizar navegador" só o esconde — ele continua rodando e as abas estão lá quando você abrir de novo.',
        en: 'Browser: "Close browser" closes every tab and shuts it down; "Minimize browser" only hides it — it keeps running and your tabs are there when you reopen.',
      },
      {
        pt: 'Navegador minimizado por mais de 30 minutos é parado para poupar memória, mas a lista de abas é guardada: ao abrir, as abas voltam (recarregadas) e o aviso diz isso.',
        en: 'A browser minimized for over 30 minutes is stopped to save memory, but its tab list is kept: when you reopen it the tabs come back (reloaded) and a notice says so.',
      },
    ],
    fixes: [
      {
        pt: 'Ambientes de teste isolados: o que foi gravado numa execução isolada agora persiste de forma confiável, e a medição do escopo ficou bem mais rápida.',
        en: 'Isolated test runs: what a run saves now persists reliably, and measuring a run scope is much faster.',
      },
      {
        pt: 'Desenvolvimento: a checagem antes de salvar o trabalho repete uma vez, isolado, o teste que falhou por demora da máquina, em vez de perder a rodada inteira.',
        en: 'Development: the pre-commit check retries a test that failed under machine load once, alone, instead of throwing the whole run away.',
      },
      {
        pt: 'Navegador da sessão: o cadeado abre direto, sem pedir o cofre — ele não guarda nada seu. O navegador pessoal continua pedindo.',
        en: "Session browser: the padlock now opens right away, without asking for the vault — it holds nothing of yours. Your personal browser still asks.",
      },
      {
        pt: 'Painel Live: uma peça que já saiu numa versão publicada sai sozinha de "Revisão do líder" e de "PR · merge", mesmo depois que a sessão que fez o trabalho foi fechada.',
        en: 'Live board: a piece that already shipped in a published version leaves "Leader review" and "PR · merge" by itself, even after the session that did the work was closed.',
      },
      {
        pt: 'Painel Live: o líder que assumiu de outro (ou que abriu as sessões de uma tarefa) passa a contar como líder dela, em vez de a tarefa aparecer "Sem líder".',
        en: 'Live board: a leader who took over from another (or who started a task\'s sessions) now counts as that task\'s leader, instead of the task showing "No leader".',
      },
      {
        pt: 'Painel Live: cartões parados em revisão dizem "esperando o líder" em vez de mostrar 0%, e as peças antigas ficam só no grupo "Antigas" na aba Tudo.',
        en: 'Live board: cards waiting in review say "waiting for the leader" instead of showing 0%, and old pieces stay only in the "Old" group in the All tab.',
      },
      {
        pt: 'A fila de testes pesados não deixa mais rodadas iniciadas pelo agentop esperando sem avançar e mostra quem ocupa a vaga manualmente.',
        en: 'Heavy test queue no longer starves jobs started through agentop and shows manual lock holders.',
      },
    ],
  },
  '2.227.0': {
    features: [
      {
        pt: 'Quadro e lista de sessões agora sobrevivem a uma queda do disco: o app guarda a última cópia boa e um backup.',
        en: 'The board and the session list now survive a disk crash: the app keeps the last good copy and a backup.',
      },
      {
        pt: 'Quando um líder some, a custódia passa para o próximo, que recebe os lembretes de retomada, bloqueio e revisão.',
        en: 'When a leader vanishes, custody passes to the next one, which gets the wake, blocked and review reminders.',
      },
      {
        pt: 'Toda alteração no quadro agora registra quem a fez.',
        en: 'Every board change now records who made it.',
      },
    ],
    fixes: [],
  },
  '2.226.0': {
    features: [
      {
        pt: 'Painel Live: um líder que conduz várias tarefas ao mesmo tempo agora aparece em cada uma delas.',
        en: 'Live board: a leader running several tasks at once now shows up on each of them.',
      },
      {
        pt: 'Navegador: agora é possível apagar os perfis salvos, com confirmação pelo cofre.',
        en: 'Browser: you can now delete saved profiles, confirmed through the vault.',
      },
      {
        pt: 'Tarefas: o repositório de uma tarefa é definido por você na tela da tarefa (com confirmação pelo cofre); as sessões não podem alterá-lo.',
        en: "Tasks: a task's repository is set by you on the task screen (confirmed through the vault); sessions cannot change it.",
      },
    ],
    fixes: [
      {
        pt: 'Limpeza automática: cópias antigas são compactadas e guardadas; os logs do servidor passam a rotacionar.',
        en: 'Automatic cleanup: old copies are compressed and kept; server logs now rotate.',
      },
      {
        pt: 'Rodadas de teste não alcançam mais o seu app real pela rede, nem alteram arquivos da sua pasta pessoal.',
        en: 'Test runs can no longer reach your real app over the network, nor change files in your home folder.',
      },
      {
        pt: 'Uma sessão renomeada não mostra mais o nome duas vezes na conversa.',
        en: 'A renamed session no longer shows its name twice in the chat.',
      },
      {
        pt: 'Menu lateral: quando ele está aberto por cima da página, clicar fora dele (ou apertar Esc) o recolhe. O clique usado para fechar não aciona o que estava embaixo.',
        en: 'Side menu: when it is open over the page, clicking outside it (or pressing Esc) folds it back. The click that closes it does not trigger whatever was underneath.',
      },
    ],
  },
  '2.225.0': {
    features: [
      {
        pt: 'Entrega garantida: aprovações agora têm prova, a base de tarefas ganhou uma proteção contra gravações indevidas, é possível provar que uma peça entrou num release e os relógios de custódia ficam registrados.',
        en: 'Guaranteed delivery: approvals now carry proof, the task store has a guard against improper writes, you can prove a piece is included in a release, and custody clocks are recorded.',
      },
      {
        pt: 'Rodadas de teste pelo terminal ficam isoladas do seu app real: não herdam as chaves de comportamento do app e não alcançam o servidor de verdade.',
        en: 'Test runs started from the command line are now isolated from your real app: they no longer inherit its behaviour switches or reach the real server.',
      },
      {
        pt: 'O modo autônomo responde aos pedidos de permissão com uma lista positiva do que é permitido, e avisa quando não consegue responder.',
        en: 'Autonomous mode answers permission prompts using a positive allow-list, and tells you when it cannot.',
      },
      {
        pt: 'Tarefas: troque o repositório de uma tarefa com `agentop task edit <ref> --repo`, pelo MCP ou pela API.',
        en: "Tasks: change a task's repository with `agentop task edit <ref> --repo`, the MCP or the API.",
      },
    ],
    fixes: [
      {
        pt: 'A limpeza automática agora também gira rodadas e vereditos antigos, em vez de deixá-los acumular.',
        en: 'Automatic cleanup now also rotates old runs and verdicts instead of letting them pile up.',
      },
    ],
  },
  '2.224.2': {
    features: [],
    fixes: [
      {
        pt: 'Quando o motor encerra uma conversa que abriu para você, as outras sessões que você silenciou continuam silenciadas.',
        en: 'When the engine ends a conversation it opened for you, the other sessions you muted stay muted.',
      },
    ],
  },
  '2.224.1': {
    features: [],
    fixes: [
      {
        pt: 'Uso dos planos: as vagas livres agora descontam as sessões que já estão rodando em cada conta, e a lista de sessões vivas deixa de vir vazia.',
        en: 'Plan usage: free slots now subtract the sessions already running on each account, and the live sessions list is no longer empty.',
      },
      {
        pt: 'Abrir uma sessão de tarefa num repositório irmão da mesma organização (ou no mesmo repositório depois de mudar de dono) passa a funcionar, com um aviso; outro repositório continua recusado, e --force agora vale de verdade.',
        en: 'Starting a task session in a sibling repository of the same organization (or the same repository after an owner move) now works, with a note; another repository is still refused, and --force now really applies.',
      },
    ],
  },
  '2.224.0': {
    features: [
      {
        pt: 'Conversas com a Nay abertas pelo motor agora viram sessões do app: aparecem na lista enquanto acontecem, vão para Encerradas quando terminam e podem ser reabertas com o contexto.',
        en: 'Conversations with Nay opened by the engine now become app sessions: they show in the list while they happen, move to Ended when they finish, and can be reopened with their context.',
      },
      {
        pt: 'Assistentes podem listar essas conversas e ler o que foi dito pela ferramenta MCP, incluindo a sessão de cada uma.',
        en: 'Assistants can list those conversations and read what was said through the MCP tools, including each one\'s session.',
      },
    ],
    fixes: [],
  },
  '2.223.0': {
    features: [
      {
        pt: 'Ligar para a Nay no clique direito do botão dela: o botão "Ligar para a Nay" aparece ao lado do Cofre, e vira "Voltar para a ligação" quando há uma em andamento.',
        en: 'Call Nay from her button\'s right-click menu: a "Call Nay" button sits next to the Vault, and turns into "Back to the call" while one is in progress.',
      },
      {
        pt: 'Assistentes líderes também podem ver o estado da ligação e pedir para iniciá-la pela ferramenta MCP, pela mesma fonte do botão.',
        en: 'Leader assistants can also read the call state and ask to start it through an MCP tool, from the same source as the button.',
      },
    ],
    fixes: [],
  },
  '2.222.0': {
    features: [
      {
        pt: 'Navegador do modelo: veja o assistente navegando na web em tempo real, com um cadeado que mostra quando ele está numa página protegida e desbloqueio com o cofre quando precisar entrar numa conta.',
        en: 'Model browser: watch the assistant browse the web in real time, with a padlock showing when it is on a protected page and a vault unlock when it needs to sign in.',
      },
      {
        pt: 'O navegador aparece como um cartão dentro da conversa e pode ser aberto em tela cheia.',
        en: 'The browser shows up as a card inside the conversation and can be opened full screen.',
      },
      {
        pt: 'Seu próprio navegador na barra da direita, para abrir páginas sem sair da sessão.',
        en: 'Your own browser in the right rail, to open pages without leaving the session.',
      },
      {
        pt: 'Janelas flutuantes que seguem você entre páginas: o navegador continua visível ao ir de Sessões para Tarefas, com Voltar e minimizar, e um aviso mostra o estado da sessão.',
        en: 'Floating windows that follow you across pages: the browser stays visible when you go from Sessions to Tasks, with Back and minimize, and a chip shows the session state.',
      },
    ],
    fixes: [
      {
        pt: 'Limpeza automática mais ampla: ambientes de teste encerrados, cópias temporárias antigas e restos de pacotes do git são apagados com segurança — nunca o que está marcado para manter, em uso ou de outro usuário.',
        en: 'Wider automatic cleanup: finished test environments, old temporary copies and leftover git pack files are removed safely — never anything marked to keep, in use or owned by another user.',
      },
    ],
  },
  '2.221.4': {
    features: [],
    fixes: [
      {
        pt: 'Correções de estabilidade do motor.',
        en: 'Engine stability fixes.',
      },
    ],
  },
  '2.221.3': {
    features: [],
    fixes: [
      {
        pt: 'Menu lateral: quando ele está aberto por cima da página, clicar fora dele (ou apertar Esc) o recolhe. O clique usado para fechar não aciona o que estava embaixo.',
        en: 'Side menu: when it is open over the page, clicking outside it (or pressing Esc) folds it back. The click that closes it does not trigger whatever was underneath.',
      },
      {
        pt: 'agentop run --serve não recusa mais subir o servidor de teste achando, por engano, que está dentro de um trabalho pesado.',
        en: 'agentop run --serve no longer refuses to start the test server by wrongly thinking it runs inside a heavy job.',
      },
    ],
  },
  '2.221.2': {
    features: [],
    fixes: [
      {
        pt: 'Ao reabrir uma conversa do Codex, do OpenCode ou de harnesses ACP, mensagens enviadas por outras sessões ou pelo próprio harness não aparecem mais como se fossem suas.',
        en: 'Reopening a Codex, OpenCode or ACP harness conversation no longer shows messages sent by other sessions or by the harness itself as if they were yours.',
      },
      {
        pt: 'Correções de estabilidade do motor.',
        en: 'Engine stability fixes.',
      },
    ],
  },
  '2.221.1': {
    features: [],
    fixes: [
      {
        pt: 'Limpeza automática: um ambiente de teste descartável (agentop run) nunca mais apaga pastas reais fora dele; lá dentro a limpeza só simula e registra o motivo.',
        en: 'Automatic cleanup: a throwaway test environment (agentop run) never deletes real folders outside it again; there the cleanup only simulates and records why.',
      },
      {
        pt: 'Correções de estabilidade do motor.',
        en: 'Engine stability fixes.',
      },
    ],
  },
  '2.221.0': {
    features: [
      {
        pt: 'Agentes: quando o motor oferece ferramentas próprias, elas aparecem para os assistentes pelo MCP do agentistics, com o mesmo registro de auditoria das outras ações.',
        en: 'Agents: when the engine offers tools of its own, assistants get them through the agentistics MCP, with the same audit trail as every other action.',
      },
    ],
    fixes: [],
  },
  '2.220.0': {
    features: [
      {
        pt: 'Fluxos (experimental): pastas de trabalho de sessões já publicadas e sem mudanças são apagadas sozinhas; arquivos como .env ou backups fazem a pasta ficar, e um arquivo .agentistics-keep protege qualquer pasta.',
        en: 'Flows (experimental): work folders of sessions that are already published and have no changes are removed on their own; files such as .env or backups keep the folder, and an .agentistics-keep file protects any folder.',
      },
    ],
    fixes: [
      {
        pt: 'Backups: o limite de 3 GB passa a contar o tamanho real de cada arquivo.',
        en: 'Backups: the 3 GB limit now counts the real size of each file.',
      },
      {
        pt: 'Uso: a aba abre em menos de 1 segundo (antes levava vários segundos); os gráficos de baixo carregam logo em seguida.',
        en: 'Usage: the tab opens in under 1 second (it used to take several seconds); the charts further down load right after.',
      },
    ],
  },
  '2.219.0': {
    features: [
      {
        pt: 'Fluxos (experimental): a cada 6 horas e ao publicar, o agentistics apaga cópias de segurança de sessões cujo trabalho já está no repositório remoto.',
        en: 'Flows (experimental): every 6 hours and on publish, agentistics removes session safety copies whose work is already on the remote repository.',
      },
      {
        pt: 'Backups: ficam no máximo 7 e no máximo 3 GB no total; o mais novo nunca é apagado.',
        en: 'Backups: at most 7 and at most 3 GB in total are kept; the newest is never removed.',
      },
    ],
    fixes: [],
  },
  '2.218.4': {
    features: [],
    fixes: [
      {
        pt: 'Uso dos planos: o botão do rodapé volta a ter o ícone do velocímetro e as mesmas bordas dos outros botões.',
        en: 'Plan usage: the footer button shows the gauge icon again and has the same corners as the other buttons.',
      },
    ],
  },
  '2.218.3': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: encerrar pelo celular uma sessão que ainda está em uso pede confirmação antes de forçar.',
        en: 'Sessions: ending a session that is still in use from a phone asks for confirmation before forcing it.',
      },
      {
        pt: 'Sessões: uma sessão encerrada não mostra mais que está trabalhando.',
        en: 'Sessions: an ended session no longer shows that it is working.',
      },
      {
        pt: 'Contas: a troca manual de conta diz para tentar de novo quando a sessão terminar, em vez de prometer uma nova tentativa automática.',
        en: 'Accounts: a manual account switch tells you to try again when the session finishes instead of promising an automatic retry.',
      },
    ],
  },
  '2.218.2': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: enquanto o assistente trabalha, o andamento mostra o passo concluído e o que vem a seguir, em vez de ficar parado no último passo.',
        en: 'Sessions: while the assistant works, progress shows the finished step and what comes next instead of sitting on the last step.',
      },
    ],
  },
  '2.218.1': {
    features: [],
    fixes: [
      {
        pt: 'Contas: a agenda de uso por agentes tem um único Salvar, no rodapé da gaveta, ao lado de Descartar; ao sair com mudanças, o app pergunta se você quer salvar.',
        en: 'Accounts: the agent-use schedule has a single Save, in the drawer footer next to Discard; leaving with changes asks whether to save them.',
      },
      {
        pt: 'Contas: a gaveta da conta ficou mais estreita, abre abaixo da barra de cima e mostra Limites de gasto, Plano e Apelido em seções que você abre quando precisar.',
        en: 'Accounts: the account drawer is narrower, opens below the top bar and keeps Spend limits, Plan and Nickname in sections you open when needed.',
      },
      {
        pt: 'Uso dos planos: o botão com nome fica na barra lateral e, no celular, o popup abre pelo menu "Ir para".',
        en: 'Plan usage: the labelled button sits in the sidebar, and on the phone the popup opens from the "Go to" menu.',
      },
    ],
  },
  '2.218.0': {
    features: [
      {
        pt: 'Sessões: uma sessão que está sendo usada ao vivo não é mais encerrada por troca de conta, passagem de líder ou encerramento automático; a troca de conta espera, e o botão Encerrar pede confirmação antes de forçar.',
        en: 'Sessions: a session that is in live use is no longer ended by an account switch, a leader hand-off or an automatic close; the account switch waits, and the End button asks before forcing it.',
      },
    ],
    fixes: [
      {
        pt: 'Chat: as notas internas que o app junta à sua mensagem não aparecem mais na sua bolha nem como uma bolha separada, também no histórico de sessões encerradas.',
        en: 'Chat: the internal notes the app attaches to your message no longer show in your bubble or as a separate bubble, including in the history of ended sessions.',
      },
    ],
  },
  '2.217.6': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: o menu do clique direito agora é agrupado por assunto (Abrir, Tarefa, Organizar, Tipo), abre os grupos ao passar o mouse ou com o teclado e fica sempre dentro da tela; "Encerrar sessão" aparece em toda sessão ativa.',
        en: 'Sessions: the right-click menu is now grouped by subject (Open, Task, Organize, Type), opens each group on hover or with the keyboard and always stays inside the screen; "End session" shows on every live session.',
      },
    ],
  },
  '2.217.5': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: renomear uma sessão com o mesmo nome não repete mais a renomeação no chat, e uma nova tentativa só diz "renomeado" depois que o assistente recebeu o nome.',
        en: 'Sessions: renaming a session to the same name no longer repeats the rename in the chat, and a retry only says "renamed" once the assistant has received the name.',
      },
      {
        pt: 'Calendário: a janela de detalhes de um item agora fica sempre dentro da tela, em qualquer canto e tamanho de janela.',
        en: 'Calendar: the details popup of an item now always stays inside the screen, in any corner and window size.',
      },
    ],
  },
  '2.217.4': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: o clique direito agora sempre mostra "Encerrar sessão" numa sessão que está rodando, mesmo quando ela está trabalhando.',
        en: 'Sessions: right-click now always offers "End session" on a running session, even while it is working.',
      },
      {
        pt: 'Passagem de líder: o líder antigo fecha sozinho em até 10 minutos depois que o novo assume, e vai para a pasta de finalizadas.',
        en: 'Leader hand-off: the old leader now closes on its own within 10 minutes after the new one takes over, and is filed in the finished folder.',
      },
    ],
  },
  '2.217.3': {
    features: [],
    fixes: [
      {
        pt: 'Calendário: cada tarefa aparece no dia do prazo que você definiu no quadro. "Atrasada" agora só quer dizer que esse prazo passou.',
        en: 'Calendar: each task shows on the due date you set on the board. "Overdue" now only means that date has passed.',
      },
      {
        pt: 'Calendário: tarefas adiadas ou abandonadas não contam mais como atrasadas, e nada aparece previsto para um dia que já passou.',
        en: 'Calendar: deferred or abandoned tasks no longer count as overdue, and nothing is forecast for a day already gone.',
      },
    ],
  },
  '2.217.2': {
    features: [],
    fixes: [
      {
        pt: 'Calendário: as versões do próprio agentistics não aparecem mais como se fossem suas. Só aparecem versões que têm peças suas, com a data da tag no seu repositório.',
        en: "Calendar: agentistics' own versions no longer show up as if they were yours. Only versions that carry your pieces appear, dated by the tag in your repository.",
      },
    ],
  },
  '2.217.1': {
    features: [],
    fixes: [
      {
        pt: 'Calendário no celular: as visões Dia e Cronograma mostram a data, a escolha de visão e o botão Hoje, como no desenho aprovado.',
        en: 'Calendar on phones: the Day and Schedule views show the date, the view picker and the Today button, as in the approved design.',
      },
    ],
  },
  '2.217.0': {
    features: [
      {
        pt: 'Calendário: uma nova linha do tempo mostra cada tarefa com suas subtarefas, e a visão de Dia agora é a linha do tempo do dia.',
        en: 'Calendar: a new timeline shows each task with its subtasks, and the Day view is now the day\'s timeline.',
      },
      {
        pt: 'Ao vivo: abre bem mais rápido logo depois que o aplicativo inicia.',
        en: 'Live: opens much faster right after the app starts.',
      },
      {
        pt: 'Tarefas: a aba Atividade, a Visualização e o botão de ordenação em português; reserva cabe em uma linha.',
        en: 'Tasks: the Activity tab, the View panel and the sort button now speak Portuguese; the claim pill fits on one line.',
      },
      {
        pt: 'Endereço desconhecido abre a página inicial em vez de ficar carregando.',
        en: 'An unknown address opens the home page instead of staying on the loading screen.',
      },
    ],
    fixes: [],
  },
  '2.216.0': {
    features: [
      {
        pt: 'Benchmark: as barras de pontuação e as partes coloridas do desenho aprovado voltaram; a tabela de tarefas abre pelas comparações que menos compensaram.',
        en: 'Benchmark: the score bars and coloured parts of the approved design are back; the task table opens with the comparisons that paid off least first.',
      },
      {
        pt: 'Ao vivo: abre mais rápido.',
        en: 'Live: opens faster.',
      },
      {
        pt: 'Tarefas: a página inteira agora fala português quando o aplicativo está em português.',
        en: 'Tasks: the whole page now speaks Portuguese when the app is in Portuguese.',
      },
    ],
    fixes: [],
  },
  '2.215.0': {
    features: [
      {
        pt: 'Benchmark: a tela agora segue o desenho aprovado até os últimos detalhes.',
        en: 'Benchmark: the screen now follows the approved design down to the last details.',
      },
      {
        pt: 'Tarefas: mensagem mais clara quando o quadro está vazio ou quando uma busca não encontra nada.',
        en: 'Tasks: a clearer message when the board is empty or when a search finds nothing.',
      },
    ],
    fixes: [
      {
        pt: 'O aviso "nada arquivado ainda" não aparece mais para trabalho realmente entregue nem para movimentos automáticos; só aparece quando você mesmo tenta concluir algo em que ninguém trabalhou.',
        en: 'The "nothing filed yet" warning no longer shows up for work that was really delivered, nor for automatic moves; it only shows when you yourself try to finish something nobody worked on.',
      },
      {
        pt: 'Quando concluir algo é recusado, aparece uma mensagem só, sem um aviso repetido por cima da janela.',
        en: 'When finishing is refused, you see one message only, not a repeated warning on top of the window.',
      },
    ],
  },
  '2.214.0': {
    features: [
      {
        pt: 'Benchmark: agora igual ao desenho aprovado, inclusive nas comparações que ainda não têm medição.',
        en: 'Benchmark: now matches the approved design, including comparisons that have no measurement yet.',
      },
      {
        pt: 'Live: o trabalho entregue que já saiu da fila também é publicado por conta própria.',
        en: 'Live: delivered work that already left the queue is also published on its own.',
      },
    ],
    fixes: [
      {
        pt: 'Uma edição ou troca de status recusada agora mostra uma mensagem com o motivo em palavras simples, também no modo autônomo.',
        en: 'A refused edit or status change now shows a message with the reason in plain words, even in autonomous mode.',
      },
    ],
  },
  '2.213.0': {
    features: [
      {
        pt: 'Benchmark refeito no desenho aprovado, com "Por tarefa" em páginas e "Como funciona?" explicando o método passo a passo.',
        en: 'Benchmark rebuilt to the approved design, with "By task" in pages and a "How it works" explaining the method step by step.',
      },
      {
        pt: 'Benchmark: com o histórico real, compara peças com 1 rodada de QA contra 2 ou mais, e 1 sessão contra 5 ou mais, dentro do mesmo tamanho — como indício observado, não como prova. Ainda não há nota de 0 a 100, porque nenhum experimento controlado rodou.',
        en: 'Benchmark: with the real history it compares pieces with 1 QA round against 2 or more, and 1 session against 5 or more, within the same size — as observed evidence, not proof. There is no 0–100 score yet, because no controlled experiment has run.',
      },
      {
        pt: 'Live: o status da peça no quadro sempre vale — abandonada ou concluída saem das colunas ativas e bloqueada aparece como bloqueada.',
        en: 'Live: a piece\'s status on the board always wins — abandoned or done pieces leave the active columns and a blocked one shows as blocked.',
      },
      {
        pt: 'Live: o trabalho entregue cuja versão já foi publicada passa sozinho para Publicado, e peças antigas sem líder ganham um único aviso com um botão para resolver.',
        en: 'Live: delivered work whose version is already published moves to Published on its own, and old pieces without a leader get a single notice with a one-click action.',
      },
    ],
    fixes: [
      {
        pt: 'Proteção do dono: renomear e outras edições continuam como antes; uma edição recusada agora mostra um erro em vez de falhar em silêncio, e aprovar entregas no modo protegido exige a prova do dono.',
        en: 'Owner protection: renaming and other edits work as before; a refused edit now shows an error instead of failing quietly, and approving deliveries in protected mode needs the owner\'s proof.',
      },
    ],
  },
  '2.212.0': {
    features: [
      {
        pt: 'Benchmark com números reais: entregas por semana, tempo até publicar, tempo ativo e custo, cada um com a fórmula e o que não entra na conta.',
        en: 'Benchmark with real numbers: deliveries per week, time to publish, active time and cost, each with its formula and what is left out.',
      },
      {
        pt: 'Benchmark: o período aparece no seu fuso e em "Tudo" mostra desde quando há histórico; a tela, a API e o MCP dão os mesmos números.',
        en: 'Benchmark: the period shows in your time zone, and "All" says since when there is history; the screen, the API and MCP give the same numbers.',
      },
      {
        pt: 'Calendário e Live abrem dentro da barra (de baixo ou da direita), como os outros painéis, em vez de trocar de página — também no celular.',
        en: 'Calendar and Live open inside the panel bar (bottom or right) like the other panels, instead of leaving the page — on phones too.',
      },
    ],
    fixes: [
      {
        pt: 'Calendário: cada versão publicada mostra o que de fato entregou; uma peça só citada em outra não conta mais como entrega.',
        en: 'Calendar: each published version shows what it really delivered; a piece only mentioned by another no longer counts as delivered.',
      },
      {
        pt: 'Calendário: abre já no formato certo, sem a animação que encolhia a tela até se ajeitar.',
        en: 'Calendar: opens in the right layout straight away, without the animation that shrank the screen until it settled.',
      },
      {
        pt: 'Sessões do OpenCode por gateway voltam a mostrar as métricas da sessão (tokens, custo, commits).',
        en: 'OpenCode sessions behind a gateway show their session metrics again (tokens, cost, commits).',
      },
      {
        pt: 'O agentistics não espera mais 10 minutos por um "servidor" que, na verdade, é outro programa qualquer com o mesmo número.',
        en: 'agentistics no longer waits 10 minutes for a "server" that is actually some other program with the same number.',
      },
    ],
  },
  '2.211.0': {
    features: [
      {
        pt: 'Livro: quando um novo líder assume, os workers do líder anterior passam a responder a ele sozinhos, sem nenhum passo manual.',
        en: 'Book: when a new leader takes over, the previous leader\'s workers start reporting to it on their own, with no manual step.',
      },
      {
        pt: 'Livro: o líder antigo não consegue mais agir no lugar do novo depois da passagem.',
        en: 'Book: after the hand-off, the old leader can no longer act in place of the new one.',
      },
    ],
    fixes: [],
  },
  // Placeholder version for BOOT.LOCK-REBOOT: the leader sets the real number at release.
  '2.210.1': {
    features: [],
    fixes: [
      {
        pt: 'Depois que o computador reinicia, o agentistics volta a subir sozinho, sem precisar ser iniciado à mão.',
        en: 'After the computer restarts, agentistics starts by itself again — no need to start it by hand.',
      },
      {
        pt: 'Quando o agentistics se recusa a iniciar por achar que outro servidor está rodando, a mensagem agora diz que programa é esse.',
        en: 'When agentistics refuses to start because it thinks another server is running, the message now says which program that is.',
      },
    ],
  },
  '2.210.0': {
    features: [
      {
        pt: 'Livro: o novo líder confirma a passagem sozinho, pela própria sessão, sem nenhum passo manual.',
        en: 'Book: the new leader confirms the hand-off on its own, from its own session, with no manual step.',
      },
      {
        pt: 'Livro: uma passagem em andamento sobrevive a um reinício do agentistics; se o tempo acabou, ela é desfeita com segurança e o líder antigo continua.',
        en: 'Book: a hand-off in progress survives an agentistics restart; if its time ran out, it is safely undone and the old leader stays.',
      },
      {
        pt: 'Livro: o novo líder fica ligado ao líder anterior, e o líder antigo perde o papel de líder quando é encerrado.',
        en: 'Book: the new leader is linked to the previous one, and the old leader loses its leader role when it is closed.',
      },
    ],
    fixes: [
      {
        pt: 'Livro: um arquivo do livro corrompido não derruba mais o motor; só as funções do livro ficam indisponíveis.',
        en: 'Book: a corrupt book file no longer takes the engine down; only the book features become unavailable.',
      },
    ],
  },
  '2.209.3': {
    features: [],
    fixes: [
      {
        pt: 'Sessões: o popup de uso continua aberto quando chegam mensagens ou atualizações da sessão; clique fora, Esc e o botão ainda fecham normalmente.',
        en: 'Sessions: the usage popup stays open when messages or session updates arrive; outside click, Escape and the button still close it normally.',
      },
      {
        pt: 'Ao vivo e Calendário: a primeira carga espera um servidor lento com um carregamento centralizado; depois de 60 s aparece um alerta local com "Tentar de novo", em vez de um falso aviso de servidor offline.',
        en: 'Live and Calendar: the first load waits for a slow server with a centred loader; after 60 s a local "Try again" alert appears instead of a false "server offline" banner.',
      },
    ],
  },
  '2.209.2': {
    features: [],
    fixes: [
      {
        pt: 'Calendário: um prazo urgente num dia vazio do mês não fica mais escondido por causa de outro dia cheio da mesma semana.',
        en: 'Calendar: an urgent deadline on an empty month day is no longer hidden by another busy day of the same week.',
      },
      {
        pt: 'Calendário: as faixas das versões voltam a aparecer no mês, mesmo em telas mais baixas.',
        en: 'Calendar: version ribbons show again in the month view, even on shorter screens.',
      },
      {
        pt: 'Calendário no celular: os pontinhos do dia de hoje agora aparecem sobre o fundo laranja.',
        en: 'Calendar on the phone: the dots on today are now visible on the orange background.',
      },
    ],
  },
  '2.209.1': {
    features: [],
    fixes: [
      {
        pt: 'Calendário: no mês, os dias futuros da semana atual mostram as previsões, em vez de só "+N".',
        en: 'Calendar: in the month view, future days of the current week show their predictions instead of only "+N".',
      },
      {
        pt: 'Calendário: o "+N" diz o que está escondido (por exemplo, "7 iniciadas, 1 versão ou prazo").',
        en: 'Calendar: "+N" now says what is hidden (for example, "7 started, 1 version or deadline").',
      },
      {
        pt: 'Calendário no celular: o dia de hoje mostra quantas peças estão atrasadas.',
        en: 'Calendar on the phone: today shows how many pieces are overdue.',
      },
    ],
  },
  '2.209.0': {
    features: [
      {
        pt: 'Livro: a passagem de liderança agora é de verdade — o líder abre um sucessor pelo livro, e o sucessor confirma com a prova da própria sessão.',
        en: 'Book: the leadership hand-off is now real — the leader opens a successor through the book, and the successor confirms with its own session proof.',
      },
      {
        pt: 'Livro: quando o sucessor confirma, o líder antigo é encerrado automaticamente.',
        en: 'Book: when the successor confirms, the old leader is closed automatically.',
      },
    ],
    fixes: [
      {
        pt: 'Livro: uma passagem que falhou não bloqueia mais a próxima tentativa.',
        en: 'Book: a failed hand-off no longer blocks the next attempt.',
      },
    ],
  },
  '2.208.0': {
    features: [
      {
        pt: 'Livro: novo comando `agentop book` para ler as páginas do livro de passagem da liderança; um livro com defeito não derruba mais o resto do app.',
        en: 'Book: new `agentop book` command to read the pages of the leadership hand-off book; a damaged book no longer takes the rest of the app down.',
      },
    ],
    fixes: [
      {
        pt: 'Calendário: o que está atrasado aparece agrupado em um só aviso "N atrasadas" no dia de hoje, no mês e na semana, em vez de empilhar tudo em hoje.',
        en: 'Calendar: overdue work shows as one "N overdue" chip on today, in the month and week views, instead of piling up on today.',
      },
      {
        pt: 'Calendário: peças em andamento sem histórico ganham uma previsão em dia futuro, e nenhuma previsão cai no passado.',
        en: 'Calendar: in-progress work with no history gets a forecast on a future day, and no forecast lands in the past.',
      },
      {
        pt: 'Calendário: as versões publicadas do repositório voltam a aparecer.',
        en: 'Calendar: the repository\'s published versions show again.',
      },
    ],
  },
  '2.207.1': {
    features: [],
    fixes: [
      {
        pt: 'Hermes: a conversa estruturada não oferece mais abrir no terminal nem aparece como precisando de você depois de concluir um turno.',
        en: 'Hermes: structured conversations no longer offer opening in a terminal or appear to need you after finishing a turn.',
      },
      {
        pt: 'Lista de sessões: cada linha diz como a sessão foi ligada à conversa (antes vinha vazio).',
        en: 'Session list: each row now says how the session was linked to its conversation (it used to be empty).',
      },
      {
        pt: 'Preferências: idioma, tema e as outras preferências voltam a ser salvas mesmo quando a pasta escolhida para o agente do painel foi apagada.',
        en: 'Preferences: language, theme and the other preferences save again even when the folder chosen for the panel agent was deleted.',
      },
      {
        pt: 'Uso dos planos: os dois anéis (5 h em cima, semana embaixo) agora começam do mesmo lado e crescem no mesmo sentido.',
        en: 'Plan usage: both arcs (5 h on top, week below) now start on the same side and grow the same way.',
      },
    ],
  },
  '2.207.0': {
    features: [],
    fixes: [
      {
        pt: 'O agentistics é um app local só: conexões de time, contas, quadros compartilhados e a gravação de telas de time foram removidos; tudo roda na sua máquina.',
        en: 'agentistics is one local app: team connections, accounts and shared boards were removed; everything runs on your machine.',
      },
    ],
  },
  '2.206.0': {
    features: [
      {
        pt: 'Hermes: abra uma conversa com o agente Hermes pelo agentistics (página de sessões, painel ou '
          + '`agentop session hermes --bg`); o medidor de contexto e o título da conversa aparecem no painel.',
        en: 'Hermes: open a conversation with the Hermes agent from agentistics (sessions page, panel or '
          + '`agentop session hermes --bg`); the context gauge and the conversation title show in the panel.',
      },
      {
        pt: 'Painel flutuante: em Configurações → Chat, escolha quem responde — a persona de análise (padrão) ou o '
          + 'próprio agente do harness, numa pasta sua, com o nome que quiser e sem nenhum arquivo escrito nela.',
        en: 'Floating panel: in Settings → Chat, choose who answers — the analytics persona (default) or the '
          + "harness's own agent, in a folder of yours, under the name you pick, with no file written into it.",
      },
    ],
    fixes: [
      {
        pt: 'Custo: uma sessão sem nenhum uso cobrado aparece como "sem medição", não como custo zero; modelos atrás de gateway com uso real continuam com o preço da API, e um custo zero declarado pelo próprio harness continua zero.',
        en: 'Cost: a session with no billed usage shows as "not recorded", not as zero cost; models behind a gateway with real usage keep the API price, and a zero cost declared by the harness itself stays zero.',
      },
      {
        pt: 'OpenCode: sessões vazias (sem nenhuma mensagem) não entram mais nas métricas como sessões de custo zero.',
        en: 'OpenCode: empty sessions (no message at all) no longer count in the metrics as zero-cost sessions.',
      },
    ],
  },
  '2.205.1': {
    features: [
      {
        pt: 'Cofre: marque várias entradas e mova todas para um grupo (novo ou existente) de uma vez; se alguma falhar, a tela diz qual.',
        en: 'Vault: select several entries and move them all to a group (new or existing) at once; if any fails, the screen says which.',
      },
      {
        pt: 'Registrar tarefa: o botão de prancheta fica ao lado do botão de ligação, sem moldura, com uma explicação ao passar o mouse; clicar abre um painel com a prioridade e um prazo opcional com hora, botão Hoje e calendário novo (hoje em verde, dia escolhido em laranja).',
        en: 'Register a task: the clipboard button sits next to the call button, without a frame, with an explanation on hover; clicking opens a panel with the priority and an optional due date with time, a Today button and a new calendar (today in green, the chosen day in orange).',
      },
      {
        pt: 'Live: entregas sem nenhum líder vivo na tarefa aparecem na coluna "Sem líder", com o motivo; cartões de pedido mostram o texto do pedido como título.',
        en: 'Live: deliveries with no live leader on their task appear in the "No leader" column, with the reason; request cards show the request text as their title.',
      },
      {
        pt: 'Uso dos planos: cada conta mostra um indicador compacto (janela de 5 h em cima, semana embaixo) e uma setinha indica quando a lista tem mais contas para rolar.',
        en: 'Plan usage: each account shows a compact indicator (5 h window on top, week below) and a small arrow shows when the list has more accounts to scroll.',
      },
    ],
    fixes: [
      {
        pt: 'Registrar tarefa: enviar com o botão ligado voltava a mensagem para o campo de texto; agora ela chega e vira uma única subtarefa ligada ao pedido.',
        en: 'Register a task: sending with the button on put the message back in the box; now it arrives and becomes a single subtask linked to the request.',
      },
      {
        pt: 'Menu lateral recolhido: clicar num ícone abre o menu e o grupo daquele ícone.',
        en: 'Collapsed side menu: clicking an icon opens the menu and that icon\'s group.',
      },
      {
        pt: 'Menus de filtro mostram as opções inteiras, sem cortar o texto, e os filtros não se sobrepõem mais.',
        en: 'Filter menus show their options in full, without cutting the text, and filters no longer overlap.',
      },
    ],
  },
  '2.205.0': {
    features: [
      {
        pt: 'Registrar tarefa pelo chat: ligue o botão de prancheta no campo de mensagem, escolha a prioridade e, se quiser, o prazo; ao enviar, a mensagem vira uma subtarefa com esses campos, ligada ao seu pedido, e o botão desliga sozinho.',
        en: 'Register a task from the chat: turn on the clipboard button in the message box, pick the priority and, optionally, a due date; on send the message becomes a subtask with those fields, linked to your request, and the button turns itself off.',
      },
      {
        pt: 'Calendário e Live ganharam atalhos na barra de ícones do painel lateral.',
        en: 'Calendar and Live now have shortcuts in the side panel icon bar.',
      },
    ],
    fixes: [
      {
        pt: 'Menu lateral: clicar no título de um grupo não navega mais; o controle de expandir/recolher fica no topo e o botão do cabeçalho recolhe os dois menus.',
        en: 'Side menu: clicking a group title no longer navigates; the expand/collapse control sits at the top and the header button collapses both menus.',
      },
      {
        pt: 'Agentask: ao mudar o status de uma tarefa ou subtarefa, um indicador de carregamento aparece até o servidor confirmar; mover uma tarefa para Em revisão com subtarefas abertas pede confirmação e as subtarefas continuam visíveis.',
        en: 'Agentask: changing a task or subtask status shows a loading indicator until the server confirms; moving a task to In review with open subtasks asks for confirmation and the subtasks stay visible.',
      },
      {
        pt: 'Registrar tarefa com vários envios ao mesmo tempo não deixa mais cartões de pedido soltos nem falha à toa.',
        en: 'Registering tasks from several sends at once no longer leaves stray request cards behind or fails for no reason.',
      },
    ],
  },
  '2.204.9': {
    features: [],
    fixes: [
      {
        pt: 'Métricas: ao filtrar por OpenCode (ou outro harness que informa o próprio custo), o custo estimado deixa de aparecer zerado; vale o custo que o próprio harness registrou, inclusive com modelos atrás de gateway.',
        en: 'Metrics: filtering by OpenCode (or another harness that reports its own cost) no longer shows a zero estimated cost; the cost the harness itself recorded is used, gateway models included.',
      },
      {
        pt: 'Métricas: o card Arquivos mostra "N/A" quando nenhum harness filtrado informa arquivos editados, em vez de um 0 enganoso.',
        en: 'Metrics: the Files card shows "N/A" when no filtered harness reports edited files, instead of a misleading 0.',
      },
    ],
  },
  '2.204.8': {
    features: [],
    fixes: [
      {
        pt: 'Desempenho: o servidor gasta cerca de um quarto menos de processador parado, e a lista de tarefas abre mais rápido com um quadro grande, porque o arquivo de tarefas só é lido de novo quando muda.',
        en: 'Performance: the idle server uses about a quarter less CPU, and the task list opens faster on a large board, because the task file is only read again when it changes.',
      },
      {
        pt: 'Desempenho: a varredura de pastas do disco fica parada quando não há nada para varrer, em vez de acordar a cada 2 segundos.',
        en: 'Performance: the disk folder scan stays idle when there is nothing to scan, instead of waking every 2 seconds.',
      },
    ],
  },
  '2.204.7': {
    features: [],
    fixes: [
      {
        pt: 'Desempenho: no Windows com WSL, o servidor deixa de travar por vários segundos (até 20 s) procurando programas pelas pastas do Windows a cada atualização da tela; a busca agora é lembrada e conferida.',
        en: 'Performance: on Windows with WSL the server no longer freezes for several seconds (up to 20 s) searching the Windows folders for programs on every screen refresh; the search is now remembered and re-checked.',
      },
      {
        pt: 'Desempenho: um programa instalado com o servidor ligado continua sendo encontrado, em até 30 segundos onde isso importa (abrir sessões, instalar harness) e em até 10 minutos no resto.',
        en: 'Performance: a program installed while the server runs is still found, within 30 seconds where it matters (opening sessions, installing a harness) and within 10 minutes elsewhere.',
      },
    ],
  },
  '2.204.6': {
    features: [],
    fixes: [
      {
        pt: 'Limpeza do hardware: agora remove de fato as cópias de trabalho (worktrees) já salvas — mescladas, empurradas ou incorporadas por squash — em vez de não limpar nada por causa de commits recentes.',
        en: 'Hardware cleanup: it now actually removes worktrees whose work is already saved — merged, pushed or squash-merged — instead of cleaning nothing because of recent commits.',
      },
      {
        pt: 'Limpeza do hardware: "em uso" passa a ser um fato (um processo vivo ou uma sessão aberta dentro da pasta); quando não dá para saber, a pasta é mantida, e tudo é conferido de novo logo antes de remover.',
        en: 'Hardware cleanup: "in use" is now a fact (a live process or an open session inside the folder); when that cannot be told the folder is kept, and everything is checked again right before removing.',
      },
      {
        pt: 'Limpeza do hardware: arquivos ignorados que não se regeneram (como .env.local) mantêm a pasta; só pastas de build e node_modules contam como recriáveis.',
        en: 'Hardware cleanup: ignored files that cannot be regenerated (such as .env.local) keep the folder; only build folders and node_modules count as recreatable.',
      },
    ],
  },
  '2.204.5': {
    features: [],
    fixes: [
      {
        pt: 'Pedidos: o aviso "pedido sem pré-dispatch" deixa de se repetir quando o pedido já está sendo atendido por outra peça da mesma tarefa, mesmo que um cartão automático antigo continue ligado a ele.',
        en: 'Requests: the "request without pre-dispatch" alert no longer repeats when the request is already being handled by another piece of the same task, even if an old automatic card is still linked to it.',
      },
      {
        pt: 'Pedidos: cada pedido é avisado no máximo uma vez, inclusive depois de reiniciar ou trocar de líder; se o envio do aviso falhar, ele tenta de novo depois de 30 minutos.',
        en: 'Requests: each request is alerted at most once, even after a restart or a leader hand-off; if sending the alert fails, it retries after 30 minutes.',
      },
    ],
  },
  '2.204.4': {
    features: [],
    fixes: [
      {
        pt: 'Custo: um modelo usado por trás de um gateway (por exemplo upx/fable-5.1, OpenRouter ou LiteLLM) passa a ser cobrado pelo preço público da API do próprio modelo, em vez de aparecer como "não registrado".',
        en: 'Cost: a model used behind a gateway (for example upx/fable-5.1, OpenRouter or LiteLLM) is now priced at the model\'s own public API rate, instead of showing as "not recorded".',
      },
      {
        pt: 'Custo: um nome de modelo desconhecido ou com versão inventada continua "não registrado", nunca recebe o preço de outro modelo parecido.',
        en: 'Cost: an unknown model name, or one with a made-up version, stays "not recorded" and never gets the price of a similar-looking model.',
      },
    ],
  },
  '2.204.3': {
    features: [
      {
        pt: 'Live: toda peça em andamento passa a ter uma previsão aproximada de publicação, calculada pelo histórico de peças parecidas, ou por uma faixa larga quando ainda há pouco histórico.',
        en: 'Live: every piece in progress now has an approximate publication forecast, computed from similar past pieces, or a wide range while there is little history.',
      },
    ],
    fixes: [
      {
        pt: 'OpenCode: as chamadas de ferramenta passam a ser contadas nas métricas, e a última sessão e a ofensiva acompanham o uso real.',
        en: 'OpenCode: tool calls are now counted in the metrics, and the last session and the streak follow real use.',
      },
      {
        pt: 'Custo: quando nenhum token tem preço conhecido (por exemplo, um modelo de gateway), o cartão mostra "não registrado" em vez de R$ 0,00.',
        en: 'Cost: when no token has a known price (for example, a gateway model), the card shows "not recorded" instead of $0.00.',
      },
      {
        pt: 'Custo: a mesma regra vale nas listas de sessões, nos rankings, na comparação, nos repositórios, no PDF e nas respostas do MCP.',
        en: 'Cost: the same rule applies to session lists, top boards, compare, repositories, the PDF and MCP answers.',
      },
      {
        pt: 'Calendário: uma versão que já tem release aparece como publicada, com a data real, mesmo que alguma peça dela não esteja marcada; versões antigas sem release deixam de aparecer como pendentes.',
        en: 'Calendar: a version that has a release shows as published with its real date, even if one of its pieces is not marked; older versions with no release no longer show as pending.',
      },
      {
        pt: 'Codex: os tokens de uma sessão retomada são somados por inteiro, sem perder a parte de antes da retomada.',
        en: 'Codex: the tokens of a resumed session are counted in full, without losing the part before the resume.',
      },
      {
        pt: 'MCP: o resumo de métricas não responde mais tudo zerado antes de o histórico ser carregado.',
        en: 'MCP: the metrics summary no longer answers all zeros before the history is loaded.',
      },
      {
        pt: 'Quadro: um líder que fecha uma subtarefa junto com outra alteração agora fecha de verdade, ou recebe um erro claro; antes o fechamento era descartado e a resposta dizia que deu certo.',
        en: 'Board: a leader closing a subtask together with another change now really closes it, or gets a clear error; before, the close was dropped and the answer said it worked.',
      },
    ],
  },
  '2.204.2': {
    features: [],
    fixes: [
      {
        pt: 'Live: "Em andamento" passa a mostrar tudo o que não está na fila, publicado, concluído ou antigo, inclusive peças bloqueadas ou em ajuste sem ninguém nelas.',
        en: 'Live: "In progress" now shows everything that is not queued, published, completed or old, including blocked or adjusting pieces nobody is on.',
      },
      {
        pt: 'Um líder que toca uma tarefa sozinho ganha um card no Live com o selo de Líder, e ele aparece no Calendário pelo dia de início.',
        en: 'A leader working a task alone gets a Live card with the Leader badge, and it shows on the Calendar on its start day.',
      },
      {
        pt: 'Calendário: trabalho sem versão e sem previsão aparece no dia em que começou, na visão de mês e de semana.',
        en: 'Calendar: work with no version and no estimate shows on the day it started, in the month and week views.',
      },
      {
        pt: 'Uma sessão com papel salvo de líder ou worker não é mais mostrada como QA só porque o nome ou a pasta contém "qa".',
        en: 'A session with a stored leader or worker role is no longer shown as QA just because its name or folder contains "qa".',
      },
      {
        pt: 'Revisão do líder: depois de uma limpeza feita pela linha de comando, o Live marca as peças antigas na hora, sem precisar reiniciar o app.',
        en: 'Leader review: after a cleanup run from the command line, the Live marks old pieces at once, without restarting the app.',
      },
    ],
  },
  '2.204.1': {
    features: [],
    fixes: [
      {
        pt: 'OpenCode: o medidor de contexto não some mais para rotas sem janela conhecida, e o custo que não tem preço conhecido aparece como "desconhecido" em vez de zero.',
        en: 'OpenCode: the context meter no longer disappears for routes with no known window, and a cost with no known price shows as "unknown" instead of zero.',
      },
      {
        pt: 'OpenCode: a tela da sessão passa a mostrar o trabalho em andamento sem esperar o fim da resposta.',
        en: 'OpenCode: the session screen now shows work in flight without waiting for the reply to finish.',
      },
      {
        pt: 'Ao encerrar uma sessão, as mensagens que ela nunca leu não se perdem mais: ficam em "Nunca lidas" por 14 dias, e você pode colocá-las de volta na caixa de mensagem ou copiá-las. Nada é reenviado sozinho.',
        en: 'When you end a session, messages it never read are no longer lost: they stay under "Never read" for 14 days, and you can put them back in the message box or copy them. Nothing is resent on its own.',
      },
      {
        pt: 'No celular, o painel de filtros do Calendário é uma coluna alinhada, sem a caixa do interruptor, e o seletor múltiplo cabe na tela e não se perde ao rolar.',
        en: 'On the phone, the Calendar filters panel is one aligned column without the switch box, and the multi picker fits the screen and survives scrolling.',
      },
    ],
  },
  '2.204.0': {
    features: [
      {
        pt: 'Nova página BETA "Calendário de entregas" (Agentask → Calendário): veja as entregas por Mês, Semana, Dia ou Cronograma e filtre por tarefa, etapa, versão, harness e prioridade. Onde não dá para estimar, o calendário diz "sem estimativa" em vez de inventar um horário. Funciona no celular, como uma agenda por dia, e você pode exportar a visão filtrada em .ics.',
        en: 'New BETA page "Delivery calendar" (Agentask → Calendar): see deliveries by Month, Week, Day or Schedule and filter by task, stage, version, harness and priority. Where it cannot estimate, the calendar says "no estimate" instead of inventing a time. It works on the phone as an agenda by day, and you can export the filtered view as .ics.',
      },
    ],
    fixes: [
      {
        pt: 'Limpeza da coluna "Revisão do líder": as peças que já têm prova de que saíram em uma versão vão para Publicado sozinhas, e as antigas, sem nenhum registro, saem da coluna com um clique. Nada é apagado.',
        en: 'Cleanup of the "Leader review" column: pieces with proof they shipped in a release move to Published on their own, and old ones with no record leave the column in one click. Nothing is deleted.',
      },
      {
        pt: 'Nos cartões do Live, o tempo ao lado da porcentagem agora é o da rodada atual.',
        en: "On Live cards, the time beside the percent is now the current round's.",
      },
    ],
  },
  '2.203.1': {
    features: [],
    fixes: [
      {
        pt: 'OpenCode Go: o limite que o provedor não informa aparece como "sem medição" em vez de uma estimativa local disfarçada, e o plano fica em espera quando o provedor recusa por limite.',
        en: 'OpenCode Go: a limit the provider does not publish shows as "unknown" instead of a local estimate posing as quota, and the plan is put on hold when the provider refuses for usage limit.',
      },
      {
        pt: 'Os filtros do topo não mexem mais na lista de Sessões nem no chat flutuante. A lista tem o seu próprio menu Filtros, que muda só ela. O calendário da visão geral ainda acompanha o topo.',
        en: 'The top filters no longer change the Sessions list or the floating chat. The list has its own Filters menu, which changes only the list. The overview calendar still follows the top bar.',
      },
      {
        pt: 'Com uma mensagem na fila, o "Enviar agora" fica no próprio balão; com duas ou mais, só a pílula "Enviar agora" sob a conversa, que envia a fila inteira. Vale para sessões do Claude.',
        en: 'With one queued message, "Send now" sits in the bubble itself; with two or more, only the "Send now" pill under the conversation, which sends the whole queue. This applies to Claude sessions.',
      },
      {
        pt: 'Agradecimentos, despedidas e comentários soltos não viram mais cartão para você; só um pedido claro vira cartão, e a mensagem continua chegando ao líder.',
        en: 'Thanks, goodbyes and passing remarks no longer become a card for you; only a clear request does, and the message still reaches the leader.',
      },
      {
        pt: 'No Mac, o agentistics não varre mais pastas privadas (Mesa, Documentos, Fotos…) em segundo plano atrás de projetos; elas só são lidas quando você mesmo as abre.',
        en: 'On Mac, agentistics no longer scans private folders (Desktop, Documents, Photos…) in the background looking for projects; they are read only when you open them yourself.',
      },
    ],
  },
  '2.203.0': {
    features: [
      {
        pt: 'O ciclo das entregas anda sozinho depois da revisão: quando o PR de uma peça é mergeado ela vai para CI, e vira Publicado quando sai a primeira versão com o merge. As peças que ficavam paradas em "Revisão do líder" deixam de depender de alguém movê-las.',
        en: 'The delivery cycle moves by itself after the review: once a piece\'s PR is merged it goes to CI, and becomes Published when the first release with that merge is out. Pieces no longer wait in "Leader review" for someone to move them.',
      },
      {
        pt: 'Uma peça esperando o líder gera um lembrete ao líder vivo da tarefa depois de 30 min e de novo a cada 2 h, no máximo 3 vezes. Nunca a você.',
        en: 'A piece waiting on its leader reminds the task\'s live leader after 30 min, then every 2 h, at most 3 times. Never you.',
      },
      {
        pt: 'O Live ganhou abas com contagem (Em andamento, Na fila, Publicado, Tudo), e Publicado tem o próprio período (24 h, 7 dias, 30 dias, tudo). A coluna Histórico saiu, colunas vazias ficam recolhidas, e a prioridade na fila do Live agora é só para leitura. O filtro de tarefas ficou na altura das abas, e o carregamento da janela destacada aparece centralizado.',
        en: 'Live now has tabs with counts (In progress, Queued, Published, All), and Published has its own period (24 h, 7 days, 30 days, all). The History column is gone, empty columns stay collapsed, and priority in the Live queue is now read-only. The task filter now matches the height of the tabs, and the pop-out window\'s loader is centred.',
      },
      {
        pt: 'Uma mensagem sua que ainda está na fila da sessão agora tem "Enviar agora" e "Interromper" na própria legenda ("entregue à sessão…"). "Enviar agora" aparece onde dá para enviar de verdade (Claude Code, com a sessão no meio de um turno); "Interromper" em qualquer assistente que aceite parar o turno. Onde não funciona, o botão simplesmente não aparece.',
        en: 'A message of yours that is still queued in the session now has "Send now" and "Interrupt" on its own caption ("delivered to the session…"). "Send now" shows where it can really work (Claude Code, mid-turn); "Interrupt" on any assistant that accepts stopping the turn. Where neither can work, no button is drawn.',
      },
      {
        pt: 'Criar uma tarefa pelo MCP agora aceita prioridade e tipo, e a lista de status de uma subtarefa não é mais fixa — vale a do seu quadro.',
        en: 'Creating a task through the MCP now accepts a priority and a type, and a subtask\'s status list is no longer fixed — your board\'s own list applies.',
      },
    ],
    fixes: [
      {
        pt: 'O pré-dispatch deixou de exigir "esforço" e "conta" de assistentes que não usam esses campos: pede só o que o assistente escolhido realmente usa.',
        en: 'Pre-dispatch no longer demands "effort" and "account" from assistants that do not use them: it asks only for what the chosen assistant really uses.',
      },
      {
        pt: 'Abrir sessões pela linha de comando (iniciar, lote, reabrir) agora respeita o teto de modelos de topo por provedor, como a fila já respeitava; "--force" passa por cima e avisa que passou.',
        en: 'Opening sessions from the command line (start, batch, reopen) now respects the per-provider cap on top-tier models, as the queue already did; "--force" overrides it and says so.',
      },
      {
        pt: 'A recomendação de limites de uso não sugere mais uma conta cuja leitura está velha ou ausente, e diz quais assistentes não deu para avaliar.',
        en: 'The usage-limits recommendation no longer suggests an account whose reading is stale or missing, and says which assistants it could not judge.',
      },
      {
        pt: 'Uma entrega parcial ("parte 2 de 5") não manda mais a subtarefa para revisão nem aparece como entregue no check-in: só a entrega final conta.',
        en: 'A partial handback ("part 2 of 5") no longer moves the subtask to review or shows up as delivered in the check-in: only the final one counts.',
      },
      {
        pt: 'Sessões encerradas (ou que nunca tiveram código próprio, como as de QA) não recebem mais aviso de "fechar entrega", e uma pasta de trabalho que já sumiu deixa de travar o fechamento.',
        en: 'Sessions that already ended (or never had code of their own, like QA sessions) no longer get a "close delivery" notice, and a work folder that is already gone no longer blocks the close.',
      },
      {
        pt: 'Reclamação, áudio ou anexo sem texto não viram mais um cartão de trabalho: o líder responde na conversa.',
        en: 'A complaint, a voice note or an attachment with no text no longer becomes a work card: the leader answers in the conversation.',
      },
      {
        pt: 'O lembrete de pedido confere de novo antes de avisar: uma peça com sessão viva, ou retirada da fila para abrir à mão, não é mais tratada como esquecida.',
        en: 'The request reminder checks again before warning: a piece with a live session, or taken off the queue to be opened by hand, is no longer treated as forgotten.',
      },
      {
        pt: 'Uma nova rodada numa peça em revisão leva o cartão de volta para QA ou Em desenvolvimento enquanto a sessão roda, e uma sessão perdida num reinício não segura mais o cartão ali.',
        en: 'A new round on a piece under review moves its card back to QA or In development while the session runs, and a session lost in a reboot no longer holds the card there.',
      },
    ],
  },
  '2.202.2': {
    features: [],
    fixes: [
      {
        pt: 'Uma pergunta curta sua é respondida na conversa, sem virar subtarefa nem gerar lembretes. Se o líder perceber que era trabalho, ainda pode ligá-la a uma subtarefa.',
        en: 'A short question of yours is answered in the conversation, with no subtask and no reminders. If the leader sees it was real work, they can still link it to a subtask.',
      },
      {
        pt: 'Os avisos ao líder citam só o título do seu pedido, não a mensagem inteira, o que gasta menos tokens.',
        en: 'Notices to the leader quote only the title of your request, not the whole message, which uses fewer tokens.',
      },
    ],
  },
  '2.202.1': {
    features: [],
    fixes: [
      {
        pt: 'Chega de avisos repetidos: uma mensagem sua que o líder já respondeu não volta mais como um novo "Pedido do dono" quando a liderança é passada, e a mesma mensagem não vira dois pedidos.',
        en: 'No more repeated notices: a message of yours that the leader already answered no longer comes back as a new "Owner request" when leadership is handed over, and one message no longer becomes two requests.',
      },
      {
        pt: 'O pedido de passagem de liderança e o primeiro texto da sessão sucessora deixam de aparecer como pedidos seus, e perguntas simples ("e o deploy?") são marcadas como pergunta, não como trabalho.',
        en: 'The hand-off request and the successor session\'s first text no longer show up as requests from you, and simple questions ("what about the deploy?") are marked as questions, not as work.',
      },
      {
        pt: 'O lembrete "pré-dispatch incompleto" confere de novo, na hora de enviar, se ainda faz sentido, não se repete a cada troca de líder e mostra só o número do pedido e o começo do texto, sem colar a mensagem inteira (nem os caminhos dos anexos).',
        en: 'The "incomplete pre-dispatch" reminder now re-checks right before it is sent that it still applies, no longer repeats on every leader change, and shows only the request number and the start of the text, without pasting the whole message (or attachment paths).',
      },
    ],
  },
  '2.202.0': {
    features: [
      {
        pt: 'A fila agora sai por prioridade e sozinha: quando uma sessão termina e há vaga, o sistema pega o próximo da fila (maior prioridade primeiro) e pergunta ao líder da tarefa — "sim", "não" com motivo, ou "agendar" para uma hora. O "não" fica no cartão com o motivo e o fluxo passa ao próximo; o agendamento mostra "começa às HH:MM". Sem resposta em 10 minutos, com o modo autônomo ligado a sessão abre sozinha e isso fica registrado; com ele desligado o sistema espera e lembra o líder. Tudo vira comentário na subtarefa e os assistentes enxergam e respondem pelo MCP e pelo terminal (agentop flow fila).',
        en: 'The queue now leaves by priority and by itself: when a session ends and a slot is free, the system takes the next queued piece (highest priority first) and asks the task\'s leader — "yes", "no" with a reason, or "schedule" for a time. A "no" stays on the card with its reason and the flow moves to the next; a schedule shows "starts at HH:MM". With no answer in 10 minutes, autonomous mode on opens the session by itself and records it; off, the system keeps waiting and reminds the leader. Everything is logged as a comment on the subtask, and assistants read and answer it through MCP and the terminal (agentop flow fila).',
      },
      {
        pt: 'A página da tarefa ganhou a aba "Fila": a fila daquela tarefa na ordem de saída, com a prioridade (editável ali mesmo), o pré-dispatch completo, por que a peça espera (vaga, conta, agendamento), as últimas anotações e as ações iniciar agora, agendar, tirar da fila e editar o pré-dispatch. A prioridade também pode ser mudada direto no cartão "Na fila" da Esteira, e o status das subtarefas aparece em português.',
        en: 'The task page gets a "Queue" tab: that task\'s queue in leaving order, with the priority (editable right there), the full pre-dispatch, why the piece waits (slot, account, schedule), the latest notes and the actions start now, schedule, take off the queue and edit the pre-dispatch. The priority can also be changed straight on the Live "Queued" card, and subtask statuses read in Portuguese.',
      },
      {
        pt: 'A Esteira de entregas ao vivo ganhou uma barra de filtros clara (filtros de um lado, visão e ações do outro), “Apenas ativas” e “Exibir itens na fila”, e uma ordenação que mostra primeiro o que tem a prioridade mais alta — cada cartão traz a prioridade da tarefa. As colunas empilham os cartões na vertical, rolam sozinhas e ganham uma busca quando passam de três cartões fora da vista; “Executando” virou “Em desenvolvimento” e “Em QA” virou “QA”. O motivo de um cartão esperar vaga agora vem em palavras simples, e o seletor de tarefas ficou mais largo e sem texto por cima de texto. Os assistentes também enxergam a prioridade e os mesmos filtros pelo MCP.',
        en: 'The Live Delivery line gets a clear filter bar (filters on one side, view and actions on the other), “Only active” and “Show queued items”, and an order that lists the highest priority first — every card shows its task’s priority. Columns stack their cards vertically, scroll on their own and gain a search once more than three cards are out of view; “Running” became “In development” and “In QA” became “QA”. Why a card waits for a slot now reads in plain words, and the task picker is wider with no text on top of text. Assistants see the priority and the same filters through MCP too.',
      },
      {
        pt: 'A Esteira ganhou a coluna Histórico (sempre recolhida, abre num clique) com as publicações de mais de 24 h, e cada cartão tem links para abrir a sessão do autor, do QA e do líder.',
        en: 'The Live line gets a History column (always collapsed, one click to open) with what was published over 24 h ago, and every card links to the author, QA and leader sessions.',
      },
      {
        pt: 'Hardware, Modo autônomo, Cofre, Esteira de entregas e Ligações agora ficam num botão só no topo; ele fica laranja quando há atividade. A janela “Uso dos planos” saiu: contas e APIs estão na página Uso.',
        en: 'Hardware, Autonomous mode, Vault, Live Delivery and Calls now sit behind one button in the top bar, which turns orange when something is going on. The “Plan usage” window is gone: accounts and APIs live on the Usage page.',
      },
      {
        pt: 'Cofre sem aplicativo autenticador: nenhum QR nem código de 6 dígitos em lugar nenhum. Você confirma que é você com o que o computador já tem — Touch ID ou a senha do Mac, Windows Hello, a digital do celular — ou com uma senha própria do cofre.',
        en: 'Vault without an authenticator app: no QR and no 6-digit code anywhere. You confirm it is you with what the computer already has — Touch ID or the Mac password, Windows Hello, your phone\'s fingerprint — or with a vault password of your own.',
      },
      {
        pt: 'No Mac o cofre configura sem instalar nada: o Touch ID (ou a senha do Mac) destrava, sem exigir chave de segurança nem libfido2.',
        en: 'On a Mac the vault sets up with nothing to install: Touch ID (or the Mac password) unlocks it, with no security key or libfido2 required.',
      },
      {
        pt: 'Senha do cofre: pelo menos 9 caracteres, 1 maiúscula, 2 especiais e 1 número, com cada regra marcada enquanto você digita, um botão "Gerar senha aleatória" (mostrada uma vez, com botão de copiar) e um bloco "Como sua senha fica protegida". O servidor confere as mesmas regras e pausa depois de várias tentativas erradas.',
        en: 'Vault password: at least 9 characters, 1 uppercase, 2 special characters and 1 number, each rule ticked as you type, a "Generate a random password" button (shown once, with a copy button) and a "How your password is protected" block. The server checks the same rules and pauses after several wrong tries.',
      },
      {
        pt: 'A chave de segurança (FIDO) virou opção avançada e só aparece quando o computador tem o que ela precisa. As 24 palavras de recuperação continuam iguais.',
        en: 'The security key (FIDO) is now an advanced option, shown only when the computer has what it needs. The 24 recovery words stay the same.',
      },
      {
        pt: 'Novo agentistics_vault_status: uma sessão consegue ler como o cofre está protegido (estado, formas de confirmar em uso e disponíveis, regras da senha) sem nunca ver um segredo.',
        en: 'New agentistics_vault_status: a session can read how the vault is protected (state, ways to confirm in use and available, password rules) without ever seeing a secret.',
      },
    ],
    fixes: [
      {
        pt: 'Peças na fila não somem mais por causa do filtro de agentes: “ativo” agora quer dizer “está numa coluna do fluxo”, não “tem agente rodando”.',
        en: 'Queued pieces no longer vanish behind the agents filter: “active” now means “sits in a flow column”, not “has a running agent”.',
      },
      {
        pt: 'Os cartões da Live agora mostram a porcentagem da etapa (“passo 2 de 5: implementando”), lida de fatos reais: sessão aberta, primeira edição, testes rodando, commit no ramo, entrega da sessão e os portões da QA, revisão e merge. Sem sinal, a linha continua escondida — nada é chutado.',
        en: 'Live cards now show the stage percentage (“step 2 of 5: implementing”), read from real facts: session open, first edit, tests running, a commit on the branch, the session’s handback and the QA, review and merge gates. With no signal the line stays hidden — nothing is guessed.',
      },
      {
        pt: 'Cofres que já usavam o código do autenticador continuam abrindo: o código não é mais pedido, e o registro dele é apagado assim que você escolhe uma nova forma de confirmar.',
        en: 'Vaults that already used the authenticator code keep opening: the code is no longer asked, and its record is deleted as soon as you choose a new way to confirm.',
      },
    ],
  },
  '2.201.2': {
    features: [],
    fixes: [{
      pt: 'Sessões perdidas ou encerradas deixam de ocupar vagas para iniciar as peças da fila.',
      en: 'Lost or ended sessions no longer occupy slots needed to start queued work.',
    }, {
      pt: 'Peças em revisão ou concluídas saem da fila automaticamente; o líder também pode retirá-las com um motivo registrado.',
      en: 'Pieces under review or already finished leave the queue automatically; the leader can also withdraw them with a recorded reason.',
    }, {
      pt: 'Pedidos ao líder chegam à fila também pelo terminal e pelas passagens de sessão. Um pedido sem pré-dispatch cobra o líder após 10 minutos; peças na mesma área sugerem encaixe e grupos mantêm um único cartão.',
      en: 'Requests reach the leader’s queue from the terminal and session handoffs too. A request without pre-dispatch reminds the leader after 10 minutes; work in the same area suggests a fit and groups keep one card.',
    }, {
      pt: 'A Live agora mostra em "Publicado" as peças de uma versão que entrou como um único commit grande: o líder declara o conteúdo do release (agentop flow release) e as peças vão a Publicado quando a versão sai verde, em vez de o app adivinhar pelo git. A prova é a própria tag da versão, no repositório do release, mesmo quando o commit do merge teve uma execução vermelha corrigida depois.',
      en: 'Live now shows in "Published" the pieces of a version that landed as one big commit: the leader declares the release contents (agentop flow release) and the pieces move to Published once the version ships green, instead of the app guessing from git. The proof is the version\'s own tag, in the release\'s repository, even when the merge commit had a red run that a later commit fixed.',
    }],
  },
  '2.201.1': {
    features: [],
    fixes: [
      {
        pt: 'Um cartão bloqueado no quadro não fica mais parado sem ninguém cobrar: o fluxo de entrega cobra o líder e adia a peça depois de 2 h, como as outras.',
        en: 'A card blocked on the board no longer sits there with nobody chasing it: the delivery flow reminds the leader and defers the piece after 2 h, like the others.',
      },
    ],
  },
  '2.201.0': {
    features: [
      {
        pt: 'O agentistics agora vigia o próprio desempenho: se ficar lento por alguns minutos, guarda um retrato do que estava pesando e avisa você uma vez, dizendo o que passou do limite. Não reinicia nada.',
        en: 'agentistics now watches its own performance: if it stays slow for a few minutes, it keeps a snapshot of what was weighing it down and tells you once, naming what went over the limit. It restarts nothing.',
      },
      {
        pt: 'Live redesenhada: cartões no formato novo (título curto, quem é, estado, o que espera, assistente · modelo · esforço, barra de etapas, tempo nessa etapa e total, duas estimativas: próxima etapa e publicação); coluna Bloqueado; títulos das colunas recolhem e abrem animados (Publicado vem recolhido, com cada item numa linha que abre no lugar); sem rolagem vertical no desktop, com "+N" para o que não cabe; filtro de tarefas múltiplo com "Recentes" no topo, já filtrado pela tarefa da sessão de onde você abriu; botão "abrir janela externa"; e nada some em silêncio: quem sai do quadro deixa "saiu: motivo".',
        en: 'Live redesigned: cards in the new shape (short title, who it is, state, what it waits for, assistant · model · effort, stage bar, time in this stage and total, two estimates: next stage and publication); a Blocked column; column headers collapse and open with animation (Published starts collapsed, each item one line that opens in place); no vertical scroll on desktop, with a "+N" for what does not fit; multi-select task filter with "Recent" on top, already filtered by the task of the session you opened it from; an "open in a window" button; and nothing disappears silently: whatever leaves the board leaves a "left: reason" line.',
      },
      {
        pt: 'A faixa LÍDERES vem recolhida em uma linha de resumo; aberta, mostra uma linha por líder e, ao clicar, os workers dele.',
        en: 'The LEADERS band starts closed on one summary line; opened, it shows one row per leader and, on click, its workers.',
      },
      {
        pt: 'Fluxo de entrega obrigatório: toda subtarefa passa por Na fila → Executando → QA → (Ajustes ⇄ QA) → Revisão do líder → PR/merge → CI · publicando → Publicado, e o servidor recusa qualquer salto (por exemplo Executando → Revisão) dizendo o que falta. Cada passagem é checada por evidência — pré-dispatch completo, vaga (limites do plano, até 4 workers, memória), commit enviado, QA em outro modelo (nunca Sonnet sobre Sonnet), PR sem arquivo apagado por engano, release verde com a tag — e a Live mostra exatamente esse estado. Merge ou publicação que falha volta para a revisão do líder. Bloqueios têm motivo fechado, voltam para a etapa de origem e lembram o líder a cada 30 min; passadas 2 h a peça é adiada para o próximo lote. O merge é conferido no GitHub (PR mergeado e commit no main), quem fez o QA e o autor vêm do registro de sessões, e os portões humanos têm botões Aprovar/Reprovar no cartão da Live. Novos: agentistics_task_phase, agentistics_task_stage, agentop flow gate|phase|merge e agentop task stage.',
        en: 'Mandatory delivery flow: every subtask goes Queued → Running → QA → (Adjustments ⇄ QA) → Leader review → PR/merge → CI · publishing → Published, and the server refuses any skip (e.g. Running → Review), saying what is missing. Each step is checked from evidence — complete pre-dispatch, a slot (plan limits, at most 4 workers, memory), the commit pushed, QA by another model (never Sonnet over Sonnet), a PR deleting no file by accident, a green release with its tag — and Live shows exactly that state. A failed merge or release goes back to the leader review. Blocks have a closed reason, return to the stage they came from and remind the leader every 30 min; after 2 h the piece is deferred to the next batch. The merge is checked on GitHub (PR merged, commit on main), the QA and author come from the session registry, and human gates have Approve/Reject buttons on the Live card. New: agentistics_task_phase, agentistics_task_stage, agentop flow gate|phase|merge and agentop task stage.',
      },
      {
        pt: 'Pré-dispatch: o cartão "Na fila" mostra assistente · modelo · esforço · conta e a vaga esperada. Com o modo autônomo ligado nenhum fluxo chama nem espera o dono — passos que pediriam aprovação são pulados e registrados ("pulado: modo autônomo") e o líder decide; com ele desligado, um fluxo pode ter portões humanos (por exemplo aprovar antes do PR/merge), desligados por padrão.',
        en: 'Pre-dispatch: the "Queued" card shows assistant · model · effort · account and the expected slot. With autonomous mode on no flow calls or waits for the owner — steps that would ask for approval are skipped and recorded ("skipped: autonomous mode") and the leader decides; with it off, a flow may have human gates (e.g. approve before PR/merge), off by default.',
      },
      {
        pt: 'O raciocínio do modelo agora é uma linha como as de atividade: um cérebro que pulsa com "Raciocinando… · 12 s" enquanto ele pensa e vira "Raciocinou · 12 s" quando termina — clique para ler o texto. Vale para qualquer assistente que envia o raciocínio.',
        en: 'The model\'s reasoning is now a line like the activity ones: a pulsing brain reading "Reasoning… · 12 s" while it thinks, then "Reasoned · 12 s" when done — click to read the text. It applies to every assistant that sends its reasoning.',
      },
      {
        pt: 'OpenCode: conecte OpenCode Go, Zen ou outro provedor em Uso → Contas com o link do console e a chave colada; a chave vai para o lugar certo do OpenCode sem aparecer em nenhum registro.',
        en: 'OpenCode: connect OpenCode Go, Zen or another provider in Usage → Accounts with the console link and a pasted key; the key goes to the right place in OpenCode and appears in no log.',
      },
      {
        pt: 'OpenCode Go: o plano e o preço aparecem junto das contas, com anéis de 5 horas, semana e mês em dólares por modelo (estimado a partir do custo de cada resposta). Escolha o seu plano se ele não puder ser deduzido.',
        en: 'OpenCode Go: the plan and price show beside your accounts, with 5-hour, week and month rings in dollars per model (estimated from each response\'s cost). Pick your plan if it cannot be inferred.',
      },
      {
        pt: 'OpenCode dentro da sessão como o Claude: cada passo diz o que é (criou um arquivo, editou, executou, buscou, delegou), a lista de tarefas aparece com o progresso ("2/3 · item atual") e os itens marcados, uma edição mostra as alterações em cores, um subagente mostra a resposta — e os arquivos criados entram no painel de arquivos e no Live.',
        en: 'OpenCode inside the session like Claude: every step says what it is (created a file, edited, ran, searched, delegated), the todo list shows its progress ("2/3 · current item") and the checked items, an edit shows its changes in colour, a subagent shows its answer — and the files it creates reach the files panel and Live.',
      },
      {
        pt: 'O modo autônomo ficou simples: um interruptor e "Quando" — "Até eu desligar" ou "Agendado", com os mesmos dias, horários e "Dia inteiro" da agenda de uso por agentes. Fora dos horários as sessões voltam a perguntar; ao abrir e fechar cada janela, as sessões rodando são avisadas. Releases, workers e merges ficam liberados por padrão (até 4 workers, 1 no modelo de topo por provedor) — nada para configurar.',
        en: 'Autonomous mode is simple now: one switch and "When" — "Until I turn it off" or "Scheduled", with the same days, hours and "All day" as the agent-use schedule. Outside the hours sessions ask you again; when each window opens and closes the running sessions are told. Releases, workers and merges are allowed by default (up to 4 workers, 1 on each provider\'s top model) — nothing to configure.',
      },
    ],
    fixes: [
      {
        pt: 'Agentask abre bem mais rápido: as tarefas abertas e recentes chegam primeiro e o histórico fechado carrega por trás, sem a tela mexer.',
        en: 'Agentask opens much faster: open and recent tasks arrive first and the closed history loads behind them, without the screen moving.',
      },
      {
        pt: 'O app deixou de ficar lento: o servidor parou de refazer o tempo todo trabalho que não tinha mudado e, parado, usa uma fração do processador que usava. Navegar entre páginas e abrir listas voltou a ser rápido.',
        en: 'The app is no longer slow: the server stopped redoing, over and over, work that had not changed, and when nothing happens it uses a fraction of the processor it did. Moving between pages and opening lists is quick again.',
      },
      {
        pt: 'Digitar no campo de mensagem não trava mais enquanto as sessões trabalham: as atualizações de fundo esperam você pausar a digitação.',
        en: 'Typing in the message field no longer stalls while sessions work: background updates wait for you to pause typing.',
      },
      {
        pt: 'Live: o "total" do cartão agora é o trabalho real daquela peça (não a idade da tarefa, que chegava a mostrar 52 dias); o Publicado deixa de esvaziar com filtro de tarefa; o resumo do líder não mostra mais JSON cru; workers parados não aparecem mais como "esperando você"; todo cartão mostra assistente · modelo · esforço.',
        en: 'Live: a card\'s "total" is now that piece\'s real work (not the task\'s age, which showed up to 52 days); Published no longer empties with a task filter; the leader summary no longer shows raw JSON; idle workers no longer read "waiting for you"; every card shows assistant · model · effort.',
      },
      {
        pt: 'Mac: o cofre volta a abrir. Antes ele se recusava a abrir porque tentava usar uma função que só existe no Linux para proteger a própria memória.',
        en: 'Mac: the vault opens again. Before, it refused to open because it tried a function that only exists on Linux to protect its own memory.',
      },
      {
        pt: 'A tela do cofre trancado só cita o Windows Hello (ou a chave de segurança) onde essa confirmação existe de verdade; no Mac ela diz apenas "o código".',
        en: 'The locked-vault screen only mentions Windows Hello (or the security key) where that check really exists; on a Mac it says just "your code".',
      },
      {
        pt: 'OpenCode: o anel de contexto e o contador do líder (a coroa com os tokens) voltam a aparecer; antes sumiam quando o último turno da sessão tinha sido interrompido, e para modelos locais ou personalizados sem janela conhecida.',
        en: 'OpenCode: the context ring and the leader\'s token counter (the crown) show up again; before, they vanished when the session\'s last turn had been interrupted, and for local or custom models with no known window.',
      },
      {
        pt: 'OpenCode: a janela de contexto de um modelo local ou personalizado agora é lida do seu próprio opencode.json (limit.context), então o anel aparece também para eles.',
        en: 'OpenCode: the context window of a local or custom model is now read from your own opencode.json (limit.context), so the ring shows for them too.',
      },
      {
        pt: 'OpenCode: as linhas de ferramenta mostram o que está rodando (o comando, o arquivo, a pergunta) e quando falhou, em vez de só "execute" com um círculo girando — e um comando mostra a sua saída, recolhida em "saída", enquanto roda e depois.',
        en: 'OpenCode: tool rows show what is running (the command, the file, the question) and when it failed, instead of just "execute" with a spinner — and a command shows its output, folded under "output", while it runs and after.',
      },
      {
        pt: 'OpenCode: se um turno fica 90 s sem dar sinal, o chat avisa "Sem resposta do OpenCode há N s", diz qual foi o último passo e lembra que dá para parar. O aviso fica no lugar, mesmo quando o comando volta a dar notícia, e responder um formulário recomeça a contagem.',
        en: 'OpenCode: if a turn goes 90 s without a sign, the chat says "No answer from OpenCode for N s", names the last step and reminds you that you can stop it. The notice stays put even when the command speaks again, and answering a form restarts the count.',
      },
      {
        pt: 'Uma nota que chega no meio de um comando (o aviso de silêncio, uma permissão respondida pelo modo) não apaga mais a si mesma nem deixa um passo "Executando…" fantasma duplicado.',
        en: 'A note that arrives in the middle of a command (the silence notice, a permission the mode answered) no longer erases itself or leaves a duplicate ghost "Running…" step.',
      },
      {
        pt: 'No compositor, Cmd+Enter (ou Ctrl+Enter) sempre envia, mesmo numa janela estreita; um Enter que só confirma um acento não envia mais a palavra pela metade; e um envio recusado agora diz por quê em vez de ficar mudo.',
        en: 'In the composer, Cmd+Enter (or Ctrl+Enter) always sends, even in a narrow window; an Enter that only confirms an accent no longer sends a half-written word; and a refused send now says why instead of staying silent.',
      },
      {
        pt: 'Nova sessão do OpenCode: o seletor lista todos os modelos dos provedores conectados (Go, Zen e os seus), agrupados por provedor, e atualiza sozinho quando você conecta uma chave. Modelos que treinam com seus dados vêm marcados.',
        en: 'New OpenCode session: the picker lists every model of the connected providers (Go, Zen and yours), grouped by provider, and refreshes by itself when you connect a key. Models that train on your data are marked.',
      },
      {
        pt: 'Uma conta do Claude que perdeu o login (pasta sem credencial) agora aparece como "sem login" no popup de Uso, com o botão "Refazer login", em vez de anéis 0/0; e o roteador não a recomenda mais para novas sessões.',
        en: 'A Claude account that lost its login (folder with no credential) now shows as "signed out" in the Usage popup, with the "Sign in again" button, instead of 0/0 rings; and the router no longer recommends it for new sessions.',
      },
      {
        pt: 'Refazer login: se o login funcionou mas o app ainda não tinha visto a credencial, a tela não mostra mais "login falhou" — ela segue olhando e conclui sozinha quando a credencial aparece.',
        en: 'Signing in again: if the login worked but the app had not yet seen the credential, the dialog no longer stays on "sign-in failed" — it keeps looking and finishes by itself once the credential appears.',
      },
      {
        pt: 'Na lista de Sessões, o título de cada sessão ocupa no máximo duas linhas e termina em "…", sem quebrar no meio da palavra; o título inteiro aparece ao passar o mouse.',
        en: 'In the Sessions list, each session title takes at most two lines and ends in "…", without breaking in the middle of a word; the full title shows on hover.',
      },
      {
        pt: 'Saiu o aviso "Resumo do modo autônomo — Fiquei ausente há mais de 5 horas. Quer que a Nay prepare um resumo?".',
        en: 'Removed the "Autonomous-mode summary — I\'ve been away for more than 5 hours. Would you like Nay to prepare a summary?" notification.',
      },
      {
        pt: 'No popup de Uso do rodapé, cada anel (Sessão 5 h e Semana) mostra embaixo o horário em que zera, no seu fuso ("zera 18:40", "zera sex 09:00"); some quando o horário não é conhecido.',
        en: 'In the footer Usage popup, each ring (5 h session and week) shows when it resets, in your local time ("resets 6:40 PM", "resets Fri 9:00 AM"); it is left out when the time is unknown.',
      },
      {
        pt: 'Avisos rápidos como "<sessão> encerrada." agora aparecem embaixo da tela, ficam no máximo 2 segundos com uma barrinha que vai esvaziando, e o X ainda fecha antes (passar o mouse por cima pausa). Avisos com detalhes continuam onde estavam até você fechar.',
        en: 'Quick notices like "<session> ended." now appear at the bottom of the screen, stay at most 2 seconds with a bar that empties, and the X still closes them early (hovering pauses). Notices with details stay where they were until you close them.',
      },
      {
        pt: 'O aviso "carregando o resto das sessões / resultados parciais" saiu da página de Sessões: ele aparece só como um aviso rápido (2 s) ao entrar em Encerradas, se ainda estiver carregando. Os avisos de carregamento (projetos, sessões e importação do histórico) não aparecem mais na página de Sessões; seguem nas outras páginas, como Métricas, enquanto carregam.',
        en: 'The "loading the remaining sessions / partial results" warning is gone from the Sessions page: it shows only as a quick (2 s) notice when you enter Ended, if it is still loading. The loading notices (projects, sessions, history import) no longer show on the Sessions page; they stay on the other pages, like Metrics, while they load.',
      },
      {
        pt: 'Na aba Encerradas, os grupos Dormindo, Finalizadas hoje e Antes de hoje agora têm seta para recolher e abrir (com a contagem quando recolhidos) e lembram o estado; "Antes de hoje" começa recolhido.',
        en: 'In the Ended tab, the Sleeping, Finished today and Before today groups now have a chevron to fold and unfold (with the count while folded) and remember their state; "Before today" starts folded.',
      },
      {
        pt: 'Nos cartões de líder das Sessões, a seta de abrir a equipe fica alinhada com a coroa e a primeira linha do título, mesmo quando o título ocupa várias linhas.',
        en: 'On leader cards in Sessions, the team chevron now lines up with the crown and the first title line, even when the title wraps over several lines.',
      },
      {
        pt: 'A janela "Continuar em outra conta" ficou mais estreita e organizada: uma coluna só, botões alinhados à direita e, enquanto a troca acontece, a lista de contas continua visível com um indicador de progresso.',
        en: 'The "Continue on another account" dialog is narrower and tidier: a single column, buttons aligned to the right and, while the switch runs, the account list stays visible with a progress indicator.',
      },
      {
        pt: 'No chat, o aviso "pensando" (e "trabalhando") agora começa na mesma borda esquerda das linhas de comandos executados.',
        en: 'In the chat, the "thinking" (and "working") line now starts at the same left edge as the executed-commands rows.',
      },
      {
        pt: 'OpenCode: o que ele diz antes e depois de uma ferramenta vira dois parágrafos, em vez de uma frase grudada ("juntos.Você"); e uma conversa reaberta mostra cada passo como foi mostrado ao vivo.',
        en: 'OpenCode: what it says before and after a tool becomes two paragraphs instead of one glued sentence ("together.You"); and a reopened conversation shows each step as it was shown live.',
      },
      {
        pt: 'OpenCode: uma edição num arquivo que já existia não aparece mais como arquivo novo, nem contada duas vezes, no painel de arquivos.',
        en: 'OpenCode: an edit to a file that already existed no longer shows up as a new file, nor counted twice, in the files panel.',
      },
    ],
  },
  '2.200.7': {
    features: [],
    fixes: [
      {
        pt: 'Nova sessão do OpenCode: o seletor de modelo volta a listar os modelos (os do seu opencode.json e os do OpenCode), mesmo se a primeira leitura falhar; antes a lista ficava vazia por horas.',
        en: 'New OpenCode session: the model picker lists models again (the ones in your opencode.json and OpenCode\'s own), even if the first read fails; before, the list stayed empty for hours.',
      },
      {
        pt: 'Mac: sessões do OpenCode abertas no terminal (instalado pelo Homebrew ou digitado pelo nome) voltam a aparecer na lista de sessões.',
        en: 'Mac: OpenCode sessions opened in a terminal (Homebrew install, or started by name) show up in the session list again.',
      },
      {
        pt: 'Uma sessão do OpenCode que você já tinha reaberto pelo agentistics e depois abriu no terminal não fica mais escondida atrás da linha antiga.',
        en: 'An OpenCode session you once reopened through agentistics and later opened in a terminal is no longer hidden behind the old row.',
      },
      {
        pt: 'Reabrir uma sessão não pisca mais o aviso "reabrir sessões que caíram" enquanto ela ainda está abrindo.',
        en: 'Reopening a session no longer flashes the "reopen the sessions that fell" offer while it is still starting.',
      },
    ],
  },
  '2.200.6': {
    features: [
      {
        pt: 'Na agenda de uso por agentes, cada dia tem a opção "Dia inteiro", e há um teto da semana: os agentes param quando a semana chega ao % que você definir. O teto do dia agora diz claramente "gastar no máximo X% da semana neste dia".',
        en: 'In the agent-use schedule, each day has an "All day" option, and there is a weekly ceiling: agents stop once the week reaches the % you set. The daily ceiling now reads clearly as "spend at most X% of the week on this day".',
      },
    ],
    fixes: [
      {
        pt: 'Nova sessão volta a mostrar os assistentes como antes; os não instalados aparecem apagados com o botão Instalar.',
        en: 'New session shows the assistants as before again; the ones not installed appear dimmed with an Install button.',
      },
    ],
  },
  '2.200.5': {
    features: [
      {
        pt: 'Atalho da Live Delivery no topo das Sessões: passe o mouse para ver a Live ao vivo num popup grande (no celular, toque para abrir uma folha), clique para ir à Live.',
        en: 'Live Delivery shortcut in the Sessions top bar: hover for a big live preview (on a phone, tap for a sheet), click to open Live.',
      },
      {
        pt: 'A Live agora abre com "só com agentes ativos" ligado, todas as tarefas e todas as etapas; cartões na fila ficam apagados e mostram a posição; modelo e conta em duas etiquetas; colunas maiores com barra de rolagem laranja.',
        en: 'Live now opens with "only active agents" on, all tasks and all steps; queued cards are dimmed and show their place; model and account in two pills; wider columns with an orange scrollbar.',
      },
      {
        pt: 'O menu do Agentask lista cada visão (Métricas, Quadro, Tabela, Live, Atividade) e destaca a ativa; os prazos estimados mostram só o horário aproximado, sem o selo de confiança.',
        en: 'The Agentask menu lists every view (Metrics, Board, Table, Live, Activity) and highlights the active one; estimated deadlines show only the approximate time, with no confidence label.',
      },
    ],
    fixes: [
      {
        pt: 'No Mac, a lista de sessões não trava mais o servidor: a leitura dos processos roda em segundo plano e é compartilhada, então a máquina volta a responder e encerrar ou abrir sessões funciona.',
        en: 'On a Mac the session list no longer stalls the server: the process scan runs in the background and is shared, so the machine answers again and ending or opening sessions works.',
      },
      {
        pt: 'No Mac, sessões abertas fora do agentistics (OpenCode e outras) voltam a aparecer, inclusive as instaladas em ~/.local/bin.',
        en: 'On a Mac, sessions opened outside agentistics (OpenCode and others) show up again, including tools installed in ~/.local/bin.',
      },
      {
        pt: 'OpenCode 2.x: a conversa de sessões novas é encontrada de novo (passagem de liderança, histórico), em vez de "o arquivo da conversa não foi encontrado".',
        en: 'OpenCode 2.x: new sessions\' conversations are found again (leader hand-off, history) instead of "conversation file not found".',
      },
      {
        pt: 'OpenCode 2.x: uma aba de outro terminal no mesmo diretório não troca mais a conversa de uma sessão aberta pelo agentistics.',
        en: 'OpenCode 2.x: a tab from another terminal in the same folder no longer swaps the conversation of a session agentistics opened.',
      },
    ],
  },
  '2.200.4': {
    features: [
      {
        pt: 'Atalho da Live Delivery no topo das Sessões: passe o mouse para ver a Live ao vivo num popup grande (no celular, toque para abrir uma folha), clique para ir à Live.',
        en: 'Live Delivery shortcut in the Sessions top bar: hover for a big live preview (on a phone, tap for a sheet), click to open Live.',
      },
      {
        pt: 'A Live agora abre com "só com agentes ativos" ligado, todas as tarefas e todas as etapas; cartões na fila ficam apagados e mostram a posição; modelo e conta em duas etiquetas; colunas maiores com barra de rolagem laranja.',
        en: 'Live now opens with "only active agents" on, all tasks and all steps; queued cards are dimmed and show their place; model and account in two pills; wider columns with an orange scrollbar.',
      },
      {
        pt: 'O menu do Agentask lista cada visão (Métricas, Quadro, Tabela, Live, Atividade) e destaca a ativa; os prazos estimados mostram só o horário aproximado, sem o selo de confiança.',
        en: 'The Agentask menu lists every view (Metrics, Board, Table, Live, Activity) and highlights the active one; estimated deadlines show only the approximate time, with no confidence label.',
      },
    ],
    fixes: [
      {
        pt: 'Entrega ao vivo abre mais rápido, reaproveitando leituras enquanto nada mudou.',
        en: 'Live Delivery opens faster by reusing reads while nothing has changed.',
      },
      {
        pt: 'A janela de uso dos planos sempre cabe na tela, tem altura limitada e rola por dentro (com barra de rolagem nova), e o "Refazer login" só aparece quando o login da conta expirou.',
        en: 'The plan usage popup always fits the screen, has a capped height and scrolls inside (with a new scrollbar), and "Sign in again" only shows when that account\'s login has expired.',
      },
      {
        pt: 'Na Entrega ao vivo, a linha "↳ na subtarefa" de cada cartão mostra a última ação daquela subtarefa, não a da tarefa inteira.',
        en: 'In Live Delivery, each card\'s "↳ on subtask" line shows that subtask\'s last action, not the whole task\'s.',
      },
      {
        pt: 'Uso → APIs não esvazia mais a lista quando o serviço oscila; no iPhone o áudio da ligação libera no primeiro toque.',
        en: 'Usage → APIs no longer empties the list when the service blips; on iPhone call audio unlocks on the first tap.',
      },
      {
        pt: 'Uso → APIs: a chave da ElevenLabs agora se cadastra, troca e remove direto na linha da ElevenLabs, com o passo a passo, as permissões e o plano necessário.',
        en: 'Usage → APIs: the ElevenLabs key is now added, changed and removed right on the ElevenLabs row, with the steps, permissions and plan it needs.',
      },
      {
        pt: 'Ligações: etiqueta beta oficial, página acompanha o idioma do app e a amostra de voz mostra um carregando de verdade.',
        en: 'Calls: official beta tag, the page follows the app language and the voice sample shows a real loading state.',
      },
      {
        pt: 'Ligações: o globo não mostra mais o traçado pontilhado e tocar nele não interrompe a fala.',
        en: 'Calls: the globe no longer shows the dotted trace, and tapping it does not interrupt the speech.',
      },
      {
        pt: 'Ligações: quando a sessão termina a tarefa, a resposta agora é sempre falada (antes podia ficar presa em "Preparando áudio").',
        en: 'Calls: when the session finishes its task, the answer is now always spoken (it could get stuck on "Preparing audio").',
      },
      {
        pt: 'Ligações: a voz se configura num painel com quatro partes (quem fala, vozes com busca, conta ElevenLabs, voz local), em tela cheia no celular.',
        en: 'Calls: voice settings live in a four-part panel (who speaks, voices with search, ElevenLabs account, local voice), full screen on phones.',
      },
    ],
  },
  '2.200.3': {
    features: [],
    fixes: [
      {
        pt: 'Na janela de uso dos planos, o botão de ligar/desligar e o "Refazer login" aparecem sempre, até na primeira abertura.',
        en: 'In the plan usage popup, the on/off switch and "Sign in again" always show up, even on the very first open.',
      },
      {
        pt: 'Contas sem leitura de plano aparecem na janela de uso, com o botão e a agenda, todas com o mesmo aviso "sem leitura do plano".',
        en: 'Accounts with no plan reading appear in the usage popup, with their switch and schedule, all with the same "no plan reading" note.',
      },
      {
        pt: 'Ligar ou desligar uma conta por um caminho antigo agora respeita a agenda, em vez de ser desfeito no minuto seguinte.',
        en: 'Switching an account on or off through an older route now respects the schedule instead of being undone a minute later.',
      },
      {
        pt: 'Mexer no quadro de tarefas não recarrega mais todos os dados do painel, e uma sequência longa de alterações continua atualizando o quadro e a Entrega ao vivo.',
        en: 'Editing the task board no longer reloads all dashboard data, and a long run of changes keeps the board and Live Delivery up to date.',
      },
      {
        pt: 'Na Entrega ao vivo, o cartão sempre pousa no lugar certo, mesmo se o quadro rolar durante o voo.',
        en: 'In Live Delivery the card always lands on its slot, even if the board scrolls mid-flight.',
      },
    ],
  },
  '2.200.2': {
    features: [],
    fixes: [
      {
        pt: 'Quando a porta do app já está ocupada, o aviso agora diz qual programa está usando ela.',
        en: 'When the app port is already taken, the message now names the program holding it.',
      },
      {
        pt: 'Cancelar uma sessão enquanto ela ainda está começando não deixa mais um processo vivo para trás.',
        en: 'Cancelling a session while it is still starting no longer leaves a process running behind.',
      },
      {
        pt: 'A instalação de teste no Mac usa portas fora da faixa que o macOS reserva, então não falha mais por porta ocupada.',
        en: 'The test install on Mac uses ports outside the range macOS reserves, so it no longer fails on a busy port.',
      },
    ],
  },
  '2.200.1': {
    features: [],
    fixes: [
      {
        pt: 'Entrega ao vivo atualiza na hora quando uma tarefa muda de etapa, sem esperar o próximo ciclo.',
        en: 'Live Delivery updates right away when a task changes stage, without waiting for the next cycle.',
      },
      {
        pt: 'Entrega ao vivo cabe inteira numa tela de computador (as 7 etapas), então a animação de merge aparece sem rolar; em telas menores a coluna de destino entra na vista antes da animação.',
        en: 'Live Delivery fits a desktop screen (all 7 stages), so the merge animation shows without scrolling; on smaller screens the destination column scrolls into view first.',
      },
      {
        pt: 'No celular, a Entrega ao vivo abre na primeira etapa com tarefas, os botões de página ficam maiores e o Esc fecha a folha de visualização.',
        en: 'On phones, Live Delivery opens on the first stage with tasks, the page buttons are larger and Esc closes the view sheet.',
      },
    ],
  },
  '2.200.0': {
    features: [
      {
        pt: 'Formulários do OpenCode funcionam de ponta a ponta: perguntas em várias etapas, seleção múltipla e a opção "Outra" com texto livre chegam certinho ao modelo, e dá para cancelar.',
        en: 'OpenCode forms work end to end: multi-step questions, multiple selection and the "Other" option with free text reach the model correctly, and you can cancel.',
      },
      {
        pt: 'Agentask saiu do beta.',
        en: 'Agentask is out of beta.',
      },
      {
        pt: 'O quadro mostra 10 tarefas por página por coluna, e dá para escolher 10, 25, 50 ou 100. A escolha fica guardada por pessoa.',
        en: 'The board shows 10 tasks per page per column, and you can choose 10, 25, 50 or 100. The choice is saved per person.',
      },
      {
        pt: 'Nova visão Entrega ao vivo no Agentask: cada peça aparece na etapa em que está (fila, execução, QA, revisão, ajuste, publicado), com o agente, o tempo e a estimativa com fonte. Os líderes ficam numa faixa própria. Os cards deslizam entre as colunas, e um merge aprovado se desfaz em cinza e reaparece em verde em Publicado. A Nay também consulta essa visão.',
        en: 'New Live Delivery view in Agentask: each piece appears at the stage it is in (queue, running, QA, review, rework, published), with the agent, the time and a sourced estimate. Leaders sit in their own lane. Cards slide between columns, and an approved merge crumbles to grey and reappears in green under Published. Nay can also look at this view.',
      },
      {
        pt: 'Modo autônomo de ponta a ponta: o líder recebe um aviso quando um worker fica parado há 30 minutos, e a esteira leva cada entrega da sessão à revisão e à limpeza, sem marcar como concluída sozinha.',
        en: 'End-to-end autonomous mode: the leader gets a notice when a worker has been idle for 30 minutes, and the pipeline takes each delivery from the session through review and cleanup, without marking it done on its own.',
      },
      {
        pt: 'Modo ligação em beta para todos: o botão de ligar e a página Ligações aparecem sem precisar ligar o modo experimental. A chave da ElevenLabs pode ser cadastrada direto no cartão Voz.',
        en: 'Call mode is now in beta for everyone: the call button and the Calls page show up without turning on experimental mode. The ElevenLabs key can be added right in the Voice card.',
      },
      {
        pt: 'Escolha a voz da ElevenLabs pelo botão de voz da ligação, com amostra que não gasta crédito; o cartão Voz mostra quanto foi usado, quanto sobra e quando renova.',
        en: 'Pick your ElevenLabs voice from the call voice button, with samples that cost no credits; the Voice card shows how much was used, what is left and when it renews.',
      },
      {
        pt: 'Uso dos planos ganha as seções Contas e APIs: o saldo das chaves de API pagas aparece no painel e na página de uso.',
        en: 'Plan usage now has Accounts and APIs sections: the balance of paid API keys shows in the panel and on the usage page.',
      },
      {
        pt: 'Quadro de tarefas com uma barra só: busca, painel Visualização, filtros e as visões Métricas, Quadro e Tabela no mesmo lugar. Por padrão aparecem os status bloqueado, a fazer, em andamento, em revisão e concluído; os outros podem ser reexibidos.',
        en: 'Task board with a single toolbar: search, the View panel, filters and the Metrics, Board and Table views in one place. By default the blocked, to do, in progress, in review and done statuses are shown; the others can be shown again.',
      },
      {
        pt: 'Agenda das contas: cada conta pode ter dias, horários e um teto diário de uso pelos agentes. Fora da agenda, os agentes deixam a conta de lado; ligar ou desligar à mão continua valendo.',
        en: 'Account schedule: each account can have days, hours and a daily usage ceiling for agents. Outside the schedule, agents leave the account alone; switching it on or off by hand still applies.',
      },
      {
        pt: 'O "modo ausente" agora se chama "modo autônomo": ligado, as sessões trabalham sem pedir permissão e os líderes seguem em frente dentro do que você autorizou.',
        en: 'Away mode is now "Autonomous mode": while it is on, sessions work without asking permission and leaders keep going within what you authorised.',
      },
      {
        pt: 'Com o modo autônomo ligado, toda sessão nova (Nova sessão, linha de comando, MCP, passagem de líder) já nasce no modo "sem perguntas" — a menos que você escolha outro. A Nova sessão mostra de onde veio o modo.',
        en: 'With autonomous mode on, every new session (New session, command line, MCP, leader hand-off) is born in "no questions" mode — unless you pick another. New session shows where the mode came from.',
      },
    ],
    fixes: [
      {
        pt: 'Ligação entende português ou inglês sozinha, mesmo com o app em outro idioma, e responde no idioma falado.',
        en: 'Calls detect whether you speak Portuguese or English on their own, even with the app in another language, and reply in the language spoken.',
      },
      {
        pt: 'Página Ligações com uma ligação em andamento: o cartão mostra o nome da sessão em vez de "Sessão ?", e o botão "Voltar para a ligação" tem o ícone do tamanho certo.',
        en: 'Calls page with a call in progress: the card shows the session name instead of "Session ?", and the "Back to the call" button has a properly sized icon.',
      },
    ],
  },
  '2.199.0': {
    features: [
      {
        pt: 'Todo assistente compatível aparece em Nova sessão e em Uso, a partir de um catálogo único.',
        en: 'Every compatible assistant now shows up in New session and in Usage, from a single catalog.',
      },
      {
        pt: 'Abas do OpenCode abertas fora do app aparecem como sessões que você pode continuar, também no Mac.',
        en: 'OpenCode tabs opened outside the app appear as sessions you can continue, on Mac too.',
      },
      {
        pt: 'O vidro (menus, barras e janelas translúcidos) agora é parte do app: está sempre ligado e saiu das configurações.',
        en: 'Glass (translucent menus, bars and dialogs) is now part of the app: always on, and gone from settings.',
      },
    ],
    fixes: [
      {
        pt: 'Contas: duas contas Claude do mesmo plano não se confundem mais — acabou o falso "login expirado", o mesmo uso nas duas e a conta Principal aparecendo desconectada.',
        en: 'Accounts: two Claude accounts on the same plan are no longer mixed up — no more false "login expired", the same usage on both, or the Principal account shown as disconnected.',
      },
    ],
  },
  '2.198.0': {
    features: [
      {
        pt: 'Agentask: só sessões líderes ficam presas direto na tarefa; os workers vão para as subtarefas. A lista de sessões no fim da tarefa foi redesenhada para dar conta de muitas sessões, com grupos e busca.',
        en: 'Agentask: only leader sessions are attached straight to a task; workers go on subtasks. The session list at the end of a task is redesigned to handle many sessions, with groups and search.',
      },
      {
        pt: 'OpenCode no Uso: tokens, custo, contexto e número de sessões das versões 1 e 2 agora aparecem, e o filtro Codex + OpenCode soma os dois.',
        en: 'OpenCode in Usage: tokens, cost, context and session count from versions 1 and 2 now show up, and the Codex + OpenCode filter adds both.',
      },
      {
        pt: 'Sessões do OpenCode 2 abertas fora do app aparecem na lista, ligadas ao processo e com atividade.',
        en: 'OpenCode 2 sessions opened outside the app show up in the list, linked to their process and with activity.',
      },
    ],
    fixes: [
      {
        pt: 'Contas: refazer o login não trava mais o app — a janela de login parava de responder por pedir o status sem parar.',
        en: 'Accounts: signing in again no longer freezes the app — the sign-in dialog kept polling its status nonstop.',
      },
      {
        pt: 'Quando um líder troca de harness ou de conta, a sessão nova herda os workers do antigo, e as mensagens deles chegam ao líder novo.',
        en: 'When a leader switches harness or account, the new session inherits the old one\'s workers, and their messages reach the new leader.',
      },
      {
        pt: 'Terminal: o Shell volta a abrir no macOS (zsh de login, Homebrew no PATH), com um carregamento central visível do clique até a primeira tela, e abre bem mais rápido.',
        en: 'Terminal: the Shell opens on macOS again (login zsh, Homebrew on PATH), with a central loader from the click to the first frame, and it opens much faster.',
      },
      {
        pt: 'O app abre mais rápido: as sessões recentes e ativas aparecem primeiro e o resto carrega por trás.',
        en: 'The app opens faster: recent and live sessions show first and the rest loads behind.',
      },
      {
        pt: 'Uma pasta criada agora aparece na Nova sessão → Onde.',
        en: 'A newly created folder now shows up in New session → Where.',
      },
      {
        pt: 'Sessões externas do Codex podem ser tocadas e retomadas pelo app.',
        en: 'External Codex sessions can be driven and resumed from the app.',
      },
    ],
  },
  '2.197.4': {
    features: [
      {
        pt: 'OpenCode 2.x: as sessões da versão nova (inclusive as abertas no terminal do OpenCode) voltam a aparecer e abrem com o histórico completo.',
        en: 'OpenCode 2.x: sessions from the new version (including ones opened in the OpenCode terminal) show up again and open with their full history.',
      },
      {
        pt: 'OpenCode 2.x: dá para trocar de modelo no meio da conversa e escolher o nível de esforço.',
        en: 'OpenCode 2.x: you can switch models mid-conversation and pick the effort level.',
      },
    ],
    fixes: [
      {
        pt: 'OpenCode 2.x: quando o provedor fica tentando de novo sem parar, o turno travado é parado e as mensagens na fila voltam a andar.',
        en: 'OpenCode 2.x: when the provider keeps retrying forever, the stuck turn is stopped and queued messages move again.',
      },
      {
        pt: 'Se o OpenCode não puder ser lido, aparece um aviso dizendo o que fazer, em vez de uma lista vazia sem explicação.',
        en: 'If OpenCode cannot be read, a notice says what to do instead of an empty list with no explanation.',
      },
      {
        pt: 'Ligações: o cartão da chamada mostra o nome da sessão e o botão Voltar tem o tamanho certo.',
        en: 'Calls: the live call card shows the session name and the Back button has the right size.',
      },
    ],
  },
  '2.197.3': {
    features: [],
    fixes: [
      {
        pt: 'Blocos de código nas conversas ganham um botão de copiar (sempre visível no celular), que copia só o código, inclusive quando o app é aberto por HTTP.',
        en: 'Code blocks in conversations get a copy button (always visible on touch screens) that copies just the code, also when the app is opened over HTTP.',
      },
      {
        pt: 'No celular e no tablet, tocar nos botões e nas listas não seleciona mais o texto sem querer; o texto das mensagens continua selecionável.',
        en: 'On phones and tablets, tapping buttons and lists no longer selects text by accident; message text can still be selected.',
      },
      {
        pt: 'A gaveta da árvore de áreas abre por cima da barra do topo e do aviso de líder, com o fundo escurecido nas telas de toque.',
        en: 'The area tree drawer opens above the top bar and the leader notice, with a dimmed background on touch screens.',
      },
    ],
  },
  '2.197.2': {
    features: [],
    fixes: [
      {
        pt: 'Uso das contas: o consumo de cada conta Claude agora vai para a conta em que a sessão realmente roda; antes, duas contas podiam aparecer com os números trocados.',
        en: 'Account usage: each Claude account now gets the usage of the sessions that really run on it; before, two accounts could show each other\'s numbers.',
      },
      {
        pt: 'A tela de contas mostra "carregando" até as suas contas chegarem, e um aviso com "tentar de novo" se não carregar, em vez de uma lista genérica sem números.',
        en: 'The accounts screen shows "loading" until your accounts arrive, and a notice with "try again" if they fail to load, instead of a generic list with no numbers.',
      },
    ],
  },
  '2.197.1': {
    features: [],
    fixes: [
      {
        pt: 'A 2.197.0 não chegou a ser publicada por uma falha do GitHub; esta versão traz a mesma correção da tela presa depois de atualizar.',
        en: '2.197.0 was never published because of a GitHub failure; this version carries the same fix for the screen stuck after an update.',
      },
    ],
  },
  '2.197.0': {
    features: [],
    fixes: [
      {
        pt: 'Depois de atualizar, o app abre uns 2 segundos depois de o servidor voltar, na mesma tela em que você estava, sem ficar preso em "acabou de reiniciar… já vai abrir" e sem tela de erro, mesmo com refresh no meio.',
        en: 'After an update the app opens about 2 seconds after the server is back, on the same screen you were on, without getting stuck on "just restarted… opening soon" and without an error screen, even if you refresh in the middle.',
      },
    ],
  },
  '2.196.0': {
    features: [],
    fixes: [
      {
        pt: "Com várias abas do app abertas, ele não trava mais nem mostra 'servidor não responde' à toa: as atualizações ao vivo de cada aba passam por um único canal.",
        en: "With several app tabs open, it no longer freezes or shows 'server not responding' for no reason: each tab's live updates now go through a single channel.",
      },
      {
        pt: "Modo ligação (experimental): a página Ligações mostra 'carregando' em vez de ficar vazia, e quando a ElevenLabs recusa a voz a ligação diz o motivo (por exemplo, plano gratuito não pode usar vozes da biblioteca).",
        en: "Call mode (experimental): the Calls page shows 'loading' instead of staying empty, and when ElevenLabs refuses the voice the call says why (for example, the free plan cannot use library voices).",
      },
    ],
  },
  '2.195.0': {
    features: [],
    fixes: [
      {
        pt: 'O fechamento automático não encerra mais um worker que avisou que está esperando a próxima etapa; ele só fecha depois da entrega final.',
        en: 'Automatic closing no longer ends a worker that said it is waiting for the next step; it only closes after the final delivery.',
      },
      {
        pt: 'A espera por uma entrega pode filtrar pelo assunto, e não dispara mais com qualquer entrega da mesma sessão.',
        en: 'Waiting for a delivery can filter by subject, and no longer fires on any delivery from the same session.',
      },
    ],
  },
  '2.194.0': {
    features: [
      {
        pt: 'Fechar uma sessão agora encerra tudo o que ela abriu (assistente, ferramentas, testes); um coletor automático recolhe sobras de sessões fechadas e mostra quanta memória liberou.',
        en: 'Closing a session now ends everything it opened (assistant, tools, tests); an automatic collector sweeps leftovers of closed sessions and shows how much memory it freed.',
      },
    ],
    fixes: [
      {
        pt: 'Uma sessão encerrada não volta mais a ligar sozinha, e a tela de processos não marca mais como encerrado o que está vivo.',
        en: 'A closed session no longer turns itself back on, and the processes screen no longer marks something alive as ended.',
      },
      {
        pt: 'Avisos dos fluxos aparecem como cartão do sistema (não como mensagem sua), e o fechamento de sessões que já entregaram passou a funcionar.',
        en: 'Flow notices appear as a system card (not as a message from you), and closing sessions that already delivered now works.',
      },
    ],
  },
  '2.193.0': {
    features: [],
    fixes: [
      {
        pt: 'OpenCode: ler um print ou arquivo colado no chat não trava mais a sessão esperando uma permissão escondida; suas regras de permissão continuam valendo.',
        en: 'OpenCode: reading a screenshot or file pasted into the chat no longer freezes the session waiting on a hidden permission; your permission rules still apply.',
      },
      {
        pt: 'Reabrir uma sessão quando o assistente antigo ainda está rodando agora avisa em vez de abrir um segundo assistente na mesma conversa.',
        en: 'Reopening a session while the old assistant is still running now warns you instead of opening a second assistant in the same conversation.',
      },
    ],
  },
  '2.192.0': {
    features: [
      {
        pt: 'Chaves de provedor (OpenRouter, OpenAI, Anthropic, ElevenLabs…) ficam trancadas neste computador e funcionam mesmo com o cofre trancado; nunca aparecem em tela nem em registro.',
        en: 'Provider keys (OpenRouter, OpenAI, Anthropic, ElevenLabs…) stay locked on this computer and work even while the vault is locked; they never show on screen or in logs.',
      },
      {
        pt: 'Ligação por voz: ao sair da aba durante uma ligação, abre uma janelinha flutuante (Chrome/Edge) com mudo, encerrar e voltar; formato compacto ou barra fina.',
        en: 'Voice call: leaving the tab during a call opens a small floating window (Chrome/Edge) with mute, hang up and back; compact or thin bar.',
      },
    ],
    fixes: [],
  },
  '2.191.0': {
    features: [
      {
        pt: 'Fluxos (experimental, desligado por padrão): um ambiente descartável para testar uma versão do código sem mexer nos seus dados nem nas suas configurações de verdade. Ele sobe, você testa, e depois é desmontado.',
        en: 'Flows (experimental, off by default): a throwaway environment to test a version of the code without touching your real data or settings. It starts up, you test, and then it is taken down.',
      },
      {
        pt: 'Fluxos (experimental, desligado por padrão): sessões de trabalho que terminaram e salvaram o que fizeram se fecham sozinhas. Sessões de líder nunca se fecham sozinhas.',
        en: 'Flows (experimental, off by default): worker sessions that finished and saved their work close by themselves. Leader sessions never do.',
      },
      {
        pt: 'Fluxos (experimental): com os fluxos ligados, o resumo do líder lista quem ainda está aberto e quem ainda não salvou o trabalho. O fechamento automático foi testado com sessões simuladas; com um trabalhador real ainda não.',
        en: 'Flows (experimental): with flows on, the leader\'s summary lists who is still open and who has not saved their work yet. Auto-close was tested with simulated sessions, not yet with a real worker.',
      },
      {
        pt: 'Ligação por voz: a barra mostra "Trabalhando" enquanto ela faz o que você pediu.',
        en: 'Voice call: the bar says \'Working\' while she does what you asked.',
      },
    ],
    fixes: [
      {
        pt: 'Reabrir uma sessão encerrada que ficou presa em "já está aberta em…" volta a funcionar.',
        en: 'Reopening an ended session stuck on "already open in…" works again.',
      },
    ],
  },
  '2.190.0': {
    features: [
      {
        pt: 'Fluxos (experimental, desligado por padrão): um novo fluxo confere se o Docker está instalado e ligado neste computador. Ele só olha; não instala nem liga nada.',
        en: 'Flows (experimental, off by default): a new flow checks whether Docker is installed and running on this computer. It only looks; it never installs or starts anything.',
      },
    ],
    fixes: [
      {
        pt: 'Fluxos (experimental): fechar uma sessão entregue agora confere a pasta de trabalho da própria sessão, mesmo quando ela foi aberta numa pasta compartilhada; se não achar essa pasta, recusa e diz por quê. Testado com sessões simuladas; com um trabalhador real ainda não.',
        en: 'Flows (experimental): closing a delivered session now checks the session\'s own work folder, even when it was started in a shared folder; if it cannot find that folder, it refuses and says why. Tested with simulated sessions; not yet with a real worker.',
      },
    ],
  },
  '2.189.0': {
    features: [
      {
        pt: 'Hermes Agent: o app passou a conhecer o Hermes, mas só como declarado. Ele ainda não abre sessões, não mostra chat nem números de uso, e não foi testado com o Hermes rodando de verdade. Nada muda para quem não o tem instalado.',
        en: 'Hermes Agent: the app now knows about Hermes, but only as declared. It cannot start sessions yet, shows no chat or usage figures, and has not been tested with Hermes really running. Nothing changes if you do not have it installed.',
      },
    ],
    fixes: [],
  },
  '2.188.0': {
    features: [
      {
        pt: 'Fluxos (experimental, desligado por padrão): nova limpeza que apaga de verdade a pasta de trabalho de uma sessão encerrada. Antes de apagar, ela confere que a sessão terminou, entregou o trabalho e salvou tudo, guarda uma cópia que dá para restaurar e nunca mexe na pasta compartilhada; na dúvida, recusa. Testada com sessões simuladas; com uma sessão real de ponta a ponta ainda não.',
        en: 'Flows (experimental, off by default): a new cleanup that really deletes the work folder of a finished session. Before deleting, it checks that the session ended, handed its work back and saved everything, keeps a copy that can be restored and never touches the shared folder; when in doubt, it refuses. Tested with simulated sessions; not yet end to end with a real one.',
      },
    ],
    fixes: [
      {
        pt: 'Fluxos (experimental): fechar uma sessão entregue não fica mais esperando para sempre quando o app não responde; ele recusa com um aviso.',
        en: 'Flows (experimental): closing a delivered session no longer waits forever when the app does not answer; it refuses with a notice.',
      },
    ],
  },
  '2.187.0': {
    features: [],
    fixes: [
      {
        pt: 'Histórico e busca do chat (opção experimental): a busca agora encontra a palavra com ou sem acento e procura só no texto que aparece na conversa, sem o raciocínio do modelo nem as ferramentas.',
        en: 'Chat history and search (experimental option): search now finds a word with or without accents and only looks at the text shown in the conversation, not the model\'s reasoning or tools.',
      },
      {
        pt: 'Fluxos (experimental): uma execução que ainda está rodando não aparece mais como interrompida quando outro processo a consulta.',
        en: 'Flows (experimental): a run that is still going no longer shows as interrupted when another process checks on it.',
      },
    ],
  },
  '2.186.0': {
    features: [
      {
        pt: 'Nova opção experimental, desligada por padrão: no Claude Code e no OpenCode, o histórico e a busca do chat passam a ser lidos de um jeito novo, que carrega as mensagens mais antigas aos poucos. Conferida só com testes automáticos; numa sessão real ainda não. Com ela ligada, a busca ainda diferencia letras com e sem acento e também encontra o raciocínio do modelo; isso será corrigido.',
        en: 'New experimental option, off by default: in Claude Code and OpenCode, chat history and search are read in a new way that loads older messages a little at a time. Checked only with automated tests; not yet in a real session. With it on, search still treats letters with and without accents as different and also finds the model\'s reasoning; this will be fixed.',
      },
      {
        pt: "Ligação por voz (experimental): legenda numa linha que rola sob o globo e um cartão que mostra o que ela está fazendo agora, passo a passo; em telas largas dá para abrir 'Ver o que ela vê'.",
        en: "Voice call (experimental): a rolling caption under the globe and a card showing what she is doing now, step by step; on wide screens you can open 'See what she sees'.",
      },
    ],
    fixes: [],
  },
  '2.185.0': {
    features: [
      {
        pt: 'Ligação por voz (experimental): dá para usar a sua própria chave da ElevenLabs para uma voz mais natural. A chave fica guardada criptografada e nunca aparece na tela. Conferido com testes automáticos; uma ligação real com a ElevenLabs ainda não foi feita.',
        en: 'Voice call (experimental): you can use your own ElevenLabs key for a more natural voice. The key is stored encrypted and never shown. Checked with automated tests; a real call with ElevenLabs has not been made yet.',
      },
    ],
    fixes: [
      {
        pt: 'Ligação por voz: quando a resposta tem imagens, a voz avisa que deixou imagens na tela e continua falando o texto que vem depois, em vez de parar.',
        en: 'Voice call: when a reply has images, the voice says it left images on screen and keeps speaking the text that follows, instead of stopping.',
      },
      {
        pt: 'Ligação por voz: se uma fala sua se perder no caminho, a ligação pede para você repetir e volta a ouvir, em vez de ficar surda até desligar.',
        en: 'Voice call: if something you said gets lost on the way, the call asks you to repeat and listens again, instead of going deaf until you hang up.',
      },
    ],
  },
  '2.184.0': {
    features: [
      {
        pt: 'Um líder que está esperando algo (uma entrega, memória livre, um horário ou o fim de um trabalho) agora é acordado sozinho quando isso acontece, uma vez só, mesmo que o app reinicie no meio (fluxos experimentais). Conferido pelo registro do app; ver a mensagem chegando na tela ainda falta conferir.',
        en: 'A leader waiting for something (a delivery, free memory, a set time or a job ending) is now woken on its own when it happens, exactly once, even if the app restarts midway (experimental flows). Checked through the app\'s own records; seeing the message arrive on screen is still unchecked.',
      },
      {
        pt: 'O harness nativo agora conversa com os modelos do Google. Conferido só com testes automáticos; uma conversa real ainda não foi feita.',
        en: 'The native harness now talks to Google models. Checked only with automated tests; a real conversation has not been done yet.',
      },
      {
        pt: 'No harness nativo, o modelo pode ir até a definição de um símbolo e listar onde ele é usado, pelos servidores de linguagem que você já configurou. Conferido com um servidor de teste; com um servidor real ainda não.',
        en: 'In the native harness, the model can jump to a symbol\'s definition and list where it is used, through the language servers you already set up. Checked with a test server; not yet with a real one.',
      },
    ],
    fixes: [
      {
        pt: 'Quando um trabalho passa a vez para outro, o novo continua sendo trabalho do mesmo líder, com a mesma conta, e não vira líder por engano.',
        en: 'When a worker hands its job to a new session, the new one stays a worker of the same leader, on the same account, instead of becoming a leader by mistake.',
      },
      {
        pt: 'Parar um teste numa cópia descartável do app agora encerra também os processos que ele abriu em segundo plano.',
        en: 'Stopping a test in a throwaway copy of the app now also ends the processes it started in the background.',
      },
    ],
  },
  '2.183.0': {
    features: [],
    fixes: [
      {
        pt: 'Trabalho aberto em outra conta do Claude não corre mais o risco de perder a resposta "confiar nesta pasta?" quando duas sessões começam ao mesmo tempo.',
        en: 'Work opened in another Claude account no longer risks losing the "trust this folder" answer when two sessions start at the same time.',
      },
      {
        pt: 'Ligar um fluxo pelo terminal agora chega ao app que já está aberto, sem precisar reiniciá-lo (fluxos experimentais).',
        en: 'Turning a flow on from the terminal now reaches the app that is already running, with no restart needed (experimental flows).',
      },
    ],
  },
  '2.182.0': {
    features: [
      {
        pt: 'Por baixo, o app agora consegue corrigir ou cancelar uma mensagem já enviada a uma sessão e confirmar quando o cancelamento valeu, sem repetir a ação se o app cair no meio. Ainda não há botão para isso: a chamada de voz passa a usar numa próxima versão. Conferido ao vivo no Claude, no Copilot e no OpenCode; no OpenCode faltou conferir o cancelamento de uma mensagem já respondida, e a parte de o app cair no meio só passou em testes automáticos.',
        en: 'Under the hood, the app can now correct or cancel a message already sent to a session and confirm when the cancel took effect, without repeating it if the app stops midway. There is no button for it yet: the voice call starts using it in a coming version. Checked live on Claude, Copilot and OpenCode; on OpenCode, cancelling a message that was already answered is still unchecked, and the app-stops-midway part passed only automated tests.',
      },
      {
        pt: 'No Codex, a correção foi feita a partir de uma gravação; a conferência ao vivo ainda está pendente.',
        en: 'On Codex, the fix was made from a recording; the live check is still pending.',
      },
      {
        pt: 'No Gemini, no Kimi, no Antigravity e no harness nativo, isso foi conferido só por testes automáticos, não ao vivo.',
        en: 'On Gemini, Kimi, Antigravity and the native harness, this was checked only by automated tests, not live.',
      },
    ],
    fixes: [],
  },
  '2.181.0': {
    features: [
      {
        pt: 'A base para corrigir ou cancelar uma mensagem já enviada está pronta e chega completa na próxima versão.',
        en: 'The groundwork for correcting or cancelling a message already sent is in place and arrives complete in the next version.',
      },
    ],
    fixes: [
      {
        pt: 'Sessões iniciadas em outra conta do Claude não param mais na pergunta "confiar nesta pasta?".',
        en: 'Workers started on another Claude account no longer stop at the "trust this folder?" question.',
      },
    ],
  },
  '2.180.1': {
    features: [],
    fixes: [
      {
        pt: 'Ligação por voz: o eco da própria voz e barulhos curtos não são mais tomados como interrupção; dizer "para", "não" ou "espera" continua pausando na hora.',
        en: 'Voice call: the voice\'s own echo and short noises are no longer taken as an interruption; saying "stop", "no" or "wait" still pauses at once.',
      },
    ],
  },
  '2.180.0': {
    features: [],
    fixes: [
      {
        pt: 'OpenCode: os pedidos de permissão mostram o que estão pedindo (arquivo, pasta) e podem ser respondidos.',
        en: 'OpenCode: permission requests show what they ask for (file, folder) and can be answered.',
      },
      {
        pt: 'Uma sessão que atinge o limite de uso agora avisa isso em vez de esperar para sempre.',
        en: 'A session that hits its usage limit now says so instead of waiting forever.',
      },
      {
        pt: 'OpenCode: uma sessão aberta fora do agentistics que só está esperando não aparece mais como "precisa de você".',
        en: 'OpenCode: a session opened outside agentistics that is only waiting no longer shows "needs you".',
      },
      {
        pt: 'O nome dado a uma sessão sucessora é mantido.',
        en: 'The name given to a successor session is kept.',
      },
      {
        pt: 'O cartão de permissão mostra o caminho do arquivo uma única vez.',
        en: 'The permission card shows the file path only once.',
      },
    ],
  },
  '2.179.0': {
    features: [
      {
        pt: 'Experimental, ligação por voz: pedir para cancelar ou corrigir um pedido já enviado age sobre esse pedido; quando não dá para confirmar, a voz diz isso em vez de reenviar.',
        en: 'Experimental, voice call: asking to cancel or correct a request you already sent acts on that request; when it cannot be confirmed, the voice says so instead of sending it again.',
      },
    ],
    fixes: [
      {
        pt: 'Ligação por voz: respostas longas não param mais de falar no meio.',
        en: 'Voice call: long replies no longer stop speaking halfway through.',
      },
      {
        pt: 'Ligação por voz: a transcrição entende melhor termos técnicos e palavras em inglês no meio do português.',
        en: 'Voice call: transcription understands technical terms and English words within Portuguese better.',
      },
      {
        pt: 'Ligação por voz: os botões "Continuar a fala" e "Parar a fala" seguem o estilo dos botões do app, e o brilho do globo não passa mais da borda do painel nem do cartão.',
        en: 'Voice call: the "Continue speaking" and "Stop speaking" buttons match the app\'s buttons, and the globe\'s glow no longer spills past the panel or card edge.',
      },
    ],
  },
  '2.178.0': {
    features: [
      {
        pt: 'OpenCode: uma sessão iniciada pela linha de comando agora mostra o botão de modo e a lista de modelos.',
        en: 'OpenCode: a session started from the command line now shows the mode button and the model list.',
      },
      {
        pt: 'OpenCode: ao reabrir uma conversa, cada mensagem e os avisos de limite de uso continuam lá.',
        en: 'OpenCode: when you reopen a chat, each message and the usage-limit notices are still there.',
      },
      {
        pt: 'OpenCode: Ramificar mantém o modo e o modelo da conversa.',
        en: 'OpenCode: Branch keeps the chat mode and model.',
      },
    ],
    fixes: [
      {
        pt: 'OpenCode: o nome do modelo se atualiza na hora.',
        en: 'OpenCode: the model name updates at once.',
      },
      {
        pt: 'OpenCode: uma sessão aberta fora do agentistics mostra se está trabalhando.',
        en: 'OpenCode: a session opened outside agentistics shows whether it is working.',
      },
      {
        pt: 'OpenCode: uma resposta que só usou ferramentas agora mostra a atividade.',
        en: 'OpenCode: a reply that only used tools now shows its activity.',
      },
    ],
  },
  '2.177.0': {
    features: [
      {
        pt: 'Uma sessão do OpenCode agora funciona em qualquer papel — líder, trabalhadora, revisão ou iniciada por outra sessão: recebe as instruções e ferramentas do agentistics, abre sessões, relata a entrega e passa a liderança sem perguntas.',
        en: 'An OpenCode session now works in any role — leader, worker, review or started by another session: it gets the agentistics instructions and tools, opens sessions, reports its delivery and hands over leadership without questions.',
      },
    ],
    fixes: [
      {
        pt: 'OpenCode: um arquivo de configuração com comentários não deixa mais a sessão sem ferramentas.',
        en: 'OpenCode: a config file with comments no longer leaves the session without tools.',
      },
    ],
  },
  '2.176.0': {
    features: [
      {
        pt: 'Experimental, ligação por voz: uma fala longa, com pausas, vira um pedido só, sem te cortar no meio.',
        en: 'Experimental, voice call: a long message with pauses becomes a single request, without cutting you off.',
      },
      {
        pt: 'Experimental, ligação por voz: diga "para", "não" ou "espera" e a voz pausa na hora; se foi só barulho, ela retoma. Se não der para confirmar, aparecem "Continuar a fala" e "Parar a fala".',
        en: 'Experimental, voice call: say "stop", "no" or "wait" and the voice pauses at once; if it was just noise, it resumes. If it cannot tell, "Continue speaking" and "Stop speaking" appear.',
      },
      {
        pt: 'Experimental, ligação por voz: perguntas como "tá aí?" ou "travou?" recebem o andamento real da tarefa.',
        en: 'Experimental, voice call: questions like "are you there?" or "is it stuck?" get the real progress of the task.',
      },
    ],
    fixes: [
      {
        pt: 'Ligação por voz: desligar não cancela mais a tarefa em andamento, e depois de uma interrupção a resposta considera só o que você ouviu.',
        en: 'Voice call: hanging up no longer cancels the running task, and after an interruption the reply only counts what you actually heard.',
      },
      {
        pt: 'Ligação por voz: o globo segue o estado real e só mostra "falando" quando sai som; com pouca memória, a voz carrega num modo leve e avisa.',
        en: 'Voice call: the globe follows the real state and only shows "speaking" when there is sound; with little memory, the voice loads in a light mode and says so.',
      },
    ],
  },
  '2.175.0': {
    features: [
      {
        pt: 'Experimental: quando uma sessão de trabalho entrega o resultado e o trabalho está salvo, o agentistics pode encerrá-la sozinho (ative com a opção de fluxos e `agentop flow enable fechar-entregue`). Se recusar, o líder recebe o motivo.',
        en: 'Experimental: when a worker session hands back its result and the work is saved, agentistics can close it by itself (turn it on with the flows option and `agentop flow enable fechar-entregue`). If it refuses, the leader is told why.',
      },
    ],
    fixes: [
      {
        pt: 'Rodar os testes não deixa mais processos em segundo plano consumindo memória.',
        en: 'Running the tests no longer leaves background processes eating memory.',
      },
    ],
  },
  '2.174.0': {
    features: [
      {
        pt: 'OpenCode: os quatro modos (Padrão, Aceitar edições, Plano, Sem perguntas) funcionam dentro da sessão, sem reiniciar; o chat mostra "Permitido pelo modo" quando o modo libera uma ação.',
        en: 'OpenCode: all four modes (Default, Accept edits, Plan, No questions) work inside the session without restarting; the chat shows "Allowed by the mode" when the mode lets an action through.',
      },
      {
        pt: 'OpenCode: sessões abertas no terminal aparecem no app com histórico, e "Continuar aqui" assume a conversa.',
        en: 'OpenCode: sessions opened in the terminal show up in the app with their history, and "Continue here" takes the conversation over.',
      },
      {
        pt: 'OpenCode: o rodapé mostra tokens, contexto e custo; o OpenCode entra em Comparar, no filtro de assistentes e em Uso, e a busca no histórico acha as conversas dele.',
        en: 'OpenCode: the footer shows tokens, context and cost; OpenCode is in Compare, the assistant filter and Usage, and history search finds its conversations.',
      },
      {
        pt: 'OpenCode: "Ramificar esta conversa" no menu da sessão, e o comando para retomar a conversa direto no OpenCode nas sessões encerradas.',
        en: 'OpenCode: "Fork this conversation" in the session menu, and the command to resume the conversation in OpenCode itself on ended sessions.',
      },
    ],
    fixes: [
      {
        pt: 'OpenCode: quando o limite do modelo gratuito acaba, a sessão para e o chat avisa, em vez de ficar "trabalhando" para sempre.',
        en: 'OpenCode: when the free model\'s limit runs out, the session stops and the chat says so, instead of "working" forever.',
      },
      {
        pt: 'Reabrir uma sessão volta no mesmo modo em que ela estava; quando falta memória, reabrir e iniciar dizem o motivo e oferecem "mesmo assim".',
        en: 'Reopening a session brings it back in the mode it was in; when memory is short, reopen and start say why and offer "anyway".',
      },
      {
        pt: 'No celular, o contador de caracteres do rodapé aparece inteiro.',
        en: 'On the phone, the footer\'s character counter shows whole.',
      },
    ],
  },
  '2.173.1': {
    features: [],
    fixes: [
      {
        pt: 'A ligação na janela flutuante pequena ganhou um layout próprio: o globo aparece inteiro, o status e os avisos ficam numa linha própria e nada mais fica sobreposto ao campo de escrever.',
        en: 'The call in the small floating window has its own layout: the globe shows whole, status and notices sit on their own line, and nothing overlaps the input anymore.',
      },
    ],
  },
  '2.173.0': {
    features: [],
    fixes: [
      {
        pt: 'O botão vermelho do composer agora encerra a ligação de verdade, e a ligação volta acima do campo ao retornar à sessão; o botão de ditar se esconde durante a ligação.',
        en: 'The composer\'s red button now really ends the call, and the call returns above the input when you come back to the session; the dictate button hides during the call.',
      },
      {
        pt: 'A janela flutuante abre compacta, e o botão da Nay mostra um menu com a ligação minimizada (voltar, encerrar) e "Abrir chat da Nay".',
        en: 'The floating window opens compact, and the Nay button shows a menu with the minimized call (resume, end) and "Open Nay chat".',
      },
    ],
  },
  '2.172.1': {
    features: [
      {
        pt: 'OpenCode: troque de modelo no meio da conversa pelo menu Modelo, com a lista do próprio OpenCode (inclusive os gratuitos); o rodapé mostra o modelo que está rodando de verdade.',
        en: 'OpenCode: switch models mid-conversation from the Model menu, with OpenCode\'s own list (free models included); the footer shows the model really running.',
      },
      {
        pt: 'OpenCode com os quatro modos: Padrão, Aceitar edições, Plano e Sem perguntas.',
        en: 'OpenCode with all four modes: Default, Accept edits, Plan and No questions.',
      },
      {
        pt: 'Quando o OpenCode precisa de uma versão mais nova (os modelos gratuitos pedem a 1.18.0), um botão "Atualizar o OpenCode" faz a atualização em um clique.',
        en: 'When OpenCode needs a newer version (free models need 1.18.0), an "Update OpenCode" button updates it in one click.',
      },
      {
        pt: 'O OpenCode aparece com o próprio logo em todo o app.',
        en: 'OpenCode shows its own logo across the app.',
      },
    ],
    fixes: [
      {
        pt: 'Uma sessão do OpenCode não fica mais "trabalhando" para sempre quando o modelo não responde (por exemplo, um Ollama desligado): o app para a tentativa e explica o que fazer.',
        en: 'An OpenCode session no longer stays "working" forever when its model does not answer (for example, Ollama turned off): the app stops the attempt and explains what to do.',
      },
      {
        pt: 'Uma resposta recusada pelo modelo aparece no chat com o motivo, em vez de não aparecer nada.',
        en: 'A reply the model refused now shows in the chat with the reason, instead of nothing.',
      },
      {
        pt: 'O cartão "Iniciando…" de uma sessão nova não fica mais girando depois que a sessão já abriu.',
        en: 'The "Starting…" card of a new session no longer keeps spinning after the session has opened.',
      },
      {
        pt: 'O OpenCode instalado pelo instalador oficial é encontrado mesmo quando o app roda como serviço.',
        en: 'OpenCode installed by its official installer is found even when the app runs as a service.',
      },
    ],
  },
  '2.172.0': {
    features: [
      {
        pt: 'Interfaces de motores podem acompanhar você em uma janela flutuante ao sair da sessão. Minimize no botão da Nay e retome sem interromper o que está rodando.',
        en: 'Engine interfaces can follow you in a floating window when you leave a session. Minimize onto the Nay button and restore without interrupting what is running.',
      },
      {
        pt: 'A aba Sessões do painel flutuante da Nay pode receber seções de motores habilitados.',
        en: 'The Sessions tab of the floating Nay panel can show sections from enabled engines.',
      },
    ],
    fixes: [
      {
        pt: 'Mensagens suas enviadas por uma interface agora aparecem na conversa, sem as instruções internas.',
        en: 'Your messages sent through an interface now appear in the conversation, without internal instructions.',
      },
    ],
  },
  '2.171.0': {
    features: [
      {
        pt: 'OpenCode no app: abra sessões do OpenCode como as dos outros assistentes, com o chat ao vivo, aprovações, cancelar, reabrir a mesma conversa e o modo plano.',
        en: 'OpenCode in the app: open OpenCode sessions like the other assistants, with live chat, approvals, cancel, reopening the same conversation and plan mode.',
      },
      {
        pt: 'O OpenCode usa a sua própria configuração, inclusive provedores e chaves de API próprios definidos no opencode.json.',
        en: 'OpenCode uses your own configuration, including custom providers and API keys set in opencode.json.',
      },
      {
        pt: 'Com uma versão antiga do OpenCode, o app explica em palavras simples o que atualizar.',
        en: 'With an old OpenCode version, the app explains in plain words what to update.',
      },
    ],
    fixes: [
      {
        pt: 'Uso → Agora mostra "Carregando" enquanto o app ainda está subindo, em vez de dizer que não há histórico, e tenta de novo sozinho se a leitura falhar.',
        en: 'Usage → Now shows "Loading" while the app is still starting instead of saying there is no history, and retries on its own if the read fails.',
      },
    ],
  },
  '2.170.3': {
    features: [],
    fixes: [
      {
        pt: 'O cabeçalho da sessão, logo abaixo das abas, fica arredondado só nos dois cantos da esquerda; os da direita voltam a ser retos.',
        en: 'The session header, just below the tabs, rounds only its two left corners; the right ones are square again.',
      },
      {
        pt: "'Continuar em outra conta' volta a funcionar para um líder registrado numa subtarefa; antes a nova sessão era recusada e nada começava.",
        en: "'Continue on another account' works again for a leader filed on a subtask; before, the new session was refused and nothing started.",
      },
    ],
  },
  '2.170.2': {
    features: [],
    fixes: [
      {
        pt: 'Quando o login de uma conta expira, aparece um aviso acima do campo de mensagem com "Refazer login" e "Trocar de conta"; ele só some quando você entra de novo ou troca de conta.',
        en: 'When an account\'s login expires, a notice above the message box offers "Sign in again" and "Switch account"; it only goes away once you sign in again or switch accounts.',
      },
      {
        pt: 'Refazer login mantém a mesma conta (apelido, plano e histórico), sem precisar remover e adicionar de novo; em Uso → Contas a conta mostra "Login expirado" com o botão.',
        en: 'Signing in again keeps the same account (nickname, plan and history), with no need to remove and re-add it; Usage → Accounts marks it "Login expired" with the button.',
      },
      {
        pt: 'Uma conta com login expirado nunca é escolhida para abrir sessão, trocar de conta ou na troca automática.',
        en: 'An account whose login expired is never picked to open a session, to switch to, or by the automatic switch.',
      },
      {
        pt: 'O botão de passar a liderança volta a responder: "Pedir de novo" e "Lembrar" funcionam sem leitura de uso, e durante a passagem o painel mostra só "Passagem em andamento".',
        en: 'The hand-off button responds again: "Ask again" and "Remind me" work without a usage reading, and during a hand-off the panel shows only "Hand-off in progress".',
      },
    ],
  },
  '2.170.1': {
    features: [],
    fixes: [
      {
        pt: "Trocar para 'Sem perguntas' agora abre uma confirmação explicando o risco; nada mais aparece embaixo da barra ao trocar de modo.",
        en: "Switching to 'No questions' now opens a confirmation explaining the risk; nothing else shows under the bar when you change mode.",
      },
      {
        pt: 'O cabeçalho da sessão, logo abaixo das abas, agora tem os quatro cantos arredondados, como os outros painéis.',
        en: 'The session header, just below the tabs, now has all four corners rounded, like the other panels.',
      },
    ],
  },
  '2.170.0': {
    features: [
      {
        pt: 'Uma sessão que para no limite de uso passa sozinha para outra conta com folga, continua a mesma conversa e reenvia a mensagem recusada; se nenhuma conta tiver folga, ela continua sozinha quando o limite renovar. Cada troca deixa um aviso e um comentário na tarefa. Dá para desligar em Configurações → Sessões.',
        en: 'A session stopped on a usage limit moves on its own to another account with room, keeps the same conversation and re-sends the refused message; when no account has room, it carries on by itself once the limit resets. Each move leaves a notice and a comment on the task. You can turn it off in Settings → Sessions.',
      },
      {
        pt: 'A passagem de líder abre o sucessor numa conta com folga, nunca na conta que já bateu no limite.',
        en: 'A leader hand-off opens the successor on an account with room, never on the one that already hit its limit.',
      },
      {
        pt: 'Fluxos (experimental): toda abertura de worker passa por um portão que explica em palavras simples quando recusa; a passagem de líder ganha um documento gerado do quadro e dos seus pedidos abertos; um pedido novo seu com o líder ocupado entra em paralelo, na fila ou agora, sem trocar o trabalho em andamento.',
        en: 'Flows (experimental): every worker spawn goes through a gate that says in plain words why it refuses; a leader hand-off gets a document generated from the board and your open requests; a new request of yours with a busy leader goes in parallel, to the queue or now, without replacing work in progress.',
      },
    ],
    fixes: [],
  },
  '2.169.1': {
    features: [],
    fixes: [
      {
        pt: 'Os campos de mensagem, de resposta e de comentário não mostram mais uma barra de rolagem quando estão vazios ou com pouco texto; ela só aparece quando o texto passa da altura máxima.',
        en: 'The message, reply and comment fields no longer show a scrollbar when empty or short; it only appears once the text is taller than the field\'s limit.',
      },
      {
        pt: 'O canto de cima à esquerda do cabeçalho da sessão, logo abaixo das abas, voltou a ser arredondado.',
        en: 'The top-left corner of the session header, just below the tabs, is rounded again.',
      },
    ],
  },
  '2.169.0': {
    features: [
      {
        pt: 'Motores podem colocar um botão de ícone no campo de mensagem, ao lado do microfone (engine-api 1.18).',
        en: 'Engines can add an icon button to the message box, next to the microphone (engine-api 1.18).',
      },
      {
        pt: 'Interfaces de motores podem abrir embutidas logo acima do campo de mensagem, sem moldura do app, e alternar entre embutida, lateral e tela cheia (engine-api 1.18).',
        en: 'Engine interfaces can open inline right above the message box, without the app frame, and switch between inline, side and full screen (engine-api 1.18).',
      },
      {
        pt: 'O botão de ícone de uma interface de motor no campo de mensagem agora mostra um estado ativo enquanto ela está aberta, e clicar nele a fecha (engine-api 1.18).',
        en: 'An engine interface\'s icon button in the message box now shows an active state while it is open, and clicking it closes it (engine-api 1.18).',
      },
      {
        pt: 'Motores podem pôr um ícone na barra de navegação, junto das páginas, que abre a interface deles como uma página do app, com endereço próprio (no celular, no menu Mais) (engine-api 1.18).',
        en: 'Engines can add an icon to the navigation bar, next to the pages, that opens their interface as a page of the app with its own address (on a phone, in the More menu) (engine-api 1.18).',
      },
      {
        pt: 'Uma interface de motor pode continuar rodando fora da tela quando você sai dela, e mostrar uma pílula com cronômetro na barra do topo, em qualquer tela, que leva de volta a ela (engine-api 1.18).',
        en: 'An engine interface can keep running off screen when you leave it, and show a pill with a timer in the top bar, on any screen, that takes you back to it (engine-api 1.18).',
      },
    ],
    fixes: [],
  },
  '2.168.2': {
    features: [],
    fixes: [
      {
        pt: 'Mensagens que uma sessão manda para outra (inclusive o relatório de um ajudante) não aparecem mais no chat como se fossem pedidos seus.',
        en: 'Messages one session sends to another (including a helper\'s report) no longer show up in the chat as if they were your own requests.',
      },
    ],
  },
  '2.168.1': {
    features: [],
    fixes: [
      {
        pt: 'O botão de enviar não pula mais para a esquerda quando você começa a digitar.',
        en: 'The send button no longer jumps to the left when you start typing.',
      },
      {
        pt: 'Na barra embaixo do campo, o modelo e o modo viraram texto com um ícone pequeno, sem os botões grandes.',
        en: 'In the bar below the field, the model and the mode are now text with a small icon instead of big buttons.',
      },
      {
        pt: 'A barra embaixo do campo mostra o modelo de verdade da sessão (o mesmo do cartão de detalhes), e não "Modelo" nem uma versão antiga.',
        en: 'The bar below the field shows the session\'s real model (the same as the details card), not "Model" or an older version.',
      },
    ],
  },
  '2.168.0': {
    features: [
      {
        pt: 'Fluxos automáticos (experimental): trabalho sem commit há mais de 30 minutos gera um aviso na tarefa e segura a passagem de liderança; todo pedido seu vira um item aberto até ser ligado a uma tarefa, e o líder é lembrado se esquecer.',
        en: 'Automatic flows (experimental): work left uncommitted for over 30 minutes raises a notice on the task and holds the leader hand-off; every request of yours becomes an open item until it is linked to a task, and the leader is reminded if it forgets.',
      },
    ],
    fixes: [
      {
        pt: 'O tipo de uma sessão aberta por um líder (líder ou ajudante) não se perde mais quando várias sessões abrem ao mesmo tempo, e as sessões ajudantes continuam ligadas ao líder quando ele é reaberto.',
        en: 'The type of a session opened by a leader (leader or worker) is no longer lost when several sessions open at once, and worker sessions stay linked to their leader when it is reopened.',
      },
    ],
  },
  '2.167.0': {
    features: [
      {
        pt: 'O campo de mensagem ganhou uma barra embaixo: o modelo (clique para trocar modelo e esforço), o modo da sessão, o contexto, o contador de caracteres e o histórico. O texto da conversa não aparece mais abaixo do campo.',
        en: 'The message field has a bar below it: the model (click to change model and effort), the session mode, the context, the character count and the history. Conversation text no longer shows below the field.',
      },
    ],
    fixes: [
      {
        pt: 'A janela "Continuar em outra conta" não fica mais escondida atrás da barra lateral; o chat da Nay continua por cima.',
        en: 'The "Continue on another account" window no longer hides behind the sidebar; the Nay chat stays on top.',
      },
      {
        pt: 'O painel de informações da sessão (o "i" no topo) também ganhou o vidro.',
        en: 'The session info panel (the "i" at the top) gets the glass too.',
      },
    ],
  },
  '2.166.0': {
    features: [
      {
        pt: 'A lista de sessões carrega muito mais leve no VS Code e nas ferramentas dos assistentes (MCP), que ainda pediam a versão completa.',
        en: 'The session list loads much lighter in VS Code and in the assistants\' tools (MCP), which still asked for the full version.',
      },
    ],
    fixes: [],
  },
  '2.165.3': {
    features: [
      {
        pt: 'As instruções que cada sessão recebe agora seguem o estado: no modo ausente somem os "pergunte antes", workers não recebem blocos de líder, e um teste impede que duas regras se contradigam.',
        en: 'The instructions each session receives now follow the state: in away mode the "ask first" lines go away, workers get no leader blocks, and a test keeps two rules from contradicting each other.',
      },
      {
        pt: 'A passagem de liderança chega ao sucessor como aviso do sistema, curta e com as ordens vigentes do dono no topo.',
        en: 'A leader hand-off reaches the successor as a system notice, short and with the owner\'s standing orders on top.',
      },
    ],
    fixes: [
      {
        pt: 'O vidro ficou visível também no tema claro e um pouco mais transparente no escuro; o chat flutuante da Nay continua sólido.',
        en: 'Glass is now visible in the light theme too and a little more see-through in the dark one; the Nay floating chat stays solid.',
      },
      {
        pt: 'Passagens de bastão, relays entre sessões e instruções carregadas pelo Codex aparecem como avisos do sistema, e não mais como mensagens suas.',
        en: 'Leader hand-offs, relays between sessions and Codex-loaded instructions now appear as system notices instead of looking like messages you wrote.',
      },
      {
        pt: 'O rodapé da lista ficou mais limpo, sem o botão Ajustes repetido.',
        en: 'The list footer is cleaner, without the repeated Settings button.',
      },
    ],
  },
  '2.165.2': {
    features: [],
    fixes: [
      {
        pt: 'Atualização do motor.',
        en: 'Engine update.',
      },
    ],
  },
  '2.165.1': {
    features: [],
    fixes: [
      {
        pt: 'O vidro voltou ao visual fosco original e só aparece em menus, dropdowns, gavetas laterais e no campo de mensagem; cabeçalhos, cards e campos voltam ao sólido.',
        en: 'Glass is back to the original frosted look and only on menus, dropdowns, side drawers and the message box.',
      },
    ],
  },
  '2.165.0': {
    features: [
      {
        pt: 'Motores podem agir na sessão em que um painel foi aberto (engine-api 1.17).',
        en: 'Engines can act on the session a panel was opened from (engine-api 1.17).',
      },
    ],
    fixes: [],
  },
  '2.164.1': {
    features: [],
    fixes: [
      {
        pt: 'Quando a conexão de um assistente cai, a sessão só avisa a falha depois que o processo dele parou de verdade.',
        en: "When an assistant's connection drops, the session reports the failure only after its process has really stopped.",
      },
    ],
  },
  '2.164.0': {
    features: [
      {
        pt: 'Fluxos (experimental): ligue a opção experimental para conferir uma sessão ou fazer uma limpeza de teste com passos claros, sem apagar nada.',
        en: 'Flows (experimental): turn on the experimental option to check a session or preview cleanup with clear steps, without deleting anything.',
      },
    ],
    fixes: [
      {
        pt: 'Atualização do motor.',
        en: 'Engine update.',
      },
    ],
  },
  '2.163.2': {
    features: [],
    fixes: [
      {
        pt: 'Atualização do motor.',
        en: 'Engine update.',
      },
    ],
  },
  '2.163.1': {
    features: [],
    fixes: [
      {
        pt: 'Sessões que rodam com o login de outra conta agora mostram quanto do contexto já usaram.',
        en: "Sessions running on another account's sign-in now show their context usage.",
      },
    ],
  },
  '2.163.0': {
    features: [
      {
        pt: 'Motores podem adicionar os próprios botões e painéis ao app (engine-api 1.15).',
        en: 'Engines can add their own buttons and panels to the app (engine-api 1.15).',
      },
    ],
    fixes: [],
  },
  '2.162.0': {
    features: [
      {
        pt: 'Vidro: menus, popovers, janelas, avisos, o sino, o painel da Nay, as barras fixas e o campo de mensagem ganham um vidro fosco que deixa ver, desfocado, o que passa por trás.',
        en: 'Glass: menus, popovers, dialogs, toasts, the bell, the Nay panel, the sticky bars and the message box get a frosted glass that shows what passes behind them, blurred.',
      },
      {
        pt: 'Campos de texto e os cards de sessões, tarefas e contas ganham um acabamento acrílico leve, sem pesar no celular.',
        en: 'Text fields and the session, task and account cards get a light acrylic finish that stays light on phones.',
      },
      {
        pt: 'Dá para ligar e desligar em Configurações → Preferências → Exibição → "Vidro (experimental)"; vale para cada aparelho.',
        en: 'Turn it on or off in Settings → Preferences → Display → "Glass (experimental)"; the choice is per device.',
      },
    ],
    fixes: [],
  },
  '2.161.9': {
    features: [],
    fixes: [
      {
        pt: 'Mensagens que outra sessão ou um subagente manda para a sua conversa não aparecem mais como se fossem suas: elas saem marcadas como aviso, e só o que você digitou vira mensagem sua.',
        en: 'Messages another session or a sub-agent sends into your conversation no longer show up as if you wrote them: they are marked as notices, and only what you typed becomes your message.',
      },
    ],
  },
  '2.161.8': {
    features: [],
    fixes: [
      {
        pt: 'O quadro "Uso dos planos" abre centrado logo acima do próprio botão, sem sair da tela, com a setinha apontando para ele.',
        en: 'The "Plan usage" panel opens centred right above its own button, inside the screen, with its arrow pointing at it.',
      },
    ],
  },
  '2.161.7': {
    features: [],
    fixes: [
      {
        pt: '"Adicionar conta" agora oferece todo assistente instalado no computador, mesmo um que você ainda nunca usou pelo agentistics — no Mac, o Codex instalado pelo Homebrew passa a aparecer.',
        en: '"Add account" now offers every assistant installed on the computer, even one you have never used through agentistics — on a Mac, a Codex installed with Homebrew now shows up.',
      },
      {
        pt: 'Quando um assistente não pode ser conectado, a tela diz o motivo e oferece "Procurar de novo", em vez de simplesmente não mostrar a opção.',
        en: 'When an assistant cannot be signed in, the screen says why and offers "Look again", instead of just not showing the option.',
      },
    ],
  },
  '2.161.6': {
    features: [],
    fixes: [
      {
        pt: 'O plano de uma conta nova é gravado ao clicar em Salvar, mesmo quando ele veio preenchido sozinho e você não mexeu em nada.',
        en: 'A new account\'s plan is saved when you click Save, even when it was filled in for you and you changed nothing.',
      },
      {
        pt: 'Uma conta com o plano detectado mas ainda não confirmado mostra "Detectado: … · confirme" e um botão "Confirmar plano", em vez de "Sem plano".',
        en: 'An account whose plan was detected but not yet confirmed shows "Detected: … · confirm" and a "Confirm plan" button, instead of "No plan".',
      },
    ],
  },
  '2.161.5': {
    features: [],
    fixes: [
      {
        pt: 'No Mac, o agentistics agora confere o login do Claude no mesmo lugar onde ele foi feito, então a conta aparece depois de "Login successful".',
        en: 'On a Mac, agentistics now checks the Claude sign-in in the same place it was made, so the account shows up after "Login successful".',
      },
      {
        pt: 'Se o Claude entrar e o agentistics ainda não conseguir ler o login, a janela diz exatamente isso (e não mais "não foi salvo") e oferece "Verificar de novo", que confere outra vez sem pedir um novo código.',
        en: 'If Claude signs in and agentistics still cannot read the sign-in, the dialog says exactly that (no longer "not saved") and offers "Verify again", which checks once more without asking for a new code.',
      },
    ],
  },
  '2.161.4': {
    features: [],
    fixes: [
      {
        pt: 'Cada sessão é contada na mesma conta em todas as telas e cálculos de uso, mesmo quando ela foi aberta sem escolher uma conta.',
        en: 'Each session is counted against the same account on every usage screen and calculation, even when it was started without choosing an account.',
      },
      {
        pt: 'O cálculo de quantas sessões ainda cabem em cada plano agora conta também as sessões sem conta definida, usando o gasto médio do assistente, em vez de prometer vagas que não existem.',
        en: 'The count of how many more sessions fit in each plan now includes sessions with no account set, using the assistant\'s average burn, instead of promising room that is not there.',
      },
      {
        pt: 'Pedir para trocar uma sessão para a conta em que ela já está não abre mais uma troca desnecessária.',
        en: 'Asking to switch a session to the account it is already on no longer starts a needless switch.',
      },
    ],
  },
  '2.161.3': {
    features: [],
    fixes: [
      {
        pt: 'Ao adicionar uma conta do Claude, o código certo não é mais recusado como "código inválido" quando o login demora alguns segundos para confirmar.',
        en: 'When adding a Claude account, the right code is no longer refused as "invalid code" when the sign-in takes a few seconds to confirm.',
      },
      {
        pt: 'O campo do código fica oculto enquanto você cola (com um botão de olho para ver) e o navegador não oferece mais salvá-lo como senha.',
        en: 'The code field stays hidden while you paste (with an eye button to show it) and the browser no longer offers to save it as a password.',
      },
      {
        pt: '"Entrar" no aviso "Claude Code instalado, sem login" e "Entrar agora" depois de instalar abrem a janela de adicionar conta, em vez de uma sessão vazia que fechava na hora.',
        en: '"Sign in" on the "Claude Code installed, not signed in" notice and "Sign in now" after installing open the add-account dialog, instead of an empty session that closed at once.',
      },
    ],
  },
  '2.161.2': {
    features: [],
    fixes: [
      {
        pt: 'Ao adicionar uma conta, o código colado é enviado de verdade ao assistente; se ele recusar, a janela mostra na hora o que ele respondeu, com "Tentar de novo", em vez de ficar esperando para sempre.',
        en: 'When adding an account, the pasted code really reaches the assistant; if it refuses it, the dialog shows right away what it answered, with "Try again", instead of waiting forever.',
      },
      {
        pt: 'No macOS, se o login terminou mas a conta não apareceu, a janela explica o motivo: o macOS não deixou o agentistics ler o login (Acesso às Chaves → Permitir sempre) ou o login não foi salvo.',
        en: 'On macOS, when the sign-in finished but no account appeared, the dialog says why: macOS did not let agentistics read the sign-in (Keychain Access → Always Allow) or the sign-in was not saved.',
      },
      {
        pt: 'Um assistente instalado sem login não aparece mais como se fosse uma conta com plano: vira o aviso "Claude Code instalado, sem login", com Entrar e um × para esconder.',
        en: 'An assistant installed without a sign-in no longer looks like an account with a plan: it becomes the notice "Claude Code installed, not signed in", with Sign in and an × to hide it.',
      },
    ],
  },
  '2.161.1': {
    features: [],
    fixes: [
      {
        pt: 'Uma tentativa de login que expirou ou se perdeu não mostra mais "Esta conta já não existe": aparece "O login expirou" com "Tentar de novo", que começa um login novo.',
        en: 'A sign-in attempt that expired or got lost no longer shows "This account no longer exists": it says "The sign-in expired" with "Try again", which starts a new sign-in.',
      },
      {
        pt: 'A janela de adicionar conta ficou mais clara: três passos numerados, botões "Abrir página de login" e "Copiar link" no lugar do link enorme, e Cancelar discreto.',
        en: 'The add-account dialog is clearer: three numbered steps, "Open sign-in page" and "Copy link" buttons instead of the huge link, and a quiet Cancel.',
      },
    ],
  },
  '2.161.0': {
    features: [
      {
        pt: 'No fim da instalação pelo terminal, o instalador pergunta se você quer iniciar o agentistics agora e se ele deve iniciar sozinho quando o computador ligar (sim é o padrão nas duas), já com as configurações recomendadas.',
        en: 'At the end of the terminal install, the installer asks whether to start agentistics now and whether it should start by itself when the computer starts (yes is the default for both), already with the recommended settings.',
      },
    ],
    fixes: [
      {
        pt: 'Adicionar uma conta do Claude Code não fica mais "Esperando você entrar..." para sempre depois de colar o código: a conta aparece com o e-mail ou um erro claro aparece na tela.',
        en: 'Adding a Claude Code account no longer stays on "Waiting for you to sign in..." forever after pasting the code: the account shows up with its email, or a clear error appears.',
      },
      {
        pt: 'O campo do código de login não é mais tratado como senha pelo navegador, e Enter envia o código.',
        en: 'The browser no longer treats the login code field as a password, and Enter submits the code.',
      },
      {
        pt: 'Sem login no assistente, a tela de contas mostra "Não conectado" em vez de uma conta que não existe.',
        en: 'With no sign-in on the assistant, the accounts screen shows "Not connected" instead of an account that does not exist.',
      },
    ],
  },
  '2.160.3': {
    features: [
      {
        pt: 'Várias contas agora vem ligado: numa instalação nova já dá para entrar em outra conta de um assistente pela tela de contas.',
        en: 'Multiple accounts is now on by default: a fresh install can sign in to another account of an assistant from the accounts screen.',
      },
    ],
    fixes: [
      {
        pt: 'A instalação pelo terminal funciona com sh, bash, zsh ou fish e já coloca o agentop no caminho do seu terminal (no Mac, no .zshrc), sem passo manual.',
        en: 'The terminal install works with sh, bash, zsh or fish and puts agentop on your terminal’s path by itself (on a Mac, in .zshrc), with no manual step.',
      },
      {
        pt: 'Todo plano cadastrado pode ser removido pelo lápis da conta, inclusive um que começa depois ou um "Não sei agora"; planos de contas que saíram da lista aparecem para remover.',
        en: 'Every registered plan can be removed from the account’s pencil, including one that starts later or a "Not sure yet" one; plans of accounts that left the list show up so you can remove them.',
      },
      {
        pt: 'A aba Cobrança saiu das Configurações: o plano de cada conta fica no lápis da linha, em Uso → Contas.',
        en: 'The Billing tab left Settings: each account’s plan is on its row’s pencil in Usage → Accounts.',
      },
      {
        pt: 'Testes isolados não derrubam mais o navegador de testes por causa de um caminho temporário longo demais.',
        en: 'Isolated test runs no longer crash the test browser because of a temporary path that was too long.',
      },
    ],
  },
  '2.160.2': {
    features: [],
    fixes: [
      {
        pt: 'Clicar em "Sessões" no menu volta a abrir a lista de sessões, em vez de levar para a página de Uso.',
        en: 'Clicking "Sessions" in the menu opens the sessions list again instead of taking you to the Usage page.',
      },
      {
        pt: 'As sessões de exemplo do modo demonstração não mostram mais os caminhos reais das suas pastas.',
        en: 'The sample sessions in demo mode no longer show the real paths of your folders.',
      },
    ],
  },
  '2.160.1': {
    features: [],
    fixes: [
      {
        pt: 'Uma sessão reiniciada em outra conta agora mostra a mesma conta em todo lugar: o círculo de informações do campo de mensagem, a janela de troca de conta e os limites deixaram de apontar contas diferentes.',
        en: 'A session restarted on another account now shows the same account everywhere: the message box info chip, the switch-account dialog and the limits no longer point at different accounts.',
      },
    ],
  },
  '2.160.0': {
    features: [
      {
        pt: 'Depois de instalar um assistente, a própria janela de instalação oferece "Entrar agora" quando ainda falta entrar na conta dele, sem precisar ir até Configurações.',
        en: 'After installing an assistant, the install dialog itself offers "Sign in now" when you still need to sign in to it, without going to Settings.',
      },
    ],
    fixes: [],
  },
  '2.159.5': {
    features: [],
    fixes: [
      {
        pt: 'O menu da lista de abas de sessão ficou mais estreito e ganhou um fundo de vidro fosco, na mesma cor de antes.',
        en: 'The session tabs list menu is narrower and now has a frosted-glass background in the same colour as before.',
      },
      {
        pt: 'Clicar de novo no botão da lista de abas com o menu aberto agora fecha o menu, em vez de abri-lo outra vez.',
        en: 'Clicking the tabs list button again while its menu is open now closes the menu instead of reopening it.',
      },
    ],
  },
  '2.159.4': {
    features: [],
    fixes: [
      {
        pt: 'Instalar o Claude Code (e os outros assistentes) pelo agentistics não falha mais no meio do download no macOS: a conexão não cai mais quando o instalador fica um tempo sem escrever nada.',
        en: 'Installing Claude Code (and the other assistants) from agentistics no longer fails mid-download on macOS: the connection no longer drops while the installer is quiet.',
      },
      {
        pt: 'Quando uma instalação falha, a janela mostra o motivo real (por exemplo, o erro do instalador) em vez de sempre pedir para verificar a internet.',
        en: 'When an install fails, the dialog shows the real reason (for example, the installer error) instead of always asking you to check your internet.',
      },
    ],
  },
  '2.159.3': {
    features: [],
    fixes: [
      {
        pt: 'No celular, o botão flutuante do Nay não cobre mais o fim do eixo dos gráficos na página Uso.',
        en: 'On phones, the floating Nay button no longer covers the end of the chart axes on the Usage page.',
      },
      {
        pt: 'Ao abrir Sessões direto, a lista mostra "Lendo as sessões…" até a primeira resposta chegar, em vez de dizer por alguns segundos que não há sessões.',
        en: 'Opening Sessions directly now shows "Reading this machine’s sessions…" until the first answer arrives, instead of briefly claiming there are no sessions.',
      },
      {
        pt: 'Na tabela do Agentask, removido um pontinho perdido na primeira coluna.',
        en: 'In the Agentask table, removed a stray dot in the first column.',
      },
    ],
  },
  '2.159.2': {
    features: [],
    fixes: [
      {
        pt: 'No celular, as atualizações ao vivo travam menos o toque: o painel recalcula as métricas em segundo plano e deixa de tentar guardar uma cópia local grande demais a cada mudança.',
        en: 'On phones, live updates block taps less: the dashboard recomputes metrics in the background and stops trying to save a local copy that is too big on every change.',
      },
      {
        pt: 'No celular, o card de Tokens ficou compacto, os ícones dos cards não ficam mais sob o botão flutuante do Nay e o conteúdo não aparece mais pelo recorte da barra inferior ao lado do botão central.',
        en: 'On phones, the Tokens card is compact, card icons are no longer under the floating Nay button, and content no longer shows through the bottom bar cut-out beside the centre button.',
      },
    ],
  },
  '2.159.1': {
    features: [
      {
        pt: 'No celular, o botão redondo do centro agora é um ícone de chat e abre Sessões; dentro de Sessões ele mostra o ícone da área de onde você veio e leva de volta à página que estava aberta.',
        en: 'On phones, the round centre button is now a chat icon that opens Sessions; inside Sessions it shows the icon of the area you came from and takes you back to the page you had open.',
      },
    ],
    fixes: [
      {
        pt: 'Os cards de Métricas ficaram compactos no celular: título e ícones na mesma linha, valor logo abaixo e legenda em até duas linhas.',
        en: 'Metrics cards are compact on phones: title and icons on one line, the value right below and the caption on up to two lines.',
      },
    ],
  },
  '2.159.0': {
    features: [
      {
        pt: 'Uso agora tem uma única tela, com limites separados por conta, cores distintas, comparação por harness e mensagens por dia da semana e hora. Os momentos de maior consumo mostram quanto foi usado e em quanto tempo.',
        en: 'Usage now has one screen, with limits separated by account, distinct colors, harness comparisons and messages by weekday and hour. The busiest moments show how much was used and how long it took.',
      },
      {
        pt: 'O menu de ícones inclui Ajustes e abre sobre a página ao passar o ponteiro, sem deslocar o conteúdo.',
        en: 'The icon menu includes Settings and opens over the page on hover, without shifting the content.',
      },
      {
        pt: 'Uso lista suas contas em linhas compactas: nome, harness e plano, os dois círculos de uso (5 h e semana), a chave de uso por agentes e um lápis para editar.',
        en: 'Usage lists your accounts as compact rows: name, harness and plan, the two usage rings (5 h and week), the agent-use switch and a pencil to edit.',
      },
      {
        pt: 'O lápis abre a edição daquela conta: apelido, plano, preço, datas, planos anteriores, uso por agentes e o paralelo recomendado.',
        en: 'The pencil opens that account’s editor: nickname, plan, price, dates, earlier plans, agent use and the recommended parallel count.',
      },
      {
        pt: 'Cobrança agora fica em Uso. Ajustes → Cobrança e "Ajustar limites" levam para a lista de contas; as páginas Planejar e Limites saíram.',
        en: 'Billing now lives in Usage. Settings → Billing and "Adjust limits" take you to the accounts list; the Plan and Limits pages are gone.',
      },
    ],
    fixes: [
      {
        pt: 'Menu do celular bem mais rápido: trocar de área pela barra de baixo e abrir o menu "Mais" não trava mais a tela.',
        en: 'Much faster phone menu: switching areas from the bottom bar and opening "More" no longer freezes the screen.',
      },
      {
        pt: 'Gráficos de uso têm cores mais fáceis de distinguir e linhas sem oscilações de leituras conflitantes. Contas sem histórico usam um marcador cinza.',
        en: 'Usage charts have easier-to-distinguish colors and lines without oscillations from conflicting readings. Accounts without history use a grey marker.',
      },
      {
        pt: 'No celular, a chave Agentes responde ao toque em toda a área do botão. O menu de áreas também abre ao navegar pelo teclado.',
        en: 'On phones, the Agents switch responds across its full button area. The area menu also opens during keyboard navigation.',
      },
      {
        pt: 'O gráfico semanal identifica os dias, o uso por hora tem um título e as datas de Métricas seguem o idioma escolhido.',
        en: 'The weekly chart identifies the days, hourly usage has a title and Metrics dates follow the chosen language.',
      },
    ],
  },
  '2.158.0': {
    features: [
      {
        pt: 'Uso abre direto nos gráficos: limites ao longo do tempo, horários de uso e picos, com filtro para ver tudo sobreposto, um harness ou uma conta.',
        en: 'Usage opens straight on the charts: limits over time, hours of use and peaks, with a filter for everything overlaid, one harness or one account.',
      },
      {
        pt: 'Menu numa barra só: ao abrir, a própria barra de ícones cresce com os nomes. Métricas vem primeiro, Sessões em segundo, e clicar em Sessões abre os gráficos de uso.',
        en: 'One menu bar: opening it grows the icon bar itself into labels. Metrics comes first, Sessions second, and clicking Sessions opens the usage charts.',
      },
      {
        pt: 'Cada conta no Uso dos planos tem uma chave "Uso por agentes" para liberar ou bloquear o uso por agentes.',
        en: 'Each account in plan usage has an "Agent use" switch to allow or block use by agents.',
      },
      {
        pt: '"Nova pasta" virou "Novo grupo" e abre as opções logo abaixo do botão.',
        en: '"New folder" is now "New group" and opens its options right below the button.',
      },
    ],
    fixes: [
      {
        pt: 'Encerrar sessão: o aviso "Encerrando…" sai sozinho; se a sessão não parar em 15 segundos, ele diz o que aconteceu e oferece "Tentar de novo".',
        en: 'Ending a session: the "Ending…" notice leaves by itself; if the session has not stopped after 15 seconds it says so and offers "Try again".',
      },
      {
        pt: 'Ao reabrir uma sessão de outra conta, o chat volta a mostrar o histórico.',
        en: 'Reopened sessions on another account show their conversation history again.',
      },
      {
        pt: 'Abas das sessões: a aba ativa se funde ao cabeçalho e o botão da lista de abas fica alinhado aos nomes.',
        en: 'Session tabs: the active tab merges into the header and the open-tabs button lines up with the tab names.',
      },
      {
        pt: 'Celular: o botão do centro abre Sessões, o contador fica acima da pílula e o indicador segue a curva.',
        en: 'Phone: the centre button opens Sessions, the count sits above the pill and the indicator follows its curve.',
      },
      {
        pt: 'O ícone de worker aparece só como ícone, em ciano, alinhado à primeira linha do nome.',
        en: 'The worker icon shows as an icon only, in cyan, aligned with the first line of the name.',
      },
    ],
  },
  '2.157.0': {
    features: [
      {
        pt: 'Na troca de líder, o novo líder pode encerrar o anterior sozinho: ele sai quando termina o que estava fazendo.',
        en: 'On a leader hand-off, the new leader can retire the previous one by itself: it closes once it finishes what it was doing.',
      },
    ],
    fixes: [],
  },
  '2.156.0': {
    features: [
      {
        pt: 'Uso: o Antigravity agora mostra sua cota da semana, separada para modelos Gemini e para Claude/GPT.',
        en: 'Usage: Antigravity now shows its weekly quota, split between Gemini models and Claude/GPT.',
      },
    ],
    fixes: [
      {
        pt: 'Em Cobrança, cada conta aparece uma vez só; duas contas do mesmo assistente ganham número (#1, #2) e as barras ficam alinhadas.',
        en: 'In Billing each account shows once; two accounts of the same assistant get a number (#1, #2) and the bars line up.',
      },
    ],
  },
  '2.155.0': {
    features: [
      {
        pt: 'O app agora protege o computador: com pouca memória livre, sessões novas e tarefas pesadas esperam, e o sino avisa o que está usando mais memória.',
        en: 'The app now protects the computer: with little free memory, new sessions and heavy jobs wait, and the bell says what is using the most memory.',
      },
    ],
    fixes: [],
  },
  '2.154.0': {
    features: [
      {
        pt: 'Antigravity: a conta logada agora é reconhecida pelo nome.',
        en: 'Antigravity: the signed-in account is now recognised by name.',
      },
    ],
    fixes: [
      {
        pt: 'O app avisa quando o modelo padrão escolhido para o Antigravity saiu da lista dele.',
        en: 'The app warns when the default model picked for Antigravity is no longer in its list.',
      },
      {
        pt: 'Os limites de uso de cada conta não se misturam mais quando um líder roda em outra conta.',
        en: 'Each account\'s usage limits no longer mix when a leader runs on another account.',
      },
      {
        pt: 'O uso de contexto das sessões do Gemini aparece certo no anel e no aviso de passagem.',
        en: 'Gemini sessions show their context use correctly in the ring and the hand-off hint.',
      },
      {
        pt: 'Reabrir uma sessão que caiu não mostra mais um erro técnico: se algo falhar, o app explica em uma frase.',
        en: 'Reopening a session that fell no longer shows a technical error: if something fails, the app says why in one sentence.',
      },
    ],
  },
  '2.153.0': {
    features: [
      {
        pt: 'Na lista de sessões, o worker ganhou um ícone azul de chave e chave de fenda cruzadas, e o papel automático um ícone discreto.',
        en: 'In the sessions list, a worker now has a blue crossed wrench-and-screwdriver icon, and the automatic role a quiet one.',
      },
    ],
    fixes: [
      {
        pt: 'A janela de trocar de conta ficou mais larga: explicação à esquerda, contas à direita, e o topo não é mais cortado.',
        en: 'The switch-account dialog is wider: explanation on the left, accounts on the right, and its top is no longer cut off.',
      },
      {
        pt: 'Uma sessão do chat cujo processo cai agora volta sozinha no modo novo (a mesma conversa), em vez de ir parar no terminal.',
        en: 'A chat session whose process dies now comes back on its own in the new mode (same conversation) instead of ending up in the terminal.',
      },
      {
        pt: 'Sessões que já tinham caído no terminal podem voltar ao modo novo sem perder a conversa.',
        en: 'Sessions that already fell to the terminal can return to the new mode without losing the conversation.',
      },
      {
        pt: 'O chat de uma sessão que trocou de conta continua atualizando (antes ele parava na hora da troca).',
        en: 'The chat of a session that switched accounts keeps updating (it used to stop at the switch).',
      },
      {
        pt: 'Uma cópia de teste do app não encerra mais as sessões reais.',
        en: 'A test copy of the app no longer ends the real sessions.',
      },
      {
        pt: 'Antigravity: a resposta volta a aparecer depois de interromper uma sessão com várias filhas.',
        en: 'Antigravity: the reply shows again after interrupting a session with several children.',
      },
      {
        pt: 'Antigravity: a pergunta "confia nesta pasta?" e outros pedidos de permissão fora do turno agora aparecem como cartão no chat.',
        en: 'Antigravity: the "trust this folder?" prompt and other permission prompts outside a turn now show up as a card in the chat.',
      },
      {
        pt: 'Em "Finalizadas hoje", a mesma sessão não aparece mais duas vezes.',
        en: 'In "Finished today", the same session no longer appears twice.',
      },
      {
        pt: 'A barra de baixo no celular agora tem três peças: dois grupos de botões e o Início num círculo maior no meio, com as pontas curvas em volta dele.',
        en: 'The bottom bar on the phone now has three pieces: two button groups and a bigger round Home button in the middle, with curved ends around it.',
      },
      {
        pt: 'A aba selecionada ganha um destaque grande atrás do ícone e do nome, e o Início acende o próprio círculo.',
        en: 'The selected tab gets a large highlight behind its icon and name, and Home lights up its own circle.',
      },
      {
        pt: 'Tocar em Início sempre volta para a lista de sessões, mesmo vindo do "Resumo da frota".',
        en: 'Tapping Home always returns to the sessions list, even from the "Fleet summary".',
      },
    ],
  },
  '2.152.0': {
    features: [
      {
        pt: 'No celular, a barra de baixo tem cinco abas com Sessões no meio; arraste o dedo para trocar e, em Sessões, o botão vira Início.',
        en: 'On the phone, the bottom bar has five tabs with Sessions in the middle; drag your finger to switch, and on Sessions the button becomes Home.',
      },
      {
        pt: 'Liderança agora fica dentro de Sessões.',
        en: 'Leadership now lives inside Sessions.',
      },
      {
        pt: 'O app atualiza os dados sozinho: saíram a chave "Ao vivo" e o botão "Atualizar". "Atualizar app" só aparece quando há versão nova.',
        en: 'The app refreshes its data on its own: the "Live" switch and the "Refresh" button are gone. "Update app" only shows when a new version exists.',
      },
      {
        pt: 'O Histórico de Uso guarda 14 dias e não some quando o app reinicia; o uso real vira uma linha contínua, fácil de ler no celular.',
        en: 'Usage History keeps 14 days and survives restarts; real usage is a continuous line, easy to read on the phone.',
      },
    ],
    fixes: [
      {
        pt: 'O sino agora avisa sempre que uma sessão é encerrada, e não avisa quando ela só muda de conta ou de assistente.',
        en: 'The bell now always tells you when a session is closed, and stays quiet when it just moves to another account or assistant.',
      },
      {
        pt: 'No Cofre, o que você copia volta a ser apagado da área de transferência depois de 30 segundos.',
        en: 'In the Vault, what you copy is cleared from the clipboard again after 30 seconds.',
      },
      {
        pt: 'No celular, o menu que sobe abre compacto, sem itens repetidos.',
        en: 'On the phone, the menu sheet opens compact, with no repeated items.',
      },
    ],
  },
  '2.151.2': {
    features: [],
    fixes: [
      {
        pt: 'O texto técnico de imagem lida não aparece mais como mensagem sua no chat.',
        en: 'The technical note of a viewed image no longer shows as your message in the chat.',
      },
      {
        pt: 'No chat, as ferramentas que falharam aparecem marcadas também nas sessões do modo novo.',
        en: 'In the chat, tools that failed are now marked in new-mode sessions too.',
      },
    ],
  },
  '2.151.1': {
    features: [
      {
        pt: 'A área Uso ganhou o selo BETA, como o Agentask: as contas foram conferidas, mas a página ainda está mudando.',
        en: 'The Usage area now carries a BETA tag, like Agentask: its math was checked, but the page is still changing.',
      },
    ],
    fixes: [
      {
        pt: 'Plano acima de 100% mostra "Acima do limite" em vez de "restam −5%".',
        en: 'A plan over 100% shows "Over limit" instead of "−5% left".',
      },
      {
        pt: 'Sem ritmo medido, a página diz que ainda não mediu em vez de recomendar 0 de 1 sessão.',
        en: 'With no measured pace, the page says it has not measured yet instead of recommending 0 of 1 session.',
      },
      {
        pt: 'A previsão "acaba ~" não anda mais sozinha entre uma leitura e outra.',
        en: 'The "runs out ~" forecast no longer drifts on its own between readings.',
      },
      {
        pt: 'Cada conta aparece pelo nome, nunca por um código interno.',
        en: 'Every account shows by its name, never by an internal code.',
      },
      {
        pt: 'Planos só apertados (não pausados) voltam a receber sessões, e o aviso não diz mais "todos em pausa".',
        en: 'Plans that are only tight (not paused) get sessions again, and the notice no longer says "all on hold".',
      },
    ],
  },
  '2.151.0': {
    features: [
      {
        pt: 'Nova barra lateral por áreas: Sessões, Agentask, Liderança, Uso, Métricas, Repositórios, Cofre e Ajustes, com busca de páginas (Ctrl K).',
        en: 'A new sidebar by areas: Sessions, Agentask, Leadership, Usage, Metrics, Repositories, Vault and Settings, with page search (Ctrl K).',
      },
      {
        pt: 'Em Sessões, uma coluna de ícones das áreas fica ao lado da lista; o seletor Painel/Sessões saiu.',
        en: 'In Sessions, a column of area icons sits beside the list; the Dashboard/Sessions switch is gone.',
      },
      {
        pt: 'Página Uso: o ritmo de cada plano agora, o plano de sessões até a renovação, os limites e o histórico.',
        en: 'Usage page: each plan\'s pace right now, a session plan until renewal, the limits and the history.',
      },
      {
        pt: 'Página Liderança: líderes, check-ins, passagens e modo ausente num só lugar.',
        en: 'Leadership page: leaders, check-ins, hand-offs and away mode in one place.',
      },
      {
        pt: 'No celular, um botão "onde estou" embaixo abre o menu de áreas.',
        en: 'On a phone, a "where am I" button at the bottom opens the areas menu.',
      },
      {
        pt: 'O cartão "Limites de uso", com a troca de conta da sessão, agora também aparece no painel lateral (aba Métricas) no computador.',
        en: 'The "Usage limits" card, with the session’s account switch, now also appears in the side panel (Metrics tab) on desktop.',
      },
    ],
    fixes: [
      {
        pt: 'Sessões do Antigravity no modo novo continuam depois que o app reinicia.',
        en: 'Antigravity sessions in the new mode carry on after the app restarts.',
      },
      {
        pt: 'Quando chegam muitas notificações de uma vez, elas viram um único resumo, e quem estava fora vê só "N novidades enquanto você estava fora".',
        en: 'When many notifications arrive at once they become a single summary, and coming back shows just "N updates while you were away".',
      },
      {
        pt: 'O título e os botões do topo da sessão não passam mais por cima da linha que separa as abas.',
        en: 'The session title and top buttons no longer cross the line under the tabs.',
      },
      {
        pt: 'Ao encerrar uma sessão, a tela mostra "Encerrando…" até ela sair da lista, também na linha da lista lateral.',
        en: 'Ending a session shows "Ending…" until it leaves the list, on the aside row too.',
      },
      {
        pt: 'O grupo de comandos que ainda está rodando agora pode ser recolhido e continua recolhido.',
        en: 'A running group of commands can now be collapsed and stays collapsed.',
      },
      {
        pt: 'O comando /rename concluído aparece como aviso de sessão renomeada, em vez de uma mensagem com seu avatar.',
        en: 'A completed /rename command appears as a session renamed notice instead of a message with your avatar.',
      },
      {
        pt: 'Ao trocar de conta, os nomes das contas e dos planos ("Claude Pro", "Claude Max 5x") são os mesmos do Uso dos planos.',
        en: 'When switching accounts, account and plan names ("Claude Pro", "Claude Max 5x") now match the Plan usage list.',
      },
      {
        pt: 'No celular, os botões Confirmar e Cancelar da troca de conta ficam sempre visíveis, mesmo com muitas contas.',
        en: 'On a phone, the Confirm and Cancel buttons of the account switch always stay visible, even with many accounts.',
      },
      {
        pt: 'Quando a troca de conta falha, a mensagem mostra só o motivo, sem o texto técnico do final.',
        en: 'When an account switch fails, the message shows only the reason, without the technical text at the end.',
      },
      {
        pt: 'Se a troca de conta falhar e a sessão não voltar na conta de antes, o aviso diz que ela foi encerrada e traz o botão Reabrir.',
        en: 'If an account switch fails and the session does not come back on its previous account, the notice says it was ended and offers a Reopen button.',
      },
      {
        pt: 'Ao levar uma conversa para outro assistente, o resumo não confunde mais o aviso de limite com o estado da conversa.',
        en: 'Moving a conversation to another assistant no longer mistakes a usage-limit notice for the conversation’s state in the summary.',
      },
    ],
  },
  '2.150.0': {
    features: [
      {
        pt: 'Troque a conta da sessão aberta pelo Uso dos planos, com o nome da sessão e da conta à vista.',
        en: 'Switch the open session’s account from Plan usage, with the session and account names in view.',
      },
    ],
    fixes: [
      {
        pt: 'Comandos locais, como /rename, deixam de aparecer como não lidos quando a sessão termina de executá-los.',
        en: 'Local commands such as /rename stop appearing as unread once the session finishes handling them.',
      },
      {
        pt: 'A lista "Caíram" mostra só quedas das últimas 24 horas (as antigas ficam em Encerradas, prontas para reabrir), e sessões já encerradas não oferecem mais "Encerrar sessão".',
        en: 'The "Fell" list only shows falls from the last 24 hours (older ones stay in Ended, ready to reopen), and sessions that already ended no longer offer "End session".',
      },
      {
        pt: 'Quando um líder passa o bastão, o aviso vira "Passagem em andamento", com uma barra mostrando quanto falta para o sucessor assumir e encerrar o líder antigo.',
        en: 'When a leader hands off, the warning becomes "Handoff in progress", with a bar showing how long until the successor takes over and closes the old leader.',
      },
    ],
  },
  '2.149.0': {
    features: [
      {
        pt: 'O indicador de líder no cabeçalho virou uma coroa num círculo com os tokens ao lado, mudando de cor conforme a conversa enche.',
        en: 'The leader indicator in the header is now a crown in a circle with the token count beside it, changing colour as the conversation fills up.',
      },
    ],
    fixes: [],
  },
  '2.148.2': {
    features: [],
    fixes: [
      {
        pt: 'Sessões novas não são mais recusadas por falta de memória quando há memória livre de sobra.',
        en: 'New sessions are no longer refused for memory while plenty is free.',
      },
    ],
  },
  '2.148.1': {
    features: [],
    fixes: [
      {
        pt: 'A limpeza de disco mostra o tamanho real de cada pasta e quanto dá para liberar — antes aparecia 0 B em tudo.',
        en: 'Disk cleanup shows each folder\'s real size and how much can be freed — it used to show 0 B everywhere.',
      },
      {
        pt: 'Os comandos de terminal não mostram mais avisos "refused to follow".',
        en: 'Terminal commands no longer print "refused to follow" warnings.',
      },
    ],
  },
  '2.148.0': {
    features: [
      {
        pt: 'Troque a conta de uma sessão direto pelo cartão "Limites de uso", vendo os limites de cada conta antes de escolher.',
        en: 'Switch a session\'s account right from the "Usage limits" card, seeing every account\'s limits before you pick.',
      },
    ],
    fixes: [
      {
        pt: 'Os ajudantes em segundo plano passam sozinhos para a versão nova depois de uma atualização — o aviso de "programa antigo" não aparece mais.',
        en: 'Background helpers move to the new version by themselves after an update — no more "old binary" notice.',
      },
      {
        pt: 'Testes num ambiente descartável não entram mais em laço infinito quando o bun vem do Volta.',
        en: 'Test runs in a throwaway no longer loop forever when bun comes from Volta.',
      },
    ],
  },
  '2.147.1': {
    features: [],
    fixes: [
      {
        pt: 'O fim de uma atualização não engasga mais nem mostra "Não foi possível falar com o agentistics": enquanto a versão nova lê o seu histórico, a tela de carregamento fica e explica o motivo.',
        en: 'The end of an update no longer stutters or shows "Can\'t reach agentistics": while the new version reads your history, the loading screen stays and says why.',
      },
    ],
  },
  '2.147.0': {
    features: [
      {
        pt: '"Trocar conta" agora deixa escolher a conta e o assistente. Na mesma ferramenta a conversa continua igual; em outro assistente a sessão continua na mesma pasta e tarefa, com um resumo do que foi feito.',
        en: '"Switch account" now lets you pick the account and the assistant. With the same tool the conversation carries on as is; with another assistant the session continues in the same folder and task, with a summary of what was done.',
      },
    ],
    fixes: [],
  },
  '2.146.0': {
    features: [
      {
        pt: '"Sem perguntas" aparece em vermelho no seletor de modo das sessões, com um aviso do risco; os nomes dos modos agora estão em português.',
        en: '"No questions" shows in red in the session mode selector, with a risk warning; mode names now follow your language.',
      },
    ],
    fixes: [
      {
        pt: 'Na visão "só líderes", o cartão de cada líder não mostra mais a seta de abrir a equipe, e tocar no nome abre a sessão do líder.',
        en: 'In the "leaders only" view, each leader card no longer shows the arrow to open its team, and tapping the name opens the leader’s session.',
      },
    ],
  },
  '2.145.2': {
    features: [],
    fixes: [
      {
        pt: 'Ligar o modo ausente avisa todas as sessões quase na hora; uma sessão que não responde não atrasa mais as outras.',
        en: 'Turning on away mode tells every session almost at once; a session that does not answer no longer delays the others.',
      },
      {
        pt: 'Uma sessão externa cuja conversa ou pasta foi apagada pode ser encerrada ou tirada da lista pelo menu dela ("Encerrar" e "Remover da lista").',
        en: 'An external session whose conversation or folder was deleted can be ended or taken off the list from its menu ("End" and "Remove from list").',
      },
    ],
  },
  '2.145.1': {
    features: [],
    fixes: [
      {
        pt: 'O app parado gasta menos processador: a lista de sessões não é mais regravada a cada poucos segundos.',
        en: 'The idle app uses less CPU: the session list is no longer rewritten every few seconds.',
      },
      {
        pt: 'Um repositório que mudou de dono continua valendo para as tarefas que já apontavam para ele: o mesmo nome sob outro dono conta como o mesmo repositório.',
        en: 'A repository that changed owner still counts for the tasks that pointed to it: the same name under another owner is the same repository.',
      },
      {
        pt: '"agentop session list" e "agentop session kill" não imprimem mais avisos internos no meio da resposta.',
        en: '"agentop session list" and "agentop session kill" no longer print internal warnings in the middle of their output.',
      },
    ],
  },
  '2.145.0': {
    features: [
      {
        pt: 'Trocar a conta de uma sessão no meio dela: quando a conta bate o limite, um aviso acima da caixa de mensagem oferece continuar em outra conta, e "Trocar conta" fica no menu da sessão a qualquer momento. A conversa continua a mesma.',
        en: 'Switch a session’s account mid-session: when the account hits its limit, a notice above the message box offers to continue on another account, and "Switch account" is in the session menu at any time. The conversation stays the same.',
      },
    ],
    fixes: [],
  },
  '2.144.1': {
    features: [],
    fixes: [
      {
        pt: 'Reabrir uma sessão encerrada, ou escrever nela, não cria mais uma segunda linha da mesma conversa na lista.',
        en: 'Reopening an ended session, or writing to it, no longer creates a second row for the same conversation in the list.',
      },
      {
        pt: 'Abrir uma sessão na mesma pasta que outra já usa explica o motivo e sugere uma worktree, e um arquivo de preferências corrompido não impede mais o app de abrir.',
        en: 'Starting a session in a folder another live session already uses explains why and suggests a worktree, and a corrupt preferences file no longer stops the app from starting.',
      },
    ],
  },
  '2.144.0': {
    features: [],
    fixes: [
      {
        pt: 'O aviso de que o cofre vai se trancar agora é falado pela Nay, num cartão opaco que não cobre o botão nem o chat dela.',
        en: 'The vault auto-lock warning is now spoken by Nay, in an opaque card that covers neither her button nor her chat.',
      },
      {
        pt: '"Manter aberto" no cofre pede o Windows Hello no computador e a biometria no celular, nunca o código do autenticador.',
        en: '"Keep open" on the vault asks for Windows Hello on the computer and biometrics on the phone, never the authenticator code.',
      },
      {
        pt: 'O painel de passagem preenche "Janela 5 h" e "Semana" com o consumo da conta da própria sessão, inclusive com várias contas Claude, com uma casa decimal e o motivo dito uma vez quando faltam dados.',
        en: 'The hand-off panel fills "5 h window" and "Week" from the session’s own account, including multiple Claude accounts, with one decimal and the reason said once when data is missing.',
      },
      {
        pt: 'Resumos de ferramentas no chat mostram um ícone do que foi feito (>_ para comandos, a logo do MCP) e ficam alinhados aos avisos do sistema.',
        en: 'Chat tool summaries show an icon for what was done (>_ for commands, the MCP’s logo) and align with system notices.',
      },
      {
        pt: 'Perguntas de múltipla escolha de uma sessão aparecem no cartão do chat como a pergunta, e "Enviar resposta" manda todas as opções marcadas e o texto digitado.',
        en: 'A session’s multiple-choice questions show in the chat card as the question, and "Send answer" sends every ticked option plus the typed text.',
      },
      {
        pt: 'O pedido de "confiar nesta pasta" pode ser respondido pelo app.',
        en: 'The "trust this folder" prompt can be answered from the app.',
      },
      {
        pt: 'Um comando local, como /rename, não deixa mais a sessão presa em "trabalhando".',
        en: 'A local command such as /rename no longer leaves the session stuck on "working".',
      },
    ],
  },
  '2.143.1': {
    features: [],
    fixes: [
      {
        pt: 'Mensagens entre sessões chegam de verdade, uma vez só, também às sessões abertas em segundo plano e depois de reiniciar o servidor.',
        en: 'Messages between sessions really arrive, exactly once, also to background sessions and after a server restart.',
      },
      {
        pt: 'Dormindo mostra só sessões fixadas que terminaram. O aviso de sessões que caíram pode ser dispensado, as linhas ficam juntas e os números dos botões ficam centralizados.',
        en: 'Sleeping shows only pinned sessions that ended. The fallen-session notice can be dismissed, its rows stay together, and button counts are centered.',
      },
      {
        pt: 'Ao passar a liderança, fica um só líder com a equipe inteira (antiga e nova); o líder anterior é encerrado quando fica ocioso.',
        en: 'A leader hand-off leaves one leader with the whole team (old and new); the previous leader is closed once it goes idle.',
      },
      {
        pt: 'Um líder aberto por outro líder fica no topo com os demais líderes, nunca dentro da equipe de outro.',
        en: 'A leader started by another leader stays at the top with the other leaders, never inside another team.',
      },
      {
        pt: 'Novas ações no menu da sessão: "Tirar da equipe" e "Mover para a equipe de…".',
        en: 'New session menu actions: "Take out of the team" and "Move to a leader\'s team…".',
      },
      {
        pt: 'Sessões em "Sem líder" mostram o papel de cada uma e o projeto quando for diferente do resto.',
        en: 'Sessions under "No leader" show each one\'s role, and the project when it differs from the rest.',
      },
    ],
  },
  '2.143.0': {
    features: [
      {
        pt: 'Novo painel de sessões em três abas: Ativas, Grupos e Encerradas.',
        en: 'New sessions panel in three tabs: Active, Groups and Ended.',
      },
      {
        pt: 'Em Ativas, cada líder aparece com a equipe dele embaixo; dá para dobrar a equipe, e ela abre sozinha quando alguém dela espera por você.',
        en: 'In Active, each leader shows its team underneath; a team can be folded, and it unfolds by itself when one of its sessions is waiting for you.',
      },
      {
        pt: 'Sessões que caíram aparecem discretamente no rodapé, com Ver e Reabrir, e completas na aba Encerradas.',
        en: 'Sessions that fell show discreetly at the bottom, with See and Reopen, and in full in the Ended tab.',
      },
      {
        pt: 'O painel recolhido mostra as mesmas abas, líderes, equipes e pastas em ícones.',
        en: 'The collapsed panel shows the same tabs, leaders, teams and folders as icons.',
      },
      {
        pt: 'Filtros, ordem e as outras ações da lista ficam no menu ⋮ ao lado da busca.',
        en: 'Filters, order and the list’s other actions live in the ⋮ menu next to search.',
      },
    ],
    fixes: [
      {
        pt: 'Líderes voltam a abrir sessões em outro projeto; a sessão fica na tarefa do líder, com um aviso.',
        en: 'Leaders can start sessions in another project again; the session stays on the leader’s task, with a notice.',
      },
      {
        pt: 'Avisos do sistema no chat começam alinhados à esquerda, com a linha só depois do texto.',
        en: 'System notices in the chat start at the left edge, with the line only after the text.',
      },
    ],
  },
  '2.142.1': {
    features: [],
    fixes: [
      {
        pt: 'Sessões de uma segunda conta mostram o próprio chat e os próprios limites, inclusive depois de terminar.',
        en: 'Sessions on a second account show their own chat and their own limits, even after they end.',
      },
      {
        pt: 'Sessões abertas em segundo plano — pelo app, por um líder, numa passagem de líder ou ao reabrir — voltam a usar o chat completo em vez do terminal.',
        en: 'Sessions opened in the background — from the app, by a leader, in a leader hand-off or on reopen — use the full chat again instead of the terminal.',
      },
      {
        pt: 'Sessões abertas por um líder herdam o fluxo de trabalho dele também fora dos projetos já configurados.',
        en: 'Sessions a leader opens inherit its workflow outside already set-up projects too.',
      },
      {
        pt: 'Quando a pasta de dados não pode ser gravada, abrir ou reabrir uma sessão explica isso numa frase, sem travar.',
        en: 'When the data folder cannot be written, opening or reopening a session says so in one sentence instead of failing silently.',
      },
    ],
  },
  '2.142.0': {
    features: [
      {
        pt: 'Nova limpeza de disco: a varredura mostra o progresso, pode seguir em segundo plano pelo sino e termina numa lista com filtros, tamanhos e o que dá para liberar.',
        en: 'New disk cleanup: the scan shows its progress, can keep going in the background from the bell, and ends in a list with filters, sizes and what can be freed.',
      },
      {
        pt: 'Sessões líderes mostram um medidor da conversa no topo e, na hora certa, um aviso com o painel "continuar ou passar o líder", com custos lado a lado.',
        en: 'Leader sessions show a conversation meter at the top and, when it is time, a notice with the "continue or hand off" panel, costs side by side.',
      },
      {
        pt: 'Em Configurações › Sessões dá para escolher quando avisar sobre a passagem de líder.',
        en: 'Settings › Sessions lets you choose when to be told about a leader hand-off.',
      },
    ],
    fixes: [],
  },
  '2.141.0': {
    features: [
      {
        pt: '"Adicionar conta" agora mostra o link de login com os botões Abrir e Copiar, sem abrir terminal nem navegador sozinho.',
        en: '"Add account" now shows the sign-in link with Open and Copy buttons, without opening a terminal or a browser by itself.',
      },
      {
        pt: 'No Claude e no Gemini, você cola o código que a página mostrar; no Codex, Copilot e Kimi, o código aparece grande e a janela fecha sozinha quando você termina de entrar.',
        en: 'For Claude and Gemini you paste the code the page shows; for Codex, Copilot and Kimi the code is shown large and the window closes by itself once you finish signing in.',
      },
    ],
    fixes: [
      {
        pt: 'Sessões que terminaram normalmente não aparecem mais como "caíram" depois que o app reinicia.',
        en: 'Sessions that ended normally no longer show up as "fell" after the app restarts.',
      },
      {
        pt: 'Código errado no login mostra um aviso e um link novo, e Cancelar fecha a janela na hora.',
        en: 'A wrong sign-in code shows a notice and a fresh link, and Cancel closes the window at once.',
      },
    ],
  },
  '2.140.12': {
    features: [
      {
        pt: 'Sessões fixadas que foram encerradas descansam em "Dormindo", no menu das abas e na lista lateral, prontas para reabrir.',
        en: 'Pinned sessions that ended rest under "Sleeping", in the tabs menu and the sidebar, ready to reopen.',
      },
      {
        pt: 'Pastas sem nenhuma sessão ativa vão para "Encerradas" no fim do grupo e voltam sozinhas quando algo começa nelas.',
        en: 'Folders with no active session move to "Ended" at the end of their group and come back as soon as something starts in them.',
      },
    ],
    fixes: [
      {
        pt: 'As conversas fixadas continuam visíveis com “Só ativas”. Avisos longos ficam em “Detalhes”, e a primeira abertura após atualizar explica a leitura do histórico enquanto tenta novamente.',
        en: 'Pinned conversations stay visible with “Active only”. Long notices have a “Details” disclosure, and the first start after updating explains history loading while retrying.',
      },
      {
        pt: 'A sequência e o recorde de dias usam o mesmo dia local: atividade entre 21h e meia-noite não pula mais para o dia seguinte.',
        en: 'The day streak and the record use the same local day: late-evening activity no longer jumps to the next day.',
      },
      {
        pt: 'As abas das sessões viraram pílulas, com o menu das abas em primeiro lugar à esquerda.',
        en: 'Session tabs are now pills, with the tabs menu first on the left.',
      },
      {
        pt: 'O check-in da liderança fica em uma coluna, com tudo em sequência e sem textos cortados.',
        en: 'The leadership check-in is one column, everything in order and no cut-off text.',
      },
      {
        pt: 'No sino, o botão liga/desliga não some mais ao rolar, e o botão de reabrir sessões que caíram cabe numa linha.',
        en: 'In the bell, the on/off switch no longer scrolls away, and the reopen button for sessions that fell fits on one line.',
      },
    ],
  },
  '2.140.11': {
    features: [],
    fixes: [
      {
        pt: 'Com um histórico grande, o app continua respondendo enquanto lê o histórico na primeira abertura depois de uma atualização.',
        en: 'With a large history, the app keeps answering while it reads the history on the first start after an update.',
      },
    ],
  },
  '2.140.10': {
    features: [
      {
        pt: 'Configurações → Cobrança tem um botão "Adicionar conta" em cada assistente: ele abre o login de uma segunda conta.',
        en: 'Settings → Billing has an "Add account" button for each assistant: it opens the sign-in for a second account.',
      },
    ],
    fixes: [
      {
        pt: 'Reabrir ou assumir uma sessão não trava mais o app por alguns segundos quando o Claude Code demora a responder.',
        en: 'Reopening or taking over a session no longer freezes the app for a few seconds when Claude Code is slow to answer.',
      },
    ],
  },
  '2.140.9': {
    features: [],
    fixes: [
      {
        pt: 'Configurações → Cobrança mostra uma linha por conta e um só lugar para editar o plano; contas repetidas sumiram.',
        en: 'Settings → Billing shows one row per account and a single place to edit the plan; repeated accounts are gone.',
      },
      {
        pt: 'Valores aparecem com os centavos (R$ 110,50), a lista de planos mostra só os do assistente certo e a data inicial já vem certa.',
        en: "Prices keep their cents (R$ 110.50), the plan list shows only that assistant's plans and the start date comes pre-filled correctly.",
      },
      {
        pt: 'A janela do check-in da liderança abre sozinha, em duas colunas, sem informações repetidas e também no celular.',
        en: 'The leadership check-in window opens on its own, in two columns, without repeated details, on phones too.',
      },
      {
        pt: 'O modo Ausente virou um botão quadrado com uma lua laranja, igual aos outros botões do cabeçalho.',
        en: 'Away mode is now a square button with an orange moon, matching the other header buttons.',
      },
    ],
  },
  '2.140.8': {
    features: [],
    fixes: [
      {
        pt: 'O Codex aparece uma vez só em "Uso dos planos": a conta conectada é reconhecida sozinha e mantém o apelido e o plano.',
        en: 'Codex shows once in "Plan usage": the signed-in account is recognised on its own and keeps its nickname and plan.',
      },
      {
        pt: 'Abrir uma sessão do Codex ou de outro assistente não falha mais quando o login padrão ainda não foi identificado.',
        en: 'Opening a Codex or other assistant session no longer fails while the default login is still unidentified.',
      },
      {
        pt: 'Sessões abertas em segundo plano ficam na pasta escolhida, em vez de aparecerem soltas na lateral.',
        en: 'Sessions opened in the background stay in the chosen folder instead of showing loose in the sidebar.',
      },
      {
        pt: 'A passagem de líder conclui mesmo em conversas longas ou quando o líder anterior já foi encerrado.',
        en: 'A leader hand-off completes even in long conversations or when the previous leader has already ended.',
      },
    ],
  },
  '2.140.7': {
    features: [],
    fixes: [
      {
        pt: 'Buscar sessões não derruba mais a página, e a busca volta a achar sessões pelo nome antigo e pela primeira mensagem.',
        en: 'Searching sessions no longer breaks the page, and search finds sessions by their former name and first message again.',
      },
      {
        pt: 'Sessões encerradas aparecem no histórico com o nome que tinham, não com um resumo automático.',
        en: 'Ended sessions show in the history under the name they had, not an automatic summary.',
      },
      {
        pt: '"Só líderes" mostra apenas os líderes ativos, numa lista simples, e o número acompanha a busca e os filtros.',
        en: '"Leaders only" shows just the active leaders in a plain list, and the count follows search and filters.',
      },
      {
        pt: 'Um worker recém-aberto não toca mais aviso quando "Silenciar workers" está ligado.',
        en: 'A freshly opened worker no longer rings when "Mute active workers" is on.',
      },
      {
        pt: 'Mensagens enviadas pelo agentistics ou por outra sessão nunca aparecem como se fossem suas, inclusive as repassadas na passagem de líder.',
        en: 'Messages sent by agentistics or by another session never show as yours, including those forwarded in a leader hand-off.',
      },
      {
        pt: 'Avisos com seta no chat, como "tarefa em segundo plano respondeu", abrem o que mencionam.',
        en: 'Chat notes with an arrow, like "background task replied", open what they mention.',
      },
      {
        pt: 'A animação de atualização ficou mais leve e não engasga no final.',
        en: 'The update animation is lighter and no longer stutters at the end.',
      },
      {
        pt: 'Abrir uma sessão encerrada não quebra mais a página.',
        en: 'Opening an ended session no longer breaks the page.',
      },
      {
        pt: 'Esc fecha o menu de visualização da lista; sessões encerradas oferecem Reabrir em vez de Parar e dizem por que não dá para reabrir quando for o caso.',
        en: 'Esc closes the list view menu; ended sessions offer Reopen instead of Stop and say why when they cannot be reopened.',
      },
      {
        pt: 'Pastas ocultas abrem e fecham como as outras seções da lateral.',
        en: 'Hidden folders open and close like the other sidebar sections.',
      },
      {
        pt: 'Arquivos temporários de início de sessão não ficam mais no disco.',
        en: 'Temporary session start files no longer stay on disk.',
      },
      {
        pt: 'A tela de novidades volta a aparecer depois de atualizar.',
        en: 'The what\'s-new screen shows again after an update.',
      },
      {
        pt: 'Na passagem de líder, a nova sessão leva também as sessões silenciadas, o modelo, o esforço e a nota da anterior, e você fica sabendo quando a passagem não aconteceu.',
        en: 'A leader hand-off now also carries the muted sessions, model, effort and note to the new session, and tells you when the hand-off did not happen.',
      },
      {
        pt: 'Quando uma sessão entrega, o chat mostra "Tarefa entregue" com o nome dela; ao abrir, o texto aparece formatado. Avisos assim não oferecem mais "Enviar agora".',
        en: 'When a session hands back, the chat says "Task handed back" with its name; open it to read the text formatted. Such notices no longer offer "Send now".',
      },
      {
        pt: 'Os check-ins dos líderes passam a ser escritos em linguagem simples.',
        en: 'Leader check-ins are now written in plain language.',
      },
      {
        pt: 'Os presets de sessão foram removidos.',
        en: 'Session presets were removed.',
      },
    ],
  },
  '2.140.6': {
    features: [],
    fixes: [
      {
        pt: 'O chat mostra melhor o que a sessão está fazendo: ferramentas, subagentes e alterações em arquivos.',
        en: 'The chat shows better what a session is doing: tools, subagents and file changes.',
      },
    ],
  },
  '2.140.5': {
    features: [
      {
        pt: 'Você pode cadastrar mais de uma conta por assistente.',
        en: 'You can add more than one account per assistant.',
      },
    ],
    fixes: [],
  },
  '2.140.4': {
    features: [],
    fixes: [
      {
        pt: 'Uma sessão nunca mais mostra a conversa de outra sessão.',
        en: 'A session never shows another session\'s conversation again.',
      },
    ],
  },
  '2.140.3': {
    features: [],
    fixes: [
      {
        pt: 'O aviso de papel da sessão aparece como uma linha de sistema, não como mensagem sua.',
        en: 'The session role notice shows as a system row, not as a message from you.',
      },
      {
        pt: 'O cofre bloqueado deixou de consultar o servidor sem parar.',
        en: 'A locked vault no longer keeps polling the server.',
      },
      {
        pt: 'Pastas ocultas ficam no topo da lista e sessões encerradas ocupam menos espaço.',
        en: 'Hidden folders sit at the top of the list and ended sessions take less room.',
      },
    ],
  },
  '2.140.2': {
    features: [],
    fixes: [
      {
        pt: 'A passagem de líder não falha mais quando o resumo para o sucessor é longo.',
        en: 'A leader hand-off no longer fails when the summary for the successor is long.',
      },
    ],
  },
  '2.140.1': {
    features: [
      {
        pt: 'No assistente de nova sessão dá para criar um projeto novo na hora.',
        en: 'The new-session wizard can create a brand-new project on the spot.',
      },
    ],
    fixes: [],
  },
  '2.140.0': {
    features: [
      {
        pt: 'A passagem de líder pela linha de comando leva ao sucessor o título, a pasta, o fixado, o check-in, o papel e o modo ausente.',
        en: 'A leader hand-off from the command line gives the successor its title, folder, pin, check-in, role and away mode.',
      },
    ],
    fixes: [],
  },
  '2.139.0': {
    features: [
      {
        pt: 'O novo chat das sessões vem ativado por padrão nos assistentes compatíveis.',
        en: 'The new session chat is on by default for supported assistants.',
      },
    ],
    fixes: [],
  },
  '2.138.2': {
    features: [],
    fixes: [
      {
        pt: 'O botão de modo ausente ficou mais claro e Esc fecha a camada aberta por cima, uma de cada vez.',
        en: 'The away toggle looks clearer and Esc closes the top overlay, one at a time.',
      },
      {
        pt: 'Linhas de sistema no chat ficaram mais discretas.',
        en: 'System lines in the chat are quieter.',
      },
    ],
  },
  '2.138.1': {
    features: [],
    fixes: [
      {
        pt: 'Mensagens entre sessões aparecem como eventos do sistema, não como se fossem suas.',
        en: 'Messages between sessions show as system events, not as if you had written them.',
      },
    ],
  },
  '2.138.0': {
    features: [
      {
        pt: 'O início de uma sessão agora segue um fluxo numerado.',
        en: 'Starting a session now follows a numbered flow.',
      },
      {
        pt: 'A contagem de sessões em modo ausente atualiza ao vivo.',
        en: 'The away-session count updates live.',
      },
    ],
    fixes: [],
  },
  '2.137.1': {
    features: [],
    fixes: [
      {
        pt: 'Sessões encerradas deixam de aparecer como ativas na lateral.',
        en: 'Ended sessions no longer linger as active in the side list.',
      },
    ],
  },
  '2.137.0': {
    features: [
      {
        pt: 'A passagem de líder entre sessões ficou mais confiável, e uma sessão não fica pela metade se algo falhar ao abrir.',
        en: 'Leader hand-off between sessions is more reliable, and a session is never left half-open when something fails at start.',
      },
    ],
    fixes: [],
  },
  '2.136.1': {
    features: [],
    fixes: [
      {
        pt: 'Avisos do sistema no chat (entregas, bloqueios, modo ausente) aparecem como uma linha compacta com o nome da sessão; clique para ver o texto.',
        en: 'System notices in the chat (handbacks, blocks, away mode) show as one compact line with the session name; click to read the text.',
      },
      {
        pt: 'O modo ausente ligado e desligado agora são avisos diferentes.',
        en: 'Away mode turning on and off now read as different notices.',
      },
      {
        pt: 'No sino de notificações, os botões de ação ficam numa linha própria, abaixo da mensagem.',
        en: 'In the notification bell, action buttons sit on their own row below the message.',
      },
    ],
  },
  '2.136.0': {
    features: [
      {
        pt: 'Os limites de plano não oferecem mais vagas num assistente que não consegue abrir sessões nesta máquina.',
        en: 'Plan limits no longer offer slots on an assistant that cannot start sessions on this machine.',
      },
    ],
    fixes: [],
  },
  '2.135.1': {
    features: [],
    fixes: [
      {
        pt: 'Os limites do plano do Claude voltaram a atualizar em sessões no terminal (antes ficavam parados em 0%); uma leitura antiga agora aparece como desatualizada.',
        en: 'Claude plan limits update again for terminal sessions (they were stuck at 0%); an old reading now shows as out of date.',
      },
    ],
  },
  '2.133.0': {
    features: [
      {
        pt: 'O painel de informações da sessão mostra quem definiu o papel dela (líder ou worker).',
        en: 'The session info panel shows who set its role (leader or worker).',
      },
      {
        pt: 'Os limites de plano mostram as vagas livres por assistente; um plano em pausa não oferece vagas até o reset.',
        en: 'Plan limits show free slots per assistant; a plan on hold offers none until its reset.',
      },
    ],
    fixes: [
      {
        pt: 'Menos uso de CPU com o app parado e listas de sessões mais leves.',
        en: 'Less CPU use while idle and lighter session lists.',
      },
      {
        pt: 'Uma mensagem enviada no meio de uma resposta não fica mais presa como pendente.',
        en: 'A message sent in the middle of a reply no longer stays stuck as pending.',
      },
      {
        pt: 'O nome e o papel de uma sessão se mantêm ao abrir, reabrir ou criar em lote.',
        en: 'A session keeps its name and role when opened, reopened or created in a batch.',
      },
    ],
  },
  '2.131.0': {
    features: [
      {
        pt: 'Nova tela de sessão no celular: o título aparece inteiro, um ícone abre o painel lateral, que desliza da esquerda e fecha com um gesto para o lado.',
        en: 'New session screen on phones: the full title shows, one icon opens the side panel, which slides in from the left and closes with a swipe.',
      },
    ],
    fixes: [],
  },
  '2.130.0': {
    features: [
      {
        pt: 'Sessões abertas fora do agentistics agora mostram o estado certo, lido do histórico da própria conversa.',
        en: 'Sessions opened elsewhere (outside agentistics) now show the right state, read from the conversation transcript.',
      },
      {
        pt: 'Novas sessões com o papel "Automático" já começam como workers.',
        en: 'New sessions whose role is "Automatic" now start as workers.',
      },
      {
        pt: 'O histórico das sessões do Gemini e do Kimi é lido de forma incremental: mais rápido e com menos uso de CPU.',
        en: 'Gemini and Kimi session history is now read incrementally: faster and lighter on CPU.',
      },
    ],
    fixes: [],
  },
  '2.129.1': {
    features: [],
    fixes: [
      {
        pt: 'No Agentask, clicar numa sessão mencionada com # abre a sessão.',
        en: 'In Agentask, clicking a session mentioned with # opens that session.',
      },
      {
        pt: 'Um comentário mencionado com ^ abre mesmo quando está em outra vista da tarefa.',
        en: 'A comment mentioned with ^ opens even when it is in another view of the task.',
      },
      {
        pt: 'O aviso de comentário não encontrado aparece no idioma da interface.',
        en: 'The "comment not found" notice shows in the interface language.',
      },
    ],
  },
  '2.129.0': {
    features: [
      {
        pt: 'A lista de sessões abre muito mais rápido: só as sessões ativas vêm na primeira carga, e as fechadas aparecem quando você abre a lista delas.',
        en: 'The session list opens much faster: only active sessions come in the first load, and closed ones appear when you open their list.',
      },
      {
        pt: 'Cada sessão lembra se é líder ou worker ao ser reaberta, em qualquer assistente, e recebe esse aviso só uma vez.',
        en: 'Each session remembers whether it is a leader or a worker when reopened, in every assistant, and gets that note only once.',
      },
      {
        pt: 'Uma sessão aberta como líder pelo terminal já ganha o prefixo de líder no título.',
        en: 'A session opened as a leader from the terminal gets the leader prefix in its title right away.',
      },
    ],
    fixes: [],
  },
  '2.128.0': {
    features: [
      {
        pt: 'Mensagens enviadas a uma sessão e pedidos de aprovação ou perguntas pendentes continuam lá depois que o servidor reinicia, e podem ser respondidos normalmente.',
        en: 'Messages sent to a session and pending approval requests or questions are still there after the server restarts, and can be answered as usual.',
      },
      {
        pt: 'Enviar uma mensagem para várias sessões não reabre mais uma sessão fechada sem perguntar antes.',
        en: 'Sending a message to several sessions no longer reopens a closed session without asking first.',
      },
    ],
    fixes: [
      {
        pt: 'Quando um assistente troca de conta, o chat avisa se aquele assistente ainda não acompanha a troca, em vez de parecer travado.',
        en: 'When an assistant switches accounts, the chat says so if that assistant does not follow the switch yet, instead of looking frozen.',
      },
      {
        pt: 'Sessões nativas: se não for possível conferir a saída de uma ferramenta em busca de segredos, ela fica retida em vez de aparecer.',
        en: 'Native sessions: if a tool\'s output cannot be checked for secrets, it is withheld instead of shown.',
      },
    ],
  },
  '2.127.0': {
    features: [
      {
        pt: 'Ao abrir um tópico no Agentask você já pode escrever a primeira mensagem, mencionando sessões com # e comentários com ^.',
        en: 'When you open a topic in Agentask you can now write its first message, mentioning sessions with # and comments with ^.',
      },
    ],
    fixes: [
      {
        pt: 'Cofre mais seguro: só um gesto seu mantém o cofre aberto. Agentes e serviços que usam segredos não adiam mais a tranca automática.',
        en: 'Safer vault: only your own actions keep the vault open. Agents and services using secrets no longer postpone the auto-lock.',
      },
      {
        pt: 'Abrir um tópico não cria mais tópicos repetidos, e os botões Abrir/Cancelar não ficam escondidos no celular.',
        en: 'Opening a topic no longer creates duplicates, and the Open/Cancel buttons are no longer hidden on the phone.',
      },
    ],
  },
  '2.126.0': {
    features: [
      {
        pt: 'Novo botão "Uso" no rodapé da barra lateral: passe o mouse para ver os limites de todos os seus planos (sessão de 5 h e semana) e clique para abrir a aba Limites da Nay.',
        en: 'New "Usage" button at the bottom of the sidebar: hover to see the limits of all your plans (5-hour session and week) and click to open Nay\'s Limits tab.',
      },
      {
        pt: 'O bloco "Plano" do composer mostra anéis com o uso do plano da sessão, e a aba Limites da Nay mostra cada janela em uma linha, com quando renova.',
        en: 'The composer\'s "Plan" block shows rings with the session plan\'s usage, and Nay\'s Limits tab shows each window on its own row with when it renews.',
      },
      {
        pt: 'Assistentes que coordenam outras sessões leem os limites dos planos (agentistics_plan_limits) e recebem uma recomendação de qual assistente usar e quantas sessões manter rodando.',
        en: 'Assistants that coordinate other sessions read the plan limits (agentistics_plan_limits) and get a recommendation of which assistant to use and how many sessions to keep running.',
      },
      {
        pt: 'Sessões líderes recebem um aviso quando o contexto cresce, sugerindo passar o bastão para uma sessão nova.',
        en: 'Leader sessions get a notice when their context grows, suggesting a hand-off to a fresh session.',
      },
    ],
    fixes: [
      {
        pt: 'Trocar o tipo da sessão (Líder/Worker) no painel ⓘ agora abre as opções dentro do próprio painel, sem cobrir as outras informações.',
        en: 'Changing the session type (Leader/Worker) in the ⓘ panel now opens the options inside the panel, without covering the other details.',
      },
      {
        pt: 'A limpeza pela interface agora mostra cada item mantido com o motivo, e os itens mantidos não voltam marcados.',
        en: 'Cleanup from the app now lists each kept item with its reason, and kept items no longer come back selected.',
      },
      {
        pt: 'O selo de Líder/Worker é o mesmo na lista e no painel ⓘ, e a linha da sessão continua legível com o sino silenciado.',
        en: 'The Leader/Worker badge is the same in the list and in the ⓘ panel, and the session row stays readable with a muted bell.',
      },
      {
        pt: 'Voltar o tamanho do texto para 100% devolve o comportamento normal da página.',
        en: 'Setting the text size back to 100% restores the page\'s normal behaviour.',
      },
      {
        pt: 'Quando a importação do histórico falha, o app consulta o estado com menos frequência.',
        en: 'When the history import fails, the app checks its state less often.',
      },
    ],
  },
  '2.125.0': {
    features: [
      {
        pt: 'Limpeza pela interface: o aviso de espaço para liberar ganhou o botão "Ver o que dá para limpar", que lista o que pode sair (worktrees concluídas e dependências paradas), pede confirmação, roda em segundo plano e mostra quanto foi liberado. Nada em andamento é tocado e as branches ficam.',
        en: 'Cleanup from the app: the free-space notice now has a "See what can be cleaned" button that lists what can go (finished worktrees and idle dependencies), asks for confirmation, runs in the background and shows how much was freed. Nothing in progress is touched and branches stay.',
      },
    ],
    fixes: [],
  },
  '2.124.0': {
    features: [
      {
        pt: 'Tipo da sessão: marque uma sessão como Líder ou Worker (na Nova sessão, no ⓘ ou no menu da linha) e, se quiser, silencie os workers que estão rodando — só líderes e sessões sem tipo avisam.',
        en: 'Session type: mark a session as Leader or Worker (in New session, the ⓘ or the row menu) and, if you like, mute running workers — only leaders and untyped sessions notify.',
      },
      {
        pt: 'O tamanho do texto nas Configurações agora aumenta ou diminui o app inteiro, sem quebrar a tela; no celular há um limite para caber.',
        en: 'The text size in Settings now scales the whole app without breaking the layout; on the phone it stops where it still fits.',
      },
      {
        pt: 'Conversa da tarefa: resolver um tópico mostra que deu certo e o leva para "Resolvidos"; se falhar, aparece o erro com "Tentar de novo"; o campo de comentário fica sempre visível.',
        en: 'Task conversation: resolving a topic confirms it and moves it to "Resolved"; a failure shows the error with "Try again"; the comment field is always visible.',
      },
      {
        pt: 'Os avisos de carregamento (dados chegando, git lento, importação do histórico) agora são notificações no sininho que se atualizam sozinhas, em vez de linhas cinzas no topo.',
        en: 'Loading notices (data arriving, slow git, history import) are now bell notifications that update by themselves, instead of grey lines at the top.',
      },
    ],
    fixes: [
      {
        pt: 'O botão de idioma mostra o idioma atual, e a primeira abertura segue o idioma do navegador.',
        en: 'The language button shows the current language, and the first launch follows the browser language.',
      },
      {
        pt: 'A limpeza de worktrees ficou mais rápida em repositórios com muitas worktrees.',
        en: 'Worktree cleanup is faster in repositories with many worktrees.',
      },
    ],
  },
  '2.123.0': {
    features: [
      {
        pt: 'Quando sai uma versão nova, aparece um selo "atualizar" ao lado do número da versão; clicar abre a atualização.',
        en: 'When a new version is out, an "update" badge shows next to the version number; clicking it opens the update.',
      },
      {
        pt: 'Se a importação do histórico falhar, um botão "Tentar importar de novo" refaz a importação, sem precisar de comando.',
        en: 'If the history import fails, a "Retry the import" button runs it again, no command needed.',
      },
      {
        pt: 'As sessões conhecem melhor o agentistics: o briefing de início explica o quadro, as tarefas e as passagens de bastão, e cada harness recebe as instruções do agentistics, atualizadas a cada versão.',
        en: 'Sessions know agentistics better: the start briefing explains the board, tasks and hand-offs, and each harness gets the agentistics instructions, refreshed on every version.',
      },
    ],
    fixes: [
      {
        pt: 'Cofre: o modal rápido usa a mesma moldura dos outros diálogos, alinhado no computador e em tela cheia no celular.',
        en: 'Vault: the quick modal uses the same frame as the other dialogs, aligned on desktop and full-screen on the phone.',
      },
    ],
  },
  '2.122.1': {
    features: [],
    fixes: [
      {
        pt: 'O tempo ativo de uma sessão não passa mais da duração dela: intervalos sobrepostos contam uma vez só, e o tempo medido de cada resposta continua valendo.',
        en: 'A session\'s active time no longer exceeds its duration: overlapping intervals count once, and each reply\'s measured time still wins.',
      },
    ],
  },
  '2.121.0': {
    features: [
      {
        pt: 'Cofre: dá para criar o cofre pela própria tela, com um botão "Criar o cofre", sem precisar de comando.',
        en: 'Vault: create the vault from the app with a "Create the vault" button, no command needed.',
      },
    ],
    fixes: [
      {
        pt: 'Apagar uma pasta que tem subpastas pergunta se quer apagar as subpastas também e apaga tudo junto (as sessões continuam).',
        en: 'Deleting a folder that has sub-folders asks whether to delete them too and removes them together (sessions are kept).',
      },
      {
        pt: 'Pastas criadas ou alteradas por uma sessão aparecem na barra lateral na hora, sem recarregar.',
        en: 'Folders created or changed by a session show up in the sidebar right away, without reloading.',
      },
      {
        pt: 'Se a atualização falhar, "Reiniciar agora" funciona na hora em vez de responder que já há uma atualização em andamento.',
        en: 'If an update fails, "Restart now" works right away instead of saying an update is already running.',
      },
      {
        pt: 'Recursos: sem linhas repetidas, e CPU aparece desde a primeira leitura.',
        en: 'Resources: no repeated rows, and CPU shows from the first reading.',
      },
      {
        pt: 'Custo "Plano" calculado por harness, em vez de usar o plano do Claude para todos.',
        en: '"Plan" cost is priced per harness instead of applying the Claude plan to all of them.',
      },
      {
        pt: 'A "Nova sessão" não fica mais presa em "Vendo o que está instalado…": mostra os harnesses que já responderam.',
        en: '"New session" no longer gets stuck on "Checking what is installed…": it shows the harnesses that already answered.',
      },
      {
        pt: 'Colar um texto longo (mais de 5 mil caracteres) no chat vira o chip "Conteúdo colado".',
        en: 'Pasting a long text (over 5,000 characters) into the chat becomes the "Pasted content" chip.',
      },
    ],
  },
  '2.120.0': {
    features: [
      {
        pt: 'Recursos (Configurações → Hardware) agora resolve o que avisa: um resumo de "Ações recomendadas" mostra quanta memória dá para liberar, "Encerrar órfãos" fecha de uma vez os processos que sobraram de sessões que já acabaram, e cada sessão com o agentop antigo tem o botão "Abrir".',
        en: 'Resources (Settings → Hardware) now fixes what it reports: a "Recommended actions" summary shows how much memory can be freed, "End orphans" closes at once the processes left by sessions that already ended, and each session still on the old agentop has an "Open" button.',
      },
    ],
    fixes: [
      {
        pt: '"Encerrar" encerra de verdade, mesmo um processo que ignora o pedido de fechar, e só diz "encerrado" depois de confirmar.',
        en: '"End" really ends the process, even one that ignores the request to close, and only says "ended" after confirming it.',
      },
      {
        pt: 'Não aparece mais a notificação de "MCP com agentop antigo", que não tinha nada a fazer; só avisamos de órfãos, que você pode encerrar.',
        en: 'No more "MCP on an old agentop" notification, which had nothing to act on; only orphans, which you can end, are announced.',
      },
    ],
  },
  '2.116.0': {
    features: [
      {
        pt: 'O círculo de métricas da sessão ganhou dois arcos finos com o uso do plano nas últimas 5 horas e nos últimos 7 dias, e o painel dele mostra quando cada janela renova.',
        en: 'The session metrics circle gained two thin arcs with your plan\'s usage over the last 5 hours and 7 days, and its panel shows when each window resets.',
      },
      {
        pt: 'Na Nova sessão, passar o mouse sobre um assistente mostra os limites do plano dele; o que tem mais folga ganha a etiqueta "mais folga". No celular, os limites aparecem na revisão.',
        en: 'In New session, hovering an assistant shows its plan limits; the one with the most room is tagged "most room". On a phone, the limits show on the review step.',
      },
      {
        pt: 'A Nay tem uma aba Limites com cada plano registrado: quanto já foi usado, quando renova e quando foi a última atualização.',
        en: 'Nay has a Limits tab with every registered plan: how much is used, when it resets and when it was last updated.',
      },
      {
        pt: 'A Nay avisa quando uma janela do plano passa de 75%, 85%, 95% e 100%; no fim, diz quando renova e sugere continuar em outro assistente que ainda tenha folga.',
        en: 'Nay tells you when a plan window passes 75%, 85%, 95% and 100%; at the end it says when it resets and suggests continuing in another assistant that still has room.',
      },
    ],
    fixes: [
      {
        pt: 'O servidor ficou mais leve: gasta bem menos CPU parado e a primeira tela carrega com 14 KB.',
        en: 'The server is lighter: it uses much less CPU while idle and the first screen loads with 14 KB.',
      },
    ],
  },
  '2.115.1': {
    features: [],
    fixes: [
      {
        pt: 'Atualizar pela interface volta a reiniciar o agentistics na versão nova; se o reinício falhar, a tela oferece "Reiniciar agora" em vez de baixar tudo de novo.',
        en: 'Updating from the app restarts agentistics on the new version again; if the restart fails, the screen offers "Restart now" instead of downloading again.',
      },
      {
        pt: 'A janela flutuante tem o alfinete para desafixar ao lado do minimizar, o nome não aparece duplicado e a aba minimizada voltou ao visual de antes.',
        en: 'The floating window has the pin to unpin next to minimize, its name is no longer shown twice and the minimized tab looks as it did before.',
      },
    ],
  },
  '2.115.0': {
    features: [
      {
        pt: 'As novidades abrem sozinhas uma vez depois de cada atualização, com a opção "Não mostrar novamente"; a escolha fica salva nesta máquina.',
        en: 'What\'s new opens by itself once after each update, with a "Don\'t show again" option; the choice is saved on this machine.',
      },
      {
        pt: 'Configurações → Novidades mostra a versão atual e o histórico das atualizações; clicar no número da versão também abre as novidades.',
        en: 'Settings → What\'s new shows the current version and the history of updates; clicking the version number also opens it.',
      },
      {
        pt: 'O cartão de métricas da sessão mostra o custo por resposta e avisa quando a conversa passa do limite de tokens, para passar o bastão a uma sessão nova.',
        en: 'The session metrics card shows the cost per reply and warns when the conversation passes the token limit, so you can hand off to a fresh session.',
      },
      {
        pt: 'O briefing que cada assistente recebe ficou mais curto: só as ferramentas de sessões e do Agentask, com métricas e painéis em uma linha.',
        en: 'The briefing each assistant receives is shorter: only the sessions and Agentask tools, with metrics and dashboards in one line.',
      },
    ],
    fixes: [],
  },
  '2.114.1': {
    features: [],
    fixes: [
      {
        pt: 'O terminal da sessão e o Studio voltaram para a barra de baixo e para o painel lateral, em todos os assistentes.',
        en: 'The session terminal and the Studio are back in the bottom bar and the side panel, for every assistant.',
      },
      {
        pt: 'Um painel fixado e minimizado na barra de baixo agora pode ser desafixado: o mesmo alfinete o devolve ao painel lateral.',
        en: 'A pinned panel minimized to the bottom bar can now be unpinned: the same pin returns it to the side panel.',
      },
    ],
  },
  '2.114.0': {
    features: [
      {
        pt: 'O ⓘ ao lado do título mostra as sessões mais recentes primeiro, com a hora, separa as que estão rodando das encerradas e tem busca.',
        en: 'The ⓘ next to the title lists the newest sessions first, with their time, keeps running ones apart from ended ones and has a search.',
      },
      {
        pt: 'Cada assistente agora começa sabendo trabalhar como líder ou como executor, quais ferramentas do agentistics tem e quando sugerir uma skill de especificação.',
        en: 'Every assistant now starts knowing how to work as a leader or a worker, which agentistics tools it has and when to suggest a specification skill.',
      },
      {
        pt: 'Experimental (agentop experimental enable): sessões de Claude, Codex, Gemini e Kimi criadas pela web conversam pelo protocolo oficial de cada assistente — resposta ao vivo, cartões de permissão e pergunta, e a sessão continua viva quando o servidor reinicia.',
        en: 'Experimental (agentop experimental enable): Claude, Codex, Gemini and Kimi sessions started from the web talk through each assistant\'s official protocol — live answers, permission and question cards, and the session stays alive when the server restarts.',
      },
      {
        pt: 'Codex e Gemini mostram o comando `!` e a saída dele no chat.',
        en: 'Codex and Gemini show a `!` command and its output in the chat.',
      },
    ],
    fixes: [
      {
        pt: 'A animação de atualização vai até o fim sem piscar nem mostrar a tela de carregamento no meio.',
        en: 'The update animation plays to the end without flashing or showing the loading screen in the middle.',
      },
      {
        pt: 'Codex: a web não mostra mais "sessão encerrada" com a sessão viva, a mensagem enviada com o Codex ocupado entra na fila dele e o texto não volta para o campo nem é reenviado.',
        en: 'Codex: the web no longer says "session ended" while the session is alive, a message sent while Codex is busy joins its queue, and the text no longer comes back to the box or gets sent twice.',
      },
      {
        pt: 'Gemini e Kimi ficam ligados à conversa certa desde a criação; reabrir uma sessão Kimi voltou a funcionar.',
        en: 'Gemini and Kimi are linked to the right conversation from the start; reopening a Kimi session works again.',
      },
    ],
  },
  '2.113.0': {
    features: [
      {
        pt: 'Toda sessão nova abre direto no chat, em qualquer assistente (Codex, Gemini, Kimi, Copilot…), mesmo antes da primeira mensagem. O terminal fica a um clique.',
        en: 'Every new session opens straight on the chat, in any assistant (Codex, Gemini, Kimi, Copilot…), even before the first message. The terminal is one click away.',
      },
      {
        pt: 'Um ⓘ ao lado do título mostra quem iniciou a sessão, as sessões que ela iniciou e a tarefa ligada; clique para ir até elas.',
        en: 'An ⓘ next to the title shows who started the session, the sessions it started and its linked task; click to go to them.',
      },
      {
        pt: 'Clique com o botão direito (ou toque longo) num link de uma mensagem para copiar só o link ou abrir numa nova aba.',
        en: 'Right-click (or long-press) a link in a message to copy just the link or open it in a new tab.',
      },
      {
        pt: 'Instale o Claude Code, o Codex, o Gemini ou o Copilot com um clique em Configurações → Harnesses ou na Nova sessão, com progresso na tela e o Node.js incluído quando faltar. "Entrar" abre o login do assistente.',
        en: 'Install Claude Code, Codex, Gemini or Copilot with one click in Settings → Harnesses or in New session, with progress on screen and Node.js included when missing. "Sign in" opens the assistant\'s login.',
      },
    ],
    fixes: [
      {
        pt: 'A primeira mensagem de uma sessão nova, com ou sem anexo, aparece uma vez só e não se perde.',
        en: 'The first message of a new session, with or without an attachment, shows once and is never lost.',
      },
      {
        pt: 'As respostas do Codex, do Kimi e do Antigravity aparecem no chat em poucos segundos, não mais depois de vários minutos.',
        en: 'Codex, Kimi and Antigravity replies show in the chat within seconds, no longer after several minutes.',
      },
      {
        pt: '"Esta sessão" mostra o nome real do modelo (por exemplo, Opus 5.5).',
        en: '"This session" shows the real model name (for example, Opus 5.5).',
      },
      {
        pt: 'Atualizar o app não fica mais preso na animação: se a versão nova já está instalada, o app só reinicia, e se algo demorar aparece o botão "Reiniciar agora".',
        en: 'Updating the app no longer gets stuck on the animation: if the new version is already installed the app just restarts, and if something takes too long a "Restart now" button appears.',
      },
      {
        pt: 'A Nova sessão não perde o que você preencheu quando a janela muda de tamanho.',
        en: 'New session keeps what you filled in when the window changes size.',
      },
      {
        pt: 'Os avisos de instalar o app e de "como você paga" não voltam a cada recarga depois de fechados.',
        en: 'The install-the-app and "how do you pay" notices no longer come back on every reload once closed.',
      },
    ],
  },
  '2.112.1': {
    features: [
      {
        pt: 'Fechar a Nova sessão sem querer não perde mais o que você preencheu: o app pergunta antes de descartar.',
        en: 'Closing New session by accident no longer loses what you filled in: the app asks before discarding.',
      },
      {
        pt: 'Na Nova sessão, "Não achou? Escolher outra pasta…" fica no fim da lista e abre no disco escolhido.',
        en: 'In New session, "Not here? Choose another folder…" sits at the end of the list and opens on the chosen disk.',
      },
    ],
    fixes: [
      {
        pt: 'Ligar um disco (como o C:) passa a procurar projetos nele na hora, sem ficar em zero.',
        en: 'Switching on a disk (like C:) now searches it for projects right away instead of staying at zero.',
      },
      {
        pt: '"Todos os discos" fica selecionado.',
        en: '"All disks" stays selected.',
      },
      {
        pt: 'O agentistics agora é um app só: a "central" e o modo "membro" saíram das telas e dos comandos.',
        en: 'agentistics is now one app: the "central" and "member" modes are gone from the screens and commands.',
      },
    ],
  },
  '2.112.0': {
    features: [
      {
        pt: 'Na Nova sessão, "Procurar pasta…" deixa escolher qualquer pasta clicando, sem digitar caminho, e um filtro mostra um disco por vez.',
        en: 'In New session, "Browse folder…" lets you pick any folder by clicking, without typing a path, and a filter shows one disk at a time.',
      },
      {
        pt: 'Cofre: um só botão de olho por segredo, criar grupo na hora, excluir vários de uma vez e escolher o tipo de cada linha ao importar (inclusive tipos seus).',
        en: 'Vault: one eye button per secret, create a group on the spot, delete several at once and pick each row\'s type when importing (your own types too).',
      },
      {
        pt: 'Segredos do cofre liberados para uma conversa agora funcionam em todos os assistentes, não só no Claude Code.',
        en: 'Vault secrets granted to a conversation now work in every assistant, not only Claude Code.',
      },
      {
        pt: 'Cada assistente já começa sabendo que roda dentro do agentistics, sem responder sozinho.',
        en: 'Every assistant starts knowing it runs inside agentistics, without answering on its own.',
      },
      {
        pt: 'Uma sessão criada por outra mostra quem a criou e avisa a sessão de origem quando termina.',
        en: 'A session started by another one shows who started it and reports back to it when done.',
      },
    ],
    fixes: [
      {
        pt: 'O app fica mais leve enquanto as sessões trabalham: só o que mudou é recalculado.',
        en: 'The app stays lighter while sessions work: only what changed is recalculated.',
      },
      {
        pt: 'O Agentask abre mais rápido, lembrando a última lista, e as colunas se ajustam ao conteúdo.',
        en: 'Agentask opens faster by remembering the last list, and columns fit their content.',
      },
      {
        pt: 'Cada citação fica junto da sua resposta na mensagem.',
        en: 'Each quote stays next to your reply to it in the message.',
      },
      {
        pt: 'Uma mensagem digitada não aparece mais como "Texto colado".',
        en: 'A typed message no longer shows up as "Pasted text".',
      },
      {
        pt: 'Sem o aviso falso "A máquina não respondeu a tempo" quando a mensagem chegou.',
        en: 'No more false "The machine did not answer in time" warning when the message arrived.',
      },
      {
        pt: 'O Codex não trava mais o envio com a pergunta do serviço em segundo plano.',
        en: 'Codex no longer blocks sending with its background-service question.',
      },
      {
        pt: 'Atualizar o app também atualiza a integração com os assistentes e espera a versão nova subir.',
        en: 'Updating the app also refreshes the assistant integrations and waits for the new version to come up.',
      },
    ],
  },
  '2.111.3': {
    features: [],
    fixes: [
      {
        pt: 'O app não fica mais lento por varrer a pasta /tmp e a pasta pessoal procurando repositórios.',
        en: 'The app no longer slows down from scanning /tmp and your home folder looking for repositories.',
      },
    ],
  },
  '2.111.2': {
    features: [
      {
        pt: 'Sessões novas abrem sem travar, mesmo em máquinas com discos grandes; se a busca de projetos demorar, há "Tentar de novo".',
        en: 'New sessions open without freezing, even on machines with big disks; if the project search is slow there is a "Try again" button.',
      },
      {
        pt: 'As respostas do Antigravity agora aparecem no chat.',
        en: 'Antigravity replies now show up in the chat.',
      },
      {
        pt: 'A grade de subtarefas tem larguras de coluna próprias, ajustáveis e lembradas.',
        en: 'The subtask grid has its own column widths, resizable and remembered.',
      },
      {
        pt: 'O custo de uma tarefa mostra as requisições premium do Copilot como valor em dinheiro (aproximado).',
        en: 'Task cost shows Copilot premium requests as money (approximate).',
      },
    ],
    fixes: [
      {
        pt: 'As telas de carregamento ficam centralizadas na janela.',
        en: 'Loading screens are centred in the window.',
      },
      {
        pt: 'A Home se recupera sozinha quando as métricas ainda estão subindo.',
        en: 'Home recovers on its own when the metrics are still warming up.',
      },
      {
        pt: 'Sessões não aparecem mais como encerradas por causa de configuração de idioma do sistema.',
        en: 'Sessions no longer show as ended because of the system language setting.',
      },
    ],
  },
  '2.111.1': {
    features: [
      {
        pt: 'Nova tela de carregamento clássica, do primeiro quadro até o app abrir.',
        en: 'A new classic loading screen, from the first frame until the app opens.',
      },
      {
        pt: 'Respostas com citação aparecem como blocos de citação no campo de mensagem e na mensagem enviada, com "mostrar mais/menos" e remoção.',
        en: 'Quoted replies appear as quote blocks in the composer and in the sent message, with show more/less and remove.',
      },
      {
        pt: 'Os discos dos seus projetos são descobertos automaticamente, com chaves para ligar e desligar cada um.',
        en: 'Your project disks are discovered automatically, with a switch for each one.',
      },
      {
        pt: 'No celular, o modo de chat vira uma lista e as notificações ficam sempre visíveis.',
        en: 'On mobile, chat mode becomes a list and notifications stay on screen.',
      },
    ],
    fixes: [
      {
        pt: 'Os pedidos de aprovação do Codex 0.160.1 mostram a pergunta no chat.',
        en: 'Codex 0.160.1 approval prompts show the question in the chat.',
      },
      {
        pt: 'O sino de sessões silenciadas conta só as sessões em execução.',
        en: 'The muted-sessions bell counts only running sessions.',
      },
    ],
  },
}
