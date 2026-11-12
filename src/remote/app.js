/* global HabblaudAvatar, MoRtc */
// Página do celular, publicada no GitHub Pages. Conversa com o Mini Office do Mac por
// WebRTC (src/remote/rtc.js), com o id do Mac e o token que vieram no QR code
// (#h=...&k=...). O token nunca sai do celular: a autenticação é um HMAC sobre os nonces
// e os fingerprints DTLS (ver src/remote.js). Sem pareamento, mostra como parear.
'use strict';

const PAIR_KEY = 'mini-office-pair';
const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');
const connEl = document.getElementById('conn');
const tabsEl = document.getElementById('tabs');
const toastEl = document.getElementById('toast');

let pair = null; // { h: id do Mac no signaling, k: token }
let strings = {};
let state = null; // { me, agents, offices, officeNames }
let route = { name: 'agents' }; // agents | agent (id) | board
let detail = null; // dados do agente aberto
let boards = null;
let wrapLines = true;
let draft = '';
let started = false; // já recebeu o hello e montou a tela

// ---------- Pareamento guardado ----------

function storage(fn) {
  try {
    return fn(window.localStorage);
  } catch {
    return null;
  }
}

function readPair() {
  const h = location.hash.match(/[#&]h=([a-z0-9]+)/);
  const k = location.hash.match(/[#&]k=([\w-]+)/);
  if (h && k) {
    const next = { h: h[1], k: k[1] };
    storage((s) => s.setItem(PAIR_KEY, JSON.stringify(next)));
    history.replaceState(null, '', location.pathname);
    return next;
  }
  try {
    const saved = JSON.parse(storage((s) => s.getItem(PAIR_KEY)) || 'null');
    return saved?.h && saved?.k ? saved : null;
  } catch {
    return null;
  }
}

// ---------- Textos ----------

function t(key, vars) {
  const text = strings[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : text;
}

// ---------- Conexão com o Mac (WebRTC) ----------

const REQUEST_TIMEOUT_MS = 90000; // entregar uma mensagem pode esperar o agente ficar pronto
const ATTEMPT_TIMEOUT_MS = 15000;

let sig = null;
let pc = null;
let channel = null;
let framer = null;
let connectionId = '';
let remoteSet = false;
let pendingCandidates = [];
let authed = false;
let auth = null; // { macProof } esperado do Mac
let attemptTimer = null;
let retryTimer = null;
let stopped = false;
let reqSeq = 0;
const requests = new Map(); // id -> { resolve, timer }
let readyWaiters = [];

function setConn(on) {
  connEl.className = `conn ${on ? 'on' : 'off'}`;
  connEl.title = on ? t('remote.connected') : t('remote.disconnected');
}

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function hmac(key, parts) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(parts.join('|'))));
}

function startTransport() {
  stopped = false;
  if (sig) return sig.nudge();
  sig = new MoRtc.SignalingClient(`mop${MoRtc.randomId(16)}`, MoRtc.randomId(16));
  sig.onMessage = onSignal;
  sig.onOpen = () => {
    if (!channel) call();
  };
  sig.connect();
}

function teardown() {
  clearTimeout(attemptTimer);
  const c = channel;
  const p = pc;
  channel = null;
  framer = null;
  pc = null;
  remoteSet = false;
  pendingCandidates = [];
  auth = null;
  if (authed) {
    authed = false;
    setConn(false);
  }
  for (const r of requests.values()) {
    clearTimeout(r.timer);
    r.resolve({ error: 'failed' });
  }
  requests.clear();
  try {
    c?.close();
    p?.close();
  } catch {}
}

function retry(delay) {
  teardown();
  clearTimeout(retryTimer);
  if (stopped) return;
  retryTimer = setTimeout(() => (sig?.connected ? call() : sig?.nudge()), delay);
}

async function call() {
  const s = sig;
  if (!s || !s.connected || stopped) return;
  teardown();
  connectionId = `dc_${MoRtc.randomId(10)}`;
  const cid = connectionId;
  const peer = new RTCPeerConnection({ iceServers: MoRtc.ICE_SERVERS });
  pc = peer;
  const ch = peer.createDataChannel(MoRtc.CHANNEL);
  channel = ch;
  framer = MoRtc.framer(ch, (text) => {
    if (channel === ch) onText(text);
  });
  ch.onclose = () => {
    if (channel === ch) retry(1000);
  };
  peer.onicecandidate = (e) => {
    if (e.candidate && pc === peer) s.send('CANDIDATE', pair.h, MoRtc.candidatePayload(e.candidate, cid));
  };
  peer.onconnectionstatechange = () => {
    if (pc === peer && peer.connectionState === 'failed') retry(1000);
  };
  // Sem resposta a tempo (o Mac está desligado, ou a rede bloqueia): de novo.
  attemptTimer = setTimeout(() => {
    if (pc === peer && !authed) {
      if (!started) showUnreachable();
      retry(2000);
    }
  }, ATTEMPT_TIMEOUT_MS);
  try {
    await peer.setLocalDescription(await peer.createOffer());
    if (pc === peer && peer.localDescription) s.send('OFFER', pair.h, MoRtc.offerPayload(peer.localDescription.sdp, cid));
  } catch {
    retry(2000);
  }
}

async function onSignal(m) {
  if (m.src !== pair?.h) return;
  const p = pc;
  if (!p) return;
  if (m.type === 'ANSWER' && m.payload?.connectionId === connectionId && m.payload.sdp) {
    try {
      await p.setRemoteDescription(m.payload.sdp);
      remoteSet = true;
      for (const c of pendingCandidates.splice(0)) await p.addIceCandidate(c).catch(() => {});
    } catch {
      retry(2000);
    }
  } else if (m.type === 'CANDIDATE' && m.payload?.connectionId === connectionId && m.payload.candidate) {
    if (remoteSet) await p.addIceCandidate(m.payload.candidate).catch(() => {});
    else pendingCandidates.push(m.payload.candidate);
  }
}

async function onText(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return;
  }
  if (m.t === 'hi' && !authed && pc) {
    const phoneFp = MoRtc.fingerprint(pc.localDescription?.sdp);
    const macFp = MoRtc.fingerprint(pc.remoteDescription?.sdp);
    const nonce = MoRtc.randomId(24);
    const parts = [m.nonce, nonce, phoneFp, macFp];
    const ch = channel;
    const proof = await hmac(pair.k, ['phone', ...parts]);
    const macProof = await hmac(pair.k, ['mac', ...parts]);
    if (channel !== ch) return;
    auth = { macProof };
    framer.send(JSON.stringify({ t: 'auth', nonce, proof }));
  } else if (m.t === 'ok' && auth && !authed) {
    // Só o Mac de verdade sabe o token: sem a prova dele, não manda nada.
    if (m.proof !== auth.macProof) return retry(5000);
    authed = true;
    clearTimeout(attemptTimer);
    setConn(true);
    for (const w of readyWaiters.splice(0)) w();
    onReady();
  } else if (m.t === 'denied') {
    stopped = true;
    teardown();
    showPairing(true);
  } else if (m.t === 'res' && authed) {
    const r = requests.get(m.id);
    if (!r) return;
    requests.delete(m.id);
    clearTimeout(r.timer);
    const data = m.data && typeof m.data === 'object' ? m.data : {};
    if (m.status >= 400 && !data.error) data.error = 'failed';
    r.resolve(data);
  } else if (m.t === 'event' && authed) {
    handleEvent(m.event, m.data);
  }
}

function whenReady() {
  if (authed) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(timer);
      readyWaiters = readyWaiters.filter((w) => w !== waiter);
      resolve(ok);
    };
    const waiter = () => done(true);
    const timer = setTimeout(() => done(false), ATTEMPT_TIMEOUT_MS);
    readyWaiters.push(waiter);
  });
}

// Pedido à API do Mac. Sempre devolve um objeto; falha vira { error }.
async function api(path, body) {
  if (!(await whenReady())) return { error: 'offline' };
  const id = ++reqSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      requests.delete(id);
      resolve({ error: 'failed' });
    }, REQUEST_TIMEOUT_MS);
    requests.set(id, { resolve, timer });
    const ok = framer?.send(JSON.stringify({ t: 'req', id, method: body ? 'POST' : 'GET', path, body: body || null }));
    if (!ok) {
      clearTimeout(timer);
      requests.delete(id);
      resolve({ error: 'offline' });
    }
  });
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
  else if (event === 'boards' && route.name === 'board') loadBoards();
}

// O iPhone derruba a conexão com a página no fundo: volta na hora ao abrir.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pair || stopped) return;
  if (!authed) {
    sig?.nudge();
    if (sig?.connected) call();
  }
});

// ---------- Dados ----------

const needsYou = (a) => a.running && (a.waiting || a.menu || a.attention === 'approval' || a.attention === 'question');

let lastWaiting = new Set();
let primed = false; // a primeira leitura só registra quem já estava esperando

async function loadState() {
  const next = await api('/api/state');
  if (next.error) return;
  state = next;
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
      if (data.error === 'notFound') return go({ name: 'agents' });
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
  if (route.name === 'board') renderBoard();
}

function refreshAll() {
  loadState();
  if (route.name === 'board') loadBoards();
}

// ---------- Navegação ----------

function go(next, { push = true } = {}) {
  stopVoice();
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
  stopVoice();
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
          micButton(),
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
  stopVoice();
  if (!draft.trim()) return;
  const result = await act(`/api/agents/${route.id}/keys`, { text: draft });
  if (!result.error) clearComposer();
  loadDetail();
}

async function sendMessage() {
  stopVoice();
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

// ---------- Mensagem por voz ----------
// O reconhecimento de fala do próprio navegador transforma a fala em texto no campo, ao
// vivo. Você confere e toca em Enviar (ou toca no microfone de novo para parar).

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let speechLang = 'en';
let voice = null; // { rec, base, button }

function micButton() {
  if (!Recognition) return null;
  return el('button', {
    type: 'button',
    class: 'mic',
    'aria-label': t('remote.voice'),
    title: t('remote.voice'),
    onclick: (ev) => (voice ? stopVoice() : startVoice(ev.currentTarget)),
    text: '🎤',
  });
}

function showDraft() {
  if (agentDom?.composer) agentDom.composer.value = draft;
}

function startVoice(button) {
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
  const session = { rec, base, button };
  voice = session;
  button.classList.add('on');
  button.setAttribute('aria-pressed', 'true');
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
  session.button.classList.remove('on');
  session.button.removeAttribute('aria-pressed');
}

function stopVoice() {
  const session = voice;
  if (!session) return;
  endVoice();
  try {
    session.rec.stop();
  } catch {}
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

// O código foi trocado no Mac. O pareamento guardado fica até ler um QR code novo: um
// "denied" de quem não é o Mac não pode apagar o acesso de ninguém.
function showPairing(expired = false) {
  tabsEl.classList.add('hidden');
  backBtn.classList.add('hidden');
  setConn(false);
  started = false;
  view.replaceChildren(
    el(
      'div',
      { class: 'pairing' },
      el('img', { src: 'icon.png', alt: '', class: 'logo' }),
      el('h1', { text: 'Mini Office' }),
      expired ? el('p', { class: 'error', text: t('remote.pairExpired') }) : null,
      el('p', { text: t('remote.pairHow') }),
      el('a', { href: '../', class: 'learn', text: 'What is Mini Office? →' }),
    ),
  );
}

function showUnreachable() {
  view.replaceChildren(el('div', { class: 'empty', text: t('remote.unreachable') }));
}

// ---------- Início ----------

// Conectou (ou reconectou) e o Mac provou que é ele.
async function onReady() {
  if (started) return refreshAll();
  const hello = await api('/api/hello');
  if (hello.error || started) return;
  started = true;
  strings = { ...strings, ...hello.i18n.strings };
  document.documentElement.lang = hello.i18n.lang;
  speechLang = hello.i18n.lang;
  const [agentsTab, boardTab] = tabsEl.querySelectorAll('button');
  agentsTab.textContent = t('remote.agents');
  boardTab.textContent = t('remote.board');
  backBtn.setAttribute('aria-label', t('remote.back'));
  tabsEl.classList.remove('hidden');
  history.replaceState(route, '');
  go(route, { push: false });
  refreshAll();
}

function boot() {
  // Antes do hello não há textos traduzidos: estas frases ficam em inglês.
  strings = {
    'remote.pairHow': 'Open Mini Office on your Mac, go to Settings > Mobile and scan the QR code.',
    'remote.pairExpired': 'This access code is no longer valid. Scan the QR code again.',
    'remote.connecting': 'Connecting to Mini Office…',
    'remote.unreachable': 'Mini Office is not reachable. Check that it is open on your Mac with mobile access turned on. Trying again…',
    'remote.connected': 'Connected',
    'remote.disconnected': 'Disconnected, trying again',
  };
  pair = readPair();
  if (!pair) return showPairing();
  if (!window.RTCPeerConnection || !window.crypto?.subtle) {
    return view.replaceChildren(el('div', { class: 'empty', text: 'This browser cannot connect to Mini Office.' }));
  }
  setConn(false);
  view.replaceChildren(el('div', { class: 'empty', text: t('remote.connecting') }));
  startTransport();
}

boot();
