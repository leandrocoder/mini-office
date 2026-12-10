/* global HabblaudAvatar, MoLoader */
// Interface da página do celular. Vem do Mac pela rota /api/ui e o carregador
// (src/remote/loader.js, no GitHub Pages) monta na página depois de conectar. Toda conversa
// com o Mac passa pelo MoLoader: api(), eventos ao vivo e o estado da conexão.
'use strict';

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');
const connEl = document.getElementById('conn');
const toastEl = document.getElementById('toast');
const addBtn = document.getElementById('add');
const navBtn = document.getElementById('nav');
const drawerEl = document.getElementById('drawer');

let strings = {};
let state = null; // { me, agents, offices, officeNames }
// home (the office: who needs you and the team) | ext (id, view, params: an extension's screen) |
// manage (the extensions) | agent (id) | form (id; without id = hire)
let route = { name: 'home' };
let detail = null; // dados do agente aberto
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
  if (event === 'agents') loadState();
  else if (event === 'screen' && route.name === 'agent' && payload?.id === route.id) loadDetail();
  else if (event === 'screen') stateSoon(); // um menu pode ter aberto na tela de alguém
  else if (event === 'extensions') loadExtensions();
  else if (event === 'ext' && payload?.id) extEvent(payload.id, payload.topic, payload.payload);
}

// ---------- Dados ----------

const needsYou = (a) => a.running && (a.waiting || a.menu || a.attention === 'approval' || a.attention === 'question');

let lastWaiting = new Set();
let primed = false; // a primeira leitura só registra quem já estava esperando

async function loadState() {
  const next = await api('/api/state');
  if (next.error) return;
  state = next;
  if (!officeCwds().includes(currentCwd)) setOffice(officeCwds()[0] || '');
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
  paintNavDot();
  if (drawerOpen) paintDrawer();
  if (route.name === 'home') renderHome();
  if (route.name === 'agent') loadDetail();
  extEvent('*', 'agents');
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
      if (data.error === 'notFound') return go({ name: 'home' });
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

function refreshAll() {
  loadState();
  loadExtensions();
  extEvent('*', 'connected');
}

// ---------- Navegação ----------

// The office the menu and the extensions are on (the phone remembers it).
const OFFICE_KEY = 'mini-office-office';
let currentCwd = storage((s) => s.getItem(OFFICE_KEY)) || '';

function setOffice(cwd) {
  if (cwd === currentCwd) return;
  currentCwd = cwd;
  storage((s) => s.setItem(OFFICE_KEY, cwd));
}

// Top screens get the menu button; the ones you go into get the back button.
const isTopScreen = (r) => r.name === 'home' || r.name === 'manage' || (r.name === 'ext' && !r.view);

function go(next, { push = true, replace = false } = {}) {
  leaveExt();
  closeDrawer();
  stopVoice();
  detail = null;
  agentDom = null;
  pendingSent = [];
  clearAttachments();
  view.className = '';
  document.body.classList.remove('with-composer');
  rootStyle.setProperty('--shortcuts-h', '0px');
  document.querySelector('.top .agent-head')?.remove();
  titleEl.classList.remove('hidden');
  topBar.append(connEl); // volta para o canto da barra (no chat ela fica na foto)
  menuOpen = false;
  route = next;
  if (replace) history.replaceState(next, '');
  else if (push) history.pushState(next, '');
  const top = isTopScreen(next);
  backBtn.classList.toggle('hidden', top);
  navBtn.classList.toggle('hidden', !top);
  setHeaderAction(next.name === 'home' ? { label: t('form.newTitle'), onclick: () => go({ name: 'form', cwd: currentCwd }) } : null);
  agentForm = null;
  if (next.name === 'home') {
    titleEl.textContent = officeLabel(currentCwd) || 'Mini Office';
    renderHome();
  } else if (next.name === 'ext') {
    openExt(next);
  } else if (next.name === 'manage') {
    titleEl.textContent = t('remote.manageExtensions');
    renderManage();
  } else if (next.name === 'agent') {
    const a = agentById(next.id);
    titleEl.textContent = a?.name || '';
    draft = '';
    view.replaceChildren(spinner());
    loadDetail();
  } else if (next.name === 'form') {
    titleEl.textContent = t(next.id ? 'form.editTitle' : 'form.newTitle');
    view.replaceChildren(spinner());
    loadForm(next.id);
  }
  window.scrollTo(0, 0);
}

// Routes saved by an older page (offices, office tabs, cards...) start at home.
const KNOWN_ROUTES = new Set(['home', 'ext', 'manage', 'agent', 'form']);
window.addEventListener('popstate', (ev) => go(KNOWN_ROUTES.has(ev.state?.name) ? ev.state : { name: 'home' }, { push: false }));
backBtn.addEventListener('click', () => history.back());

// The button on the right of the top bar: hire on the office screen, whatever an extension sets
// on its screens (ext.action).
let headerAction = null;
function setHeaderAction(action) {
  headerAction = action;
  addBtn.classList.toggle('hidden', !action);
  if (!action) return;
  addBtn.setAttribute('aria-label', action.label || '');
  addBtn.title = action.label || '';
  addBtn.textContent = action.icon || '+';
}
addBtn.addEventListener('click', () => headerAction?.onclick?.());
navBtn.addEventListener('click', () => (drawerOpen ? closeDrawer() : openDrawer()));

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

// ---------- Tela: o escritório ----------
// Who needs you first, then the whole team of the office picked in the menu.

const officeLabel = (cwd) => state?.officeNames[cwd] || String(cwd || '').split('/').pop() || '';

function officeCwds() {
  if (!state) return [];
  return [...state.offices, ...state.agents.map((a) => a.cwd)].filter((c, i, all) => all.indexOf(c) === i);
}

const agentsIn = (cwd) => state.agents.filter((a) => a.cwd === cwd);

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

function renderHome() {
  if (route.name !== 'home') return;
  if (!state) return view.replaceChildren(spinner());
  const cwd = currentCwd;
  titleEl.textContent = officeLabel(cwd) || 'Mini Office';
  if (!cwd) return fill(view, pushCard(), el('div', { class: 'empty', text: t('remote.noOffices') }));
  const list = agentsIn(cwd);
  const urgent = list.filter(needsYou);
  // Who is working first, then who is free, then who is away.
  const rank = (a) => (isWorking(a) ? 0 : a.running ? 1 : 2);
  const rest = list.filter((a) => !needsYou(a)).sort((x, y) => rank(x) - rank(y));
  const elsewhere = officeCwds()
    .filter((c) => c !== cwd)
    .map((c) => [c, agentsIn(c).filter(needsYou).length])
    .filter(([, n]) => n);
  fill(
    view,
    pushCard(),
    urgent.length ? el('section', { class: 'group urgent' }, el('h2', { text: `${t('remote.needYouTitle')} · ${urgent.length}` }), urgent.map(agentRow)) : null,
    elsewhere.length
      ? el(
          'div',
          { class: 'elsewhere' },
          elsewhere.map(([c, n]) =>
            el('button', { type: 'button', class: 'pill urgent', onclick: () => switchOffice(c), text: `${officeLabel(c)} · ${t('remote.officeWaiting', { count: n })}` }),
          ),
        )
      : null,
    el('section', { class: 'group' }, el('h2', { text: `${t('remote.team')} · ${list.length}` }), rest.length || urgent.length ? rest.map(agentRow) : el('div', { class: 'empty', text: t('remote.noAgents') })),
  );
}

function switchOffice(cwd) {
  setOffice(cwd);
  if (route.name === 'home') {
    closeDrawer();
    renderHome();
  } else go({ name: 'home' }, { replace: isTopScreen(route) });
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
    const shortcuts = el('div', { class: 'shortcuts hidden' });
    agentShortcuts(a, shortcuts);
    parts.push(
      el(
        'div',
        { class: 'composer-bar' },
        shortcuts,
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
    if (profile?.error === 'notFound') return go({ name: 'home' });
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
    renderHome();
  }
}

async function enablePush() {
  if (pushBusy) return;
  pushBusy = true;
  renderHome();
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
    renderHome();
  }
}

async function disablePush() {
  const reg = await pushRegistration();
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  await api('/api/push/unsubscribe', { endpoint: pushEndpoint || sub?.endpoint || '' });
  await sub?.unsubscribe().catch(() => {});
  pushEndpoint = '';
  pushState = 'off';
  renderHome();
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

// ---------- Side menu ----------
// The office (switch it here), the team, and every extension the computer runs: the ones with a
// phone screen open it, the others show as "only on the computer". A search finds one fast.

let drawerOpen = false;
let officesOpen = false;
let drawerQuery = '';
let drawerSearch = null; // the search field, kept so the keyboard stays up while typing
const summaries = new Map(); // extension id -> short text from its summary()

const ICON_MENU = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M4 7h16M4 12h16M4 17h16"/></svg>';
navBtn.innerHTML = `${ICON_MENU}<span class="nav-dot hidden"></span>`;

// The dot on the menu button: someone in any office is waiting for you.
function paintNavDot() {
  navBtn.querySelector('.nav-dot')?.classList.toggle('hidden', !state?.agents.some(needsYou));
}

function openDrawer() {
  if (drawerOpen) return;
  drawerOpen = true;
  officesOpen = false;
  drawerQuery = '';
  drawerSearch = null;
  document.body.classList.add('drawer-open');
  paintDrawer();
  drawerEl.classList.remove('hidden');
  requestAnimationFrame(() => drawerEl.classList.add('open'));
  refreshSummaries();
}

function closeDrawer() {
  if (!drawerOpen) return;
  drawerOpen = false;
  document.body.classList.remove('drawer-open');
  drawerEl.classList.remove('open');
  drawerEl.classList.add('hidden');
}

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && drawerOpen) closeDrawer();
});

function extIcon(item, cls = 'ext-icon') {
  const box = el('span', { class: cls, 'aria-hidden': 'true' });
  if (item.iconData) box.append(el('img', { src: item.iconData, alt: '' }));
  else box.textContent = item.icon || (item.name || '?').slice(0, 1).toUpperCase();
  return box;
}

function drawerOffice() {
  const cwds = officeCwds();
  const waitingIn = (cwd) => agentsIn(cwd).filter(needsYou).length;
  const head = el(
    'button',
    { type: 'button', class: 'office-switch', 'aria-expanded': String(officesOpen), onclick: () => ((officesOpen = !officesOpen), paintDrawer()) },
    el('span', { class: 'office-mark', text: (officeLabel(currentCwd) || '?').slice(0, 2).toLowerCase() }),
    el(
      'span',
      { class: 'office-switch-text' },
      el('span', { class: 'office-switch-name', text: officeLabel(currentCwd) || t('remote.noOffices') }),
      el('span', { class: 'office-switch-sub', text: t('remote.officeSub', { count: currentCwd ? agentsIn(currentCwd).length : 0 }) }),
    ),
    cwds.length > 1 ? el('span', { class: 'office-switch-caret', text: officesOpen ? '▴' : '▾' }) : null,
  );
  const list =
    officesOpen && cwds.length > 1
      ? el(
          'div',
          { class: 'office-list' },
          cwds.map((cwd) =>
            el(
              'button',
              { type: 'button', class: `drawer-item${cwd === currentCwd ? ' on' : ''}`, onclick: () => switchOffice(cwd) },
              el('span', { class: 'drawer-label', text: officeLabel(cwd) }),
              waitingIn(cwd) ? el('span', { class: 'count urgent', text: String(waitingIn(cwd)) }) : el('span', { class: 'count', text: String(agentsIn(cwd).length) }),
            ),
          ),
        )
      : null;
  return [head, list];
}

function drawerExtensions() {
  const items = orderedExtensions();
  const q = drawerQuery.trim().toLowerCase();
  const shown = items.filter((x) => !q || x.name.toLowerCase().includes(q));
  if (!drawerSearch) {
    drawerSearch = el('input', { type: 'search', placeholder: t('remote.searchExtensions'), 'aria-label': t('remote.searchExtensions'), autocomplete: 'off' });
    drawerSearch.addEventListener('input', () => {
      drawerQuery = drawerSearch.value;
      paintDrawer();
    });
  }
  const row = (x) => {
    const on = route.name === 'ext' && route.id === x.id;
    if (!x.phone)
      return el(
        'div',
        { class: 'drawer-item ext off' },
        extIcon(x),
        el('span', { class: 'drawer-text' }, el('span', { class: 'drawer-label', text: x.name }), el('span', { class: 'drawer-sub', text: t('remote.desktopOnly') })),
      );
    const sub = summaries.get(x.id);
    return el(
      'button',
      { type: 'button', class: `drawer-item ext${on ? ' on' : ''}`, onclick: () => go({ name: 'ext', id: x.id }, { replace: isTopScreen(route) && route.name !== 'home' }) },
      extIcon(x),
      el('span', { class: 'drawer-text' }, el('span', { class: 'drawer-label', text: x.name }), sub ? el('span', { class: `drawer-sub${sub.hot ? ' hot' : ''}`, text: sub.text }) : null),
    );
  };
  return el(
    'section',
    { class: 'drawer-exts' },
    el('h2', { text: `${t('remote.extensions')} · ${items.length}` }),
    items.length > 5 ? el('label', { class: 'drawer-search' }, drawerSearch) : null,
    shown.length ? shown.map(row) : el('p', { class: 'muted drawer-none', text: items.length ? t('remote.noExtensionMatch') : t('remote.noExtensions') }),
  );
}

function paintDrawer() {
  if (!drawerOpen) return;
  const hadFocus = document.activeElement === drawerSearch;
  const waiting = state ? agentsIn(currentCwd).filter(needsYou).length : 0;
  const onHome = route.name === 'home';
  const scrim = el('button', { type: 'button', class: 'drawer-scrim', 'aria-label': t('remote.closeMenu'), onclick: closeDrawer });
  const aside = el(
    'aside',
    { class: 'drawer-panel', 'aria-label': t('remote.sideMenu') },
    el(
      'div',
      { class: 'drawer-head' },
      el('div', { class: 'drawer-office' }, drawerOffice(), el('button', { type: 'button', class: 'drawer-close', 'aria-label': t('remote.closeMenu'), onclick: closeDrawer, text: '✕' })),
      el(
        'button',
        { type: 'button', class: `drawer-item${onHome ? ' on' : ''}`, onclick: () => go({ name: 'home' }) },
        el('span', { class: 'drawer-glyph', text: '👥' }),
        el('span', { class: 'drawer-label', text: t('remote.team') }),
        waiting ? el('span', { class: 'count urgent', text: String(waiting) }) : el('span', { class: 'count', text: String(state ? agentsIn(currentCwd).length : 0) }),
      ),
    ),
    el('div', { class: 'drawer-body' }, drawerExtensions()),
    el(
      'div',
      { class: 'drawer-foot' },
      el(
        'button',
        { type: 'button', class: `drawer-item${route.name === 'manage' ? ' on' : ''}`, onclick: () => go({ name: 'manage' }) },
        el('span', { class: 'drawer-glyph', text: '⊞' }),
        el('span', { class: 'drawer-label', text: t('remote.manageExtensions') }),
      ),
      buildStamp(),
    ),
  );
  const body = drawerEl.querySelector('.drawer-body');
  const scroll = body ? body.scrollTop : 0;
  drawerEl.replaceChildren(scrim, aside);
  aside.querySelector('.drawer-body').scrollTop = scroll;
  if (hadFocus && drawerSearch.isConnected) drawerSearch.focus();
}

// ---------- Extensions ----------
// The computer sends the list of extensions it runs. One with a phone.js gets a screen here:
// the phone downloads the file (only when it changed), runs it, and phone.js registers with
// MiniOfficePhone.extension({ render, summary, agentActions }). See WRITING-EXTENSIONS.md.

let extList = []; // [{ id, name, description, icon, iconData, phone, official }]
const extUi = new Map(); // id -> { hash, def, strings, css, error }
let registering = null; // the entry a phone.js that is loading registers into
let scriptQueue = Promise.resolve();
let extSession = null; // the open extension screen: { id, listeners, leave }

window.MiniOfficePhone = {
  version: 1,
  extension(def) {
    if (registering && def && typeof def === 'object') registering.def = def;
  },
};

const ORDER_KEY = 'mini-office-ext-order';
const extOrder = () => storage((s) => JSON.parse(s.getItem(ORDER_KEY) || '[]')) || [];

// The menu's order: the one picked in Manage, then the rest by name; phone screens first.
function orderedExtensions() {
  const order = extOrder();
  const at = (id) => (order.includes(id) ? order.indexOf(id) : 1e6);
  return [...extList].sort((a, b) => Number(b.phone) - Number(a.phone) || at(a.id) - at(b.id) || a.name.localeCompare(b.name));
}

function saveOrder(ids) {
  storage((s) => s.setItem(ORDER_KEY, JSON.stringify(ids)));
}

let extListBusy = null;
async function loadExtensions() {
  if (extListBusy) return extListBusy;
  extListBusy = (async () => {
    const res = await api('/api/extensions');
    if (res.error) return;
    extList = res.items || [];
    for (const id of [...extUi.keys()]) if (!extList.some((x) => x.id === id && x.phone)) dropExtUi(id);
    await Promise.all(extList.filter((x) => x.phone).map((x) => loadExtUi(x.id)));
    if (drawerOpen) {
      paintDrawer();
      refreshSummaries();
    }
    if (route.name === 'manage') renderManage();
    if (route.name === 'ext') {
      if (!extList.some((x) => x.id === route.id)) go({ name: 'home' }, { replace: true });
      else if (extSession?.stale) go(route, { push: false });
    }
  })();
  try {
    return await extListBusy;
  } finally {
    extListBusy = null;
  }
}

function dropExtUi(id) {
  const entry = extUi.get(id);
  entry?.css?.remove();
  extUi.delete(id);
}

// Downloads phone.js (and phone.css) when the computer has a newer one, and runs it.
async function loadExtUi(id) {
  const had = extUi.get(id);
  const res = await api('/api/extensions/ui', { id, have: had?.hash || '' });
  if (res.error) {
    if (had) dropExtUi(id);
    return null;
  }
  if (had && had.hash === res.hash) return had;
  if (had) dropExtUi(id);
  const entry = { hash: res.hash, def: null, strings: res.files.strings || {}, css: null, error: null };
  if (res.files.css) {
    entry.css = el('link', { rel: 'stylesheet', href: URL.createObjectURL(new Blob([res.files.css], { type: 'text/css' })) });
    document.head.append(entry.css);
  }
  // One phone.js runs at a time: each registers into the entry that is loading.
  const run = scriptQueue.then(async () => {
    registering = entry;
    try {
      await runScript(res.files.js);
    } finally {
      registering = null;
    }
  });
  scriptQueue = run.catch(() => {});
  await run;
  if (!entry.def) entry.error = 'noRegister';
  extUi.set(id, entry);
  if (route.name === 'ext' && route.id === id && extSession) extSession.stale = true;
  return entry;
}

// Like the loader: the page's CSP only runs scripts from Blob URLs.
function runScript(code) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    s.onload = s.onerror = () => {
      URL.revokeObjectURL(s.src);
      s.remove();
      resolve();
    };
    document.body.append(s);
  });
}

// Events an extension sends (ctx.send, ctx.remote.broadcast) go to its open screen. '*' is the
// app itself: 'agents' when the team changed, 'connected' after the phone reconnects.
function extEvent(id, topic, payload) {
  const session = extSession;
  if (!session || (id !== '*' && id !== session.id)) return;
  for (const [name, fn] of session.listeners) {
    if (name !== topic) continue;
    try {
      fn(payload);
    } catch (err) {
      console.warn(`[ext:${session.id}]`, err);
    }
  }
}

function leaveExt() {
  const session = extSession;
  extSession = null;
  if (!session) return;
  for (const fn of session.leave) {
    try {
      fn();
    } catch {}
  }
}

const extName = (id) => extList.find((x) => x.id === id)?.name || id;

function format(text, vars) {
  return vars ? String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : String(text);
}

function errorText(res) {
  const code = res?.error || 'failed';
  const own = t(`remote.err.${code}`);
  return own === `remote.err.${code}` ? t('remote.err.failed') : own;
}

// What an extension's phone.js gets. session: the open screen (null for summary/agentActions).
function extApi(id, session, cwd = null) {
  const entry = extUi.get(id);
  const live = () => !session || extSession === session;
  const r = session ? route : null;
  const office = cwd || r?.cwd || currentCwd;
  const api_ = {
    id,
    office,
    officeName: (cwd = office) => officeLabel(cwd),
    offices: () => officeCwds().map((cwd) => ({ cwd, name: officeLabel(cwd) })),
    view: r?.view || '',
    params: r?.params || {},
    root: view,
    t: (key, vars) => format(entry?.strings[key] ?? key, vars),
    lang: document.documentElement.lang || 'en',
    // Calls the extension on the computer (ctx.remote.handle, else ctx.handle). Throws an Error
    // with .code when the call failed; what the handler returns comes back as is.
    async call(name, ...args) {
      const res = await api('/api/extensions/call', { id, name, args });
      if (res.error) throw Object.assign(new Error(errorText(res)), { code: res.error, detail: res.detail || '' });
      return res.value;
    },
    on(topic, fn) {
      if (session) session.listeners.push([String(topic), fn]);
    },
    onLeave(fn) {
      if (session) session.leave.push(fn);
    },
    live,
    // Screens inside the extension: go('card', { id }) opens one (back returns), replace() swaps it.
    go: (name, params = {}) => go({ name: 'ext', id, cwd: office, view: String(name || ''), params }),
    replace: (name, params = {}) => go({ name: 'ext', id, cwd: office, view: String(name || ''), params }, { replace: true }),
    back: () => history.back(),
    setTitle: (text) => live() && (titleEl.textContent = String(text ?? '')),
    action: (opts) => live() && setHeaderAction(opts ? { label: opts.label, icon: opts.icon || '+', onclick: opts.onclick } : null),
    // The screen without the side padding (a page in a frame, a map...).
    fullBleed: (on = true) => live() && view.classList.toggle('full-bleed', !!on),
    me: () => ({ ...(state?.me || {}) }),
    agents: (cwd = office) => (state?.agents || []).filter((a) => !cwd || a.cwd === cwd),
    agent: (agentId) => agentById(agentId) || null,
    agentDetail: async (agentId) => {
      const res = await api(`/api/agents/${encodeURIComponent(agentId)}`);
      return res.error ? null : res;
    },
    openAgent: (agentId) => go({ name: 'agent', id: agentId }),
    // A request to the agent, as if typed in its chat.
    message: async (agentId, text) => {
      const res = await api(`/api/agents/${encodeURIComponent(agentId)}/message`, { text: String(text || '') });
      if (res.error) throw Object.assign(new Error(errorText(res)), { code: res.error });
      return res;
    },
    toast: (text, error = false) => toast(String(text), error),
    errorText: (err) => (err?.message ? err.message : errorText(err)),
    confirm: (text) => window.confirm(String(text)),
    // DOM helpers and pieces of the app's look (see the classes in WRITING-EXTENSIONS.md).
    el,
    fill,
    field,
    spinner,
    empty: (text) => el('div', { class: 'empty', text }),
    richText: (text) => richText(String(text || '')),
    avatar: (appearance) => avatar(appearance),
    timeAgo: (iso) => timeAgo(iso),
    shortTokens: (n) => shortTokens(Number(n) || 0),
  };
  return api_;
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

async function openExt(r) {
  const session = { id: r.id, listeners: [], leave: [], stale: false };
  extSession = session;
  if (r.cwd && r.cwd !== currentCwd && officeCwds().includes(r.cwd)) setOffice(r.cwd);
  titleEl.textContent = extName(r.id);
  view.replaceChildren(spinner());
  const entry = extUi.get(r.id) || (await loadExtUi(r.id));
  if (extSession !== session) return;
  if (!entry?.def?.render) {
    const item = extList.find((x) => x.id === r.id);
    return fill(view, el('div', { class: 'empty', text: item && !item.phone ? t('remote.desktopOnly') : t('remote.extFailed') }));
  }
  try {
    await entry.def.render(extApi(r.id, session));
  } catch (err) {
    console.warn(`[ext:${r.id}] render`, err);
    if (extSession === session) fill(view, el('div', { class: 'empty', text: t('remote.extFailed') }), el('pre', { class: 'ext-error', text: String(err?.message || err) }));
  }
}

// The short line under each extension in the menu ("2 to review").
async function refreshSummaries() {
  await Promise.all(
    extList
      .filter((x) => x.phone && extUi.get(x.id)?.def?.summary)
      .map(async (x) => {
        try {
          const out = await extUi.get(x.id).def.summary(extApi(x.id, null));
          const text = typeof out === 'string' ? out : out?.text;
          if (text) summaries.set(x.id, { text: String(text).slice(0, 60), hot: !!out?.hot });
          else summaries.delete(x.id);
        } catch {
          summaries.delete(x.id);
        }
      }),
  );
  paintDrawer();
}

// Buttons the extensions put above the agent's message box (ext agentActions(ext, agent)).
async function agentShortcuts(a, box) {
  const lists = await Promise.all(
    orderedExtensions()
      .filter((x) => x.phone && extUi.get(x.id)?.def?.agentActions)
      .map(async (x) => {
        try {
          const list = await extUi.get(x.id).def.agentActions(extApi(x.id, null, a.cwd), { ...a });
          return (Array.isArray(list) ? list : []).slice(0, 6).map((b) => ({ ...b, ext: x.id }));
        } catch {
          return [];
        }
      }),
  );
  const buttons = lists.flat().filter((b) => b && b.label && typeof b.onclick === 'function');
  if (!box.isConnected) return;
  fill(
    box,
    buttons.map((b) =>
      el('button', {
        type: 'button',
        class: `shortcut${b.tone ? ` ${b.tone}` : ''}`,
        title: extName(b.ext),
        onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try {
            await b.onclick();
          } catch (err) {
            toast(err?.message || t('remote.err.failed'), true);
          } finally {
            if (ev.currentTarget) ev.currentTarget.disabled = false;
          }
        },
        text: String(b.label).slice(0, 40),
      }),
    ),
  );
  box.classList.toggle('hidden', !buttons.length);
  const stick = nearBottom();
  rootStyle.setProperty('--shortcuts-h', buttons.length ? `${box.offsetHeight}px` : '0px');
  if (stick) window.scrollTo(0, document.documentElement.scrollHeight);
}

// ---------- Screen: manage extensions ----------
// The order of the menu (up and down), what each one does, and adding more from a git repo,
// like the store on the computer.

let repoBox = null; // { input, result, picked, busy }

function renderManage() {
  if (route.name !== 'manage') return;
  const items = orderedExtensions();
  const move = (id, by) => {
    const ids = orderedExtensions().map((x) => x.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(ids);
    renderManage();
  };
  const phoneCount = items.filter((x) => x.phone).length;
  const rows = items.map((x, i) =>
    el(
      'div',
      { class: `manage-row${x.phone ? '' : ' off'}` },
      extIcon(x, 'ext-icon big'),
      el(
        'div',
        { class: 'manage-text' },
        el('div', { class: 'manage-name' }, el('span', { text: x.name }), x.official ? el('span', { class: 'prof', text: t('remote.official') }) : null),
        el('div', { class: 'manage-desc', text: x.description || '' }),
        x.phone ? null : el('div', { class: 'manage-off', text: t('remote.desktopOnly') }),
      ),
      x.phone
        ? el(
            'div',
            { class: 'manage-move' },
            el('button', { type: 'button', class: 'small', 'aria-label': t('remote.moveUp'), disabled: i === 0, onclick: () => move(x.id, -1), text: '↑' }),
            el('button', { type: 'button', class: 'small', 'aria-label': t('remote.moveDown'), disabled: i >= phoneCount - 1, onclick: () => move(x.id, 1), text: '↓' }),
          )
        : null,
    ),
  );
  fill(view, el('p', { class: 'muted manage-hint', text: t('remote.manageHint') }), items.length ? rows : el('div', { class: 'empty', text: t('remote.noExtensions') }), repoSection());
}

function repoSection() {
  if (!repoBox) {
    const input = el('input', { type: 'text', placeholder: t('remote.repoPlaceholder'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    repoBox = { input, result: null, picked: new Set(), busy: false, open: false };
  }
  const box = repoBox;
  if (!box.open)
    return el('button', { type: 'button', class: 'repo-add', onclick: () => ((box.open = true), renderManage(), box.input.focus()), text: `+ ${t('remote.addFromRepo')}` });
  const look = async () => {
    if (!box.input.value.trim() || box.busy) return;
    box.busy = true;
    renderManage();
    const res = await api('/api/extensions/preview', { repo: box.input.value.trim() });
    box.busy = false;
    if (res.error) {
      box.result = null;
      toast(storeError(res), true);
    } else {
      box.result = res;
      box.picked = new Set(res.items.filter((x) => !x.error && !x.sameSource).map((x) => x.subdir));
    }
    renderManage();
  };
  const install = async () => {
    if (!box.picked.size || box.busy) return;
    box.busy = true;
    renderManage();
    const res = await api('/api/extensions/install', { repo: box.input.value.trim(), subdirs: [...box.picked] });
    box.busy = false;
    if (res.error) toast(storeError(res), true);
    else if (res.errors?.length) toast(res.errors.map((e) => `${e.subdir || e.id}: ${storeError(e)}`).join('\n'), true);
    else {
      toast(t('remote.repoInstalled', { count: res.installed.length }));
      repoBox = null;
    }
    await loadExtensions();
    renderManage();
  };
  const found = box.result
    ? el(
        'div',
        { class: 'repo-found' },
        box.result.items.map((x) => {
          const check = el('input', { type: 'checkbox', disabled: !!x.error });
          check.checked = box.picked.has(x.subdir);
          check.addEventListener('change', () => (check.checked ? box.picked.add(x.subdir) : box.picked.delete(x.subdir)));
          return el(
            'label',
            { class: 'check-row repo-item' },
            check,
            el(
              'span',
              {},
              el('strong', { text: x.name }),
              x.installed ? el('span', { class: 'muted', text: ` · ${t('remote.repoAlready')}` }) : null,
              el('span', { class: 'manage-desc', text: x.error || x.description || '' }),
            ),
          );
        }),
        el('p', { class: 'muted', text: t('remote.repoWarning') }),
        el('button', { type: 'button', class: 'primary', disabled: box.busy || undefined, onclick: install, text: box.busy ? '…' : t('remote.repoInstall') }),
      )
    : null;
  return el(
    'section',
    { class: 'card repo-box' },
    field(t('remote.addFromRepo'), box.input, t('remote.repoHint')),
    el('div', { class: 'form-actions' }, el('button', { type: 'button', onclick: () => ((repoBox = null), renderManage()), text: t('form.cancel') }), el('button', { type: 'button', class: box.result ? '' : 'primary', disabled: box.busy || undefined, onclick: look, text: box.busy && !box.result ? '…' : t('remote.repoLook') })),
    found,
  );
}

// The store's error texts, the same the computer shows.
function storeError(res) {
  const key = `extensions.error.${res.error}`;
  const text = t(key, { detail: res.detail || '' });
  return text === key ? t('extensions.error', { detail: res.detail || res.error }) : text;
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
  backBtn.setAttribute('aria-label', t('remote.back'));
  navBtn.setAttribute('aria-label', t('remote.openMenu'));
  navBtn.title = t('remote.openMenu');
  // Opened from a notification tap (?agent=id): start on that agent, with the list behind it.
  const fromPush = new URLSearchParams(location.search).get('agent');
  history.replaceState(route, '', location.pathname);
  await loadState();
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
