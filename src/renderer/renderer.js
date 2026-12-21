/* global Terminal, FitAddon, WebLinksAddon, HabblaudAvatar */

const Avatar = HabblaudAvatar;

// id -> { def, running, term?, fit?, el?, item }
const agents = new Map();
let offices = {}; // cwd -> { name, description, collapsed }
let officeOrder = []; // ordem dos escritórios (cwds)
let missingFolders = new Set(); // cwds que não existem mais: os agentes deles não iniciam
let activeId = null;
let defaultCwd = null;
let settings = null; // ajustes do app (window.api.getSettings)
let lastCwd = null;

const listEl = document.getElementById('agent-list');
const termsEl = document.getElementById('terminals');
const emptyEl = document.getElementById('empty');

const LAST_ACTIVE_KEY = 'lastActive';

// ---------- Idioma ----------

// Textos vêm de src/locales/<idioma>.json (via processo principal), com o inglês por baixo.
let i18n = { lang: 'en', locale: 'en-US', strings: {}, languages: [] };

function t(key, vars) {
  const text = i18n.strings[key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
}

// Preenche os elementos marcados no HTML: data-i18n (texto), data-i18n-html,
// data-i18n-title, data-i18n-placeholder e data-i18n-aria-label.
function applyI18n(root = document) {
  document.documentElement.lang = i18n.locale;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
}

// ---------- Utilidades ----------

// Escapa um caminho como o Terminal.app faz ao soltar arquivos.
function shellEscape(p) {
  return p.replace(/([^A-Za-z0-9_\-.,:/@+=%^])/g, '\\$1');
}

function tildify(p) {
  return p.replace(/^\/Users\/[^/]+/, '~');
}

function basename(p) {
  return p.replace(/\/+$/, '').split('/').pop() || p;
}

// ---------- Senioridade (a partir do modelo e do effort) ----------

// Pontos: modelo (haiku 0 · sonnet 2 · opus 3 · fable 4) + effort (low 0 … max 4).
// "Padrão" e os modelos do Codex contam como opus; o effort padrão conta como high.
const MODEL_POINTS = { haiku: 0, sonnet: 2, opus: 3, fable: 4, '': 3 };
const EFFORT_POINTS = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4, '': 2 };
const MODEL_NAMES = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
const modelLabel = (m) => MODEL_NAMES[m] || m || t('level.defaultModel');
const effortLabel = (e) => (e === 'xhigh' ? t('effort.xhigh') : e || t('level.defaultEffort'));
const providerLabel = (p) => (p === 'codex' ? 'Codex' : p === 'custom' ? t('provider.customShort') : 'Claude');
const levelDetails = (def) => `${providerLabel(def.provider)} · ${modelLabel(def.model)} · ${effortLabel(def.effort)}`;

function seniority(def) {
  const pts = (MODEL_POINTS[def.model || ''] ?? 3) + (EFFORT_POINTS[def.effort || ''] ?? 2);
  const level = (key, short) => ({ key, label: t(`level.${key}`), short });
  if (pts >= 7) return level('principal', 'P');
  if (pts >= 6) return level('staff', 'St');
  if (pts >= 5) return level('senior', 'S');
  if (pts >= 3) return level('mid', 'M');
  return level('junior', 'J');
}

// Tag da tarefa atual, escrita pelo próprio agente (set_current_task, até 20 caracteres).
function paintTask(el, task) {
  el.hidden = !task;
  el.classList.toggle('hidden', !task);
  if (!task) return;
  el.textContent = `🏷️ ${task.text}`;
  el.title = t('task.byAgent');
}

function paintLevel(el, def) {
  const lvl = seniority(def);
  el.textContent = lvl.label;
  el.dataset.level = lvl.key;
  el.title = levelDetails(def);
}

// ---------- Xícara de café (no escritório, sem tarefa) ----------

const IDLE_KEYS = new Set(['idle', 'waiting', 'arrived']);

// Xícara em pixel art, 12x12, com a fumaça. o = contorno, c = café, w = louça, g = sombra, s = fumaça.
const COFFEE_PIXELS = [
  '.....s......',
  '....s..s....',
  '.....s..s...',
  '....s..s....',
  '.oooooooo...',
  '.occcccco...',
  '.owwwwwgwww.',
  '.owwwwwgo.w.',
  '.owwwwwgo.w.',
  '.owwwwwgwww.',
  '..owwwgo....',
  '...oooo.....',
];
const COFFEE_COLORS = { o: '#1b1c20', c: '#7a4a2a', w: '#f2efe8', g: '#c9c3b8', s: '#d8dae0' };
const COFFEE_SVG = (() => {
  const rects = COFFEE_PIXELS.flatMap((row, y) =>
    [...row].map((ch, x) =>
      COFFEE_COLORS[ch] ? `<rect x="${x}" y="${y}" width="1" height="1" fill="${COFFEE_COLORS[ch]}"${ch === 's' ? ' class="steam"' : ''}/>` : '',
    ),
  );
  return `<svg viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true">${rects.join('')}</svg>`;
})();

// ---------- Lista lateral ----------

function renderItem(agent) {
  if (!agent.item) {
    const item = document.createElement('li');
    item.className = 'agent';
    item.innerHTML = `
      <span class="avatar"><img alt="" draggable="false" /><span class="coffee" data-i18n-title="agent.idle">${COFFEE_SVG}</span></span>
      <div class="info">
        <div class="name-row"><span class="name"></span><span class="provider-tag" hidden>Codex</span><span class="bg-tasks" hidden></span><span class="stuck-tag" hidden>⚠️</span><span class="restore-tag" hidden></span></div>
        <div class="profession"><span class="level"></span><span class="role"></span></div>
        <div class="activity"></div>
        <a class="task-tag" hidden></a>
      </div>
      <span class="news" hidden></span>
      <button class="more" data-i18n-title="agent.options">⋯</button>`;
    item.draggable = true;
    setupAgentDrag(item, agent);
    item.addEventListener('click', () => {
      activate(agent.def.id);
    });
    item.addEventListener('dblclick', (ev) => {
      // Fora do escritório, o duplo clique começa uma sessão nova; sem poder iniciar, abre a edição.
      if (agent.running || missingFolders.has(agent.def.cwd)) return openForm(agent.def.id);
      // O ⋯ tem clique próprio e não ativa o card.
      if (!ev.target.closest('.more')) startWork(agent.def.id);
    });
    item.querySelector('.more').addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleMenu(agent.def.id, ev.currentTarget);
    });
    applyI18n(item);
    agent.item = item;
  }
  const { item, def } = agent;
  item.querySelector('.name').textContent = def.name;
  const tag = item.querySelector('.provider-tag');
  tag.hidden = def.provider === 'claude';
  tag.textContent = providerLabel(def.provider);
  // "Senior · Software Engineer"; sem cargo, só o nível.
  paintLevel(item.querySelector('.profession .level'), def);
  item.querySelector('.profession .role').textContent = def.profession || '';
  // No escritório e sem tarefa: xícara no avatar. "Aguardando você" (terminou) não é algo
  // que ele esteja fazendo, então a linha some e só a xícara fica.
  const idle = agent.running && IDLE_KEYS.has(agent.activity?.key) && !agent.background?.length;
  item.classList.toggle('idle', idle);
  const act = item.querySelector('.activity');
  const doing = agent.running && agent.activity && !(idle && agent.activity.key === 'idle');
  act.textContent = doing ? `${agent.activity.emoji} ${agent.activity.text}` : '';
  act.title = act.textContent;
  act.hidden = !doing;
  paintTask(item.querySelector('.task-tag'), def.task);
  item.title = [def.profession, def.cwd, def.instructions].filter(Boolean).join('\n\n');
  item.classList.toggle('running', agent.running);
  item.classList.toggle('attention', !!agent.attention);
  paintNews(item.querySelector('.news'), agent.attention);
  const restoreTag = item.querySelector('.restore-tag');
  const queued = !agent.running && isQueued(def.id);
  restoreTag.hidden = !queued;
  restoreTag.textContent = queued ? t('restore.waiting') : '';
  item.classList.toggle('restoring', queued);
  const stuckTag = item.querySelector('.stuck-tag');
  stuckTag.hidden = !(agent.running && agent.stuck);
  stuckTag.title = agent.stuck ? t(`stuck.title.${agent.stuck}`) : '';
  item.classList.toggle('stuck', !stuckTag.hidden);
  paintBackground(item.querySelector('.bg-tasks'), agent.running ? agent.background : []);

  const sig = JSON.stringify(def.appearance);
  if (item.dataset.look !== sig) {
    item.dataset.look = sig;
    try {
      item.querySelector('.avatar img').src = Avatar.bustCanvas(def.appearance, 2).toDataURL();
    } catch (err) {
      console.warn('falha ao desenhar avatar', err);
    }
  }
  if (def.id === activeId) paintConvoBar();
  paintOfficeLights();
  if (typeof ExtensionHost !== 'undefined') ExtensionHost.agentsChanged();
}

// Ícone do lado do card quando o agente tem algo novo para você.
const NEWS = {
  reply: {
    title: 'news.reply',
    svg: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h10A1.5 1.5 0 0 1 14.5 4v6A1.5 1.5 0 0 1 13 11.5H8l-3.2 2.6a.4.4 0 0 1-.65-.31V11.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5Z"/><circle cx="5.2" cy="7" r=".95" class="dot"/><circle cx="8" cy="7" r=".95" class="dot"/><circle cx="10.8" cy="7" r=".95" class="dot"/></svg>',
  },
  approval: { title: 'news.approval', emoji: '✋' },
  question: { title: 'news.question', emoji: '🙋' },
};

// Tarefas rodando em background: anel girando ao lado do nome (com a quantidade se for mais de uma).
const BG_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" class="track"/><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" class="arc"/></svg>';

function paintBackground(el, tasks) {
  const n = tasks?.length || 0;
  el.hidden = !n;
  if (!n) return;
  const sig = tasks.join('\n');
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.innerHTML = BG_ICON + (n > 1 ? `<span class="count">${n}</span>` : '');
  el.title = `${n === 1 ? t('background.one') : t('background.many', { n })}:\n${tasks.join('\n')}`;
}

function paintNews(el, kind) {
  const news = NEWS[kind];
  el.hidden = !news;
  if (!news) return;
  if (el.dataset.kind === kind) return;
  el.dataset.kind = kind;
  el.title = t(news.title);
  if (news.svg) el.innerHTML = news.svg;
  else el.textContent = news.emoji;
}

// ---------- Escritórios (uma pasta = um escritório) ----------

function officeOf(cwd) {
  return offices[cwd] || { name: basename(cwd), description: '' };
}

// Offices extensions keep in the side list even without agents (Tasks: open tasks, Notes: notes),
// each with the link it shows there. ExtensionHost loads after this file.
const extKeepers = (cwd) => (typeof ExtensionHost !== 'undefined' ? ExtensionHost.keepers(cwd) : []);
const extKeptOffices = () => (typeof ExtensionHost !== 'undefined' ? ExtensionHost.keptOffices() : []);

// Without agents, an office stays while an extension keeps it (open tasks, notes). O que está
// aberto também fica, para não sumir na sua frente: ele sai ao fechar, se não sobrar nada.
function keepsEmptyOffice(cwd) {
  return extKeepers(cwd).length > 0 || OfficeHubOpenCwd() === cwd;
}

// Escritórios na ordem em que apareceram, cada um com seus agentes.
function groupedAgents() {
  const groups = new Map();
  for (const cwd of officeOrder) groups.set(cwd, []);
  for (const agent of agents.values()) {
    const cwd = agent.def.cwd;
    if (!groups.has(cwd)) groups.set(cwd, []);
    groups.get(cwd).push(agent);
  }
  for (const cwd of [...extKeptOffices(), OfficeHubOpenCwd()]) {
    if (cwd && !groups.has(cwd)) groups.set(cwd, []);
  }
  for (const [cwd, list] of groups) if (!list.length && !keepsEmptyOffice(cwd)) groups.delete(cwd);
  return groups;
}

// Ordem visual dos agentes.
function orderedIds() {
  return [...groupedAgents().values()].flat().map((a) => a.def.id);
}

const officeEls = new Map(); // cwd -> section

// Escritório com alguém trabalhando fica "aceso": título mais claro e 💻 antes do nome.
function paintOfficeLights() {
  const lit = new Set();
  for (const agent of agents.values()) if (agent.running) lit.add(agent.def.cwd);
  for (const [cwd, section] of officeEls) {
    const on = lit.has(cwd);
    section.classList.toggle('lit', on);
    section.querySelector('.o-live').hidden = !on;
  }
}

// What shows in place of the agents in an empty office: one link per extension that keeps it
// (e.g. Pending Tasks, Notes).
function renderOfficeLeftovers(cwd) {
  return extKeepers(cwd).map((keeper) => {
    const row = document.createElement('li');
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'office-leftovers';
    link.textContent = keeper.label;
    link.addEventListener('click', () => keeper.open(cwd));
    row.append(link);
    return row;
  });
}

function layoutSidebar() {
  renderStatusProject(); // o nome do projeto ou a pasta do agente podem ter mudado
  const groups = groupedAgents();
  const current = currentOfficeCwd(groups);
  for (const [cwd, el] of officeEls) {
    if (!groups.has(cwd)) {
      el.remove();
      officeEls.delete(cwd);
    }
  }
  for (const [cwd, list] of groups) {
    let section = officeEls.get(cwd);
    if (!section) {
      section = document.createElement('section');
      section.className = 'office';
      section.innerHTML = `
        <div class="office-head" draggable="true">
          <span class="o-toggle" aria-hidden="true">▾</span>
          <div class="office-info">
            <div class="office-name"><span class="o-warn" hidden>⚠️</span><span class="o-live" aria-hidden="true" hidden>💻</span><img class="o-icon" alt="" draggable="false" hidden /><span class="o-title"></span><span class="office-count"></span></div>
            <div class="office-desc"></div>
          </div>
          <div class="office-actions">
          <button class="o-memory" data-i18n-title="office.memory"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5h6M5 13.5h6M3.5 4.5h9v7h-9zM6 4.5v7M10 4.5v7" /></svg></button>
          <button class="o-add" data-i18n-title="office.addAgent">+</button>
          <button class="o-edit" data-i18n-title="office.edit">✎</button>
          </div>
        </div>
        <ul></ul>`;
      applyI18n(section);
      section.querySelector('.o-add').addEventListener('click', (ev) => {
        ev.stopPropagation();
        openForm(null, cwd);
      });
      section.querySelector('.o-memory').addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleMemory(cwd);
      });
      section.querySelector('.o-edit').addEventListener('click', (ev) => {
        ev.stopPropagation();
        openOfficeForm(cwd);
      });
      // O nome abre o painel do escritório; a setinha recolhe e expande.
      section.querySelector('.o-toggle').addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleOffice(cwd);
      });
      section.querySelector('.office-head').addEventListener('click', () => OfficeHub.toggle(cwd));
      setupOfficeDrag(section, cwd);
      officeEls.set(cwd, section);
    }
    const office = officeOf(cwd);
    section.querySelector('.o-title').textContent = office.name;
    const icon = section.querySelector('.o-icon');
    icon.hidden = !office.icon;
    if (office.icon && icon.src !== office.icon.data) icon.src = office.icon.data;
    section.querySelector('.office-count').textContent = ` · ${list.length}`;
    section.classList.toggle('collapsed', !!office.collapsed);
    const desc = section.querySelector('.office-desc');
    desc.textContent = office.description;
    desc.hidden = !office.description;
    const missing = missingFolders.has(cwd);
    section.classList.toggle('folder-missing', missing);
    const warn = section.querySelector('.o-warn');
    warn.hidden = !missing;
    warn.setAttribute('aria-label', t('office.folderMissing'));
    section.querySelector('.office-head').title = [office.name, office.description, cwd, missing && t('office.folderMissing'), t('office.openHub')]
      .filter(Boolean)
      .join('\n\n');
    section.querySelector('ul').replaceChildren(...(list.length ? list.map((a) => a.item) : renderOfficeLeftovers(cwd)));
    section.hidden = cwd !== current; // the list shows the office picked on the top bar
    listEl.appendChild(section); // mantém a ordem dos escritórios
  }
  paintOfficeLights();
  paintOfficeSwitch();
  if (typeof ExtensionHost !== 'undefined') ExtensionHost.officeChanged(); // extensions of one project come and go
  if (typeof OfficeHub !== 'undefined') OfficeHub.refresh();
}

function setMissingFolders(folders) {
  missingFolders = new Set(folders);
  layoutSidebar();
  updateAway();
}

window.api.onMissingFolders(setMissingFolders);

// ---------- Current office (the switcher on the top bar) ----------
// One office picked for the whole window: the employees list shows its team, and the office
// panel and the extensions' screens follow it (ctx.offices.current / onChange). Opening an agent
// of another office (search, a notification, the palette) switches to that office.

const CURRENT_OFFICE_KEY = 'current-office';
const IS_MAC = navigator.userAgent.includes('Macintosh');
let currentOffice = null;
const officeListeners = new Set();
const switchEl = document.getElementById('office-switch');
const switchBtn = document.getElementById('office-switch-btn');
const switchPanel = document.getElementById('office-switch-panel');
const switchSearch = document.getElementById('office-switch-search');
const switchList = document.getElementById('office-switch-list');
const elsewhereEl = document.getElementById('office-elsewhere');
let switchIndex = 0;
let switchShown = [];

const officeCwds = (groups = groupedAgents()) => [...groups.keys()];
const teamOf = (cwd) => [...agents.values()].filter((a) => a.def.cwd === cwd);
const waitingIn = (cwd) => teamOf(cwd).filter((a) => a.attention).length;

function currentOfficeCwd(groups) {
  const list = officeCwds(groups);
  if (currentOffice && list.includes(currentOffice)) return currentOffice;
  const cwd = activeCwd();
  return cwd && list.includes(cwd) ? cwd : list[0] || null;
}

// ⌘O (Ctrl+Shift+O elsewhere: Ctrl+O belongs to the terminal) opens the switcher; ⌘1 to ⌘9
// (Ctrl+1 to Ctrl+9) go straight to an office. Returns 'toggle', the number or null.
function officeShortcut(ev) {
  const mod = IS_MAC ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
  if (!mod || ev.altKey) return null;
  if (ev.code === 'KeyO' && ev.shiftKey === !IS_MAC) return 'toggle';
  const digit = /^Digit([1-9])$/.exec(ev.code);
  return digit && !ev.shiftKey ? Number(digit[1]) : null;
}

const shortcutLabel = (key) => (IS_MAC ? `⌘${key}` : key === 'O' ? 'Ctrl+Shift+O' : `Ctrl+${key}`);

function officeMark(name) {
  const parts = String(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2)).toLowerCase();
}

// The office's mark: its icon (office form) or the initials of its name.
function paintMark(el, name, icon) {
  el.classList.toggle('has-icon', !!icon);
  if (!icon) return void (el.textContent = officeMark(name));
  const img = el.querySelector('img') || Object.assign(document.createElement('img'), { alt: '', draggable: false });
  if (img.src !== icon) img.src = icon;
  if (el.childNodes.length !== 1 || el.firstChild !== img) el.replaceChildren(img);
}

// Picks the office and tells whoever follows it; what is on the screen stays (the agent or the
// panel that caused it is already there).
function followOffice(cwd) {
  if (!cwd || cwd === currentOfficeCwd()) {
    if (cwd) currentOffice = cwd;
    return;
  }
  currentOffice = cwd;
  try {
    window.api.ui.set(CURRENT_OFFICE_KEY, cwd);
  } catch {}
  layoutSidebar();
  for (const fn of officeListeners) {
    try {
      fn(cwd);
    } catch (err) {
      console.error(err);
    }
  }
}

// The user picked an office: the center goes there too. An extension's screen stays open and
// shows the new office; otherwise the panel or the conversation moves to it.
function switchOffice(cwd) {
  closeOfficeSwitch();
  if (!cwd) return;
  followOffice(cwd);
  if (OfficeHubOpenCwd()) return OfficeHub.open(cwd);
  if (extensionViewOpen()) return;
  if (activeCwd() === cwd) return focusTerminal();
  const team = teamOf(cwd);
  const next = team.find((a) => a.attention) || team.find((a) => a.running) || team[0];
  if (next) activate(next.def.id);
  else OfficeHub.open(cwd);
}

function focusTerminal() {
  const agent = agents.get(activeId);
  if (agent?.running && !convoEl.hidden) agent.term?.focus();
}

function paintOfficeSwitch() {
  const cwd = currentOfficeCwd();
  switchEl.hidden = !cwd;
  elsewhereEl.hidden = true;
  if (!cwd) return closeOfficeSwitch();
  const office = officeOf(cwd);
  paintMark(switchBtn.querySelector('.os-mark'), office.name, office.icon?.data);
  switchBtn.querySelector('.os-name').textContent = office.name;
  document.title = `${office.name} - Mini Office`; // tells the windows apart in the system's lists
  const waiting = waitingIn(cwd);
  const badge = switchBtn.querySelector('.os-badge');
  badge.hidden = !waiting;
  badge.textContent = String(waiting);
  switchBtn.title = `${t('officeSwitch.title')} (${shortcutLabel('O')})`;
  switchBtn.setAttribute('aria-label', t('officeSwitch.label', { name: office.name }));
  // Who is waiting in the other offices, at the foot of the list.
  const others = officeCwds()
    .filter((c) => c !== cwd)
    .map((c) => ({ cwd: c, n: waitingIn(c) }))
    .filter((o) => o.n);
  const total = others.reduce((sum, o) => sum + o.n, 0);
  if (total) {
    elsewhereEl.hidden = false;
    elsewhereEl.textContent = t('officeSwitch.elsewhere', { n: total, offices: others.map((o) => officeOf(o.cwd).name).join(', ') });
    elsewhereEl.dataset.cwd = others.length === 1 ? others[0].cwd : '';
  }
  if (!switchPanel.hidden) renderOfficeSwitchList();
}

// Repaints after a burst of status changes, once per frame.
let switchPaintQueued = false;
function queueOfficeSwitchPaint() {
  if (switchPaintQueued) return;
  switchPaintQueued = true;
  requestAnimationFrame(() => {
    switchPaintQueued = false;
    paintOfficeSwitch();
  });
}

function renderOfficeSwitchList() {
  const q = switchSearch.value.trim().toLowerCase();
  const all = officeCwds();
  const current = currentOfficeCwd();
  switchShown = all.filter((cwd) => !q || officeOf(cwd).name.toLowerCase().includes(q) || cwd.toLowerCase().includes(q));
  switchIndex = Math.min(switchIndex, Math.max(0, switchShown.length - 1));
  const rows = switchShown.map((cwd, i) => {
    const team = teamOf(cwd);
    const working = team.filter((a) => mapStatus(a) === 'working').length;
    const waiting = team.filter((a) => a.attention).length;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'os-row';
    row.id = `os-row-${i}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(cwd === current));
    row.classList.toggle('current', cwd === current);
    row.classList.toggle('focus', i === switchIndex);
    row.title = cwd;
    const mark = Object.assign(document.createElement('span'), { className: 'os-mark' });
    paintMark(mark, officeOf(cwd).name, officeOf(cwd).icon?.data);
    const info = Object.assign(document.createElement('span'), { className: 'os-info' });
    const name = Object.assign(document.createElement('span'), { className: 'os-row-name', textContent: officeOf(cwd).name });
    const people = team.length ? t(team.length === 1 ? 'officeSwitch.people.one' : 'officeSwitch.people', { n: team.length }) : t('officeSwitch.noTeam');
    const meta = Object.assign(document.createElement('span'), {
      className: 'os-row-meta',
      textContent: working ? `${people} · ${t('officeSwitch.working', { n: working })}` : people,
    });
    info.append(name, meta);
    row.append(mark, info);
    if (waiting) row.append(Object.assign(document.createElement('span'), { className: 'os-waiting', textContent: t('officeSwitch.waiting', { n: waiting }) }));
    const n = all.indexOf(cwd) + 1;
    row.append(Object.assign(document.createElement('kbd'), { className: 'os-key', textContent: n <= 9 ? shortcutLabel(n) : '' }));
    // ⌘/Ctrl+click, or the icon: the office in another window.
    const other = Object.assign(document.createElement('span'), { className: 'os-window', textContent: '⧉', title: t('officeSwitch.newWindow', { key: IS_MAC ? '⌘' : 'Ctrl+' }) });
    other.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openInNewWindow(cwd);
    });
    row.append(other);
    row.addEventListener('click', (ev) => (ev.metaKey || ev.ctrlKey ? openInNewWindow(cwd) : switchOffice(cwd)));
    return row;
  });
  if (!rows.length) rows.push(Object.assign(document.createElement('p'), { className: 'os-none', textContent: t('officeSwitch.none') }));
  switchList.replaceChildren(...rows);
  if (switchShown.length) switchSearch.setAttribute('aria-activedescendant', `os-row-${switchIndex}`);
  else switchSearch.removeAttribute('aria-activedescendant');
}

function openInNewWindow(cwd) {
  closeOfficeSwitch();
  window.api.newWindow(cwd);
}

function openOfficeSwitch() {
  if (!currentOfficeCwd()) return;
  closeMenu();
  switchPanel.hidden = false;
  switchBtn.setAttribute('aria-expanded', 'true');
  switchSearch.value = '';
  switchIndex = Math.max(0, officeCwds().indexOf(currentOfficeCwd()));
  renderOfficeSwitchList();
  switchSearch.focus();
}

function closeOfficeSwitch({ refocus = false } = {}) {
  if (switchPanel.hidden) return;
  switchPanel.hidden = true;
  switchBtn.setAttribute('aria-expanded', 'false');
  if (refocus) focusTerminal();
}

switchBtn.addEventListener('click', () => (switchPanel.hidden ? openOfficeSwitch() : closeOfficeSwitch({ refocus: true })));
switchSearch.addEventListener('input', () => {
  switchIndex = 0;
  renderOfficeSwitchList();
});
switchSearch.addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (!switchShown.length) return;
    switchIndex = (switchIndex + (ev.key === 'ArrowDown' ? 1 : -1) + switchShown.length) % switchShown.length;
    renderOfficeSwitchList();
    document.getElementById(`os-row-${switchIndex}`)?.scrollIntoView({ block: 'nearest' });
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const cwd = switchShown[switchIndex];
    if (cwd) (ev.metaKey || ev.ctrlKey ? openInNewWindow : switchOffice)(cwd);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    closeOfficeSwitch({ refocus: true });
  }
});
document.addEventListener('mousedown', (ev) => {
  if (!switchPanel.hidden && !switchEl.contains(ev.target)) closeOfficeSwitch();
});
// A new office is a folder: pick it, then hire its first employee.
document.getElementById('office-switch-add').addEventListener('click', async () => {
  closeOfficeSwitch();
  const dir = await window.api.pickFolder(currentOfficeCwd() || defaultCwd, t('officeSwitch.pickFolder'));
  if (!dir) return;
  if (officeCwds().includes(dir)) return switchOffice(dir);
  openForm(null, dir);
});
elsewhereEl.addEventListener('click', () => (elsewhereEl.dataset.cwd ? switchOffice(elsewhereEl.dataset.cwd) : openOfficeSwitch()));

// Capture: the shortcuts work with the focus in the search or an extension's field too.
document.addEventListener(
  'keydown',
  (ev) => {
    const key = officeShortcut(ev);
    if (!key || document.querySelector('.modal:not(.hidden)')) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (key === 'toggle') return switchPanel.hidden ? openOfficeSwitch() : closeOfficeSwitch({ refocus: true });
    const cwd = officeCwds()[key - 1];
    if (cwd) switchOffice(cwd);
  },
  true,
);

// O processo principal recusou o início: a pasta sumiu depois da última conferência.
async function startRefused(agent, wasRunning = false) {
  agent.running = wasRunning;
  renderItem(agent);
  setMissingFolders(await window.api.missingFolders());
}

// A pasta foi renomeada ou movida: o usuário aponta onde ela está agora.
async function pickRenamedFolder(cwd) {
  const parent = cwd.slice(0, cwd.lastIndexOf('/')) || '/';
  const picked = await window.api.pickFolder(parent, t('dialog.relinkFolder'));
  if (!picked) return;
  if (groupedAgents().has(picked) && !confirm(t('confirm.relinkMerge', { name: officeOf(picked).name }))) return;
  await relinkFolder(cwd, picked);
}

async function relinkFolder(cwd, picked) {
  const result = await window.api.relinkOffice(cwd, picked);
  if (result.error) {
    if (result.error === 'running') alert(t('relink.running'));
    setMissingFolders(await window.api.missingFolders());
    return result;
  }
  ({ offices, order: officeOrder } = result);
  if (lastCwd === cwd) lastCwd = picked;
  for (const def of result.agents) {
    const agent = agents.get(def.id);
    agent.def.cwd = def.cwd;
    renderItem(agent);
  }
  setMissingFolders(await window.api.missingFolders());
  return result;
}

async function toggleOffice(cwd) {
  const collapsed = !officeOf(cwd).collapsed;
  offices[cwd] = { ...officeOf(cwd), collapsed };
  layoutSidebar();
  ({ office: offices[cwd] } = await window.api.updateOffice(cwd, { collapsed }));
}

// ---------- Arrastar e soltar (escritórios e agentes) ----------

let dragging = null; // { kind: 'office', cwd } | { kind: 'agent', id, cwd }

function clearDropMarks() {
  for (const el of listEl.querySelectorAll('.drop-before, .drop-after, .dragging')) {
    el.classList.remove('drop-before', 'drop-after', 'dragging');
  }
}

function dropSide(ev, el) {
  const r = el.getBoundingClientRect();
  return ev.clientY < r.top + r.height / 2 ? 'before' : 'after';
}

function markDrop(el, side) {
  for (const other of listEl.querySelectorAll('.drop-before, .drop-after')) {
    if (other !== el) other.classList.remove('drop-before', 'drop-after');
  }
  el.classList.toggle('drop-before', side === 'before');
  el.classList.toggle('drop-after', side === 'after');
}

// Move `item` para antes/depois de `target` numa lista.
function moveInList(list, item, target, side) {
  const out = list.filter((x) => x !== item);
  const i = out.indexOf(target);
  out.splice(side === 'before' ? i : i + 1, 0, item);
  return out;
}

function setupOfficeDrag(section, cwd) {
  const head = section.querySelector('.office-head');
  head.addEventListener('dragstart', (ev) => {
    closeMenu();
    dragging = { kind: 'office', cwd };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', '');
    section.classList.add('dragging');
  });
  head.addEventListener('dragend', () => {
    dragging = null;
    clearDropMarks();
  });
  section.addEventListener('dragover', (ev) => {
    if (dragging?.kind !== 'office' || dragging.cwd === cwd) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    markDrop(section, dropSide(ev, section));
  });
  section.addEventListener('drop', (ev) => {
    if (dragging?.kind !== 'office' || dragging.cwd === cwd) return;
    ev.preventDefault();
    officeOrder = moveInList([...groupedAgents().keys()], dragging.cwd, cwd, dropSide(ev, section));
    window.api.reorderOffices(officeOrder);
    clearDropMarks();
    layoutSidebar();
  });
}

// Agentes só mudam de posição dentro do próprio escritório (a pasta define a conversa).
function setupAgentDrag(item, agent) {
  item.addEventListener('dragstart', (ev) => {
    ev.stopPropagation();
    closeMenu();
    dragging = { kind: 'agent', id: agent.def.id, cwd: agent.def.cwd };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', '');
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => {
    dragging = null;
    clearDropMarks();
  });
  item.addEventListener('dragover', (ev) => {
    if (dragging?.kind !== 'agent' || dragging.cwd !== agent.def.cwd || dragging.id === agent.def.id) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = 'move';
    markDrop(item, dropSide(ev, item));
  });
  item.addEventListener('drop', (ev) => {
    if (dragging?.kind !== 'agent' || dragging.cwd !== agent.def.cwd || dragging.id === agent.def.id) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ids = moveInList(orderedIds(), dragging.id, agent.def.id, dropSide(ev, item));
    const entries = ids.map((id) => [id, agents.get(id)]);
    agents.clear();
    for (const [id, a] of entries) agents.set(id, a);
    window.api.reorderAgents(ids);
    clearDropMarks();
    layoutSidebar();
  });
}

function addAgent(def) {
  if (agents.has(def.id)) return agents.get(def.id); // another window's change brought it first
  // Agentes criados antes do editor de visual ganham um visual sorteado.
  if (!def.appearance) {
    def.appearance = Avatar.randomAppearance();
    window.api.updateAgent(def.id, { appearance: def.appearance });
  } else {
    def.appearance = Avatar.normalizeAppearance(def.appearance);
  }
  const agent = {
    def,
    running: def.running,
    activity: def.activity || null,
    attention: def.attention || null,
    background: def.background || [],
  };
  agents.set(def.id, agent);
  renderItem(agent);
  return agent;
}

// ---------- Terminais ----------
// The agents run in the main process, and each window has its own terminal for the ones opened
// in it. One that was already working when the window opened it comes from a snapshot.

let shownElsewhere = new Set(); // agents whose conversation is on screen in another window

// The open terminal takes the size of this window. With the same conversation in two windows,
// the size is the one of the window in use (the agent draws for one size only).
function fitActive() {
  const agent = agents.get(activeId);
  if (!agent?.fit || convoEl.hidden) return;
  if (shownElsewhere.has(activeId) && !document.hasFocus()) return;
  agent.fit.fit();
}

window.api.onViewing((ids) => {
  shownElsewhere = new Set(ids);
  fitActive();
});

// A size that came from the main process: it is the agent's already, dont send it back.
function sizeTerminal(agent, cols, rows) {
  if (!agent.term || (agent.term.cols === cols && agent.term.rows === rows)) return;
  agent.sizing = true;
  agent.term.resize(cols, rows);
  agent.sizing = false;
}

window.api.onSize((id, cols, rows) => {
  const agent = agents.get(id);
  if (agent) sizeTerminal(agent, cols, rows);
});

// Draws the terminal of an agent that is already working. The output that comes while the
// snapshot is on its way waits, and only what the snapshot doesnt have is written after it.
async function attachTerminal(agent) {
  const mine = { output: [] };
  agent.attaching = mine;
  const snap = await window.api.attachAgent(agent.def.id).catch(() => null);
  if (agent.attaching !== mine) return; // started again meanwhile
  agent.attaching = null;
  if (!snap || !agent.term) return;
  agent.term.reset();
  sizeTerminal(agent, snap.cols, snap.rows);
  agent.term.write(snap.data);
  for (const [data, version] of mine.output) if (version > snap.version) agent.term.write(data);
  if (agent.def.id === activeId) fitActive();
}

// An empty terminal for a session this window is about to start.
function clearTerminal(agent) {
  ensureTerminal(agent);
  agent.attaching = null;
  agent.term.reset();
}

// Another window (or the app) started the agent.
window.api.onStarted((id) => {
  const agent = agents.get(id);
  if (!agent) return;
  restoreQueue = restoreQueue.filter((x) => x !== id);
  agent.running = true;
  renderItem(agent);
  if (id === activeId) updateAway();
  if (agent.term) attachTerminal(agent);
  else if (id === activeId) ensureTerminal(agent);
});

function ensureTerminal(agent) {
  if (agent.term) return;
  const id = agent.def.id;

  const el = document.createElement('div');
  el.className = 'term';
  termsEl.appendChild(el);

  const term = new Terminal({
    ...terminalOptions(),
    lineHeight: 1.15,
    allowProposedApi: true,
    macOptionClickForcesSelection: true,
    // Links OSC 8 (o Claude Code manda assim, com a URL inteira mesmo quando ela quebra de linha).
    linkHandler: { activate: (_e, uri) => openUri(agent, uri), allowNonHttpProtocols: true },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, uri) => openUri(agent, uri)));
  term.registerLinkProvider(pageLinkProvider(term, agent));
  // What the program asks about the colors is answered once, in the main process (screens.js).
  for (const code of [10, 11]) term.parser.registerOscHandler(code, (data) => data.split(';').includes('?'));
  term.open(el);

  term.onData((data) => {
    if (agent.running) window.api.write(id, data);
  });
  term.onResize(({ cols, rows }) => !agent.sizing && window.api.resize(id, cols, rows));

  term.attachCustomKeyEventHandler((ev) => {
    // Atalhos do app não vão para o terminal.
    if (ev.metaKey && ['t', ',', '[', ']', 'k', 'p'].includes(ev.key)) return false;
    if (ev.ctrlKey && ev.key === 'k') return false; // abre a busca de agentes
    if (officeShortcut(ev)) return false; // troca de escritório
    if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.code === 'KeyN') return false; // new window (menu)
    if (clearShortcut(ev)) return false; // nova conversa
    if (remoteClipboardKey(agent, ev)) return false;
    // Shift+Enter = nova linha no Claude Code (envia ESC + CR).
    if (ev.key === 'Enter' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey) {
      if (ev.type === 'keydown' && agent.running) window.api.write(id, '\x1b\r');
      return false;
    }
    return true;
  });

  setupDrop(el, agent);
  Object.assign(agent, { term, fit, el });
  el.classList.toggle('visible', id === activeId);
  if (agent.running) attachTerminal(agent);
}

// A link clicked in the terminal: local HTML opens on the Artifacts screen, the web in the browser.
function openUri(agent, uri) {
  if (/^file:\/\//i.test(uri) && HTML_PATH_RE.test(uri)) return openPageFile(agent, uri);
  if (/^https?:\/\//i.test(uri)) window.api.openExternal(uri);
}

// The Artifacts extension shows the page; without it, the link does nothing.
async function openPageFile(agent, file) {
  const res = await window.api.extensions.invoke('artifacts', 'open', [agent.def.id, file]).catch(() => null);
  if (res?.error) console.warn('page:', res.error);
}

const HTML_PATH_RE = /\.html?$/i;
// Caminhos de arquivos .html no texto do terminal (absolutos, ~/, relativos ou file://).
const PAGE_PATH_RE = /(?:file:\/\/)?[^\s'"`<>()[\]{}|,;]*\.html?(?![\w-])/gi;

function pageLinkProvider(term, agent) {
  return {
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true) || '';
      const links = [];
      for (const m of line.matchAll(PAGE_PATH_RE)) {
        const text = m[0];
        // URLs da web ficam com o WebLinksAddon.
        if (/^[a-z][\w+.-]*:\/\//i.test(text) && !/^file:\/\//i.test(text)) continue;
        if (/^\.html?$/i.test(text)) continue;
        links.push({
          text,
          range: { start: { x: m.index + 1, y }, end: { x: m.index + text.length, y } },
          decorations: { underline: true, pointerCursor: true },
          activate: () => openPageFile(agent, text),
        });
      }
      callback(links.length ? links : undefined);
    },
  };
}

// ---------- Barra lateral esquerda (agentes) ----------
// Recolhe pelo botão do topo; o estado fica salvo entre aberturas do app.

const sidebarEl = document.getElementById('sidebar');
const sidebarToggle = document.getElementById('sidebar-toggle');
const SIDEBAR_HIDDEN_KEY = 'sidebar-hidden';

function setSidebarHidden(hidden) {
  sidebarEl.classList.toggle('collapsed', hidden);
  sidebarToggle.setAttribute('aria-pressed', String(!hidden));
  try {
    window.api.ui.set(SIDEBAR_HIDDEN_KEY, hidden || null);
  } catch {}
}

try {
  if (window.api.ui.get(SIDEBAR_HIDDEN_KEY)) setSidebarHidden(true);
} catch {}

sidebarToggle.addEventListener('click', () => {
  setSidebarHidden(!sidebarEl.classList.contains('collapsed'));
  focusActive();
});

// ---------- Conversa (direita) e painel do escritório (centro) ----------
// Com o painel do escritório aberto, a conversa fica na direita. Os dois fecham: a conversa
// pelo × da barra dela, o painel pelo × dele. Clicar num funcionário traz a conversa de volta.

const mainEl = document.getElementById('main');
const convoEl = document.getElementById('convo');
const nothingEl = document.getElementById('nothing-open');
const HUB_WIDTH_KEY = 'hub-width';
let convoOpen = true;

const activeCwd = () => agents.get(activeId)?.def.cwd || null;
// O painel é carregado depois deste arquivo.
const OfficeHubOpenCwd = () => (typeof OfficeHub !== 'undefined' ? OfficeHub.current() : null);
// An extension's screen (activity bar on the left) takes the same place as the office panel.
const extensionViewOpen = () => (typeof ExtensionHost !== 'undefined' ? !!ExtensionHost.viewOpen() : false);

// One main stage: the center shows one thing at a time, the conversation, the office panel, the
// map or an extension's screen. The conversation belongs to the Employees icon of the activity
// bar; opening the panel, the map or a screen puts it away, and opening an agent closes them.
const convoAllowed = () => !OfficeHubOpenCwd() && (typeof ExtensionHost !== 'undefined' ? ExtensionHost.employeesSelected() : true);

function paintLayout() {
  const hub = !!OfficeHubOpenCwd() || extensionViewOpen();
  const convo = convoOpen && convoAllowed();
  mainEl.classList.toggle('hub-split', false);
  mainEl.classList.toggle('hub-full', hub);
  mainEl.classList.toggle('convo-off', !convo);
  convoEl.hidden = !convo;
  nothingEl.hidden = convo || hub;
  window.api.setViewing(convo ? activeId : null);
  paintConvoBar();
  requestAnimationFrame(fitActive);
}

function setConvoOpen(on) {
  if (convoOpen === on) return;
  convoOpen = on;
  paintLayout();
  if (on) focusActive();
}

function paintConvoBar() {
  const agent = agents.get(activeId);
  document.getElementById('convo-bar').hidden = !agent;
  if (!agent) return;
  const img = document.getElementById('convo-avatar');
  const src = agent.item.querySelector('.avatar img').src;
  if (img.src !== src) img.src = src;
  document.getElementById('convo-name').textContent = agent.def.name;
  document.getElementById('convo-office').textContent = officeOf(agent.def.cwd).name;
  paintClearButton();
  // Loaded after this file.
  if (typeof ExtensionHost !== 'undefined') ExtensionHost.paintAgentBar();
}

document.getElementById('convo-office').addEventListener('click', () => {
  const cwd = activeCwd();
  if (cwd) OfficeHub.open(cwd);
});
document.getElementById('convo-close').addEventListener('click', () => setConvoOpen(false));
document.getElementById('convo-clear').addEventListener('click', () => clearConversation(activeId));

// ---------- Nova conversa ----------

// Claude Code limpa com /clear e o Codex com /new; um programa próprio não tem comando conhecido.
const canClear = (agent) => !!agent?.running && (agent.def.provider || 'claude') !== 'custom';
// ⌘⇧K no Mac, Ctrl+Shift+K no Windows e no Linux (no navegador, o teclado é o da máquina dele).
const macKeys = window.RemoteDesktop ? window.RemoteDesktop.isMac : document.documentElement.classList.contains('platform-darwin');
const clearShortcut = (ev) => (macKeys ? ev.metaKey : ev.ctrlKey) && ev.shiftKey && !ev.altKey && ev.code === 'KeyK';
const clearShortcutLabel = macKeys ? '⌘⇧K' : 'Ctrl+Shift+K';
const paintClearButton = () => {
  const btn = document.getElementById('convo-clear');
  btn.hidden = !canClear(agents.get(activeId));
  btn.title = `${t('convo.clear')} (${clearShortcutLabel})`;
};

async function clearConversation(id) {
  const agent = agents.get(id);
  if (!canClear(agent)) return;
  const working = mapStatus(agent) === 'working';
  if (working && !confirm(t('convo.clearBusy', { name: agent.def.name }))) return;
  const result = await window.api.clearAgent(id, working);
  if (result?.error === 'waiting') alert(t('convo.clearWaiting', { name: agent.def.name }));
  if (id === activeId) focusActive();
}

function focusActive() {
  if (!convoOpen || !convoAllowed()) return;
  const agent = agents.get(activeId);
  if (agent?.running) agent.term?.focus();
  else if (agent) awayStart.focus();
}

try {
  const w = parseInt(window.api.ui.get(HUB_WIDTH_KEY), 10);
  if (w > 0) mainEl.style.setProperty('--hub-w', `${w}px`);
} catch {}

document.getElementById('hub-resizer').addEventListener('pointerdown', (ev) => {
  ev.preventDefault();
  const handle = ev.currentTarget;
  handle.setPointerCapture(ev.pointerId);
  mainEl.classList.add('hub-resizing');
  const box = mainEl.getBoundingClientRect();
  let width = document.querySelector('#hub:not(.hidden), #ext-view:not(.hidden)')?.offsetWidth || 0;
  const move = (e) => {
    width = Math.round(Math.min(box.width - 320, Math.max(360, e.clientX - box.left)));
    moved = true;
    mainEl.style.setProperty('--hub-w', `${width}px`);
  };
  let moved = false;
  const up = () => {
    mainEl.classList.remove('hub-resizing');
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    try {
      if (moved) window.api.ui.set(HUB_WIDTH_KEY, width);
    } catch {}
    fitActive();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
});

// ---------- Mapa dos escritórios ----------


// Mesmo critério dos cards: fora, chamando (pedido de aprovação ou aviso), livre ou trabalhando.
function mapStatus(agent) {
  if (!agent.running) return 'away';
  const key = agent.activity?.key;
  if (key === 'approval' || key === 'calling' || agent.attention === 'approval' || agent.attention === 'question') return 'calling';
  if ((!key || IDLE_KEYS.has(key)) && !agent.background?.length) return 'idle';
  return 'working';
}

function mapDoing(agent) {
  if (!agent.running || !agent.activity) return '';
  if (IDLE_KEYS.has(agent.activity.key) && !agent.background?.length) return '';
  return `${agent.activity.emoji} ${agent.activity.text}`;
}

// Aprovar ou negar pelo painel ou pelo mapa, sem abrir a conversa. Devolve a mensagem de erro, se houver.
async function answerApproval(id, allow) {
  const { error } = await window.api.answerApproval(id, allow).catch(() => ({ error: 'failed' }));
  return error ? t(`approve.error.${error === 'notRunning' ? 'notRunning' : error === 'noMenu' ? 'noMenu' : 'failed'}`) : null;
}

function terminalOptions() {
  return {
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
    ...Themes.xterm(AppTheme.current()),
  };
}

AppTheme.onChange(() => {
  if (settings) applyTerminalSettings();
  paintThemes();
});

// Ajustes do terminal mudam na hora em todos os terminais já abertos.
function applyTerminalSettings() {
  const opts = terminalOptions();
  for (const agent of agents.values()) {
    if (!agent.term) continue;
    Object.assign(agent.term.options, opts);
  }
  fitActive();
}

function setupDrop(el, agent) {
  el.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    el.classList.add('dragover');
  });
  el.addEventListener('dragleave', () => el.classList.remove('dragover'));
  el.addEventListener('drop', (ev) => {
    ev.preventDefault();
    el.classList.remove('dragover');
    pasteFiles(agent, [...ev.dataTransfer.files]);
  });
  if (window.RemoteDesktop) {
    // In a browser: an image copied on this computer goes along, the agent cant see the clipboard.
    el.addEventListener(
      'paste',
      (ev) => {
        const files = [...(ev.clipboardData?.files || [])];
        if (!files.length || ev.clipboardData.getData('text')) return;
        ev.preventDefault();
        ev.stopPropagation();
        pasteFiles(agent, files);
      },
      true,
    );
  }
}

async function pasteFiles(agent, files) {
  if (!agent.running) return;
  const paths = (await Promise.all(files.map((f) => window.api.pathForFile(f, agent.def.id)))).filter(Boolean).map(shellEscape);
  if (!paths.length || !agent.running) return;
  // Entrega como colagem (bracketed paste), igual ao Terminal.app.
  // É assim que o Claude Code reconhece imagens e mostra [Image #N].
  agent.term.paste(paths.join(' '));
  agent.term.focus();
}

// In a browser, the keys of the terminal that mean this computer's clipboard. Returns true when
// the key is dealt with here (false for the terminal).
function remoteClipboardKey(agent, ev) {
  if (!window.RemoteDesktop || !ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const copy = ev.code === 'KeyC';
  if (!copy && ev.code !== 'KeyV') return false;
  if (!window.RemoteDesktop.isMac) {
    // Windows and Linux: Ctrl+V pastes, and Ctrl+C copies when there is a selection.
    return !copy || agent.term.hasSelection();
  }
  if (copy) return false;
  // Ctrl+V on a Mac is how Claude Code takes an image.
  if (ev.type === 'keydown') {
    ev.preventDefault();
    window.RemoteDesktop.clipboardImages().then((files) => (files.length ? pasteFiles(agent, files) : agent.running && window.api.write(agent.def.id, '\x16')));
  }
  return true;
}

// reveal: false when the app picks the agent by itself (start, a removed agent): then Extensions
// or an extension's screen stays where it is.
async function activate(id, { reveal = true } = {}) {
  const agent = agents.get(id);
  if (!agent) return;
  if (reveal) {
    // The conversation takes the main stage: the panel, the map or a screen leave it.
    if (typeof ExtensionHost !== 'undefined') ExtensionHost.showEmployees();
    if (OfficeHub.isOpen()) OfficeHub.close({ focus: false });
  }
  activeId = id;
  convoOpen = true;
  restoreFirst(id);
  followOffice(agent.def.cwd);
  pushNav(id);
  try {
    window.api.ui.set(LAST_ACTIVE_KEY, id);
  } catch {}

  ensureTerminal(agent);
  for (const [otherId, a] of agents) {
    const on = otherId === id;
    a.el?.classList.toggle('visible', on);
    a.item.classList.toggle('active', on);
  }
  emptyEl.classList.add('hidden');

  updateAway();
  renderStatusProject();
  // O painel aberto passa para o escritório de quem está na conversa.
  if (OfficeHubOpenCwd() && OfficeHubOpenCwd() !== agent.def.cwd) OfficeHub.open(agent.def.cwd);
  paintLayout();
  await new Promise(requestAnimationFrame);
  fitActive();
  if (agent.running) agent.term.focus();
  else awayStart.focus();
}

// Agente fora do expediente: mostra o aviso em vez do terminal. O Claude só
// sobe quando o usuário clica em "Iniciar trabalho".
const awayEl = document.getElementById('away');
const awayStart = document.getElementById('away-start');
const awayRelink = document.getElementById('away-relink');

function updateAway() {
  const agent = agents.get(activeId);
  const away = !!agent && !agent.running;
  awayEl.classList.toggle('hidden', !away);
  if (!away) return;

  const { def } = agent;
  document.getElementById('away-title').textContent = t('away.title', { name: def.name });
  paintLevel(document.getElementById('away-level'), def);
  document.getElementById('away-provider').textContent = providerLabel(def.provider);
  document.getElementById('away-role').textContent = def.profession || '';
  document.getElementById('away-office').textContent = officeOf(def.cwd).name;
  const missing = missingFolders.has(def.cwd);
  const notice = document.getElementById('away-missing');
  notice.hidden = !missing;
  notice.textContent = missing ? `⚠️ ${t('away.folderMissing', { path: tildify(def.cwd) })}` : '';
  awayStart.hidden = missing;
  awayRelink.hidden = !missing;
  paintTask(document.getElementById('away-task'), def.task);
  paintAwaySummary(def);
  loadAwayResume(agent);
  loadAwayUsage(agent);
  const canvas = document.getElementById('away-avatar');
  try {
    const full = Avatar.fullBodyCanvas(def.appearance, 5);
    canvas.width = full.width;
    canvas.height = full.height;
    canvas.getContext('2d').drawImage(full, 0, 0);
  } catch (err) {
    console.warn('falha ao desenhar avatar', err);
  }
}

// 1234 -> "1.2k", 3400000 -> "3.4M"
function shortTokens(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

// Consumo do agente somando todas as sessões dele.
async function loadAwayUsage(agent) {
  const el = document.getElementById('away-usage');
  el.textContent = '';
  const u = await window.api.agentUsage(agent.def.id);
  if (activeId !== agent.def.id || !u || !u.all.tokens) return;
  el.textContent = t('usage.agentLine', { today: shortTokens(u.today.tokens), week: shortTokens(u.week.tokens), all: shortTokens(u.all.tokens) });
  el.title = t('usage.agentHint', { cache: shortTokens(u.all.cacheRead) });
}

// "há 5 min", "ontem 14:30", "12/10 09:15"
function whenLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = (Date.now() - d.getTime()) / 1000;
  const hm = d.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' });
  if (diff < 60) return t('when.now');
  if (diff < 3600) return t('when.minutes', { n: Math.floor(diff / 60) });
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return t('when.today', { time: hm });
  if (d.toDateString() === yesterday.toDateString()) return t('when.yesterday', { time: hm });
  return `${d.toLocaleDateString(i18n.locale, { day: '2-digit', month: '2-digit' })} ${hm}`;
}

// The agent's own summary of what it worked on (the set_work_summary tool).
function paintAwaySummary(def) {
  const box = document.getElementById('away-summary');
  const summary = def.summary;
  box.classList.toggle('hidden', !summary?.text);
  if (!summary?.text) return;
  box.querySelector('.away-summary-text').textContent = summary.text;
  box.querySelector('.away-summary-when').textContent = summary.at ? t('away.summaryWhen', { when: whenLabel(summary.at) }) : '';
}

// "Continuar a última sessão": só aparece se a conversa anterior ainda existe.
const awayResume = document.getElementById('away-resume');

async function loadAwayResume(agent) {
  const id = agent.def.id;
  // Before the answer comes, an agent in line to reopen counts as having a session to continue.
  const paint = (last) => {
    const resume = !!last || (last === null && isQueued(id));
    awayStart.dataset.resume = resume ? '1' : '';
    const when = last ? whenLabel(last.at) : '';
    awayStart.textContent = !resume ? t('away.start') : when ? t('away.resumeWhen', { when }) : t('away.resume');
    awayResume.hidden = !resume || missingFolders.has(agent.def.cwd);
    awayResume.textContent = t('away.newSession');
    // In line to reopen: the button says so (clicking it starts now).
    if (isQueued(id)) awayStart.textContent = t('restore.waitingButton');
  };
  paint(null);
  const last = await window.api.lastSession(id);
  if (activeId !== id || agent.running) return;
  paint(last);
}

// resume = true continua a última conversa; senão o agente começa uma sessão nova.
async function startWork(id, resume = false) {
  const agent = agents.get(id);
  if (!agent || agent.running || missingFolders.has(agent.def.cwd)) return;
  restoreQueue = restoreQueue.filter((x) => x !== id); // started by hand: out of the line
  clearTerminal(agent);
  agent.running = true;
  renderItem(agent);
  updateAway();
  await new Promise(requestAnimationFrame);
  fitActive();
  agent.term.focus();
  await startSession(agent, resume);
}

async function startSession(agent, resume) {
  const started = await window.api.startAgent(agent.def.id, agent.term.cols, agent.term.rows, resume);
  if (started === 'running') return attachTerminal(agent); // another window was faster
  if (!started) await startRefused(agent);
}

// Outro agente passou uma tarefa para este, que estava fora: inicia sem tirar você de
// onde está. O terminal escondido fica do tamanho do que está aberto.
window.api.onAutoStart((id, { resume = false } = {}) => autoStart(id, resume));

function matchOpenTerminal(agent) {
  const open = agents.get(activeId)?.term;
  if (open) sizeTerminal(agent, open.cols, open.rows);
}

async function autoStart(id, resume) {
  const agent = agents.get(id);
  if (!agent || agent.running) return;
  clearTerminal(agent);
  agent.running = true;
  renderItem(agent);
  if (id === activeId) {
    updateAway();
    await new Promise(requestAnimationFrame);
    fitActive();
  } else matchOpenTerminal(agent);
  await startSession(agent, resume);
}

// Reopens the conversations that were open when the app last closed (quit, update or crash).
// They come back a few at a time, not all at once: each one starts Claude Code, reads its whole
// history and opens its MCP servers, and dozens of those starting together freeze the machine.
// Order: the one on screen, then its office, then the other offices. Opening an agent that is
// still in line puts it first. settings.restoreSessions picks which ones come back at all
// ('all', 'office' or 'active'); the rest stay paused, one click away.
const RESTORE_AT_ONCE = 2;
const RESTORE_WAIT_MS = 12000; // an agent that doesnt say it is ready doesnt hold the line longer
let restoreQueue = []; // agent ids waiting to reopen, in order
let restoreBusy = 0;

// With several windows coming back, each conversation is reopened by one of them.
async function restoreOpenSessions() {
  const office = activeId ? agents.get(activeId)?.def.cwd : currentOfficeCwd();
  const ids = await window.api.claimSessions(activeId, office);
  const wanted = ids.filter((id) => agents.has(id) && !missingFolders.has(agents.get(id).def.cwd));
  const rank = (id) => (id === activeId ? 0 : agents.get(id).def.cwd === office ? 1 : 2);
  restoreQueue = wanted.map((id, i) => [id, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([id]) => id);
  for (const id of restoreQueue) renderItem(agents.get(id));
  pumpRestore();
}

const isQueued = (id) => restoreQueue.includes(id);

// The agent you opened jumps the line.
function restoreFirst(id) {
  if (!isQueued(id) || restoreQueue[0] === id) return;
  restoreQueue = [id, ...restoreQueue.filter((x) => x !== id)];
  pumpRestore();
}

function pumpRestore() {
  while (restoreBusy < RESTORE_AT_ONCE && restoreQueue.length) {
    const id = restoreQueue.shift();
    const agent = agents.get(id);
    if (!agent || agent.running) continue;
    restoreBusy++;
    (async () => {
      try {
        await autoStart(id, true);
        if (agents.get(id)?.running) await window.api.waitReady(id, RESTORE_WAIT_MS);
      } catch (err) {
        console.warn('[restore]', id, err);
      } finally {
        restoreBusy--;
        pumpRestore();
      }
    })();
  }
}

// The main button continues the last session when there is one; the link under it starts a new one.
awayStart.addEventListener('click', () => startWork(activeId, awayStart.dataset.resume === '1'));
awayRelink.addEventListener('click', () => pickRenamedFolder(agents.get(activeId).def.cwd));
awayResume.addEventListener('click', () => startWork(activeId, false));

async function restart(id) {
  const agent = agents.get(id);
  if (!agent || (!agent.term && !agent.running) || missingFolders.has(agent.def.cwd)) return;
  const wasRunning = agent.running;
  const fresh = !agent.term; // working, but not opened in this window yet
  clearTerminal(agent);
  if (fresh) matchOpenTerminal(agent);
  agent.running = true;
  renderItem(agent);
  if (!(await window.api.restartAgent(id, agent.term.cols, agent.term.rows))) await startRefused(agent, wasRunning);
}

function removeAgent(id) {
  const agent = agents.get(id);
  if (!agent) return;
  agent.term?.dispose();
  agent.el?.remove();
  agent.item.remove();
  agents.delete(id);
  if (typeof ExtensionHost !== 'undefined') ExtensionHost.agentsChanged();
  layoutSidebar();
  if (activeId === id) {
    activeId = null;
    window.api.setViewing(null);
    const next = [...agents.keys()].pop();
    if (next) activate(next, { reveal: false });
    else {
      updateAway();
      renderStatusProject();
      paintLayout();
      emptyEl.classList.remove('hidden');
    }
  }
}

window.api.onData((id, data, version) => {
  const agent = agents.get(id);
  if (agent?.attaching) agent.attaching.output.push([data, version]);
  else agent?.term?.write(data);
});

window.api.onActivity((id, act) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.activity = act;
  renderItem(agent);
});

window.api.onAttention((id, kind) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.attention = kind || null;
  renderItem(agent);
  queueOfficeSwitchPaint();
});

// Alerta de travado: repetindo a mesma ferramenta ou muito tempo sem dar sinal.
window.api.onStuck((id, kind) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.stuck = kind || null;
  renderItem(agent);
});

// O expediente do escritório acabou e ele estava livre, ou ficou ocioso por tempo demais ('idle'):
// saiu como no "Finalizar expediente".
window.api.onShiftEnded((id, reason) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.running = false;
  agent.stuck = null;
  renderItem(agent);
  agent.term?.write(`\r\n\x1b[90m${t(reason === 'idle' ? 'term.idleLeft' : 'term.shiftEnded')}\x1b[0m\r\n`);
  if (id === activeId) updateAway();
});

window.api.onBackground((id, tasks) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.background = tasks || [];
  renderItem(agent);
});

// Clique na notificação do sistema: abre o agente.
window.api.onFocusAgent((id) => activate(id));

window.api.onExit((id) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.running = false;
  renderItem(agent);
  agent.term?.write(`\r\n\x1b[90m${t('term.sessionEnded')}\x1b[0m\r\n`);
  if (id === activeId) {
    updateAway();
    awayStart.focus();
  }
});

// ---------- Menu ⋯ do agente ----------

const menuEl = document.getElementById('agent-menu');
let menuFor = null;

function toggleMenu(id, anchor) {
  if (menuFor === id) return closeMenu();
  closeMenu();
  const agent = agents.get(id);
  if (!agent) return;
  menuFor = id;
  const stop = menuEl.querySelector('[data-action="stop"]');
  stop.disabled = !agent.running;
  stop.title = agent.running ? '' : t('menu.stopDisabled');
  menuEl.querySelector('[data-action="clear"]').hidden = !canClear(agent);
  const run = menuEl.querySelector('[data-action="run"]');
  run.hidden = !officeOf(agent.def.cwd).runScript;
  // Items from extensions (Notes: "Notes…"), after "Current task".
  const extItems = typeof ExtensionHost !== 'undefined' ? ExtensionHost.agentMenuItems(id) : [];
  menuEl.querySelector('.menu-ext').replaceChildren(
    ...extItems.map((item) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = item.label;
      b._extRun = item.run;
      return b;
    }),
  );

  menuEl.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const top = Math.min(r.bottom + 4, window.innerHeight - menuEl.offsetHeight - 8);
  menuEl.style.top = `${top}px`;
  menuEl.style.left = `${Math.max(8, r.right - menuEl.offsetWidth)}px`;
  agent.item.classList.add('menu-open');
}

function closeMenu() {
  if (!menuFor) return;
  agents.get(menuFor)?.item.classList.remove('menu-open');
  menuFor = null;
  menuEl.classList.add('hidden');
}

menuEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (!btn || btn.disabled) return;
  const id = menuFor;
  closeMenu();
  if (btn.dataset.action === 'edit') openForm(id);
  else if (btn._extRun) btn._extRun(id);
  else if (btn.dataset.action === 'changes') openChanges(id);
  else if (btn.dataset.action === 'run') runAgentApp(id);
  else if (btn.dataset.action === 'stop') endShift(id);
  else if (btn.dataset.action === 'clear') clearConversation(id);
  else if (btn.dataset.action === 'delete') confirmDelete(id);
});

document.addEventListener('mousedown', (ev) => {
  if (menuFor && !menuEl.contains(ev.target) && !ev.target.closest('.more')) closeMenu();
});
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
listEl.addEventListener('scroll', closeMenu);

// Roda o script do escritório (ex.: npm run dev) na pasta do agente, numa janela do Terminal.
async function runAgentApp(id) {
  const result = await window.api.runAgentApp(id);
  if (result?.error) alert(t(`run.error.${result.error}`));
}

// Finalizar expediente: fecha a sessão do Claude, o agente continua contratado.
async function endShift(id) {
  const agent = agents.get(id);
  if (!agent?.running) return;
  await window.api.stopAgent(id);
  agent.running = false;
  renderItem(agent);
  agent.term?.write(`\r\n\x1b[90m${t('term.shiftEnded')}\x1b[0m\r\n`);
  if (id === activeId) {
    updateAway();
    awayStart.focus();
  }
}

async function confirmDelete(id) {
  const agent = agents.get(id);
  if (!agent) return false;
  let warning = '';
  if (agent.def.worktree) warning += `\n\n${t('confirm.fireWorktree', { branch: agent.def.worktree.branch })}`;
  if (!confirm(t('confirm.fire', { name: agent.def.name }) + warning)) return false;
  await window.api.deleteAgent(id);
  removeAgent(id);
  return true;
}

// Reajusta o terminal visível quando a janela muda de tamanho.
new ResizeObserver(() => fitActive()).observe(termsEl);
window.addEventListener('focus', () => fitActive());

// ---------- Telas de ajustes em página cheia ----------

// Os ajustes (do app, do escritório e do agente) ocupam a janela: título e Voltar em cima,
// Salvar e Cancelar embaixo, e só o meio rola.
function openPage(page) {
  page.classList.remove('hidden');
  const body = page.querySelector('.page-body');
  if (body) body.scrollTop = 0;
}

// Voltar faz o mesmo que Cancelar.
for (const back of document.querySelectorAll('.page-back')) {
  back.addEventListener('click', () => back.closest('form').querySelector('.page-foot [id$="-cancel"]').click());
}

// ---------- Formulário (criar / editar) ----------

const modal = document.getElementById('modal');
const form = document.getElementById('agent-form');
const fTitle = document.getElementById('form-title');
const fName = document.getElementById('f-name');
const fCwd = document.getElementById('f-cwd');
const fPick = document.getElementById('f-pick');
const fInstr = document.getElementById('f-instructions');
const fProfession = document.getElementById('f-profession');
const fRole = document.getElementById('f-role');
const fRoleHint = document.getElementById('f-role-hint');
const fHint = document.getElementById('f-hint');
const fModel = document.getElementById('f-model');
const fEffort = document.getElementById('f-effort');
const fLevel = document.getElementById('f-level');
const fProvider = document.getElementById('f-provider');
const fIsolated = document.getElementById('f-isolated');
const fCommand = document.getElementById('f-command');
const fCommandBox = document.getElementById('f-command-box');
const fModelText = document.getElementById('f-model-text');
const fIsolatedHint = document.getElementById('f-isolated-hint');
const fRules = document.getElementById('f-rules');
const fRulesHint = document.getElementById('f-rules-hint');
const cardName = document.getElementById('card-name');
const cardProfession = document.getElementById('card-profession');
const cardDetails = document.getElementById('card-details');

// O cartão da esquerda (visual, nome, nível) acompanha o que se digita em qualquer aba.
function paintCard() {
  cardName.textContent = fName.value.trim() || (editingMe ? meName() : t('form.namePlaceholder'));
  cardProfession.textContent = editingMe ? '' : fRole.value ? t(`role.${fRole.value}.name`) : fProfession.value.trim();
}
fName.addEventListener('input', paintCard);
fProfession.addEventListener('input', paintCard);

// Profession: a ready-made role (its line of thought goes into the prompt) or "Custom", with free text.
function paintRole() {
  fProfession.hidden = !!fRole.value;
  fRoleHint.textContent = t(fRole.value ? `role.${fRole.value}.desc` : 'form.roleCustomHint');
  paintCard();
}
fRole.addEventListener('change', () => {
  paintRole();
  // Hiring: the role's tool comes already picked (the Artist draws with Codex); it can be changed.
  const provider = fRole.selectedOptions[0]?.dataset.provider;
  if (!editingId && provider && provider !== fProvider.value) showFormProvider(provider);
  if (!fRole.value) fProfession.focus();
});

// ---------- Aba "Cérebro": de onde vem a senioridade ----------

const LEVEL_ORDER = ['junior', 'mid', 'senior', 'staff', 'principal'];
const LEVEL_OF_POINTS = ['junior', 'junior', 'junior', 'mid', 'mid', 'senior', 'staff', 'principal', 'principal'];
const bLadder = document.getElementById('b-ladder');

function pips(el, filled, total = 4) {
  el.replaceChildren(
    ...Array.from({ length: total }, (_, i) => {
      const pip = document.createElement('i');
      pip.classList.toggle('on', i < filled);
      return pip;
    }),
  );
}

// A régua de 0 a 8 pontos, com a faixa de cada nível; montada uma vez e marcada a cada mudança.
function buildLadder() {
  const cells = LEVEL_OF_POINTS.map((key, pts) => {
    const cell = document.createElement('div');
    cell.className = 'ladder-cell level';
    cell.dataset.level = key;
    cell.dataset.pts = pts;
    cell.textContent = pts;
    return cell;
  });
  const names = LEVEL_ORDER.map((key) => {
    const name = document.createElement('div');
    name.className = 'ladder-name level';
    name.dataset.level = key;
    const first = LEVEL_OF_POINTS.indexOf(key);
    const last = LEVEL_OF_POINTS.lastIndexOf(key);
    name.style.gridColumn = `${first + 1} / ${last + 2}`;
    name.textContent = t(`level.${key}`);
    return name;
  });
  bLadder.replaceChildren(...cells, ...names);

  document.getElementById('b-legend').replaceChildren(
    ...LEVEL_ORDER.map((key) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'level';
      name.dataset.level = key;
      name.textContent = t(`level.${key}`);
      li.append(name, ` ${t(`brain.desc.${key}`)}`);
      return li;
    }),
  );
}

function paintBrain(def) {
  const known = def.model in MODEL_NAMES || !def.model;
  const modelPts = MODEL_POINTS[def.model || ''] ?? 3;
  const effortPts = EFFORT_POINTS[def.effort || ''] ?? 2;
  const total = modelPts + effortPts;
  const lvl = seniority(def);

  document.getElementById('b-model-name').textContent =
    def.provider === 'custom' ? def.model || t('level.defaultModel') : fModel.selectedOptions[0]?.textContent || modelLabel(def.model);
  document.getElementById('b-effort-name').textContent = fEffort.selectedOptions[0]?.textContent || effortLabel(def.effort);
  pips(document.getElementById('b-model-pips'), modelPts);
  pips(document.getElementById('b-effort-pips'), effortPts);
  document.getElementById('b-model-pts').textContent = t('brain.points', { n: modelPts });
  document.getElementById('b-effort-pts').textContent = t('brain.points', { n: effortPts });
  document.getElementById('b-total').textContent = t('brain.total', { n: total });
  const bLevel = document.getElementById('b-level');
  bLevel.textContent = lvl.label;
  bLevel.dataset.level = lvl.key;
  document.getElementById('b-result').dataset.level = lvl.key;
  document.getElementById('b-level-desc').textContent = t(`brain.short.${lvl.key}`);

  if (!bLadder.childElementCount) buildLadder();
  for (const cell of bLadder.querySelectorAll('.ladder-cell')) {
    const pts = Number(cell.dataset.pts);
    cell.classList.toggle('reached', pts <= total);
    cell.classList.toggle('here', pts === total);
  }
  for (const name of bLadder.querySelectorAll('.ladder-name')) name.classList.toggle('here', name.dataset.level === lvl.key);

  const notes = [t('brain.how')];
  if (!def.model || !known) notes.push(t(def.provider === 'claude' && !def.model ? 'brain.defaultModel' : 'brain.otherModel'));
  if (!def.effort) notes.push(t('brain.defaultEffort'));
  document.getElementById('b-note').textContent = notes.join(' ');
}

function paintFormLevel() {
  const provider = fProvider.value;
  const def = { provider, model: provider === 'custom' ? fModelText.value.trim() : fModel.value, effort: fEffort.value };
  paintLevel(fLevel, def);
  cardDetails.textContent = levelDetails(def);
  paintBrain(def);
}
fModel.addEventListener('change', paintFormLevel);
fEffort.addEventListener('change', paintFormLevel);
fModelText.addEventListener('input', paintFormLevel);

function showAgentTab(name) {
  for (const b of form.querySelectorAll('.agent-tabs button')) {
    b.classList.toggle('on', b.dataset.tab === name);
    b.setAttribute('aria-selected', String(b.dataset.tab === name));
  }
  for (const p of form.querySelectorAll('.settings-pane')) p.classList.toggle('hidden', p.dataset.pane !== name);
  form.querySelector('.page-body').scrollTop = 0;
}

form.querySelector('.agent-tabs').addEventListener('click', (ev) => {
  const tab = ev.target.closest('button')?.dataset.tab;
  if (tab) showAgentTab(tab);
});

let codexModels = []; // vem do cache do próprio Codex

const providerDefaultText = (provider) => t(provider === 'codex' ? 'form.codexDefault' : 'form.claudeDefault');

// Os modelos dependem da ferramenta. Um modelo salvo que saiu da lista continua como opção.
function fillModelOptions(provider, selected) {
  const models = provider === 'codex' ? codexModels : provider === 'custom' ? [] : Object.keys(MODEL_NAMES);
  const names = selected && !models.includes(selected) ? [...models, selected] : models;
  fModel.replaceChildren(
    new Option(providerDefaultText(provider), ''),
    ...names.map((m) => new Option(MODEL_NAMES[m] || m, m)),
  );
  fModel.value = selected;
  fEffort.options[0].textContent = providerDefaultText(provider);
}

// O que este agente usa (ou usava) na ferramenta; num agente novo, os padrões dos ajustes.
function formLevelFor(def, provider) {
  if (def?.provider === provider) return def;
  if (def?.parked?.[provider]) return def.parked[provider];
  return { model: provider === 'claude' ? settings.defaultModel : '', effort: settings.defaultEffort };
}

function showFormProvider(provider) {
  const { model, effort } = formLevelFor(editingId ? agents.get(editingId).def : null, provider);
  fProvider.value = provider;
  fCommandBox.hidden = provider !== 'custom';
  fModel.hidden = provider === 'custom';
  fModelText.hidden = provider !== 'custom';
  fModelText.value = provider === 'custom' ? model || '' : '';
  fCommand.placeholder = settings.customCommand || '';
  fillModelOptions(provider, model);
  fEffort.value = effort;
  paintFormLevel();
}

fProvider.addEventListener('change', () => showFormProvider(fProvider.value));
const fSave = document.getElementById('f-save');
const fDelete = document.getElementById('f-delete');

const fPreview = document.getElementById('f-preview');
const fParts = document.getElementById('f-parts');

let editingId = null; // null = criando
let editingMe = false; // o formulário está editando o "Eu", não um agente
let formCwd = null;
let draftLook = null; // aparência em edição

// Rótulos do editor de visual: a arte vem com textos em português; aqui eles passam pelo idioma do app.
function styleLabel(key, value) {
  const k = `avatar.style.${key}.${value}`;
  const text = t(k);
  return text === k ? Avatar.styleLabel(key, value) : text;
}

const CONFLICT_KEYS = {
  'Não combina com este cabelo': 'avatar.conflict.hair',
  'Não combina com o boné ou o gorro': 'avatar.conflict.hat',
  'Não combina com o laço': 'avatar.conflict.bow',
};
const conflictLabel = (msg) => (msg ? t(CONFLICT_KEYS[msg] || msg) : msg);

function paintLook() {
  const a = draftLook;
  try {
    const full = Avatar.fullBodyCanvas(a, 4);
    fPreview.width = full.width;
    fPreview.height = full.height;
    fPreview.getContext('2d').drawImage(full, 0, 0);
  } catch (err) {
    console.warn('falha ao desenhar prévia', err);
  }

  const options = Avatar.editorOptions(a);
  fParts.replaceChildren(
    ...Avatar.EDITOR_GROUPS.map((g) => {
      const group = document.createElement('div');
      group.className = 'group';
      const title = document.createElement('div');
      title.className = 'group-title';
      title.textContent = t(`avatar.group.${g.rows[0].key}`);
      group.appendChild(title);

      for (const r of g.rows) {
        if (!Avatar.rowVisible(r, a)) continue;
        const row = document.createElement('div');
        row.className = 'row';
        const label = document.createElement('span');
        label.className = 'row-label';
        label.textContent = t(`avatar.row.${r.key}`);
        const opts = document.createElement('div');
        opts.className = 'opts';

        for (const v of options[r.key]) {
          const btn = document.createElement('button');
          btn.type = 'button';
          const isColor = r.kind === 'color';
          btn.className = isColor ? 'swatch' : 'chip';
          if (isColor) btn.style.setProperty('--swatch', v);
          else btn.textContent = styleLabel(r.key, v);
          btn.classList.toggle('on', (a[r.key] ?? '') === v);
          const conflict = conflictLabel(Avatar.editorConflict(a, r.key, v));
          btn.title = conflict || (isColor ? v : btn.textContent);
          if (conflict) btn.setAttribute('aria-disabled', 'true');
          btn.addEventListener('click', () => {
            if (conflict) return;
            draftLook = Avatar.fitToOptions({ ...draftLook, [r.key]: v });
            paintLook();
          });
          opts.appendChild(btn);
        }
        row.append(label, opts);
        group.appendChild(row);
      }
      return group;
    }),
  );
}

document.getElementById('f-random').addEventListener('click', () => {
  draftLook = Avatar.randomAppearance();
  paintLook();
});

// Nome sugerido para um agente novo: um primeiro nome que ainda não está em uso.
const SUGGESTED_NAMES = [
  'Ana', 'Bruno', 'Carla', 'Davi', 'Elisa', 'Felipe', 'Gabriela', 'Heitor', 'Isabela', 'João',
  'Larissa', 'Marcelo', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sofia', 'Tiago', 'Valentina',
  'Vinícius', 'Beatriz', 'Caio', 'Diana', 'Eduardo', 'Fernanda', 'Gustavo', 'Helena', 'Igor',
  'Júlia', 'Lucas', 'Mariana', 'Nicolas', 'Olívia', 'Pedro', 'Renata', 'Samuel', 'Talita',
  'Ulisses', 'Vitória', 'Yasmin',
];

// `current` sai do sorteio, para o botão sempre trocar o nome.
function suggestName(current = '') {
  const used = new Set([...agents.values()].map((a) => a.def.name.toLowerCase()));
  used.add(current.trim().toLowerCase());
  const free = SUGGESTED_NAMES.filter((n) => !used.has(n.toLowerCase()));
  const pool = free.length ? free : SUGGESTED_NAMES;
  return pool[Math.floor(Math.random() * pool.length)];
}

document.getElementById('f-random-name').addEventListener('click', () => {
  fName.value = suggestName(fName.value);
  fName.focus();
  fName.select();
});

function openForm(id = null, presetCwd = null) {
  editingMe = false;
  form.classList.remove('me-mode');
  editingId = id;
  const def = id ? agents.get(id).def : null;

  fTitle.textContent = t(def ? 'form.editTitle' : 'form.newTitle');
  fSave.textContent = t(def ? 'form.save' : 'form.create');
  fName.value = def?.name || suggestName();
  fInstr.value = def?.instructions || '';
  fCommand.value = def?.command || '';
  fRole.value = def ? def.role || '' : 'engineer';
  fProfession.value = def && !def.role ? def.profession || '' : '';
  paintRole();
  showFormProvider(def ? def.provider : settings.defaultProvider);
  formCwd = def?.cwd || presetCwd || lastCwd || defaultCwd;
  draftLook = def ? { ...def.appearance } : Avatar.randomAppearance();
  paintLook();
  fCwd.textContent = tildify(formCwd || '');
  fCwd.title = formCwd || '';
  fPick.hidden = !!def; // a pasta é fixa depois de criado (a conversa fica ligada a ela)
  fIsolated.checked = def ? !!def.isolated : !!settings.worktreeDefault;
  paintIsolation(def);
  fRules.value = (def?.toolRules || []).join('\n');
  agentRulesImport.reset(formCwd);
  paintAgentRulesHint();
  fDelete.hidden = !def;
  fHint.textContent = def ? t('form.editHint') : '';
  paintCard();
  showAgentTab('identity');

  openPage(modal);
  fName.focus();
  if (!def) fName.select(); // dá para digitar outro nome por cima
}

// ---------- Eu (a pessoa que usa o app) ----------

let me = { name: '', appearance: null };
let meAvatarSrc = '';

const meName = () => me.name || t('me.defaultName');

function renderMe() {
  try {
    meAvatarSrc = Avatar.bustCanvas(me.appearance, 2).toDataURL();
    document.getElementById('me-avatar').src = meAvatarSrc;
  } catch (err) {
    console.warn('falha ao desenhar avatar', err);
  }
  document.getElementById('me-name').textContent = meName();
}

// Na primeira vez ainda não há aparência: sorteia uma e já guarda.
async function loadMe() {
  me = await window.api.getMe();
  if (me.appearance) me.appearance = Avatar.normalizeAppearance(me.appearance);
  else me = await window.api.updateMe({ name: me.name, appearance: Avatar.randomAppearance() });
  renderMe();
}

function openMeForm() {
  editingMe = true;
  editingId = null;
  form.classList.add('me-mode');
  fTitle.textContent = t('me.editTitle');
  fSave.textContent = t('form.save');
  fName.value = me.name;
  draftLook = { ...me.appearance };
  paintLook();
  paintCard();
  showAgentTab('identity');
  openPage(modal);
  fName.focus();
  fName.select();
}

document.getElementById('me-row').addEventListener('click', openMeForm);

function closeForm() {
  modal.classList.add('hidden');
  editingId = null;
  editingMe = false;
  form.classList.remove('me-mode');
  agents.get(activeId)?.term?.focus();
}

// O worktree só existe dentro de um repositório git.
async function paintIsolation(def = null) {
  const cwd = formCwd;
  fIsolatedHint.textContent = '';
  const info = cwd ? await window.api.gitInfo(cwd) : null;
  if (cwd !== formCwd) return; // a pasta mudou enquanto consultava
  const repo = !!info?.root;
  if (!repo && !def) fIsolated.checked = false; // agente novo fora de um repo: o padrão não vale
  fIsolated.disabled = !repo && !fIsolated.checked;
  if (!repo) fIsolatedHint.textContent = t('form.isolatedNotRepo');
  else if (def?.worktree) fIsolatedHint.textContent = t('form.isolatedBranch', { branch: def.worktree.branch, base: def.worktree.base });
  else fIsolatedHint.textContent = t('form.isolatedHint', { branch: info.branch || 'HEAD' });
}

fPick.addEventListener('click', async () => {
  const picked = await window.api.pickFolder(formCwd);
  if (!picked) return;
  formCwd = picked;
  fCwd.textContent = tildify(picked);
  fCwd.title = picked;
  fIsolated.checked = !!settings.worktreeDefault;
  paintIsolation();
  agentRulesImport.reset(picked);
  paintAgentRulesHint();
  if (!fName.value.trim()) fName.value = basename(picked);
});

// Os bloqueios do agente somam com os do escritório; a dica mostra quantos vêm de lá.
function paintAgentRulesHint() {
  const count = (formCwd && officeOf(formCwd).toolRules?.length) || 0;
  fRulesHint.textContent = count ? t('form.rulesHintOffice', { count }) : t('form.rulesHint');
}

// Pergunta se os agentes que já estão trabalhando na pasta devem reiniciar para pegar
// os bloqueios novos.
function offerRestart(ids) {
  const names = (ids || []).map((id) => agents.get(id)?.def.name).filter(Boolean);
  if (names.length && confirm(t('officeForm.mcpRestart', { names: names.join(', ') }))) ids.forEach((id) => restart(id));
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = fName.value.trim();
  const instructions = fInstr.value;
  const role = fRole.value;
  const profession = role ? '' : fProfession.value.trim();
  const provider = fProvider.value;
  const model = provider === 'custom' ? fModelText.value.trim() : fModel.value;
  const effort = fEffort.value;
  if (!name) return;
  const removeFromProject = editingMe ? [] : agentRulesImport.imported();
  if (removeFromProject.length && !confirm(t('form.rulesImportConfirm', { count: removeFromProject.length }))) return;

  if (editingMe) {
    me = await window.api.updateMe({ name, appearance: draftLook });
    me.appearance = Avatar.normalizeAppearance(me.appearance);
    renderMe();
    ExtensionHost.agentsChanged(); // your name is a column on the board
    closeForm();
  } else if (editingId) {
    const id = editingId;
    const { agent: def, needsRestart, worktreeError, affected, projectError } = await window.api.updateAgent(id, {
      name,
      role,
      profession,
      instructions,
      provider,
      model,
      effort,
      appearance: draftLook,
      isolated: fIsolated.checked,
      command: fCommand.value,
      toolRules: fRules.value,
      removeFromProject,
    });
    const agent = agents.get(id);
    def.appearance = Avatar.normalizeAppearance(def.appearance);
    agent.def = def;
    renderItem(agent);
    if (id === activeId) updateAway();
    closeForm();
    if (worktreeError) alert(t(`form.worktreeError.${worktreeError}`));
    if (projectError) alert(t('officeForm.rulesProjectError'));
    if (needsRestart) restart(id);
    offerRestart(affected);
  } else {
    if (!formCwd) return;
    lastCwd = formCwd;
    const def = await window.api.createAgent({
      name,
      cwd: formCwd,
      role,
      profession,
      instructions,
      provider,
      model,
      effort,
      appearance: draftLook,
      isolated: fIsolated.checked,
      command: fCommand.value,
      toolRules: fRules.value,
      removeFromProject,
    });
    if (def.projectError) alert(t('officeForm.rulesProjectError'));
    if (def.worktreeError) alert(t(`form.worktreeError.${def.worktreeError}`));
    addAgent(def);
    layoutSidebar();
    closeForm();
    await activate(def.id);
    startWork(def.id); // agente recém-contratado já começa trabalhando
    offerRestart(def.affected);
  }
});

fDelete.addEventListener('click', async () => {
  const id = editingId;
  if (await confirmDelete(id)) closeForm();
});

document.getElementById('f-cancel').addEventListener('click', closeForm);
modal.addEventListener('mousedown', (ev) => {
  if (ev.target === modal) closeForm();
});

// Situação de um PR em palavras (checks, rascunho, revisão), usada no painel do escritório.
const PR_REVIEWS = new Set(['approved', 'changes_requested', 'review_required']);

function prStatus(pr) {
  return [t(`rail.checks.${pr.checks}`), pr.draft && t('rail.draft'), PR_REVIEWS.has(pr.review) && t(`rail.review.${pr.review}`)]
    .filter(Boolean)
    .join(' · ');
}

// ---------- Mudanças do agente: diff, commit, push, PR e merge ----------

const changesModal = document.getElementById('changes-modal');
const changesTitle = document.getElementById('changes-title');
const changesBranch = document.getElementById('changes-branch');
const changesFiles = document.getElementById('changes-files');
const changesDiff = document.getElementById('changes-diff');
const changesStatus = document.getElementById('changes-status');
const changesMessage = document.getElementById('changes-message');
const changesMerge = document.getElementById('changes-merge');
const changesRepo = document.getElementById('changes-repo');
const changesButtons = ['changes-commit', 'changes-push', 'changes-pr', 'changes-merge'].map((x) => document.getElementById(x));
let changesFor = null;
let changesData = null;
let changesRoot = null; // repo escolhido no seletor (escritório com vários repos)

const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C', untracked: 'U', conflict: '!' };

function setChangesStatus(text, error = false) {
  changesStatus.textContent = text;
  changesStatus.classList.toggle('error', error);
}

// Pinta o diff linha a linha. Cada arquivo ganha uma âncora para a lista da esquerda.
function paintDiff(diff) {
  const frag = document.createDocumentFragment();
  for (const line of diff.split('\n')) {
    const span = document.createElement('span');
    if (line.startsWith('diff --git')) {
      span.className = 'file-head';
      span.dataset.file = line.replace(/^diff --git a\/.* b\//, '');
    } else if (line.startsWith('+++') || line.startsWith('---') || /^(index|new file|deleted file|similarity|rename|Binary)/.test(line)) {
      span.className = 'meta';
    } else if (line.startsWith('@@')) span.className = 'hunk';
    else if (line.startsWith('+')) span.className = 'add';
    else if (line.startsWith('-')) span.className = 'del';
    span.textContent = line + '\n';
    frag.append(span);
  }
  changesDiff.replaceChildren(frag);
  changesDiff.scrollTop = 0;
}

// Um item por repo em que o agente mexeu, com quantos arquivos dele ainda estão mudados.
function renderChangesRepos(c) {
  const repos = c?.repos || [];
  changesRepo.hidden = repos.length < 2 && !c?.own;
  changesRepo.replaceChildren(
    ...repos.map((r) => {
      const opt = document.createElement('option');
      opt.value = r.root;
      opt.textContent = t('changes.repoOption', { name: r.label, count: r.count });
      opt.title = r.root;
      return opt;
    }),
  );
  if (c?.selected) changesRepo.value = c.selected;
  changesRepo.title = c?.selected || t('changes.repoPick');
}

function renderChanges() {
  const c = changesData;
  const agent = agents.get(changesFor);
  changesTitle.textContent = t('changes.title', { name: agent?.def.name || '' });
  renderChangesRepos(c);
  if (!c || c.error) {
    changesBranch.textContent = '';
    changesFiles.replaceChildren();
    changesDiff.textContent = '';
    setChangesStatus(t(`changes.error.${c?.error || 'failed'}`), true);
    changesButtons.forEach((b) => (b.disabled = true));
    return;
  }
  changesBranch.textContent = c.base ? `${c.branch} → ${c.base}` : c.branch || '';
  const items = [];
  for (const f of c.files) {
    const li = document.createElement('li');
    li.title = f.from ? `${f.from} → ${f.path}` : f.path;
    const st = document.createElement('span');
    st.className = `st ${f.status}`;
    st.textContent = STATUS_LETTER[f.status] || '?';
    const name = document.createElement('span');
    name.className = 'file';
    name.textContent = f.path;
    li.append(st, name);
    li.addEventListener('click', () => {
      const head = [...changesDiff.querySelectorAll('.file-head')].find((x) => x.dataset.file === f.path);
      if (head) changesDiff.scrollTop = head.offsetTop - changesDiff.offsetTop;
    });
    items.push(li);
  }
  if (c.commits.length) {
    const label = document.createElement('li');
    label.className = 'group-label';
    label.textContent = t('changes.commits', { count: c.commits.length });
    items.push(label);
    for (const commit of c.commits) {
      const li = document.createElement('li');
      li.className = 'commit';
      li.textContent = `${commit.hash} ${commit.subject}`;
      items.push(li);
    }
  }
  // Os checkpoints são da pasta do agente; não valem para os outros repos.
  if (!c.own) items.push(...checkpointItems());
  changesFiles.replaceChildren(...items);
  paintDiff(c.diff || '');
  if (!c.files.length) changesDiff.textContent = t('changes.none');

  const [commit, push, pr] = changesButtons;
  commit.disabled = !c.dirty;
  push.disabled = !c.branch || (c.unpushed === 0 && !c.dirty && c.upstream !== null);
  pr.disabled = !c.branch;
  changesMerge.hidden = !c.isolated;
  changesMerge.textContent = t('changes.merge', { base: c.base || '' });
  changesMerge.disabled = !c.isolated || c.dirty || !c.commits.length;
  commit.textContent = t(c.own ? 'changes.commitOwn' : 'changes.commit');
  let status = [c.own ? t('changes.ownOnly') : '', c.truncated ? t('changes.truncated') : ''].filter(Boolean).join(' ');
  if (c.unpushed > 0) status = [status, t('changes.unpushed', { count: c.unpushed })].filter(Boolean).join(' ');
  setChangesStatus(status);
}

let changesCheckpoints = [];

async function loadChanges() {
  const id = changesFor;
  setChangesStatus(t('changes.loading'));
  const [data, cps] = await Promise.all([window.api.getChanges(id, changesRoot), window.api.listCheckpoints(id)]);
  if (changesFor !== id) return;
  changesData = data;
  changesRoot = data?.selected || null;
  changesCheckpoints = cps || [];
  renderChanges();
}

// Lista de checkpoints (um por pedido), do mais novo ao mais velho, cada um com "voltar".
function checkpointItems() {
  if (!changesCheckpoints.length) return [];
  const label = document.createElement('li');
  label.className = 'group-label';
  label.textContent = t('checkpoints.title', { count: changesCheckpoints.length });
  label.title = t('checkpoints.hint');
  return [
    label,
    ...changesCheckpoints.map((cp) => {
      const li = document.createElement('li');
      li.className = 'checkpoint';
      const when = document.createElement('span');
      when.className = 'cp-when';
      when.textContent = whenLabel(cp.at);
      const text = document.createElement('span');
      text.className = 'file';
      text.textContent = cp.label;
      li.title = cp.label;
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'cp-restore';
      back.textContent = '↺';
      back.title = t('checkpoints.restore');
      back.addEventListener('click', (ev) => {
        ev.stopPropagation();
        restoreCheckpoint(cp);
      });
      li.append(when, text, back);
      return li;
    }),
  ];
}

async function restoreCheckpoint(cp) {
  const id = changesFor;
  const agent = agents.get(id);
  const shared = !agent?.def.isolated && [...agents.values()].some((a) => a.def.id !== id && a.def.cwd === agent?.def.cwd);
  const warn = [t('checkpoints.confirm', { label: cp.label, when: whenLabel(cp.at) })];
  if (agent?.running) warn.push(t('checkpoints.confirmRunning', { name: agent.def.name }));
  if (shared) warn.push(t('checkpoints.confirmShared'));
  if (!confirm(warn.join('\n\n'))) return;
  setChangesStatus(t('checkpoints.restoring'));
  const result = await window.api.restoreCheckpoint(id, cp.id);
  if (changesFor !== id) return;
  await loadChanges();
  if (result.error) setChangesStatus(t(`changes.error.${result.error}`) + (result.detail ? ` (${result.detail})` : ''), true);
  else setChangesStatus(t('checkpoints.restored'));
}

function openChanges(id) {
  if (!agents.has(id)) return;
  changesFor = id;
  changesData = null;
  changesRoot = null;
  changesMessage.value = '';
  changesFiles.replaceChildren();
  changesDiff.textContent = '';
  changesModal.classList.remove('hidden');
  loadChanges();
}

function closeChanges() {
  changesModal.classList.add('hidden');
  changesFor = null;
  agents.get(activeId)?.term?.focus();
}

async function runChanges(action, arg, okKey) {
  const id = changesFor;
  changesButtons.forEach((b) => (b.disabled = true));
  setChangesStatus(t(`changes.running.${action}`));
  const result = await window.api.runChanges(id, action, arg, changesRoot);
  if (changesFor !== id) return;
  await loadChanges();
  if (result.error) {
    setChangesStatus(t(`changes.error.${result.error}`) + (result.detail ? ` (${result.detail.split('\n').slice(-2).join(' ')})` : ''), true);
  } else {
    setChangesStatus(t(okKey, { url: result.url || '' }));
    if (result.url) window.api.openExternal(result.url);
  }
  return result;
}

document.getElementById('changes-commit').addEventListener('click', async () => {
  const msg = changesMessage.value.trim();
  if (!msg) {
    setChangesStatus(t('changes.error.emptyMessage'), true);
    changesMessage.focus();
    return;
  }
  const result = await runChanges('commit', msg, 'changes.done.commit');
  if (!result?.error) changesMessage.value = '';
});
document.getElementById('changes-push').addEventListener('click', () => runChanges('push', null, 'changes.done.push'));
document.getElementById('changes-pr').addEventListener('click', () => runChanges('pr', null, 'changes.done.pr'));
changesMerge.addEventListener('click', () => {
  if (!confirm(t('changes.mergeConfirm', { branch: changesData?.branch, base: changesData?.base }))) return;
  runChanges('merge', null, 'changes.done.merge');
});
document.getElementById('changes-refresh').addEventListener('click', loadChanges);
changesRepo.addEventListener('change', () => {
  changesRoot = changesRepo.value || null;
  changesMessage.value = '';
  loadChanges();
});
document.getElementById('changes-close').addEventListener('click', closeChanges);
changesMessage.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') document.getElementById('changes-commit').click();
});
changesModal.addEventListener('mousedown', (ev) => {
  if (ev.target === changesModal) closeChanges();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !changesModal.classList.contains('hidden')) closeChanges();
});

// ---------- Formulário do escritório ----------

const officeModal = document.getElementById('office-modal');
const officeForm = document.getElementById('office-form');
const oName = document.getElementById('o-name');
const oDesc = document.getElementById('o-description');
const oCwd = document.getElementById('o-cwd');
const oSetup = document.getElementById('o-setup');
const oRun = document.getElementById('o-run');
const oMcp = document.getElementById('o-mcp');
const oHoursOn = document.getElementById('o-hours-on');
const oHoursBox = document.getElementById('o-hours');
const oHoursStart = document.getElementById('o-hours-start');
const oHoursEnd = document.getElementById('o-hours-end');
const oHoursDays = document.getElementById('o-hours-days');
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // segunda a domingo
let draftDays = new Set();

// Expediente: um botão por dia da semana, com o nome curto no idioma do app.
function renderHoursDays() {
  const ref = new Date(2024, 0, 7); // um domingo
  oHoursDays.replaceChildren(
    ...WEEK_ORDER.map((d) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hours-day';
      const day = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + d);
      b.textContent = day.toLocaleDateString(i18n.locale, { weekday: 'short' }).replace('.', '');
      b.setAttribute('aria-pressed', String(draftDays.has(d)));
      b.addEventListener('click', () => {
        if (draftDays.has(d)) draftDays.delete(d);
        else draftDays.add(d);
        b.setAttribute('aria-pressed', String(draftDays.has(d)));
      });
      return b;
    }),
  );
}

oHoursOn.addEventListener('change', () => {
  oHoursBox.hidden = !oHoursOn.checked;
});

function formHours() {
  const hours = { on: oHoursOn.checked, start: oHoursStart.value, end: oHoursEnd.value, days: [...draftDays] };
  const valid = hours.start && hours.end && hours.end > hours.start && hours.days.length;
  if (!valid) return hours.on ? { invalid: true } : null;
  return hours;
}
let draftMcp = {}; // servidor -> ids com acesso (só os restritos)
const oRules = document.getElementById('o-rules');
let editingOffice = null;
let draftRoom = {}; // { wall, floor, sofa }: índice na paleta do mapa, ausente = automático

// Index of an office's automatic room theme: the order of the offices with people (the office map
// gives the rooms their themes in the same order).
function roomIndex(cwd) {
  const list = [...groupedAgents()].filter(([, agentsHere]) => agentsHere.length).map(([key]) => key);
  const i = list.indexOf(cwd);
  return i < 0 ? list.length : i;
}

// Visual do escritório no mapa: uma fileira de amostras por parte da sala, com uma prévia.
function renderLook() {
  const { walls, floors, sofas } = OfficeRoom.palette;
  const parts = [
    ['wall', walls.map((w) => `linear-gradient(${w.wall} 55%, ${w.trim} 55%)`)],
    ['floor', floors.map((f) => `repeating-linear-gradient(${f.style === 'tile' ? '45deg' : '0deg'}, ${f.fa} 0 5px, ${f.fb} 5px 10px)`)],
    ['sofa', sofas],
  ];
  for (const [part, colors] of parts) {
    const box = document.getElementById(`o-look-${part}`);
    const pick = (value) => {
      if (value === null) delete draftRoom[part];
      else draftRoom[part] = value;
      renderLook();
    };
    const swatch = (value, bg) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = value === null ? 'look-swatch auto' : 'look-swatch';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String((draftRoom[part] ?? null) === value));
      if (value === null) {
        b.textContent = 'A';
        b.title = t('officeForm.lookAuto');
      } else b.style.background = bg;
      b.setAttribute('aria-label', value === null ? t('officeForm.lookAuto') : `${t(`officeForm.look${part[0].toUpperCase()}${part.slice(1)}`)} ${value + 1}`);
      b.addEventListener('click', () => pick(value));
      return b;
    };
    box.replaceChildren(swatch(null), ...colors.map((bg, i) => swatch(i, bg)));
  }
  if (editingOffice) OfficeRoom.preview(document.getElementById('o-look-preview'), editingOffice, roomIndex(editingOffice), draftRoom);
}

// ---------- Office icon ----------
// An image file or a site's favicon (main.js gets it). Kept as a small PNG, so any format works
// and nothing is read from the disk or the network again.
const ICON_PX = 96;
const oIconUrl = document.getElementById('o-icon-url');
const oIconFile = document.getElementById('o-icon-file');
const oIconFetch = document.getElementById('o-icon-fetch');
const oIconClear = document.getElementById('o-icon-clear');
const oIconStatus = document.getElementById('o-icon-status');
let draftIcon = null; // { data, url } or null (the initials)
let iconJob = 0; // only the last pick counts

function paintIconEditor(status = '', failed = false) {
  paintMark(document.getElementById('o-icon-preview'), oName.value.trim() || basename(editingOffice || ''), draftIcon?.data);
  oIconClear.hidden = !draftIcon;
  oIconStatus.textContent = status || t('officeForm.iconHint');
  oIconStatus.classList.toggle('failed', failed);
}

// A black (or white) drawing on a transparent background would vanish in a dark (or light) theme:
// the color to put behind it, or null when the icon does not need one.
function iconPlate(px) {
  let light = 0;
  let alpha = 0;
  for (let i = 0; i < px.length; i += 4) {
    alpha += px[i + 3];
    light += px[i + 3] * (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
  }
  const full = (px.length / 4) * 255;
  if (!alpha || alpha > full * 0.95) return null; // nothing drawn, or it has its own background
  const mean = light / alpha / 255;
  return mean < 0.25 ? '#ffffff' : mean > 0.92 ? '#24262d' : null;
}

async function iconToPng(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  // An SVG without a size of its own has none here: it fills the square.
  const w = img.naturalWidth || ICON_PX;
  const h = img.naturalHeight || ICON_PX;
  const canvas = Object.assign(document.createElement('canvas'), { width: ICON_PX, height: ICON_PX });
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  const draw = (size) => {
    const scale = size / Math.max(w, h);
    g.drawImage(img, (ICON_PX - w * scale) / 2, (ICON_PX - h * scale) / 2, w * scale, h * scale);
  };
  draw(ICON_PX);
  const plate = iconPlate(g.getImageData(0, 0, ICON_PX, ICON_PX).data);
  if (plate) {
    g.clearRect(0, 0, ICON_PX, ICON_PX);
    g.fillStyle = plate;
    g.beginPath();
    g.roundRect(0, 0, ICON_PX, ICON_PX, ICON_PX * 0.22);
    g.fill();
    draw(ICON_PX * 0.76);
  }
  return canvas.toDataURL('image/png');
}

// load() -> { src, url } or { error }. Resolves to true when the icon is in the form.
async function pickIcon(load) {
  const job = ++iconJob;
  oIconFetch.disabled = true;
  paintIconEditor(t('officeForm.iconLoading'));
  let next = null;
  let error = null;
  try {
    const res = await load();
    if (res.error) error = res.error;
    else next = { data: await iconToPng(res.src), url: res.url };
  } catch {
    error = 'badImage';
  }
  if (job !== iconJob) return false; // the form closed or another icon was picked meanwhile
  oIconFetch.disabled = false;
  if (next) {
    draftIcon = next;
    oIconUrl.value = next.url;
  }
  paintIconEditor(error ? t(`officeForm.iconError.${error}`) : '', !!error);
  return !error;
}

const pickSiteIcon = () =>
  pickIcon(async () => {
    const res = await window.api.siteIcon(oIconUrl.value);
    return res.error ? res : { src: res.icon, url: oIconUrl.value.trim() };
  });

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

oIconFetch.addEventListener('click', pickSiteIcon);
oIconUrl.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault(); // gets the icon instead of saving the form
  if (!oIconFetch.disabled) pickSiteIcon();
});
document.getElementById('o-icon-pick').addEventListener('click', () => oIconFile.click());
oIconFile.addEventListener('change', () => {
  const file = oIconFile.files[0];
  oIconFile.value = ''; // the same file can be picked again
  if (file) pickIcon(async () => ({ src: await readAsDataUrl(file), url: '' }));
});
function setDraftIcon(icon) {
  iconJob++;
  draftIcon = icon;
  oIconUrl.value = icon?.url || '';
  oIconFetch.disabled = false;
  paintIconEditor();
}
oIconClear.addEventListener('click', () => setDraftIcon(null));
oName.addEventListener('input', () => !draftIcon && paintIconEditor(oIconStatus.textContent, oIconStatus.classList.contains('failed')));

function openOfficeForm(cwd) {
  editingOffice = cwd;
  const office = officeOf(cwd);
  oName.value = office.name;
  oDesc.value = office.description;
  setDraftIcon(office.icon || null);
  oCwd.textContent = tildify(cwd);
  oCwd.title = cwd;
  oSetup.value = office.setupScript || '';
  oRun.value = office.runScript || '';
  const hours = office.hours;
  oHoursOn.checked = !!hours?.on;
  oHoursBox.hidden = !oHoursOn.checked;
  oHoursStart.value = hours?.start || '09:00';
  oHoursEnd.value = hours?.end || '18:00';
  draftDays = new Set(hours?.days || [1, 2, 3, 4, 5]);
  renderHoursDays();
  draftRoom = { ...(office.look || {}) };
  renderLook();
  draftMcp = JSON.parse(JSON.stringify(office.mcpAccess || {}));
  loadMcpServers(cwd);
  oRules.value = (office.toolRules || []).join('\n');
  officeRulesImport.reset(cwd);
  openPage(officeModal);
  oName.focus();
  oName.select();
}

// Servidores MCP que as sessões desta pasta enxergam, cada um liberado para todos ou só
// para os agentes marcados.
async function loadMcpServers(cwd) {
  oMcp.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: t('officeForm.mcpLoading') }));
  const servers = await window.api.mcpServers(cwd);
  if (editingOffice !== cwd) return;
  // Servidor restrito que saiu da configuração continua na lista, para dar para liberar.
  for (const name of Object.keys(draftMcp)) if (!servers.some((x) => x.name === name)) servers.push({ name, scope: 'gone' });
  renderMcpServers(cwd, servers);
}

function renderMcpServers(cwd, servers) {
  if (!servers.length) {
    oMcp.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: t('officeForm.mcpNone') }));
    return;
  }
  const team = [...agents.values()].filter((a) => a.def.cwd === cwd);
  oMcp.replaceChildren(
    ...servers.map(({ name, scope }) => {
      const row = document.createElement('div');
      row.className = 'mcp-row';
      const head = document.createElement('div');
      head.className = 'mcp-head';
      const label = document.createElement('span');
      label.className = 'mcp-name';
      label.textContent = name;
      const where = document.createElement('span');
      where.className = 'mcp-scope';
      where.textContent = t(`officeForm.mcpScope.${scope}`);
      const mode = document.createElement('select');
      mode.append(new Option(t('officeForm.mcpAll'), 'all'), new Option(t('officeForm.mcpSome'), 'some'));
      mode.value = draftMcp[name] ? 'some' : 'all';
      head.append(label, where, mode);
      row.append(head);
      if (draftMcp[name]) {
        const who = document.createElement('div');
        who.className = 'mcp-agents';
        if (!team.length) who.textContent = t('officeForm.mcpNoAgents');
        for (const agent of team) {
          const box = document.createElement('label');
          box.className = 'check';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = draftMcp[name].includes(agent.def.id);
          input.addEventListener('change', () => {
            const ids = draftMcp[name].filter((id) => id !== agent.def.id);
            draftMcp[name] = input.checked ? [...ids, agent.def.id] : ids;
          });
          box.append(input, ` ${agent.def.name}`);
          who.append(box);
        }
        row.append(who);
      }
      mode.addEventListener('change', () => {
        if (mode.value === 'all') delete draftMcp[name];
        else draftMcp[name] = [];
        renderMcpServers(cwd, servers);
      });
      return row;
    }),
  );
}

// Regras de deny no .claude/settings.json da pasta valem para todos ali; dá para trazê-las
// para o escritório ou para um agente. Ao salvar, elas saem do arquivo.
function rulesImporter(textarea, button, label) {
  let cwd = null;
  let fromProject = [];
  let imported = [];
  const paint = () => {
    const missing = fromProject.filter((r) => !imported.includes(r));
    button.hidden = !missing.length;
    button.textContent = t(label, { count: missing.length });
  };
  button.addEventListener('click', () => {
    const lines = textarea.value.split('\n').map((r) => r.trim()).filter(Boolean);
    for (const rule of fromProject) if (!lines.includes(rule)) lines.push(rule);
    textarea.value = lines.join('\n');
    imported = [...fromProject];
    paint();
  });
  return {
    async reset(folder) {
      cwd = folder;
      fromProject = [];
      imported = [];
      paint();
      if (!folder) return;
      const rules = await window.api.projectDenyRules(folder);
      if (cwd !== folder) return; // a pasta mudou enquanto lia
      fromProject = rules;
      paint();
    },
    imported: () => [...imported],
  };
}

const officeRulesImport = rulesImporter(oRules, document.getElementById('o-rules-import'), 'officeForm.rulesImport');
const agentRulesImport = rulesImporter(fRules, document.getElementById('f-rules-import'), 'form.rulesImport');

function closeOfficeForm() {
  officeModal.classList.add('hidden');
  editingOffice = null;
  iconJob++; // an icon still loading is dropped
  agents.get(activeId)?.term?.focus();
}

officeForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!editingOffice) return;
  const cwd = editingOffice;
  const hours = formHours();
  if (hours?.invalid) {
    alert(t('officeForm.hoursInvalid'));
    return oHoursStart.focus();
  }
  // An address typed and not used yet: get its icon before saving.
  const typed = oIconUrl.value.trim();
  if (typed && typed !== (draftIcon?.url || '')) {
    if (!(await pickSiteIcon())) return void (editingOffice === cwd && oIconUrl.focus());
  }
  const importedRules = officeRulesImport.imported();
  if (importedRules.length && !confirm(t('officeForm.rulesImportConfirm', { count: importedRules.length }))) return;
  const { office, affected, projectError } = await window.api.updateOffice(cwd, {
    name: oName.value,
    description: oDesc.value,
    setupScript: oSetup.value,
    runScript: oRun.value,
    hours,
    look: draftRoom,
    icon: draftIcon,
    mcpAccess: draftMcp,
    toolRules: oRules.value,
    removeFromProject: importedRules,
  });
  offices[cwd] = office;
  closeOfficeForm();
  layoutSidebar();
  if (typeof ExtensionHost !== 'undefined') ExtensionHost.agentsChanged();
  if (projectError) alert(t('officeForm.rulesProjectError'));
  // Quem está no escritório só pega a mudança ao reiniciar (a conversa continua).
  offerRestart(affected);
});

document.getElementById('o-cancel').addEventListener('click', closeOfficeForm);
officeModal.addEventListener('mousedown', (ev) => {
  if (ev.target === officeModal) closeOfficeForm();
});

// ---------- Ajustes ----------

const settingsModal = document.getElementById('settings-modal');
const settingsForm = document.getElementById('settings-form');
const sCommand = document.getElementById('s-command');
const sCodexCommand = document.getElementById('s-codex-command');
const sCustomCommand = document.getElementById('s-custom-command');
const sProvider = document.getElementById('s-provider');
const sCwd = document.getElementById('s-cwd');
const sModel = document.getElementById('s-model');
const sEffort = document.getElementById('s-effort');
const sFont = document.getElementById('s-font');
const sSize = document.getElementById('s-size');
const sScrollback = document.getElementById('s-scrollback');
const sRestore = document.getElementById('s-restore');
const sIdleLeave = document.getElementById('s-idle-leave');
const sIdleHours = document.getElementById('s-idle-hours');
const sBlink = document.getElementById('s-blink');
const sBadge = document.getElementById('s-badge');
const sBounce = document.getElementById('s-bounce');
const sNotify = document.getElementById('s-notify');
const sLanguage = document.getElementById('s-language');
const sVisibility = document.getElementById('s-visibility');
const sKeepAwake = document.getElementById('s-keep-awake');
const sUpdateCheck = document.getElementById('s-update-check');
const sWorktreeDefault = document.getElementById('s-worktree-default');
const sWorktreeDir = document.getElementById('s-worktree-dir');
const sBranchPrefix = document.getElementById('s-branch-prefix');
const sPrDraft = document.getElementById('s-pr-draft');
const sCheckpoints = document.getElementById('s-checkpoints');
const sCheckpointsKeep = document.getElementById('s-checkpoints-keep');
let draftWorktreeDir = ''; // '' = pasta padrão, dentro dos dados do app
let draftCwd = null; // pasta escolhida no formulário (caminho absoluto ou com ~)

function setSettings(next) {
  settings = next;
  defaultCwd = next.defaultCwdPath;
}

function fillLanguages() {
  sLanguage.replaceChildren(
    ...i18n.languages.map(({ code, name }) => {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = name;
      return opt;
    }),
  );
}

// The theme is not part of the form: a click applies it, in every window.
const sThemes = document.getElementById('s-themes');

const themeName = (id) => (id === Themes.SYSTEM ? t('settings.themeSystem') : Themes.get(id).name);
const themeChoices = () => [Themes.SYSTEM, ...Themes.THEMES.map((th) => th.id)];

function themeSample({ ui, term }) {
  const half = document.createElement('span');
  half.className = 'theme-half';
  half.style.background = ui.bg;
  const side = document.createElement('i');
  side.style.background = ui.sidebar;
  const lines = document.createElement('span');
  for (const [color, width] of [[ui.accent, 45], [ui.text, 85], [term.green, 60], [term.blue, 70]]) {
    const line = document.createElement('b');
    line.style.background = color;
    line.style.width = `${width}%`;
    lines.append(line);
  }
  half.append(side, lines);
  return half;
}

function paintThemes() {
  if (!sThemes.childElementCount) return;
  for (const card of sThemes.children) {
    const on = card.dataset.theme === AppTheme.choice();
    card.setAttribute('aria-checked', String(on));
    card.tabIndex = on ? 0 : -1;
  }
}

function fillThemes() {
  sThemes.replaceChildren(
    ...themeChoices().map((id) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'theme-card';
      card.dataset.theme = id;
      card.setAttribute('role', 'radio');
      const sample = document.createElement('span');
      sample.className = 'theme-sample';
      sample.append(...(id === Themes.SYSTEM ? ['light', 'dark'] : [id]).map((x) => themeSample(Themes.get(x))));
      const name = document.createElement('span');
      name.className = 'theme-name';
      name.textContent = themeName(id);
      card.append(sample, name);
      return card;
    }),
  );
  paintThemes();
}

sThemes.addEventListener('click', (ev) => {
  const id = ev.target.closest('.theme-card')?.dataset.theme;
  if (id) AppTheme.choose(id);
});
sThemes.addEventListener('keydown', (ev) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
  if (!step) return;
  ev.preventDefault();
  const cards = [...sThemes.children];
  const next = cards[(cards.indexOf(document.activeElement) + step + cards.length) % cards.length];
  next.focus();
  AppTheme.choose(next.dataset.theme);
});

function fillSettingsForm(s) {
  fillLanguages();
  fillThemes();
  sLanguage.value = s.language;
  sCommand.value = s.agentCommand;
  sCodexCommand.value = s.codexCommand;
  sCustomCommand.value = s.customCommand;
  sProvider.value = s.defaultProvider;
  sVisibility.value = s.agentVisibility;
  sRestore.value = s.restoreSessions || 'all';
  sIdleLeave.checked = s.idleLeave;
  sIdleHours.value = s.idleLeaveHours;
  sIdleHours.disabled = !s.idleLeave;
  draftCwd = s.defaultCwd;
  sCwd.textContent = s.defaultCwd.startsWith('~') ? s.defaultCwd : tildify(s.defaultCwd);
  sCwd.title = s.defaultCwdPath || s.defaultCwd;
  sModel.value = s.defaultModel;
  sEffort.value = s.defaultEffort;
  sFont.value = s.fontFamily;
  sSize.value = s.fontSize;
  sScrollback.value = s.scrollback;
  sBlink.checked = s.cursorBlink;
  sBadge.checked = s.dockBadge;
  sBounce.checked = s.dockBounce;
  sNotify.checked = s.notifications;
  sKeepAwake.checked = s.keepAwake;
  sUpdateCheck.checked = s.updateCheck;
  sWorktreeDefault.checked = s.worktreeDefault;
  paintWorktreeDir(s.worktreeDir);
  sBranchPrefix.value = s.branchPrefix;
  sPrDraft.checked = s.prDraft;
  sCheckpoints.checked = s.checkpoints;
  sCheckpointsKeep.value = s.checkpointsKeep;
  sCheckpointsKeep.disabled = !s.checkpoints;
}

function showSettingsTab(name) {
  for (const b of settingsForm.querySelectorAll('.settings-tabs button')) b.classList.toggle('on', b.dataset.tab === name);
  for (const p of settingsForm.querySelectorAll('.settings-pane')) p.classList.toggle('hidden', p.dataset.pane !== name);
  settingsForm.querySelector('.page-body').scrollTop = 0;
}

function openSettings() {
  closeMenu();
  fillSettingsForm(settings);
  showSettingsTab('general');
  openPage(settingsModal);
  sLanguage.focus();
}

function closeSettings() {
  settingsModal.classList.add('hidden');
  agents.get(activeId)?.term?.focus();
}

settingsForm.querySelector('.settings-tabs').addEventListener('click', (ev) => {
  const tab = ev.target.closest('button')?.dataset.tab;
  if (tab) showSettingsTab(tab);
});

document.getElementById('s-pick').addEventListener('click', async () => {
  const dir = await window.api.pickFolder(sCwd.title);
  if (!dir) return;
  draftCwd = dir;
  sCwd.textContent = tildify(dir);
  sCwd.title = dir;
});

settingsForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  setSettings(
    await window.api.saveSettings({
      language: sLanguage.value,
      agentCommand: sCommand.value,
      codexCommand: sCodexCommand.value,
      customCommand: sCustomCommand.value,
      defaultProvider: sProvider.value,
      agentVisibility: sVisibility.value,
      restoreSessions: sRestore.value,
      idleLeave: sIdleLeave.checked,
      idleLeaveHours: sIdleHours.value,
      defaultCwd: draftCwd,
      defaultModel: sModel.value,
      defaultEffort: sEffort.value,
      fontFamily: sFont.value,
      fontSize: sSize.value,
      scrollback: sScrollback.value,
      cursorBlink: sBlink.checked,
      dockBadge: sBadge.checked,
      dockBounce: sBounce.checked,
      notifications: sNotify.checked,
      keepAwake: sKeepAwake.checked,
      updateCheck: sUpdateCheck.checked,
      worktreeDefault: sWorktreeDefault.checked,
      worktreeDir: draftWorktreeDir,
      branchPrefix: sBranchPrefix.value,
      prDraft: sPrDraft.checked,
      checkpoints: sCheckpoints.checked,
      checkpointsKeep: sCheckpointsKeep.value,
    }),
  );
  applyTerminalSettings();
  closeSettings();
});

// ---------- Ajustes: Git ----------

function paintWorktreeDir(dir) {
  draftWorktreeDir = dir || '';
  sWorktreeDir.textContent = dir ? tildify(dir) : t('settings.worktreeDirDefault');
  sWorktreeDir.title = dir || '';
  document.getElementById('s-worktree-reset').hidden = !dir;
}

document.getElementById('s-worktree-pick').addEventListener('click', async () => {
  const dir = await window.api.pickFolder(draftWorktreeDir || defaultCwd);
  if (dir) paintWorktreeDir(dir);
});
document.getElementById('s-worktree-reset').addEventListener('click', () => paintWorktreeDir(''));
sIdleLeave.addEventListener('change', () => (sIdleHours.disabled = !sIdleLeave.checked));
sCheckpoints.addEventListener('change', () => (sCheckpointsKeep.disabled = !sCheckpoints.checked));

// Só preenche o formulário com os padrões; vale quando você salvar.
document.getElementById('s-reset').addEventListener('click', () => fillSettingsForm(settings.defaults));
document.getElementById('s-reveal').addEventListener('click', () => window.api.revealSettings());
document.getElementById('s-cancel').addEventListener('click', closeSettings);
document.getElementById('open-settings').addEventListener('click', openSettings);
settingsModal.addEventListener('mousedown', (ev) => {
  if (ev.target === settingsModal) closeSettings();
});

// ---------- Voltar / avançar entre agentes ----------

const NAV_KEPT = 50;
const navBack = document.getElementById('nav-back');
const navForward = document.getElementById('nav-forward');
let navHistory = []; // ids na ordem em que foram abertos
let navPos = -1;
let navigating = false; // abrindo pelo voltar/avançar: não mexe no histórico

function pushNav(id) {
  if (!navigating && navHistory[navPos] !== id) {
    navHistory = [...navHistory.slice(0, navPos + 1), id].slice(-NAV_KEPT);
    navPos = navHistory.length - 1;
  }
  paintNav();
}

// Próxima posição válida na direção `step` (pula agentes demitidos).
function navTarget(step) {
  let p = navPos + step;
  while (p >= 0 && p < navHistory.length && (!agents.has(navHistory[p]) || navHistory[p] === activeId)) p += step;
  return p >= 0 && p < navHistory.length ? p : -1;
}

function paintNav() {
  navBack.disabled = navTarget(-1) < 0;
  navForward.disabled = navTarget(1) < 0;
}

function navGo(step) {
  const p = navTarget(step);
  if (p < 0) return;
  navPos = p;
  navigating = true;
  activate(navHistory[p]); // a parte que mexe no histórico roda antes do primeiro await
  navigating = false;
}

navBack.addEventListener('click', () => navGo(-1));
navForward.addEventListener('click', () => navGo(1));

// ---------- Busca de agentes (barra de cima) ----------

const searchInput = document.getElementById('search');
const searchPanel = document.getElementById('search-panel');
const SEARCH_LIMIT = 8;
let rows = []; // { el, id }
let selected = 0;

// Sem acentos e em minúsculas: "renatao" acha "Renatão".
const fold = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

// Quem combina com todas as palavras. Nome que começa com o texto vem primeiro, depois
// nome que contém, depois profissão, escritório e tarefa. Quem empata fica na ordem da lista.
function findAgents(query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = ({ def }) => {
    const name = fold(def.name);
    const rest = fold([def.profession, officeOf(def.cwd).name, def.task?.text].join(' '));
    if (!words.every((w) => name.includes(w) || rest.includes(w))) return -1;
    if (name.startsWith(words[0])) return 0;
    return words.every((w) => name.includes(w)) ? 1 : 2;
  };
  return orderedIds()
    .map((id) => ({ agent: agents.get(id), score: rank(agents.get(id)) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => a.score - b.score)
    .slice(0, SEARCH_LIMIT)
    .map((x) => x.agent);
}

// Nome com a parte digitada marcada (comparação sem acentos).
function paintName(el, name, query) {
  const chars = [...name];
  let folded = '';
  const map = [];
  chars.forEach((c, i) => {
    for (const f of fold(c)) {
      folded += f;
      map.push(i);
    }
  });
  const marked = new Set();
  for (const w of fold(query).split(/\s+/).filter(Boolean)) {
    const at = folded.indexOf(w);
    if (at >= 0) for (let k = at; k < at + w.length; k++) marked.add(map[k]);
  }
  el.replaceChildren();
  let buf = '';
  let on = false;
  const flush = () => {
    if (!buf) return;
    if (on) {
      const m = document.createElement('mark');
      m.textContent = buf;
      el.appendChild(m);
    } else el.appendChild(document.createTextNode(buf));
    buf = '';
  };
  chars.forEach((c, i) => {
    if (marked.has(i) !== on) {
      flush();
      on = marked.has(i);
    }
    buf += c;
  });
  flush();
}

function selectRow(i) {
  if (!rows.length) return;
  selected = (i + rows.length) % rows.length;
  rows.forEach((r, k) => r.el.classList.toggle('selected', k === selected));
  rows[selected].el.scrollIntoView({ block: 'nearest' });
}

function closeSearch({ clear = false } = {}) {
  searchPanel.classList.add('hidden');
  if (clear) searchInput.value = '';
}

function leaveSearch() {
  closeSearch({ clear: true });
  searchInput.blur();
  agents.get(activeId)?.term?.focus();
}

function openFromSearch(id) {
  closeSearch({ clear: true });
  searchInput.blur();
  activate(id);
}

function renderSearch() {
  const query = searchInput.value.trim();
  rows = [];
  if (!query) {
    searchPanel.replaceChildren();
    closeSearch();
    return;
  }
  const found = findAgents(query);
  const items = found.map((agent, index) => {
    const { def } = agent;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'sr-row';
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = agent.item.querySelector('.avatar img').src;
    const main = document.createElement('div');
    main.className = 'sr-main';
    const name = document.createElement('div');
    name.className = 'sr-name';
    paintName(name, def.name, query);
    const meta = document.createElement('div');
    meta.className = 'sr-meta';
    const status = !agent.running
      ? t('search.statusAway')
      : agent.activity
        ? `${agent.activity.emoji} ${agent.activity.text}`
        : t('search.statusIn');
    meta.textContent = [def.profession, officeOf(def.cwd).name, status].filter(Boolean).join(' · ');
    main.append(name, meta);
    const dot = document.createElement('span');
    dot.className = 'sr-dot';
    dot.classList.toggle('on', !!agent.running);
    row.append(img, main, dot);
    row.addEventListener('mousemove', () => selected !== index && selectRow(index));
    row.addEventListener('click', () => openFromSearch(def.id));
    rows.push({ el: row, id: def.id });
    return row;
  });
  const deep = query.length >= 3;
  if (!items.length && !deep) {
    const none = document.createElement('div');
    none.className = 'sr-empty';
    none.textContent = t('search.none');
    items.push(none);
  }
  if (deep) {
    const head = document.createElement('div');
    head.className = 'sr-section';
    head.textContent = t('search.history');
    historyBox.replaceChildren(searchNote(t('search.searching')));
    items.push(head, historyBox);
    searchHistorySoon(query);
  }
  searchPanel.replaceChildren(...items);
  searchPanel.classList.remove('hidden');
  selectRow(0);
}

// ---------- Busca no histórico (conversas e o que as extensões acham, como cards) ----------

const historyBox = document.createElement('div');
let historyTimer = null;
let historyAsk = 0;

const searchNote = (text) => {
  const el = document.createElement('div');
  el.className = 'sr-empty';
  el.textContent = text;
  return el;
};

function searchHistorySoon(query) {
  clearTimeout(historyTimer);
  const ask = ++historyAsk;
  historyTimer = setTimeout(async () => {
    const hits = await window.api.searchHistory(query);
    if (ask !== historyAsk || searchInput.value.trim() !== query) return;
    renderHistoryHits(query, hits);
  }, 300);
}

function renderHistoryHits(query, hits) {
  const agentRows = rows.length;
  rows = rows.slice(0, agentRows);
  if (!hits.length) return historyBox.replaceChildren(searchNote(t('search.historyNone')));
  historyBox.replaceChildren(
    ...hits.map((hit, k) => {
      const index = agentRows + k;
      const agent = hit.agentId ? agents.get(hit.agentId) : null;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'sr-row sr-hit';
      const icon = document.createElement('span');
      icon.className = 'sr-icon';
      icon.textContent = hit.ext ? hit.icon || '🔎' : hit.role === 'user' ? '💬' : '🤖';
      const main = document.createElement('div');
      main.className = 'sr-main';
      const text = document.createElement('div');
      text.className = 'sr-name';
      paintName(text, hit.ext ? hit.title : hit.snippet, query);
      const meta = document.createElement('div');
      meta.className = 'sr-meta';
      if (hit.ext) {
        meta.textContent = [hit.meta, hit.snippet].filter(Boolean).join(' · ');
      } else {
        const who = hit.role === 'user' ? t('search.youTo', { name: agent?.def.name || '?' }) : agent?.def.name || '?';
        meta.textContent = [who, whenLabel(hit.at)].filter(Boolean).join(' · ');
      }
      main.append(text, meta);
      row.append(icon, main);
      const open = () => {
        closeSearch({ clear: true });
        searchInput.blur();
        if (hit.ext) ExtensionHost.openHit(hit);
        else if (agent) activate(hit.agentId);
      };
      row.addEventListener('mousemove', () => selected !== index && selectRow(index));
      row.addEventListener('click', open);
      rows.push({ el: row, open });
      return row;
    }),
  );
}

searchInput.addEventListener('input', renderSearch);

searchInput.addEventListener('focus', () => {
  searchInput.select();
  renderSearch();
});

searchInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    selectRow(selected + (ev.key === 'ArrowDown' ? 1 : -1));
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const row = rows[selected];
    if (row?.open) row.open();
    else if (row) openFromSearch(row.id);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    leaveSearch();
  }
});

document.addEventListener('mousedown', (ev) => {
  if (!ev.target.closest('.tb-search')) closeSearch({ clear: true });
});

// Terminal e tela de ausência ficam atrás da memória; inert impede que peguem o foco e o teclado.
function setBackgroundInert(on) {
  termsEl.inert = on;
  awayEl.inert = on;
  emptyEl.inert = on;
}

// Um agente trocou a tarefa atual (a dele ou de outro) pelo MCP.
// Contratado ou editado pelo celular. O main manda o autostart do agente novo logo depois.
window.api.onAgentAdded((def) => {
  if (agents.has(def.id)) return;
  addAgent(def);
  layoutSidebar();
});

window.api.onAgentUpdated((def, needsRestart) => {
  const agent = agents.get(def.id);
  if (!agent) return;
  def.appearance = Avatar.normalizeAppearance(def.appearance);
  agent.def = def;
  renderItem(agent);
  if (def.id === activeId) {
    updateAway();
    paintConvoBar();
  }
  if (needsRestart) restart(def.id);
});

// Another window changed the agents, the offices, you or the settings: read them again. What
// starts and stops comes in its own events (onStarted, onShiftEnded, onExit).
let syncing = null;
let syncAgain = false;
window.api.onStateChanged(() => {
  if (!started) return; // still loading: it reads everything anyway
  if (syncing) return void (syncAgain = true);
  syncing = syncState()
    .catch((err) => console.warn('[sync]', err))
    .finally(() => {
      syncing = null;
      if (!syncAgain) return;
      syncAgain = false;
      syncState().catch((err) => console.warn('[sync]', err));
    });
});

async function syncState() {
  const [nextSettings, nextMe, officeData, missing, defs] = await Promise.all([
    window.api.getSettings(),
    window.api.getMe(),
    window.api.listOffices(),
    window.api.missingFolders(),
    window.api.listAgents(),
  ]);
  setSettings(nextSettings);
  applyTerminalSettings();
  me = { ...nextMe, appearance: nextMe.appearance && Avatar.normalizeAppearance(nextMe.appearance) };
  renderMe();
  ({ offices, order: officeOrder } = officeData);
  missingFolders = new Set(missing);
  const ids = new Set(defs.map((def) => def.id));
  for (const id of [...agents.keys()]) if (!ids.has(id)) removeAgent(id);
  for (const def of defs) {
    const agent = agents.get(def.id);
    if (!agent) {
      addAgent(def);
      continue;
    }
    agent.def = { ...def, appearance: def.appearance ? Avatar.normalizeAppearance(def.appearance) : agent.def.appearance };
    // The same order as in the main process.
    agents.delete(def.id);
    agents.set(def.id, agent);
    renderItem(agent);
  }
  layoutSidebar();
  updateAway();
  paintConvoBar();
  if (!activeId && agents.size) activate(orderedIds()[0], { reveal: false });
  ExtensionHost.agentsChanged();
}

window.api.onTaskChanged((id, task) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.def = { ...agent.def, task };
  renderItem(agent);
  if (id === activeId) updateAway();
});


window.api.onSummaryChanged((id, summary) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.def = { ...agent.def, summary };
  if (id === activeId) paintAwaySummary(agent.def);
});

// ---------- Atalhos ----------

document.addEventListener('keydown', (ev) => {
  if (menuFor && ev.key === 'Escape') return closeMenu();
  if (!sbRepos.hidden && ev.key === 'Escape') return setReposOpen(false);
  if (!usageSection.hidden && ev.key === 'Escape') return setUsageOpen(false);
  if (!modal.classList.contains('hidden')) {
    if (ev.key === 'Escape') closeForm();
    if (ev.key === 'Enter' && ev.metaKey) form.requestSubmit();
    return;
  }
  if (!officeModal.classList.contains('hidden')) {
    if (ev.key === 'Escape') closeOfficeForm();
    if (ev.key === 'Enter' && ev.metaKey) officeForm.requestSubmit();
    return;
  }
  if (!settingsModal.classList.contains('hidden')) {
    if (ev.key === 'Escape') closeSettings();
    if (ev.key === 'Enter' && ev.metaKey) settingsForm.requestSubmit();
    return;
  }
  if (memoryCwd && ev.key === 'Escape') return closeMemory();
  if (clearShortcut(ev)) {
    ev.preventDefault();
    if (convoOpen) clearConversation(activeId);
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'k') {
    ev.preventDefault();
    closeMenu();
    searchInput.focus();
    searchInput.select();
    return;
  }
  if (!ev.metaKey) return;
  if (ev.key === '[') {
    ev.preventDefault();
    navGo(-1);
  } else if (ev.key === ']') {
    ev.preventDefault();
    navGo(1);
  } else if (ev.key === ',') {
    ev.preventDefault();
    openSettings();
  } else if (ev.key === 't') {
    ev.preventDefault();
    openForm();
  }
});

// Soltar arquivos fora de um terminal não deve navegar a janela.
document.addEventListener('dragover', (ev) => ev.preventDefault());
document.addEventListener('drop', (ev) => ev.preventDefault());

document.getElementById('new-agent').addEventListener('click', () => openForm());
document.getElementById('empty-new').addEventListener('click', () => openForm());

// ---------- Consumo da conta ----------

let usageState = {};
let usageEditing = null; // conta com o campo de label aberto

function usageLeft(ms) {
  const minutes = Math.ceil(ms / 60000);
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d) return t('usage.leftDays', { d, h });
  if (h) return t('usage.leftHours', { h, m });
  return t('usage.leftMinutes', { m });
}

// A janela já virou e nenhum agente respondeu depois disso: o consumo zerou.
// Janela sem uso pode vir sem data de reinício (resetsAt null).
const usageExpired = (w) => !!w.resetsAt && w.resetsAt <= Date.now();
const usagePercent = (w) => (usageExpired(w) ? 0 : Math.round(w.percent));

function usageLevel(percent) {
  if (percent >= 90) return 'critical';
  if (percent >= 75) return 'warn';
  return 'ok';
}

function usageRow(label, name, w, updatedAt) {
  const expired = usageExpired(w);
  const percent = usagePercent(w);
  const level = usageLevel(percent);

  const row = document.createElement('div');
  row.className = 'usage-row';
  if (level !== 'ok') row.classList.add(level);

  const when = (ms) => new Date(ms).toLocaleString(i18n.locale, { dateStyle: 'short', timeStyle: 'short' });
  row.title = [
    t('usage.used', { name, percent }),
    expired ? t('usage.resetDone') : w.resetsAt ? t('usage.resetsAt', { when: when(w.resetsAt) }) : '',
    t('usage.updatedAt', { when: when(updatedAt) }),
  ]
    .filter(Boolean)
    .join('\n');

  const labelEl = document.createElement('span');
  labelEl.textContent = label;

  const bar = document.createElement('span');
  bar.className = 'usage-bar';
  bar.setAttribute('role', 'meter');
  bar.setAttribute('aria-label', name);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(percent));
  const fill = document.createElement('span');
  fill.className = 'usage-fill';
  fill.style.width = `${percent}%`;
  bar.append(fill);

  // O aviso não depende só da cor.
  const percentEl = document.createElement('span');
  percentEl.className = 'usage-percent';
  percentEl.textContent = `${percent >= 90 ? '⚠︎ ' : ''}${percent}%`;

  const left = document.createElement('span');
  left.className = 'usage-left';
  left.textContent = expired || !w.resetsAt ? '' : usageLeft(w.resetsAt - Date.now());

  row.append(labelEl, bar, percentEl, left);
  return row;
}

// .claude-personal vira "personal"; .claude e .codex viram "default".
function usageDefaultName(account) {
  return account.replace(/^\.(claude|codex)-?/, '') || t('usage.defaultAccount');
}

function usageStatusText(status) {
  if (status === 'loading') return t('usage.loading');
  if (status === 'loggedOut') return t('usage.loggedOut');
  if (status === 'noData') return t('usage.noData');
  return t('usage.error');
}

function editUsageLabel(account, nameEl) {
  const input = document.createElement('input');
  input.className = 'usage-label-input';
  input.maxLength = 40;
  input.value = usageState[account]?.label || '';
  input.placeholder = usageDefaultName(account);
  input.setAttribute('aria-label', t('usage.editLabel'));

  usageEditing = account;
  const close = (save) => {
    if (usageEditing !== account) return;
    usageEditing = null;
    if (save) window.api.setUsageLabel(account, input.value);
    renderUsage();
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') close(true);
    if (ev.key === 'Escape') close(false);
  });
  input.addEventListener('blur', () => close(true));
  nameEl.replaceWith(input);
  input.focus();
  input.select();
}

const usageSection = document.getElementById('usage');
const usageToggle = document.getElementById('usage-toggle');
const gaugesEl = document.getElementById('usage-gauges');
const gaugeEls = new Map(); // conta -> elemento, reaproveitado para o ponteiro andar em vez de pular

// Cor padrão de cada conta: sai do nome, então não muda quando outra conta aparece ou some.
const USAGE_COLORS = ['#d97757', '#6aa7ef', '#4fbf7a', '#c49cf0', '#f2cf5b', '#ef7fb0', '#5ec8c8'];
function usageColor(account) {
  const custom = usageState[account]?.color;
  if (custom) return custom;
  let hash = 0;
  for (const ch of account) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return USAGE_COLORS[hash % USAGE_COLORS.length];
}

const usageName = (account) => usageState[account]?.label || usageDefaultName(account);

function createGauge() {
  const el = document.createElement('span');
  el.className = 'gauge';
  el.innerHTML =
    '<svg viewBox="0 0 20 13" aria-hidden="true">' +
    '<path class="gauge-track" d="M2 11a8 8 0 0 1 16 0" pathLength="100" />' +
    '<path class="gauge-arc" d="M2 11a8 8 0 0 1 16 0" pathLength="100" />' +
    '<g class="gauge-needle-wrap"><line class="gauge-needle" x1="10" y1="11" x2="10" y2="4.5" /></g>' +
    '<circle class="gauge-hub" cx="10" cy="11" r="1.6" />' +
    '</svg><span class="gauge-percent"></span>';
  return el;
}

// Ponteiro de -90° (0%) a 90° (100%), sobre o uso da sessão de 5 horas.
function paintGauge(el, account) {
  const w = usageState[account]?.windows?.fiveHour;
  const percent = w ? usagePercent(w) : 0;
  el.style.setProperty('--gauge', usageColor(account));
  el.classList.toggle('no-data', !w);
  el.classList.toggle('warn', !!w && usageLevel(percent) === 'warn');
  el.classList.toggle('critical', !!w && usageLevel(percent) === 'critical');
  el.querySelector('.gauge-needle').style.transform = `rotate(${-90 + percent * 1.8}deg)`;
  el.querySelector('.gauge-arc').style.strokeDasharray = `${percent} 100`;
  el.querySelector('.gauge-percent').textContent = w ? `${percent}%` : '–';
  el.title = `${usageName(account)}: ${w ? t('usage.used', { name: t('usage.fiveHourName'), percent }) : usageStatusText(usageState[account]?.status)}`;
}

function renderGauges() {
  const accounts = Object.keys(usageState).sort();
  for (const [account, el] of gaugeEls) {
    if (!accounts.includes(account)) {
      el.remove();
      gaugeEls.delete(account);
    }
  }
  for (const account of accounts) {
    let el = gaugeEls.get(account);
    if (!el) {
      el = createGauge();
      gaugeEls.set(account, el);
      // Nasce no zero e varre até o valor no quadro seguinte.
      requestAnimationFrame(() => requestAnimationFrame(() => paintGauge(el, account)));
    } else paintGauge(el, account);
    gaugesEl.append(el); // mantém a ordem
  }
  usageToggle.hidden = !accounts.length;
}

function renderUsageToggle() {
  renderGauges();
  const label = t(usageSection.hidden ? 'usage.show' : 'usage.hide');
  usageToggle.setAttribute('aria-expanded', String(!usageSection.hidden));
  usageToggle.setAttribute('aria-label', label);
}

function setUsageOpen(open) {
  usageSection.hidden = !open;
  renderUsageToggle();
}

usageToggle.addEventListener('click', () => setUsageOpen(usageSection.hidden));
document.addEventListener('mousedown', (ev) => {
  if (usageSection.hidden || usageSection.contains(ev.target) || usageToggle.contains(ev.target)) return;
  setUsageOpen(false);
});

function renderUsage() {
  renderUsageToggle();
  // Repintar agora apagaria o que a pessoa está digitando; a edição repinta ao fechar.
  if (usageEditing) return;
  const root = document.getElementById('usage-accounts');
  const accounts = Object.keys(usageState).sort();
  root.replaceChildren();

  if (!accounts.length) {
    const empty = document.createElement('p');
    empty.className = 'usage-empty';
    empty.textContent = t('usage.empty');
    root.append(empty);
    return;
  }

  for (const account of accounts) {
    const { provider, status, label, email, plan, windows, updatedAt } = usageState[account];
    const block = document.createElement('div');
    block.className = 'usage-account';

    const head = document.createElement('div');
    head.className = 'usage-account-head';
    const tag = document.createElement('span');
    tag.className = 'usage-provider';
    tag.textContent = provider === 'codex' ? 'Codex' : 'Claude';
    const name = document.createElement('span');
    name.className = 'usage-account-name';
    name.classList.toggle('is-default', !label);
    name.textContent = label || usageDefaultName(account);
    name.title = [email, plan].filter(Boolean).join(' · ');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'usage-edit';
    edit.textContent = '✎';
    edit.title = t('usage.editLabel');
    edit.setAttribute('aria-label', t('usage.editLabel'));
    edit.addEventListener('click', () => editUsageLabel(account, name));
    const color = document.createElement('input');
    color.type = 'color';
    color.className = 'usage-color';
    color.value = usageColor(account);
    color.title = t('usage.color');
    color.setAttribute('aria-label', t('usage.color'));
    // Enquanto o seletor está aberto só o medidor muda; ao fechar, grava.
    color.addEventListener('input', () => {
      const el = gaugeEls.get(account);
      if (el) el.style.setProperty('--gauge', color.value);
    });
    color.addEventListener('change', () => window.api.setUsageColor(account, color.value));
    head.append(color, tag, name, edit);
    block.append(head);

    if (windows?.fiveHour) block.append(usageRow(t('usage.fiveHour'), t('usage.fiveHourName'), windows.fiveHour, updatedAt));
    if (windows?.sevenDay) block.append(usageRow(t('usage.sevenDay'), t('usage.sevenDayName'), windows.sevenDay, updatedAt));
    if (!windows?.fiveHour && !windows?.sevenDay) {
      const note = document.createElement('p');
      note.className = 'usage-empty';
      note.textContent = usageStatusText(status);
      block.append(note);
    }
    root.append(block);
  }
}

window.api.onUsage((state) => {
  usageState = state;
  renderUsage();
});
setInterval(renderUsage, 30000); // mantém a contagem até o reinício em dia

// ---------- Barra de status: projeto e branch do agente aberto ----------

const sbProject = document.getElementById('sb-project');
const sbBranch = document.getElementById('sb-branch');
const sbRepos = document.getElementById('sb-repos');
let statusFor = null; // agente e pasta da última consulta, para descartar respostas atrasadas
let reposOf = { cwd: null, list: [] }; // repositórios nas subpastas da pasta do agente aberto
let shownRoot = null; // repo mostrado na barra, destacado na lista

// Caminho longo corta no começo, para o nome do repo continuar visível.
// As marcas LRM seguram o "~" e as barras no lugar dentro do texto da direita para a esquerda.
const pathText = (p) => `\u200e${tildify(p)}\u200e`;

async function loadRepos(cwd) {
  const list = await window.api.gitRepos(cwd);
  if (agents.get(activeId)?.def.cwd !== cwd) return;
  reposOf = { cwd, list };
  renderRepoCount();
  if (!sbRepos.hidden) renderRepos();
}

function renderRepoCount() {
  const count = document.getElementById('sb-repo-count');
  const n = shownRoot ? 0 : reposOf.list.length; // fora de um repo: diz quantos tem dentro da pasta
  count.hidden = !n;
  count.textContent = t('status.reposCount', { n });
}

function renderRepos() {
  const cwd = reposOf.cwd;
  document.getElementById('sb-repos-title').textContent = t('status.reposTitle', { folder: cwd ? tildify(cwd) : '' });
  const listEl = document.getElementById('sb-repos-list');
  if (!reposOf.list.length) {
    const empty = document.createElement('p');
    empty.className = 'sb-repos-empty';
    empty.textContent = t('status.reposEmpty');
    listEl.replaceChildren(empty);
    return;
  }
  listEl.replaceChildren(
    ...reposOf.list.map(({ root, branch }) => {
      const row = document.createElement('div');
      row.className = 'sb-repo';
      row.title = root;
      row.classList.toggle('current', root === shownRoot);
      const name = document.createElement('span');
      name.className = 'sb-repo-name';
      name.textContent = basename(root);
      const br = document.createElement('span');
      br.className = 'sb-repo-branch';
      br.textContent = branch || '';
      row.append(name, br);
      if (root === shownRoot) row.title = `${root}\n${t('status.workingHere')}`;
      return row;
    }),
  );
}

function setReposOpen(open) {
  sbRepos.hidden = !open;
  sbProject.setAttribute('aria-expanded', String(open));
  if (open) {
    renderRepos();
    if (reposOf.cwd) loadRepos(reposOf.cwd); // as branches podem ter mudado
  }
}

sbProject.addEventListener('click', () => setReposOpen(sbRepos.hidden));
document.addEventListener('mousedown', (ev) => {
  if (sbRepos.hidden || sbRepos.contains(ev.target) || sbProject.contains(ev.target)) return;
  setReposOpen(false);
});

// Mostra o repositório onde o agente mexeu por último. Antes disso, o repo da pasta
// do agente, ou só a pasta, quando ela guarda vários repos nas subpastas.
async function renderStatusProject() {
  const id = activeId;
  const cwd = agents.get(id)?.def.cwd || null;
  sbProject.hidden = !cwd;
  if (!cwd) {
    sbBranch.hidden = true;
    statusFor = null;
    setReposOpen(false);
    return;
  }
  const key = `${id}\n${cwd}`;
  if (statusFor !== key) {
    // Trocou de agente: não mostra o repo e a branch do outro.
    sbBranch.hidden = true;
    shownRoot = null;
    document.getElementById('sb-project-name').textContent = pathText(cwd);
    sbProject.title = cwd;
    if (reposOf.cwd !== cwd) {
      reposOf = { cwd, list: [] };
      setReposOpen(false);
      loadRepos(cwd);
    }
  }
  statusFor = key;
  const work = await window.api.workRepo(id);
  const info = await window.api.gitInfo(work || cwd);
  if (statusFor !== key) return;
  shownRoot = info?.root || null;
  const shown = shownRoot || cwd;
  document.getElementById('sb-project-name').textContent = pathText(shown);
  sbProject.title = reposOf.list.length ? `${shown}\n${t('status.reposHint')}` : shown;
  sbBranch.hidden = !info?.branch;
  document.getElementById('sb-branch-name').textContent = info?.branch || '';
  sbBranch.title = info?.branch ? t('status.branch', { branch: info.branch }) : '';
  renderRepoCount();
  if (!sbRepos.hidden) renderRepos();
}

// O agente começou a mexer em outro repositório.
window.api.onRepo((id) => id === activeId && renderStatusProject());

// O agente pode trocar de branch a qualquer momento; consultar o git é barato.
setInterval(() => document.hasFocus() && renderStatusProject(), 3000);
window.addEventListener('focus', renderStatusProject);

// ---------- Início ----------

// Trocou o idioma nos ajustes: refaz todos os textos sem recarregar a janela
// (recarregar encerraria as sessões dos agentes).
// ---------- Memória do Claude Code (só leitura) ----------

const memoryEl = document.getElementById('memory');
const memoryList = document.getElementById('memory-list');
const memoryCode = document.getElementById('memory-code');

let memoryCwd = null; // escritório com a memória aberta
let memoryData = null; // { profiles: [{ profile, dir, shortDir, entries }], dirs }
let memorySelected = null; // entry.path

const MEMORY_TYPES = () => ({
  index: t('memory.typeIndex'),
  user: t('memory.typeUser'),
  feedback: t('memory.typeFeedback'),
  project: t('memory.typeProject'),
  reference: t('memory.typeReference'),
});

function paintMemoryButtons() {
  for (const [cwd, section] of officeEls) section.classList.toggle('memory-open', cwd === memoryCwd);
}

async function loadMemory() {
  const cwd = memoryCwd;
  const data = await window.api.listMemory(cwd);
  if (memoryCwd !== cwd) return;
  memoryData = data;
  const all = data.profiles.flatMap((p) => p.entries);
  if (!all.some((e) => e.path === memorySelected)) {
    // Abre a primeira memória de verdade; o índice só se não tiver outra.
    memorySelected = (all.find((e) => e.type !== 'index' && !e.missing) || all[0])?.path || null;
  }
  renderMemory();
}

function openMemory(cwd) {
  closeMenu();
  memoryCwd = cwd;
  memoryData = null;
  memorySelected = null;
  setBackgroundInert(true);
  memoryEl.classList.remove('hidden');
  paintMemoryButtons();
  renderMemory();
  window.api.watchMemory(cwd);
  loadMemory();
}

function closeMemory() {
  if (!memoryCwd) return;
  memoryCwd = null;
  memoryData = null;
  window.api.watchMemory(null);
  memoryEl.classList.add('hidden');
  setBackgroundInert(false);
  paintMemoryButtons();
  const agent = agents.get(activeId);
  if (agent?.running) agent.term?.focus();
}

function toggleMemory(cwd) {
  if (memoryCwd === cwd) closeMemory();
  else openMemory(cwd);
}

function renderMemory() {
  if (!memoryCwd) return;
  document.getElementById('memory-title').textContent = officeOf(memoryCwd).name;
  const profiles = memoryData?.profiles || [];
  const count = profiles.reduce((n, p) => n + p.entries.filter((e) => e.type !== 'index').length, 0);
  const one = count === 1;
  document.getElementById('memory-sub').textContent = memoryData
    ? `${t('office.memory')} · ${t(one ? 'memory.countOne' : 'memory.count', { n: count })}`
    : t('office.memory');

  const empty = document.getElementById('memory-empty');
  const body = document.getElementById('memory-body');
  const none = !!memoryData && !profiles.length;
  empty.hidden = !none;
  body.hidden = none;
  if (none) {
    empty.replaceChildren(
      Object.assign(document.createElement('p'), { textContent: t('memory.empty') }),
      ...memoryData.dirs.map((d) => Object.assign(document.createElement('code'), { textContent: d })),
    );
    return;
  }

  const types = MEMORY_TYPES();
  const many = profiles.length > 1;
  const items = [];
  for (const prof of profiles) {
    if (many) {
      const head = document.createElement('div');
      head.className = 'memory-profile';
      head.textContent = prof.profile;
      head.title = prof.shortDir;
      items.push(head);
    }
    for (const entry of prof.entries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'memory-item';
      row.classList.toggle('selected', entry.path === memorySelected);
      row.classList.toggle('missing', !!entry.missing);
      const top = document.createElement('div');
      top.className = 'memory-item-top';
      const name = document.createElement('span');
      name.className = 'memory-name';
      name.textContent = entry.name;
      top.append(name);
      if (entry.type) {
        const tag = document.createElement('span');
        tag.className = 'memory-type';
        tag.dataset.type = entry.type;
        tag.textContent = types[entry.type] || entry.type;
        top.append(tag);
      }
      row.append(top);
      const desc = entry.missing ? t('memory.missing') : entry.unlisted ? t('memory.unlisted') : entry.description;
      if (desc) {
        const d = document.createElement('div');
        d.className = 'memory-desc';
        d.textContent = desc;
        row.append(d);
      }
      row.title = entry.description || entry.name;
      row.addEventListener('click', () => {
        memorySelected = entry.path;
        renderMemory();
      });
      items.push(row);
    }
  }
  memoryList.replaceChildren(...items);

  const entry = profiles.flatMap((p) => p.entries).find((e) => e.path === memorySelected);
  const file = document.getElementById('memory-file');
  file.textContent = entry ? entry.path.replace(/^\/Users\/[^/]+/, '~') : '';
  file.title = entry?.path || '';
  const key = entry ? `${entry.path}\n${entry.content}` : '';
  if (memoryCode.dataset.key !== key) {
    const { scrollTop } = memoryCode;
    const same = memoryCode.dataset.path === (entry?.path || '');
    memoryCode.dataset.key = key;
    memoryCode.dataset.path = entry?.path || '';
    memoryCode.innerHTML = entry ? highlightMarkdown(entry.content) + (entry.truncated ? `<div class="md-line md-cut">${escapeHtml(t('memory.truncated'))}</div>` : '') : '';
    memoryCode.scrollTop = same ? scrollTop : 0;
  }
}

// ---------- Markdown como num editor (cores no fonte, sem preview) ----------

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

const span = (cls, text) => `<span class="md-${cls}">${escapeHtml(text)}</span>`;

// Trechos dentro da linha: `código`, **negrito**, *itálico*, [[link]], [texto](url), URLs.
const MD_INLINE =
  /(`+)([^`]+?)\1|(\*\*|__)(?=\S)(.+?)\3|(\[\[)([^\]]+)(\]\])|(\[)([^\]]*)(\]\()([^)\s]*)(\))|(?<![\w*])([*_])(?=[^\s*_])(.+?)\13(?![\w*])|(https?:\/\/[^\s)>\]]+)/g;

function mdInline(text) {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(MD_INLINE)) {
    out += escapeHtml(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) out += span('punct', m[1]) + span('code', m[2]) + span('punct', m[1]);
    else if (m[3]) out += `<span class="md-bold">${span('punct', m[3])}${mdInline(m[4])}${span('punct', m[3])}</span>`;
    else if (m[5]) out += span('punct', m[5]) + span('link', m[6]) + span('punct', m[7]);
    else if (m[8]) out += span('punct', m[8]) + span('link', m[9]) + span('punct', m[10]) + span('url', m[11]) + span('punct', m[12]);
    else if (m[13]) out += `<span class="md-italic">${span('punct', m[13])}${mdInline(m[14])}${span('punct', m[13])}</span>`;
    else out += span('url', m[15]);
  }
  return out + escapeHtml(text.slice(last));
}

function mdLine(line, state) {
  if (state.front) {
    if (/^---\s*$/.test(line)) {
      state.front = false;
      return span('punct', line);
    }
    const kv = line.match(/^(\s*)([\w.-]+)(:)(.*)$/);
    if (kv) return escapeHtml(kv[1]) + span('key', kv[2]) + span('punct', kv[3]) + span('string', kv[4]);
    return span('string', line);
  }
  const fence = line.match(/^(\s*)(```+|~~~+)(.*)$/);
  if (state.fence) {
    if (fence && fence[2][0] === state.fence[0] && fence[2].length >= state.fence.length && !fence[3].trim()) {
      state.fence = null;
      return escapeHtml(fence[1]) + span('punct', fence[2]);
    }
    return span('code', line);
  }
  if (fence) {
    state.fence = fence[2];
    return escapeHtml(fence[1]) + span('punct', fence[2]) + span('lang', fence[3]);
  }
  const head = line.match(/^(#{1,6})(\s.*|)$/);
  if (head) return `<span class="md-heading">${span('punct', head[1])}${mdInline(head[2])}</span>`;
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return span('punct', line);
  const quote = line.match(/^(\s*>+)(.*)$/);
  if (quote) return span('punct', quote[1]) + `<span class="md-quote">${mdInline(quote[2])}</span>`;
  const item = line.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s)?(.*)$/);
  if (item) return escapeHtml(item[1]) + span('list', item[2]) + item[3] + (item[4] ? span('list', item[4]) : '') + mdInline(item[5]);
  return mdInline(line);
}

function highlightMarkdown(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const state = { front: /^---\s*$/.test(lines[0] || ''), fence: null };
  return lines
    .map((line, i) => {
      const html = i === 0 && state.front ? span('punct', line) : mdLine(line, state);
      return `<div class="md-line"><span class="md-ln">${i + 1}</span><span class="md-text">${html || ' '}</span></div>`;
    })
    .join('');
}

document.getElementById('memory-close').addEventListener('click', closeMemory);
document.getElementById('memory-reload').addEventListener('click', () => memoryCwd && loadMemory());
window.api.onMemoryChanged((cwd) => {
  if (cwd === memoryCwd) loadMemory();
});

function relocalize(bundle) {
  i18n = bundle;
  applyI18n();
  renderUpdates();
  bLadder.replaceChildren(); // a régua da aba Cérebro é remontada no idioma novo
  for (const agent of agents.values()) {
    const news = agent.item.querySelector('.news');
    const bg = agent.item.querySelector('.bg-tasks');
    delete news.dataset.kind; // força repintar o título
    delete bg.dataset.sig;
    renderItem(agent);
  }
  layoutSidebar();
  renderUsage();
  updateAway();
  renderSearch();
  renderMe();
  OfficeHub.relabel();
  if (memoryCwd) {
    delete memoryCode.dataset.key; // o aviso de arquivo cortado muda de idioma
    renderMemory();
  }
  if (!modal.classList.contains('hidden')) {
    const id = editingId;
    fTitle.textContent = t(editingMe ? 'me.editTitle' : id ? 'form.editTitle' : 'form.newTitle');
    fSave.textContent = t(editingMe || id ? 'form.save' : 'form.create');
    fHint.textContent = id ? t('form.editHint') : '';
    fModel.options[0].textContent = providerDefaultText(fProvider.value);
    fEffort.options[0].textContent = providerDefaultText(fProvider.value);
    paintFormLevel();
    paintLook();
  }
}

window.api.onI18n(relocalize);

// ---------- Updates ----------
// The main process checks version.json on GitHub Pages (src/updates.js). With a newer main,
// a button shows up in the top bar; it starts the update. Settings > About has the details.

const updateBadge = document.getElementById('update-badge');
const updatesStatus = document.getElementById('updates-status');
const updatesCheckBtn = document.getElementById('updates-check');
const updatesChangesBtn = document.getElementById('updates-changes');
const updatesInstallBtn = document.getElementById('updates-install');
let updatesState = null;
let started = false; // the agents and offices were read

const shortWhen = (iso) => new Date(iso).toLocaleString(i18n.locale, { dateStyle: 'short', timeStyle: 'short' });

function renderUpdates() {
  const u = updatesState;
  const local = u?.local;
  document.getElementById('about-build').textContent = local?.commit
    ? `${local.commit} · ${shortWhen(local.committedAt || local.at)}`
    : t('updates.unknownBuild');
  updateBadge.classList.toggle('hidden', !u?.available);
  updatesChangesBtn.classList.toggle('hidden', !u?.available);
  updatesInstallBtn.classList.toggle('hidden', !u?.available);
  updatesCheckBtn.disabled = !!u?.checking;
  updatesStatus.classList.toggle('available', !!u?.available);
  if (!u) return (updatesStatus.textContent = '');
  if (u.checking) updatesStatus.textContent = t('updates.checking');
  else if (u.available) {
    const r = u.remote;
    const what = r.title ? (r.pr ? `${r.title} (#${r.pr})` : r.title) : r.commit;
    updatesStatus.textContent = t('updates.available', { what, when: shortWhen(r.at) });
    if (r.branch) updatesStatus.textContent += ` ${t('updates.branch', { branch: r.branch })}`;
  } else if (u.error) updatesStatus.textContent = t('updates.error');
  else if (u.checkedAt) updatesStatus.textContent = t('updates.upToDate', { when: shortWhen(u.checkedAt) });
  else updatesStatus.textContent = u.enabled ? t('updates.notYet') : t('updates.off');
}

window.api.onUpdates((state) => {
  updatesState = state;
  renderUpdates();
});

// Asks first (in the main process), then a terminal pulls, builds and reopens the app.
updateBadge.addEventListener('click', () => window.api.installUpdate());
updatesInstallBtn.addEventListener('click', () => window.api.installUpdate());
updatesCheckBtn.addEventListener('click', () => window.api.checkUpdates());
updatesChangesBtn.addEventListener('click', () => updatesState?.url && window.api.openExternal(updatesState.url));

(async () => {
  i18n = await window.api.getI18n();
  applyI18n();
  setSettings(await window.api.getSettings());
  codexModels = await window.api.codexModels();
  const about = await window.api.getAbout();
  document.getElementById('about-author').textContent = about.author;
  document.getElementById('about-version').textContent = about.version;
  updatesState = await window.api.getUpdates();
  renderUpdates();
  usageState = await window.api.getUsage();
  renderUsage();
  await loadMe();

  const officeData = await window.api.listOffices();
  ({ offices, order: officeOrder } = officeData);
  missingFolders = new Set(await window.api.missingFolders());
  for (const def of await window.api.listAgents()) addAgent(def);
  for (const [id, kind] of Object.entries(await window.api.stuckAgents())) {
    const agent = agents.get(id);
    if (agent) agent.stuck = kind;
  }
  try {
    currentOffice = window.api.ui.get(CURRENT_OFFICE_KEY) || null;
  } catch {}
  layoutSidebar();

  let last = null;
  try {
    last = window.api.ui.get(LAST_ACTIVE_KEY);
  } catch {}
  // The last conversation, if it is in the office picked last time; else someone from there.
  const office = currentOfficeCwd();
  const team = office ? teamOf(office) : [];
  const lastHere = agents.has(last) && (!office || agents.get(last).def.cwd === office);
  const first = lastHere ? last : team.find((a) => a.attention)?.def.id || team[0]?.def.id || (agents.has(last) ? last : orderedIds()[0]);
  started = true;
  if (first) activate(first, { reveal: false });
  await restoreOpenSessions();
  window.api.ready();
})();
