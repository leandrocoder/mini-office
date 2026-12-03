/* global Terminal, FitAddon, WebLinksAddon, HabblaudAvatar */

const Avatar = HabblaudAvatar;

// id -> { def, running, term?, fit?, el?, item }
const agents = new Map();
let offices = {}; // cwd -> { name, description, collapsed }
let projectNotes = {}; // cwd -> lista de notas [{ id, author, authorName, text, createdAt, updatedAt }]
let officeOrder = []; // ordem dos escritórios (cwds)
let pendingOffices = new Set(); // pastas com tarefa ainda não concluída
let missingFolders = new Set(); // cwds que não existem mais: os agentes deles não iniciam
let activeId = null;
let defaultCwd = null;
let settings = null; // ajustes do app (window.api.getSettings)
let lastCwd = null;

const listEl = document.getElementById('agent-list');
const termsEl = document.getElementById('terminals');
const emptyEl = document.getElementById('empty');

const THEME = {
  background: '#1a1b1e',
  foreground: '#d8dae0',
  cursor: '#d8dae0',
  selectionBackground: '#3b4252',
  black: '#1a1b1e',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#d8dae0',
  brightBlack: '#5c6370',
  brightRed: '#ef8891',
  brightGreen: '#b5e08f',
  brightYellow: '#f0d197',
  brightBlue: '#84c2f5',
  brightMagenta: '#d79ee8',
  brightCyan: '#7fd0da',
  brightWhite: '#ffffff',
};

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

// Tag da tarefa atual: "🔗 texto" quando tem link, "🏷️ texto" quando não tem.
function paintTask(el, task) {
  el.hidden = !task;
  el.classList.toggle('hidden', !task);
  if (!task) return;
  el.textContent = `${task.url ? '🔗' : '🏷️'} ${task.text}`;
  el.classList.toggle('linked', !!task.url);
  el.title = task.url ? `${task.text}\n${task.url}` : task.text;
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
        <div class="name-row"><span class="name"></span><span class="provider-tag" hidden>Codex</span><span class="bg-tasks" hidden></span><span class="stuck-tag" hidden>⚠️</span></div>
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
      OfficeMap.focusPerson(agent.def.id);
    });
    item.addEventListener('dblclick', (ev) => {
      // Fora do escritório, o duplo clique começa uma sessão nova; sem poder iniciar, abre a edição.
      if (agent.running || missingFolders.has(agent.def.cwd)) return openForm(agent.def.id);
      // Estes dois têm clique próprio e não ativam o card.
      if (!ev.target.closest('.more, .task-tag.linked')) startWork(agent.def.id);
    });
    item.querySelector('.task-tag').addEventListener('click', (ev) => {
      ev.preventDefault();
      const url = agent.def.task?.url;
      if (!url) return; // sem link: o clique segue para o card
      ev.stopPropagation();
      window.api.openExternal(url);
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
  OfficeMap.refresh();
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

const hasProjectNotes = (cwd) => !!projectNotes[cwd]?.length;

// Sem agentes, o escritório fica enquanto tiver tarefa pendente ou nota. O que está
// aberto também fica, para não sumir na sua frente: ele sai ao fechar, se não sobrar nada.
function keepsEmptyOffice(cwd) {
  return pendingOffices.has(cwd) || hasProjectNotes(cwd) || boardCwd === cwd || notesCwdOpen === cwd || OfficeHubOpenCwd() === cwd;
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
  for (const cwd of [...pendingOffices, ...Object.keys(projectNotes), boardCwd, notesCwdOpen, OfficeHubOpenCwd()]) {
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

// O que aparece no lugar dos agentes num escritório vazio. Com tarefas, abre o quadro.
function renderOfficeLeftovers(cwd) {
  const tasks = pendingOffices.has(cwd);
  const notes = hasProjectNotes(cwd);
  if (!tasks && !notes) return [];
  const label = tasks && notes ? t('office.leftoverBoth') : tasks ? t('office.leftoverTasks') : t('office.leftoverNotes');
  const row = document.createElement('li');
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'office-leftovers';
  link.textContent = label;
  link.addEventListener('click', () => (tasks ? openBoard(cwd) : openNotes({ cwd })));
  row.append(link);
  return [row];
}

function layoutSidebar() {
  renderStatusProject(); // o nome do projeto ou a pasta do agente podem ter mudado
  const groups = groupedAgents();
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
            <div class="office-name"><span class="o-warn" hidden>⚠️</span><span class="o-live" aria-hidden="true" hidden>💻</span><span class="o-title"></span><span class="office-count"></span></div>
            <div class="office-desc"></div>
          </div>
          <div class="office-actions">
          <button class="o-board" data-i18n-title="office.board"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3h3v10h-3zM6.5 3h3v6h-3zM10.5 3h3v8h-3z" /></svg></button>
          <button class="o-memory" data-i18n-title="office.memory"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5h6M5 13.5h6M3.5 4.5h9v7h-9zM6 4.5v7M10 4.5v7" /></svg></button>
          <button class="o-notes" data-i18n-title="office.notes"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h9v11h-9zM5.75 5.5h4.5M5.75 8h4.5M5.75 10.5h2.5" /></svg></button>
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
      section.querySelector('.o-notes').addEventListener('click', (ev) => {
        ev.stopPropagation();
        openNotes({ cwd });
      });
      section.querySelector('.o-memory').addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleMemory(cwd);
      });
      section.querySelector('.o-board').addEventListener('click', (ev) => {
        ev.stopPropagation();
        openBoard(cwd);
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
    listEl.appendChild(section); // mantém a ordem dos escritórios
  }
  paintOfficeLights();
  refreshBoard();
  refreshNotes();
  if (typeof OfficeHub !== 'undefined') OfficeHub.refresh();
}

function setMissingFolders(folders) {
  missingFolders = new Set(folders);
  layoutSidebar();
  updateAway();
}

window.api.onMissingFolders(setMissingFolders);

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
  ({ offices, order: officeOrder, notes: projectNotes } = result);
  pendingOffices = new Set(result.pending);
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
    theme: THEME,
    // Links OSC 8 (o Claude Code manda assim, com a URL inteira mesmo quando ela quebra de linha).
    linkHandler: { activate: (_e, uri) => openUri(agent, uri), allowNonHttpProtocols: true },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, uri) => openUri(agent, uri)));
  term.registerLinkProvider(pageLinkProvider(term, agent));
  term.open(el);

  term.onData((data) => {
    if (agent.running) window.api.write(id, data);
  });
  term.onResize(({ cols, rows }) => window.api.resize(id, cols, rows));

  term.attachCustomKeyEventHandler((ev) => {
    // Atalhos do app não vão para o terminal.
    if (ev.metaKey && ['t', ',', '[', ']', 'k', 'p'].includes(ev.key)) return false;
    if (ev.ctrlKey && ev.key === 'k') return false; // abre a busca de agentes
    // Shift+Enter = nova linha no Claude Code (envia ESC + CR).
    if (ev.key === 'Enter' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey) {
      if (ev.type === 'keydown' && agent.running) window.api.write(id, '\x1b\r');
      return false;
    }
    return true;
  });

  setupDrop(el, agent);
  Object.assign(agent, { term, fit, el });
}

// Link clicado no terminal: HTML local abre no painel de páginas, web vai para o navegador.
function openUri(agent, uri) {
  if (/^file:\/\//i.test(uri) && HTML_PATH_RE.test(uri)) return openPageFile(agent, uri);
  if (/^https?:\/\//i.test(uri)) window.api.openExternal(uri);
}

async function openPageFile(agent, file) {
  const res = await window.api.openPage(agent.def.id, file);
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
const MAP_WIDTH_KEY = 'map-width';
const HUB_WIDTH_KEY = 'hub-width';
let convoOpen = true;

const activeCwd = () => agents.get(activeId)?.def.cwd || null;
// O painel é carregado depois deste arquivo.
const OfficeHubOpenCwd = () => (typeof OfficeHub !== 'undefined' ? OfficeHub.current() : null);

function paintLayout() {
  const hub = !!OfficeHubOpenCwd();
  mainEl.classList.toggle('hub-split', hub && convoOpen);
  mainEl.classList.toggle('hub-full', hub && !convoOpen);
  mainEl.classList.toggle('convo-off', !convoOpen);
  convoEl.hidden = !convoOpen;
  nothingEl.hidden = convoOpen || hub || OfficeMap.isOpen();
  window.api.setViewing(convoOpen ? activeId : null);
  paintConvoBar();
  requestAnimationFrame(() => agents.get(activeId)?.fit?.fit());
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
}

document.getElementById('convo-office').addEventListener('click', () => {
  const cwd = activeCwd();
  if (cwd) OfficeHub.open(cwd);
});
document.getElementById('convo-close').addEventListener('click', () => setConvoOpen(false));

function focusActive() {
  if (!convoOpen) return;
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
  let width = document.getElementById('hub').offsetWidth;
  const move = (e) => {
    width = Math.round(Math.min(box.width - 320, Math.max(360, e.clientX - box.left)));
    mainEl.style.setProperty('--hub-w', `${width}px`);
  };
  const up = () => {
    mainEl.classList.remove('hub-resizing');
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    try {
      window.api.ui.set(HUB_WIDTH_KEY, width);
    } catch {}
    agents.get(activeId)?.fit?.fit();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
});

// Partes do painel (quadro, notas, artefatos): ficam guardadas aqui quando a aba não está aberta.
const hubPartsEl = document.getElementById('hub-parts');

function unmountHubParts() {
  closeBoard();
  closeNotes();
  closeArtifacts();
}

// ---------- Mapa dos escritórios ----------

const mapToggle = document.getElementById('map-toggle');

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

OfficeMap.init({
  root: document.getElementById('office-map'),
  t,
  getRooms: () =>
    [...groupedAgents()].map(([cwd, list]) => ({
      key: cwd,
      name: officeOf(cwd).name,
      look: officeOf(cwd).look,
      agents: list.map((agent) => ({
        id: agent.def.id,
        name: agent.def.name,
        profession: agent.def.profession || '',
        appearance: agent.def.appearance,
        status: mapStatus(agent),
        doing: mapDoing(agent),
        approval: agent.running && agent.attention === 'approval',
        stuck: (agent.running && agent.stuck) || null,
      })),
    })),
  onOpen: (id) => activate(id),
  onAnswer: (id, allow) => answerApproval(id, allow),
  onToggle: (on) => {
    mapToggle.setAttribute('aria-pressed', String(on));
    mainEl.classList.toggle('map-split', on);
    paintLayout();
    if (!on && !memoryCwd) focusActive();
  },
});

// Aprovar ou negar pelo painel ou pelo mapa, sem abrir a conversa. Devolve a mensagem de erro, se houver.
async function answerApproval(id, allow) {
  const { error } = await window.api.answerApproval(id, allow).catch(() => ({ error: 'failed' }));
  return error ? t(`approve.error.${error === 'notRunning' ? 'notRunning' : error === 'noMenu' ? 'noMenu' : 'failed'}`) : null;
}

// O mapa divide a tela principal: mapa na esquerda, conversa do funcionário na direita.
try {
  const w = parseInt(window.api.ui.get(MAP_WIDTH_KEY), 10);
  if (w > 0) mainEl.style.setProperty('--map-w', `${w}px`);
} catch {}

document.getElementById('map-resizer').addEventListener('pointerdown', (ev) => {
  ev.preventDefault();
  const handle = ev.currentTarget;
  handle.setPointerCapture(ev.pointerId);
  mainEl.classList.add('map-resizing');
  const box = mainEl.getBoundingClientRect();
  let width = document.getElementById('office-map').offsetWidth;
  const move = (e) => {
    width = Math.round(Math.min(box.width - 280, Math.max(280, e.clientX - box.left)));
    mainEl.style.setProperty('--map-w', `${width}px`);
  };
  const up = () => {
    mainEl.classList.remove('map-resizing');
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    try {
      window.api.ui.set(MAP_WIDTH_KEY, width);
    } catch {}
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
});

mapToggle.addEventListener('click', () => {
  if (OfficeMap.isOpen()) return OfficeMap.close();
  OfficeHub.close({ focus: false });
  OfficeMap.open();
});
// ---------- Artefatos: as páginas HTML que os funcionários do escritório salvaram ----------
// Aba do painel do escritório. Um clique abre a página ali mesmo; o funcionário também abre
// uma página com a ferramenta open_page.

const artifactsEl = document.getElementById('artifacts');
const pageFrame = document.getElementById('page-frame');
const pageView = document.getElementById('page-view');
const pageEmpty = document.getElementById('page-empty');
let artifactsCwd = null; // escritório com a aba aberta
let pageAgent = null; // funcionário cuja página está na tela
let artifactsLoad = 0;

function mountArtifacts(container, cwd) {
  if (artifactsEl.parentElement !== container) container.replaceChildren(artifactsEl);
  artifactsEl.classList.remove('hidden');
  if (artifactsCwd === cwd) return;
  if (pageAgent && agents.get(pageAgent)?.def.cwd !== cwd) pageAgent = null;
  artifactsCwd = cwd;
  renderPage(true);
}

function closeArtifacts() {
  if (!artifactsCwd) return;
  artifactsCwd = null;
  artifactsEl.classList.add('hidden');
  hubPartsEl.append(artifactsEl);
}

function renderPage(reload = false) {
  if (!artifactsCwd) return;
  const agent = agents.get(pageAgent);
  const page = agent?.page || null;
  pageView.hidden = !page;
  pageEmpty.hidden = !!page;
  if (!page) {
    if (pageFrame.hasAttribute('src')) pageFrame.removeAttribute('src');
    return loadArtifacts();
  }
  const avatar = document.getElementById('page-avatar');
  avatar.src = agent.item.querySelector('.avatar img').src;
  avatar.title = agent.def.name;
  document.getElementById('page-name').textContent = page.name;
  document.getElementById('page-name').title = page.file;
  if (reload || pageFrame.getAttribute('src') !== page.url) pageFrame.src = page.url;
}

// Um agente abriu uma página: se ele está na tela (ou a página dele já estava aberta),
// o painel do escritório abre nela.
window.api.onPageOpen((id, page) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.page = page;
  if (id !== activeId && id !== pageAgent) return;
  const clicked = pageOpening;
  pageOpening = false;
  pageAgent = id;
  if (artifactsCwd === agent.def.cwd || (clicked && artifactsCwd)) renderPage(true);
  else OfficeHub.open(agent.def.cwd, 'artifacts');
});

window.api.onPageChanged((id) => {
  if (id === pageAgent && artifactsCwd && agents.get(id)?.page) renderPage(true);
});

// Filtro da lista: todos, só os publicados no claude.ai ou só os locais.
let artifactsKind = 'all';
let artifactsEditing = null; // chave do artefato com os seletores de agente e escritório abertos
let pageOpening = false; // a pessoa clicou numa página da lista: ela abre aqui, mesmo de agente de outro escritório

for (const button of document.querySelectorAll('#artifacts-filter .artifacts-kind')) {
  button.addEventListener('click', () => {
    artifactsKind = button.dataset.kind;
    for (const b of document.querySelectorAll('#artifacts-filter .artifacts-kind')) {
      b.setAttribute('aria-pressed', String(b === button));
    }
    loadArtifacts();
  });
}

function artifactOption(value, label) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  return o;
}

// Seletores para trocar o agente e o escritório de um artefato.
function artifactEditor(item, cwd) {
  const box = document.createElement('div');
  box.className = 'artifact-edit';
  box.addEventListener('click', (ev) => ev.stopPropagation());

  const agentLabel = document.createElement('label');
  agentLabel.textContent = t('artifacts.agent');
  const agentSelect = document.createElement('select');
  agentSelect.title = t('artifacts.agentChange');
  for (const [office, team] of groupedAgents()) {
    if (!team.length) continue;
    const group = document.createElement('optgroup');
    group.label = officeOf(office).name;
    group.append(...team.map((a) => artifactOption(a.def.id, a.def.name)));
    if (office === cwd) agentSelect.prepend(group);
    else agentSelect.append(group);
  }
  if (!agents.has(item.agentId)) agentSelect.prepend(artifactOption(item.agentId || '', t('artifacts.unknownAgent')));
  agentSelect.value = item.agentId || '';
  agentSelect.addEventListener('change', async () => {
    await window.api.assignArtifact(item.key, { agentId: agentSelect.value });
    loadArtifacts();
  });

  const officeLabel = document.createElement('label');
  officeLabel.textContent = t('artifacts.office');
  const officeSelect = document.createElement('select');
  officeSelect.title = t('artifacts.officeChange');
  officeSelect.append(...[...groupedAgents().keys()].map((office) => artifactOption(office, officeOf(office).name)));
  officeSelect.value = cwd;
  officeSelect.addEventListener('change', async () => {
    await window.api.assignArtifact(item.key, { office: officeSelect.value });
    artifactsEditing = null;
    loadArtifacts();
  });

  agentLabel.append(agentSelect);
  officeLabel.append(officeSelect);
  box.append(agentLabel, officeLabel);
  return box;
}

async function loadArtifacts() {
  const cwd = artifactsCwd;
  const list = document.getElementById('artifacts-list');
  const none = document.getElementById('artifacts-none');
  document.getElementById('artifacts-title').textContent = t('artifacts.officeTitle', { office: officeOf(cwd).name });
  const seq = ++artifactsLoad;
  const res = await window.api.officeArtifacts(cwd).catch(() => null);
  if (seq !== artifactsLoad || artifactsCwd !== cwd || pageView.hidden === false) return;
  const all = res?.items || [];
  const items = all.filter((item) => artifactsKind === 'all' || item.kind === artifactsKind);
  none.hidden = items.length > 0;
  none.textContent = all.length ? t('artifacts.noneOfKind') : t('page.empty');
  list.replaceChildren(
    ...items.map((item) => {
      const agent = agents.get(item.agentId);
      const online = item.kind === 'online';
      const wrap = document.createElement('div');
      wrap.className = 'artifact-wrap';
      const row = document.createElement('div');
      row.className = `artifact-item ${item.kind}`;
      row.title = online ? item.url : item.file;

      const badge = document.createElement('span');
      badge.className = `artifact-kind ${item.kind}`;
      badge.textContent = online ? t('artifacts.online') : t('artifacts.local');
      badge.title = online ? t('artifacts.onlineHint') : t('artifacts.localHint');

      const owner = document.createElement('span');
      owner.className = 'artifact-owner';
      if (agent) {
        const img = document.createElement('img');
        img.className = 'artifact-avatar';
        img.alt = '';
        img.draggable = false;
        img.src = agent.item.querySelector('.avatar img').src;
        owner.append(img);
      }
      const ownerName = document.createElement('span');
      ownerName.className = 'artifact-agent';
      ownerName.textContent = agent ? agent.def.name : t('artifacts.unknownAgent');
      owner.append(ownerName);
      owner.title = t('artifacts.createdBy', { name: ownerName.textContent });

      const name = document.createElement('span');
      name.className = 'artifact-name';
      name.textContent = item.name;
      const when = document.createElement('span');
      when.className = 'artifact-when';
      when.textContent = item.at ? whenLabel(new Date(item.at).toISOString()) : '';

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'artifact-action';
      edit.textContent = '⇄';
      edit.title = t('artifacts.edit');
      edit.setAttribute('aria-label', edit.title);
      edit.setAttribute('aria-expanded', String(artifactsEditing === item.key));
      edit.addEventListener('click', (ev) => {
        ev.stopPropagation();
        artifactsEditing = artifactsEditing === item.key ? null : item.key;
        loadArtifacts();
      });
      row.append(badge, name, owner, when, edit);

      if (!online) {
        const folder = document.createElement('button');
        folder.type = 'button';
        folder.className = 'artifact-action';
        folder.textContent = '📁';
        folder.title = t('artifacts.openFolder');
        folder.setAttribute('aria-label', folder.title);
        folder.addEventListener('click', (ev) => {
          ev.stopPropagation();
          window.api.revealArtifactFile(item.key);
        });
        row.append(folder);
      }

      row.addEventListener('click', async () => {
        if (online) return window.api.openExternal(item.url);
        const opener = agent || groupedAgents().get(cwd)?.[0];
        if (!opener) return;
        pageAgent = opener.def.id;
        pageOpening = true;
        const opened = await window.api.openPage(opener.def.id, item.file);
        if (opened?.error) {
          pageAgent = null;
          pageOpening = false;
          loadArtifacts();
        }
      });
      wrap.append(row);
      if (artifactsEditing === item.key) wrap.append(artifactEditor(item, cwd));
      return wrap;
    }),
  );
}

document.getElementById('page-back').addEventListener('click', () => {
  pageAgent = null;
  renderPage();
});
document.getElementById('page-reload').addEventListener('click', () => renderPage(true));
document.getElementById('page-browser').addEventListener('click', () => {
  const page = agents.get(pageAgent)?.page;
  if (page) window.api.revealPage(page.url);
});
document.getElementById('page-close').addEventListener('click', () => {
  const agent = agents.get(pageAgent);
  if (agent?.page) {
    delete agent.page;
    window.api.closePage(agent.def.id);
  }
  pageAgent = null;
  renderPage();
});

function terminalOptions() {
  return {
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
  };
}

// Ajustes do terminal mudam na hora em todos os terminais já abertos.
function applyTerminalSettings() {
  const opts = terminalOptions();
  for (const agent of agents.values()) {
    if (!agent.term) continue;
    Object.assign(agent.term.options, opts);
  }
  agents.get(activeId)?.fit?.fit();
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
    const paths = [...ev.dataTransfer.files]
      .map((f) => window.api.pathForFile(f))
      .filter(Boolean)
      .map(shellEscape);
    if (paths.length && agent.running) {
      // Entrega como colagem (bracketed paste), igual ao Terminal.app.
      // É assim que o Claude Code reconhece imagens e mostra [Image #N].
      agent.term.paste(paths.join(' '));
      agent.term.focus();
    }
  });
}

async function activate(id) {
  const agent = agents.get(id);
  if (!agent) return;
  // Com o mapa ou o painel do escritório abertos a conversa aparece na direita, então eles ficam.
  activeId = id;
  convoOpen = true;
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
  agent.fit.fit();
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
  loadAwayTasks(agent);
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

let awayTasksFor = null;

async function loadAwayTasks(agent) {
  const box = document.getElementById('away-tasks');
  const id = agent.def.id;
  awayTasksFor = id;
  box.classList.add('hidden');
  const tasks = await window.api.recentTasks(id);
  if (awayTasksFor !== id || activeId !== id) return; // trocou de agente no meio
  box.querySelector('ul').replaceChildren(
    ...tasks.map((t) => {
      const li = document.createElement('li');
      const emoji = document.createElement('span');
      emoji.className = 'task-emoji';
      emoji.textContent = t.emoji || '⚡';
      const text = document.createElement('span');
      text.className = 'task-text';
      text.textContent = t.text;
      text.title = t.text;
      const when = document.createElement('span');
      when.className = 'task-when';
      when.textContent = whenLabel(t.at);
      li.append(emoji, text, when);
      return li;
    }),
  );
  box.classList.toggle('hidden', tasks.length === 0);
}

// "Continuar a última sessão": só aparece se a conversa anterior ainda existe.
const awayResume = document.getElementById('away-resume');

async function loadAwayResume(agent) {
  const id = agent.def.id;
  awayResume.hidden = true;
  const last = await window.api.lastSession(id);
  if (activeId !== id || agent.running) return;
  awayResume.hidden = !last || missingFolders.has(agent.def.cwd);
  if (awayResume.hidden) return;
  const when = whenLabel(last.at);
  awayResume.textContent = when ? t('away.resumeWhen', { when }) : t('away.resume');
}

// resume = true continua a última conversa; senão o agente começa uma sessão nova.
async function startWork(id, resume = false) {
  const agent = agents.get(id);
  if (!agent || agent.running || missingFolders.has(agent.def.cwd)) return;
  ensureTerminal(agent);
  agent.term.reset();
  agent.running = true;
  renderItem(agent);
  updateAway();
  await new Promise(requestAnimationFrame);
  agent.fit.fit();
  agent.term.focus();
  if (!(await window.api.startAgent(id, agent.term.cols, agent.term.rows, resume))) await startRefused(agent);
}

// Outro agente passou uma tarefa para este, que estava fora: inicia sem tirar você de
// onde está. O terminal escondido fica do tamanho do que está aberto.
window.api.onAutoStart(async (id, { resume = false } = {}) => {
  const agent = agents.get(id);
  if (!agent || agent.running) return;
  ensureTerminal(agent);
  agent.term.reset();
  agent.running = true;
  renderItem(agent);
  if (id === activeId) {
    updateAway();
    await new Promise(requestAnimationFrame);
    agent.fit.fit();
  } else {
    const open = agents.get(activeId)?.term;
    if (open) agent.term.resize(open.cols, open.rows);
  }
  if (!(await window.api.startAgent(id, agent.term.cols, agent.term.rows, resume))) await startRefused(agent);
});

awayStart.addEventListener('click', () => startWork(activeId));
awayRelink.addEventListener('click', () => pickRenamedFolder(agents.get(activeId).def.cwd));
awayResume.addEventListener('click', () => startWork(activeId, true));

async function restart(id) {
  const agent = agents.get(id);
  if (!agent?.term || missingFolders.has(agent.def.cwd)) return;
  const wasRunning = agent.running;
  agent.term.reset();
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
  OfficeMap.refresh();
  layoutSidebar();
  if (activeId === id) {
    activeId = null;
    window.api.setViewing(null);
    const next = [...agents.keys()].pop();
    if (next) activate(next);
    else {
      updateAway();
      renderStatusProject();
      paintLayout();
      emptyEl.classList.remove('hidden');
    }
  }
}

window.api.onData((id, data) => agents.get(id)?.term?.write(data));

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
});

// Alerta de travado: repetindo a mesma ferramenta ou muito tempo sem dar sinal.
window.api.onStuck((id, kind) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.stuck = kind || null;
  renderItem(agent);
});

// O expediente do escritório acabou e ele estava livre: saiu como no "Finalizar expediente".
window.api.onShiftEnded((id) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.running = false;
  agent.stuck = null;
  renderItem(agent);
  agent.term?.write(`\r\n\x1b[90m${t('term.shiftEnded')}\x1b[0m\r\n`);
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
  const run = menuEl.querySelector('[data-action="run"]');
  run.hidden = !officeOf(agent.def.cwd).runScript;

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
  else if (btn.dataset.action === 'task') openTaskForm(id);
  else if (btn.dataset.action === 'notes') openNotes({ agentId: id });
  else if (btn.dataset.action === 'changes') openChanges(id);
  else if (btn.dataset.action === 'run') runAgentApp(id);
  else if (btn.dataset.action === 'stop') endShift(id);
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
new ResizeObserver(() => agents.get(activeId)?.fit?.fit()).observe(termsEl);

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
  cardProfession.textContent = fProfession.value.trim();
}
fName.addEventListener('input', paintCard);
fProfession.addEventListener('input', paintCard);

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

fProvider.addEventListener('change', () => {
  showFormProvider(fProvider.value);
  paintAgentSkills();
});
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
  fProfession.value = def?.profession || '';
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
  draftAgentSkills = cloneSkills(def?.skills);
  loadAgentSkills(formCwd);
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
  loadAgentSkills(picked);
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
  const profession = fProfession.value.trim();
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
    refreshBoard();
    closeForm();
  } else if (editingId) {
    const id = editingId;
    const { agent: def, needsRestart, worktreeError, affected, projectError } = await window.api.updateAgent(id, {
      name,
      profession,
      instructions,
      provider,
      model,
      effort,
      appearance: draftLook,
      isolated: fIsolated.checked,
      command: fCommand.value,
      toolRules: fRules.value,
      skills: draftAgentSkills,
      removeFromProject,
    });
    const agent = agents.get(id);
    def.appearance = Avatar.normalizeAppearance(def.appearance);
    agent.def = def;
    renderItem(agent);
    refreshBoard();
    refreshNotes();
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
      profession,
      instructions,
      provider,
      model,
      effort,
      appearance: draftLook,
      isolated: fIsolated.checked,
      command: fCommand.value,
      toolRules: fRules.value,
      skills: draftAgentSkills,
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
    if (action === 'pr' && typeof OfficeHub !== 'undefined') OfficeHub.refreshPrs();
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

// ---------- Tarefa atual (tag com link) ----------

const taskModal = document.getElementById('task-modal');
const taskForm = document.getElementById('task-form');
const tText = document.getElementById('t-text');
const tUrl = document.getElementById('t-url');
let taskFor = null;

function openTaskForm(id) {
  const agent = agents.get(id);
  if (!agent) return;
  taskFor = id;
  document.getElementById('t-title').textContent = t('task.titleFor', { name: agent.def.name });
  tText.value = agent.def.task?.text || '';
  tUrl.value = agent.def.task?.url || '';
  document.getElementById('t-clear').hidden = !agent.def.task;
  taskModal.classList.remove('hidden');
  tText.focus();
  tText.select();
}

function closeTaskForm() {
  taskModal.classList.add('hidden');
  taskFor = null;
  agents.get(activeId)?.term?.focus();
}

async function saveTask(task) {
  const id = taskFor;
  const agent = agents.get(id);
  if (!agent) return closeTaskForm();
  const def = await window.api.setTask(id, task);
  if (def) agent.def = { ...agent.def, task: def.task };
  renderItem(agent);
  if (id === activeId) updateAway();
  closeTaskForm();
}

// Colar só um link no campo da tarefa preenche os dois campos.
tText.addEventListener('paste', (ev) => {
  const pasted = ev.clipboardData.getData('text').trim();
  if (!/^https?:\/\/\S+$/i.test(pasted) || tText.value.trim()) return;
  ev.preventDefault();
  tUrl.value = pasted;
  const tail = pasted.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop();
  tText.value = decodeURIComponent(tail || pasted).slice(0, 60);
  tText.select();
});

taskForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  saveTask({ text: tText.value, url: tUrl.value });
});
document.getElementById('t-clear').addEventListener('click', () => saveTask(null));
document.getElementById('t-cancel').addEventListener('click', closeTaskForm);
taskModal.addEventListener('mousedown', (ev) => {
  if (ev.target === taskModal) closeTaskForm();
});

document.getElementById('away-task').addEventListener('click', (ev) => {
  ev.preventDefault();
  const url = agents.get(activeId)?.def.task?.url;
  if (url) window.api.openExternal(url);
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
const oAutoQueue = document.getElementById('o-autoqueue');
const oJira = document.getElementById('o-jira');
const oJiraOff = document.getElementById('o-jira-off');
const oJiraProject = document.getElementById('o-jira-project');
const oJiraJql = document.getElementById('o-jira-jql');
const oJiraDone = document.getElementById('o-jira-done');
const oJiraStatus = document.getElementById('o-jira-status');

// O JQL vazio usa a sugestão do projeto, que aparece no campo como exemplo.
async function paintJiraJqlHint() {
  oJiraJql.placeholder = (await window.api.jiraDefaultJql(oJiraProject.value)) || t('jira.jqlPlaceholder');
}
oJiraProject.addEventListener('input', paintJiraJqlHint);

async function loadOfficeJira(cwd, office) {
  oJiraProject.value = office.jira?.project || '';
  oJiraJql.value = office.jira?.jql || '';
  oJiraStatus.textContent = '';
  paintJiraJqlHint();
  const info = await window.api.jiraOffice(cwd);
  if (editingOffice !== cwd) return;
  oJiraDone.placeholder = info.defaultDone;
  oJiraDone.value = office.jira?.doneStatus || '';
  // Sem conexão, mostra só o aviso, mas não apaga o que já estava configurado.
  oJira.hidden = !info.connected && !office.jira;
  oJiraOff.hidden = info.connected;
  if (info.error) oJiraStatus.textContent = t(`jira.error.${info.error}`) + (info.detail ? ` (${info.detail})` : '');
  else if (info.checkedAt) oJiraStatus.textContent = t('jira.officeSynced', { count: info.count, when: whenLabel(info.checkedAt) });
}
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

// Visual do escritório no mapa: uma fileira de amostras por parte da sala, com uma prévia.
function renderLook() {
  const { walls, floors, sofas } = OfficeMap.palette;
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
  if (editingOffice) OfficeMap.preview(document.getElementById('o-look-preview'), editingOffice, OfficeMap.autoIndex(editingOffice), draftRoom);
}

function openOfficeForm(cwd) {
  editingOffice = cwd;
  const office = officeOf(cwd);
  oName.value = office.name;
  oDesc.value = office.description;
  oCwd.textContent = tildify(cwd);
  oCwd.title = cwd;
  oSetup.value = office.setupScript || '';
  oRun.value = office.runScript || '';
  oAutoQueue.checked = !!office.autoQueue;
  loadOfficeJira(cwd, office);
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
  draftOfficeSkills = cloneSkills(office.skills);
  loadOfficeSkills(cwd);
  fillCoordinator(cwd, office.coordinator);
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

// ---------- Coordenador do escritório ----------
// Um funcionário que cuida dos outros: responde aprovações e perguntas no seu lugar e faz
// rondas no quadro. Você só é chamado se ele não resolver.

const oCoordinator = document.getElementById('o-coordinator');
const oCoordinatorBox = document.getElementById('o-coordinator-box');
const oCoordinatorApprovals = document.getElementById('o-coordinator-approvals');
const oCoordinatorEvery = document.getElementById('o-coordinator-every');

function fillCoordinator(cwd, config) {
  const team = [...agents.values()].filter((a) => a.def.cwd === cwd && a.def.provider !== 'custom');
  oCoordinator.replaceChildren(new Option(t('coordinator.none'), ''), ...team.map((a) => new Option(a.def.name, a.def.id)));
  oCoordinator.value = team.some((a) => a.def.id === config?.agentId) ? config.agentId : '';
  oCoordinatorApprovals.checked = config ? config.approvals !== false : true;
  oCoordinatorEvery.value = String(config?.everyMinutes ?? 15);
  if (!oCoordinatorEvery.value) oCoordinatorEvery.value = '15';
  oCoordinatorBox.hidden = !oCoordinator.value;
}

oCoordinator.addEventListener('change', () => {
  oCoordinatorBox.hidden = !oCoordinator.value;
});

const formCoordinator = () =>
  oCoordinator.value
    ? { agentId: oCoordinator.value, approvals: oCoordinatorApprovals.checked, everyMinutes: Number(oCoordinatorEvery.value) }
    : null;

// ---------- Skills e plugins ----------
// Biblioteca (skills escritas no app, editadas nos Ajustes) e o que já está instalado no
// Claude Code e no Codex. O escritório escolhe para todos; o agente soma ou muda só para ele.

let skillLibrary = [];
let draftOfficeSkills = { library: [], toggles: {} };
let draftAgentSkills = { library: [], toggles: {} };
let agentInstalled = [];
const oSkillsLibrary = document.getElementById('o-skills-library');
const oSkillsInstalled = document.getElementById('o-skills-installed');
const fSkillsLibrary = document.getElementById('f-skills-library');
const fSkillsInstalled = document.getElementById('f-skills-installed');

const cloneSkills = (config) => ({ library: [...(config?.library || [])], toggles: { ...(config?.toggles || {}) } });
const hintLine = (text) => Object.assign(document.createElement('p'), { className: 'hint', textContent: text });

async function loadSkillLibrary() {
  skillLibrary = await window.api.skillLibrary();
  return skillLibrary;
}

// Nome e descrição de uma skill ou plugin, com uma etiqueta opcional.
function skillText(name, description, tag) {
  const box = document.createElement('span');
  box.className = 'skill-text';
  const title = Object.assign(document.createElement('span'), { className: 'mcp-name', textContent: name });
  if (tag) title.append(Object.assign(document.createElement('span'), { className: 'skill-tag', textContent: tag }));
  box.append(title);
  if (description) box.append(Object.assign(document.createElement('span'), { className: 'skill-desc', textContent: description }));
  return box;
}

// Uma caixa por skill da biblioteca. locked: as que já vêm do escritório.
function renderSkillLibrary(box, draft, locked = []) {
  if (!skillLibrary.length) return box.replaceChildren(hintLine(t('skills.libraryNone')));
  box.replaceChildren(
    ...skillLibrary.map((skill) => {
      const row = document.createElement('label');
      row.className = 'mcp-row skill-row';
      const input = document.createElement('input');
      input.type = 'checkbox';
      const fromOffice = locked.includes(skill.name);
      input.checked = fromOffice || draft.library.includes(skill.name);
      input.disabled = fromOffice;
      input.addEventListener('change', () => {
        const rest = draft.library.filter((n) => n !== skill.name);
        draft.library = input.checked ? [...rest, skill.name] : rest;
      });
      row.append(input, skillText(skill.name, skill.description, fromOffice ? t('skills.fromOffice') : ''));
      return row;
    }),
  );
}

// Um seletor por item instalado: como vem (baseState), ligado ou desligado.
function renderInstalled(box, items, draft, baseState, baseKey, emptyKey = 'skills.installedNone') {
  const list = [...items];
  for (const id of Object.keys(draft.toggles)) {
    if (list.some((i) => i.id === id) || !items.allKinds?.some((k) => id.startsWith(`${k}:`))) continue;
    const [kind, ...rest] = id.split(':');
    list.push({ id, kind, name: rest.join(':'), description: '', scope: 'gone', on: false });
  }
  if (!list.length) return box.replaceChildren(hintLine(t(emptyKey)));
  box.replaceChildren(
    ...list.map((item) => {
      const row = document.createElement('div');
      row.className = 'mcp-row';
      const head = document.createElement('div');
      head.className = 'mcp-head';
      const where = document.createElement('span');
      where.className = 'mcp-scope';
      where.textContent = `${t(`skills.kind.${item.kind}`)} · ${t(`skills.scope.${item.scope}`)}`;
      const mode = document.createElement('select');
      const state = (on) => t(on ? 'skills.on' : 'skills.off');
      mode.append(
        new Option(t(baseKey, { state: state(baseState(item)) }), ''),
        new Option(t('skills.forceOn'), 'on'),
        new Option(t('skills.forceOff'), 'off'),
      );
      mode.value = item.id in draft.toggles ? (draft.toggles[item.id] ? 'on' : 'off') : '';
      mode.addEventListener('change', () => {
        if (mode.value) draft.toggles[item.id] = mode.value === 'on';
        else delete draft.toggles[item.id];
      });
      head.append(skillText(item.name, item.description), where, mode);
      row.append(head);
      return row;
    }),
  );
}

const withKinds = (items, kinds) => Object.assign(items.filter((i) => kinds.includes(i.kind)), { allKinds: kinds });

async function loadOfficeSkills(cwd) {
  oSkillsLibrary.replaceChildren(hintLine(t('officeForm.mcpLoading')));
  oSkillsInstalled.replaceChildren();
  const [, installed] = await Promise.all([loadSkillLibrary(), window.api.installedSkills(cwd)]);
  if (editingOffice !== cwd) return;
  renderSkillLibrary(oSkillsLibrary, draftOfficeSkills);
  renderInstalled(oSkillsInstalled, withKinds(installed, ['plugin', 'skill', 'codex']), draftOfficeSkills, (i) => i.on, 'skills.default');
}

async function loadAgentSkills(cwd) {
  fSkillsLibrary.replaceChildren(hintLine(t('officeForm.mcpLoading')));
  fSkillsInstalled.replaceChildren();
  const [, installed] = await Promise.all([loadSkillLibrary(), cwd ? window.api.installedSkills(cwd) : []]);
  if (formCwd !== cwd) return;
  agentInstalled = installed;
  paintAgentSkills();
}

// O que aparece depende da ferramenta: o Claude tem plugins e skills, o Codex só skills.
function paintAgentSkills() {
  const office = (formCwd && officeOf(formCwd).skills) || { library: [], toggles: {} };
  renderSkillLibrary(fSkillsLibrary, draftAgentSkills, office.library || []);
  const provider = fProvider.value;
  const kinds = provider === 'codex' ? ['codex'] : provider === 'claude' ? ['plugin', 'skill'] : [];
  const base = (item) => (item.id in (office.toggles || {}) ? office.toggles[item.id] : item.on);
  renderInstalled(fSkillsInstalled, withKinds(agentInstalled, kinds), draftAgentSkills, base, 'skills.asOffice', kinds.length ? 'skills.installedNone' : 'skills.customNone');
}

// ---------- Biblioteca nos Ajustes ----------

const sSkills = document.getElementById('s-skills');
const sSkillEditor = document.getElementById('s-skill-editor');
const sSkillName = document.getElementById('s-skill-name');
const sSkillDescription = document.getElementById('s-skill-description');
const sSkillBody = document.getElementById('s-skill-body');
const sSkillDelete = document.getElementById('s-skill-delete');
const sSkillNew = document.getElementById('s-skill-new');
let editingSkill = null; // nome da skill aberta no editor ('' = nova)

function renderSettingsSkills() {
  if (!skillLibrary.length) return sSkills.replaceChildren(hintLine(t('skills.libraryEmpty')));
  sSkills.replaceChildren(
    ...skillLibrary.map((skill) => {
      const row = document.createElement('div');
      row.className = 'mcp-row skill-row';
      const edit = Object.assign(document.createElement('button'), { type: 'button', textContent: t('skills.edit') });
      edit.addEventListener('click', () => openSkillEditor(skill));
      row.append(skillText(skill.name, skill.description), edit);
      return row;
    }),
  );
}

function openSkillEditor(skill) {
  editingSkill = skill ? skill.name : '';
  sSkillName.value = skill?.name || '';
  sSkillDescription.value = skill?.description || '';
  sSkillBody.value = skill?.body || '';
  sSkillDelete.hidden = !skill;
  sSkillEditor.hidden = false;
  sSkillNew.hidden = true;
  sSkillName.focus();
}

function closeSkillEditor() {
  editingSkill = null;
  sSkillEditor.hidden = true;
  sSkillNew.hidden = false;
}

sSkillNew.addEventListener('click', () => openSkillEditor(null));
document.getElementById('s-skill-cancel').addEventListener('click', closeSkillEditor);

// Enter num campo do editor não pode salvar os Ajustes.
for (const input of [sSkillName, sSkillDescription]) {
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') ev.preventDefault();
  });
}

document.getElementById('s-skill-save').addEventListener('click', async () => {
  const result = await window.api.saveSkill({
    name: sSkillName.value,
    description: sSkillDescription.value,
    body: sSkillBody.value,
    previous: editingSkill || undefined,
  });
  if (result.error) {
    alert(t(`skills.error.${result.error}`));
    return (result.error === 'description' ? sSkillDescription : sSkillName).focus();
  }
  await reloadAfterSkillChange();
  closeSkillEditor();
});

sSkillDelete.addEventListener('click', async () => {
  if (!editingSkill || !confirm(t('skills.deleteConfirm', { name: editingSkill }))) return;
  await window.api.deleteSkill(editingSkill);
  await reloadAfterSkillChange();
  closeSkillEditor();
});

// Renomear ou apagar muda as escolhas dos escritórios e agentes: busca de novo.
async function reloadAfterSkillChange() {
  await loadSkillLibrary();
  renderSettingsSkills();
  const { offices: fresh } = await window.api.listOffices();
  Object.assign(offices, fresh);
  for (const def of await window.api.listAgents()) {
    const agent = agents.get(def.id);
    if (agent) agent.def.skills = def.skills;
  }
}

function closeOfficeForm() {
  officeModal.classList.add('hidden');
  editingOffice = null;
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
  const importedRules = officeRulesImport.imported();
  if (importedRules.length && !confirm(t('officeForm.rulesImportConfirm', { count: importedRules.length }))) return;
  const { office, affected, projectError } = await window.api.updateOffice(cwd, {
    name: oName.value,
    description: oDesc.value,
    setupScript: oSetup.value,
    runScript: oRun.value,
    autoQueue: oAutoQueue.checked,
    jira: { project: oJiraProject.value, jql: oJiraJql.value, doneStatus: oJiraDone.value },
    hours,
    look: draftRoom,
    mcpAccess: draftMcp,
    toolRules: oRules.value,
    skills: draftOfficeSkills,
    coordinator: formCoordinator(),
    removeFromProject: importedRules,
  });
  offices[cwd] = office;
  closeOfficeForm();
  layoutSidebar();
  OfficeMap.refresh();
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
const sBlink = document.getElementById('s-blink');
const sBadge = document.getElementById('s-badge');
const sBounce = document.getElementById('s-bounce');
const sNotify = document.getElementById('s-notify');
const sLanguage = document.getElementById('s-language');
const sVisibility = document.getElementById('s-visibility');
const sNotesAccess = document.getElementById('s-notes-access');
const sKeepAwake = document.getElementById('s-keep-awake');
const sWorktreeDefault = document.getElementById('s-worktree-default');
const sWorktreeDir = document.getElementById('s-worktree-dir');
const sBranchPrefix = document.getElementById('s-branch-prefix');
const sPrDraft = document.getElementById('s-pr-draft');
const sCheckpoints = document.getElementById('s-checkpoints');
const sCheckpointsKeep = document.getElementById('s-checkpoints-keep');
let draftWorktreeDir = ''; // '' = pasta padrão, dentro dos dados do app
const sRemote = document.getElementById('s-remote');
const sJiraSite = document.getElementById('s-jira-site');
const sJiraEmail = document.getElementById('s-jira-email');
const sJiraToken = document.getElementById('s-jira-token');
const sJiraStatus = document.getElementById('s-jira-status');
const sJiraDisconnect = document.getElementById('s-jira-disconnect');

async function loadJiraSettings() {
  const info = await window.api.jiraGet();
  sJiraSite.value = info.site;
  sJiraEmail.value = info.email;
  sJiraToken.value = '';
  sJiraToken.placeholder = info.hasToken ? t('jira.tokenSaved') : '';
  sJiraDisconnect.hidden = !info.hasToken;
  sJiraStatus.className = 'hint';
  sJiraStatus.textContent = !info.canEncrypt ? t('jira.error.noEncryption') : info.hasToken ? t('jira.connected') : t('jira.notConnected');
}

document.getElementById('s-jira-connect').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  sJiraStatus.className = 'hint';
  sJiraStatus.textContent = t('jira.connecting');
  const result = await window.api.jiraConnect({ site: sJiraSite.value, email: sJiraEmail.value, token: sJiraToken.value });
  btn.disabled = false;
  if (result.ok) {
    await loadJiraSettings();
    sJiraStatus.textContent = t('jira.connectedAs', { name: result.name });
  } else {
    sJiraStatus.className = 'hint failed';
    sJiraStatus.textContent = t(`jira.error.${result.error}`) + (result.detail ? ` (${result.detail})` : '');
  }
});

sJiraDisconnect.addEventListener('click', async () => {
  if (!confirm(t('jira.disconnectConfirm'))) return;
  await window.api.jiraDisconnect();
  loadJiraSettings();
});
document.querySelector('[data-pane="jira"] a.external').addEventListener('click', (ev) => {
  ev.preventDefault();
  window.api.openExternal(ev.currentTarget.href);
});
const remoteStatusEl = document.getElementById('remote-status');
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

function fillSettingsForm(s) {
  fillLanguages();
  sLanguage.value = s.language;
  sCommand.value = s.agentCommand;
  sCodexCommand.value = s.codexCommand;
  sCustomCommand.value = s.customCommand;
  sProvider.value = s.defaultProvider;
  sVisibility.value = s.agentVisibility;
  sNotesAccess.value = s.notesAccess;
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
  sRemote.checked = s.remoteEnabled;
  sKeepAwake.checked = s.keepAwake;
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
  closeSkillEditor();
  loadSkillLibrary().then(renderSettingsSkills);
  window.api.remoteStatus().then(renderRemoteStatus);
  loadJiraSettings();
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
      notesAccess: sNotesAccess.value,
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
      remoteEnabled: sRemote.checked,
      keepAwake: sKeepAwake.checked,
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

// ---------- Acesso pelo celular ----------

// Situação da conexão com o servidor de pareamento e o QR code.
function renderRemoteStatus(status) {
  const state = document.createElement('div');
  state.className = 'remote-state';
  if (status.signal === 'online') {
    state.classList.add('on');
    state.textContent = status.clients ? t('remote.onWithClients', { count: status.clients }) : t('remote.on');
  } else if (status.signal === 'offline' || status.signal === 'idTaken') {
    state.classList.add('error');
    state.textContent = t(`remote.signal.${status.signal}`);
  } else {
    state.textContent = status.enabled ? t('remote.starting') : t('remote.off');
  }
  const links = document.createElement('div');
  links.className = 'remote-links';
  if (status.qr) {
    const box = document.createElement('div');
    box.className = 'remote-link';
    const img = document.createElement('img');
    img.src = status.qr;
    img.alt = t('remote.qrAlt');
    const addr = document.createElement('span');
    addr.className = 'addr';
    addr.textContent = status.page.replace(/^https?:\/\//, '');
    box.append(img, addr);
    links.append(box);
  }
  remoteStatusEl.replaceChildren(state, links);
}

// Liga e desliga na hora, para o QR code aparecer sem fechar os ajustes.
async function saveRemoteSettings() {
  setSettings(await window.api.saveSettings({ remoteEnabled: sRemote.checked }));
}
sRemote.addEventListener('change', saveRemoteSettings);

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
sCheckpoints.addEventListener('change', () => (sCheckpointsKeep.disabled = !sCheckpoints.checked));

window.api.onRemoteStatus((status) => {
  if (!settingsModal.classList.contains('hidden')) renderRemoteStatus(status);
});

document.getElementById('s-remote-rotate').addEventListener('click', async () => {
  if (!confirm(t('remote.rotateConfirm'))) return;
  renderRemoteStatus(await window.api.rotateRemoteToken());
});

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

// ---------- Busca no histórico (conversas e cards) ----------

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
      icon.textContent = hit.kind === 'card' ? '🗂' : hit.role === 'user' ? '💬' : '🤖';
      const main = document.createElement('div');
      main.className = 'sr-main';
      const text = document.createElement('div');
      text.className = 'sr-name';
      paintName(text, hit.kind === 'card' ? hit.title : hit.snippet, query);
      const meta = document.createElement('div');
      meta.className = 'sr-meta';
      if (hit.kind === 'card') {
        meta.textContent = [t('search.card', { office: officeOf(hit.cwd).name }), hit.snippet].filter(Boolean).join(' · ');
      } else {
        const who = hit.role === 'user' ? t('search.youTo', { name: agent?.def.name || '?' }) : agent?.def.name || '?';
        meta.textContent = [who, whenLabel(hit.at)].filter(Boolean).join(' · ');
      }
      main.append(text, meta);
      row.append(icon, main);
      const open = () => {
        closeSearch({ clear: true });
        searchInput.blur();
        if (hit.kind === 'card') openBoard(hit.cwd);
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

// ---------- Quadro de tarefas (um por escritório) ----------

const boardEl = document.getElementById('board');
const boardColumnsEl = document.getElementById('board-columns');
const cardSlot = document.createElement('div');
cardSlot.className = 'card-slot';
const boardAdd = document.createElement('input');
boardAdd.id = 'board-add';
boardAdd.type = 'text';
boardAdd.maxLength = 300;
boardAdd.autocomplete = 'off';

let boardCwd = null; // pasta do quadro aberto
let boardAgent = null; // id do funcionário quando o quadro mostra só as tarefas dele
let boardCards = [];
const boardFilters = new Map(); // cwd -> ids dos agentes escolhidos no filtro (vazio = todos)
let draggingCard = null; // id do card sendo arrastado
const startingCards = new Set(); // ids dos cards sendo entregues ao agente (pode levar até 45 s)

// Terminal e tela de ausência ficam atrás da memória; inert impede que peguem o foco e o teclado.
function setBackgroundInert(on) {
  termsEl.inert = on;
  awayEl.inert = on;
  emptyEl.inert = on;
}

function paintBoardButtons() {
  for (const [cwd, section] of officeEls) section.classList.toggle('board-open', cwd === boardCwd);
}

// O quadro fica na aba Tarefas do painel do escritório.
function openBoard(cwd) {
  closeMenu();
  OfficeHub.open(cwd, 'tasks');
}

async function mountBoard(container, cwd) {
  if (boardEl.parentElement !== container) container.replaceChildren(boardEl);
  if (boardCwd === cwd) return refreshBoard();
  boardCwd = cwd;
  boardAgent = null;
  boardCards = [];
  boardAdd.value = '';
  boardEl.classList.remove('hidden');
  if (!officeEls.has(cwd)) layoutSidebar();
  paintBoardButtons();
  renderBoard();
  const cards = await window.api.listCards(cwd);
  if (boardCwd !== cwd) return;
  boardCards = cards;
  renderBoard();
}

function closeBoard() {
  if (!boardCwd) return;
  boardCwd = null;
  boardAgent = null;
  boardFilterOpen = false;
  boardEl.classList.add('hidden');
  hubPartsEl.append(boardEl);
  layoutSidebar(); // um escritório vazio pode ter ficado sem nada
  paintBoardButtons();
}

// Mudou algo fora do quadro (agente, escritório, idioma). Um card em edição se repinta ao terminar.
function refreshBoard() {
  if (!boardCwd) return;
  if (!draggingCard && !boardEl.querySelector('.card-edit')) renderBoard();
}

// Aplica a resposta de uma alteração no quadro, se ele continua aberto na mesma pasta.
async function boardDo(request) {
  const cwd = boardCwd;
  const cards = await request;
  if (boardCwd !== cwd) return;
  boardCards = cards;
  renderBoard();
}

function editCard(el, card) {
  el.draggable = false;
  const box = document.createElement('textarea');
  box.className = 'card-edit';
  box.rows = 3;
  box.maxLength = 300;
  box.value = card.title;
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const title = box.value.trim();
    if (save && title && title !== card.title) boardDo(window.api.renameCard(boardCwd, card.id, title));
    else renderBoard();
  };
  box.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === 'Escape') {
      ev.stopPropagation();
      finish(false);
    }
  });
  box.addEventListener('blur', () => finish(true));
  el.replaceChildren(box);
  box.focus();
  box.select();
}

// Um clique abre a tarefa; espera um pouco porque dois cliques renomeiam o card.
const CARD_CLICK_MS = 250;
let cardClickTimer = null;
const cardModal = document.getElementById('card-modal');
const cardForm = document.getElementById('card-form');
const cName = document.getElementById('c-name');
const cDetails = document.getElementById('c-details');
const cRepeat = document.getElementById('c-repeat');
const cTrigger = document.getElementById('c-trigger');
const cSchedule = document.getElementById('c-schedule');
const cEvery = document.getElementById('c-every');
const cUnit = document.getElementById('c-unit');
const cNext = document.getElementById('c-next');
const cHandoff = document.getElementById('c-handoff');
const cJira = document.getElementById('c-jira');
const cJiraLink = document.getElementById('c-jira-link');
const cExtras = document.getElementById('c-extras');
const cSave = document.getElementById('c-save');
cJiraLink.addEventListener('click', (ev) => {
  ev.preventDefault();
  if (cJiraLink.dataset.url) window.api.openExternal(cJiraLink.dataset.url);
});
let draftHandoff = []; // ids dos próximos (ou 'me'), na ordem

// Passagem de bastão: uma lista de "e depois para", cada etapa um seletor. A última vazia
// acrescenta mais uma; "Você" encerra a lista.
function renderHandoff() {
  const cwd = openedCard?.cwd || boardCwd;
  const team = [...agents.values()].filter((a) => a.def.cwd === cwd);
  const steps = [...draftHandoff];
  if (steps.length < 4 && steps[steps.length - 1] !== 'me') steps.push('');
  cHandoff.replaceChildren(
    ...steps.map((value, i) => {
      const row = document.createElement('div');
      row.className = 'handoff-step';
      const lead = document.createElement('span');
      lead.className = 'handoff-arrow';
      lead.textContent = i === 0 ? t('board.handoffFirst') : t('board.handoffThen');
      const select = document.createElement('select');
      select.append(new Option(i === 0 ? t('board.handoffNone') : t('board.handoffStop'), ''));
      for (const a of team) select.append(new Option(a.def.name, a.def.id));
      select.append(new Option(t('board.handoffMe', { name: meName() }), 'me'));
      select.value = value;
      select.addEventListener('change', () => {
        draftHandoff = select.value ? [...draftHandoff.slice(0, i), select.value] : draftHandoff.slice(0, i);
        renderHandoff();
      });
      row.append(lead, select);
      return row;
    }),
  );
}
let openedCard = null; // { cwd, id, title, details, recurrence, repeat, nextInput } como estava ao abrir
let autoNext = false; // a próxima execução acompanha o intervalo até você escolher uma

const UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 };

// Formato do <input type="datetime-local">, no horário local.
function localInput(ms) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const repeatSnapshot = () => JSON.stringify([cRepeat.checked, cEvery.value, cUnit.value, cNext.value, cTrigger.value, draftHandoff]);

function suggestNext() {
  const every = Number(cEvery.value);
  if (autoNext && every >= 1) cNext.value = localInput(Date.now() + every * UNIT_MS[cUnit.value]);
}

cRepeat.addEventListener('change', () => {
  cSchedule.hidden = !cRepeat.checked;
  if (cRepeat.checked) suggestNext();
});
cEvery.addEventListener('input', suggestNext);
cUnit.addEventListener('change', suggestNext);
cNext.addEventListener('input', () => {
  autoNext = false;
});

function formRecurrence() {
  if (!cRepeat.checked) return null;
  // Sem mexer no campo vale o valor exato de antes: ele não guarda os segundos.
  const untouched = cNext.value === openedCard.nextInput;
  const chosen = cNext.value ? new Date(cNext.value).toISOString() : null;
  return { every: Number(cEvery.value), unit: cUnit.value, nextRunAt: untouched ? openedCard.recurrence?.nextRunAt : chosen };
}

async function openCardForm(card) {
  const cwd = boardCwd;
  if (!cwd) return;
  const details = card.hasDetails ? await window.api.getCardDetails(cwd, card.id) : '';
  if (boardCwd !== cwd) return;
  const rec = card.recurrence;
  cName.value = card.title;
  cDetails.value = details;
  cRepeat.checked = !!rec;
  cSchedule.hidden = !rec;
  cEvery.value = rec?.every ?? 1;
  cUnit.value = rec?.unit ?? 'days';
  cNext.value = rec ? localInput(new Date(rec.nextRunAt).getTime()) : '';
  cTrigger.value = card.trigger?.type || '';
  draftHandoff = [...(card.handoff || [])];
  autoNext = !rec;
  // Card do Jira: só para ler; o conteúdo muda lá.
  const fromJira = !!card.jira;
  cJira.hidden = !fromJira;
  cJiraLink.textContent = fromJira ? `${card.jira.key} ↗` : '';
  cJiraLink.dataset.url = fromJira ? card.jira.url : '';
  cName.readOnly = fromJira;
  cDetails.readOnly = fromJira;
  cExtras.hidden = fromJira;
  cSave.hidden = fromJira;
  openedCard = { cwd, id: card.id, title: card.title, details, recurrence: rec, repeat: repeatSnapshot(), nextInput: cNext.value };
  renderHandoff();
  cardModal.classList.remove('hidden');
  cDetails.focus();
}

function closeCardForm() {
  const changed = cName.value !== openedCard.title || cDetails.value !== openedCard.details || repeatSnapshot() !== openedCard.repeat;
  if (changed && !confirm(t('confirm.discardCard'))) return;
  hideCardForm();
}

function hideCardForm() {
  cardModal.classList.add('hidden');
  openedCard = null;
  boardAdd.focus();
}

cardForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const title = cName.value.trim();
  if (!title) return cName.focus();
  const { cwd, id } = openedCard;
  try {
    const cards = await window.api.saveCard(cwd, id, {
      title,
      details: cDetails.value,
      recurrence: formRecurrence(),
      trigger: cTrigger.value ? { type: cTrigger.value } : null,
      handoff: draftHandoff,
    });
    if (boardCwd === cwd) {
      boardCards = cards;
      renderBoard();
    }
    hideCardForm();
  } catch (err) {
    console.error('falha ao salvar a tarefa', err);
    alert(t('board.saveError')); // o formulário continua aberto para não perder o texto
  }
});

document.getElementById('c-cancel').addEventListener('click', closeCardForm);
cardModal.addEventListener('mousedown', (ev) => {
  if (ev.target === cardModal) closeCardForm();
});

// Entrega o card ao agente da coluna. Agente fora do escritório inicia primeiro, por isso a espera.
async function startCard(card, agent) {
  const cwd = boardCwd;
  startingCards.add(card.id);
  renderBoard();
  const { cards, error } = await window.api.startCard(cwd, card.id);
  startingCards.delete(card.id);
  if (boardCwd === cwd) {
    boardCards = cards;
    refreshBoard();
  }
  if (error) alert(t(`board.startError.${error}`, { name: agent.def.name }));
}

// Hora futura: whenLabel só sabe falar do passado.
function nextRunLabel(iso) {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return t('when.today', { time: hm });
  return `${d.toLocaleDateString(i18n.locale, { day: '2-digit', month: '2-digit' })} ${hm}`;
}

function renderCardRepeat(card, agent) {
  const rec = card.recurrence;
  const box = document.createElement('div');
  box.className = 'card-repeat';
  box.title = rec.lastRunAt ? t('board.repeatLast', { when: whenLabel(rec.lastRunAt) }) : t('board.repeatNever');
  const every = document.createElement('span');
  every.className = 'card-repeat-every';
  every.textContent = `↻ ${t(`board.every.${rec.unit}`, { n: rec.every })}`;
  const status = document.createElement('span');
  status.className = 'card-repeat-status';
  if (!agent) {
    status.textContent = t('board.repeatPaused');
  } else if (rec.lastError) {
    status.classList.add('failed');
    status.textContent = t(`board.startError.${rec.lastError}`, { name: agent.def.name });
  } else if (new Date(rec.nextRunAt).getTime() <= Date.now()) {
    status.textContent = t('board.repeatWaiting');
  } else {
    status.textContent = t('board.repeatNextAt', { when: nextRunLabel(rec.nextRunAt) });
  }
  box.append(every, status);
  return box;
}

const RUN_ICONS = { queued: '⏳', running: '⚙️', waiting: '✋', review: '✅', stopped: '⏹' };

// Estado da execução acompanhada: o app atualiza pelos hooks enquanto o agente trabalha.
function renderCardRun(card) {
  const pill = document.createElement('span');
  pill.className = `card-run ${card.run.state}`;
  pill.textContent = `${RUN_ICONS[card.run.state] || ''} ${t(`board.run.${card.run.state}`)}`;
  pill.title = whenLabel(card.run.at);
  if (card.run.tokens) pill.textContent += ` · ${t('usage.tokens', { n: shortTokens(card.run.tokens) })}`;
  return pill;
}

// Gatilho do GitHub: o tipo e como está (esperando evento, eventos na fila, erro).
// Passagem de bastão no card: "depois → Ana → Você", ou a entrega esperando o próximo ficar livre.
function renderCardHandoff(card) {
  const box = document.createElement('div');
  box.className = 'card-handoff';
  const nameOf = (step) => (step === 'me' ? meName() : agents.get(step)?.def.name || '?');
  const parts = [];
  if (card.handoffNote) parts.push(t('board.handoffWaiting'));
  if (card.handoff?.length) parts.push(`${t('board.handoffNext')} ${card.handoff.map(nameOf).join(' → ')}`);
  box.textContent = `🔁 ${parts.join(' · ')}`;
  box.title = t('board.handoffHint');
  return box;
}

function renderCardTrigger(card, agent) {
  const tr = card.trigger;
  const box = document.createElement('div');
  box.className = 'card-repeat';
  const what = document.createElement('span');
  what.className = 'card-repeat-every';
  what.textContent = `⚡ ${t(`board.trigger.${tr.type}`)}`;
  const status = document.createElement('span');
  status.className = 'card-repeat-status';
  if (!agent) status.textContent = t('board.repeatPaused');
  else if (tr.lastError) {
    status.classList.add('failed');
    status.textContent = t(`board.triggerError.${tr.lastError}`, { name: agent.def.name });
  } else if (tr.pending?.length) status.textContent = t('board.triggerPending', { count: tr.pending.length });
  else if (!tr.seen) status.textContent = t('board.triggerFirst');
  else status.textContent = t('board.triggerWatching');
  box.title = tr.checkedAt ? t('board.triggerChecked', { when: whenLabel(tr.checkedAt) }) : '';
  box.append(what, status);
  return box;
}

function renderCardStart(card, agent) {
  if (card.run && !card.recurrence && !card.trigger) return renderCardRun(card);
  if (card.startedAt && !card.recurrence) {
    const done = document.createElement('span');
    done.className = 'card-started';
    done.textContent = `▶ ${t('board.started')}`;
    done.title = t('board.startedWhen', { when: whenLabel(card.startedAt) });
    return done;
  }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'card-start';
  btn.disabled = startingCards.has(card.id);
  const idleLabel = card.recurrence ? t('board.runNow') : t('board.start');
  btn.textContent = btn.disabled ? t('board.starting') : `▶ ${idleLabel}`;
  btn.addEventListener('click', () => startCard(card, agent));
  return btn;
}

// Selo com a chave da issue (abre no Jira) e, se for o caso, o aviso de erro ou de fora do filtro.
function renderCardJira(card) {
  const box = document.createElement('div');
  box.className = 'card-jira-row';
  const link = document.createElement('a');
  link.className = 'card-jira';
  link.href = card.jira.url;
  link.textContent = card.jira.key;
  link.title = [t('jira.open'), card.jira.status?.name].filter(Boolean).join(' · ');
  link.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    window.api.openExternal(card.jira.url);
  });
  box.append(link);
  const note = card.jira.error ? t(`jira.error.${card.jira.error}`) : card.jira.gone ? t('jira.gone') : '';
  if (note) {
    const warn = document.createElement('span');
    warn.className = `card-jira-warn${card.jira.error ? ' failed' : ''}`;
    warn.textContent = note;
    box.append(warn);
  }
  return box;
}

function renderCard(card, agent) {
  const starting = startingCards.has(card.id);
  const el = document.createElement('div');
  el.className = 'card';
  el.draggable = !starting;
  el.dataset.id = card.id;
  const text = document.createElement('span');
  text.className = 'card-text';
  text.textContent = card.title;
  el.title = card.jira ? t('jira.cardHint') : t('board.editHint');
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'card-delete';
  del.textContent = '×';
  del.title = t('board.delete');
  del.addEventListener('click', () => {
    if (confirm(t('confirm.deleteCard', { title: card.title }))) boardDo(window.api.deleteCard(boardCwd, card.id));
  });
  del.hidden = starting || (card.jira && !card.jira.gone); // card do Jira só sai quando sai do filtro
  el.append(text, del);
  if (card.jira) el.appendChild(renderCardJira(card));
  if (card.hasDetails) {
    const mark = document.createElement('span');
    mark.className = 'card-details-mark';
    mark.title = t('board.hasDetails');
    mark.setAttribute('aria-label', t('board.hasDetails'));
    mark.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h6" /></svg>';
    el.appendChild(mark);
  }
  if (card.from) {
    const from = document.createElement('span');
    from.className = 'card-from';
    from.textContent = t('board.from', { name: card.from });
    el.appendChild(from);
  }
  if (card.handoff?.length || card.handoffNote) el.appendChild(renderCardHandoff(card));
  if (card.recurrence) el.appendChild(renderCardRepeat(card, agent));
  if (card.trigger) el.appendChild(renderCardTrigger(card, agent));
  if (agent) el.appendChild(renderCardStart(card, agent));
  else if (card.run) el.appendChild(renderCardRun(card));
  if ((card.recurrence || card.trigger) && card.run && agent) el.appendChild(renderCardRun(card));
  const ignoresClick = (ev) => starting || ev.target.closest('button, a, .card-edit');
  el.addEventListener('click', (ev) => {
    if (ignoresClick(ev) || ev.detail !== 1) return;
    clearTimeout(cardClickTimer);
    cardClickTimer = setTimeout(() => openCardForm(card), CARD_CLICK_MS);
  });
  el.addEventListener('dblclick', (ev) => {
    if (ignoresClick(ev) || card.jira) return; // o título do Jira não muda aqui
    clearTimeout(cardClickTimer);
    editCard(el, card);
  });
  el.addEventListener('dragstart', (ev) => {
    draggingCard = card.id;
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', '');
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', () => {
    const cancelled = !!draggingCard; // soltar numa coluna já limpa isto
    draggingCard = null;
    el.classList.remove('dragging');
    clearCardDrop();
    if (cancelled) refreshBoard(); // pode ter chegado alguma mudança durante o arraste
  });
  return el;
}

function clearCardDrop() {
  cardSlot.remove();
  for (const col of boardColumnsEl.querySelectorAll('.drop-target')) col.classList.remove('drop-target');
}

// Primeiro card abaixo do ponteiro: o card solto entra antes dele.
function cardBelow(list, y) {
  return [...list.querySelectorAll('.card:not(.dragging)')].find((c) => {
    const r = c.getBoundingClientRect();
    return y < r.top + r.height / 2;
  });
}

function setupColumnDrop(col, list, column) {
  col.addEventListener('dragover', (ev) => {
    if (!draggingCard) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    if (!col.classList.contains('drop-target')) {
      clearCardDrop();
      col.classList.add('drop-target');
    }
    const below = cardBelow(list, ev.clientY) || null;
    if (cardSlot.parentElement !== list || cardSlot.nextElementSibling !== below) list.insertBefore(cardSlot, below);
  });
  col.addEventListener('dragleave', (ev) => {
    if (draggingCard && !col.contains(ev.relatedTarget)) clearCardDrop();
  });
  col.addEventListener('drop', (ev) => {
    if (!draggingCard) return;
    ev.preventDefault();
    const id = draggingCard;
    const below = cardBelow(list, ev.clientY);
    draggingCard = null;
    clearCardDrop();
    boardDo(window.api.moveCard(boardCwd, id, column, below?.dataset.id));
  });
}

function renderColumn({ id, title, agent, role, avatar }, cards) {
  const col = document.createElement('section');
  col.className = 'board-column';
  col.dataset.column = id;
  const head = document.createElement('header');
  if (avatar) {
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = avatar;
    head.appendChild(img);
  }
  const name = document.createElement('span');
  name.className = 'column-name';
  name.textContent = title;
  name.title = title;
  const label = document.createElement('div');
  label.className = 'column-label';
  label.appendChild(name);
  if (role) {
    const roleEl = document.createElement('span');
    roleEl.className = 'column-role';
    roleEl.textContent = role;
    roleEl.title = role;
    label.appendChild(roleEl);
  }
  const count = document.createElement('span');
  count.className = 'column-count';
  count.textContent = cards.length;
  head.append(label, count);
  const list = document.createElement('div');
  list.className = 'cards';
  list.append(...cards.map((card) => renderCard(card, agent)));
  col.append(head, list);
  setupColumnDrop(col, list, id);
  return col;
}

let boardFilterOpen = false;

function setBoardFilterOpen(open) {
  boardFilterOpen = open;
  const root = document.getElementById('board-filter');
  root.querySelector('.filter-button')?.setAttribute('aria-expanded', String(open));
  root.querySelector('.filter-panel')?.toggleAttribute('hidden', !open);
}

function filterOption(key, label, checked, onChange, { avatar, profession } = {}) {
  const row = document.createElement('label');
  row.className = 'filter-option';
  row.title = profession ? `${label} · ${profession}` : label;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = checked;
  box.dataset.key = key;
  box.addEventListener('change', onChange);
  row.appendChild(box);
  if (avatar) {
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = avatar;
    row.appendChild(img);
  }
  const text = document.createElement('span');
  text.className = 'filter-option-text';
  const name = document.createElement('span');
  name.className = 'filter-option-name';
  name.textContent = label;
  text.appendChild(name);
  if (profession) {
    const role = document.createElement('span');
    role.className = 'filter-option-role';
    role.textContent = profession;
    text.appendChild(role);
  }
  row.appendChild(text);
  return row;
}

// Botão que abre uma caixinha com um checkbox por agente, como no Jira.
// Nenhum marcado é o mesmo que todos: o quadro mostra todas as colunas.
function renderBoardFilter(assignees, selected) {
  const root = document.getElementById('board-filter');
  const focused = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'filter-button';
  button.dataset.key = 'button';
  button.setAttribute('aria-haspopup', 'true');
  button.setAttribute('aria-expanded', String(boardFilterOpen));
  button.classList.toggle('active', selected.size > 0);
  const label = document.createElement('span');
  label.textContent = t('board.filter');
  button.appendChild(label);
  if (selected.size) {
    const badge = document.createElement('span');
    badge.className = 'filter-count';
    badge.textContent = selected.size;
    button.appendChild(badge);
  }
  const caret = document.createElement('span');
  caret.className = 'filter-caret';
  caret.textContent = '▾';
  button.appendChild(caret);
  button.addEventListener('click', () => setBoardFilterOpen(!boardFilterOpen));

  const panel = document.createElement('div');
  panel.className = 'filter-panel';
  panel.hidden = !boardFilterOpen;
  panel.append(
    filterOption('all', t('board.filterAll'), selected.size === 0, () => {
      selected.clear();
      renderBoard();
    }),
    ...assignees.map((c) =>
      filterOption(
        c.id,
        c.title,
        selected.has(c.id),
        () => {
          if (!selected.delete(c.id)) selected.add(c.id);
          if (selected.size === assignees.length) selected.clear();
          renderBoard();
        },
        { avatar: c.avatar, profession: c.role },
      ),
    ),
  );

  root.replaceChildren(button, panel);
  if (focused) root.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

document.addEventListener('mousedown', (ev) => {
  if (boardFilterOpen && !document.getElementById('board-filter').contains(ev.target)) setBoardFilterOpen(false);
});

function renderBoard() {
  const office = officeOf(boardCwd);
  const owner = boardAgent ? agents.get(boardAgent) : null;
  if (boardAgent && owner?.def.cwd !== boardCwd) boardAgent = null; // saiu do escritório
  document.getElementById('board-title').textContent = owner ? owner.def.name : office.name;
  const boardPath = document.getElementById('board-path');
  boardPath.textContent = owner ? t('board.agentTasks') : tildify(boardCwd);
  boardPath.title = owner ? '' : boardCwd;
  const toOffice = document.getElementById('board-to-office');
  toOffice.hidden = !owner;
  toOffice.textContent = `← ${t('board.toOffice')}`;
  const ownerAvatar = document.getElementById('board-avatar');
  ownerAvatar.hidden = !owner;
  if (owner) ownerAvatar.src = owner.item.querySelector('.avatar img').src;
  if (owner) return renderAgentBoard(owner);

  // Quem pode receber tarefas: os agentes da pasta e o humano, que não pertence a
  // nenhuma pasta e por isso aparece em todos os quadros.
  const assignees = [
    { id: 'me', title: `${meName()} (${t('board.meTag')})`, role: t('me.role'), avatar: meAvatarSrc },
    ...(groupedAgents().get(boardCwd) || []).map((agent) => ({
      id: agent.def.id,
      title: agent.def.name,
      agent,
      role: agent.def.profession,
      avatar: agent.item.querySelector('.avatar img').src,
    })),
  ];
  if (!boardFilters.has(boardCwd)) boardFilters.set(boardCwd, new Set());
  const selected = boardFilters.get(boardCwd);
  for (const id of selected) if (!assignees.some((c) => c.id === id)) selected.delete(id); // saiu da pasta
  renderBoardFilter(assignees, selected);

  const todo = { id: 'todo', title: t('board.todo') };
  const done = { id: 'done', title: t('board.done') };
  // Card de um agente que saiu conta como To-do. O filtro só esconde colunas, então
  // a conta usa todos os agentes da pasta.
  const known = new Set([todo, ...assignees, done].map((c) => c.id));
  const columnOf = (card) => (known.has(card.column) ? card.column : 'todo');
  const visible = [todo, ...assignees.filter((c) => !selected.size || selected.has(c.id)), done];

  const scroll = new Map([...boardColumnsEl.querySelectorAll('.board-column')].map((c) => [c.dataset.column, c.querySelector('.cards').scrollTop]));
  const hadFocus = document.activeElement === boardAdd;
  boardColumnsEl.replaceChildren(
    ...visible.map((column) => renderColumn(column, boardCards.filter((card) => columnOf(card) === column.id))),
  );
  for (const col of boardColumnsEl.children) col.querySelector('.cards').scrollTop = scroll.get(col.dataset.column) || 0;
  boardAdd.placeholder = t('board.add');
  boardColumnsEl.querySelector('[data-column="todo"]').appendChild(boardAdd);
  if (hadFocus) boardAdd.focus();
}

// Só as tarefas de um funcionário: a coluna dele e as concluídas por ele.
function renderAgentBoard(owner) {
  setBoardFilterOpen(false);
  document.getElementById('board-filter').replaceChildren();
  const id = owner.def.id;
  const column = { id, title: owner.def.name, agent: owner, role: owner.def.profession, avatar: owner.item.querySelector('.avatar img').src };
  const done = { id: 'done', title: t('board.done') };
  const scroll = new Map([...boardColumnsEl.querySelectorAll('.board-column')].map((c) => [c.dataset.column, c.querySelector('.cards').scrollTop]));
  const hadFocus = document.activeElement === boardAdd;
  boardColumnsEl.replaceChildren(
    renderColumn(column, boardCards.filter((card) => card.column === id)),
    renderColumn(done, boardCards.filter((card) => card.column === 'done' && card.doneBy === id)),
  );
  for (const col of boardColumnsEl.children) col.querySelector('.cards').scrollTop = scroll.get(col.dataset.column) || 0;
  boardAdd.placeholder = t('board.add');
  boardColumnsEl.querySelector(`[data-column="${CSS.escape(id)}"]`).appendChild(boardAdd);
  if (hadFocus) boardAdd.focus();
}

document.getElementById('board-to-office').addEventListener('click', () => boardCwd && openBoard(boardCwd));

boardAdd.addEventListener('keydown', async (ev) => {
  if (ev.key !== 'Enter' || ev.isComposing) return;
  ev.preventDefault();
  const title = boardAdd.value.trim();
  if (!title) return;
  boardAdd.value = '';
  const cwd = boardCwd;
  const owner = boardAgent;
  if (owner) {
    // Nas tarefas do funcionário, o card novo já entra na coluna dele (sem iniciar).
    const cards = await window.api.addCard(cwd, title);
    const card = cards[cards.length - 1]; // o card novo entra no fim
    if (card && card.column !== 'todo') return boardDo(Promise.resolve(cards));
    await boardDo(card ? window.api.moveCard(cwd, card.id, owner) : Promise.resolve(cards));
  } else {
    await boardDo(window.api.addCard(cwd, title));
  }
  const list = boardColumnsEl.querySelector(`[data-column="${CSS.escape(owner || 'todo')}"] .cards`);
  if (list) list.scrollTop = list.scrollHeight;
});


// O agendador do app entregou ou está entregando um card recorrente.
window.api.onBoardUpdated((cwd, cards, starting) => {
  startingCards.clear();
  for (const id of starting) startingCards.add(id);
  if (boardCwd !== cwd) return;
  boardCards = cards;
  refreshBoard();
});

// "Próxima: hoje 14:30" vira "Esperando o agente" quando a hora passa.
setInterval(() => {
  if (boardCards.some((card) => card.recurrence)) refreshBoard();
}, 30000);

// ---------- Notas (uma lista por escritório, cada nota com quem escreveu) ----------
// Aba Notas do painel do escritório: lista na esquerda, a nota aberta na direita.

const NOTES_SAVE_DELAY_MS = 400;
const notesEl = document.getElementById('notes');
// Editor com Markdown colorido (vendor/notes-editor, CodeMirror). Tem value, setValue e scrollTop.
const notesText = NotesEditor.create(document.getElementById('notes-text'), { onChange: onNotesInput });
const notesListEl = document.getElementById('notes-list');

let notesCwdOpen = null; // escritório com a aba aberta
let notesSelected = null; // id da nota aberta
let notesAuthor = null; // filtro: só as notas deste autor ('me' ou id do agente)
let notesTimer = null;
let notesDirty = false;

const notesOfOffice = (cwd) => projectNotes[cwd] || [];
const openNote = () => notesOfOffice(notesCwdOpen).find((n) => n.id === notesSelected) || null;
const noteTitle = (note) => note.text.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() || t('notes.untitled');

function noteAuthor(note) {
  if (note.author === 'me') return { name: meName(), avatar: meAvatarSrc };
  const agent = agents.get(note.author);
  if (agent) return { name: agent.def.name, avatar: agent.item.querySelector('.avatar img').src };
  return { name: note.authorName || '?', avatar: '' };
}

function flushNotes() {
  clearTimeout(notesTimer);
  if (!notesDirty) return;
  notesDirty = false;
  const note = openNote();
  if (note) window.api.updateNote(notesCwdOpen, note.id, note.text);
}

// Saiu de uma nota nova sem escrever nada: ela some.
function dropEmptyNote() {
  const note = openNote();
  if (!note || note.text.trim()) return;
  projectNotes[notesCwdOpen] = notesOfOffice(notesCwdOpen).filter((n) => n !== note);
  if (!projectNotes[notesCwdOpen].length) delete projectNotes[notesCwdOpen];
  window.api.deleteNote(notesCwdOpen, note.id);
  notesSelected = null;
}

function leaveNote() {
  flushNotes();
  if (notesCwdOpen) dropEmptyNote();
}

// Abre a aba Notas do escritório. Com agentId, só as notas daquele funcionário.
function openNotes({ cwd, agentId } = {}) {
  closeMenu();
  const target = cwd || agents.get(agentId)?.def.cwd;
  if (!target) return;
  if (agentId !== undefined || notesCwdOpen !== target) notesAuthor = agentId || null;
  OfficeHub.open(target, 'notes');
}

function mountNotes(container, cwd) {
  if (notesEl.parentElement !== container) container.replaceChildren(notesEl);
  notesEl.classList.remove('hidden');
  // Já aberta neste escritório: só a lista se repinta, o editor fica como está.
  if (notesCwdOpen === cwd) return renderNotes();
  const want = notesSelected; // quem abriu pode ter escolhido a nota
  leaveNote();
  notesCwdOpen = cwd;
  notesSelected = null;
  const pick = notesOfOffice(cwd).some((n) => n.id === want) ? want : null;
  if (pick && !visibleNotes().some((n) => n.id === pick)) notesAuthor = null;
  selectNote(pick || visibleNotes()[0]?.id || null, { focus: false });
}

function closeNotes() {
  if (!notesCwdOpen) return;
  leaveNote();
  notesCwdOpen = null;
  notesSelected = null;
  notesEl.classList.add('hidden');
  hubPartsEl.append(notesEl);
  layoutSidebar(); // um escritório vazio pode ter ficado sem nada
}

function visibleNotes() {
  const list = [...notesOfOffice(notesCwdOpen)].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return notesAuthor ? list.filter((n) => n.author === notesAuthor) : list;
}

function selectNote(id, { focus = true } = {}) {
  if (id !== notesSelected) leaveNote();
  notesSelected = id;
  const note = openNote();
  notesText.setValue(note?.text || '');
  notesText.setPlaceholder(t('notes.placeholder'));
  notesText.scrollTop = 0;
  renderNotes();
  if (note && focus) {
    notesText.focus();
    notesText.toEnd();
  }
}

// Mudou algo fora das notas (agente, escritório, idioma): o texto em edição não muda.
function refreshNotes() {
  if (notesCwdOpen) renderNotes();
}

function noteAvatar(note, cls) {
  const who = noteAuthor(note);
  if (who.avatar) {
    const img = document.createElement('img');
    img.className = cls;
    img.alt = '';
    img.draggable = false;
    img.src = who.avatar;
    img.title = who.name;
    return img;
  }
  const letter = document.createElement('span');
  letter.className = `${cls} letter`;
  letter.textContent = who.name.slice(0, 1).toUpperCase();
  letter.title = who.name;
  return letter;
}

function renderNotes() {
  const all = notesOfOffice(notesCwdOpen);
  // Filtro por autor: uma bolinha para cada um que já escreveu aqui.
  const authors = [...new Map(all.map((n) => [n.author, n])).values()];
  if (notesAuthor && !authors.some((n) => n.author === notesAuthor) && !agents.has(notesAuthor)) notesAuthor = null;
  const filter = document.getElementById('notes-authors');
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'notes-author all';
  allBtn.textContent = t('notes.all');
  allBtn.setAttribute('aria-pressed', String(!notesAuthor));
  allBtn.addEventListener('click', () => setNotesAuthor(null));
  filter.replaceChildren(
    allBtn,
    ...authors.map((n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'notes-author';
      b.setAttribute('aria-pressed', String(notesAuthor === n.author));
      b.setAttribute('aria-label', t('notes.byAuthor', { name: noteAuthor(n).name }));
      b.append(noteAvatar(n, 'notes-author-img'));
      b.addEventListener('click', () => setNotesAuthor(notesAuthor === n.author ? null : n.author));
      return b;
    }),
  );
  filter.hidden = authors.length < 2 && !notesAuthor;

  const list = visibleNotes();
  notesListEl.replaceChildren(
    ...list.map((note) => {
      const li = document.createElement('li');
      li.className = 'note-row';
      li.dataset.id = note.id;
      li.setAttribute('aria-selected', String(note.id === notesSelected));
      const who = noteAuthor(note);
      const text = document.createElement('div');
      text.className = 'note-row-text';
      const title = document.createElement('div');
      title.className = 'note-row-title';
      title.textContent = noteTitle(note);
      const when = document.createElement('div');
      when.className = 'note-row-when';
      when.textContent = whenLabel(note.updatedAt);
      text.append(title, when);
      li.title = `${noteTitle(note)}\n${who.name}`;
      li.append(noteAvatar(note, 'note-row-avatar'), text);
      li.addEventListener('click', () => note.id !== notesSelected && selectNote(note.id));
      return li;
    }),
  );
  const none = document.getElementById('notes-none');
  none.hidden = list.length > 0;
  none.textContent = notesAuthor ? t('notes.noneBy', { name: noteAuthor({ author: notesAuthor }).name }) : t('notes.none');
  document.getElementById('notes-new').textContent = `+ ${t('notes.new')}`;

  const note = openNote();
  const avatar = document.getElementById('notes-avatar');
  avatar.hidden = !note || !noteAuthor(note).avatar;
  if (note) {
    avatar.src = noteAuthor(note).avatar;
    avatar.title = noteAuthor(note).name;
  }
  document.getElementById('notes-title').textContent = note ? noteTitle(note) : '';
  document.getElementById('notes-sub').textContent = note ? `· ${t('notes.createdWhen', { when: whenLabel(note.createdAt) })}` : '';
  renderNoteOwner(note);
  notesEl.classList.toggle('no-note', !note);
  document.getElementById('notes-pick').hidden = !!note;
}

// Seletor do responsável: você e os agentes do escritório (e quem já era, se saiu ou é de outro).
function renderNoteOwner(note) {
  const select = document.getElementById('notes-owner');
  if (!note) return select.replaceChildren();
  const option = (value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    return o;
  };
  const team = [...agents.values()].filter((a) => a.def.cwd === notesCwdOpen);
  const options = [option('me', meName()), ...team.map((a) => option(a.def.id, a.def.name))];
  if (!options.some((o) => o.value === note.author)) options.push(option(note.author, noteAuthor(note).name));
  select.replaceChildren(...options);
  select.value = note.author;
}

document.getElementById('notes-owner').addEventListener('change', async (ev) => {
  const note = openNote();
  if (!note) return;
  const cwd = notesCwdOpen;
  const saved = await window.api.setNoteAuthor(cwd, note.id, ev.target.value);
  if (saved) Object.assign(note, { author: saved.author, authorName: saved.authorName });
  if (notesCwdOpen !== cwd) return;
  // Com filtro por autor, a nota pode sair da lista: o filtro volta para todos.
  if (notesAuthor && notesAuthor !== note.author) notesAuthor = null;
  renderNotes();
  if (typeof OfficeHub !== 'undefined') OfficeHub.relabel();
});

function setNotesAuthor(author) {
  notesAuthor = author;
  const list = visibleNotes();
  if (!list.some((n) => n.id === notesSelected)) selectNote(list[0]?.id || null, { focus: false });
  else renderNotes();
}

function onNotesInput() {
  const note = openNote();
  if (!note) return;
  note.text = notesText.value;
  note.updatedAt = new Date().toISOString();
  notesDirty = true;
  clearTimeout(notesTimer);
  notesTimer = setTimeout(flushNotes, NOTES_SAVE_DELAY_MS);
  // Só o título e a data da linha da nota mudam.
  const li = notesListEl.querySelector(`[data-id="${CSS.escape(note.id)}"]`);
  if (li) {
    li.querySelector('.note-row-title').textContent = noteTitle(note);
    li.querySelector('.note-row-when').textContent = whenLabel(note.updatedAt);
  }
  document.getElementById('notes-title').textContent = noteTitle(note);
}

document.getElementById('notes-new').addEventListener('click', async () => {
  const cwd = notesCwdOpen;
  if (!cwd) return;
  leaveNote();
  const note = await window.api.createNote(cwd, '');
  if (!note || notesCwdOpen !== cwd) return;
  (projectNotes[cwd] ||= []).unshift(note);
  if (notesAuthor && notesAuthor !== 'me') notesAuthor = null;
  notesSelected = null;
  selectNote(note.id);
});

document.getElementById('notes-delete').addEventListener('click', () => {
  const note = openNote();
  if (!note) return;
  if (note.text.trim() && !confirm(t('notes.confirmDelete', { title: noteTitle(note) }))) return;
  clearTimeout(notesTimer);
  notesDirty = false;
  const cwd = notesCwdOpen;
  projectNotes[cwd] = notesOfOffice(cwd).filter((n) => n !== note);
  if (!projectNotes[cwd].length) delete projectNotes[cwd];
  window.api.deleteNote(cwd, note.id);
  notesSelected = null;
  selectNote(visibleNotes()[0]?.id || null, { focus: false });
});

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
  refreshBoard();
  refreshNotes();
  if (def.id === activeId) {
    updateAway();
    paintConvoBar();
  }
  if (needsRestart) restart(def.id);
});

window.api.onTaskChanged((id, task) => {
  const agent = agents.get(id);
  if (!agent) return;
  agent.def = { ...agent.def, task };
  renderItem(agent);
  if (id === activeId) updateAway();
});

// Um agente (ou o celular) mexeu nas notas de um escritório. A nota que você está
// escrevendo fica com o seu texto; as outras vêm do main.
window.api.onNotesChanged((target, list) => {
  const cwd = target?.cwd;
  if (!cwd) return;
  const mine = notesCwdOpen === cwd && notesDirty ? openNote() : null;
  const next = (list || []).map((n) => (mine && n.id === mine.id ? mine : n));
  if (next.length) projectNotes[cwd] = next;
  else delete projectNotes[cwd];
  if (notesCwdOpen !== cwd) {
    layoutSidebar(); // um escritório vazio pode passar a mostrar as notas
    if (typeof OfficeHub !== 'undefined') OfficeHub.relabel();
    return;
  }
  const note = openNote();
  if (!note) return selectNote(visibleNotes()[0]?.id || null, { focus: false });
  if (!mine && notesText.value !== note.text) {
    const { scrollTop } = notesText;
    notesText.setValue(note.text);
    notesText.scrollTop = scrollTop;
  }
  renderNotes();
});

window.addEventListener('blur', flushNotes);
window.addEventListener('beforeunload', flushNotes);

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
  if (!taskModal.classList.contains('hidden')) {
    if (ev.key === 'Escape') closeTaskForm();
    return;
  }
  if (!cardModal.classList.contains('hidden')) {
    if (ev.key === 'Escape') closeCardForm();
    if (ev.key === 'Enter' && ev.metaKey) cardForm.requestSubmit();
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
  if (boardCwd && boardFilterOpen && ev.key === 'Escape') {
    setBoardFilterOpen(false);
    return document.querySelector('#board-filter .filter-button')?.focus();
  }
  if (memoryCwd && ev.key === 'Escape') return closeMemory();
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
  OfficeMap.close();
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
  OfficeMap.relabel();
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

// O conjunto só muda de vez em quando; refazer a lista a cada card repintaria o quadro à toa.
window.api.onPendingOffices((cwds) => {
  const changed = cwds.length !== pendingOffices.size || cwds.some((cwd) => !pendingOffices.has(cwd));
  pendingOffices = new Set(cwds);
  if (changed) layoutSidebar();
});

(async () => {
  i18n = await window.api.getI18n();
  applyI18n();
  setSettings(await window.api.getSettings());
  codexModels = await window.api.codexModels();
  const about = await window.api.getAbout();
  document.getElementById('about-author').textContent = about.author;
  document.getElementById('about-version').textContent = about.version;
  usageState = await window.api.getUsage();
  renderUsage();
  await loadMe();

  const officeData = await window.api.listOffices();
  ({ offices, order: officeOrder, notes: projectNotes } = officeData);
  pendingOffices = new Set(officeData.pending);
  missingFolders = new Set(await window.api.missingFolders());
  for (const def of await window.api.listAgents()) addAgent(def);
  for (const [id, kind] of Object.entries(await window.api.stuckAgents())) {
    const agent = agents.get(id);
    if (agent) agent.stuck = kind;
  }
  layoutSidebar();

  let last = null;
  try {
    last = window.api.ui.get(LAST_ACTIVE_KEY);
  } catch {}
  const first = agents.has(last) ? last : orderedIds()[0];
  if (first) activate(first);
})();
