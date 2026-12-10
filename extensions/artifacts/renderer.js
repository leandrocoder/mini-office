// Artifacts extension, window part: its own screen (icon on the left bar) with the offices on the
// side bar and the HTML pages of the selected one in the center: the ones the employees saved in
// their artifacts folder, the ones sent from the phone and the ones published on claude.ai. A
// click opens a local page right there (a sandboxed frame, it reloads when the file changes); an
// online one opens in the browser. When an employee uses open_page, the screen opens on that page
// if you are looking at that employee (or at their page).
//
// Also: a box with the latest artifacts on the office panel and "Artifacts: <office>" in the
// palette (⌘P). The index and the files are in main.js.
MiniOffice.extension((ext) => {
  const { el, button } = ext.ui;
  const t = ext.t;

  const pages = new Map(); // agentId -> { url, file, name } of the page the agent opened
  let selected = null; // office shown on the screen
  let pageAgent = null; // employee whose page is on the screen
  let kind = 'all'; // filter: all, online, local
  let editing = null; // key of the artifact with the agent and office pickers open
  let opening = false; // the person clicked a page in the list: it opens here
  let loadSeq = 0;
  let body = null;

  const root = el('div');
  root.id = 'artifacts';
  root.innerHTML = `
    <div id="page-empty">
      <div class="artifacts-head">
        <h3 id="artifacts-title"></h3>
        <div id="artifacts-filter" role="group">
          <button type="button" class="artifacts-kind" data-kind="all" aria-pressed="true"></button>
          <button type="button" class="artifacts-kind" data-kind="online" aria-pressed="false"></button>
          <button type="button" class="artifacts-kind" data-kind="local" aria-pressed="false"></button>
        </div>
      </div>
      <div id="artifacts-list"></div>
      <p id="artifacts-none" class="hint"></p>
    </div>
    <div id="page-view" hidden>
      <div class="viewer-head">
        <button id="page-back" type="button">‹</button>
        <img id="page-avatar" alt="" draggable="false" />
        <span id="page-name"></span>
        <span class="spacer"></span>
        <button id="page-reload" type="button">↻</button>
        <button id="page-browser" type="button">↗</button>
        <button id="page-close" type="button">×</button>
      </div>
      <iframe id="page-frame" sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups" referrerpolicy="no-referrer"></iframe>
    </div>`;
  const q = (sel) => root.querySelector(sel);
  const frame = q('#page-frame');
  const view = q('#page-view');
  const empty = q('#page-empty');

  function label() {
    q('#artifacts-filter').setAttribute('aria-label', t('filter'));
    for (const b of root.querySelectorAll('.artifacts-kind')) b.textContent = t(b.dataset.kind);
    for (const [id, key] of [['#page-back', 'back'], ['#page-reload', 'reload'], ['#page-browser', 'openBrowser'], ['#page-close', 'close']]) {
      q(id).title = t(key);
      q(id).setAttribute('aria-label', t(key));
    }
  }

  const isShown = () => body && ext.view.isOpen();
  const officeName = (cwd) => ext.offices.get(cwd)?.name || cwd;

  function pickOffice() {
    const offices = ext.offices.list().map((o) => o.cwd);
    if (selected && offices.includes(selected)) return selected;
    const current = ext.agents.active()?.cwd;
    return offices.includes(current) ? current : offices[0] || null;
  }

  function openOffice(cwd) {
    if (cwd !== selected) {
      pageAgent = null;
      editing = null;
    }
    selected = cwd;
    if (ext.view.isOpen()) {
      renderPage(true);
      ext.side.rerender();
    } else ext.view.open();
  }

  // ---------- Screen ----------

  function renderScreen(container) {
    body = container;
    const cwd = pickOffice();
    if (!cwd) return container.replaceChildren(el('p', 'hint', t('noOffice')));
    label();
    if (cwd !== selected) {
      selected = cwd;
      if (pageAgent && ext.agents.get(pageAgent)?.cwd !== cwd) pageAgent = null;
    }
    if (root.parentElement !== container) container.replaceChildren(root);
    renderPage();
  }

  function renderPage(reload = false) {
    if (!isShown()) return;
    const page = pageAgent ? pages.get(pageAgent) : null;
    view.hidden = !page;
    empty.hidden = !!page;
    if (!page) {
      if (frame.hasAttribute('src')) frame.removeAttribute('src');
      return loadList();
    }
    const agent = ext.agents.get(pageAgent);
    const avatar = q('#page-avatar');
    avatar.src = agent?.avatar || '';
    avatar.hidden = !agent?.avatar;
    avatar.title = agent?.name || '';
    q('#page-name').textContent = page.name;
    q('#page-name').title = page.file;
    if (reload || frame.getAttribute('src') !== page.url) frame.src = page.url;
  }

  for (const b of root.querySelectorAll('.artifacts-kind')) {
    b.addEventListener('click', () => {
      kind = b.dataset.kind;
      for (const other of root.querySelectorAll('.artifacts-kind')) other.setAttribute('aria-pressed', String(other === b));
      loadList();
    });
  }

  // Pickers to change the agent and the office of an artifact.
  function editor(item, cwd) {
    const box = el('div', 'artifact-edit');
    box.addEventListener('click', (ev) => ev.stopPropagation());
    const agentLabel = el('label', '', t('agent'));
    const agentSelect = el('select');
    agentSelect.title = t('agentChange');
    for (const office of ext.offices.list()) {
      const team = ext.agents.list(office.cwd);
      if (!team.length) continue;
      const group = el('optgroup');
      group.label = office.name;
      group.append(...team.map((a) => new Option(a.name, a.id)));
      if (office.cwd === cwd) agentSelect.prepend(group);
      else agentSelect.append(group);
    }
    if (!ext.agents.get(item.agentId)) agentSelect.prepend(new Option(t('unknownAgent'), item.agentId || ''));
    agentSelect.value = item.agentId || '';
    agentSelect.addEventListener('change', async () => {
      await ext.invoke('assign', item.key, { agentId: agentSelect.value });
      loadList();
    });

    const officeLabel = el('label', '', t('office'));
    const officeSelect = el('select');
    officeSelect.title = t('officeChange');
    officeSelect.append(...ext.offices.list().map((o) => new Option(o.name, o.cwd)));
    officeSelect.value = cwd;
    officeSelect.addEventListener('change', async () => {
      await ext.invoke('assign', item.key, { office: officeSelect.value });
      editing = null;
      loadList();
    });
    agentLabel.append(agentSelect);
    officeLabel.append(officeSelect);
    box.append(agentLabel, officeLabel);
    return box;
  }

  async function loadList() {
    const cwd = selected;
    const list = q('#artifacts-list');
    const none = q('#artifacts-none');
    q('#artifacts-title').textContent = t('officeTitle', { office: officeName(cwd) });
    const seq = ++loadSeq;
    const res = await ext.invoke('list', cwd).catch(() => null);
    if (seq !== loadSeq || selected !== cwd || !view.hidden) return;
    const all = res?.items || [];
    const items = all.filter((item) => kind === 'all' || item.kind === kind);
    none.hidden = items.length > 0;
    none.textContent = all.length ? t('noneOfKind') : t('empty');
    list.replaceChildren(...items.map((item) => row(item, cwd)));
  }

  function row(item, cwd) {
    const agent = ext.agents.get(item.agentId);
    const online = item.kind === 'online';
    const wrap = el('div', 'artifact-wrap');
    const line = el('div', `artifact-item ${item.kind}`);
    line.title = online ? item.url : item.file;

    const badge = el('span', `artifact-kind ${item.kind}`, online ? t('online') : t('local'));
    badge.title = online ? t('onlineHint') : t('localHint');

    const owner = el('span', 'artifact-owner');
    if (agent?.avatar) {
      const img = el('img', 'artifact-avatar');
      img.alt = '';
      img.draggable = false;
      img.src = agent.avatar;
      owner.append(img);
    }
    const ownerName = agent ? agent.name : t('unknownAgent');
    owner.append(el('span', 'artifact-agent', ownerName));
    owner.title = t('createdBy', { name: ownerName });

    const when = el('span', 'artifact-when', item.at ? ext.ui.when(new Date(item.at).toISOString()) : '');
    const edit = button('artifact-action', '⇄', (ev) => {
      ev.stopPropagation();
      editing = editing === item.key ? null : item.key;
      loadList();
    });
    edit.title = t('edit');
    edit.setAttribute('aria-label', edit.title);
    edit.setAttribute('aria-expanded', String(editing === item.key));
    line.append(badge, el('span', 'artifact-name', item.name), owner, when, edit);

    if (!online) {
      const folder = button('artifact-action', '📁', (ev) => {
        ev.stopPropagation();
        ext.invoke('reveal', item.key);
      });
      folder.title = t('openFolder');
      folder.setAttribute('aria-label', folder.title);
      line.append(folder);
    }

    line.addEventListener('click', () => openItem(item, cwd));
    wrap.append(line);
    if (editing === item.key) wrap.append(editor(item, cwd));
    return wrap;
  }

  // A local page opens here, in the name of its agent (or the first one of the office).
  async function openItem(item, cwd) {
    if (item.kind === 'online') return ext.ui.openExternal(item.url);
    const opener = ext.agents.get(item.agentId) || ext.agents.list(cwd)[0];
    if (!opener) return;
    pageAgent = opener.id;
    opening = true;
    const res = await ext.invoke('open', opener.id, item.file);
    if (res?.error) {
      pageAgent = null;
      opening = false;
      loadList();
    }
  }

  q('#page-back').addEventListener('click', () => {
    pageAgent = null;
    renderPage();
  });
  q('#page-reload').addEventListener('click', () => renderPage(true));
  q('#page-browser').addEventListener('click', () => {
    const page = pages.get(pageAgent);
    if (page) ext.invoke('openInBrowser', page.url);
  });
  q('#page-close').addEventListener('click', () => {
    if (pages.has(pageAgent)) {
      pages.delete(pageAgent);
      ext.invoke('close', pageAgent);
    }
    pageAgent = null;
    renderPage();
  });

  // An agent opened a page: if you are looking at that agent (or its page was already open), the
  // screen opens on it.
  ext.on('pageOpen', ({ agentId, page }) => {
    const agent = ext.agents.get(agentId);
    if (!agent) return;
    pages.set(agentId, page);
    hubCache.clear();
    if (agentId !== ext.agents.active()?.id && agentId !== pageAgent) return;
    const clicked = opening;
    opening = false;
    pageAgent = agentId;
    if (isShown() && (selected === agent.cwd || clicked)) return renderPage(true);
    selected = agent.cwd;
    openOffice(agent.cwd);
  });

  ext.on('pageChanged', ({ agentId }) => {
    if (agentId === pageAgent && pages.has(agentId)) renderPage(true);
  });

  // ---------- Side bar ----------

  function renderSide(container) {
    const offices = ext.offices.list();
    if (!offices.length) container.append(el('p', 'hint', t('noOffice')));
    const current = pickOffice();
    for (const office of offices) {
      const item = button(`side-item${office.cwd === current ? ' on' : ''}`, '', () => openOffice(office.cwd), office.cwd);
      item.append(el('span', 'af-side-icon', '🖼'), el('span', 'side-item-label', office.name));
      container.append(item);
    }
  }

  // ---------- Registration ----------

  ext.view.set({
    title: () => t('title'),
    render: renderScreen,
    leave() {
      body = null;
    },
  });
  ext.side.set({ render: renderSide });

  ext.agents.onChange(() => {
    ext.side.rerender();
    if (isShown() && view.hidden) loadList();
  });

  ext.palette.add(() => ext.offices.list().map((o) => ({ icon: '🖼', label: t('palette', { office: o.name }), run: () => openOffice(o.cwd) })));

  // Office panel: the latest artifacts. The list is read from the disk (and the sessions), so the
  // box keeps it for a little while: the panel draws again often.
  const HUB_TTL_MS = 20000;
  const hubCache = new Map(); // cwd -> { at, items }

  function hubItems(cwd) {
    const hit = hubCache.get(cwd);
    if (hit && Date.now() - hit.at < HUB_TTL_MS) return Promise.resolve(hit.items);
    return ext.invoke('list', cwd).then((res) => {
      const items = res?.items || [];
      hubCache.set(cwd, { at: Date.now(), items });
      return items;
    });
  }

  ext.hub.section((cwd) => {
    const box = ext.ui.section(`🖼 ${t('hub.title')}`, button('link', t('hub.open'), () => openOffice(cwd)));
    const ul = el('ul', 'hub-cards hub-artifact-list');
    box.append(ul);
    hubItems(cwd).then((items) => {
      if (!items.length) return ul.replaceWith(el('p', 'hint', t('hub.empty')));
      for (const item of items.slice(0, 5)) {
        const li = el('li');
        li.append(
          el('span', 'hub-card-title', `${item.kind === 'online' ? '🌐' : '📄'} ${item.name}`),
          el('span', 'hub-card-col', item.at ? ext.ui.when(new Date(item.at).toISOString()) : ''),
        );
        li.title = item.kind === 'online' ? item.url : item.file;
        li.addEventListener('click', () => {
          if (item.kind === 'online') return ext.ui.openExternal(item.url);
          openOffice(cwd);
          openItem(item, cwd);
        });
        ul.append(li);
      }
      if (items.length > 5) ul.append(el('li', 'hint', t('hub.more', { n: items.length - 5 })));
    });
    return box;
  });
});
