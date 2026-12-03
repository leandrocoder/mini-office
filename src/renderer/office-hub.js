// Painel do escritório e os recursos em volta dele.
// Roda depois do renderer.js e usa as funções e o estado dele (agents, officeOf, t...).
//
// - Painel: clique no nome do escritório abre uma página com tudo dele num lugar só
//   (equipe, tarefas, notas, artefatos, PRs, memória, ajustes). A conversa fica na direita.
// - Linha do tempo: o que cada funcionário fez, em ordem, por escritório.
// - Reunião: um recado para todos que estão no escritório de uma vez.
// - Recado rápido: fala com um funcionário sem abrir a conversa dele.
// - Resumo do dia: texto pronto para colar no daily.
// - Funcionário do mês: ranking por tarefas concluídas e horas trabalhadas.
// - Relógio de ponto: quanto tempo cada um trabalhou hoje.
// - Som quando alguém termina ou chama você.
// - Confete quando um card vai para Concluído.
// - Modo foco: silencia o Dock e as notificações por um tempo.
// - Paleta de comandos (⌘P).

const OfficeHub = (() => {
  const CLOCK_KEY = 'clock';
  const TIMELINE_KEY = 'timeline';
  const CHIME_KEY = 'chime';
  const HUB_TAB_KEY = 'hub-tab';
  const TIMELINE_MAX = 500;
  const CLOCK_TICK_MS = 10000;
  const CLOCK_KEEP_DAYS = 70;

  // Fica em data/ui.json (ver preload.js).
  const store = {
    get(key, fallback) {
      const value = window.api.ui.get(key);
      return value === null ? fallback : value;
    },
    set(key, value) {
      window.api.ui.set(key, value);
    },
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const monthKey = (d = new Date()) => dayKey(d).slice(0, 7);
  const avatarOf = (agent) => agent.item?.querySelector('.avatar img')?.src || '';
  const officeAgents = (cwd) => groupedAgents().get(cwd) || [];

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(cls, text, onClick, title) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function duration(ms) {
    const min = Math.floor(ms / 60000);
    if (min < 1) return t('hub.clock.lessThanMinute');
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (!h) return t('hub.clock.minutes', { m });
    return t('hub.clock.hours', { h, m: String(m).padStart(2, '0') });
  }

  // ---------- Relógio de ponto ----------
  // A cada 10 s, quem está trabalhando ganha 10 s no dia de hoje. Fica no data/ui.json.

  let clock = store.get(CLOCK_KEY, {});

  function pruneClock() {
    const limit = Date.now() - CLOCK_KEEP_DAYS * 86400000;
    for (const day of Object.keys(clock)) if (new Date(`${day}T00:00:00`).getTime() < limit) delete clock[day];
  }

  // Com a janela escondida ou minimizada o Chromium segura os timers (até um tick por minuto),
  // então somar CLOCK_TICK_MS fixo perdia tempo. Soma o tempo real desde o último tick,
  // com um teto para não contar o Mac dormindo.
  const CLOCK_MAX_GAP_MS = 3 * 60000;
  let lastTick = Date.now();

  function tickClock() {
    const now = Date.now();
    const elapsed = Math.min(Math.max(now - lastTick, 0), CLOCK_MAX_GAP_MS);
    lastTick = now;
    if (!elapsed) return;
    const today = dayKey();
    let changed = false;
    for (const agent of agents.values()) {
      if (mapStatus(agent) !== 'working') continue;
      clock[today] ||= {};
      clock[today][agent.def.id] = (clock[today][agent.def.id] || 0) + elapsed;
      changed = true;
    }
    if (!changed) return;
    pruneClock();
    store.set(CLOCK_KEY, clock);
    if (hubCwd) paintLive();
  }

  const workedToday = (id) => clock[dayKey()]?.[id] || 0;

  function workedInMonth(id, month = monthKey()) {
    let total = 0;
    for (const [day, map] of Object.entries(clock)) if (day.startsWith(month)) total += map[id] || 0;
    return total;
  }

  // ---------- Linha do tempo ----------

  let timeline = store.get(TIMELINE_KEY, []);
  let saveTimelineTimer = null;
  const lastActivity = new Map(); // id -> chave + texto da última atividade anotada

  function record(agent, emoji, text, kind = 'activity') {
    if (!agent) return;
    const entry = { at: Date.now(), cwd: agent.def.cwd, id: agent.def.id, emoji, text, kind };
    const last = timeline[timeline.length - 1];
    // Ferramenta atrás de ferramenta do mesmo funcionário vira uma linha só, atualizada.
    if (last && kind === 'activity' && last.kind === 'activity' && last.id === entry.id && entry.at - last.at < 20000) {
      timeline[timeline.length - 1] = entry;
    } else {
      timeline.push(entry);
      if (timeline.length > TIMELINE_MAX) timeline = timeline.slice(-TIMELINE_MAX);
    }
    clearTimeout(saveTimelineTimer);
    saveTimelineTimer = setTimeout(() => store.set(TIMELINE_KEY, timeline), 1000);
    if (hubCwd === entry.cwd && hubTab === 'timeline') renderTab();
  }

  // ---------- Som ----------

  let audio = null;
  const chimeOn = () => store.get(CHIME_KEY, true);

  function chime(kind = 'reply') {
    if (!chimeOn() || quietUntil > Date.now()) return;
    try {
      audio ||= new AudioContext();
      const notes = kind === 'reply' ? [784, 1047] : [880, 659, 880];
      const now = audio.currentTime;
      notes.forEach((freq, i) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = now + i * 0.13;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
        osc.connect(gain).connect(audio.destination);
        osc.start(start);
        osc.stop(start + 0.5);
      });
    } catch (err) {
      console.warn('som indisponível', err);
    }
  }

  // ---------- Confete ----------

  function confetti() {
    if (!document.hasFocus() || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = el('canvas', 'confetti');
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = innerWidth);
    const h = (canvas.height = innerHeight);
    const colors = ['#d97757', '#4fbf7a', '#e8c547', '#6aa9f0', '#c58af0', '#f07a9a'];
    const bits = Array.from({ length: 140 }, () => ({
      x: w / 2 + (Math.random() - 0.5) * 120,
      y: h * 0.35,
      vx: (Math.random() - 0.5) * 14,
      vy: -Math.random() * 13 - 4,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      s: 5 + Math.random() * 5,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const startAt = performance.now();
    const frame = (now) => {
      const age = now - startAt;
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = Math.max(0, 1 - age / 2600);
      for (const b of bits) {
        b.vy += 0.32;
        b.vx *= 0.99;
        b.x += b.vx;
        b.y += b.vy;
        b.r += b.vr;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.r);
        ctx.fillStyle = b.c;
        ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2);
        ctx.restore();
      }
      if (age < 2600) requestAnimationFrame(frame);
      else canvas.remove();
    };
    requestAnimationFrame(frame);
  }

  // ---------- Quadros (cópia para o painel, ranking e confete) ----------

  const cardsByOffice = new Map(); // cwd -> cards

  async function loadCards(cwd) {
    const cards = await window.api.listCards(cwd).catch(() => []);
    cardsByOffice.set(cwd, cards);
    return cards;
  }

  window.api.onBoardChanged((cwd, cards) => {
    const before = cardsByOffice.get(cwd) || null;
    cardsByOffice.set(cwd, cards);
    if (before) {
      const wasDone = new Set(before.filter((c) => c.column === 'done').map((c) => c.id));
      const finished = cards.filter((c) => c.column === 'done' && !wasDone.has(c.id));
      for (const card of finished) {
        const who = agents.get(card.doneBy);
        if (who) record(who, '🎉', t('hub.timeline.cardDone', { title: card.title }), 'done');
      }
      if (finished.length) confetti();
    }
    paintCrowns();
    if (hubCwd === cwd) render();
  });

  // ---------- Modo foco ----------

  let quietUntil = 0;
  const QUIET_STEPS = [0, 30, 60, 120];
  const quietBtn = el('button', 'sb-item sb-quiet');
  quietBtn.type = 'button';

  function paintQuiet() {
    const left = quietUntil - Date.now();
    const on = left > 0;
    quietBtn.classList.toggle('on', on);
    quietBtn.textContent = on ? `🌙 ${t('quiet.left', { n: Math.ceil(left / 60000) })}` : '🌙';
    quietBtn.title = on ? t('quiet.onHint') : t('quiet.offHint');
    quietBtn.setAttribute('aria-label', quietBtn.title);
  }

  async function setQuiet(minutes) {
    quietUntil = (await window.api.setQuiet(minutes)) || 0;
    paintQuiet();
  }

  quietBtn.addEventListener('click', () => {
    // Desligado -> 30 min -> 1 h -> 2 h -> desligado
    const left = quietUntil - Date.now();
    const current = left > 0 ? QUIET_STEPS.findIndex((m) => m * 60000 >= left) : 0;
    setQuiet(QUIET_STEPS[(Math.max(current, 0) + 1) % QUIET_STEPS.length]);
  });

  setInterval(() => {
    if (quietUntil && quietUntil <= Date.now()) quietUntil = 0;
    paintQuiet();
  }, 30000);

  // ---------- Funcionário do mês ----------

  function ranking(cwd) {
    const month = monthKey();
    const cards = cardsByOffice.get(cwd) || [];
    return officeAgents(cwd)
      .map((agent) => {
        const id = agent.def.id;
        const done = cards.filter((c) => c.column === 'done' && c.doneBy === id && (c.doneAt || '').startsWith(month)).length;
        const ms = workedInMonth(id, month);
        const points = done * 10 + Math.floor(ms / 900000); // 10 por tarefa, 1 a cada 15 min
        return { agent, done, ms, points };
      })
      .sort((a, b) => b.points - a.points || b.ms - a.ms);
  }

  // Coroa ao lado do nome do primeiro do mês de cada escritório (só se pontuou).
  function paintCrowns() {
    const stars = new Set();
    for (const cwd of officeEls.keys()) {
      const top = ranking(cwd)[0];
      if (top?.points > 0) stars.add(top.agent.def.id);
    }
    for (const agent of agents.values()) {
      const on = stars.has(agent.def.id);
      agent.item?.classList.toggle('month-star', on);
      const name = agent.item?.querySelector('.name');
      if (name) name.dataset.star = on ? t('hub.rank.crownTitle') : '';
    }
  }

  // ---------- O painel ----------

  const hubEl = el('div', 'hidden');
  hubEl.id = 'hub';
  hubEl.innerHTML = `
    <header class="hub-hero">
      <canvas class="hub-room" role="button" tabindex="0"></canvas>
      <div class="hub-hero-text">
        <div class="hub-greet"></div>
        <h2 class="hub-name"></h2>
        <p class="hub-desc"></p>
        <div class="hub-path"></div>
      </div>
      <div class="hub-hero-actions"></div>
      <button type="button" class="hub-close">×</button>
    </header>
    <nav class="hub-tabs" role="tablist"></nav>
    <div class="hub-tiles"></div>
    <div class="hub-body"></div>`;
  document.getElementById('main').prepend(hubEl);

  const heroActions = hubEl.querySelector('.hub-hero-actions');
  // Clicar na sala abre o mapa com o escritório em foco.
  const roomEl = hubEl.querySelector('.hub-room');
  const openMapHere = () => {
    const cwd = hubCwd;
    if (!cwd) return;
    close({ focus: false });
    OfficeMap.open(cwd);
  };
  roomEl.addEventListener('click', openMapHere);
  roomEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      openMapHere();
    }
  });
  const tilesEl = hubEl.querySelector('.hub-tiles');
  const tabsEl = hubEl.querySelector('.hub-tabs');
  const bodyEl = hubEl.querySelector('.hub-body');
  hubEl.querySelector('.hub-close').addEventListener('click', () => close());

  let hubCwd = null;
  const TABS = ['overview', 'tasks', 'notes', 'artifacts', 'timeline', 'ranking'];
  // Abas que mostram uma parte do renderer (o quadro, as notas, os artefatos).
  const PARTS = { tasks: mountBoard, notes: mountNotes, artifacts: mountArtifacts };
  let hubTab = store.get(HUB_TAB_KEY, 'overview');
  if (!TABS.includes(hubTab)) hubTab = 'overview'; // o resumo do dia saiu
  let prsFor = null;
  let prs = null; // null = carregando
  let usageToday = new Map(); // id -> tokens hoje

  function greeting() {
    const h = new Date().getHours();
    const key = h < 5 ? 'hub.greet.night' : h < 12 ? 'hub.greet.morning' : h < 18 ? 'hub.greet.afternoon' : 'hub.greet.night';
    return t(key, { name: meName() });
  }

  function paintSidebarMark() {
    for (const [cwd, section] of officeEls) section.classList.toggle('hub-open', cwd === hubCwd);
  }

  async function open(cwd, tab) {
    if (!cwd) return;
    closeMenu();
    OfficeMap.close();
    if (memoryCwd) closeMemory();
    const changed = hubCwd !== cwd;
    hubCwd = cwd;
    if (tab) {
      hubTab = tab;
      store.set(HUB_TAB_KEY, tab);
    }
    if (changed) {
      prs = null;
      prsFor = null;
      usageToday = new Map();
    }
    hubEl.classList.remove('hidden');
    paintLayout();
    paintSidebarMark();
    render();
    await loadCards(cwd);
    if (hubCwd !== cwd) return;
    render();
    loadExtras(cwd);
  }

  function close({ focus = true } = {}) {
    if (!hubCwd) return;
    hubCwd = null;
    unmountHubParts();
    bodyEl.replaceChildren();
    hubEl.classList.add('hidden');
    paintLayout();
    paintSidebarMark();
    layoutSidebar(); // um escritório vazio aberto aqui pode sair da lista
    if (focus) focusActive();
  }

  async function loadExtras(cwd) {
    const list = officeAgents(cwd);
    const first = list[0];
    if (first && prsFor !== cwd) {
      prsFor = cwd;
      window.api
        .listPrs(first.def.id)
        .then((r) => {
          if (hubCwd !== cwd) return;
          prs = r?.prs || [];
          render();
        })
        .catch(() => {
          prs = [];
        });
    } else if (!first) prs = [];
    const usages = await Promise.all(list.map((a) => window.api.agentUsage(a.def.id).catch(() => null)));
    if (hubCwd !== cwd) return;
    usageToday = new Map(list.map((a, i) => [a.def.id, usages[i]?.today?.tokens || 0]));
    render();
  }

  function render() {
    if (!hubCwd) return;
    const cwd = hubCwd;
    const office = officeOf(cwd);
    const list = officeAgents(cwd);
    hubEl.querySelector('.hub-greet').textContent = greeting();
    hubEl.querySelector('.hub-name').textContent = office.name;
    const desc = hubEl.querySelector('.hub-desc');
    desc.textContent = office.description || '';
    desc.hidden = !office.description;
    const path = hubEl.querySelector('.hub-path');
    path.textContent = tildify(cwd);
    path.title = cwd;
    hubEl.querySelector('.hub-close').title = t('hub.close');
    roomEl.title = t('hub.openMap');
    roomEl.setAttribute('aria-label', roomEl.title);
    hubEl.querySelector('.hub-close').setAttribute('aria-label', t('hub.close'));
    try {
      OfficeMap.preview(hubEl.querySelector('.hub-room'), cwd, OfficeMap.autoIndex(cwd), office.look || {});
    } catch (err) {
      console.warn('falha ao desenhar a sala', err);
    }

    heroActions.replaceChildren(
      button('hub-action', `◫ ${t('hub.action.memory')}`, () => {
        close({ focus: false });
        openMemory(cwd);
      }),
      button('hub-action', `+ ${t('hub.action.hire')}`, () => openForm(null, cwd)),
      button('hub-action', `⚙︎ ${t('hub.action.edit')}`, () => openOfficeForm(cwd)),
    );

    paintTiles(cwd, list);
    tabsEl.replaceChildren(
      ...TABS.map((tab) => {
        const b = button('hub-tab', t(`hub.tab.${tab}`), () => {
          if (hubTab === tab) return;
          hubTab = tab;
          store.set(HUB_TAB_KEY, tab);
          render();
        });
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(tab === hubTab));
        return b;
      }),
    );
    renderTab();
  }

  function tile(icon, value, label, sub, onClick) {
    const box = el(onClick ? 'button' : 'div', 'hub-tile');
    if (onClick) {
      box.type = 'button';
      box.addEventListener('click', onClick);
    }
    box.append(el('span', 'hub-tile-icon', icon), el('span', 'hub-tile-value', value), el('span', 'hub-tile-label', label));
    if (sub) box.append(el('span', 'hub-tile-sub', sub));
    return box;
  }

  function paintTiles(cwd, list) {
    const working = list.filter((a) => mapStatus(a) === 'working').length;
    const inOffice = list.filter((a) => a.running).length;
    const calling = list.filter((a) => mapStatus(a) === 'calling').length;
    const cards = cardsByOffice.get(cwd) || [];
    const today = dayKey();
    const todo = cards.filter((c) => c.column !== 'done').length;
    const doneToday = cards.filter((c) => c.column === 'done' && c.doneAt && dayKey(new Date(c.doneAt)) === today).length;
    const worked = list.reduce((n, a) => n + workedToday(a.def.id), 0);
    const tokens = [...usageToday.values()].reduce((n, v) => n + v, 0);
    tilesEl.replaceChildren(
      tile('👥', `${working}/${list.length}`, t('hub.tile.working'), calling ? t('hub.tile.calling', { n: calling }) : t('hub.tile.inOffice', { n: inOffice })),
      tile('📋', String(todo), t('hub.tile.open'), t('hub.tile.doneToday', { n: doneToday }), () => open(cwd, 'tasks')),
      tile('🔀', prs === null ? '…' : String(prs.length), t('hub.tile.prs'), prs?.some((p) => p.checks === 'failing') ? t('hub.tile.prsFailing') : ''),
      tile('⏱', duration(worked), t('hub.tile.worked'), tokens ? t('hub.tile.tokens', { n: shortTokens(tokens) }) : ''),
    );
  }

  // Atualização leve a cada mudança de atividade: só os números e o status da equipe.
  function paintLive() {
    if (!hubCwd) return;
    paintTiles(hubCwd, officeAgents(hubCwd));
    if (hubTab === 'overview') {
      for (const agent of officeAgents(hubCwd)) paintMember(bodyEl.querySelector(`.hub-member[data-id="${CSS.escape(agent.def.id)}"]`), agent);
    }
  }

  function renderTab() {
    if (!hubCwd) return;
    hubEl.dataset.tab = hubTab;
    if (PARTS[hubTab]) {
      // Só a parte da aba fica no corpo; as outras voltam para a gaveta.
      if (hubTab !== 'tasks') closeBoard();
      if (hubTab !== 'notes') closeNotes();
      if (hubTab !== 'artifacts') closeArtifacts();
      PARTS[hubTab](bodyEl, hubCwd);
      return;
    }
    if (boardCwd || notesCwdOpen || artifactsCwd) unmountHubParts();
    const scroll = bodyEl.scrollTop;
    const keep = document.activeElement && bodyEl.contains(document.activeElement) && document.activeElement.matches('input, textarea');
    if (keep) return; // não apaga um recado no meio da digitação
    bodyEl.replaceChildren();
    if (hubTab === 'timeline') renderTimeline();
    else if (hubTab === 'ranking') renderRanking();
    else renderOverview();
    bodyEl.scrollTop = scroll;
  }

  // ---------- Visão geral ----------

  function paintMember(card, agent) {
    if (!card) return;
    const status = mapStatus(agent);
    card.dataset.status = status;
    card.querySelector('.hub-status').textContent = t(`map.status.${status}`);
    const doing = mapDoing(agent);
    const doingEl = card.querySelector('.hub-doing');
    doingEl.textContent = doing || (agent.def.task?.text ? `📌 ${agent.def.task.text}` : '');
    doingEl.title = doingEl.textContent;
    card.querySelector('.hub-clock').textContent = `⏱ ${duration(workedToday(agent.def.id))}`;
    const tokens = usageToday.get(agent.def.id);
    card.querySelector('.hub-tokens').textContent = tokens ? `◔ ${shortTokens(tokens)}` : '';
    card.querySelector('.hub-say-open').hidden = !agent.running;
    card.querySelector('.hub-start').hidden = agent.running;
    const stuckNote = card.querySelector('.hub-stuck');
    stuckNote.hidden = !(agent.running && agent.stuck);
    stuckNote.textContent = agent.stuck ? `⚠️ ${t(`stuck.title.${agent.stuck}`)}` : '';
    const approve = card.querySelector('.hub-approve');
    const asking = agent.running && agent.attention === 'approval';
    if (asking && approve.hidden) {
      const detailEl = approve.querySelector('.hub-approve-detail');
      detailEl.textContent = '';
      window.api.pendingTool(agent.def.id).then((tool) => {
        if (!tool) return;
        detailEl.textContent = [tool.tool, tool.detail].filter(Boolean).join(': ').slice(0, 300);
        detailEl.title = tool.detail || '';
      });
    }
    approve.hidden = !asking;
  }

  function memberCard(agent) {
    const card = el('div', 'hub-member');
    card.dataset.id = agent.def.id;
    const head = el('div', 'hub-member-head');
    const img = el('img', 'hub-avatar');
    img.src = avatarOf(agent);
    img.alt = '';
    img.draggable = false;
    const who = el('div', 'hub-who');
    who.append(el('div', 'hub-member-name', agent.def.name), el('div', 'hub-member-role', [seniority(agent.def)?.label, agent.def.profession].filter(Boolean).join(' · ')));
    const status = el('span', 'hub-status');
    head.append(img, who, status);

    const doing = el('div', 'hub-doing');
    const meta = el('div', 'hub-member-meta');
    meta.append(el('span', 'hub-clock'), el('span', 'hub-tokens'));

    const say = el('form', 'hub-say');
    say.hidden = true;
    const input = el('input');
    input.type = 'text';
    input.placeholder = t('hub.say.placeholder', { name: agent.def.name });
    const send = el('button', 'primary', t('hub.say.send'));
    send.type = 'submit';
    say.append(input, send);
    say.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      const { error } = await window.api.sayToAgent(agent.def.id, text);
      send.disabled = false;
      if (error) return flash(card, t(`hub.say.error.${error}`), true);
      record(agent, '✉️', t('hub.timeline.said', { text }), 'said');
      input.value = '';
      say.hidden = true;
      flash(card, t('hub.say.sent'));
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        say.hidden = true;
      }
    });

    // Pedido de aprovação: o que ele quer rodar e os botões, sem abrir a conversa.
    const approve = el('div', 'hub-approve');
    approve.hidden = true;
    const approveDetail = el('code', 'hub-approve-detail');
    const allow = button('primary', t('approve.allow'), () => answer(true));
    const deny = button('', t('approve.deny'), () => answer(false));
    const approveButtons = el('div', 'hub-approve-buttons');
    approveButtons.append(allow, deny);
    approve.append(el('div', 'hub-approve-label', `✋ ${t('approve.asking')}`), approveDetail, approveButtons);
    async function answer(ok) {
      allow.disabled = deny.disabled = true;
      const error = await answerApproval(agent.def.id, ok);
      allow.disabled = deny.disabled = false;
      if (error) return flash(card, error, true);
      record(agent, ok ? '👍' : '✋', t(ok ? 'approve.timelineAllowed' : 'approve.timelineDenied'), 'said');
      flash(card, ok ? t('approve.allowed') : t('approve.denied'));
    }

    const stuckNote = el('div', 'hub-stuck');
    stuckNote.hidden = true;

    const actions = el('div', 'hub-member-actions');
    actions.append(
      button('hub-say-open link', `✉️ ${t('hub.say.open')}`, () => {
        say.hidden = !say.hidden;
        if (!say.hidden) input.focus();
      }),
      button('hub-start link', `▶ ${t('hub.member.start')}`, () => {
        activate(agent.def.id).then(() => startWork(agent.def.id));
      }),
      button('link', `↗ ${t('hub.member.open')}`, () => activate(agent.def.id)),
      button('link', `± ${t('hub.member.changes')}`, () => openChanges(agent.def.id)),
    );
    card.append(head, doing, stuckNote, approve, meta, actions, say);
    card.addEventListener('dblclick', (ev) => {
      if (ev.target.closest('input, button, form')) return;
      activate(agent.def.id);
    });
    paintMember(card, agent);
    return card;
  }

  function flash(card, text, error = false) {
    let note = card.querySelector('.hub-flash');
    if (!note) {
      note = el('div', 'hub-flash');
      card.append(note);
    }
    note.textContent = text;
    note.classList.toggle('error', error);
    clearTimeout(note._timer);
    note._timer = setTimeout(() => note.remove(), 4000);
  }

  function section(title, extra) {
    const box = el('section', 'hub-section');
    const head = el('div', 'hub-section-head');
    head.append(el('h3', '', title));
    if (extra) head.append(extra);
    box.append(head);
    return box;
  }

  function renderOverview() {
    const cwd = hubCwd;
    const list = officeAgents(cwd);
    const grid = el('div', 'hub-grid');
    const left = el('div', 'hub-col');
    const right = el('div', 'hub-col');

    const team = section(t('hub.team'));
    if (list.length) {
      const members = el('div', 'hub-members');
      members.append(...list.map(memberCard));
      team.append(members);
    } else {
      team.append(el('p', 'hint', t('hub.noTeam')));
    }
    left.append(team);

    right.append(boardBox(cwd), notesBox(cwd), prsBox());
    grid.append(left, right);
    bodyEl.append(grid);
  }

  function boardBox(cwd) {
    const cards = cardsByOffice.get(cwd) || [];
    const box = section(`📋 ${t('hub.board.title')}`, button('link', t('hub.board.open'), () => open(cwd, 'tasks')));
    const names = new Map(officeAgents(cwd).map((a) => [a.def.id, a.def.name]));
    const columnName = (c) => (c === 'todo' ? t('board.todo') : c === 'me' ? meName() : names.get(c) || t('board.todo'));
    const open = cards.filter((c) => c.column !== 'done');
    const doneCount = cards.length - open.length;
    const counts = el('div', 'hub-counts');
    const byColumn = new Map();
    for (const card of open) byColumn.set(columnName(card.column), (byColumn.get(columnName(card.column)) || 0) + 1);
    for (const [name, n] of byColumn) counts.append(el('span', 'hub-chip', `${name} · ${n}`));
    counts.append(el('span', 'hub-chip done', `${t('board.done')} · ${doneCount}`));
    box.append(counts);
    if (!open.length) box.append(el('p', 'hint', t('hub.board.empty')));
    const ul = el('ul', 'hub-cards');
    for (const card of open.slice(0, 6)) {
      const li = el('li');
      li.append(el('span', 'hub-card-title', card.title), el('span', 'hub-card-col', columnName(card.column)));
      li.title = card.title;
      li.addEventListener('click', () => open(cwd, 'tasks'));
      ul.append(li);
    }
    if (open.length > 6) ul.append(el('li', 'hint', t('hub.board.more', { n: open.length - 6 })));
    box.append(ul);
    return box;
  }

  function notesBox(cwd) {
    const box = section(`📝 ${t('hub.notes.title')}`, button('link', t('hub.notes.open'), () => open(cwd, 'notes')));
    const list = [...(projectNotes[cwd] || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    if (!list.length) {
      box.append(el('p', 'hint', t('hub.notes.empty')));
      return box;
    }
    const ul = el('ul', 'hub-cards hub-note-list');
    for (const note of list.slice(0, 5)) {
      const li = el('li');
      const who = noteAuthor(note);
      const img = el('img', 'hub-note-avatar');
      img.alt = '';
      img.src = who.avatar;
      img.title = who.name;
      img.hidden = !who.avatar;
      li.append(img, el('span', 'hub-card-title', noteTitle(note)), el('span', 'hub-card-col', whenLabel(note.updatedAt)));
      li.title = `${noteTitle(note)}\n${who.name}`;
      li.addEventListener('click', () => {
        notesSelected = note.id;
        open(cwd, 'notes');
      });
      ul.append(li);
    }
    if (list.length > 5) ul.append(el('li', 'hint', t('hub.notes.more', { n: list.length - 5 })));
    box.append(ul);
    return box;
  }

  function prsBox() {
    const box = section(`🔀 ${t('hub.prs.title')}`);
    if (prs === null) box.append(el('p', 'hint', t('hub.prs.loading')));
    else if (!prs.length) box.append(el('p', 'hint', t('hub.prs.empty')));
    else {
      const ul = el('ul', 'hub-prs');
      for (const pr of prs) {
        const li = el('li', `checks-${pr.checks}`);
        li.append(el('span', 'hub-pr-num', `#${pr.number}`), el('span', 'hub-pr-title', pr.title), el('span', 'hub-pr-status', prStatus(pr)));
        li.title = [pr.title, pr.branch].filter(Boolean).join('\n');
        li.addEventListener('click', () => window.api.openExternal(pr.url));
        ul.append(li);
      }
      box.append(ul);
    }
    return box;
  }

  // ---------- Linha do tempo ----------

  function renderTimeline() {
    const cwd = hubCwd;
    const items = timeline.filter((e) => e.cwd === cwd).slice(-150).reverse();
    const box = section(`🕒 ${t('hub.timeline.title')}`);
    if (!items.length) {
      box.append(el('p', 'hint', t('hub.timeline.empty')));
      bodyEl.append(box);
      return;
    }
    const ul = el('ul', 'hub-timeline');
    let lastDay = null;
    for (const e of items) {
      const d = new Date(e.at);
      const day = d.toDateString();
      if (day !== lastDay) {
        lastDay = day;
        ul.append(el('li', 'hub-day', d.toLocaleDateString(i18n.locale, { weekday: 'long', day: '2-digit', month: 'long' })));
      }
      const agent = agents.get(e.id);
      const li = el('li', `hub-event kind-${e.kind}`);
      const time = el('span', 'hub-event-time', d.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' }));
      const img = el('img', 'hub-event-avatar');
      img.alt = '';
      img.src = agent ? avatarOf(agent) : '';
      img.hidden = !agent;
      const text = el('span', 'hub-event-text');
      text.append(el('b', '', agent?.def.name || '?'), document.createTextNode(` ${e.emoji} ${e.text}`));
      text.title = e.text;
      li.append(time, img, text);
      if (agent) li.addEventListener('dblclick', () => activate(agent.def.id));
      ul.append(li);
    }
    box.append(ul);
    bodyEl.append(box);
  }

  // ---------- Ranking ----------

  function renderRanking() {
    const rows = ranking(hubCwd);
    const month = new Date().toLocaleDateString(i18n.locale, { month: 'long', year: 'numeric' });
    const box = section(`🏆 ${t('hub.rank.title', { month })}`);
    box.append(el('p', 'hint', t('hub.rank.how')));
    if (!rows.length) {
      box.append(el('p', 'hint', t('hub.noTeam')));
      bodyEl.append(box);
      return;
    }
    const podium = el('div', 'hub-podium');
    const medals = ['🥇', '🥈', '🥉'];
    const order = [1, 0, 2]; // segundo, primeiro, terceiro: o primeiro fica no meio e mais alto
    for (const i of order) {
      const r = rows[i];
      if (!r) continue;
      const spot = el('div', `hub-spot place-${i + 1}`);
      const img = el('img', 'hub-spot-avatar');
      img.src = avatarOf(r.agent);
      img.alt = '';
      spot.append(
        el('div', 'hub-medal', medals[i]),
        img,
        el('div', 'hub-spot-name', r.agent.def.name),
        el('div', 'hub-spot-points', t('hub.rank.points', { n: r.points })),
        el('div', 'hub-step', String(i + 1)),
      );
      podium.append(spot);
    }
    box.append(podium);
    const table = el('ol', 'hub-rank-list');
    for (const r of rows) {
      const li = el('li');
      li.append(
        el('span', 'hub-rank-name', r.agent.def.name),
        el('span', 'hub-rank-stat', t('hub.rank.done', { n: r.done })),
        el('span', 'hub-rank-stat', `⏱ ${duration(r.ms)}`),
        el('span', 'hub-rank-points', t('hub.rank.points', { n: r.points })),
      );
      table.append(li);
    }
    box.append(table);
    if (rows[0].points === 0) box.append(el('p', 'hint', t('hub.rank.nobody')));
    bodyEl.append(box);
  }

  // ---------- Eventos dos agentes ----------

  window.api.onActivity((id, act) => {
    const agent = agents.get(id);
    if (!agent || !act) return;
    const sig = `${act.key}|${act.text}`;
    if (lastActivity.get(id) !== sig) {
      lastActivity.set(id, sig);
      // "Aguardando você" e "Livre" já aparecem como aviso; a chegada vale uma linha própria.
      if (act.key === 'arrived') record(agent, '👋', t('hub.timeline.arrived'), 'arrived');
      else if (!IDLE_KEYS.has(act.key)) record(agent, act.emoji, act.text);
    }
    paintLive();
  });

  window.api.onAttention((id, kind) => {
    const agent = agents.get(id);
    if (!agent || !kind) return paintLive();
    if (kind === 'reply') record(agent, '✅', t('hub.timeline.finished'), 'finished');
    else record(agent, kind === 'approval' ? '✋' : '🙋', t(`hub.timeline.${kind}`), 'calling');
    chime(kind);
    paintLive();
  });

  window.api.onStuck((id, kind) => {
    const agent = agents.get(id);
    if (agent && kind) record(agent, '⚠️', t(`stuck.title.${kind}`), 'calling');
    paintLive();
  });

  // O coordenador resolveu algo por você: fica na linha do tempo de quem recebeu.
  window.api.onCoordinatorActed(({ coordinator, agent: id, action, reason }) => {
    const agent = agents.get(id);
    const boss = agents.get(coordinator)?.def.name || '?';
    const emoji = { allow: '👍', deny: '✋', option: '☑️', interrupt: '⏹️' }[action] || '🧭';
    if (agent) record(agent, emoji, t(`coordinator.timeline.${action}`, { name: boss, reason: reason || '' }), 'said');
    paintLive();
  });

  window.api.onShiftEnded((id) => {
    const agent = agents.get(id);
    if (agent) record(agent, '🌇', t('hours.timelineLeft'), 'left');
    lastActivity.delete(id);
    if (hubCwd) render();
  });

  window.api.onExit((id) => {
    const agent = agents.get(id);
    if (agent) record(agent, '🚪', t('hub.timeline.left'), 'left');
    lastActivity.delete(id);
    if (hubCwd) render();
  });

  // ---------- Paleta de comandos (⌘P) ----------

  const paletteEl = el('div', 'palette hidden');
  paletteEl.innerHTML = `<div class="palette-box" role="dialog"><input type="text" spellcheck="false" autocomplete="off" /><ul role="listbox"></ul></div>`;
  document.body.appendChild(paletteEl);
  const paletteInput = paletteEl.querySelector('input');
  const paletteList = paletteEl.querySelector('ul');
  let paletteItems = [];
  let paletteSel = 0;

  const foldText = (s) =>
    String(s)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();

  function commands() {
    const list = [];
    const add = (icon, label, run, hint = '') => list.push({ icon, label, run, hint });
    for (const cwd of officeEls.keys()) {
      const name = officeOf(cwd).name;
      add('🏢', t('palette.hub', { office: name }), () => open(cwd, 'overview'));
      add('📋', t('palette.board', { office: name }), () => open(cwd, 'tasks'));
      add('📝', t('palette.notes', { office: name }), () => open(cwd, 'notes'));
      add('🖼', t('palette.artifacts', { office: name }), () => open(cwd, 'artifacts'));
      add('🕒', t('palette.timeline', { office: name }), () => open(cwd, 'timeline'));
      add('🏆', t('palette.ranking', { office: name }), () => open(cwd, 'ranking'));
      add('◫', t('palette.memory', { office: name }), () => {
        close({ focus: false });
        openMemory(cwd);
      });
    }
    for (const agent of agents.values()) {
      const office = officeOf(agent.def.cwd).name;
      add('💬', t('palette.goto', { name: agent.def.name }), () => activate(agent.def.id), office);
      if (!agent.running && !missingFolders.has(agent.def.cwd)) {
        add('▶', t('palette.start', { name: agent.def.name }), () => {
          activate(agent.def.id).then(() => startWork(agent.def.id));
        }, office);
      }
    }
    add('➕', t('palette.newAgent'), () => openForm());
    add('🗺', t('palette.map'), () => {
      close({ focus: false });
      OfficeMap.isOpen() ? OfficeMap.close() : OfficeMap.open();
    });
    add('◧', t('palette.sidebar'), () => setSidebarHidden(!sidebarEl.classList.contains('collapsed')));
    add('🌙', t('palette.quiet', { n: 30 }), () => setQuiet(30));
    add('🌙', t('palette.quiet', { n: 60 }), () => setQuiet(60));
    if (quietUntil > Date.now()) add('☀️', t('palette.quietOff'), () => setQuiet(0));
    add('🔔', chimeOn() ? t('palette.chimeOff') : t('palette.chimeOn'), () => {
      store.set(CHIME_KEY, !chimeOn());
      if (chimeBox) chimeBox.checked = chimeOn();
      if (chimeOn()) chime();
    });
    add('🎉', t('palette.party'), confetti);
    add('⚙︎', t('palette.settings'), () => openSettings());
    return list;
  }

  function paintPalette() {
    const words = foldText(paletteInput.value).split(/\s+/).filter(Boolean);
    paletteItems = commands()
      .filter((c) => {
        const hay = foldText(`${c.label} ${c.hint}`);
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 40);
    paletteSel = Math.min(paletteSel, Math.max(0, paletteItems.length - 1));
    paletteList.replaceChildren(
      ...paletteItems.map((c, i) => {
        const li = el('li');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === paletteSel));
        li.append(el('span', 'palette-icon', c.icon), el('span', 'palette-label', c.label), el('span', 'palette-hint', c.hint));
        li.addEventListener('mousemove', () => {
          if (paletteSel === i) return;
          paletteSel = i;
          paintSelection();
        });
        li.addEventListener('click', () => runPalette(i));
        return li;
      }),
    );
    if (!paletteItems.length) paletteList.append(el('li', 'palette-none', t('palette.none')));
  }

  function paintSelection() {
    [...paletteList.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === paletteSel)));
    paletteList.children[paletteSel]?.scrollIntoView({ block: 'nearest' });
  }

  function openPalette() {
    closeMenu();
    paletteEl.classList.remove('hidden');
    paletteInput.value = '';
    paletteInput.placeholder = t('palette.placeholder');
    paletteSel = 0;
    paintPalette();
    paletteInput.focus();
  }

  function closePalette(focus = true) {
    if (paletteEl.classList.contains('hidden')) return;
    paletteEl.classList.add('hidden');
    if (focus) focusActive();
  }

  function runPalette(i) {
    const item = paletteItems[i];
    closePalette(false);
    item?.run();
  }

  paletteInput.addEventListener('input', () => {
    paletteSel = 0;
    paintPalette();
  });
  paletteInput.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Escape') return closePalette();
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const n = paletteItems.length;
      if (!n) return;
      paletteSel = (paletteSel + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
      paintSelection();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      runPalette(paletteSel);
    }
  });
  paletteEl.addEventListener('mousedown', (ev) => {
    if (ev.target === paletteEl) closePalette();
  });

  const anyModalOpen = () => !!document.querySelector('.modal:not(.hidden)');

  document.addEventListener(
    'keydown',
    (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === 'p') {
        ev.preventDefault();
        ev.stopPropagation();
        if (anyModalOpen()) return;
        if (paletteEl.classList.contains('hidden')) openPalette();
        else closePalette();
        return;
      }
      if (ev.key === 'Escape' && hubCwd && !anyModalOpen() && paletteEl.classList.contains('hidden')) {
        const target = ev.target;
        if (target?.closest?.('#search-panel, .tb-search, #convo')) return; // Esc na conversa é do terminal
        if (target?.closest?.('.cm-editor') || (target?.matches?.('input, textarea') && hubEl.contains(target))) return target.blur();
        ev.stopPropagation();
        close();
      }
    },
    true,
  );

  // ---------- Início ----------

  document.querySelector('#statusbar .sb-group:last-of-type')?.prepend(quietBtn);
  // Som ao terminar: guardado na hora (fica no aparelho, fora do settings.json).
  const chimeBox = document.getElementById('s-chime');
  if (chimeBox) {
    chimeBox.checked = chimeOn();
    chimeBox.addEventListener('change', () => {
      store.set(CHIME_KEY, chimeBox.checked);
      if (chimeBox.checked) chime();
    });
    document.getElementById('open-settings')?.addEventListener('click', () => (chimeBox.checked = chimeOn()));
  }
  window.api.quietUntil().then((until) => {
    quietUntil = until || 0;
    paintQuiet();
  });
  paintQuiet();
  setInterval(tickClock, CLOCK_TICK_MS);
  setInterval(() => hubCwd && hubTab === 'overview' && paintLive(), 60000);

  function refreshPrs() {
    if (!hubCwd) return;
    prsFor = null;
    loadExtras(hubCwd);
  }

  return {
    open,
    close,
    toggle: (cwd) => (hubCwd === cwd ? close() : open(cwd)),
    isOpen: () => !!hubCwd,
    current: () => hubCwd,
    refresh: () => {
      paintSidebarMark();
      // Escritório novo na lista: copia o quadro dele (confete e coroa dependem disso).
      for (const cwd of officeEls.keys()) {
        if (cardsByOffice.has(cwd)) continue;
        cardsByOffice.set(cwd, null);
        loadCards(cwd).then(paintCrowns);
      }
      render();
    },
    relabel: () => {
      paintQuiet();
      paintCrowns();
      render();
    },
    openPalette,
    refreshPrs,
    chimeOn,
    setChime: (on) => store.set(CHIME_KEY, !!on),
    chime,
  };
})();
