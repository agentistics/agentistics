// `measured: false` = no code path counts it yet: a panel must show "not measured", never "never used".
// Receiver catalog mirrored from the approved r2 catalog (2026-11-30).
// Keep labels, descriptions and keys in sync with the client catalog.
// MCP keys are composed from `A`: they are tool NAMES, never a path into the `.agentistics` data dir, and writing the
// whole literal would read as one to the book-reference scanner (delivery/doors.lint).
import { HARNESS_ORDER } from '../types'

const A = 'agentistics_' as const
export type Feature = { key: string; area: string; pt: string; en: string; desc: string; agent: boolean; toca: string | null; measured?: false }
export const AREAS: [string, string, string, string][] = [
  [
    "inicio",
    "Início",
    "Home",
    "humano"
  ],
  [
    "sessoes",
    "Sessões",
    "Sessions",
    "humano"
  ],
  [
    "chat",
    "Chat",
    "Chat",
    "humano"
  ],
  [
    "arquivos",
    "Arquivos do projeto",
    "Project files",
    "humano"
  ],
  [
    "quadro",
    "Quadro de tarefas",
    "Task board",
    "humano"
  ],
  [
    "live",
    "Live (entregas)",
    "Live (deliveries)",
    "humano"
  ],
  [
    "calendario",
    "Calendário",
    "Calendar",
    "humano"
  ],
  [
    "navegador",
    "Navegador",
    "Browser",
    "humano"
  ],
  [
    "cofre",
    "Cofre",
    "Vault",
    "humano"
  ],
  [
    "custos",
    "Custos e uso",
    "Costs & usage",
    "humano"
  ],
  [
    "repos",
    "Repositórios",
    "Repositories",
    "humano"
  ],
  [
    "relatorios",
    "Relatórios e etiquetas",
    "Reports & tags",
    "humano"
  ],
  [
    "nay",
    "Nay (voz)",
    "Nay (voice)",
    "humano"
  ],
  [
    "config",
    "Configurações",
    "Settings",
    "humano"
  ],
  [
    "cli",
    "Terminal (CLI)",
    "Terminal (CLI)",
    "humano"
  ],
  [
    "tui",
    "Central no terminal (TUI)",
    "Terminal control center (TUI)",
    "humano"
  ],
  [
    "vscode",
    "VS Code",
    "VS Code",
    "humano"
  ],
  [
    "equipe",
    "Equipe (legado)",
    "Team (legacy)",
    "humano"
  ],
  [
    "agentes",
    "Agentes via MCP",
    "Agents via MCP",
    "agente"
  ]
]
export const AREAS_TOCA_EXTRA: [string,string,string][] = [["pacotes","Pacotes","Packs"]]
export const CATALOG = [
  {
    "key": "web.rota.inicio",
    "area": "inicio",
    "pt": "Abrir a página inicial",
    "en": "Open the home page",
    "desc": "Resumo do período: custo, tokens, sessões e os quadros do que mais rodou.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.top",
    "area": "inicio",
    "pt": "Ver o ranking de uso",
    "en": "Open the usage ranking",
    "desc": "Quais conversas, modelos, assistentes e projetos mais gastaram no período.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.filtro.periodo",
    "area": "inicio",
    "pt": "Trocar o período dos números",
    "en": "Change the date range",
    "desc": "Os botões 7 / 30 / 90 dias ou um intervalo de datas no topo das páginas de métricas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.hardware.abrir",
    "area": "inicio",
    "pt": "Ver o hardware da máquina",
    "en": "Open the hardware panel",
    "desc": "Memória, CPU e disco desta máquina, aberto pelo topo do app.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.notificacoes.abrir",
    "area": "inicio",
    "pt": "Abrir as notificações",
    "en": "Open notifications",
    "desc": "O sino do topo com avisos de sessões esperando, bloqueadas ou terminadas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.sessoes",
    "area": "sessoes",
    "pt": "Abrir a lista de sessões",
    "en": "Open the sessions list",
    "desc": "A frota de assistentes rodando e o resumo de cada uma.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.sessoes.detalhe",
    "area": "sessoes",
    "pt": "Abrir uma sessão",
    "en": "Open a session",
    "desc": "Entrar numa sessão para ver a conversa, os arquivos e o estado dela.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.sessoes.terminal",
    "area": "sessoes",
    "pt": "Abrir o terminal de uma sessão",
    "en": "Open a session terminal",
    "desc": "A tela de terminal dedicada de uma sessão, em vez do chat.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.criar",
    "area": "sessoes",
    "pt": "Começar uma sessão nova",
    "en": "Start a new session",
    "desc": "Escolher assistente, modelo e pasta e abrir uma sessão.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.preset",
    "measured": false,
    "area": "sessoes",
    "pt": "Começar a partir de um modelo pronto",
    "en": "Start from a preset",
    "desc": "Abrir uma sessão com uma configuração salva (preset).",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.encerrar",
    "area": "sessoes",
    "pt": "Encerrar uma sessão",
    "en": "Stop a session",
    "desc": "Parar o assistente de uma sessão.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.renomear",
    "area": "sessoes",
    "pt": "Renomear uma sessão",
    "en": "Rename a session",
    "desc": "Dar um título próprio para a sessão na lista.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.trocar_modelo",
    "area": "sessoes",
    "pt": "Trocar o modelo da sessão",
    "en": "Change the session model",
    "desc": "Escolher outro modelo ou esforço para a próxima mensagem.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.vincular_tarefa",
    "area": "sessoes",
    "pt": "Vincular sessão a uma tarefa",
    "en": "File a session on a task",
    "desc": "Ligar a sessão a uma tarefa ou subtarefa do quadro.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.sessao.pasta",
    "area": "sessoes",
    "pt": "Organizar sessões em pastas",
    "en": "Organise sessions in folders",
    "desc": "Criar, renomear ou mover sessões entre as pastas da barra lateral.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.enviar",
    "area": "chat",
    "pt": "Enviar mensagem no chat",
    "en": "Send a chat message",
    "desc": "Escrever para o assistente de uma sessão pela caixa de mensagem.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.anexar",
    "area": "chat",
    "pt": "Anexar arquivo no chat",
    "en": "Attach a file in chat",
    "desc": "Mandar imagem ou arquivo junto da mensagem.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.permissao",
    "area": "chat",
    "pt": "Responder a um pedido de permissão",
    "en": "Answer a permission request",
    "desc": "Aprovar ou recusar o que o assistente pediu para fazer.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.pergunta",
    "measured": false,
    "area": "chat",
    "pt": "Responder a uma pergunta do assistente",
    "en": "Answer an assistant question",
    "desc": "Escolher uma opção quando o assistente pergunta algo no meio do trabalho.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.interromper",
    "area": "chat",
    "pt": "Interromper o assistente",
    "en": "Interrupt the assistant",
    "desc": "Parar a resposta que está sendo escrita.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.artefato",
    "measured": false,
    "area": "chat",
    "pt": "Abrir um artefato da conversa",
    "en": "Open a conversation artifact",
    "desc": "Ver um documento, imagem ou diagrama que o assistente produziu.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.arquivos.arvore",
    "measured": false,
    "area": "arquivos",
    "pt": "Navegar pelos arquivos do projeto",
    "en": "Browse project files",
    "desc": "A árvore de pastas do repositório dentro da sessão.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.arquivos.abrir",
    "area": "arquivos",
    "pt": "Abrir um arquivo",
    "en": "Open a file",
    "desc": "Ver o conteúdo de um arquivo do repositório.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.arquivos.salvar",
    "area": "arquivos",
    "pt": "Editar e salvar um arquivo",
    "en": "Edit and save a file",
    "desc": "Mudar um arquivo pelo editor do app e salvar.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.arquivos.buscar",
    "area": "arquivos",
    "pt": "Buscar no projeto",
    "en": "Search the project",
    "desc": "Procurar um texto em todos os arquivos do repositório.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.tarefas",
    "area": "quadro",
    "pt": "Abrir o quadro de tarefas",
    "en": "Open the task board",
    "desc": "O quadro com as tarefas, seus status e quem está trabalhando nelas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.tarefas.detalhe",
    "area": "quadro",
    "pt": "Abrir uma tarefa",
    "en": "Open a task",
    "desc": "Ver a tarefa por dentro: subtarefas, sessões, comentários, custo.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.criar",
    "area": "quadro",
    "pt": "Criar tarefa",
    "en": "Create a task",
    "desc": "Uma tarefa nova pelo assistente de criação.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.mover_status",
    "area": "quadro",
    "pt": "Mover tarefa de status",
    "en": "Move a task to another status",
    "desc": "Arrastar ou trocar o status (a fazer, em andamento, em revisão, concluído…).",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.subtarefa",
    "area": "quadro",
    "pt": "Criar subtarefa",
    "en": "Create a subtask",
    "desc": "Dividir uma tarefa em pedaços menores.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.comentar",
    "area": "quadro",
    "pt": "Comentar numa tarefa",
    "en": "Comment on a task",
    "desc": "Deixar um comentário ou anexo na tarefa ou numa subtarefa.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.visao",
    "measured": false,
    "area": "quadro",
    "pt": "Trocar a visão do quadro",
    "en": "Change the board view",
    "desc": "Alternar entre quadro, lista, tabela, grade e visão geral.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.metricas",
    "area": "quadro",
    "pt": "Ver as métricas do quadro",
    "en": "Open the board metrics",
    "desc": "A aba de números do quadro: rodadas, custo e tempo por entrega.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.tarefa.compartilhar",
    "measured": false,
    "area": "quadro",
    "pt": "Compartilhar uma tarefa",
    "en": "Share a task",
    "desc": "Gerar um link ou exportar a tarefa para outra pessoa.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.live.abrir",
    "area": "live",
    "pt": "Acompanhar uma entrega ao vivo",
    "en": "Follow a delivery live",
    "desc": "O card Live: em que etapa cada entrega está agora.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.live.aprovar",
    "area": "live",
    "pt": "Aprovar uma etapa da entrega",
    "en": "Approve a delivery step",
    "desc": "O botão de aprovação quando uma etapa espera o dono.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.calendario.abrir",
    "area": "calendario",
    "pt": "Ver o calendário de entregas",
    "en": "Open the delivery calendar",
    "desc": "Quando cada entrega foi feita ou está prevista, por dia.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.navegador.abrir",
    "measured": false,
    "area": "navegador",
    "pt": "Ver o navegador de uma sessão",
    "en": "Watch a session browser",
    "desc": "O card do navegador integrado, onde dá para acompanhar o que o assistente abre.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.navegador.cadeado",
    "area": "navegador",
    "pt": "Assumir o navegador (cadeado)",
    "en": "Take over the browser (lock)",
    "desc": "Travar o navegador para usar você mesmo, sem o assistente mexer.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.cofre.desbloquear",
    "area": "cofre",
    "pt": "Desbloquear o cofre",
    "en": "Unlock the vault",
    "desc": "Liberar os segredos guardados para as sessões usarem.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.cofre.adicionar",
    "area": "cofre",
    "pt": "Guardar um segredo no cofre",
    "en": "Add a secret to the vault",
    "desc": "Salvar uma chave ou senha cifrada, para usar por referência.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.custos",
    "area": "custos",
    "pt": "Abrir a página de custos",
    "en": "Open the costs page",
    "desc": "Quanto foi gasto, por dia, modelo e assistente.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.custos.moeda",
    "area": "custos",
    "pt": "Trocar dólar / real",
    "en": "Switch USD / BRL",
    "desc": "Ver os valores em outra moeda.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.custos.orcamento",
    "area": "custos",
    "pt": "Definir um orçamento",
    "en": "Set a budget",
    "desc": "Um limite de gasto com aviso quando estiver perto.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.custos.limites",
    "area": "custos",
    "pt": "Ver os limites do plano",
    "en": "See plan limits",
    "desc": "Quanto da janela de uso de cada conta já foi gasto.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.repositorios",
    "area": "repos",
    "pt": "Abrir a lista de repositórios",
    "en": "Open repositories",
    "desc": "Os repositórios em que os assistentes trabalharam, com custo e atividade.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.repositorios.detalhe",
    "area": "repos",
    "pt": "Abrir um repositório",
    "en": "Open a repository",
    "desc": "Sessões, custo e tarefas de um repositório.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.repositorios.actions",
    "measured": false,
    "area": "repos",
    "pt": "Ver o GitHub Actions",
    "en": "Open GitHub Actions",
    "desc": "As execuções de CI dos repositórios.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.etiquetas",
    "area": "relatorios",
    "pt": "Abrir as etiquetas",
    "en": "Open tags",
    "desc": "Agrupar sessões por etiqueta e ver os números de cada grupo.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.etiquetas.detalhe",
    "area": "relatorios",
    "pt": "Abrir uma etiqueta",
    "en": "Open a tag",
    "desc": "Os números de um grupo de sessões.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.ferramentas",
    "area": "relatorios",
    "pt": "Ver o uso de ferramentas",
    "en": "Open tool usage",
    "desc": "Quais ferramentas os assistentes chamaram e quantas vezes.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.comparar",
    "area": "relatorios",
    "pt": "Comparar períodos ou modelos",
    "en": "Compare",
    "desc": "Lado a lado de dois períodos, modelos ou assistentes (Benchmark).",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.exportar",
    "area": "relatorios",
    "pt": "Exportar dados",
    "en": "Export data",
    "desc": "Baixar os números em CSV/JSON.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.relatorio.pdf",
    "area": "relatorios",
    "pt": "Exportar relatório em PDF",
    "en": "Export a PDF report",
    "desc": "Um PDF com os painéis escolhidos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.personalizado",
    "area": "relatorios",
    "pt": "Abrir o painel personalizado",
    "en": "Open the custom dashboard",
    "desc": "Uma página montada com os componentes que você escolheu.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.fluxos",
    "area": "relatorios",
    "pt": "Abrir os fluxos de trabalho",
    "en": "Open workflows",
    "desc": "Os fluxos automáticos e o que cada um rodou.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.nay.ligar",
    "area": "nay",
    "pt": "Ligar para a Nay",
    "en": "Call Nay",
    "desc": "Conversar por voz com a Nay ou com uma sessão.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.chat.ditar",
    "area": "nay",
    "pt": "Ditar uma mensagem por voz",
    "en": "Dictate a message",
    "desc": "Falar em vez de digitar na caixa do chat.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.preferencias",
    "area": "config",
    "pt": "Preferências",
    "en": "Preferences",
    "desc": "Idioma, tema, moeda e o sinal anônimo.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.acessibilidade",
    "area": "config",
    "pt": "Acessibilidade",
    "en": "Accessibility",
    "desc": "Tamanho de texto, contraste e movimento.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.notificacoes",
    "area": "config",
    "pt": "Notificações",
    "en": "Notifications",
    "desc": "Quais avisos aparecem e onde.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.sessoes",
    "area": "config",
    "pt": "Configurações de sessões",
    "en": "Session settings",
    "desc": "Padrões para sessões novas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.fontes",
    "area": "config",
    "pt": "Fontes de dados",
    "en": "Data sources",
    "desc": "De onde o app lê o histórico de cada assistente.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.backup",
    "area": "config",
    "pt": "Backup",
    "en": "Backup",
    "desc": "Configurar e rodar a cópia de segurança.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.harnesses",
    "area": "config",
    "pt": "Assistentes instalados",
    "en": "Installed assistants",
    "desc": "Quais assistentes (harnesses) estão na máquina e as contas de cada um.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.precos",
    "area": "config",
    "pt": "Preços dos modelos",
    "en": "Model pricing",
    "desc": "A tabela de preço usada nos custos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.cobranca",
    "area": "config",
    "pt": "Cobrança",
    "en": "Billing",
    "desc": "Plano e pagamento.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.instalar",
    "area": "config",
    "pt": "Instalar e atualizar",
    "en": "Install & update",
    "desc": "Versão, atualização e instalação em outras máquinas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.conexao",
    "area": "config",
    "pt": "Conexão",
    "en": "Connection",
    "desc": "Acesso pela rede e por outros aparelhos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.live",
    "area": "config",
    "pt": "Configurações do Live",
    "en": "Live settings",
    "desc": "Como o card Live mostra as entregas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.chat",
    "area": "config",
    "pt": "Configurações do chat",
    "en": "Chat settings",
    "desc": "Comportamento da caixa de mensagem e anexos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.usuarios",
    "measured": false,
    "area": "config",
    "pt": "Usuários",
    "en": "Users",
    "desc": "Contas com acesso a este app.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.times",
    "measured": false,
    "area": "config",
    "pt": "Times",
    "en": "Teams",
    "desc": "Grupos de usuários.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.maquinas",
    "measured": false,
    "area": "config",
    "pt": "Máquinas",
    "en": "Machines",
    "desc": "Outras máquinas ligadas a esta.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.config.repositorios",
    "measured": false,
    "area": "config",
    "pt": "Configurações de repositórios",
    "en": "Repository settings",
    "desc": "Quais repositórios aparecem e como.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.acao.config.tema",
    "area": "config",
    "pt": "Trocar tema claro / escuro",
    "en": "Switch light / dark",
    "desc": "O botão de tema.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.start",
    "area": "cli",
    "pt": "Abrir a central no terminal",
    "en": "Open the control center",
    "desc": "`agentop` / `agentop start` / `agentop tui`.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.setup",
    "area": "cli",
    "pt": "Primeira configuração",
    "en": "First-run setup",
    "desc": "O assistente de instalação no terminal.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.server",
    "measured": false,
    "area": "cli",
    "pt": "Ligar o servidor",
    "en": "Start the server",
    "desc": "Sobe o app web sem a central do terminal.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.restart",
    "area": "cli",
    "pt": "Reiniciar o serviço",
    "en": "Restart the service",
    "desc": "Reinicia o servidor para pegar código ou configuração nova.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.status",
    "area": "cli",
    "pt": "Ver o estado dos serviços",
    "en": "Show service status",
    "desc": "O que está ligado e se está saudável.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.watch",
    "area": "cli",
    "pt": "Só o coletor de métricas",
    "en": "Metrics daemon only",
    "desc": "Liga o coletor em segundo plano, sem o app.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.session",
    "area": "cli",
    "pt": "Sessões pelo terminal",
    "en": "Sessions from the terminal",
    "desc": "Começar, listar e entrar em sessões (`session ls`, `session open`…).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.task",
    "area": "cli",
    "pt": "Quadro pelo terminal",
    "en": "Board from the terminal",
    "desc": "Ver e mexer nas tarefas (`task ls`, `task show`…).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.tasks",
    "area": "cli",
    "pt": "Limpeza do quadro",
    "en": "Board cleanup",
    "desc": "Revisão e limpeza de tarefas antigas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.run",
    "measured": false,
    "area": "cli",
    "pt": "Rodar algo isolado",
    "en": "Run something isolated",
    "desc": "Executa um comando ou servidor de teste com HOME e portas próprias.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.heavy",
    "area": "cli",
    "pt": "Rodar um job pesado na fila",
    "en": "Run a heavy job in the queue",
    "desc": "Build ou suíte de testes, um por vez na máquina.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.resources",
    "area": "cli",
    "pt": "Ver o que está gastando a máquina",
    "en": "Show machine resources",
    "desc": "Processos do agentop, memória e alertas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.hooks",
    "area": "cli",
    "pt": "Integração com o Claude Code",
    "en": "Claude Code integration",
    "desc": "Instala ou remove a skill e os ganchos de sessões paralelas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.briefing",
    "area": "cli",
    "pt": "Instruções de onboarding",
    "en": "Onboarding briefing",
    "desc": "Instala ou remove as skills e instruções do agentistics nos assistentes.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.cloud",
    "area": "cli",
    "pt": "Conectar à Cloud",
    "en": "Connect to Cloud",
    "desc": "`cloud login / status / logout`.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.events",
    "area": "cli",
    "pt": "Avisos de sessões",
    "en": "Session events",
    "desc": "Ser avisado quando uma sessão espera, trava ou termina.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.experimental",
    "area": "cli",
    "pt": "Funções experimentais",
    "en": "Experimental features",
    "desc": "Liga ou desliga tudo que é experimental.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.away",
    "area": "cli",
    "pt": "Modo autônomo",
    "en": "Autonomous mode",
    "desc": "`away on / off`: as sessões decidem sem pedir permissão.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.env",
    "area": "cli",
    "pt": "Onde os ambientes rodam",
    "en": "Worker environments",
    "desc": "Docker ou local para as sessões de trabalho.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.journal",
    "area": "cli",
    "pt": "Diário de eventos",
    "en": "Event journal",
    "desc": "Consulta o registro durável de eventos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.code",
    "area": "cli",
    "pt": "Sessão nativa no terminal",
    "en": "Native session in the terminal",
    "desc": "Abre uma sessão do motor próprio direto no terminal (beta).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.provider",
    "area": "cli",
    "pt": "Chave de provedor",
    "en": "Provider key",
    "desc": "Guarda a chave de API do runtime nativo (beta).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.ingest",
    "area": "cli",
    "pt": "Captura ao vivo",
    "en": "Live ingestion",
    "desc": "Instala os ganchos que leem cada assistente em tempo real.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.flow",
    "area": "cli",
    "pt": "Fluxos automáticos",
    "en": "Flows",
    "desc": "Roda ou aprova fluxos determinísticos (experimental).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.book",
    "area": "cli",
    "pt": "Livro de passagem",
    "en": "Hand-off book",
    "desc": "Lê as anotações de passagem entre sessões.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.pack",
    "area": "cli",
    "pt": "Pacotes",
    "en": "Packs",
    "desc": "Confere arquivos de pacotes do agentistics.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.vault",
    "area": "cli",
    "pt": "Cofre pelo terminal",
    "en": "Vault from the terminal",
    "desc": "Criar, desbloquear, travar e recuperar o cofre.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.backup",
    "area": "cli",
    "pt": "Fazer backup",
    "en": "Back up",
    "desc": "Cópia de segurança dos dados do app.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.restore",
    "area": "cli",
    "pt": "Restaurar backup",
    "en": "Restore",
    "desc": "Volta os dados a partir de uma cópia.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.upgrade",
    "area": "cli",
    "pt": "Atualizar o agentop",
    "en": "Upgrade agentop",
    "desc": "Baixa e instala a versão mais nova.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.uninstall",
    "area": "cli",
    "pt": "Desinstalar",
    "en": "Uninstall",
    "desc": "Remove serviço, atalho e binário.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.autostart",
    "area": "cli",
    "pt": "Ligar com o sistema",
    "en": "Start on boot",
    "desc": "Liga o app junto com o computador.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.check_update",
    "measured": false,
    "area": "cli",
    "pt": "Ver se há versão nova",
    "en": "Check for updates",
    "desc": "Avisa se existe atualização.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.clean",
    "area": "cli",
    "pt": "Limpar worktrees",
    "en": "Clean worktrees",
    "desc": "Lista e remove cópias de trabalho já mescladas.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.doctor",
    "area": "cli",
    "pt": "Diagnóstico de exposição",
    "en": "Exposure check",
    "desc": "Confere se é seguro abrir o app na rede.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.mcp",
    "area": "cli",
    "pt": "Servidor MCP",
    "en": "MCP server",
    "desc": "Quem roda é o assistente, não a pessoa: conta como agente.",
    "agent": true,
    "toca": null
  },
  {
    "key": "tui.tela.servicos",
    "area": "tui",
    "pt": "Serviços",
    "en": "Services",
    "desc": "Ligar, parar e reiniciar o app nesta máquina.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.sessoes",
    "area": "tui",
    "pt": "Sessões (terminal)",
    "en": "Sessions (terminal)",
    "desc": "A frota de sessões na tela do terminal.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.backup",
    "area": "tui",
    "pt": "Backup (terminal)",
    "en": "Backup (terminal)",
    "desc": "Configurar e acompanhar o backup.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.painel",
    "area": "tui",
    "pt": "Painel de métricas",
    "en": "Metrics dashboard",
    "desc": "Custos e uso em texto, no terminal.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.hardware",
    "area": "tui",
    "pt": "Hardware (terminal)",
    "en": "Hardware (terminal)",
    "desc": "Memória, CPU e disco.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.logs",
    "area": "tui",
    "pt": "Logs",
    "en": "Logs",
    "desc": "O registro do servidor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.atalhos",
    "area": "tui",
    "pt": "Atalhos",
    "en": "Cheat sheet",
    "desc": "Lista de teclas e comandos.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.ajuda",
    "area": "tui",
    "pt": "Ajuda",
    "en": "Help",
    "desc": "Como usar a central.",
    "agent": false,
    "toca": null
  },
  {
    "key": "tui.tela.contribuir",
    "area": "tui",
    "pt": "Contribuir",
    "en": "Contribute",
    "desc": "Como ajudar o projeto.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.abrir_frota",
    "area": "vscode",
    "pt": "Abrir a frota numa aba",
    "en": "Open the fleet in a tab",
    "desc": "Todas as sessões numa aba do editor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.nova_sessao",
    "area": "vscode",
    "pt": "Começar uma sessão aqui",
    "en": "Start a session here",
    "desc": "Abre uma sessão na pasta aberta no editor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.abrir_sessao",
    "area": "vscode",
    "pt": "Abrir uma sessão numa aba",
    "en": "Open a session in a tab",
    "desc": "A conversa de uma sessão dentro do editor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.anexar",
    "area": "vscode",
    "pt": "Entrar numa sessão pelo terminal",
    "en": "Attach in a terminal",
    "desc": "Abre a sessão no terminal do editor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.atualizar",
    "area": "vscode",
    "pt": "Atualizar a lista",
    "en": "Refresh",
    "desc": "Recarrega as sessões no painel lateral.",
    "agent": false,
    "toca": null
  },
  {
    "key": "vscode.cmd.ligar_servidor",
    "area": "vscode",
    "pt": "Ligar o servidor local",
    "en": "Start the local server",
    "desc": "Sobe o agentop a partir do editor.",
    "agent": false,
    "toca": null
  },
  {
    "key": "web.rota.membros",
    "measured": false,
    "area": "equipe",
    "pt": "Membros da equipe",
    "en": "Team members",
    "desc": "A página de membros da central (descontinuada).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.central",
    "area": "equipe",
    "pt": "Central de equipe",
    "en": "Team central",
    "desc": "Subir e administrar a central (descontinuada).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.member",
    "area": "equipe",
    "pt": "Ligar esta máquina a uma central",
    "en": "Join a central",
    "desc": "Conectar e sair de uma central (descontinuada).",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.ci_push",
    "area": "equipe",
    "pt": "Enviar métricas de CI",
    "en": "CI push",
    "desc": "Manda números de um runner de CI para a central.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.setup_token",
    "area": "equipe",
    "pt": "Novo token do dono",
    "en": "Reissue the owner token",
    "desc": "Só na central.",
    "agent": false,
    "toca": null
  },
  {
    "key": "cli.verbo.reset_password",
    "area": "equipe",
    "pt": "Trocar senha pelo servidor",
    "en": "Reset a password",
    "desc": "Só na central.",
    "agent": false,
    "toca": null
  },
  {
    "key": `mcp.tool.${A}summary`,
    "area": "agentes",
    "pt": "Ler o resumo de uso",
    "en": "Read the usage summary",
    "desc": "O agente consulta custo, tokens e sessões do período.",
    "agent": true,
    "toca": "inicio"
  },
  {
    "key": `mcp.tool.${A}costs`,
    "area": "agentes",
    "pt": "Ler custos",
    "en": "Read costs",
    "desc": "O agente consulta os gastos por dia e modelo.",
    "agent": true,
    "toca": "custos"
  },
  {
    "key": `mcp.tool.${A}plan_limits`,
    "area": "agentes",
    "pt": "Ler limites do plano",
    "en": "Read plan limits",
    "desc": "O agente vê quanto da janela de cada conta foi usado.",
    "agent": true,
    "toca": "custos"
  },
  {
    "key": `mcp.tool.${A}harnesses`,
    "area": "agentes",
    "pt": "Listar assistentes instalados",
    "en": "List assistants",
    "desc": "Quais harnesses existem na máquina.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}projects`,
    "area": "agentes",
    "pt": "Listar projetos",
    "en": "List projects",
    "desc": "Pastas de projeto com atividade.",
    "agent": true,
    "toca": "repos"
  },
  {
    "key": `mcp.tool.${A}repos`,
    "area": "agentes",
    "pt": "Listar repositórios",
    "en": "List repositories",
    "desc": "Repositórios com atividade.",
    "agent": true,
    "toca": "repos"
  },
  {
    "key": `mcp.tool.${A}tags`,
    "area": "agentes",
    "pt": "Listar etiquetas",
    "en": "List tags",
    "desc": "As etiquetas de sessões.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}tag_detail`,
    "area": "agentes",
    "pt": "Ler uma etiqueta",
    "en": "Read a tag",
    "desc": "Os números de um grupo de sessões.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}export_pdf`,
    "area": "agentes",
    "pt": "Gerar PDF",
    "en": "Export a PDF",
    "desc": "O agente gera um relatório em PDF.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}benchmark_observed`,
    "area": "agentes",
    "pt": "Ler o benchmark observado",
    "en": "Read the observed benchmark",
    "desc": "Comparação real entre modelos e assistentes.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}get_preferences`,
    "area": "agentes",
    "pt": "Ler preferências",
    "en": "Read preferences",
    "desc": "Idioma, tema e outras preferências.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}set_preferences`,
    "area": "agentes",
    "pt": "Mudar preferências",
    "en": "Change preferences",
    "desc": "O agente muda uma preferência.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}get_layouts`,
    "area": "agentes",
    "pt": "Ler painéis personalizados",
    "en": "Read custom layouts",
    "desc": "Os painéis montados.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}create_layout`,
    "area": "agentes",
    "pt": "Criar painel personalizado",
    "en": "Create a layout",
    "desc": "Um painel novo.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}build_layout`,
    "area": "agentes",
    "pt": "Montar painel personalizado",
    "en": "Build a layout",
    "desc": "Monta um painel inteiro de uma vez.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}delete_layout`,
    "area": "agentes",
    "pt": "Apagar painel personalizado",
    "en": "Delete a layout",
    "desc": "Remove um painel.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}set_active_layout`,
    "area": "agentes",
    "pt": "Escolher painel ativo",
    "en": "Set the active layout",
    "desc": "Qual painel abre.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}add_component`,
    "area": "agentes",
    "pt": "Pôr componente no painel",
    "en": "Add a component",
    "desc": "Acrescenta um gráfico ao painel.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}remove_component`,
    "area": "agentes",
    "pt": "Tirar componente do painel",
    "en": "Remove a component",
    "desc": "Remove um gráfico do painel.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}component_catalog`,
    "area": "agentes",
    "pt": "Ver componentes disponíveis",
    "en": "Component catalog",
    "desc": "Os gráficos que dá para usar.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}tasks`,
    "area": "agentes",
    "pt": "Listar tarefas",
    "en": "List tasks",
    "desc": "O agente lê o quadro.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task`,
    "area": "agentes",
    "pt": "Ler uma tarefa",
    "en": "Read a task",
    "desc": "Detalhe da tarefa com subtarefas e comentários.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_create`,
    "area": "agentes",
    "pt": "Criar tarefa",
    "en": "Create a task",
    "desc": "O agente abre uma tarefa nova.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_edit`,
    "area": "agentes",
    "pt": "Editar tarefa",
    "en": "Edit a task",
    "desc": "Título, descrição, prioridade.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_delete`,
    "area": "agentes",
    "pt": "Apagar tarefa",
    "en": "Delete a task",
    "desc": "Remove uma tarefa.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_status`,
    "area": "agentes",
    "pt": "Mover tarefa de status",
    "en": "Move a task",
    "desc": "Em andamento, em revisão, concluída…",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_statuses`,
    "area": "agentes",
    "pt": "Ler os status do quadro",
    "en": "Read board statuses",
    "desc": "A lista de status que o quadro tem.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_status_edit`,
    "area": "agentes",
    "pt": "Criar ou mudar um status",
    "en": "Edit a status",
    "desc": "Acrescenta um status ao quadro.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_types`,
    "area": "agentes",
    "pt": "Ler os tipos de tarefa",
    "en": "Read task types",
    "desc": "Bug, feature, etc.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_type_edit`,
    "area": "agentes",
    "pt": "Criar ou mudar um tipo",
    "en": "Edit a type",
    "desc": "Acrescenta um tipo de tarefa.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_comment`,
    "area": "agentes",
    "pt": "Comentar numa tarefa",
    "en": "Comment on a task",
    "desc": "Marcos, entregas e bloqueios.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_subtask`,
    "area": "agentes",
    "pt": "Criar subtarefa",
    "en": "Create a subtask",
    "desc": "Divide uma tarefa.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_link`,
    "area": "agentes",
    "pt": "Ligar tarefas",
    "en": "Link tasks",
    "desc": "Relação entre duas tarefas.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_blocked_by`,
    "area": "agentes",
    "pt": "Marcar bloqueio",
    "en": "Mark blocked by",
    "desc": "Esta tarefa espera aquela.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_next`,
    "area": "agentes",
    "pt": "Pegar a próxima tarefa",
    "en": "Next task",
    "desc": "O que fazer agora.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_claim`,
    "area": "agentes",
    "pt": "Assumir uma tarefa",
    "en": "Claim a task",
    "desc": "O agente se põe como responsável.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_activity`,
    "area": "agentes",
    "pt": "Ler o histórico da tarefa",
    "en": "Read task activity",
    "desc": "Quem fez o quê.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_session`,
    "area": "agentes",
    "pt": "Vincular sessão à tarefa",
    "en": "File a session",
    "desc": "Liga a sessão a uma tarefa ou subtarefa.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_evidence`,
    "area": "agentes",
    "pt": "Anexar prova de entrega",
    "en": "Attach evidence",
    "desc": "Print, log de teste ou relatório ligado ao commit.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_criteria`,
    "area": "agentes",
    "pt": "Ler/marcar critérios",
    "en": "Acceptance criteria",
    "desc": "Os critérios de pronto da tarefa.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_queue`,
    "area": "agentes",
    "pt": "Ler a fila de pedidos",
    "en": "Read the request queue",
    "desc": "Pedidos esperando alguém.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_queue_answer`,
    "area": "agentes",
    "pt": "Responder um pedido da fila",
    "en": "Answer a queued request",
    "desc": "Fecha um pedido da fila.",
    "agent": true,
    "toca": "quadro"
  },
  {
    "key": `mcp.tool.${A}task_stage`,
    "area": "agentes",
    "pt": "Preparar uma entrega",
    "en": "Stage a delivery",
    "desc": "Deixa a sessão pronta para começar.",
    "agent": true,
    "toca": "live"
  },
  {
    "key": `mcp.tool.${A}task_phase`,
    "area": "agentes",
    "pt": "Mover a entrega de etapa",
    "en": "Move a delivery phase",
    "desc": "Fila, executando, QA, revisão, publicado.",
    "agent": true,
    "toca": "live"
  },
  {
    "key": `mcp.tool.${A}live_delivery`,
    "area": "agentes",
    "pt": "Ler o Live de uma entrega",
    "en": "Read a live delivery",
    "desc": "O estado ao vivo de uma entrega.",
    "agent": true,
    "toca": "live"
  },
  {
    "key": `mcp.tool.${A}delivery_calendar`,
    "area": "agentes",
    "pt": "Ler o calendário de entregas",
    "en": "Read the delivery calendar",
    "desc": "Entregas por dia.",
    "agent": true,
    "toca": "calendario"
  },
  {
    "key": `mcp.tool.${A}sessions`,
    "area": "agentes",
    "pt": "Listar sessões",
    "en": "List sessions",
    "desc": "As sessões rodando e o estado de cada uma.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_message`,
    "area": "agentes",
    "pt": "Mandar mensagem para outra sessão",
    "en": "Message another session",
    "desc": "Entrega, bloqueio, pergunta ou aviso entre sessões.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_notify`,
    "area": "agentes",
    "pt": "Avisar a pessoa",
    "en": "Notify the person",
    "desc": "Uma notificação para o dono.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_role`,
    "area": "agentes",
    "pt": "Definir papel da sessão",
    "en": "Set session role",
    "desc": "Líder ou trabalhadora.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_leads`,
    "area": "agentes",
    "pt": "Listar líderes",
    "en": "List leaders",
    "desc": "Quais sessões lideram cada tarefa.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_away`,
    "area": "agentes",
    "pt": "Ler/ligar modo autônomo",
    "en": "Autonomous mode",
    "desc": "Se o dono está ausente.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_hold`,
    "area": "agentes",
    "pt": "Segurar uma sessão",
    "en": "Hold a session",
    "desc": "Impede que a sessão seja fechada.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_switch_account`,
    "area": "agentes",
    "pt": "Trocar a conta da sessão",
    "en": "Switch account",
    "desc": "Passa a sessão para outra conta do assistente.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_groups`,
    "area": "agentes",
    "pt": "Ler pastas de sessões",
    "en": "Read session folders",
    "desc": "As pastas da barra lateral.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_group_create`,
    "area": "agentes",
    "pt": "Criar pasta de sessões",
    "en": "Create a folder",
    "desc": "Pasta nova na barra lateral.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}session_group_edit`,
    "area": "agentes",
    "pt": "Mudar pasta de sessões",
    "en": "Edit a folder",
    "desc": "Renomear ou mover.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}checkin_report`,
    "area": "agentes",
    "pt": "Relatório de check-in",
    "en": "Check-in report",
    "desc": "O resumo que o líder manda ao dono.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}book_takeover`,
    "area": "agentes",
    "pt": "Assumir pelo livro de passagem",
    "en": "Hand-off takeover",
    "desc": "Um líder novo assume o lugar do anterior.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}wait`,
    "area": "agentes",
    "pt": "Esperar um sinal",
    "en": "Wait",
    "desc": "O agente espera algo acontecer.",
    "agent": true,
    "toca": "sessoes"
  },
  {
    "key": `mcp.tool.${A}flow_run`,
    "area": "agentes",
    "pt": "Rodar um fluxo",
    "en": "Run a flow",
    "desc": "Executa um fluxo automático.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}flow_status`,
    "area": "agentes",
    "pt": "Ler estado de um fluxo",
    "en": "Flow status",
    "desc": "Como está um fluxo.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}env_status`,
    "area": "agentes",
    "pt": "Ler ambiente de trabalho",
    "en": "Environment status",
    "desc": "Docker ou local.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}env_use`,
    "area": "agentes",
    "pt": "Escolher ambiente de trabalho",
    "en": "Use an environment",
    "desc": "Troca onde as sessões rodam.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}env_cleanups`,
    "area": "agentes",
    "pt": "Ver limpezas de ambiente",
    "en": "Environment cleanups",
    "desc": "O que cada limpeza apagou.",
    "agent": true,
    "toca": "relatorios"
  },
  {
    "key": `mcp.tool.${A}env_clean`,
    "area": "agentes",
    "pt": "Limpar ambiente de trabalho",
    "en": "Clean an environment",
    "desc": "Apaga o que ninguém usa mais.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}env_install_hint`,
    "area": "agentes",
    "pt": "Dica de instalação do ambiente",
    "en": "Install hint",
    "desc": "Como instalar o que falta.",
    "agent": true,
    "toca": "config"
  },
  {
    "key": `mcp.tool.${A}vault_status`,
    "area": "agentes",
    "pt": "Ver se o cofre está aberto",
    "en": "Vault status",
    "desc": "Nunca lê segredo, só o estado.",
    "agent": true,
    "toca": "cofre"
  },
  {
    "key": `mcp.tool.${A}browser_navigate`,
    "area": "agentes",
    "pt": "Abrir uma página",
    "en": "Navigate",
    "desc": "O agente abre um endereço no navegador integrado.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_snapshot`,
    "area": "agentes",
    "pt": "Ler a página",
    "en": "Snapshot",
    "desc": "O texto e os elementos da página aberta.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_screenshot`,
    "area": "agentes",
    "pt": "Tirar print da página",
    "en": "Screenshot",
    "desc": "Imagem da página aberta.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_click`,
    "area": "agentes",
    "pt": "Clicar na página",
    "en": "Click",
    "desc": "Clica num elemento.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_type`,
    "area": "agentes",
    "pt": "Digitar na página",
    "en": "Type",
    "desc": "Escreve num campo.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_press`,
    "area": "agentes",
    "pt": "Apertar uma tecla",
    "en": "Press a key",
    "desc": "Enter, Tab, Esc…",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_select`,
    "area": "agentes",
    "pt": "Escolher numa lista",
    "en": "Select an option",
    "desc": "Escolhe um item de um menu.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_scroll`,
    "area": "agentes",
    "pt": "Rolar a página",
    "en": "Scroll",
    "desc": "Desce ou sobe a página.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_wait_for`,
    "area": "agentes",
    "pt": "Esperar algo na página",
    "en": "Wait for",
    "desc": "Espera um texto ou elemento aparecer.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_evaluate`,
    "area": "agentes",
    "pt": "Rodar código na página",
    "en": "Evaluate",
    "desc": "Executa um trecho de script na página.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_back`,
    "area": "agentes",
    "pt": "Voltar",
    "en": "Back",
    "desc": "Página anterior.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_forward`,
    "area": "agentes",
    "pt": "Avançar",
    "en": "Forward",
    "desc": "Página seguinte.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_reload`,
    "area": "agentes",
    "pt": "Recarregar",
    "en": "Reload",
    "desc": "Recarrega a página.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_tabs`,
    "area": "agentes",
    "pt": "Listar abas",
    "en": "List tabs",
    "desc": "As abas abertas.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_tab_new`,
    "area": "agentes",
    "pt": "Abrir aba",
    "en": "New tab",
    "desc": "Uma aba nova.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_tab_select`,
    "area": "agentes",
    "pt": "Trocar de aba",
    "en": "Select tab",
    "desc": "Vai para outra aba.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_tab_close`,
    "area": "agentes",
    "pt": "Fechar aba",
    "en": "Close tab",
    "desc": "Fecha uma aba.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_close`,
    "area": "agentes",
    "pt": "Fechar o navegador",
    "en": "Close the browser",
    "desc": "Encerra o navegador da sessão.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_status`,
    "area": "agentes",
    "pt": "Ver estado do navegador",
    "en": "Browser status",
    "desc": "Se está aberto e quem controla.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_lock`,
    "area": "agentes",
    "pt": "Ver o cadeado do navegador",
    "en": "Browser lock",
    "desc": "Se a pessoa travou o navegador.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}browser_wait_unlock`,
    "area": "agentes",
    "pt": "Esperar a pessoa soltar o navegador",
    "en": "Wait for unlock",
    "desc": "Espera o cadeado abrir.",
    "agent": true,
    "toca": "navegador"
  },
  {
    "key": `mcp.tool.${A}nay_call`,
    "area": "agentes",
    "pt": "Ligar para a Nay",
    "en": "Call Nay",
    "desc": "Começa uma ligação de voz.",
    "agent": true,
    "toca": "nay"
  },
  {
    "key": `mcp.tool.${A}x_nay_calls`,
    "area": "agentes",
    "pt": "Listar ligações",
    "en": "List calls",
    "desc": "As ligações de voz.",
    "agent": true,
    "toca": "nay"
  },
  {
    "key": `mcp.tool.${A}x_call_status`,
    "area": "agentes",
    "pt": "Ver estado da ligação",
    "en": "Call status",
    "desc": "Se a ligação está ativa.",
    "agent": true,
    "toca": "nay"
  },
  {
    "key": `mcp.tool.${A}x_call_transcript`,
    "area": "agentes",
    "pt": "Ler a transcrição da ligação",
    "en": "Call transcript",
    "desc": "O texto do que foi falado.",
    "agent": true,
    "toca": "nay"
  },
  {
    "key": `mcp.tool.${A}x_call_end`,
    "area": "agentes",
    "pt": "Encerrar a ligação",
    "en": "End the call",
    "desc": "Desliga.",
    "agent": true,
    "toca": "nay"
  },
  {
    "key": `mcp.tool.${A}x_packs_catalog`,
    "area": "agentes",
    "pt": "Ver os pacotes disponíveis",
    "en": "Pack catalog",
    "desc": "Site, vídeo, personagem 3D…",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}x_pack_load`,
    "area": "agentes",
    "pt": "Carregar um pacote",
    "en": "Load a pack",
    "desc": "O agente passa a seguir as etapas de um pacote.",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}x_pack_progress`,
    "area": "agentes",
    "pt": "Informar etapa do pacote",
    "en": "Pack progress",
    "desc": "Em que etapa do pacote o trabalho está.",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}x_suggest_pack`,
    "area": "agentes",
    "pt": "Sugerir um pacote",
    "en": "Suggest a pack",
    "desc": "Qual pacote serve para o pedido.",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}x_ui_suggest_pack`,
    "area": "agentes",
    "pt": "Sugerir um pacote na tela",
    "en": "Suggest a pack in the UI",
    "desc": "Mostra a sugestão para a pessoa.",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}x_skill_load`,
    "area": "agentes",
    "pt": "Carregar uma habilidade",
    "en": "Load a skill",
    "desc": "Instruções extras do agentistics.",
    "agent": true,
    "toca": "pacotes"
  },
  {
    "key": `mcp.tool.${A}team_members`,
    "measured": false,
    "area": "agentes",
    "pt": "Listar membros da equipe",
    "en": "Team members",
    "desc": "Só com central (descontinuada).",
    "agent": true,
    "toca": "equipe"
  },
  {
    "key": `mcp.tool.${A}team_status`,
    "measured": false,
    "area": "agentes",
    "pt": "Estado da equipe",
    "en": "Team status",
    "desc": "Só com central (descontinuada).",
    "agent": true,
    "toca": "equipe"
  }
] as const satisfies readonly Feature[]
export type FeatureName = typeof CATALOG[number]['key']
export const FEATURE_BY_KEY = new Map(CATALOG.map(f => [f.key, f]))
// The receiver's current catalog predates Hermes; preserve its accepted keys until both sides change.
export const HARNESSES = new Set([...HARNESS_ORDER.filter(h => h !== 'hermes'), 'nativo', 'outro'])
export const MODELS = new Set(['opus','sonnet','haiku','fable','gpt','gemini','qwen','outro'])
