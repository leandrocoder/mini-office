# Mini Office

Terminal em Electron com uma lista lateral de agentes Claude ou Codex. Cada agente tem
nome, profissão, pasta de trabalho e instruções de personalidade/atribuições, e é um shell
de verdade (zsh de login, via node-pty) que já inicia o Claude Code ou o Codex CLI.

Os agentes ficam agrupados por pasta: cada pasta é um **escritório**, com nome e
descrição editáveis (✎ no cabeçalho; o + do cabeçalho cria um agente já naquela
pasta). Clicar no cabeçalho recolhe/expande o escritório. Escritórios e agentes
são reordenados arrastando (agentes só dentro do próprio escritório). A ordem e
o estado recolhido ficam salvos.

Agentes e escritórios ficam salvos em `~/Library/Application Support/mini-office/data/`
e voltam quando o app reabre (veja [Onde os dados ficam](#onde-os-dados-ficam)). As instruções vão para o Claude via
`--append-system-prompt`, junto com o nome e a profissão.

**Iniciar trabalho** sempre começa uma conversa nova. Embaixo dele, o link
**Continuar a última sessão de onde parou** retoma a conversa anterior
(`--resume`); ele só aparece se essa conversa ainda existe. O app guarda o ID da
sessão em que o agente está a cada evento de hook (`session_id`). Assim, quando
o agente inicia, retoma, compacta ou faz `/clear` (que cria uma sessão nova), o
"continuar" aponta para a sessão certa. O reinício depois de editar o agente
também continua a conversa.

Modelo e effort são escolhidos por agente (`--model` / `--effort`; "Padrão do
Claude" não passa nada). A combinação vira um nível de senioridade, mostrado antes do
cargo na lista ("Senior · Software Engineer", ou só "Senior" sem cargo) e na tela de ausência. A pontuação é a do modelo (haiku 0, sonnet 2, opus 3, fable 4)
mais a do effort (low 0 até max 4), e o padrão conta como opus/high. Os níveis ficam assim: 7 ou
mais é **Principal**, 6 é **Staff**, 5 é **Senior**, 3 ou 4 é **Mid-level** e abaixo disso é **Junior**.

Cada agente também tem um visual em pixel art (pele, cabelo, barba, olhos,
roupa, sapatos e acessório), editado no formulário e mostrado na lista lateral.
A arte vem do [Habblaud](https://github.com/marmottajr/habblaud) (MIT), copiada
em `vendor/habblaud/` e compilada pelo `npm run build:avatar` (roda sozinho
antes do `npm start`).

## Painel do escritório

Clicar no nome do escritório na lista lateral abre o painel dele no centro, com a conversa na
direita (a setinha ▾ continua recolhendo o escritório). Tudo do escritório fica ali: tarefas, notas,
artefatos, memória do Claude, ajustes e "contratar". Esc ou × fecha o painel.

A conversa tem uma barra em cima com o avatar e o nome do funcionário (clique abre a ficha dele) e
um × que fecha a conversa, deixando o painel na tela toda. Clicar num funcionário traz a conversa de
volta. A borda entre os dois arrasta para mudar a largura. Abrir outro funcionário com o painel
aberto troca o painel para o escritório dele.

- **Topo**: a sala desenhada com as cores do escritório, saudação, nome, descrição e pasta. Clicar
  na sala abre o mapa dos escritórios já com esse escritório em foco.
- **Números**: quem está trabalhando, tarefas abertas e concluídas hoje, PRs abertos (avisa se o CI
  falha) e horas trabalhadas hoje com os tokens do dia.
- **Visão geral**: um card por funcionário com status, o que está fazendo, horas do dia e tokens.
  **Recado** manda um texto direto para ele sem abrir a conversa (entra como um pedido seu).
  Ao lado, resumo do quadro, das últimas notas e dos PRs. **Mudanças** abre o diff do funcionário.
- **Tarefas**: o quadro do escritório.
- **Notas**: a lista de notas do escritório (veja [Notas](#notas)).
- **Artefatos**: as páginas HTML de todos os funcionários do escritório, com o avatar de quem fez.
  Clique abre a página ali mesmo; 📁 abre a pasta. Quando um funcionário usa `open_page`, o painel
  abre nessa aba.
- **Linha do tempo**: o que cada funcionário fez, com hora, agrupado por dia (chegou, ferramentas,
  terminou, pediu aprovação, concluiu card, recebeu recado, saiu). Fica no aparelho, últimas 500.
- **Funcionário do mês**: pódio e ranking do mês (10 pontos por card concluído, 1 ponto a cada 15
  min trabalhados). O primeiro de cada escritório ganha uma 👑 na lista lateral.

O relógio de ponto conta 10 s a cada 10 s em que o funcionário está trabalhando (mesmo critério do
mapa) e guarda 70 dias no `data/ui.json`. O card ganha `doneAt` quando vai para Concluído.

Outros recursos ligados ao painel:

- **Paleta de comandos (⌘P)**: abre painel, quadro, notas, linha do tempo, ranking ou memória
  de qualquer escritório, fala com ou inicia um funcionário, liga o modo foco, o som e mais.
- **Modo foco**: o 🌙 na barra de baixo silencia o pulo no Dock e as notificações por 30 min, 1 h ou
  2 h (cada clique avança). A bolinha na lista e o número no Dock continuam.
- **Som**: um toque curto quando alguém termina ou chama você (Ajustes > Avisos, ou pela paleta).
- **Confete** quando um card vai para Concluído.

## Trabalho no automático

- **Fila automática** (Ajustes do escritório): quem está no escritório e livre pega sozinho o próximo
  card da coluna dele, de cima para baixo. Recorrentes e com gatilho seguem a agenda própria.
- **Aprovar sem abrir a conversa**: quando alguém pede aprovação, o card dele no painel do
  escritório e no mapa mostra o que ele quer rodar, com **Aprovar** e **Negar**. No macOS a
  notificação também traz os dois botões. Aprovar escolhe o "Yes" do menu na tela; negar escolhe o
  "No" (ele para e espera você dizer o que fazer). Pergunta comum continua pedindo a conversa.
- **Alerta de travado**: ⚠️ na lista, no painel e no mapa quando o funcionário chama a mesma
  ferramenta com a mesma coisa 5 vezes seguidas, ou passa 20 min sem nenhum sinal com a tela ainda
  mostrando que está trabalhando. Avisa uma vez por notificação e some quando ele avança.
- **Passagem de bastão** (no card, "Ao terminar"): até 4 etapas, por exemplo Ana e depois Você.
  Quando quem está com o card termina, ele vai para a coluna do próximo com a última mensagem de
  quem terminou e começa assim que o próximo ficar livre (inicia ele se estiver fora). "Você"
  encerra a sequência.
- **Expediente** (Ajustes do escritório): horário e dias da semana. No começo, quem está fora entra.
  No fim, quem está livre sai e quem está no meio de um pedido sai quando terminar. Cada ponta vale
  uma vez por dia, então dá para iniciar alguém fora do horário. Só funciona com o app aberto.

## Claude ou Codex

Cada agente escolhe a ferramenta no formulário, ao ser criado ou depois; a escolha já vem
do ajuste **Ferramenta de IA padrão**. O comando de cada uma fica nos ajustes.

Uma conversa não passa de uma ferramenta para a outra. Na troca, a sessão atual, o modelo e o
effort ficam guardados no agente (`parked`), ele começa uma conversa nova e, ao voltar, continua
a que tinha lá. Se ele está trabalhando, salvar a troca reinicia a sessão.

No Codex, as mesmas coisas funcionam por outros caminhos (`src/providers.js`):

- **Instruções**: `-c developer_instructions=...`. Ao continuar uma sessão, o Codex mantém as
  instruções com que ela começou; instruções editadas só valem numa conversa nova.
- **Hooks**: `-c hooks.<evento>=...`. Na primeira vez em cada instalação, o próprio Codex pergunta
  se você confia neles (e na pasta, se ela for nova). Escolha **Trust all and continue**. O comando
  é sempre o mesmo e pega a URL de `$MINI_OFFICE_HOOK_URL`, então a pergunta não volta. Sem confiar,
  o agente funciona, mas fica sem atividade na lista e sem "continuar a última sessão".
- **Pronto para receber tarefa**: o `SessionStart` do Codex só dispara no primeiro pedido, então o
  app espera a sequência `OSC 7501;state=idle` que ele manda ao terminal.
- **Sessão**: o Codex escolhe o id, que chega nos hooks depois do primeiro pedido. Sem pedido não
  há sessão para continuar. Os arquivos ficam em `~/.codex*/sessions/`.
- **Modelos**: a lista vem de `models_cache.json`, o cache do próprio Codex, lida ao abrir o app.
  Eles contam como opus na senioridade.
- **Tarefas em background**: o anel com o número de tarefas só existe para o Claude.

## Outra CLI

Além de Claude e Codex, um agente pode usar **Outra CLI** (Gemini CLI, Aider, Amp, Cursor...). O
comando fica no agente (ou o padrão, em Ajustes). `{model}` vira o modelo digitado no formulário (a
opção some se ele estiver vazio) e `{persona_file}` um arquivo com nome, profissão e instruções. Ex.:
`gemini -m {model}`, `aider --model {model} --read {persona_file}`, `amp`, `cursor-agent`.

Essas CLIs não mandam hooks, então o app lê o estado pelo terminal: pronto quando a saída para
depois de abrir, trabalhando depois de um Enter, terminou depois de alguns segundos sem saída. Com
isso funcionam a atividade, os avisos, o celular, o quadro e a entrega de tarefas. Não há "continuar
a última sessão" nem as ferramentas da equipe (MCP).

## Atividade e últimas tarefas

Cada sessão recebe hooks do Claude Code via `--settings` (SessionStart,
UserPromptSubmit, PreToolUse, Notification, Stop, SubagentStop). Eles mandam o evento por
`curl` para um servidor HTTP local do app (`127.0.0.1`, porta aleatória, com
token). `src/activity.js` traduz o evento numa frase com emoji, mostrada embaixo
da profissão (ex.: `🧪 Rodando testes`, `🎨 Desenhando styles.css`). Os pedidos
enviados ao agente viram as "últimas tarefas" da tela de fora do expediente;
para conversas anteriores a esse recurso, elas vêm do histórico `.jsonl` da
sessão.

Se um dia você configurar hooks próprios no `settings.json`, confira se eles
continuam rodando nas sessões do Mini Office: a documentação não garante que o
`hooks` do `--settings` soma com o do arquivo em vez de substituí-lo.

## Tarefas em background

Quando o agente deixa algo rodando em background (comando com
`run_in_background`, subagente assíncrono ou `Monitor`), aparece um anel verde
girando ao lado do nome, com a quantidade se for mais de uma. Passar o mouse
mostra quais são.

Nenhum hook avisa quando essas tarefas terminam, então `src/background.js` lê o
histórico `.jsonl` da sessão (a cada 2 segundos e a cada evento de hook, só o
que entrou desde a última leitura). A tarefa abre quando o resultado da
ferramenta traz o id dela e fecha quando chega o `<task-notification>` com
status final, ou quando o Claude chama `TaskStop`/`KillShell` para ela. Ao
iniciar ou encerrar o agente a lista zera, porque as tarefas morrem com a
sessão.

Uma tarefa parada pela interface do Claude Code (sem passar pelo `TaskStop`) não
deixa registro no histórico, então há mais duas checagens:

- **Comandos e `Monitor`**: a saída deles vai para `tasks/<id>.output`, e o
  processo da tarefa mantém esse arquivo aberto enquanto roda. A cada 5
  segundos o app pergunta ao `lsof` quem está com esses arquivos abertos; se
  ninguém estiver, a tarefa acabou. Nos primeiros 5 segundos de cada tarefa
  essa checagem não roda.
- **Subagentes**: rodam dentro do processo do Claude, então não têm arquivo
  para checar. Para eles vale o hook `SubagentStop`. Se o Claude Code não
  disparar esse hook quando o subagente é parado pela interface, o anel dele
  fica até a sessão acabar.

## Consumo das contas

O painel acima do rodapé da lista lateral mostra quanto de cada assinatura já foi usado nos
limites de 5 horas e 7 dias, e quanto falta para cada um reiniciar. A barra fica laranja a partir
de 75% e vermelha a partir de 90%. Passar o mouse na barra mostra a data do reinício e a da
última atualização; passar no nome mostra o e-mail e o plano.

O ícone de status no rodapé abre e fecha o painel. A cor dele segue o limite mais alto entre todas
as contas, então o aviso continua visível com o painel fechado.

Ao abrir o app, e depois a cada 15 minutos, `src/usage-probe.js` procura as instalações
(`~/.claude`, `~/.claude-*`, `~/.codex`, `~/.codex-*`, `$CLAUDE_CONFIG_DIR`, `$CODEX_HOME`) e
pergunta o consumo para as próprias CLIs, sem precisar de nenhum agente:

- **Claude**: `claude auth status` e `claude -p /usage`. É um comando local, sem turno de
  modelo e sem custo. O app lê o texto dessa saída, então uma mudança de formato na CLI
  aparece como "Não foi possível ler o consumo".
- **Codex**: `account/rateLimits/read` do `codex app-server`.

O app não lê credenciais nem chama a API. Com os agentes rodando, o Claude também atualiza
pelo `rate_limits` que entrega ao comando de status line: cada sessão recebe um `statusLine`
via `--settings`, que manda esses dados para o servidor local do app e não imprime nada. Se
você já tem uma status line própria no `settings.json` (de qualquer perfil ou do projeto), o
app não mexe nela e o agente não manda esses dados.

O ✎ ao lado do nome (aparece ao passar o mouse) define uma label para a conta. Labels e
últimos valores ficam em `~/Library/Application Support/mini-office/data/usage.json`.

## Avisos

Quando um agente para e espera você (pede aprovação, faz uma pergunta ou
termina o que estava fazendo), o app avisa:

- **Número no ícone do Dock**: quantos agentes estão esperando você.
- **Balão de fala 💬 pulsando** no canto do avatar do agente na lista: ele tem algo para te falar.
- **Ícone no card do agente**, do lado direito: 💬 balão laranja quando tem
  resposta nova, ✋ quando pede aprovação e 🙋 quando faz uma pergunta. Some no
  hover para dar lugar ao `⋯`.
- **Ícone pulando no Dock**, só com a janela em segundo plano: pula até você
  voltar ao app quando é pedido de aprovação ou pergunta, e uma vez só quando o
  agente terminou.
- **Notificação do sistema**, também só com a janela em segundo plano. Clicar
  nela abre o agente.

O aviso some quando você abre o agente com a janela em foco ou quando ele volta a
trabalhar. Se você já está olhando para o agente, ele não avisa.

O Electron instalado pelo npm só tem assinatura ad hoc, e o macOS recusa
notificações de apps assim (`UNErrorDomain error 1`). Quando isso acontece, o
app manda a notificação pelo `osascript`: ela aparece normalmente, mas em nome
do Editor de Scripts, e clicar nela não abre o agente. Se não aparecer nada,
libere o Editor de Scripts em Ajustes do Sistema → Notificações.

## Branch separado (worktree) e mudanças

No formulário do agente, **Trabalhar num branch separado (git worktree)** dá ao agente uma cópia
própria do repositório, num branch `mini-office/<nome>-<id>` criado a partir do branch em que a
pasta estava. Ela fica em `~/Library/Application Support/mini-office/data/worktrees/`. Se a pasta do
agente é uma subpasta do repositório, ele trabalha na mesma subpasta dentro da cópia. Assim dois
agentes na mesma pasta não brigam por arquivos, index e branch. Ligar ou desligar começa uma
conversa nova, porque a sessão fica ligada à pasta. Na primeira vez numa cópia nova o Claude
pergunta se confia na pasta (dá para responder pelo celular também).

Desligar remove a cópia se não houver nada sem commit, e o branch fica. Demitir o agente faz o mesmo.

`⋯` → **Mudanças…** mostra o que o agente mudou: a lista de arquivos e o diff. Num agente com
worktree, é tudo desde que o branch saiu da base (commits e trabalho sem commit), mais os commits
do branch. Num agente sem worktree, só o que ainda não tem commit na pasta. Os botões:

- **Commit de tudo**: `git add -A` e commit com a mensagem do campo.
- **Push**: `git push -u origin <branch>`.
- **Abrir PR**: push e `gh pr create --fill` contra o branch base, e abre o PR no navegador. Se o
  branch já tem PR, abre o que existe. Precisa do GitHub CLI logado (`gh auth login`).
- **Merge em <base>**: só com worktree. Faz `git merge --no-ff` do branch do agente na pasta
  principal. Recusa se a pasta principal não está no branch base ou tem mudança sem commit, ou se o
  agente tem trabalho sem commit. Com conflito, desfaz o merge e avisa.

## Checkpoints

A cada pedido que o agente recebe, o app tira uma foto da pasta de trabalho dele: os arquivos com
e sem commit (os ignorados pelo `.gitignore` ficam de fora). A foto é um commit solto em
`refs/mini-office/checkpoints/<agente>/`, então não mexe no branch, no index nem no stash. Se nada
mudou desde a última, não cria outra. Ficam as 40 mais novas por agente.

Em **Mudanças…**, a lista **Checkpoints** mostra uma por pedido, com o texto dele. O ↺ deixa os
arquivos e o branch como estavam naquela hora (commits do agente depois disso saem do branch).
Antes de voltar, o app tira uma foto do estado atual, então dá para desfazer voltando para ela. Se
outros agentes trabalham na mesma pasta (sem worktree), as mudanças deles voltam também.

## Scripts do escritório

Nos dados do escritório (✎):

- **Script de setup**: roda uma vez em cada worktree novo de agente, no terminal dele, antes de ele
  começar. Ex.: `npm install` e `cp "$MINI_OFFICE_ROOT/.env" .`.
- **Script para rodar o app**: `⋯` → **Rodar app** abre ele numa janela do Terminal, na pasta do agente.

Cada agente tem uma porta própria. O agente, o setup e o script de rodar recebem
`MINI_OFFICE_PORT`, `MINI_OFFICE_ROOT` (a pasta principal do repositório) e `MINI_OFFICE_AGENT`;
o de rodar recebe também `PORT`.

## Servidores MCP por agente

Nos dados do escritório (✎), **Servidores MCP desta pasta** lista os servidores que uma sessão ali
enxerga: os do `.mcp.json` da pasta e os do Claude (só desta pasta ou de todas). Cada um fica para
**Todos os agentes** ou **Só os agentes marcados**. Um servidor restrito não vai para agentes novos
do escritório: é preciso marcar quem pode usar. Ex.: o WhatsApp só para a Nena.

Para quem não tem acesso, a sessão recebe pelo `--settings` uma regra `deny` de `mcp__<servidor>`
(as ferramentas dele somem) e, se o servidor vem do `.mcp.json`, `disabledMcpjsonServers` (ele nem
conecta). Os arquivos da pasta e do Claude não mudam. Quem já está no escritório precisa reiniciar
para valer, e o app oferece reiniciar na hora (a conversa continua). Vale para agentes do Claude.

## Bloqueios de ferramentas

Regras de deny do Claude Code, uma por linha (`WebFetch`, `Bash`, `Write`, `Read(~/.ssh/**)`...), em
dois níveis:

- nos dados do escritório (✎), **Bloqueios de ferramentas** vale para **todos os agentes da pasta**;
- nos ajustes de cada agente, o campo de mesmo nome vale **só para ele** e soma com o do escritório.

As regras vão para a sessão de cada agente pelo `--settings`.

Um `.claude/settings.json` na pasta vale para qualquer sessão aberta ali, e no Claude Code um deny
vence qualquer permissão, então ele não deixa liberar um agente só. Os dois campos têm o botão
**Trazer N regras do .claude/settings.json da pasta**, que copia as regras de deny de lá; ao salvar,
elas saem do arquivo (o resto dele fica igual) e passam a valer só pelo app. Ex.: na pasta da Nena, que
lê o WhatsApp, os bloqueios de internet e terminal ficam nos ajustes dela, e os outros agentes da pasta
usam a internet. Quem está trabalhando precisa reiniciar para valer, e o app oferece reiniciar na hora.

## Consumo de tokens

A tela de fora do escritório e o celular mostram quanto o agente gastou hoje, nos últimos 7 dias e
no total, somando todas as sessões dele (o app guarda a lista). Cada card que termina mostra os tokens
da execução dele. A conta é entrada nova + saída + escrita no cache, lida do histórico das sessões
(`message.usage` no Claude, `token_count` no Codex). A leitura do cache fica de fora, porque é grande
e barata. Não há valor em dólar.

## Busca no histórico

A busca do topo (`⌘K`), a partir de 3 letras, procura também nos pedidos e respostas de todas as
sessões de todos os agentes e nos cards (título e detalhes), sem diferença de acento ou maiúscula.
Clicar num resultado abre o agente ou o quadro.

## Celular

Em **Ajustes → Celular** você liga o acesso pelo celular e aparece um QR code. Leia com a câmera
e a página abre já pareada, no Wi-Fi ou no 4G, sem instalar nada no Mac nem no celular. No iPhone,
**Compartilhar → Adicionar à Tela de Início** abre ela como um app.

Como conecta: no GitHub Pages (`https://leandrocoder.github.io/mini-office/app/`, publicado pelo
workflow `.github/workflows/pages.yml`) fica só o carregador (`src/remote/index.html`, `loader.js`):
ele pareia e conecta. A interface (`src/remote/ui`) vem dentro do app e o celular baixa do Mac pela
rota `/api/ui` depois de conectar (`src/remote-ui.js`). O celular guarda a interface e o Mac só manda
de novo quando ela muda, então a tela do celular é sempre a do app instalado, sem esperar deploy. No
fim da lista de agentes aparece a hora e o commit do build do app. O QR code leva o
id do Mac no servidor de signaling e o token de acesso no `#` do link, que não sai do celular. O
Mac (uma janela invisível, `src/remote-host`) e o celular se encontram no servidor público do PeerJS
(`0.peerjs.com`) e abrem um data channel WebRTC direto, cifrado com DTLS. Quando a rede não deixa a
conexão direta, os dados passam cifrados pelo relay TURN do PeerJS. A API (`src/remote.js`) é a
mesma de antes, só que pelo data channel.

Mudou só a interface (`src/remote/ui`)? Basta reinstalar o app. Mudou o carregador? Publique no
Pages (push na `main`). Se o contrato do `MoLoader` mudar, aumente `LOADER_VERSION` no `loader.js` e
`MIN_LOADER` no `src/remote-ui.js`: o carregador velho mostra "recarregue a página".

Para testar a página sem publicar: `npm run build:site`, sirva a pasta `site/` em `http://localhost`
(o microfone e o WebCrypto pedem HTTPS ou localhost) e abra o app com
`MINI_OFFICE_REMOTE_URL=http://localhost:<porta>/app/ npm start`.

Na página:

- **Agentes**: a lista por escritório, com o que cada um está fazendo. Quem está esperando você
  (aprovação, pergunta ou menu aberto na tela) sobe para **Esperando você**, e a página vibra e avisa
  quando alguém novo entra ali.
- **Um agente**: a ferramenta que ele quer usar (o comando, o arquivo), as opções do menu aberto
  como botões, a tela do terminal, teclas (`↑` `↓` `⏎` `Esc` `Tab` `⇧Tab` `^C`) e um campo de texto.
  **Enviar** manda o texto como um pedido seu (cola e aperta Enter, como uma tarefa do quadro);
  **Só digitar** escreve no terminal sem Enter, para responder um "Other" de uma pergunta. O 🎤
  ao lado transforma a fala em texto no campo, ao vivo (reconhecimento de fala do navegador); você
  confere e toca em **Enviar**. Fora do escritório, dá para iniciar o trabalho ou continuar a
  última sessão.
- **Contratar e editar**: o **+** na lista abre o formulário de agente novo e o ⋮ de um agente tem
  **Editar agente**. Dá para mudar visual, nome, profissão, instruções, ferramenta, modelo, effort e
  o comando de outro CLI. Pasta, worktree e bloqueios ficam só no app desktop: o agente novo entra num
  escritório que já existe (o worktree segue o padrão dos ajustes) e já começa trabalhando, como no
  app. Se a edição pedir reinício, o app reinicia a sessão sozinho.
- **Quadro**: os cards pendentes de cada escritório, com **Iniciar tarefa** nos que estão na coluna
  de um agente.

Como uma opção é escolhida: o app lê a tela do terminal (uma cópia invisível dele no processo
principal, `src/screens.js`, com `@xterm/headless`) e acha o menu aberto (`src/menu.js`). Ao tocar
numa opção, ele anda com as setas até ela, confere na tela que o cursor chegou lá e só então manda o
Enter. Um Enter direto escolheria a opção marcada, que nem sempre é a de cima: no "confiar nesta
pasta?" do Claude Code a marcada é **No, exit**. Se a tela mudar no meio, a escolha é cancelada e a
página avisa. Funciona com os menus do Claude Code (aprovação, perguntas, menus sem número) e do Codex.

Segurança:

- O token nunca passa pela rede. Quando o canal abre, o Mac manda um nonce, o celular responde com
  um HMAC do token sobre os nonces e os fingerprints DTLS das duas pontas, e o Mac responde com o
  HMAC dele. Sem o token não entra, e o celular só manda pedidos depois de conferir a prova do Mac.
  Se o signaling trocasse os SDPs para ficar no meio, os fingerprints vistos de cada lado seriam
  outros e as provas não bateriam.
- O token e o id do Mac ficam em `~/Library/Application Support/mini-office/data/remote.json`.
  **Gerar código novo** troca o token e derruba na hora quem estava conectado.
- Depende dos servidores gratuitos do PeerJS para os dois se encontrarem (e do relay quando a rede
  bloqueia a conexão direta). Se eles caírem, o celular não conecta até voltarem.

Limites: a página só recebe avisos enquanto está aberta (sem notificação push com o celular
bloqueado) e precisa da janela do Mini Office aberta no Mac para iniciar um agente que está fora.

## Tarefa atual

Em `⋯` → **Tarefa atual…** você põe uma tag no agente com um texto e, se quiser, um
link (ex.: o card no Linear ou o PR). A tag aparece no card da lista e na tela de
ausência, e clicar nela abre o link no navegador. Se você colar só o link no campo
da tarefa, o texto é sugerido a partir dele. A tag fica salva junto com o agente e
não reinicia a sessão.

## Eu

Você também tem um avatar, no rodapé da lista lateral. Clicar nele abre o editor de nome e
aparência. Na primeira vez o nome é o primeiro nome da sua conta do macOS e a aparência é sorteada.
Os dados ficam no `data/app.json` e valem para todos os escritórios.

## Quadro de tarefas

Cada escritório tem um quadro próprio, aberto pelo ícone de colunas no cabeçalho dele
(aparece ao passar o mouse). As colunas são **A fazer**, uma para cada agente da pasta e
**Concluído**. Digite na caixa de **A fazer** e aperte `Enter` para criar uma tarefa,
arraste para mudar de coluna ou de posição, dê dois cliques para editar. `Esc` ou clicar
num agente fecha o quadro.

Os chips acima das colunas filtram o quadro: clique em você ou em um ou mais agentes para ver
só as colunas deles, e em **Todos** para voltar. **A fazer** e
**Concluído** continuam sempre visíveis e completos, porque um card nessas colunas não guarda
de qual agente veio. O filtro vale para cada escritório enquanto o app está aberto.

Ao lado de **A fazer** fica a coluna **Base de carbono**, a do humano, com seu nome e seu avatar.
Como você não pertence a uma pasta, ela aparece no quadro de todos os escritórios. Arraste um card
para ela para atribuir a tarefa a você. Ela não tem **Iniciar tarefa**: quando terminar, mova o
card para **Concluído**.

Arrastar para a coluna de um agente só registra quem vai fazer. Para ele começar, clique
em **Iniciar tarefa** no card: o título e os detalhes chegam ao agente como um pedido seu. Se ele estiver
fora do escritório, o app inicia uma sessão nova antes. A entrega é recusada, com um aviso,
se ele estiver parado numa aprovação ou pergunta sua. Mudar o card de coluna libera o botão
de novo, e mover para **Concluído** continua manual.

Se o agente for demitido, as tarefas dele voltam para **A fazer**. Um escritório sem agentes
continua na lista enquanto tiver tarefa pendente (qualquer card fora de **Concluído**) ou notas
do projeto. No lugar dos agentes aparece **Tarefas pendentes**, **Notas** ou **Tarefas pendentes e
notas**: com tarefas, clicar abre o quadro; só com notas, abre as notas. Quando não sobra nada, ele
sai da lista ao fechar o quadro ou as notas. Os cards concluídos continuam salvos e voltam a
aparecer se um agente entrar nessa pasta. O quadro fica salvo no
`board.json` do escritório, e acompanha a pasta se ela for renomeada.

Um clique no card abre a tarefa, com o título e um texto longo de detalhes (até 100 mil caracteres).
Dois cliques renomeiam direto no card. Um card com detalhes mostra um ícone de linhas.

### Estado dos cards

Um card entregue a um agente (**Iniciar tarefa**, tarefa recorrente ou `send_task`) mostra o
estado da execução, atualizado pelos hooks: **Na fila** (o agente ainda está terminando outro
pedido), **Em andamento**, **Esperando você** (aprovação ou pergunta), **Terminou, revisar** e
**Parou** (a sessão acabou antes). O pedido é reconhecido pelo texto quando chega ao agente, então
um card entregue no meio de outro pedido só começa quando o Claude pega ele da fila. Mover para
**Concluído** continua manual; mover para outra coluna limpa o estado.

### Gatilhos do GitHub

No card, **Rodar quando…** faz a tarefa rodar sozinha quando algo acontece no GitHub, no repositório
do escritório: **a CI falhar num PR meu** (de novo a cada commit novo do PR), **um PR pedir minha
revisão** ou **uma issue for atribuída a mim**. O app consulta o `gh` a cada 5 minutos. A primeira
consulta só registra o que já existe; o que aparecer depois vai para o agente da coluna, junto com o
título e o link do evento, quando ele estiver livre (como nas recorrentes). O card mostra se está
vigiando, quantos eventos estão na fila ou o erro (ex.: `gh` não logado).

### Tarefas recorrentes

Para uma tarefa rodar sozinha a cada x tempo, abra o card e marque **Repetir esta tarefa**. Escolha o
intervalo (minutos, horas, dias ou semanas) e a **Próxima execução**, que também define o horário das
seguintes: com "a cada 1 dia" e próxima às 09:00, ela roda todo dia às 09:00. Depois arraste o card
para a coluna de um agente. O card não sai da coluna depois de executar, e **Executar agora** roda
na hora sem mudar a agenda.

Quem controla é o app, então a agenda só anda com ele aberto e com o Mac acordado. Regras:

- **Agente fora do escritório:** o app inicia uma sessão nova, como no **Iniciar tarefa**. Rodando, a
  tarefa entra na mesma conversa, que vai acumulando contexto.
- **Agente ocupado:** a tarefa espera ele terminar o pedido atual, responder uma aprovação sua ou
  você terminar de digitar no terminal dele. Execuções nunca se sobrepõem. Se você interromper o
  agente com `Esc`, a espera pode durar até 10 minutos, porque o Claude Code não avisa a interrupção.
  Um rascunho seu segura a entrega por até 5 minutos; depois disso ele iria junto com a tarefa.
- **App fechado ou Mac dormindo:** o que venceu nesse tempo roda uma vez ao voltar, não uma para cada
  horário perdido.
- **Falha na entrega** (pasta sumiu, agente não ficou pronto): o card mostra o motivo, você recebe um
  aviso e o app tenta de novo a cada 10 minutos, sem mudar o horário das próximas.
- **Pausar:** mova o card para **A fazer**, **Base de carbono** ou **Concluído**. Ao voltar para um
  agente, o que passou nesse meio tempo não roda. Para desligar, desmarque **Repetir esta tarefa**.

A agenda fica no próprio card, no `board.json`.

## Onde os dados ficam

Tudo que o app grava fica numa pasta só, `~/Library/Application Support/mini-office/data/`
(no Windows, `%APPDATA%\mini-office\data\`; no Linux, `~/.config/mini-office/data/`), em JSON e
Markdown que dá para abrir em qualquer editor:

```
data/
  settings.json               ajustes
  app.json                    seu perfil e a ordem dos agentes e escritórios
  agents/<id>.json            um agente
  offices/<hash>/office.json  nome, descrição e notas do escritório
  offices/<hash>/board.json   cards do quadro
  task-details/<cardId>.md    texto longo de cada tarefa, em texto puro
  ui.json                     painel: timeline, horas trabalhadas, larguras, aba aberta
  usage.json                  consumo das contas
  remote.json                 token do acesso pelo celular
  artifacts/<agentId>/        páginas que os agentes geram
  uploads/<agentId>/          arquivos mandados pelo celular
  personas/<agentId>.md       persona da "Outra CLI"
  worktrees/                  worktrees dos agentes
  corrupt/                    arquivos que não deu para ler
```

O resto da pasta `mini-office/` (Cache, Local Storage, GPUCache...) é do Electron e não guarda dados
seus. Para fazer backup, basta copiar a `data/`. As conversas com os agentes ficam no Claude Code
(`~/.claude/projects/`), fora do app.

Versões antigas guardavam esses arquivos soltos em `mini-office/` e os agentes em `mini-office/store/`.
Na primeira abertura o app move tudo para `data/`. Worktrees antigas ficam onde estão, porque o git
guarda o caminho delas; as novas já vão para `data/worktrees/`.

Salvar regrava só os arquivos que mudaram. Um arquivo ilegível vai para `data/corrupt/`, o app avisa
e carrega todo o resto. Na primeira abertura, o antigo `agents.json` é convertido e fica guardado como
`agents.json.v1.bak`. Se a conversão falhar, o app continua usando o `agents.json` e tenta de novo na
próxima abertura.

## Notas

Cada escritório tem uma lista de notas, na aba **Notas** do painel do escritório. Cada nota mostra
o avatar de quem escreveu (você ou um funcionário); a primeira linha vira o título. **+ Nova nota**
cria uma nota sua, e uma nota nova deixada vazia some. As bolinhas em cima da lista filtram por
autor. `⋯` → **Notas…** no card do funcionário abre a lista já filtrada nas notas dele. Salva
sozinho enquanto você digita.

As notas ficam no `office.json` do escritório, acompanham a pasta se ela for renomeada e continuam
lá se o autor for demitido. As notas antigas (um texto por projeto e um por agente) viram notas da
lista na primeira abertura, com o autor certo.

## Memória do Claude

O ícone de arquivo no cabeçalho do escritório abre a memória que o Claude Code guardou
para a pasta dele (`<perfil>/projects/<pasta>/memory`), em todos os perfis (`~/.claude`,
`~/.claude-personal`...). À esquerda fica a lista na ordem do `MEMORY.md`, com nome,
descrição e tipo; memórias citadas no índice sem arquivo aparecem apagadas, e as que
não estão no índice vão para o fim. À direita, o arquivo inteiro como no editor do VS Code,
com cores no Markdown e números de linha (não é preview). Só leitura. A tela atualiza
sozinha quando os arquivos mudam, e o ↻ recarrega.

## Barra de cima

A barra de cima segura a janela para arrastar. À esquerda ficam **voltar** e
**avançar** (`⌘[` e `⌘]`), que andam pelos agentes na ordem em que você abriu.

No meio fica a busca de agentes (`⌘K` ou `Ctrl+K`), por nome, profissão, escritório e
tarefa atual. Digite o nome e aperte `Enter` para abrir o agente; `↑`/`↓` escolhe outro
resultado e `Esc` fecha.

## Equipe: agentes passando tarefas

Cada agente recebe estas ferramentas do Mini Office (MCP, sem pedir aprovação):
- `list_agents`: lista os colegas, inclusive os que estão fora do escritório;
- `send_task`: passa uma tarefa para um colega. Se ele estiver fora, o app inicia
  uma conversa nova e envia. A tarefa começa direto e vira um card na coluna dele no quadro
  ("de <quem pediu>"). Quando ele termina, quem pediu recebe a resposta final dele como um
  pedido novo, começando com `[Mini Office reply]`. A resposta espera quem pediu ficar livre
  (sem pedido em andamento, sem pergunta sua aberta, sem rascunho seu no campo). Com
  `reply: false`, não volta nada. Se o colega sair do escritório antes de terminar, quem pediu
  fica sabendo.
- `add_task`: cria um card na coluna To-do do quadro do escritório do agente, com
  título e detalhes opcionais em Markdown, sem começar a tarefa. Devolve o id do card;
- `list_tasks`: lista os cards e as colunas do quadro do escritório, com id, título,
  coluna, detalhes e datas;
- `update_task`: muda o título e/ou os detalhes de um card;
- `move_task`: move um card para To-do, Feito, a coluna do humano ou a de um agente.
  Mover para a coluna de um agente não começa a tarefa;
- `delete_task`: apaga um card e os detalhes dele;
- `read_notes` / `edit_notes`: leem e escrevem as notas do escritório (ou de outro
  escritório pela pasta). Sem `note_id`, `edit_notes` cria uma nota nova com o agente
  como autor; com `note_id` troca o texto todo, acrescenta no fim ou apaga (texto
  vazio). Em Ajustes → Agentes você escolhe se o agente mexe só nas notas que ele
  escreveu, em todas do escritório dele ou nas de qualquer escritório.
- `set_current_task`: define a tarefa atual (texto curto + link opcional) que aparece
  embaixo do nome de um agente. Sem `agent_id` é a do próprio agente; com o id, a de
  um colega. Texto e link vazios limpam.

Em **Ajustes → Agentes** você escolhe se cada agente enxerga todos os agentes ou só
os da mesma pasta, e quais notas ele pode ler e editar: só as próprias; as próprias e
as do projeto (padrão); também as dos outros agentes do projeto; ou também as de
outros projetos e dos agentes de lá. Agentes que já estavam rodando quando essas ferramentas entraram
precisam reiniciar para recebê-las.

Para não virar uma corrente, um agente cujo último pedido veio de outro agente não
pode passar a tarefa adiante. A entrega também é recusada, e quem enviou fica sabendo,
quando o colega está parado numa aprovação ou pergunta sua, porque o Enter da
tarefa responderia a ela.

## Rodar

```sh
npm install
npm start
```

Para gerar o `.app` e instalar em `/Applications` (fecha o app aberto, troca pelo novo e reabre),
numa janela separada do Terminal:

```sh
./build.sh              # build de dev
./build-production.sh   # build protegido
```

O build de dev não protege o código e grava um `dev.json` no app com a pasta `src/remote/ui`
do repositório. O app lê a interface do celular de lá, então mudar o `app.js` ou o `styles.css`
dela só pede recarregar a página no celular, sem build. O build de produção não tem esse arquivo
e lê só a interface que vem no app.

Por baixo eles chamam `npm run install:app` e `npm run install:app:production`. O `npm run package`
e o `npm run package:production` só geram o app em `dist/` (`scripts/package.js`). O `node-pty`
fica fora do `app.asar` porque o `spawn-helper` precisa ser um arquivo de verdade.

### Proteção do build

O código é proprietário (ver `LICENSE`). O `npm run package:production` protege o app:

- **Bytecode**: os arquivos do processo principal (`src/*.js`) viram bytecode V8 (`.jsc`, com o
  `bytenode`), compilado pelo próprio Electron. No app só ficam os `.jsc` e um stub que carrega cada um.
- **Ofuscação**: renderer, preloads e a janela do celular vão ofuscados (`javascript-obfuscator`).
  A interface do celular (`src/remote/ui/app.js`) vai ofuscada no app, e o carregador no GitHub
  Pages também (`npm run build:site`).
- **Electron Fuses**: não roda como Node (`ELECTRON_RUN_AS_NODE`), ignora `NODE_OPTIONS` e
  `--inspect`, só carrega o app do `app.asar` e confere o digest dele ao abrir. Se alguém mudar
  um byte do `app.asar`, o app não abre (`ASAR Integrity Violation`), mesmo reassinando.
- **Assinatura ad-hoc** (sem Developer ID por enquanto). Quem baixar pelo navegador precisa liberar
  em Ajustes do Sistema → Privacidade e Segurança → **Abrir mesmo assim** na primeira vez.

No fim, o script abre o app empacotado num perfil temporário (`MINI_OFFICE_SMOKE=<pasta>`), confere
se a janela e a janela invisível do celular carregaram sem erro e falha o build se não.

Nada disso deixa o código impossível de ler, só caro. A proteção de verdade é a licença.

## Uso

- `+` ou `⌘T`: novo agente (nome, profissão, pasta e instruções)
- `⋯` no agente: Editar, Finalizar expediente (encerra a sessão do Claude e
  mantém o agente na lista) e Demitir (tira o agente da lista)
- Duplo clique: inicia uma sessão nova se o agente estiver fora do escritório; se já estiver
  trabalhando, edita o agente
- `⌘,`: ajustes
- `⌘K` ou `Ctrl+K`: buscar um agente; `⌘[` / `⌘]`: voltar e avançar entre agentes
- Agente fora do expediente mostra "não está no escritório", o botão
  **Iniciar trabalho** (conversa nova) e o link **Continuar a última sessão**;
  o Claude só sobe quando você clica em um deles
- Arrastar arquivos para o terminal: cola o caminho escapado
- `Shift+Enter`: nova linha no prompt do Claude Code

## Idiomas

O app vem em inglês e pode ser trocado para português ou espanhol em
**Ajustes → Geral → Idioma**. A troca vale na hora, sem reiniciar as sessões.

Cada idioma é um arquivo em `src/locales/<código>.json`, com chaves simples
(`"menu.fire": "Fire"`). `{nome}` no texto é trocado pelo valor na hora de
mostrar (`"away.title": "{name} is not in the office"`). O `en.json` é o
padrão: chave que faltar em outro idioma aparece em inglês.

Para incluir um idioma novo, copie o `en.json` para `<código>.json` (ex.:
`fr.json`), troque o `_meta` (`name` aparece no seletor, `locale` formata datas
e horas) e traduza os valores. Ele aparece sozinho na lista de idiomas.

Todo texto novo precisa entrar em **todos** os arquivos de idioma. No HTML, use
`data-i18n` (texto), `data-i18n-title`, `data-i18n-placeholder`,
`data-i18n-aria-label` ou `data-i18n-html`; no código, `t('chave', { ... })`.
O `npm run check:i18n` confere se todos os idiomas têm as mesmas chaves e se
toda chave usada no código existe. Ele roda sozinho antes do `npm run package`
e barra o build se faltar alguma.

O texto que o app manda para o Claude junto com as instruções do agente
(`persona.*`) também segue o idioma escolhido.

## Ajustes

O ⚙︎ no topo da lista (ou `⌘,`) abre os ajustes do app:

- **Agentes**: os comandos do Claude e do Codex, a ferramenta, a pasta sugerida para novos
  agentes e o modelo/effort que já vêm escolhidos no formulário de novo agente.
- **Terminal**: fonte, tamanho, linhas de histórico e cursor piscando. Muda na
  hora em todos os terminais abertos.
- **Geral**: idioma e **Manter o Mac acordado** enquanto houver tarefas recorrentes ou com gatilho
  na coluna de um agente (impede só o sono por inatividade; fechar a tampa ainda faz dormir).
- **Git**: se agentes novos já começam num branch separado, a pasta dos worktrees (vale para
  cópias novas), o prefixo do branch (`mini-office/` por padrão; vale para branches novos), abrir
  PRs como rascunho, e se o app tira um checkpoint a cada pedido e quantos guarda por agente.
- **Celular**: liga o acesso pelo celular e mostra o QR code.
- **Avisos**: liga ou desliga o número no Dock, o ícone pulando e a notificação
  do sistema. O balão 💬 no avatar e o ícone no card aparecem sempre.

Os ajustes ficam em `~/Library/Application Support/mini-office/data/settings.json`.
**Restaurar padrões** volta para os valores do `config.json`.

### `config.json`

Valores iniciais dos ajustes (vale o que não foi mudado na tela de ajustes):

- `agentCommand`: comando que cada agente executa ao abrir. `{args}` é trocado
  pelos argumentos do agente (nome, instruções, sessão). Roda dentro de um zsh
  interativo, então aliases e funções do `.zshrc` funcionam.
- `defaultCwd`: pasta sugerida no seletor.

## Estrutura

- `src/main.js`: janela, PTYs e IPC (processo principal)
- `src/i18n.js` e `src/locales/*.json`: idiomas do app
- `scripts/check-i18n.js`: confere se todos os idiomas têm as mesmas chaves
- `src/mcp.js`: servidor MCP mínimo das ferramentas da equipe
- `src/remote.js`, `src/remote-ui.js` e `src/remote/`: servidor, carregador (`src/remote/`) e interface (`src/remote/ui`) do acesso pelo celular
- `src/tokens.js`, `src/checkpoints.js`, `src/triggers.js`, `src/search.js`: consumo, checkpoints, gatilhos do GitHub e busca no histórico
- `src/runs.js`: execuções acompanhadas (estado dos cards e resposta do `send_task`)
- `src/worktrees.js`: worktree por agente, diff, commit, push, PR e merge
- `src/screens.js` e `src/menu.js`: cópia da tela de cada terminal e leitura do menu de opções aberto
- `src/background.js`: tarefas em background de cada agente (lidas do histórico da sessão)
- `src/preload.js`: ponte segura entre a interface e o processo principal
- `src/renderer/`: interface (lista lateral + xterm.js)
- `build/icon.png` e `build/icon.icns`: ícone do app (o `.png` vai para o Dock no `npm start`; o `.icns` é o ícone do app empacotado)
- `src/renderer/assets/logo.png`: logo do topo do menu lateral
- `docs/`: landing page do projeto, publicada no GitHub Pages (só em inglês; não entra no app)
- `scripts/postinstall.js`: baixa o Electron e corrige a permissão do
  `spawn-helper` do node-pty (o npm 11 bloqueia scripts de instalação)
