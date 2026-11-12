/* global HabblaudAvatar */
// Página do celular. Fala só com o Mini Office (mesma origem), com o token de
// pareamento que veio no QR code (#k=...). Sem token, mostra como parear.
'use strict';

const TOKEN_KEY = 'mini-office-token';
const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');
const connEl = document.getElementById('conn');
const tabsEl = document.getElementById('tabs');
const toastEl = document.getElementById('toast');

let token = null;
let strings = {};
let state = null; // { me, agents, offices, officeNames }
let route = { name: 'agents' }; // agents | agent (id) | board
let detail = null; // dados do agente aberto
let boards = null;
let wrapLines = true;
let draft = '';

// ---------- Token ----------

function storage(fn) {
  try {
    return fn(window.localStorage);
  } catch {
    return null;
  }
}

function readToken() {
  const m = location.hash.match(/[#&]k=([\w-]+)/);
  if (m) {
    storage((s) => s.setItem(TOKEN_KEY, m[1]));
    history.replaceState(null, '', location.pathname);
    return m[1];
  }
  return storage((s) => s.getItem(TOKEN_KEY));
}

// ---------- Textos ----------

function t(key, vars) {
  const text = strings[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : text;
}

// ---------- API ----------

class Unauthorized extends Error {}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (res.status === 401) throw new Unauthorized();
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.error) data.error = 'failed';
  return data;
}

// Ação com aviso do resultado: erro conhecido vira uma frase.
async function act(path, body, okText) {
  try {
    const result = await api(path, body);
    if (result.error) toast(t(`remote.err.${result.error}`), true);
    else if (okText) toast(okText);
    return result;
  } catch (err) {
    if (err instanceof Unauthorized) return showPairing(true);
    toast(t('remote.err.failed'), true);
    return { error: 'failed' };
  }
}

// ---------- Eventos ao vivo ----------
// fetch com leitura em pedaços (o EventSource não manda o cabeçalho com o token).

let streamCtl = null;
let retryTimer = null;

function setConn(on) {
  connEl.className = `conn ${on ? 'on' : 'off'}`;
  connEl.title = on ? t('remote.connected') : t('remote.disconnected');
}

async function connect() {
  streamCtl?.abort();
  clearTimeout(retryTimer);
  const ctl = new AbortController();
  streamCtl = ctl;
  try {
    const res = await fetch('/api/events', { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal, cache: 'no-store' });
    if (res.status === 401) return showPairing(true);
    if (!res.ok || !res.body) throw new Error('stream');
    setConn(true);
    refreshAll();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        handleEvent(buf.slice(0, cut));
        buf = buf.slice(cut + 2);
      }
    }
    throw new Error('closed');
  } catch (err) {
    if (ctl.signal.aborted) return;
    setConn(false);
    retryTimer = setTimeout(connect, 3000);
  }
}

function handleEvent(chunk) {
  let event = 'message';
  let data = '';
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice(7);
    else if (line.startsWith('data: ')) data += line.slice(6);
  }
  let payload = null;
  try {
    payload = data ? JSON.parse(data) : null;
  } catch {}
  if (event === 'agents') loadState();
  else if (event === 'screen' && route.name === 'agent' && payload?.id === route.id) loadDetail();
  else if (event === 'screen') stateSoon(); // um menu pode ter aberto na tela de alguém
  else if (event === 'boards' && route.name === 'board') loadBoards();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && token) connect();
});

// ---------- Dados ----------

const needsYou = (a) => a.running && (a.waiting || a.menu || a.attention === 'approval' || a.attention === 'question');

let lastWaiting = new Set();
let primed = false; // a primeira leitura só registra quem já estava esperando

async function loadState() {
  try {
    state = await api('/api/state');
  } catch (err) {
    if (err instanceof Unauthorized) return showPairing(true);
    return;
  }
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
  if (route.name === 'agents') renderAgents();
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
      if (data.error) return go({ name: 'agents' });
      detail = data;
      renderAgent();
    }
  } catch (err) {
    if (err instanceof Unauthorized) showPairing(true);
  } finally {
    detailBusy = false;
    if (detailAgain) {
      detailAgain = false;
      loadDetail();
    }
  }
}

async function loadBoards() {
  try {
    boards = await api('/api/boards');
    if (route.name === 'board') renderBoard();
  } catch (err) {
    if (err instanceof Unauthorized) showPairing(true);
  }
}

function refreshAll() {
  loadState();
  if (route.name === 'board') loadBoards();
}

// ---------- Navegação ----------

function go(next, { push = true } = {}) {
  detail = null;
  agentDom = null;
  route = next;
  if (push) history.pushState(next, '');
  backBtn.classList.toggle('hidden', next.name !== 'agent');
  tabsEl.classList.toggle('hidden', next.name === 'agent');
  for (const b of tabsEl.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === next.name);
  if (next.name === 'agents') {
    titleEl.textContent = 'Mini Office';
    renderAgents();
  } else if (next.name === 'board') {
    titleEl.textContent = t('remote.board');
    renderBoard();
    loadBoards();
  } else if (next.name === 'agent') {
    const a = agentById(next.id);
    titleEl.textContent = a?.name || '';
    draft = '';
    view.replaceChildren(spinner());
    loadDetail();
  }
  window.scrollTo(0, 0);
}

window.addEventListener('popstate', (ev) => go(ev.state || { name: 'agents' }, { push: false }));
backBtn.addEventListener('click', () => history.back());
tabsEl.addEventListener('click', (ev) => {
  const tab = ev.target.closest('button')?.dataset.tab;
  if (tab && tab !== route.name) go({ name: tab });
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

function shortTokens(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

const spinner = () => el('div', { class: 'empty', text: '…' });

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

// ---------- Tela: agentes ----------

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

function renderAgents() {
  if (route.name !== 'agents') return;
  if (!state) return view.replaceChildren(spinner());
  const sections = [];
  const urgent = state.agents.filter(needsYou);
  if (urgent.length) {
    sections.push(el('section', { class: 'group urgent' }, el('h2', { text: t('remote.needYouTitle') }), urgent.map(agentRow)));
  }
  const order = [...state.offices, ...state.agents.map((a) => a.cwd)].filter((c, i, all) => all.indexOf(c) === i);
  for (const cwd of order) {
    const list = state.agents.filter((a) => a.cwd === cwd && !needsYou(a)); // quem espera você já está em cima
    if (!list.length) continue;
    sections.push(el('section', { class: 'group' }, el('h2', { text: state.officeNames[cwd] || cwd }), list.map(agentRow)));
  }
  if (!sections.length) sections.push(el('div', { class: 'empty', text: t('remote.noAgents') }));
  view.replaceChildren(...sections);
}

// ---------- Tela: um agente ----------

// Linhas só de traço (separadores do Claude Code) quebrariam em várias no celular.
const shortenRules = (line) => line.replace(/[─╌━═]{8,}/g, (m) => m.slice(0, 8));

// A tela do agente tem partes que mudam a cada atualização (cabeçalho, pedido de
// aprovação, terminal) e os controles, criados uma vez: recriar o campo de texto
// fecharia o teclado do celular no meio da digitação.
let agentDom = null; // { id, running, head, prompt, screen, controls, composer }

function buildAgentDom(a) {
  const head = el('div', { class: 'agent-head' });
  const prompt = el('div', { class: 'prompt' });
  const screenWrap = el('div');
  const parts = [head, prompt, screenWrap];
  let composer = null;
  if (a.running) {
    const keys = [
      ['up', '↑'],
      ['down', '↓'],
      ['enter', '⏎'],
      ['esc', 'Esc'],
      ['tab', 'Tab'],
      ['shiftTab', '⇧Tab'],
      ['ctrlC', '^C'],
    ];
    composer = el('textarea', { id: 'composer', rows: 2, oninput: (ev) => (draft = ev.target.value) });
    composer.value = draft;
    parts.push(
      el('div', { class: 'keys' }, keys.map(([k, label]) => el('button', { type: 'button', onclick: () => sendKey(k), text: label }))),
      el(
        'div',
        { class: 'composer' },
        composer,
        el(
          'div',
          { class: 'composer-actions' },
          el('button', { type: 'button', onclick: () => typeText(), text: t('remote.typeOnly') }),
          el('button', { type: 'button', class: 'primary', onclick: () => sendMessage(), text: t('remote.send') }),
        ),
      ),
      el('button', { type: 'button', class: 'link danger stop', onclick: stopAgent, text: t('remote.stop') }),
    );
  }
  view.replaceChildren(...parts);
  agentDom = { id: a.id, running: a.running, head, prompt, screenWrap, composer };
}

function renderAgent() {
  if (route.name !== 'agent' || !detail) return;
  const a = detail.agent;
  titleEl.textContent = a.name;
  if (!agentDom || agentDom.id !== a.id || agentDom.running !== a.running || !view.contains(agentDom.head)) buildAgentDom(a);
  const { head, prompt, screenWrap, composer } = agentDom;

  head.replaceChildren(
    avatar(a.appearance, 'avatar big'),
    el(
      'div',
      { class: 'agent-text' },
      el('div', { class: 'agent-name', text: a.profession || a.office }),
      el('div', { class: 'agent-status', text: statusLine(a) }),
      detail.usage?.all.tokens
        ? el('div', { class: 'agent-task', text: t('remote.usage', { today: shortTokens(detail.usage.today.tokens), week: shortTokens(detail.usage.week.tokens) }) })
        : null,
    ),
  );

  if (!a.running) {
    prompt.replaceChildren(
      el(
        'div',
        { class: 'away-box' },
        el('p', { text: t('remote.awayLong', { name: a.name }) }),
        el('button', { class: 'primary', type: 'button', onclick: () => startAgent(false), text: t('remote.startWork') }),
        detail.canResume ? el('button', { type: 'button', onclick: () => startAgent(true), text: t('remote.resume') }) : null,
      ),
      detail.tasks?.length
        ? el('section', { class: 'group' }, el('h2', { text: t('remote.recentTasks') }), el('ul', { class: 'tasks' }, detail.tasks.map((x) => el('li', { text: x.text }))))
        : null,
    );
    screenWrap.replaceChildren();
    return;
  }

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

  const old = screenWrap.querySelector('pre.screen');
  const atBottom = !old || old.scrollHeight - old.scrollTop - old.clientHeight < 40;
  const scrollTop = old?.scrollTop || 0;
  const pre = el('pre', { class: `screen${wrapLines ? ' wrap' : ''}` });
  pre.textContent = (detail.screen?.lines || []).map(shortenRules).join('\n') || ' ';
  screenWrap.replaceChildren(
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
  );
  pre.scrollTop = atBottom ? pre.scrollHeight : scrollTop;
}

async function choose(n, button) {
  button.disabled = true;
  await act(`/api/agents/${route.id}/choose`, { option: n });
  loadDetail();
}

function clearComposer() {
  draft = '';
  if (agentDom?.composer) agentDom.composer.value = '';
}

async function sendKey(key) {
  await act(`/api/agents/${route.id}/keys`, { key });
  loadDetail();
}

// Escreve no campo do terminal sem apertar Enter (para responder um "Other" ou completar algo).
async function typeText() {
  if (!draft.trim()) return;
  const result = await act(`/api/agents/${route.id}/keys`, { text: draft });
  if (!result.error) clearComposer();
  loadDetail();
}

async function sendMessage() {
  const text = draft.trim();
  if (!text) return;
  const result = await act(`/api/agents/${route.id}/message`, { text }, t('remote.sent'));
  if (!result.error) clearComposer();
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

// ---------- Tela: quadro ----------

function renderBoard() {
  if (route.name !== 'board') return;
  if (!boards) return view.replaceChildren(spinner());
  const sections = boards.offices
    .map((office) => {
      const name = (id) => office.columns.find((c) => c.id === id)?.name || id;
      const columnLabel = (id) => (id === 'todo' ? t('remote.col.todo') : id === 'done' ? t('remote.col.done') : name(id));
      const cards = office.cards.filter((c) => c.column !== 'done');
      if (!cards.length) return null;
      return el(
        'section',
        { class: 'group' },
        el('h2', { text: office.name }),
        cards.map((card) => {
          const agentColumn = card.column !== 'todo' && card.column !== 'me';
          const canStart = agentColumn && (!card.startedAt || card.recurring) && !card.starting;
          return el(
            'div',
            { class: 'card' },
            el('div', { class: 'card-title', text: `${card.recurring ? '↻ ' : ''}${card.title}` }),
            el(
              'div',
              { class: 'card-meta' },
              el('span', { text: columnLabel(card.column) }),
              card.starting
                ? el('span', { text: t('remote.cardStarting') })
                : card.run
                  ? el('span', { class: `run ${card.run}`, text: t(`remote.run.${card.run}`) + (card.tokens ? ` · ${shortTokens(card.tokens)}` : '') })
                  : card.startedAt
                    ? el('span', { text: t('remote.started') })
                    : null,
              canStart
                ? el('button', {
                    type: 'button',
                    class: 'primary small',
                    onclick: async (ev) => {
                      ev.currentTarget.disabled = true;
                      await act('/api/boards/start', { cwd: office.cwd, id: card.id }, t('remote.cardStarted', { name: name(card.column) }));
                      loadBoards();
                    },
                    text: card.recurring ? t('remote.runNow') : t('remote.startTask'),
                  })
                : null,
            ),
          );
        }),
      );
    })
    .filter(Boolean);
  view.replaceChildren(...(sections.length ? sections : [el('div', { class: 'empty', text: t('remote.noCards') })]));
}

// ---------- Pareamento ----------

function showPairing(expired = false) {
  streamCtl?.abort();
  clearTimeout(retryTimer);
  if (expired) storage((s) => s.removeItem(TOKEN_KEY));
  token = null;
  tabsEl.classList.add('hidden');
  backBtn.classList.add('hidden');
  setConn(false);
  view.replaceChildren(
    el(
      'div',
      { class: 'pairing' },
      el('img', { src: 'icon.png', alt: '', class: 'logo' }),
      el('h1', { text: 'Mini Office' }),
      expired ? el('p', { class: 'error', text: t('remote.pairExpired') }) : null,
      el('p', { text: t('remote.pairHow') }),
    ),
  );
}

// ---------- Início ----------

async function boot() {
  token = readToken();
  // Sem token não há textos traduzidos ainda: a frase do pareamento fica em inglês.
  strings = {
    'remote.pairHow': 'Open Mini Office on your Mac, go to Settings > Mobile and scan the QR code.',
    'remote.pairExpired': 'This access code is no longer valid. Scan the QR code again.',
  };
  if (!token) return showPairing();
  let hello;
  try {
    hello = await api('/api/hello');
  } catch (err) {
    if (err instanceof Unauthorized) return showPairing(true);
    view.replaceChildren(el('div', { class: 'empty', text: 'Mini Office is not reachable.' }));
    setTimeout(boot, 4000);
    return;
  }
  strings = hello.i18n.strings;
  document.documentElement.lang = hello.i18n.lang;
  const [agentsTab, boardTab] = tabsEl.querySelectorAll('button');
  agentsTab.textContent = t('remote.agents');
  boardTab.textContent = t('remote.board');
  backBtn.setAttribute('aria-label', t('remote.back'));
  tabsEl.classList.remove('hidden');
  history.replaceState(route, '');
  go(route, { push: false });
  connect();
}

boot();
