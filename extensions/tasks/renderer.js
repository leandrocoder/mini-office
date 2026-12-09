// Tasks extension, window part: its own screen (icon on the left bar) with the offices on the
// side bar and the board of the selected one in the center. Columns: To do, you, one per agent
// of the office, Done. Click a card to open it (details, repeat, GitHub trigger, hand-off),
// double click to rename, drag to move, "Start" hands it to the agent of its column.
//
// Also: the office's task settings (automatic queue, Jira filter) and the Jira connection behind
// the gear on the board, a tile, a box and the points in the office panel, confetti when a card
// is done, "Board: <office>" in the palette (⌘P) and card hits in the search.
// The data and everything that moves cards by itself is in main.js.
MiniOffice.extension((ext) => {
  const { el, button } = ext.ui;
  const t = ext.t;
  const appT = ext.appT;

  // ---------- State (a copy of main.js's, kept up to date by its events) ----------

  let boards = {}; // cwd -> cards
  let starting = new Set(); // ids of cards being handed to an agent
  let pending = []; // offices with a task not done
  let officeSettings = {}; // cwd -> { autoQueue?, jira? }
  let loaded = false;

  let selected = null; // office shown on the screen
  let mode = 'board'; // 'board' | 'settings'
  let body = null; // the screen body while it is open
  let filterOpen = false;
  const filters = new Map(); // cwd -> ids of the columns picked in the filter (empty = all)
  let draggingCard = null; // id of the card being dragged

  const cardsOf = (cwd) => boards[cwd] || [];
  const meName = () => ext.me().name;

  function keepOffices() {
    ext.offices.keep(pending, { label: t('office.leftoverTasks'), open: openBoard });
  }

  function setBoard(cwd, cards) {
    if (cards.length) boards[cwd] = cards;
    else delete boards[cwd];
  }

  function paintBadge() {
    const running = Object.values(boards).flat().filter((c) => c.run && ['queued', 'running', 'waiting'].includes(c.run.state)).length;
    ext.view.setBadge(running || '');
  }

  async function loadState() {
    const s = await ext.invoke('state');
    boards = s.boards || {};
    starting = new Set(s.starting || []);
    pending = s.pending || [];
    officeSettings = s.offices || {};
    loaded = true;
    keepOffices();
    paintBadge();
    ext.hub.refresh();
    refresh();
  }

  // A card in Done that wasnt before: confetti.
  function celebrate(cwd, cards) {
    const before = boards[cwd];
    if (!before) return;
    const wasDone = new Set(before.filter((c) => c.column === 'done').map((c) => c.id));
    if (cards.some((c) => c.column === 'done' && !wasDone.has(c.id))) ext.ui.confetti();
  }

  function applyPush({ cwd, cards, starting: ids, pending: cwds }) {
    celebrate(cwd, cards);
    setBoard(cwd, cards);
    if (ids) starting = new Set(ids);
    if (cwds) {
      pending = cwds;
      keepOffices();
    }
    paintBadge();
    ext.hub.refresh();
    refresh();
  }

  ext.on('changed', applyPush);
  ext.on('updated', applyPush);
  ext.on('officeSettings', ({ cwd, settings }) => {
    officeSettings[cwd] = settings;
    if (mode === 'settings' && selected === cwd && isShown()) refresh();
  });

  // ---------- Screen ----------

  const isShown = () => body && ext.view.isOpen();

  function pickOffice() {
    const offices = ext.offices.list().map((o) => o.cwd);
    if (selected && offices.includes(selected)) return selected;
    const current = ext.agents.active()?.cwd;
    return offices.includes(current) ? current : offices[0] || null;
  }

  // Opens the screen on one office.
  function openBoard(cwd, { settings = false } = {}) {
    if (cwd && selected !== cwd) filterOpen = false;
    if (cwd) selected = cwd;
    mode = settings ? 'settings' : 'board';
    if (ext.view.isOpen()) {
      ext.view.rerender();
      ext.side.rerender();
    } else ext.view.open();
  }

  // Something changed outside: the screen paints again, unless a card is being dragged or renamed.
  function refresh() {
    ext.side.rerender();
    if (!isShown()) return;
    if (draggingCard || body.querySelector('.card-edit')) return;
    if (mode === 'settings' && body.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
    ext.view.rerender();
  }

  function renderSide(container) {
    const offices = ext.offices.list();
    if (!offices.length) return container.append(el('p', 'hint', t('noOffice')));
    const current = pickOffice();
    for (const office of offices) {
      const cards = cardsOf(office.cwd);
      const open = cards.filter((c) => c.column !== 'done').length;
      const busy = cards.some((c) => c.run && ['queued', 'running', 'waiting'].includes(c.run.state));
      const row = button(`side-item${office.cwd === current ? ' on' : ''}${busy ? ' busy' : ''}`, '', () => openBoard(office.cwd), office.cwd);
      row.append(el('span', 'tk-side-icon', '▤'), el('span', 'side-item-label', office.name));
      if (open) row.append(el('span', 'side-item-count', String(open)));
      container.append(row);
    }
  }

  function renderScreen(container) {
    body = container;
    labelModal(); // the language may have changed
    selected = pickOffice();
    if (!selected) return container.append(el('p', 'hint', t('noOffice')));
    if (!loaded) return container.append(el('p', 'hint', '…'));
    if (mode === 'settings') return renderSettings(container, selected);
    renderBoard(container, selected);
  }

  // ---------- Board ----------

  const RUN_ICONS = { queued: '⏳', running: '⚙️', waiting: '✋', review: '✅', stopped: '⏹' };

  // The answer of a change on the board, if it is still open on the same office.
  async function boardDo(cwd, request) {
    const cards = await request;
    if (Array.isArray(cards)) {
      setBoard(cwd, cards);
      refresh();
    }
  }

  function columnsOf(cwd) {
    const me = ext.me();
    // Who can get tasks: the agents of the office and you, who belong to no office and so
    // show on every board.
    return [
      { id: 'me', title: `${meName()} (${t('board.meTag')})`, role: appT('me.role'), avatar: me.avatar },
      ...ext.agents.list(cwd).map((a) => ({ id: a.id, title: a.name, agent: a, role: a.profession, avatar: a.avatar })),
    ];
  }

  function renderBoard(container, cwd) {
    const office = ext.offices.get(cwd);
    const root = el('div');
    root.id = 'board';
    const head = el('div', 'board-head');
    const title = el('h2', '', office.name);
    title.id = 'board-title';
    const where = el('span', '', ext.ui.tildify(cwd));
    where.id = 'board-path';
    where.title = cwd;
    const gear = button('link board-settings-btn', `⚙ ${t('settings.title')}`, () => openBoard(cwd, { settings: true }), t('settings.hint'));
    head.append(title, where, el('span', 'spacer'), gear);

    const assignees = columnsOf(cwd);
    if (!filters.has(cwd)) filters.set(cwd, new Set());
    const picked = filters.get(cwd);
    for (const id of picked) if (!assignees.some((c) => c.id === id)) picked.delete(id); // left the office
    const filterEl = el('div');
    filterEl.id = 'board-filter';
    renderFilter(filterEl, cwd, assignees, picked);

    const todo = { id: 'todo', title: t('board.todo') };
    const done = { id: 'done', title: t('board.done') };
    // A card of an agent who left counts as To do. The filter only hides columns.
    const known = new Set([todo, ...assignees, done].map((c) => c.id));
    const columnOf = (card) => (known.has(card.column) ? card.column : 'todo');
    const visible = [todo, ...assignees.filter((c) => !picked.size || picked.has(c.id)), done];

    const oldCols = container.querySelector('#board-columns');
    const scroll = new Map([...(oldCols?.querySelectorAll('.board-column') || [])].map((c) => [c.dataset.column, c.querySelector('.cards').scrollTop]));
    const hadFocus = document.activeElement?.id === 'board-add';
    const columnsEl = el('div');
    columnsEl.id = 'board-columns';
    const cards = cardsOf(cwd);
    columnsEl.append(...visible.map((column) => renderColumn(cwd, column, cards.filter((card) => columnOf(card) === column.id))));
    root.append(head, filterEl, columnsEl);
    container.replaceChildren(root);
    for (const col of columnsEl.children) col.querySelector('.cards').scrollTop = scroll.get(col.dataset.column) || 0;

    const add = el('input');
    add.id = 'board-add';
    add.type = 'text';
    add.maxLength = 300;
    add.autocomplete = 'off';
    add.placeholder = t('board.add');
    add.addEventListener('keydown', async (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      ev.preventDefault();
      const text = add.value.trim();
      if (!text) return;
      add.value = '';
      await boardDo(cwd, ext.invoke('add', cwd, text));
      const list = body?.querySelector('[data-column="todo"] .cards');
      if (list) list.scrollTop = list.scrollHeight;
      body?.querySelector('#board-add')?.focus();
    });
    columnsEl.querySelector('[data-column="todo"]').append(add);
    if (hadFocus) add.focus();
  }

  function renderColumn(cwd, { id, title, agent, role, avatar }, cards) {
    const col = el('section', 'board-column');
    col.dataset.column = id;
    const head = el('header');
    if (avatar) {
      const img = el('img');
      img.alt = '';
      img.draggable = false;
      img.src = avatar;
      head.append(img);
    }
    const label = el('div', 'column-label');
    const name = el('span', 'column-name', title);
    name.title = title;
    label.append(name);
    if (role) {
      const roleEl = el('span', 'column-role', role);
      roleEl.title = role;
      label.append(roleEl);
    }
    head.append(label, el('span', 'column-count', String(cards.length)));
    const list = el('div', 'cards');
    list.append(...cards.map((card) => renderCard(cwd, card, agent)));
    col.append(head, list);
    setupColumnDrop(cwd, col, list, id);
    return col;
  }

  // One click opens the card; it waits a little because two clicks rename it.
  const CARD_CLICK_MS = 250;
  let cardClickTimer = null;

  function renderCard(cwd, card, agent) {
    const isStarting = starting.has(card.id);
    const node = el('div', 'card');
    node.draggable = !isStarting;
    node.dataset.id = card.id;
    node.title = card.jira ? t('jira.cardHint') : t('board.editHint');
    const del = button('card-delete', '×', () => {
      if (confirm(t('confirm.deleteCard', { title: card.title }))) boardDo(cwd, ext.invoke('delete', cwd, card.id));
    }, t('board.delete'));
    del.hidden = isStarting || (card.jira && !card.jira.gone); // a Jira card only leaves when it leaves the filter
    node.append(el('span', 'card-text', card.title), del);
    if (card.jira) node.append(renderCardJira(card));
    if (card.hasDetails) {
      const mark = el('span', 'card-details-mark');
      mark.title = t('board.hasDetails');
      mark.setAttribute('aria-label', t('board.hasDetails'));
      mark.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h6" /></svg>';
      node.append(mark);
    }
    if (card.from) node.append(el('span', 'card-from', t('board.from', { name: card.from })));
    if (card.handoff?.length || card.handoffNote) node.append(renderCardHandoff(card));
    if (card.recurrence) node.append(renderCardRepeat(card, agent));
    if (card.trigger) node.append(renderCardTrigger(card, agent));
    if (agent) node.append(renderCardStart(cwd, card, agent));
    else if (card.run) node.append(renderCardRun(card));
    if ((card.recurrence || card.trigger) && card.run && agent) node.append(renderCardRun(card));

    const ignoresClick = (ev) => isStarting || ev.target.closest('button, a, .card-edit');
    node.addEventListener('click', (ev) => {
      if (ignoresClick(ev) || ev.detail !== 1) return;
      clearTimeout(cardClickTimer);
      cardClickTimer = setTimeout(() => openCardForm(cwd, card), CARD_CLICK_MS);
    });
    node.addEventListener('dblclick', (ev) => {
      if (ignoresClick(ev) || card.jira) return; // the Jira title doesnt change here
      clearTimeout(cardClickTimer);
      editCard(cwd, node, card);
    });
    node.addEventListener('dragstart', (ev) => {
      draggingCard = card.id;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', '');
      node.classList.add('dragging');
    });
    node.addEventListener('dragend', () => {
      const cancelled = !!draggingCard; // a drop on a column already cleared it
      draggingCard = null;
      node.classList.remove('dragging');
      clearCardDrop();
      if (cancelled) refresh(); // something may have changed during the drag
    });
    return node;
  }

  function editCard(cwd, node, card) {
    node.draggable = false;
    const box = el('textarea', 'card-edit');
    box.rows = 3;
    box.maxLength = 300;
    box.value = card.title;
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const title = box.value.trim();
      box.remove(); // refresh() waits while a .card-edit is on screen
      if (save && title && title !== card.title) boardDo(cwd, ext.invoke('rename', cwd, card.id, title));
      else refresh();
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
    node.replaceChildren(box);
    box.focus();
    box.select();
  }

  // Hands the card to the agent of its column. An agent out of the office starts first, so it can take a while.
  async function startCard(cwd, card, agent) {
    starting.add(card.id);
    refresh();
    const { cards, error } = await ext.invoke('start', cwd, card.id);
    starting.delete(card.id);
    setBoard(cwd, cards);
    refresh();
    if (error) alert(t(`board.startError.${error}`, { name: agent.name }));
  }

  // A time ahead: ui.when only talks about the past.
  function nextRunLabel(iso) {
    const d = new Date(iso);
    const hm = d.toLocaleTimeString(ext.locale(), { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === new Date().toDateString()) return appT('when.today', { time: hm });
    return `${d.toLocaleDateString(ext.locale(), { day: '2-digit', month: '2-digit' })} ${hm}`;
  }

  function renderCardRepeat(card, agent) {
    const rec = card.recurrence;
    const box = el('div', 'card-repeat');
    box.title = rec.lastRunAt ? t('board.repeatLast', { when: ext.ui.when(rec.lastRunAt) }) : t('board.repeatNever');
    const status = el('span', 'card-repeat-status');
    if (!agent) status.textContent = t('board.repeatPaused');
    else if (rec.lastError) {
      status.classList.add('failed');
      status.textContent = t(`board.startError.${rec.lastError}`, { name: agent.name });
    } else if (new Date(rec.nextRunAt).getTime() <= Date.now()) status.textContent = t('board.repeatWaiting');
    else status.textContent = t('board.repeatNextAt', { when: nextRunLabel(rec.nextRunAt) });
    box.append(el('span', 'card-repeat-every', `↻ ${t(`board.every.${rec.unit}`, { n: rec.every })}`), status);
    return box;
  }

  // The followed run: main.js updates it through the agent's hooks while it works.
  function renderCardRun(card) {
    const pill = el('span', `card-run ${card.run.state}`, `${RUN_ICONS[card.run.state] || ''} ${t(`board.run.${card.run.state}`)}`);
    pill.title = ext.ui.when(card.run.at);
    if (card.run.tokens) pill.textContent += ` · ${appT('usage.tokens', { n: ext.ui.tokens(card.run.tokens) })}`;
    return pill;
  }

  // Hand-off on the card: "next → Ana → You", or the delivery waiting for the next one to be free.
  function renderCardHandoff(card) {
    const nameOf = (step) => (step === 'me' ? meName() : ext.agents.get(step)?.name || '?');
    const parts = [];
    if (card.handoffNote) parts.push(t('board.handoffWaiting'));
    if (card.handoff?.length) parts.push(`${t('board.handoffNext')} ${card.handoff.map(nameOf).join(' → ')}`);
    const box = el('div', 'card-handoff', `🔁 ${parts.join(' · ')}`);
    box.title = t('board.handoffHint');
    return box;
  }

  // GitHub trigger: the type and how it is (waiting for an event, events queued, error).
  function renderCardTrigger(card, agent) {
    const tr = card.trigger;
    const box = el('div', 'card-repeat');
    const status = el('span', 'card-repeat-status');
    if (!agent) status.textContent = t('board.repeatPaused');
    else if (tr.lastError) {
      status.classList.add('failed');
      status.textContent = t(`board.triggerError.${tr.lastError}`, { name: agent.name });
    } else if (tr.pending?.length) status.textContent = t('board.triggerPending', { count: tr.pending.length });
    else if (!tr.seen) status.textContent = t('board.triggerFirst');
    else status.textContent = t('board.triggerWatching');
    box.title = tr.checkedAt ? t('board.triggerChecked', { when: ext.ui.when(tr.checkedAt) }) : '';
    box.append(el('span', 'card-repeat-every', `⚡ ${t(`board.trigger.${tr.type}`)}`), status);
    return box;
  }

  function renderCardStart(cwd, card, agent) {
    if (card.run && !card.recurrence && !card.trigger) return renderCardRun(card);
    if (card.startedAt && !card.recurrence) {
      const done = el('span', 'card-started', `▶ ${t('board.started')}`);
      done.title = t('board.startedWhen', { when: ext.ui.when(card.startedAt) });
      return done;
    }
    const busy = starting.has(card.id);
    const idle = card.recurrence ? t('board.runNow') : t('board.start');
    const btn = button('card-start', busy ? t('board.starting') : `▶ ${idle}`, () => startCard(cwd, card, agent));
    btn.disabled = busy;
    return btn;
  }

  // The issue key (opens it in Jira) and, when it applies, the error or out-of-filter note.
  function renderCardJira(card) {
    const box = el('div', 'card-jira-row');
    const link = el('a', 'card-jira', card.jira.key);
    link.href = card.jira.url;
    link.title = [t('jira.open'), card.jira.status?.name].filter(Boolean).join(' · ');
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ext.ui.openExternal(card.jira.url);
    });
    box.append(link);
    const note = card.jira.error ? t(`jira.error.${card.jira.error}`) : card.jira.gone ? t('jira.gone') : '';
    if (note) box.append(el('span', `card-jira-warn${card.jira.error ? ' failed' : ''}`, note));
    return box;
  }

  // ---------- Drag and drop ----------

  const cardSlot = el('div', 'card-slot');

  function clearCardDrop() {
    cardSlot.remove();
    for (const col of body?.querySelectorAll('.drop-target') || []) col.classList.remove('drop-target');
  }

  // First card below the pointer: the dropped card goes before it.
  function cardBelow(list, y) {
    return [...list.querySelectorAll('.card:not(.dragging)')].find((c) => {
      const r = c.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
  }

  function setupColumnDrop(cwd, col, list, column) {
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
      boardDo(cwd, ext.invoke('move', cwd, id, column, below?.dataset.id));
    });
  }

  // ---------- Filter: a checkbox per column, like in Jira. None checked = all. ----------

  function filterOption(key, label, checked, onChange, { avatar, profession } = {}) {
    const row = el('label', 'filter-option');
    row.title = profession ? `${label} · ${profession}` : label;
    const box = el('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.dataset.key = key;
    box.addEventListener('change', onChange);
    row.append(box);
    if (avatar) {
      const img = el('img');
      img.alt = '';
      img.draggable = false;
      img.src = avatar;
      row.append(img);
    }
    const text = el('span', 'filter-option-text');
    text.append(el('span', 'filter-option-name', label));
    if (profession) text.append(el('span', 'filter-option-role', profession));
    row.append(text);
    return row;
  }

  function setFilterOpen(open) {
    filterOpen = open;
    const root = body?.querySelector('#board-filter');
    root?.querySelector('.filter-button')?.setAttribute('aria-expanded', String(open));
    root?.querySelector('.filter-panel')?.toggleAttribute('hidden', !open);
  }

  function renderFilter(root, cwd, assignees, picked) {
    const repaint = () => {
      ext.view.rerender();
      body?.querySelector(`#board-filter [data-key="${CSS.escape(focusKey)}"]`)?.focus();
    };
    let focusKey = 'button';
    const btn = button('filter-button', '', () => setFilterOpen(!filterOpen));
    btn.dataset.key = 'button';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', String(filterOpen));
    btn.classList.toggle('active', picked.size > 0);
    btn.append(el('span', '', t('board.filter')));
    if (picked.size) btn.append(el('span', 'filter-count', String(picked.size)));
    btn.append(el('span', 'filter-caret', '▾'));

    const panel = el('div', 'filter-panel');
    panel.hidden = !filterOpen;
    panel.append(
      filterOption('all', t('board.filterAll'), picked.size === 0, () => {
        picked.clear();
        focusKey = 'all';
        repaint();
      }),
      ...assignees.map((c) =>
        filterOption(
          c.id,
          c.title,
          picked.has(c.id),
          () => {
            if (!picked.delete(c.id)) picked.add(c.id);
            if (picked.size === assignees.length) picked.clear();
            focusKey = c.id;
            repaint();
          },
          { avatar: c.avatar, profession: c.role },
        ),
      ),
    );
    root.replaceChildren(btn, panel);
  }

  const closeFilterOutside = (ev) => {
    if (filterOpen && !ev.target.closest?.('#board-filter')) setFilterOpen(false);
  };
  document.addEventListener('mousedown', closeFilterOutside);
  ext.onDispose(() => document.removeEventListener('mousedown', closeFilterOutside));

  // ---------- Card dialog ----------

  const modal = el('div', 'modal hidden');
  modal.id = 'card-modal';
  modal.innerHTML = `
    <form id="card-form" class="dialog" autocomplete="off">
      <h2 class="c-title"></h2>
      <div class="card-jira-note c-jira" hidden>
        <a href="#" class="card-jira c-jira-link"></a>
        <span class="c-jira-hint"></span>
      </div>
      <label for="c-name" class="c-name-label"></label>
      <textarea id="c-name" rows="2" maxlength="300"></textarea>
      <label for="c-details" class="c-details-label"></label>
      <textarea id="c-details" maxlength="100000"></textarea>
      <p class="hint c-details-hint"></p>
      <div class="c-extras">
        <label class="check"><input id="c-repeat" type="checkbox" /> <span class="c-repeat-label"></span></label>
        <div class="c-schedule" hidden>
          <div class="repeat-row">
            <div><label for="c-every" class="c-every-label"></label><input id="c-every" type="number" min="1" max="999" step="1" required /></div>
            <div>
              <label for="c-unit" class="c-unit-label"></label>
              <select id="c-unit">
                <option value="minutes"></option><option value="hours"></option><option value="days"></option><option value="weeks"></option>
              </select>
            </div>
            <div><label for="c-next" class="c-next-label"></label><input id="c-next" type="datetime-local" /></div>
          </div>
          <p class="hint c-repeat-hint"></p>
        </div>
        <label for="c-trigger" class="c-trigger-label"></label>
        <select id="c-trigger">
          <option value=""></option><option value="ciFailed"></option><option value="reviewRequested"></option><option value="issueAssigned"></option>
        </select>
        <p class="hint c-trigger-hint"></p>
        <label class="c-handoff-label"></label>
        <div class="handoff-steps c-handoff"></div>
        <p class="hint c-handoff-hint"></p>
      </div>
      <div class="form-actions">
        <span class="spacer"></span>
        <button type="button" class="c-cancel"></button>
        <button type="submit" class="primary c-save"></button>
      </div>
    </form>`;
  document.body.append(modal);
  ext.onDispose(() => modal.remove());

  const q = (sel) => modal.querySelector(sel);
  const form = q('#card-form');
  const cName = q('#c-name');
  const cDetails = q('#c-details');
  const cRepeat = q('#c-repeat');
  const cSchedule = q('.c-schedule');
  const cEvery = q('#c-every');
  const cUnit = q('#c-unit');
  const cNext = q('#c-next');
  const cTrigger = q('#c-trigger');
  const cHandoff = q('.c-handoff');
  const cJira = q('.c-jira');
  const cJiraLink = q('.c-jira-link');
  const cExtras = q('.c-extras');
  const cSave = q('.c-save');

  function labelModal() {
    const set = (sel, key, app = false) => (q(sel).textContent = app ? appT(key) : t(key));
    set('.c-title', 'board.detailsTitle');
    set('.c-jira-hint', 'jira.readOnlyHint');
    set('.c-name-label', 'board.cardName');
    set('.c-details-label', 'board.details');
    cDetails.placeholder = t('board.detailsPlaceholder');
    set('.c-details-hint', 'board.detailsHint');
    set('.c-repeat-label', 'board.repeat');
    set('.c-every-label', 'board.repeatEvery');
    set('.c-unit-label', 'board.repeatUnit');
    for (const o of cUnit.options) o.textContent = t(`board.unit.${o.value}`);
    set('.c-next-label', 'board.repeatNext');
    set('.c-repeat-hint', 'board.repeatHint');
    set('.c-trigger-label', 'board.trigger');
    for (const o of cTrigger.options) o.textContent = t(`board.trigger.${o.value || 'none'}`);
    set('.c-trigger-hint', 'board.triggerHint');
    set('.c-handoff-label', 'board.handoff');
    set('.c-handoff-hint', 'board.handoffHint');
    set('.c-cancel', 'form.cancel', true);
    set('.c-save', 'form.save', true);
  }
  labelModal();

  cJiraLink.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (cJiraLink.dataset.url) ext.ui.openExternal(cJiraLink.dataset.url);
  });

  let openedCard = null; // { cwd, id, title, details, recurrence, repeat, nextInput } as it was when opened
  let draftHandoff = []; // ids of the next ones (or 'me'), in order
  let autoNext = false; // the next run follows the interval until you pick one

  const UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 };
  // Format of <input type="datetime-local">, in local time.
  const localInput = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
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

  // Hand-off: a list of "and then to", one select per step. The last empty one adds another;
  // "You" ends the list.
  function renderHandoff() {
    const team = ext.agents.list(openedCard.cwd);
    const steps = [...draftHandoff];
    if (steps.length < 4 && steps[steps.length - 1] !== 'me') steps.push('');
    cHandoff.replaceChildren(
      ...steps.map((value, i) => {
        const row = el('div', 'handoff-step');
        const select = el('select');
        select.append(new Option(i === 0 ? t('board.handoffNone') : t('board.handoffStop'), ''));
        for (const a of team) select.append(new Option(a.name, a.id));
        select.append(new Option(t('board.handoffMe', { name: meName() }), 'me'));
        select.value = value;
        select.addEventListener('change', () => {
          draftHandoff = select.value ? [...draftHandoff.slice(0, i), select.value] : draftHandoff.slice(0, i);
          renderHandoff();
        });
        row.append(el('span', 'handoff-arrow', i === 0 ? t('board.handoffFirst') : t('board.handoffThen')), select);
        return row;
      }),
    );
  }

  function formRecurrence() {
    if (!cRepeat.checked) return null;
    // Untouched, the exact value from before counts: the field doesnt keep the seconds.
    const untouched = cNext.value === openedCard.nextInput;
    const chosen = cNext.value ? new Date(cNext.value).toISOString() : null;
    return { every: Number(cEvery.value), unit: cUnit.value, nextRunAt: untouched ? openedCard.recurrence?.nextRunAt : chosen };
  }

  async function openCardForm(cwd, card) {
    const details = card.hasDetails ? await ext.invoke('details', cwd, card.id) : '';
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
    // A Jira card is read only; its content changes there.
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
    modal.classList.remove('hidden');
    cDetails.focus();
  }

  function closeCardForm() {
    if (!openedCard) return;
    const changed = cName.value !== openedCard.title || cDetails.value !== openedCard.details || repeatSnapshot() !== openedCard.repeat;
    if (changed && !confirm(t('confirm.discardCard'))) return;
    hideCardForm();
  }

  function hideCardForm() {
    modal.classList.add('hidden');
    openedCard = null;
    body?.querySelector('#board-add')?.focus();
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const title = cName.value.trim();
    if (!title) return cName.focus();
    const { cwd, id } = openedCard;
    try {
      const cards = await ext.invoke('save', cwd, id, {
        title,
        details: cDetails.value,
        recurrence: formRecurrence(),
        trigger: cTrigger.value ? { type: cTrigger.value } : null,
        handoff: draftHandoff,
      });
      setBoard(cwd, cards);
      hideCardForm();
      refresh();
    } catch (err) {
      console.error('[tasks] save failed', err);
      alert(t('board.saveError')); // the form stays open so the text isnt lost
    }
  });
  q('.c-cancel').addEventListener('click', closeCardForm);
  modal.addEventListener('mousedown', (ev) => {
    if (ev.target === modal) closeCardForm();
  });
  modal.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      closeCardForm();
    } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) form.requestSubmit();
  });

  // ---------- Office task settings and the Jira connection ----------

  function field(labelText, input, hint) {
    const box = el('div');
    const label = el('label', '', labelText);
    box.append(label, input);
    if (hint) box.append(el('p', 'hint', hint));
    return box;
  }

  function input(type, value, { mono = false, placeholder = '', max } = {}) {
    const node = el(type === 'textarea' ? 'textarea' : 'input', mono ? 'mono' : '');
    if (type !== 'textarea') node.type = type;
    else node.rows = 2;
    node.value = value || '';
    node.spellcheck = false;
    if (placeholder) node.placeholder = placeholder;
    if (max) node.maxLength = max;
    return node;
  }

  function renderSettings(container, cwd) {
    const office = ext.offices.get(cwd);
    const settings = officeSettings[cwd] || {};
    const root = el('div', 'tk-settings');
    const head = el('div', 'board-head');
    head.append(el('h2', '', t('settings.titleFor', { office: office.name })), el('span', 'spacer'), button('link', `← ${t('settings.back')}`, () => openBoard(cwd)));

    // Automatic queue
    const queue = el('label', 'check');
    const queueBox = el('input');
    queueBox.type = 'checkbox';
    queueBox.checked = !!settings.autoQueue;
    queueBox.addEventListener('change', () => ext.invoke('setOfficeSettings', cwd, { autoQueue: queueBox.checked }));
    queue.append(queueBox, el('span', '', t('officeForm.autoQueue')));

    // Jira filter of the office
    const jira = settings.jira || {};
    const project = input('text', jira.project, { mono: true, placeholder: t('jira.projectPlaceholder'), max: 20 });
    const jql = input('textarea', jira.jql, { mono: true });
    const done = input('text', jira.doneStatus, { max: 60 });
    const status = el('p', 'hint');
    const jiraBox = el('div');
    const offNote = el('p', 'hint', t('jira.officeNotConnected'));
    const paintJql = async () => {
      jql.placeholder = (await ext.invoke('jira.defaultJql', project.value)) || t('jira.jqlPlaceholder');
    };
    project.addEventListener('input', paintJql);
    paintJql();
    const saveJira = button('', t('settings.saveJira'), async () => {
      await ext.invoke('setOfficeSettings', cwd, { jira: { project: project.value, jql: jql.value, doneStatus: done.value } });
      status.textContent = t('settings.saved');
    });
    const row = el('div', 'tk-row');
    row.append(saveJira);
    jiraBox.append(field(t('jira.office'), project), field(t('jira.jql'), jql), field(t('jira.doneStatus'), done), row, status);
    ext.invoke('jira.office', cwd).then((info) => {
      done.placeholder = info.defaultDone;
      // Not connected: only the note, but what was set up stays.
      jiraBox.hidden = !info.connected && !settings.jira;
      offNote.hidden = info.connected;
      if (info.error) status.textContent = t(`jira.error.${info.error}`) + (info.detail ? ` (${info.detail})` : '');
      else if (info.checkedAt) status.textContent = t('jira.officeSynced', { count: info.count, when: ext.ui.when(info.checkedAt) });
    });

    root.append(
      head,
      el('h3', '', t('settings.queueTitle')),
      queue,
      el('p', 'hint', t('officeForm.autoQueueHint')),
      el('h3', '', t('settings.jiraOfficeTitle')),
      offNote,
      jiraBox,
      el('p', 'hint', t('jira.officeHint')),
      renderJiraConnection(),
    );
    container.replaceChildren(root);
  }

  // The Jira connection, for all offices: site, e-mail and API token (kept encrypted).
  function renderJiraConnection() {
    const box = el('div');
    const site = input('text', '', { mono: true, placeholder: t('jira.sitePlaceholder') });
    const email = input('email', '');
    const token = input('password', '');
    token.autocomplete = 'off';
    const status = el('p', 'hint');
    const tokenHint = el('p', 'hint');
    const link = el('a', 'external', 'id.atlassian.com');
    link.href = 'https://id.atlassian.com/manage-profile/security/api-tokens';
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      ext.ui.openExternal(link.href);
    });
    tokenHint.append(el('span', '', `${t('jira.tokenHint')} `), link);
    const disconnect = button('link', t('jira.disconnect'), async () => {
      if (!confirm(t('jira.disconnectConfirm'))) return;
      await ext.invoke('jira.disconnect');
      load();
    });
    const connect = button('', t('jira.connect'), async () => {
      connect.disabled = true;
      status.className = 'hint';
      status.textContent = t('jira.connecting');
      const result = await ext.invoke('jira.connect', { site: site.value, email: email.value, token: token.value });
      connect.disabled = false;
      if (result.ok) {
        await load();
        status.textContent = t('jira.connectedAs', { name: result.name });
      } else {
        status.className = 'hint failed';
        status.textContent = t(`jira.error.${result.error}`) + (result.detail ? ` (${result.detail})` : '');
      }
    });
    async function load() {
      const info = await ext.invoke('jira.get');
      site.value = info.site;
      email.value = info.email;
      token.value = '';
      token.placeholder = info.hasToken ? t('jira.tokenSaved') : '';
      disconnect.hidden = !info.hasToken;
      status.className = 'hint';
      status.textContent = !info.canEncrypt ? t('jira.error.noEncryption') : info.hasToken ? t('jira.connected') : t('jira.notConnected');
    }
    load();
    const row = el('div', 'tk-row');
    row.append(connect, disconnect);
    box.append(el('h3', '', t('settings.jiraTitle')), el('p', 'hint', t('jira.intro')), field(t('jira.site'), site), field(t('jira.email'), email), field(t('jira.token'), token), tokenHint, row, status);
    return box;
  }

  // ---------- Registration ----------

  ext.view.set({
    title: () => t('title'),
    render: renderScreen,
    // A refresh doesnt close what is being typed (a renamed card, the settings).
    keep: () => !!draggingCard || !!body?.querySelector('.card-edit'),
    escape() {
      if (filterOpen) {
        setFilterOpen(false);
        return true;
      }
      if (mode === 'settings') {
        openBoard(selected);
        return true;
      }
      return false;
    },
    leave() {
      body = null;
      filterOpen = false;
      mode = 'board';
    },
  });
  ext.side.set({ render: renderSide });

  // Agents changed (name, office, status): their columns.
  ext.agents.onChange(() => {
    if (isShown() && mode === 'board') refresh();
    else ext.side.rerender();
  });

  ext.search.onOpen((hit) => openBoard(hit.cwd));

  ext.palette.add(() => ext.offices.list().map((o) => ({ icon: '📋', label: t('palette.board', { office: o.name }), run: () => openBoard(o.cwd) })));

  // ---------- Office panel ----------

  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  ext.hub.tile((cwd) => {
    const cards = cardsOf(cwd);
    const today = dayKey();
    const open = cards.filter((c) => c.column !== 'done').length;
    const doneToday = cards.filter((c) => c.column === 'done' && c.doneAt && dayKey(new Date(c.doneAt)) === today).length;
    return { icon: '📋', value: open, label: t('hub.tile.open'), sub: t('hub.tile.doneToday', { n: doneToday }), open: () => openBoard(cwd) };
  });

  ext.hub.section((cwd) => {
    const cards = cardsOf(cwd);
    const box = ext.ui.section(`📋 ${t('hub.board.title')}`, button('link', t('hub.board.open'), () => openBoard(cwd)));
    box.classList.add('tk-hub-box');
    const names = new Map(ext.agents.list(cwd).map((a) => [a.id, a.name]));
    const columnName = (c) => (c === 'todo' ? t('board.todo') : c === 'me' ? meName() : names.get(c) || t('board.todo'));
    const open = cards.filter((c) => c.column !== 'done');
    const counts = el('div', 'hub-counts');
    const byColumn = new Map();
    for (const card of open) byColumn.set(columnName(card.column), (byColumn.get(columnName(card.column)) || 0) + 1);
    for (const [name, n] of byColumn) counts.append(el('span', 'hub-chip', `${name} · ${n}`));
    counts.append(el('span', 'hub-chip done', `${t('board.done')} · ${cards.length - open.length}`));
    box.append(counts);
    if (!open.length) box.append(el('p', 'hint', t('hub.board.empty')));
    const ul = el('ul', 'hub-cards');
    for (const card of open.slice(0, 6)) {
      const li = el('li');
      li.append(el('span', 'hub-card-title', card.title), el('span', 'hub-card-col', columnName(card.column)));
      li.title = card.title;
      li.addEventListener('click', () => openBoard(cwd));
      ul.append(li);
    }
    if (open.length > 6) ul.append(el('li', 'hint', t('hub.board.more', { n: open.length - 6 })));
    box.append(ul);
    return box;
  });

  // Employee of the month: 10 points per task the agent finished this month.
  ext.hub.score((cwd, agentId, month) => cardsOf(cwd).filter((c) => c.column === 'done' && c.doneBy === agentId && (c.doneAt || '').startsWith(month)).length);

  // "Next: today 14:30" turns into "Waiting for the agent" when the time passes.
  const tick = setInterval(() => {
    if (isShown() && mode === 'board' && cardsOf(selected).some((c) => c.recurrence)) refresh();
  }, 30000);
  ext.onDispose(() => clearInterval(tick));

  loadState();
});
