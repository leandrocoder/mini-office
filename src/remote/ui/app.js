/* global HabblaudAvatar, MoLoader */
// Interface da página do celular. Vem do Mac pela rota /api/ui e o carregador
// (src/remote/loader.js, no GitHub Pages) monta na página depois de conectar. Toda conversa
// com o Mac passa pelo MoLoader: api(), eventos ao vivo e o estado da conexão.
'use strict';

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');
const connEl = document.getElementById('conn');
const tabsEl = document.getElementById('tabs');
const toastEl = document.getElementById('toast');
const addBtn = document.getElementById('add');

let strings = {};
let state = null; // { me, agents, offices, officeNames }
// offices (lista) | office (cwd, tab: agents | board | notes) | agent (id) | form (id; sem id = contratar, cwd = escritório já escolhido)
let route = { name: 'offices' };
let detail = null; // dados do agente aberto
let boards = null;
let wrapLines = true;
let draft = '';
let started = false; // já recebeu o hello e montou a tela

function storage(fn) {
  try {
    return fn(window.localStorage);
  } catch {
    return null;
  }
}

// ---------- Textos ----------

function t(key, vars) {
  const text = strings[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : text;
}

// ---------- Conexão com o Mac (pelo carregador) ----------

const api = (path, body) => MoLoader.api(path, body);

function setConn(on) {
  connEl.className = `conn ${on ? 'on' : 'off'}`;
  connEl.title = on ? t('remote.connected') : t('remote.disconnected');
}

// Ação com aviso do resultado: erro conhecido vira uma frase.
async function act(path, body, okText) {
  const result = await api(path, body);
  if (result.error) toast(t(`remote.err.${result.error}`), true);
  else if (okText) toast(okText);
  return result;
}

// ---------- Eventos ao vivo ----------

function handleEvent(event, payload) {
  if (event === 'agents') {
    loadState();
    if (route.name === 'card') loadCard(); // the agent's activity is the card's progress
  } else if (event === 'screen' && route.name === 'agent' && payload?.id === route.id) loadDetail();
  else if (event === 'screen') stateSoon(); // um menu pode ter aberto na tela de alguém
  else if (event === 'boards' && isTab('board')) loadBoards();
  else if (event === 'boards' && route.name === 'card') loadCard();
  else if (event === 'notes' && isTab('notes') && payload?.cwd === route.cwd) loadNotes();
}

const isTab = (tab) => route.name === 'office' && route.tab === tab;

// ---------- Dados ----------

const needsYou = (a) => a.running && (a.waiting || a.menu || a.attention === 'approval' || a.attention === 'question');

let lastWaiting = new Set();
let primed = false; // a primeira leitura só registra quem já estava esperando

// Tabs whose extension is off in the app (Tasks: the board, Notes: the notes) dont show here.
function paintHiddenTabs() {
  const hidden = new Set(state?.hiddenTabs || []);
  for (const b of tabsEl.querySelectorAll('button')) b.hidden = hidden.has(b.dataset.tab);
  if (route.name === 'office' && hidden.has(route.tab)) go({ ...route, tab: 'agents' }, { replace: true });
}

async function loadState() {
  const next = await api('/api/state');
  if (next.error) return;
  state = next;
  paintHiddenTabs();
  // Alguém começou a esperar você: vibra e avisa (com a página aberta).
  const waiting = new Set(state.agents.filter(needsYou).map((a) => a.id));
  const fresh = [...waiting].filter((id) => !lastWaiting.has(id));
  if (fresh.length && primed) {
    const a = state.agents.find((x) => x.id === fresh[0]);
    navigator.vibrate?.([120, 60, 120]);
    if (route.name !== 'agent' || route.id !== a.id) toast(t('remote.needsYou', { name: a.name }));
  }
  lastWaiting = waiting;
  primed = true;
  document.title = waiting.size ? `(${waiting.size}) Mini Office` : 'Mini Office';
  if (route.name === 'offices') renderOffices();
  if (route.name === 'office') {
    titleEl.textContent = officeLabel(route.cwd);
    if (route.tab === 'agents') renderOfficeAgents();
  }
  if (route.name === 'agent') loadDetail();
}

// No máximo uma leitura da lista por segundo por causa da tela.
let stateTimer = null;
function stateSoon() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    loadState();
  }, 1000);
}

let detailBusy = false;
let detailAgain = false;

async function loadDetail() {
  if (route.name !== 'agent') return;
  if (detailBusy) {
    detailAgain = true;
    return;
  }
  detailBusy = true;
  try {
    const id = route.id;
    const data = await api(`/api/agents/${encodeURIComponent(id)}`);
    if (route.name === 'agent' && route.id === id) {
      if (data.error === 'notFound') return go({ name: 'offices' });
      if (data.error) return;
      detail = data;
      renderAgent();
    }
  } finally {
    detailBusy = false;
    if (detailAgain) {
      detailAgain = false;
      loadDetail();
    }
  }
}

async function loadBoards() {
  const next = await api('/api/boards');
  if (next.error) return;
  boards = next;
  if (isTab('board')) renderBoard();
}

function refreshAll() {
  loadState();
  if (isTab('board')) loadBoards();
  if (route.name === 'card') loadCard();
  if (isTab('artifacts')) loadArtifacts();
  if (isTab('notes')) loadNotes();
}

// ---------- Navegação ----------

function go(next, { push = true, replace = false } = {}) {
  flushNotes();
  notesDom = null;
  stopVoice();
  detail = null;
  agentDom = null;
  pendingSent = [];
  clearAttachments();
  view.classList.remove('chat-view', 'terminal-mode', 'artifact-view');
  cardInfo = null;
  document.body.classList.remove('with-composer');
  document.querySelector('.top .agent-head')?.remove();
  titleEl.classList.remove('hidden');
  topBar.append(connEl); // volta para o canto da barra (no chat ela fica na foto)
  menuOpen = false;
  route = next;
  if (replace) history.replaceState(next, '');
  else if (push) history.pushState(next, '');
  const inOffice = next.name === 'office';
  backBtn.classList.toggle('hidden', next.name === 'offices');
  tabsEl.classList.toggle('hidden', !inOffice);
  addBtn.classList.toggle('hidden', !(next.name === 'offices' || (inOffice && next.tab === 'agents')));
  agentForm = null;
  for (const b of tabsEl.querySelectorAll('button')) b.classList.toggle('on', inOffice && b.dataset.tab === next.tab);
  if (next.name === 'offices') {
    titleEl.textContent = 'Mini Office';
    renderOffices();
  } else if (inOffice) {
    titleEl.textContent = officeLabel(next.cwd);
    if (next.tab === 'board') {
      renderBoard();
      loadBoards();
    } else if (next.tab === 'notes') {
      renderNotes();
      loadNotes();
    } else if (next.tab === 'artifacts') {
      renderArtifacts();
      loadArtifacts();
    } else renderOfficeAgents();
  } else if (next.name === 'agent') {
    const a = agentById(next.id);
    titleEl.textContent = a?.name || '';
    draft = '';
    view.replaceChildren(spinner());
    loadDetail();
  } else if (next.name === 'card') {
    titleEl.textContent = t('remote.task');
    renderCard();
    loadCard();
  } else if (next.name === 'cardForm') {
    titleEl.textContent = next.id ? t('remote.editTask') : t('remote.newTask');
    view.replaceChildren(spinner());
    renderCardForm();
  } else if (next.name === 'artifact') {
    renderArtifact();
  } else if (next.name === 'artifactForm') {
    renderArtifactForm();
  } else if (next.name === 'form') {
    titleEl.textContent = t(next.id ? 'form.editTitle' : 'form.newTitle');
    view.replaceChildren(spinner());
    loadForm(next.id);
  }
  window.scrollTo(0, 0);
}

window.addEventListener('popstate', (ev) => go(ev.state || { name: 'offices' }, { push: false }));
backBtn.addEventListener('click', () => history.back());
addBtn.addEventListener('click', () => go(route.name === 'office' ? { name: 'form', cwd: route.cwd } : { name: 'form' }));
// Trocar de aba não entra no histórico: o voltar sai do escritório.
tabsEl.addEventListener('click', (ev) => {
  const tab = ev.target.closest('button')?.dataset.tab;
  if (tab && route.name === 'office' && tab !== route.tab) go({ ...route, tab }, { replace: true });
});

const agentById = (id) => state?.agents.find((a) => a.id === id);

// ---------- Elementos ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// replaceChildren escreve "null" na tela; isto pula os filhos vazios.
function fill(node, ...children) {
  node.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

function shortTokens(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

const spinner = () => el('div', { class: 'empty', text: '…' });

// Senioridade a partir do modelo e do effort, a mesma conta do app (src/renderer/renderer.js).
const MODEL_POINTS = { haiku: 0, sonnet: 2, opus: 3, fable: 4, '': 3 };
const EFFORT_POINTS = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4, '': 2 };
function seniority(a) {
  const pts = (MODEL_POINTS[a.model || ''] ?? 3) + (EFFORT_POINTS[a.effort || ''] ?? 2);
  const key = pts >= 7 ? 'principal' : pts >= 6 ? 'staff' : pts >= 5 ? 'senior' : pts >= 3 ? 'mid' : 'junior';
  return t(`level.${key}`);
}

const avatarCache = new Map();
function avatar(appearance, cls = 'avatar') {
  const box = el('div', { class: cls });
  if (typeof HabblaudAvatar === 'undefined') return box;
  const key = JSON.stringify(appearance || null);
  let url = avatarCache.get(key);
  if (!url) {
    try {
      const a = appearance ? HabblaudAvatar.normalizeAppearance(appearance) : HabblaudAvatar.randomAppearance();
      url = HabblaudAvatar.bustCanvas(a, 3).toDataURL();
      avatarCache.set(key, url);
    } catch {
      return box;
    }
  }
  box.append(el('img', { src: url, alt: '' }));
  return box;
}

let toastTimer = null;
function toast(text, error = false) {
  toastEl.textContent = text;
  toastEl.className = `toast${error ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3500);
}

function statusLine(a) {
  if (!a.running) return t('remote.away');
  if (a.attention === 'approval' || ((a.waiting || a.menu) && a.attention !== 'question')) return `✋ ${t('remote.wantsApproval')}`;
  if (a.attention === 'question') return `🙋 ${t('remote.hasQuestion')}`;
  if (a.activity) return `${a.activity.emoji || ''} ${a.activity.text || ''}`.trim();
  return t('remote.idle');
}

function badge(a) {
  if (!a.running) return null;
  if (needsYou(a)) return el('span', { class: 'badge urgent', text: a.attention === 'question' ? '🙋' : '✋' });
  if (a.attention === 'reply') return el('span', { class: 'badge', text: '💬' });
  return null;
}

// ---------- Tela: escritórios ----------
// Primeiro você escolhe o escritório; dentro dele ficam os agentes, as tarefas e as notas.

const officeLabel = (cwd) => state?.officeNames[cwd] || String(cwd || '').split('/').pop() || '';

function officeCwds() {
  if (!state) return [];
  return [...state.offices, ...state.agents.map((a) => a.cwd)].filter((c, i, all) => all.indexOf(c) === i);
}

const agentsIn = (cwd) => state.agents.filter((a) => a.cwd === cwd);

function countText(n) {
  return n === 1 ? t('remote.officeAgent') : t('remote.officeAgents', { count: n });
}

// Rostinho de quem está no escritório, com uma bolinha: trabalhando, esperando você ou livre.
function teamMember(a) {
  const mood = needsYou(a) ? 'urgent' : isWorking(a) ? 'working' : 'idle';
  const face = avatar(a.appearance, 'avatar');
  return el(
    'div',
    { class: `member ${mood}`, title: statusLine(a) },
    el('div', { class: 'member-face' }, face, el('span', { class: 'member-dot' })),
    el('div', { class: 'member-name', text: a.name }),
  );
}

// Escritório com gente dentro: nome, quem espera você e o time que está lá agora.
function activeOfficeCard(cwd) {
  const list = agentsIn(cwd);
  const on = list.filter((a) => a.running);
  on.sort((x, y) => Number(needsYou(y)) - Number(needsYou(x)) || Number(isWorking(y)) - Number(isWorking(x)));
  const urgent = on.filter(needsYou).length;
  const working = on.filter(isWorking).length;
  const summary = [t('remote.officeOn', { count: on.length }), working ? t('remote.officeWorking', { count: working }) : null].filter(Boolean).join(' · ');
  return el(
    'button',
    { class: `office-card${urgent ? ' urgent' : ''}`, type: 'button', onclick: () => go({ name: 'office', cwd, tab: 'agents' }) },
    el(
      'div',
      { class: 'office-card-head' },
      el('div', { class: 'agent-text' }, el('div', { class: 'office-name', text: officeLabel(cwd) }), el('div', { class: 'agent-status', text: summary })),
      urgent ? el('span', { class: 'pill urgent', text: t('remote.officeWaiting', { count: urgent }) }) : null,
      el('span', { class: 'chevron', text: '›' }),
    ),
    el('div', { class: 'team' }, on.map(teamMember)),
  );
}

// Escritório vazio: só uma linha.
function quietOfficeRow(cwd) {
  const n = agentsIn(cwd).length;
  return el(
    'button',
    { class: 'office', type: 'button', onclick: () => go({ name: 'office', cwd, tab: 'agents' }) },
    el('div', { class: 'office-icon', text: '🏢' }),
    el('div', { class: 'agent-text' }, el('div', { class: 'agent-name', text: officeLabel(cwd) }), el('div', { class: 'agent-status', text: n ? countText(n) : t('remote.officeNoAgents') })),
    el('span', { class: 'chevron', text: '›' }),
  );
}

function renderOffices() {
  if (route.name !== 'offices') return;
  if (!state) return view.replaceChildren(spinner());
  const cwds = officeCwds();
  if (!cwds.length) return view.replaceChildren(el('div', { class: 'empty', text: t('remote.noOffices') }), buildStamp());
  // Quem espera você primeiro, depois quem tem gente trabalhando; empate fica na ordem do app.
  const rank = (cwd) => (agentsIn(cwd).some(needsYou) ? 2 : agentsIn(cwd).some(isWorking) ? 1 : 0);
  const active = cwds.filter((cwd) => agentsIn(cwd).some((a) => a.running)).sort((x, y) => rank(y) - rank(x));
  const quiet = cwds.filter((cwd) => !active.includes(cwd));
  const on = state.agents.filter((a) => a.running).length;
  const waiting = state.agents.filter(needsYou).length;
  const firstName = String(state.me?.name || '').trim().split(/\s+/)[0];
  const hero = el(
    'div',
    { class: 'hero' },
    el('div', { class: 'hero-hi', text: firstName ? t('remote.hi', { name: firstName }) : t('remote.hiNoName') }),
    el(
      'div',
      { class: 'hero-sub' },
      on ? t(on === 1 ? 'remote.summaryOne' : 'remote.summaryMany', { count: on }) : t('remote.summaryNone'),
      waiting ? el('span', { class: 'pill urgent', text: t('remote.officeWaiting', { count: waiting }) }) : null,
    ),
  );
  fill(
    view,
    hero,
    pushCard(),
    active.length ? el('section', { class: 'group' }, el('h2', { text: t('remote.activeOffices') }), active.map(activeOfficeCard)) : null,
    quiet.length ? el('section', { class: 'group' }, el('h2', { text: active.length ? t('remote.otherOffices') : t('remote.offices') }), quiet.map(quietOfficeRow)) : null,
    buildStamp(),
  );
}

// ---------- Tela: agentes do escritório ----------

function agentRow(a) {
  return el(
    'button',
    { class: `agent${a.running ? '' : ' away'}${needsYou(a) ? ' urgent' : ''}`, type: 'button', onclick: () => go({ name: 'agent', id: a.id }) },
    avatar(a.appearance),
    el(
      'div',
      { class: 'agent-text' },
      el('div', { class: 'agent-name' }, el('span', { text: a.name }), a.profession ? el('span', { class: 'prof', text: a.profession }) : null),
      el('div', { class: 'agent-status', text: statusLine(a) }),
      a.task?.text ? el('div', { class: 'agent-task', text: `🏷 ${a.task.text}` }) : null,
    ),
    badge(a),
  );
}

function renderOfficeAgents() {
  if (!isTab('agents')) return;
  if (!state) return view.replaceChildren(spinner());
  const list = state.agents.filter((a) => a.cwd === route.cwd);
  const urgent = list.filter(needsYou);
  const rest = list.filter((a) => !needsYou(a)); // quem espera você já está em cima
  const sections = [];
  if (urgent.length) sections.push(el('section', { class: 'group urgent' }, el('h2', { text: t('remote.needYouTitle') }), urgent.map(agentRow)));
  if (rest.length) sections.push(el('section', { class: 'group' }, rest.map(agentRow)));
  if (!sections.length) sections.push(el('div', { class: 'empty', text: t('remote.noAgents') }));
  view.replaceChildren(...sections);
}

// ---------- Tela: um agente ----------
// Um chat, como no WhatsApp: seus pedidos à direita, as respostas à esquerda. O
// trabalho do agente (ferramentas, terminal) fica escondido; o terminal abre num botão
// para quando precisar de uma tecla solta.

// Linhas só de traço (separadores do Claude Code) quebrariam em várias no celular.
const shortenRules = (line) => line.replace(/[─╌━═]{8,}/g, (m) => m.slice(0, 8));

const TERMINAL_KEY = 'mini-office-terminal';
let showTerminal = storage((s) => s.getItem(TERMINAL_KEY)) === '1';
let pendingSent = []; // mensagens enviadas daqui que ainda não apareceram na sessão

// Atividades que não são "trabalhando".
const RESTING = new Set(['idle', 'arrived', 'waiting', 'calling', 'approval']);
const isWorking = (a) => a.running && !needsYou(a) && !!a.activity && !RESTING.has(a.activity.key);

// A tela do agente tem partes que mudam a cada atualização e o campo de texto, criado
// uma vez: recriar o campo fecharia o teclado do celular no meio da digitação.
let agentDom = null; // { id, running, head, chat, prompt, terminal, composer }

function buildAgentDom(a) {
  stopVoice();
  const head = el('div', { class: 'agent-head' });
  const chat = el('div', { class: 'chat' });
  const prompt = el('div', { class: 'prompt' });
  const terminal = el('div', { class: 'terminal' });
  const parts = [chat, prompt, terminal];
  // Foto, nome, profissão, status e Terminal ficam na barra de cima, junto com o voltar.
  document.querySelector('.top .agent-head')?.remove();
  titleEl.classList.add('hidden');
  topBar.append(head);
  let composer = null;
  tray = null;
  if (a.running) {
    composer = el('textarea', {
      id: 'composer',
      rows: 1,
      oninput: (ev) => {
        draft = ev.target.value;
        growComposer();
        updateAction();
      },
    });
    composer.value = draft;
    composer.addEventListener('focus', () => {
      setTimeout(placeOverKeyboard, 300);
      keepAwake();
    });
    composer.addEventListener('blur', keepAwake);
    const picker = el('input', { type: 'file', multiple: true, class: 'hidden', onchange: (ev) => pickFiles(ev.target) });
    tray = el('div', { class: 'attach-tray' });
    parts.push(
      el(
        'div',
        { class: 'composer-bar' },
        tray,
        picker,
        el(
          'div',
          { class: 'composer-field' },
          composer,
          el(
            'div',
            { class: 'field-icons' },
            (moreVoiceButton = Recognition ? iconButton('more-voice hidden', ICONS.mic, t('remote.voice'), () => startVoice()) : null),
            iconButton('attach', ICONS.clip, t('remote.attach'), () => picker.click()),
          ),
        ),
        (actionButton = iconButton('action', ICONS.send, t('remote.send'), onAction)),
      ),
    );
  } else actionButton = moreVoiceButton = null;
  view.classList.add('chat-view');
  document.body.classList.toggle('with-composer', !!composer);
  view.replaceChildren(...parts);
  agentDom = { id: a.id, running: a.running, head, chat, prompt, terminal, composer };
  barObserver.disconnect();
  if (composer) barObserver.observe(composer.parentElement);
  growComposer();
  renderTray();
  updateAction();
}

// Ícones da barra de digitar (SVG, para ficarem iguais em todo celular).
const ICONS = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6.5-3.5a1 1 0 1 0-2 0 4.5 4.5 0 0 1-9 0 1 1 0 1 0-2 0 6.5 6.5 0 0 0 5.5 6.42V20H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-2.08a6.5 6.5 0 0 0 5.5-6.42Z"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6l-.01 6.53L15 12 3.39 13.87Z"/></svg>',
  dots: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="19" r="2" fill="currentColor"/></svg>',
  clip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m21 11.5-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"/></svg>',
};

function iconButton(cls, svg, label, onclick) {
  const b = el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick });
  b.innerHTML = svg;
  return b;
}

// O botão do lado do campo é microfone enquanto não há nada para enviar (como no
// WhatsApp) e vira Enviar quando você digita ou anexa algo. Ouvindo, ele fica como
// microfone vermelho e um toque para de ouvir.
let actionButton = null;
let actionMode = '';
// Microfone pequeno dentro do campo: com texto já escrito (ou falado), continua falando
// na mesma mensagem; a fala nova entra no fim.
let moreVoiceButton = null;

function updateAction() {
  const b = actionButton;
  if (!b) return;
  const mode = voice ? 'listening' : Recognition && !draft.trim() && !attachments.length ? 'mic' : 'send';
  moreVoiceButton?.classList.toggle('hidden', mode !== 'send');
  b.closest('.composer-bar')?.classList.toggle('more-voice-on', !!moreVoiceButton && mode === 'send');
  if (mode === b.dataset.mode) return;
  b.dataset.mode = mode;
  actionMode = mode;
  const label = mode === 'send' ? t('remote.send') : t('remote.voice');
  b.innerHTML = mode === 'send' ? ICONS.send : ICONS.mic;
  b.className = `action ${mode === 'send' ? 'send' : 'mic'}${mode === 'listening' ? ' on' : ''}`;
  b.setAttribute('aria-label', label);
  b.title = label;
  if (mode === 'listening') b.setAttribute('aria-pressed', 'true');
  else b.removeAttribute('aria-pressed');
}

function onAction() {
  if (voice) return stopVoice();
  if (actionMode === 'mic') return startVoice();
  sendMessage();
}

function growComposer() {
  const c = agentDom?.composer;
  if (!c) return;
  c.style.height = 'auto';
  // Soma a borda: com border-box o scrollHeight não conta ela e o campo já nasceria rolando.
  const border = c.offsetHeight - c.clientHeight;
  c.style.height = `${Math.min(c.scrollHeight + border, 140)}px`;
  // Passou do limite: mostra o fim do texto (a fala entra pelo value, sem mexer no cursor).
  if (voice || c.selectionEnd >= c.value.length) c.scrollTop = c.scrollHeight;
}

// Alturas que o CSS usa: a barra de cima (para o cabeçalho do agente grudar logo abaixo),
// a barra de digitar (para o fim do chat não ficar escondido atrás dela) e o teclado
// (no iPhone a barra fixa não sobe sozinha com o teclado).
const rootStyle = document.documentElement.style;
const topBar = document.querySelector('.top');
new ResizeObserver(() => rootStyle.setProperty('--top-h', `${topBar.offsetHeight}px`)).observe(topBar);

const barObserver = new ResizeObserver(([entry]) => {
  const stick = nearBottom();
  rootStyle.setProperty('--composer-h', `${entry.target.offsetHeight}px`);
  if (stick) window.scrollTo(0, document.documentElement.scrollHeight);
});

function placeOverKeyboard() {
  const vv = window.visualViewport;
  const kb = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
  rootStyle.setProperty('--kb', `${kb}px`);
  document.body.classList.toggle('keyboard', kb > 0);
}
window.visualViewport?.addEventListener('resize', placeOverKeyboard);
window.visualViewport?.addEventListener('scroll', placeOverKeyboard);

const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80;

function timeOf(at) {
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// Markdown leve: blocos ``` viram código, `trecho` vira código e **negrito**.
function richText(text) {
  const out = [];
  const parts = text.split(/```[^\n]*\n?/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      out.push(el('pre', { class: 'code', text: part.replace(/\n$/, '') }));
      return;
    }
    for (const bit of part.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
      if (!bit) continue;
      if (bit.startsWith('`') && bit.endsWith('`') && bit.length > 2) out.push(el('code', { text: bit.slice(1, -1) }));
      else if (bit.startsWith('**') && bit.endsWith('**') && bit.length > 4) out.push(el('strong', { text: bit.slice(2, -2) }));
      else out.push(document.createTextNode(bit));
    }
  });
  return out;
}

function bubble(m) {
  const mine = m.role === 'user';
  const { text, files } = mine ? splitAttachments(m.text) : { text: m.text, files: [] };
  return el(
    'div',
    { class: `msg ${mine ? 'mine' : 'theirs'}${m.pending ? ' pending' : ''}` },
    files.length ? el('div', { class: 'msg-files' }, files.map(fileChip)) : null,
    text ? el('div', { class: 'msg-text' }, richText(text)) : null,
    el('div', { class: 'msg-time', text: m.pending ? '🕓' : timeOf(m.at) }),
  );
}

function renderChat(a) {
  const { chat } = agentDom;
  const messages = detail.chat || [];
  // Some o "enviando" quando a mensagem aparece na sessão.
  const said = new Set(messages.filter((m) => m.role === 'user').map((m) => m.text.trim()));
  pendingSent = pendingSent.filter((p) => !said.has(p.text));
  const all = [...messages, ...pendingSent.map((p) => ({ role: 'user', text: p.text, pending: true }))];
  const items = all.map(bubble);
  if (isWorking(a)) {
    items.push(
      el(
        'div',
        { class: 'msg theirs typing' },
        el('span', { class: 'dots' }, el('i'), el('i'), el('i')),
        el('span', { class: 'typing-text', text: `${a.activity.emoji || ''} ${a.activity.text || ''}`.trim() }),
      ),
    );
  }
  if (!items.length) items.push(el('div', { class: 'empty', text: t('remote.chatEmpty', { name: a.name }) }));
  chat.replaceChildren(...items);
}

function renderTerminal(a) {
  const { terminal } = agentDom;
  if (!showTerminal || !a.running) return terminal.replaceChildren();
  const old = terminal.querySelector('pre.screen');
  const atBottom = !old || old.scrollHeight - old.scrollTop - old.clientHeight < 40;
  const scrollTop = old?.scrollTop || 0;
  const pre = el('pre', { class: `screen${wrapLines ? ' wrap' : ''}` });
  pre.textContent = (detail.screen?.lines || []).map(shortenRules).join('\n') || ' ';
  const keys = [
    ['up', '↑'],
    ['down', '↓'],
    ['enter', '⏎'],
    ['esc', 'Esc'],
    ['tab', 'Tab'],
    ['shiftTab', '⇧Tab'],
    ['ctrlC', '^C'],
  ];
  terminal.replaceChildren(
    el(
      'div',
      { class: 'screen-bar' },
      el('span', { text: t('remote.terminal') }),
      el('button', {
        type: 'button',
        class: 'link',
        onclick: () => {
          wrapLines = !wrapLines;
          renderAgent();
        },
        text: wrapLines ? t('remote.noWrap') : t('remote.wrap'),
      }),
    ),
    pre,
    el('div', { class: 'keys' }, keys.map(([k, label]) => el('button', { type: 'button', onclick: () => sendKey(k), text: label }))),
    el(
      'div',
      { class: 'terminal-actions' },
      el('button', { type: 'button', onclick: () => typeText(), text: t('remote.typeOnly') }),
    ),
  );
  pre.scrollTop = atBottom ? pre.scrollHeight : scrollTop;
}

// O terminal toma o lugar do chat (a barra de digitar continua, para o "só digitar").
function toggleTerminal() {
  showTerminal = !showTerminal;
  storage((s) => s.setItem(TERMINAL_KEY, showTerminal ? '1' : '0'));
  menuOpen = false;
  renderAgent();
  window.scrollTo(0, showTerminal ? 0 : document.documentElement.scrollHeight);
}

// Menu ⋮ ao lado do nome. Fica aberto entre as atualizações da tela (que refazem o cabeçalho).
let menuOpen = false;

function toggleMenu() {
  menuOpen = !menuOpen;
  renderAgent();
}

document.addEventListener('click', (ev) => {
  if (!menuOpen || ev.target.closest('.agent-menu, .menu-btn')) return;
  menuOpen = false;
  renderAgent();
});

function agentMenu(a) {
  const item = (text, onclick, cls = '') => el('button', { type: 'button', class: cls, onclick, text });
  return [
    iconButton(`menu-btn${menuOpen ? ' on' : ''}`, ICONS.dots, t('remote.menu'), toggleMenu),
    menuOpen
      ? el(
          'div',
          { class: 'agent-menu', role: 'menu' },
          item(t('remote.editAgent'), () => go({ name: 'form', id: a.id })),
          a.running ? item(showTerminal ? t('remote.chat') : t('remote.terminal'), toggleTerminal) : null,
          a.running
            ? item(t('remote.stop'), () => {
                menuOpen = false;
                renderAgent();
                stopAgent();
              }, 'danger')
            : null,
        )
      : null,
  ];
}

function renderAgent() {
  if (route.name !== 'agent' || !detail) return;
  const a = detail.agent;
  titleEl.textContent = a.name;
  const fresh = !agentDom || agentDom.id !== a.id || agentDom.running !== a.running || !agentDom.head.isConnected;
  if (fresh) buildAgentDom(a);
  const stick = fresh || nearBottom();
  const { head, prompt, composer } = agentDom;

  const photo = avatar(a.appearance, 'avatar');
  photo.append(connEl); // a bolinha da conexão fica flutuando no canto da foto
  const terminalMode = showTerminal && a.running;
  view.classList.toggle('terminal-mode', terminalMode);
  fill(
    head,
    photo,
    el(
      'div',
      { class: 'agent-text' },
      el('div', { class: 'agent-name', text: a.name }),
      el('div', { class: 'agent-role', text: [a.profession || a.office, seniority(a)].filter(Boolean).join(' · ') }),
      el('div', { class: 'agent-status', text: statusLine(a) }),
      detail.usage?.all.tokens
        ? el('div', { class: 'agent-task', text: t('remote.usage', { today: shortTokens(detail.usage.today.tokens), week: shortTokens(detail.usage.week.tokens) }) })
        : null,
    ),
    agentMenu(a),
  );

  renderChat(a);

  if (!a.running) {
    fill(
      prompt,
      el(
        'div',
        { class: 'away-box' },
        el('p', { text: t('remote.awayLong', { name: a.name }) }),
        el('button', { class: 'primary', type: 'button', onclick: () => startAgent(false), text: t('remote.startWork') }),
        detail.canResume ? el('button', { type: 'button', onclick: () => startAgent(true), text: t('remote.resume') }) : null,
      ),
      !detail.chat?.length && detail.tasks?.length
        ? el('section', { class: 'group' }, el('h2', { text: t('remote.recentTasks') }), el('ul', { class: 'tasks' }, detail.tasks.map((x) => el('li', { text: x.text }))))
        : null,
    );
    renderTerminal(a);
  } else {
    composer.placeholder = a.waiting ? t('remote.typeAnswer') : t('remote.typeTask', { name: a.name });
    const tool =
      detail.tool && (detail.menu || a.waiting)
        ? el('div', { class: 'tool-box' }, el('div', { class: 'tool-name', text: detail.tool.tool }), detail.tool.detail ? el('code', { text: detail.tool.detail }) : null)
        : null;
    const menu = detail.menu
      ? el(
          'div',
          { class: 'menu-box' },
          detail.menu.question ? el('div', { class: 'menu-q', text: detail.menu.question }) : null,
          detail.menu.options.map((o) =>
            el('button', {
              type: 'button',
              class: `option${o.n === detail.menu.selected ? ' selected' : ''}${/^no\b/i.test(o.label) ? ' no' : ''}`,
              onclick: (ev) => choose(o.n, ev.currentTarget),
              text: `${o.n}. ${o.label}`,
            }),
          ),
          el('button', { type: 'button', class: 'option cancel', onclick: () => sendKey('esc'), text: t('remote.cancelEsc') }),
        )
      : null;
    prompt.replaceChildren(...[tool, menu].filter(Boolean));
    renderTerminal(a);
  }

  if (stick && !terminalMode) window.scrollTo(0, document.documentElement.scrollHeight);
}

async function choose(n, button) {
  button.disabled = true;
  await act(`/api/agents/${route.id}/choose`, { option: n });
  loadDetail();
}

function clearComposer() {
  draft = '';
  if (agentDom?.composer) agentDom.composer.value = '';
  growComposer();
  updateAction();
}

async function sendKey(key) {
  await act(`/api/agents/${route.id}/keys`, { key });
  loadDetail();
}

// Escreve no campo do terminal sem apertar Enter (para responder um "Other" ou completar algo).
async function typeText() {
  stopVoice();
  if (!draft.trim()) return;
  const result = await act(`/api/agents/${route.id}/keys`, { text: draft });
  if (!result.error) clearComposer();
  loadDetail();
}

// ---------- Anexos ----------
// O arquivo sobe para o Mac em pedaços assim que você escolhe, e a mensagem leva o
// caminho dele lá (uma linha "📎 /caminho" por arquivo). O agente lê pelo caminho.

const ATTACH_MARK = '📎 ';
const MAX_UPLOAD = 20 * 1024 * 1024;
const UPLOAD_CHUNK = 144 * 1024; // bytes por pedido (vira ~192 KB em base64)
let attachments = []; // { file, name, size, thumb, sent, path, error, promise }
let tray = null;
let waitingUploads = false; // tocou em Enviar e os arquivos ainda estão subindo
const thumbs = new Map(); // caminho no Mac -> miniatura (só as que você mandou daqui)

const baseName = (p) => String(p).split('/').pop().replace(/^\d{8}-\d{6}-(\d+-)?/, '');

function splitAttachments(text) {
  const files = [];
  const rest = [];
  for (const line of String(text).split('\n')) {
    if (line.startsWith(ATTACH_MARK) && line.slice(ATTACH_MARK.length).startsWith('/')) files.push(line.slice(ATTACH_MARK.length).trim());
    else rest.push(line);
  }
  return { text: rest.join('\n').trim(), files };
}

function fileChip(p) {
  const thumb = thumbs.get(p);
  if (thumb) return el('img', { class: 'msg-thumb', src: thumb, alt: baseName(p) });
  return el('div', { class: 'file-chip', text: `📄 ${baseName(p)}` });
}

function sizeText(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function pickFiles(input) {
  const files = [...(input.files || [])];
  input.value = '';
  for (const file of files) {
    if (file.size > MAX_UPLOAD) {
      toast(t('remote.err.tooBig'), true);
      continue;
    }
    const item = { file, name: file.name || 'file', size: file.size, thumb: file.type.startsWith('image/') ? URL.createObjectURL(file) : null, sent: 0, path: null, error: false };
    // Entra na lista antes de subir: o uploadFile desiste se o anexo não está nela.
    attachments.push(item);
    item.promise = uploadFile(item);
  }
  renderTray();
}

async function uploadFile(item) {
  const agentId = route.id;
  const uploadId = MoLoader.randomId(16);
  const total = Math.max(1, Math.ceil(item.size / UPLOAD_CHUNK));
  for (let index = 0; index < total; index++) {
    if (!attachments.includes(item)) return null; // você tirou o anexo
    const data = toBase64(await item.file.slice(index * UPLOAD_CHUNK, (index + 1) * UPLOAD_CHUNK).arrayBuffer());
    const result = await api(`/api/agents/${agentId}/upload`, { uploadId, index, total, name: item.name, data });
    if (result.error) {
      item.error = true;
      toast(t(`remote.err.${result.error}`), true);
      renderTray();
      return null;
    }
    item.sent = Math.min(item.size, (index + 1) * UPLOAD_CHUNK);
    if (result.done) item.path = result.path;
    renderTray();
  }
  if (item.path && item.thumb) thumbs.set(item.path, item.thumb);
  return item.path;
}

function removeAttachment(item) {
  attachments = attachments.filter((x) => x !== item);
  if (item.thumb && !thumbs.has(item.path)) URL.revokeObjectURL(item.thumb);
  renderTray();
}

function clearAttachments() {
  for (const item of attachments) if (item.thumb && !thumbs.has(item.path)) URL.revokeObjectURL(item.thumb);
  attachments = [];
  renderTray();
}

function renderTray() {
  if (!tray) return;
  tray.replaceChildren(
    ...attachments.map((item) => {
      const pct = item.size ? Math.round((item.sent / item.size) * 100) : 100;
      const status = item.error ? t('remote.uploadFailed') : item.path ? sizeText(item.size) : `${pct}%`;
      return el(
        'div',
        { class: `attach-item${item.error ? ' failed' : ''}${item.path ? ' ready' : ''}` },
        item.thumb ? el('img', { src: item.thumb, alt: '' }) : el('span', { class: 'attach-icon', text: '📄' }),
        el('div', { class: 'attach-info' }, el('div', { class: 'attach-name', text: item.name }), el('div', { class: 'attach-status', text: status })),
        el('button', { type: 'button', class: 'link', 'aria-label': t('remote.removeAttachment'), onclick: () => removeAttachment(item), text: '✕' }),
      );
    }),
  );  updateAction();
}

async function sendMessage() {
  stopVoice();
  const typed = draft.trim();
  const sending = attachments;
  if (!typed && !sending.length) return;
  if (sending.length) {
    if (sending.some((x) => x.error)) return toast(t('remote.attachFailedHint'), true);
    if (waitingUploads) return;
    if (sending.some((x) => !x.path)) toast(t('remote.uploading'));
    waitingUploads = true;
    const paths = await Promise.all(sending.map((x) => x.promise)).finally(() => (waitingUploads = false));
    if (paths.some((p) => !p) || attachments !== sending) return renderTray();
    attachments = [];
    renderTray();
  }
  const files = sending.map((x) => `${ATTACH_MARK}${x.path}`).join('\n');
  const text = [typed || (sending.length ? t('remote.attachedFiles') : ''), files].filter(Boolean).join('\n\n');
  // Aparece na hora, com o relógio, até chegar na sessão.
  const item = { text };
  pendingSent.push(item);
  clearComposer();
  if (detail) renderAgent();
  window.scrollTo(0, document.documentElement.scrollHeight);
  const result = await act(`/api/agents/${route.id}/message`, { text });
  if (result.error) {
    pendingSent = pendingSent.filter((p) => p !== item);
    if (!draft) {
      draft = typed;
      showDraft();
      growComposer();
    }
    if (sending.length && !attachments.length) {
      attachments = sending;
      renderTray();
    }
    if (detail) renderAgent();
  }
  loadDetail();
}

async function startAgent(resume) {
  view.querySelectorAll('.away-box button').forEach((b) => (b.disabled = true));
  await act(`/api/agents/${route.id}/start`, { resume });
  loadDetail();
}

async function stopAgent() {
  const a = detail?.agent;
  if (!a || !confirm(t('remote.stopConfirm', { name: a.name }))) return;
  await act(`/api/agents/${route.id}/stop`, {});
  loadDetail();
}

// ---------- Mensagem por voz ----------
// O reconhecimento de fala do próprio navegador transforma a fala em texto no campo, ao
// vivo. Você para no microfone, confere e toca em Enviar.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let speechLang = 'en';
let voice = null; // { rec, base }

function showDraft() {
  if (agentDom?.composer) agentDom.composer.value = draft;
  growComposer();
  updateAction();
}

function startVoice() {
  let rec;
  try {
    rec = new Recognition();
  } catch {
    return toast(t('remote.voiceFailed'), true);
  }
  rec.lang = speechLang;
  rec.continuous = true;
  rec.interimResults = true;
  // O que você já tinha escrito fica; a fala entra depois.
  const base = draft.trim() ? `${draft.trim()} ` : '';
  const session = { rec, base };
  voice = session;
  updateAction();
  keepAwake();
  rec.onresult = (ev) => {
    if (voice !== session) return;
    let said = '';
    for (const r of ev.results) said += r[0].transcript;
    draft = base + said.trim();
    showDraft();
  };
  rec.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') toast(t('remote.voiceDenied'), true);
    else if (ev.error !== 'no-speech' && ev.error !== 'aborted') toast(t('remote.voiceFailed'), true);
  };
  rec.onend = () => {
    if (voice === session) endVoice();
  };
  try {
    rec.start();
  } catch {
    endVoice();
    toast(t('remote.voiceFailed'), true);
  }
}

function endVoice() {
  const session = voice;
  voice = null;
  if (!session) return;
  updateAction();
  keepAwake();
}

function stopVoice() {
  const session = voice;
  if (!session) return;
  endVoice();
  try {
    session.rec.stop();
  } catch {}
}

// ---------- Tela acesa ----------
// Enquanto você digita (campo com foco) ou fala no microfone, a tela não apaga sozinha.
// O navegador solta a trava quando a página sai da frente; ela volta quando você retorna.

let wakeLock = null;
let wakePending = false;

async function keepAwake() {
  const want = !!voice || (!!agentDom?.composer && document.activeElement === agentDom.composer);
  if (!want) {
    const lock = wakeLock;
    wakeLock = null;
    lock?.release().catch(() => {});
    return;
  }
  if (wakeLock || wakePending || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  wakePending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => {
      if (wakeLock === lock) wakeLock = null;
    });
    wakeLock = lock;
  } catch {
    return; // sem permissão ou sem suporte: segue sem a trava
  } finally {
    wakePending = false;
  }
  keepAwake(); // se você parou enquanto pedia, solta agora
}

document.addEventListener('visibilitychange', keepAwake);

// ---------- Screen: task board ----------
// Cards grouped by column (To do, you, each agent, Done). Tap a card to see its progress,
// assign it, start it or delete it. "New task" adds a card, optionally assigned and started.

const DONE_SHOWN = 10;

const officeBoard = (cwd) => boards?.offices.find((o) => o.cwd === cwd) || null;
const columnLabel = (office, id) =>
  id === 'todo' ? t('remote.col.todo') : id === 'done' ? t('remote.col.done') : office?.columns.find((c) => c.id === id)?.name || id;
const isAgentColumn = (id) => id !== 'todo' && id !== 'me' && id !== 'done';
const canStartCard = (card) => isAgentColumn(card.column) && (!card.startedAt || card.recurring) && !card.starting;

function runBadge(card) {
  if (card.starting) return el('span', { class: 'run queued', text: t('remote.cardStarting') });
  if (card.run) return el('span', { class: `run ${card.run}`, text: t(`remote.run.${card.run}`) + (card.tokens ? ` · ${shortTokens(card.tokens)}` : '') });
  if (card.startedAt) return el('span', { text: t('remote.started') });
  return null;
}

function cardTitleText(card) {
  return `${card.recurring ? '↻ ' : ''}${card.jiraKey ? `${card.jiraKey} · ` : ''}${card.title}`;
}

async function startCardFromPhone(office, card, button) {
  if (button) button.disabled = true;
  await act('/api/boards/start', { cwd: office.cwd, id: card.id }, t('remote.cardStarted', { name: columnLabel(office, card.column) }));
  loadBoards();
}

function boardCardRow(office, card) {
  const agent = isAgentColumn(card.column) ? agentById(card.column) : null;
  return el(
    'div',
    { class: `card${card.run === 'waiting' ? ' urgent' : ''}`, role: 'button', tabindex: 0, onclick: () => go({ name: 'card', cwd: office.cwd, id: card.id }) },
    el('div', { class: 'card-title', text: cardTitleText(card) }),
    el(
      'div',
      { class: 'card-meta' },
      runBadge(card),
      agent?.activity && (card.run === 'running' || card.run === 'waiting') ? el('span', { class: 'card-activity', text: `${agent.activity.emoji} ${agent.activity.text}` }) : null,
      canStartCard(card)
        ? el('button', {
            type: 'button',
            class: 'primary small',
            onclick: (ev) => {
              ev.stopPropagation();
              startCardFromPhone(office, card, ev.currentTarget);
            },
            text: card.recurring ? t('remote.runNow') : t('remote.startTask'),
          })
        : null,
    ),
  );
}

function renderBoard() {
  if (!isTab('board')) return;
  if (!boards) return view.replaceChildren(spinner());
  const office = officeBoard(route.cwd);
  const add = el('button', { type: 'button', class: 'primary new-btn', onclick: () => go({ name: 'cardForm', cwd: route.cwd }), text: t('remote.newTask') });
  if (!office) return fill(view, add, el('div', { class: 'empty', text: t('remote.noCards') }));
  const sections = office.columns
    .map((col) => {
      let cards = office.cards.filter((c) => c.column === col.id);
      const total = cards.length;
      if (col.id === 'done') cards = cards.slice(-DONE_SHOWN).reverse();
      if (!cards.length) return null;
      const head = col.id === 'done' && total > cards.length ? `${columnLabel(office, col.id)} (${cards.length}/${total})` : `${columnLabel(office, col.id)} · ${total}`;
      return el('section', { class: `group board-col${col.id === 'done' ? ' done' : ''}` }, el('h2', { text: head }), cards.map((card) => boardCardRow(office, card)));
    })
    .filter(Boolean);
  fill(view, add, sections.length ? sections : el('div', { class: 'empty', text: t('remote.noCards') }));
}

// ---------- Screen: one card (progress, assign, start, delete) ----------

let cardInfo = null; // { cwd, id, data } of the open card

async function loadCard() {
  if (route.name !== 'card') return;
  const { cwd, id } = route;
  const [, data] = await Promise.all([loadBoards(), api('/api/boards/card', { cwd, id })]);
  if (route.name !== 'card' || route.id !== id) return;
  if (data.error === 'notFound') return go({ name: 'office', cwd, tab: 'board' }, { replace: true });
  cardInfo = { cwd, id, data: data.error ? null : data };
  renderCard();
}

function timeAgo(iso) {
  const at = Date.parse(iso || '');
  if (!Number.isFinite(at)) return '';
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return t('remote.justNow');
  if (min < 60) return t('remote.minAgo', { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t('remote.hAgo', { n: h });
  return new Date(at).toLocaleDateString(undefined, { dateStyle: 'short' });
}

function progressBlock(office, card, info) {
  const steps = ['queued', 'running', 'review'];
  const state = card.starting ? 'queued' : card.run;
  const agent = info?.agent;
  const rows = [];
  if (!isAgentColumn(card.column)) {
    rows.push(el('p', { class: 'muted', text: card.column === 'done' ? t('remote.cardDone') : t('remote.cardNotAssigned') }));
  } else if (!state && !card.startedAt) {
    rows.push(el('p', { class: 'muted', text: t('remote.cardNotStarted', { name: columnLabel(office, card.column) }) }));
  } else {
    // queued -> running (or waiting for you) -> finished
    const at = state === 'waiting' ? 1 : state === 'stopped' ? 1 : Math.max(0, steps.indexOf(state));
    rows.push(
      el(
        'div',
        { class: 'progress-steps' },
        steps.map((step, i) =>
          el('div', { class: `step${i < at ? ' done' : ''}${i === at ? ` now ${state || ''}` : ''}` }, el('span', { class: 'dot' }), el('span', { text: t(`remote.step.${step}`) })),
        ),
      ),
    );
    const bits = [state ? t(`remote.run.${state}`) : t('remote.started')];
    if (card.runAt) bits.push(timeAgo(card.runAt));
    if (card.tokens) bits.push(`${shortTokens(card.tokens)} tokens`);
    rows.push(el('div', { class: `progress-line ${state || ''}`, text: bits.join(' · ') }));
    if (agent?.activity && (state === 'running' || state === 'waiting' || state === 'queued'))
      rows.push(el('div', { class: 'progress-activity', text: `${agent.activity.emoji} ${agent.activity.text}` }));
    if (info?.reply)
      rows.push(
        el('div', { class: 'progress-reply' }, el('div', { class: 'field-label', text: t('remote.lastReply', { name: agent?.name || '' }) }), el('div', { class: 'bubble-text' }, richText(info.reply.text))),
      );
  }
  if (agent)
    rows.push(el('button', { type: 'button', class: 'small', onclick: () => go({ name: 'agent', id: agent.id }), text: t('remote.openChat', { name: agent.name }) }));
  return el('section', { class: 'card-progress' }, el('h2', { text: t('remote.progress') }), rows);
}

function renderCard() {
  if (route.name !== 'card') return;
  const office = officeBoard(route.cwd);
  const card = office?.cards.find((c) => c.id === route.id);
  if (!card) return view.replaceChildren(spinner());
  titleEl.textContent = t('remote.task');
  const info = cardInfo?.id === card.id ? cardInfo.data : null;

  const assign = el(
    'select',
    {
      disabled: card.starting || undefined,
      onchange: async () => {
        const result = await act('/api/boards/move', { cwd: office.cwd, id: card.id, column: assign.value }, t('remote.cardMoved', { name: columnLabel(office, assign.value) }));
        if (result.error) assign.value = card.column;
        loadCard();
      },
    },
    office.columns.map((c) => new Option(columnLabel(office, c.id), c.id)),
  );
  assign.value = card.column;

  const actions = [];
  if (canStartCard(card))
    actions.push(el('button', { type: 'button', class: 'primary', onclick: (ev) => startCardFromPhone(office, card, ev.currentTarget).then(loadCard), text: card.recurring ? t('remote.runNow') : t('remote.startTask') }));
  if (card.column !== 'done')
    actions.push(
      el('button', {
        type: 'button',
        onclick: async () => {
          await act('/api/boards/move', { cwd: office.cwd, id: card.id, column: 'done' }, t('remote.cardMoved', { name: t('remote.col.done') }));
          loadCard();
        },
        text: t('remote.markDone'),
      }),
    );
  if (!card.readOnly) actions.push(el('button', { type: 'button', onclick: () => go({ name: 'cardForm', cwd: office.cwd, id: card.id }), text: t('remote.edit') }));
  if (card.deletable)
    actions.push(
      el('button', {
        type: 'button',
        class: 'link danger',
        onclick: async () => {
          if (!confirm(t('remote.deleteTaskConfirm', { title: card.title }))) return;
          const result = await act('/api/boards/delete', { cwd: office.cwd, id: card.id }, t('remote.taskDeleted'));
          if (!result.error) go({ name: 'office', cwd: office.cwd, tab: 'board' }, { replace: true });
        },
        text: t('remote.delete'),
      }),
    );

  fill(
    view,
    el(
      'div',
      { class: 'card-screen' },
      el('h1', { class: 'card-screen-title', text: cardTitleText(card) }),
      card.jiraUrl ? el('a', { class: 'muted', href: card.jiraUrl, target: '_blank', rel: 'noopener', text: card.jiraKey }) : null,
      field(t('remote.assignedTo'), assign),
      progressBlock(office, card, info),
      info?.handoff?.length ? el('p', { class: 'muted', text: t('remote.handoffNext', { names: info.handoff.join(' → ') }) }) : null,
      info?.details ? el('section', { class: 'card-details' }, el('h2', { text: t('remote.details') }), el('div', { class: 'bubble-text' }, richText(info.details))) : null,
      el('div', { class: 'form-actions card-actions' }, actions),
    ),
  );
}

// ---------- Screen: new task / edit task ----------

async function renderCardForm() {
  if (route.name !== 'cardForm') return;
  const { cwd, id } = route;
  if (!boards) await loadBoards();
  if (route.name !== 'cardForm' || route.cwd !== cwd) return;
  const office = officeBoard(cwd);
  const card = id ? office?.cards.find((c) => c.id === id) : null;
  if (id && !card) return go({ name: 'office', cwd, tab: 'board' }, { replace: true });
  let details = '';
  if (card) {
    const info = await api('/api/boards/card', { cwd, id });
    details = info.details || '';
  }
  titleEl.textContent = card ? t('remote.editTask') : t('remote.newTask');

  const title = el('input', { type: 'text', maxlength: 300, placeholder: t('remote.taskTitlePlaceholder'), autocomplete: 'off' });
  title.value = card?.title || '';
  const text = el('textarea', { rows: 6, placeholder: t('remote.taskDetailsPlaceholder') });
  text.value = details;
  const columns = office?.columns || [
    { id: 'todo', name: 'To do' },
    { id: 'me', name: state?.me?.name || 'Me' },
    ...(state?.agents || []).filter((a) => a.cwd === cwd).map((a) => ({ id: a.id, name: a.name })),
  ];
  const assign = card ? null : el('select', {}, columns.filter((c) => c.id !== 'done').map((c) => new Option(columnLabel(office, c.id), c.id)));
  const startNow = el('input', { type: 'checkbox' });
  const startBox = el('label', { class: 'check-row' }, startNow, el('span', { text: t('remote.startNow') }));
  const paintStart = () => startBox.classList.toggle('hidden', !assign || !isAgentColumn(assign.value));
  assign?.addEventListener('change', paintStart);
  paintStart();

  const save = el('button', { type: 'submit', class: 'primary', text: card ? t('form.save') : t('remote.createTask') });
  const form = el(
    'form',
    {
      class: 'agent-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!title.value.trim()) {
          title.focus();
          return toast(t('remote.err.empty'), true);
        }
        save.disabled = true;
        const body = { cwd, title: title.value.trim(), details: text.value };
        const result = card
          ? await act('/api/boards/edit', { ...body, id }, t('remote.taskSaved'))
          : await api('/api/boards/add', { ...body, column: assign.value, start: isAgentColumn(assign.value) && startNow.checked });
        save.disabled = false;
        if (!card) {
          if (result.error && !result.id) return toast(t(`remote.err.${result.error}`), true);
          if (result.error) toast(t(`remote.err.${result.error}`), true);
          else toast(t('remote.taskCreated'));
        } else if (result.error) return;
        await loadBoards();
        go({ name: 'card', cwd, id: card ? id : result.id }, { replace: true });
      },
    },
    field(t('remote.taskTitle'), title),
    field(t('remote.details'), text),
    assign ? field(t('remote.assignedTo'), assign) : null,
    startBox,
    el('div', { class: 'form-actions' }, el('button', { type: 'button', text: t('form.cancel'), onclick: () => history.back() }), save),
  );
  view.replaceChildren(form);
  if (!card) title.focus();
}

// ---------- Screen: artifacts ----------
// The office's artifacts, like the Artifacts panel in the app: pages published on claude.ai
// (open in the browser) and local HTML pages (made on the computer or sent from the phone),
// shown here in a sandboxed frame. "New artifact" asks an agent to make one.

let artifacts = null; // { cwd, items }

async function loadArtifacts() {
  const cwd = route.cwd;
  const result = await api('/api/artifacts', { cwd });
  if (!isTab('artifacts') || route.cwd !== cwd) return;
  artifacts = { cwd, items: result.error ? [] : result.items, error: result.error || null };
  renderArtifacts();
}

function renderArtifacts() {
  if (!isTab('artifacts')) return;
  const add = el('button', { type: 'button', class: 'primary new-btn', onclick: () => go({ name: 'artifactForm', cwd: route.cwd }), text: t('remote.newArtifact') });
  if (!artifacts || artifacts.cwd !== route.cwd) return fill(view, add, spinner());
  if (!artifacts.items.length) return fill(view, add, el('div', { class: 'empty', text: artifacts.error ? t(`remote.err.${artifacts.error}`) : t('remote.noArtifacts') }));
  const row = (a) =>
    el(
      'button',
      {
        type: 'button',
        class: 'artifact-row',
        onclick: () => (a.kind === 'online' ? window.open(a.url, '_blank', 'noopener') : go({ name: 'artifact', cwd: route.cwd, key: a.key, title: a.name })),
      },
      el('span', { class: `artifact-kind ${a.kind}`, text: a.kind === 'online' ? '🌐' : '📄' }),
      el(
        'span',
        { class: 'artifact-text' },
        el('span', { class: 'artifact-name', text: a.name }),
        el(
          'span',
          { class: 'artifact-meta', text: [a.kind === 'online' ? t('remote.artifactOnline') : a.fromPhone ? t('remote.artifactFromPhone') : t('remote.artifactLocal'), a.agentName, a.at ? timeAgo(new Date(a.at).toISOString()) : ''].filter(Boolean).join(' · ') },
        ),
      ),
      el('span', { class: 'chev', text: '›' }),
    );
  fill(view, add, el('section', { class: 'group' }, artifacts.items.map(row)));
}

// A local page: the computer sends the HTML and it runs in view.html, a page of the same
// site loaded in a sandboxed frame without allow-same-origin, so its scripts can't reach this
// page (or the pairing saved here). It has no CSP of its own, so the page's scripts and styles
// work like on the computer.
async function renderArtifact() {
  if (route.name !== 'artifact') return;
  const { key } = route;
  titleEl.textContent = route.title || '';
  view.replaceChildren(spinner());
  const result = await api('/api/artifacts/html', { key });
  if (route.name !== 'artifact' || route.key !== key) return;
  if (result.error) return view.replaceChildren(el('div', { class: 'empty', text: t(`remote.err.${result.error}`) }));
  const frame = el('iframe', {
    class: 'artifact-frame',
    src: 'view.html',
    sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals',
    referrerpolicy: 'no-referrer',
    title: result.name || '',
  });
  const onMessage = (ev) => {
    if (ev.source !== frame.contentWindow || ev.data?.type !== 'view-ready') return;
    window.removeEventListener('message', onMessage);
    frame.contentWindow.postMessage({ type: 'view-html', html: result.html }, '*');
  };
  window.addEventListener('message', onMessage);
  view.classList.add('artifact-view');
  view.replaceChildren(frame);
}

async function renderArtifactForm() {
  if (route.name !== 'artifactForm') return;
  const { cwd } = route;
  titleEl.textContent = t('remote.newArtifact');
  const team = (state?.agents || []).filter((a) => a.cwd === cwd);
  if (!team.length) return view.replaceChildren(el('div', { class: 'empty', text: t('remote.noAgents') }));
  const who = el('select', {}, team.map((a) => new Option(a.running ? a.name : `${a.name} (${t('remote.away')})`, a.id)));
  const kind = el('select', {}, new Option(t('remote.artifactKindLocal'), 'local'), new Option(t('remote.artifactKindOnline'), 'online'));
  const text = el('textarea', { rows: 6, placeholder: t('remote.artifactPlaceholder') });
  const send = el('button', { type: 'submit', class: 'primary', text: t('remote.askAgent') });
  const form = el(
    'form',
    {
      class: 'agent-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!text.value.trim()) {
          text.focus();
          return toast(t('remote.err.empty'), true);
        }
        send.disabled = true;
        const result = await act('/api/artifacts/create', { agentId: who.value, kind: kind.value, text: text.value.trim() }, t('remote.artifactAsked', { name: who.selectedOptions[0]?.textContent || '' }));
        send.disabled = false;
        if (!result.error) go({ name: 'agent', id: who.value }, { replace: true });
      },
    },
    field(t('remote.artifactWho'), who),
    field(t('remote.artifactKind'), kind, t('remote.artifactKindHint')),
    field(t('remote.artifactWhat'), text),
    el('div', { class: 'form-actions' }, el('button', { type: 'button', text: t('form.cancel'), onclick: () => history.back() }), send),
  );
  view.replaceChildren(form);
  text.focus();
}

// ---------- Tela: notas do escritório ----------
// A mesma lista de notas do painel do escritório no app: cada nota com quem escreveu.
// Toque numa nota para editar. Salva sozinho um pouco depois de você parar de digitar;
// o texto que chega do Mac não sobrescreve o que você ainda não salvou.

const NOTES_SAVE_MS = 800;
let notesDom = null; // { cwd, noteId, text, status, dirty, timer } com uma nota aberta; { cwd, list } na lista

const noteTitle = (note) => (note?.text || '').split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() || t('remote.notesUntitled');

function renderNotes() {
  if (!isTab('notes')) return;
  flushNotes();
  notesDom = { cwd: route.cwd, list: true };
  view.replaceChildren(el('div', { class: 'empty', text: '…' }));
}

function paintNoteList(dom, notes) {
  const add = el('button', { type: 'button', class: 'note-new', text: `+ ${t('remote.notesNew')}`, onclick: () => openNote(dom.cwd, null, '') });
  const items = notes.map((n) =>
    el(
      'button',
      { type: 'button', class: 'note-row', onclick: () => openNote(dom.cwd, n.id, n.text) },
      el('span', { class: 'note-row-title', text: noteTitle(n) }),
      el('span', { class: 'note-row-meta', text: `${n.authorName} · ${new Date(n.updatedAt).toLocaleDateString()}` }),
    ),
  );
  view.replaceChildren(el('div', { class: 'notes' }, add, ...(items.length ? items : [el('div', { class: 'empty', text: t('remote.notesEmpty') })])));
}

function openNote(cwd, noteId, value) {
  const text = el('textarea', { class: 'notes-text', placeholder: t('remote.notesPlaceholder') });
  text.value = value;
  const status = el('div', { class: 'notes-status' });
  const dom = { cwd, noteId, text, status, dirty: false, timer: null };
  const back = el('button', {
    type: 'button',
    class: 'note-back',
    text: `‹ ${t('remote.notes')}`,
    onclick: async () => {
      if (dom.dirty) await saveNotes(dom);
      renderNotes();
      loadNotes();
    },
  });
  text.addEventListener('input', () => {
    dom.dirty = true;
    status.textContent = t('remote.notesSaving');
    clearTimeout(dom.timer);
    dom.timer = setTimeout(() => saveNotes(dom), NOTES_SAVE_MS);
  });
  text.addEventListener('blur', () => flushNotes());
  notesDom = dom;
  view.replaceChildren(el('div', { class: 'notes' }, back, text, status));
  if (!noteId) text.focus();
}

async function loadNotes() {
  const dom = notesDom;
  if (!dom || !isTab('notes')) return;
  const data = await api('/api/notes/get', { cwd: dom.cwd });
  if (notesDom !== dom || dom.dirty) return;
  if (data.error) return toast(t(`remote.err.${data.error}`), true);
  const notes = data.notes || [];
  if (dom.list) return paintNoteList(dom, notes);
  if (!dom.noteId) return;
  const note = notes.find((n) => n.id === dom.noteId);
  if (!note) {
    // Apagaram a nota no Mac: volta para a lista.
    notesDom = { cwd: dom.cwd, list: true };
    return paintNoteList(notesDom, notes);
  }
  if (dom.text.value !== note.text) dom.text.value = note.text;
}

async function saveNotes(dom) {
  clearTimeout(dom.timer);
  dom.timer = null;
  if (!dom.dirty) return;
  dom.dirty = false;
  const result = await api('/api/notes', { cwd: dom.cwd, id: dom.noteId || '', text: dom.text.value });
  if (result.error) {
    dom.dirty = true;
    toast(t(`remote.err.${result.error}`), true);
    dom.status.textContent = '';
    return;
  }
  if (result.id) dom.noteId = result.id;
  if (!dom.dirty) dom.status.textContent = t('remote.notesSaved');
}

// Saiu da tela ou do campo com algo por salvar: salva agora.
function flushNotes() {
  if (notesDom?.dirty) saveNotes(notesDom);
}

// ---------- Tela: contratar e editar agente ----------
// Os mesmos campos da aba Identidade e Cérebro do app. Pasta, worktree e bloqueios ficam
// no Mac: o agente novo entra num escritório que já existe.

const MODEL_NAMES = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
const PROVIDER_NAMES = { claude: 'Claude', codex: 'Codex' };
const EFFORT_NAMES = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const SUGGESTED_NAMES = ['Ana', 'Bruno', 'Carla', 'Davi', 'Elisa', 'Felipe', 'Gabriela', 'Heitor', 'Isabela', 'João', 'Larissa', 'Marcelo', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sofia', 'Tiago', 'Valentina', 'Vinícius'];

let agentForm = null; // { id, options, profile, look, fields }

async function loadForm(id) {
  const [options, profile] = await Promise.all([api('/api/form'), id ? api(`/api/agents/${encodeURIComponent(id)}/profile`) : null]);
  if (route.name !== 'form' || route.id !== id) return;
  if (options.error || profile?.error) {
    if (profile?.error === 'notFound') return go({ name: 'offices' });
    return view.replaceChildren(el('div', { class: 'empty', text: t(`remote.err.${options.error || profile.error}`) }));
  }
  const look = profile?.appearance || (typeof HabblaudAvatar !== 'undefined' ? HabblaudAvatar.randomAppearance() : null);
  agentForm = { id, options, profile, look };
  renderForm();
}

function suggestName() {
  const used = new Set((state?.agents || []).map((a) => a.name.toLowerCase()));
  const free = SUGGESTED_NAMES.filter((n) => !used.has(n.toLowerCase()));
  const pool = free.length ? free : SUGGESTED_NAMES;
  return pool[Math.floor(Math.random() * pool.length)];
}

// O que o agente usa (ou usava) naquela ferramenta; num agente novo, os padrões do app.
function levelFor(provider) {
  const { profile, options } = agentForm;
  if (profile?.provider === provider) return profile;
  if (profile?.parked?.[provider]) return profile.parked[provider];
  return { model: provider === 'claude' ? options.defaults.model : '', effort: options.defaults.effort };
}

const providerDefault = (provider) => t(provider === 'codex' ? 'form.codexDefault' : 'form.claudeDefault');

function field(label, control, hint) {
  return el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), control, hint ? el('span', { class: 'field-hint', text: hint }) : null);
}

function renderForm() {
  if (route.name !== 'form' || !agentForm) return;
  const { id, options, profile } = agentForm;
  if (!id && !options.offices.length) return view.replaceChildren(el('div', { class: 'empty', text: t('remote.noOffices') }));

  const photo = el('div', { class: 'form-look' });
  const paintLook = () => fill(photo, avatar(agentForm.look, 'avatar look'));
  paintLook();
  const name = el('input', { type: 'text', maxlength: 80, placeholder: t('form.namePlaceholder'), autocomplete: 'off' });
  name.value = profile?.name || '';
  const profession = el('input', { type: 'text', maxlength: 120, placeholder: t('form.professionPlaceholder'), autocomplete: 'off' });
  profession.value = profile?.profession || '';
  const office = id
    ? null
    : el('select', {}, options.offices.map((o) => new Option(o.name, o.cwd)));
  if (office && route.cwd && options.offices.some((o) => o.cwd === route.cwd)) office.value = route.cwd;

  const provider = el('select', {}, options.providers.map((p) => new Option(PROVIDER_NAMES[p] || t(`provider.${p}`), p)));
  provider.value = profile?.provider || options.defaults.provider;
  const model = el('select');
  const modelText = el('input', { type: 'text', maxlength: 80, placeholder: t('form.modelTextPlaceholder'), autocomplete: 'off', autocapitalize: 'off' });
  const effort = el('select');
  const command = el('input', { type: 'text', maxlength: 1000, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  command.value = profile?.command || '';
  const modelBox = field(t('form.model'), el('div', { class: 'field-pair' }, model, modelText));
  const effortBox = field(t('form.effort'), effort);
  const commandBox = field(t('form.command'), command);

  const paintProvider = () => {
    const p = provider.value;
    const level = levelFor(p);
    const list = p === 'codex' ? options.models.codex : p === 'custom' ? [] : options.models.claude;
    const names = level.model && !list.includes(level.model) ? [...list, level.model] : list;
    model.replaceChildren(new Option(providerDefault(p), ''), ...names.map((m) => new Option(MODEL_NAMES[m] || m, m)));
    model.value = p === 'custom' ? '' : level.model || '';
    modelText.value = p === 'custom' ? level.model || '' : '';
    model.classList.toggle('hidden', p === 'custom');
    modelText.classList.toggle('hidden', p !== 'custom');
    effort.replaceChildren(new Option(providerDefault(p), ''), ...options.efforts.map((e) => new Option(EFFORT_NAMES[e] || e, e)));
    effort.value = level.effort || '';
    commandBox.classList.toggle('hidden', p !== 'custom');
  };
  provider.addEventListener('change', paintProvider);
  paintProvider();

  const instructions = el('textarea', { rows: 6, placeholder: t('form.instructionsPlaceholder') });
  instructions.value = profile?.instructions || '';

  const save = el('button', { type: 'submit', class: 'primary', text: id ? t('form.save') : t('form.create') });
  const form = el(
    'form',
    {
      class: 'agent-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!name.value.trim()) {
          name.focus();
          return toast(t('remote.err.noName'), true);
        }
        const p = provider.value;
        const body = {
          name: name.value.trim(),
          profession: profession.value.trim(),
          instructions: instructions.value,
          provider: p,
          model: p === 'custom' ? modelText.value.trim() : model.value,
          effort: effort.value,
          command: command.value,
          appearance: agentForm.look,
        };
        save.disabled = true;
        const result = id ? await act(`/api/agents/${encodeURIComponent(id)}/profile`, body) : await act('/api/agents', { ...body, cwd: office.value });
        save.disabled = false;
        if (result.error) return;
        if (id) {
          toast(result.restarted ? t('remote.savedRestart', { name: body.name }) : t('remote.saved'));
          history.back();
        } else {
          toast(t('remote.hired', { name: body.name }));
          await loadState();
          go({ name: 'agent', id: result.id }, { push: false });
          history.replaceState(route, '');
        }
      },
    },
    el(
      'div',
      { class: 'form-head' },
      photo,
      el('button', {
        type: 'button',
        class: 'small',
        text: t('form.random'),
        onclick: () => {
          if (typeof HabblaudAvatar === 'undefined') return;
          agentForm.look = HabblaudAvatar.randomAppearance();
          paintLook();
        },
      }),
    ),
    field(
      t('form.name'),
      el(
        'div',
        { class: 'field-pair' },
        name,
        id
          ? null
          : el('button', {
              type: 'button',
              class: 'small',
              text: '🎲',
              'aria-label': t('form.randomName'),
              title: t('form.randomName'),
              onclick: () => (name.value = suggestName()),
            }),
      ),
    ),
    field(t('form.profession'), profession),
    office ? field(t('remote.office'), office) : field(t('remote.office'), el('div', { class: 'field-static', text: profile.office })),
    field(t('form.provider'), provider, id ? t('form.providerHint') : null),
    commandBox,
    modelBox,
    effortBox,
    field(t('form.instructions'), instructions),
    id ? el('p', { class: 'field-hint', text: t('form.editHint') }) : null,
    el('div', { class: 'form-actions' }, el('button', { type: 'button', text: t('form.cancel'), onclick: () => history.back() }), save),
  );
  view.replaceChildren(form);
}

// ---------- Notifications (Web Push, see src/push.js and src/remote/sw.js) ----------

// unsupported | install (iPhone: add to Home Screen first) | denied | off | on
let pushState = 'unsupported';
let pushEndpoint = '';
let pushBusy = false;

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromB64url(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

const pushRegistration = () => (pushSupported() ? navigator.serviceWorker.getRegistration().catch(() => null) : Promise.resolve(null));

async function loadPush() {
  const reg = await pushRegistration();
  let next;
  if (!reg) next = isIos() && !standalone() ? 'install' : 'unsupported';
  else if (Notification.permission === 'denied') next = 'denied';
  else {
    const sub = await reg.pushManager.getSubscription().catch(() => null);
    const info = await api('/api/push', { endpoint: sub?.endpoint || '' });
    if (info.error) next = 'unsupported'; // computer app without phone notifications
    else if (sub && info.subscribed) next = 'on';
    else if (sub && Notification.permission === 'granted' && b64url(sub.options.applicationServerKey) === info.publicKey) {
      // The computer forgot this phone (new access code): send the subscription again.
      next = (await api('/api/push/subscribe', { subscription: sub.toJSON() })).error ? 'off' : 'on';
    } else next = 'off';
    pushEndpoint = next === 'on' ? sub.endpoint : '';
  }
  if (next !== pushState) {
    pushState = next;
    renderOffices();
  }
}

async function enablePush() {
  if (pushBusy) return;
  pushBusy = true;
  renderOffices();
  try {
    // First thing in the tap: iOS only asks for permission inside a user gesture.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      pushState = permission === 'denied' ? 'denied' : 'off';
      return;
    }
    const reg = await pushRegistration();
    const info = await api('/api/push', {});
    if (!reg || info.error) throw new Error('push');
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with another computer's key doesn't work for this one.
    if (sub && b64url(sub.options.applicationServerKey) !== info.publicKey) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(info.publicKey) });
    if ((await api('/api/push/subscribe', { subscription: sub.toJSON() })).error) throw new Error('push');
    pushEndpoint = sub.endpoint;
    pushState = 'on';
    toast(t('remote.pushEnabled'));
  } catch {
    toast(t('remote.pushFailed'), true);
  } finally {
    pushBusy = false;
    renderOffices();
  }
}

async function disablePush() {
  const reg = await pushRegistration();
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  await api('/api/push/unsubscribe', { endpoint: pushEndpoint || sub?.endpoint || '' });
  await sub?.unsubscribe().catch(() => {});
  pushEndpoint = '';
  pushState = 'off';
  renderOffices();
}

const testPush = () => act('/api/push/test', { endpoint: pushEndpoint }, t('remote.pushTestSent'));

function pushCard() {
  if (pushState === 'unsupported') return null;
  const card = (text, ...buttons) =>
    el('div', { class: `push-card ${pushState}` }, el('div', { class: 'push-text', text }), buttons.length ? el('div', { class: 'push-actions' }, buttons) : null);
  if (pushState === 'install') return card(t('remote.pushInstall'));
  if (pushState === 'denied') return card(t('remote.pushDenied'));
  if (pushState === 'off')
    return card(t('remote.pushOffer'), el('button', { type: 'button', class: 'primary small', disabled: pushBusy, onclick: enablePush, text: t('remote.pushEnable') }));
  return card(
    t('remote.pushOn'),
    el('button', { type: 'button', class: 'small', onclick: testPush, text: t('remote.pushTest') }),
    el('button', { type: 'button', class: 'link danger', onclick: disablePush, text: t('remote.pushDisable') }),
  );
}

// Tap on a notification while the page is open (the service worker sends the agent).
navigator.serviceWorker?.addEventListener('message', (ev) => {
  if (ev.data?.type === 'open-agent' && ev.data.agentId && started) go({ name: 'agent', id: String(ev.data.agentId) });
});

// Hora do build do app do Mac que mandou esta interface.
function buildStamp() {
  const build = MoLoader.build;
  const when = new Date(build?.at);
  const time = Number.isNaN(when.getTime()) ? 'dev' : when.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
  return el('div', { class: 'build-stamp', text: t('remote.build', { time: build?.commit ? `${time} · ${build.commit}` : time }) });
}

// ---------- Início ----------

// Conectou (ou reconectou). Na primeira vez, pega os textos e monta a tela.
async function onReady() {
  if (started) return refreshAll();
  const hello = await api('/api/hello');
  if (hello.error || started) return;
  started = true;
  strings = { ...strings, ...hello.i18n.strings };
  document.documentElement.lang = hello.i18n.lang;
  speechLang = hello.i18n.lang;
  const [agentsTab, boardTab, notesTab, artifactsTab] = tabsEl.querySelectorAll('button');
  agentsTab.textContent = t('remote.agents');
  boardTab.textContent = t('remote.tasks');
  notesTab.textContent = t('remote.notes');
  if (artifactsTab) artifactsTab.textContent = t('remote.artifacts');
  backBtn.setAttribute('aria-label', t('remote.back'));
  addBtn.setAttribute('aria-label', t('form.newTitle'));
  // Opened from a notification tap (?agent=id): start on that agent, with the list behind it.
  const fromPush = new URLSearchParams(location.search).get('agent');
  history.replaceState(route, '', location.pathname);
  go(route, { push: false });
  if (fromPush) go({ name: 'agent', id: fromPush });
  refreshAll();
  loadPush();
}

MoLoader.onReady(onReady);
MoLoader.onEvent(handleEvent);
MoLoader.onConn(setConn);
setConn(MoLoader.connected);
view.replaceChildren(spinner());
