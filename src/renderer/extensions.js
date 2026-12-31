// Extensions in the window: loads each active extension's style.css and renderer.js from
// mo-ext://<id>/ and gives the script an API (ext): its own screen opened from the activity bar
// on the left edge (like VS Code), buttons that run something, commands in the palette, buttons on
// the agent page, and talking to its main.js. An extension's icons (screen and buttons) go on the
// activity bar or on the top bar: its manifest's "bar", which the user can change. The Extensions screen itself (the store) is in extension-store.js.
//
// An extension's renderer.js starts with:
//   MiniOffice.extension((ext) => { ... });
// Everything registered through ext is removed when the extension is turned off.
//
// Runs after renderer.js and office-hub.js and uses their functions (agents, officeOf, t...).

const ExtensionHost = (() => {
  const SCHEME = 'mo-ext';
  const live = new Map(); // id -> { info, strings, disposers, eventHandlers, nodes }
  let pending = new Map(); // script url -> id, while the script loads

  const fmt = (text, vars) => (vars ? String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : text);
  // In a browser the files come through the connection (window.RemoteDesktop, remote-shim.js).
  const urlOf = (id, file) => {
    const rel = file.split('/').map(encodeURIComponent).join('/');
    return `${window.RemoteDesktop ? window.RemoteDesktop.fileUrl(id, rel) : `${SCHEME}://${id}/${rel}`}?v=${Date.now()}`;
  };

  const agentInfo = (a) => ({
    id: a.def.id,
    name: a.def.name,
    cwd: a.def.cwd,
    running: !!a.running,
    status: mapStatus(a),
    avatar: a.item?.querySelector('.avatar img')?.src || '',
    profession: a.def.profession || '',
    appearance: a.def.appearance || null,
    doing: mapDoing(a), // what it is doing now, e.g. "✏️ Editing main.js"
    task: a.def.task || null, // the current task under its name: { text, url }
    approval: !!(a.running && a.attention === 'approval'),
    stuck: (a.running && a.stuck) || null,
  });

  // Agents changed (status, name, office, look): extensions that asked are told.
  const agentListeners = new Set();
  let agentsTimer = 0;
  function agentsChanged() {
    if (agentsTimer) return;
    agentsTimer = setTimeout(() => {
      agentsTimer = 0;
      for (const fn of agentListeners) {
        try {
          fn();
        } catch (err) {
          console.warn('[ext] agents.onChange', err);
        }
      }
    }, 50);
  }

  // ---------- Points, kept offices and search hits from extensions ----------
  const hubScores = new Map(); // fn(cwd, agentId, month) -> number of tasks done
  const keeps = new Map(); // ext id -> { cwds: Set, label, open(cwd) }
  const hitOpeners = new Map(); // ext id -> fn(hit)
  const agentMenus = new Map(); // fn(agent) -> [{ label, run }]   (fn -> ext id)
  const agentMarks = new Map(); // fn(agent) -> { text, title } | null, shown after the name
  const hubListeners = new Set(); // told when a score changes

  // An extension can belong to some projects only (info.projects, picked in its details): it shows up
  // just while one of them is the current office, and its parts only for those offices.
  const availableIn = (id, cwd) => live.get(id)?.info.projects?.includes(cwd) ?? true;

  // The marks after the agents' names in the side list (e.g. the crown of the employee of the month).
  function paintMarks() {
    for (const agent of agents.values()) {
      const name = agent.item?.querySelector('.name');
      if (!name) continue;
      const marks = [];
      for (const [fn, extId] of agentMarks) {
        if (!availableIn(extId, agent.def.cwd)) continue;
        try {
          const m = fn(agentInfo(agent));
          if (m?.text) marks.push(m);
        } catch (err) {
          console.warn(`[ext:${extId}] agents.mark`, err);
        }
      }
      const text = marks.map((m) => m.text).join(' ');
      let node = name.querySelector('.ext-mark');
      if (!text) {
        node?.remove();
        continue;
      }
      if (!node) {
        node = document.createElement('span');
        node.className = 'ext-mark';
        name.append(node);
      }
      node.textContent = ` ${text}`;
      node.title = marks.map((m) => m.title).filter(Boolean).join('\n');
    }
  }

  function hubScore(cwd, agentId, month) {
    let n = 0;
    for (const [fn, extId] of hubScores) {
      if (!availableIn(extId, cwd)) continue;
      try {
        n += Number(fn(cwd, agentId, month)) || 0;
      } catch (err) {
        console.warn(`[ext:${extId}] hub score`, err);
      }
    }
    return n;
  }

  const repaintHub = () => {
    for (const fn of hubListeners) {
      try {
        fn();
      } catch (err) {
        console.warn('[ext] hub.onRefresh', err);
      }
    }
  };
  const relayoutOffices = () => typeof layoutSidebar === 'function' && layoutSidebar();

  // ---------- Places ----------
  // Where an extension shows up in the window. Each one can be hidden per extension in
  // the Extensions screen (options in data/extensions.json). Registering in a place is a
  // contribution: attach() puts it on screen and returns how to take it off.
  const themeInfo = () => {
    const { id, dark, ui, term } = AppTheme.current();
    return { id, dark, colors: { ui: { ...ui }, term: { ...term } } };
  };
  const PLACES = ['view', 'panel', 'buttons', 'palette', 'agentBar'];
  const placeOn = (entry, place) => entry.info.options?.[place] !== false;

  function applyContrib(entry, c) {
    const on = live.get(entry.info.id) === entry && placeOn(entry, c.place) && availableIn(entry.info.id, currentOfficeCwd());
    if (on && !c.detach) {
      try {
        c.detach = c.attach() || (() => {});
      } catch (err) {
        console.warn(`[ext:${entry.info.id}] ${c.place}`, err);
      }
    } else if (!on && c.detach) {
      const detach = c.detach;
      c.detach = null;
      detach();
    }
  }

  // The office on the top bar changed (layoutSidebar calls it): the extensions of one project show
  // up or go away. An open screen that goes away gives its place back to the conversation.
  let shownOffice = null;
  function officeChanged() {
    const cwd = currentOfficeCwd();
    if (cwd === shownOffice) return;
    shownOffice = cwd;
    // A screen left open last time, of another project: it must not open by itself later.
    if (started && reopenId && live.has(reopenId)) reopenId = null;
    for (const entry of live.values()) {
      if (entry.info.projects) for (const c of entry.contribs) applyContrib(entry, c);
    }
  }

  function contribute(entry, place, attach) {
    const c = { place, attach, detach: null };
    entry.contribs.push(c);
    applyContrib(entry, c);
    return () => {
      entry.contribs = entry.contribs.filter((x) => x !== c);
      const detach = c.detach;
      c.detach = null;
      detach?.();
    };
  }

  // ---------- Activity bar and extension screens ----------
  // Each extension with a view gets an icon in the bar on the left edge. Clicking it opens the
  // extension's screen in the center, in place of the conversation. One screen at a time.
  const VIEW_KEY = 'ext-view';
  const activityEl = document.getElementById('activity-bar');
  const topbarEl = document.getElementById('topbar-ext'); // the extensions' icons on the top bar
  const viewEl = document.createElement('div');
  viewEl.id = 'ext-view';
  viewEl.className = 'hidden';
  viewEl.innerHTML = `
    <header class="ext-view-head">
      <span class="ext-view-icon"></span>
      <h2 class="ext-view-title"></h2>
      <button type="button" class="ext-view-close">×</button>
    </header>
    <div class="ext-view-body"></div>`;
  document.getElementById('main').prepend(viewEl);
  const viewBody = viewEl.querySelector('.ext-view-body');
  // id -> { title?, render(body), keep?(), leave?(), icon() -> node, builtIn }. Built-in screens
  // (the extension store) come first on the bar.
  const views = new Map();
  const badges = new Map(); // extension id -> text on the icon
  // Buttons that run something (ext.buttons.add), next to the screens' icons: key -> { ext, def }.
  const extButtons = new Map();
  let buttonKeys = 0;
  // The bar an extension's icons go on: 'activity' (left) or 'top'. Built-in screens stay on the left.
  const barOf = (id) => (!views.get(id)?.builtIn && live.get(id)?.info.bar === 'top' ? 'top' : 'activity');
  let openId = null;
  let reopenId = window.api.ui.get(VIEW_KEY); // the screen that was open when the app closed

  function iconNode(info) {
    if (info?.iconFile) {
      const img = document.createElement('img');
      img.src = urlOf(info.id, info.iconFile);
      img.alt = '';
      img.draggable = false;
      return img;
    }
    return Object.assign(document.createElement('span'), { textContent: info?.icon || '🧩' });
  }

  const viewIcon = (id) => {
    try {
      return views.get(id)?.icon?.() || iconNode(live.get(id)?.info);
    } catch {
      return iconNode(null);
    }
  };

  const viewTitle = (id) => {
    try {
      return views.get(id)?.title?.() || live.get(id)?.info.name || id;
    } catch {
      return live.get(id)?.info.name || id;
    }
  };

  document.getElementById('activity-settings').addEventListener('click', () => openSettings());

  // ---------- Side bar panes ----------
  // The side bar shows one pane at a time, like VS Code: the employees (the app's list), the
  // extensions (extension-store.js) or an extension's own side bar (ext.side.set), which comes
  // with its screen. The first two icons pick their pane; clicking the selected one again hides
  // the side bar. An extension's icon opens its screen and, if it has one, its side bar.
  const PANE_KEY = 'side-pane';
  const sidebar = document.getElementById('sidebar');
  const panes = new Map(); // id -> { title(), icon() -> node, shown?() }
  let pane = 'agents';
  const NONE = 'none';

  const AGENTS_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19.5c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5" /><circle cx="16.8" cy="9.2" r="2.5" /><path d="M15.6 14.3c2.6-.4 4.6 1.1 5 4.7" /></svg>';
  panes.set('agents', {
    title: () => t('side.agents'),
    icon: () => Object.assign(document.createElement('span'), { className: 'activity-pane', innerHTML: AGENTS_SVG }),
  });

  const sideHidden = () => sidebar.classList.contains('collapsed');

  // Extension side bars: ext id -> { render(container), keep?(), leave?() }.
  const sides = new Map();
  const sideEl = document.getElementById('side-view');
  const sideBody = sideEl.querySelector('.side-view-body');
  const sideOf = (p) => (p.startsWith('ext:') ? p.slice(4) : null);

  function renderSide({ force = false } = {}) {
    const id = sideOf(pane);
    const side = id && sides.get(id);
    if (!side) return;
    if (!force && side.keep?.()) return; // e.g. a search being typed
    sideEl.querySelector('.side-view-title').textContent = viewTitle(id);
    const scroll = sideBody.scrollTop;
    sideBody.replaceChildren();
    try {
      side.render(sideBody);
    } catch (err) {
      console.warn(`[ext:${id}] side`, err);
      sideBody.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: String(err?.message || err) }));
    }
    sideBody.scrollTop = scroll;
  }

  // Switches the pane only (no layout, no screens closed). NONE: a screen without its own side bar
  // is open, so the side bar hides (it never shows another item's list).
  function setPane(id) {
    if (id !== NONE && !panes.has(id) && !sides.has(sideOf(id) || '')) id = 'agents';
    if (pane !== id) {
      const left = sideOf(pane) && sides.get(sideOf(pane));
      try {
        left?.leave?.();
      } catch (err) {
        console.warn(`[side] ${pane} leave`, err);
      }
      if (left) sideBody.replaceChildren();
    }
    pane = id;
    sidebar.dataset.pane = sideOf(id) ? 'ext' : id;
    window.api.ui.set(PANE_KEY, panes.has(id) && id !== 'agents' ? id : null); // an extension's comes back with its screen
    if (id === NONE) return paintActivity();
    if (sideHidden()) setSidebarHidden(false);
    if (sideOf(id)) renderSide({ force: true });
    else {
      try {
        panes.get(id).shown?.();
      } catch (err) {
        console.warn(`[side] ${id}`, err);
      }
    }
    paintActivity();
  }

  // Clicking an icon only goes to its item; clicking the selected one again changes nothing.
  function showPane(id) {
    if (!panes.has(id)) id = 'agents';
    if (id === 'agents' && openId) closeView({ layout: false }); // back to the conversation
    setPane(id);
    paintLayout();
    if (id === 'agents') focusActive();
  }

  // The user closed a screen (×, Esc, its icon again): back to the employees and the conversation.
  function dismissView() {
    closeView({ layout: false });
    if (pane !== 'agents') setPane('agents');
    paintLayout();
    focusActive();
  }

  // The conversation shows only with Employees selected and no extension screen open.
  const employeesSelected = () => pane === 'agents' && !openId;

  // An agent was opened (list, search, notification...): back to Employees.
  function showEmployees() {
    if (pane !== 'agents') showPane('agents');
    else if (openId) closeView({ layout: false });
  }

  // A side bar pane from the app (the extensions list).
  function addPane(id, def) {
    panes.set(id, def);
    if (window.api.ui.get(PANE_KEY) === id) showPane(id);
    else paintActivity();
  }

  // The top bar's side bar button also hides and shows it: the icons follow.
  new MutationObserver(() => paintActivity()).observe(sidebar, { attributes: true, attributeFilter: ['class'] });
  sidebar.dataset.pane = pane;

  // The bar's buttons are made once and kept: rebuilt on every switch, their icon images would load
  // again and the bar would blink. A button is made again only when its item changed (an extension
  // reloaded). key -> { owner, button }.
  const activityButtons = new Map();
  const makeSep = () => Object.assign(document.createElement('span'), { className: 'activity-sep' });
  const activitySep = makeSep();
  const projectSep = makeSep(); // before the icons of this project's extensions

  function activityButton(key, owner, icon, onClick) {
    const kept = activityButtons.get(key);
    if (kept?.owner === owner) return kept.button;
    const b = document.createElement('button');
    b.type = 'button';
    b.append(icon());
    b.addEventListener('click', onClick);
    activityButtons.set(key, { owner, button: b });
    return b;
  }

  function setButtonState(b, { on, title, badge }) {
    b.classList.add('activity-btn');
    b.classList.toggle('on', !!on);
    if (b.title !== title) {
      b.title = title;
      b.setAttribute('aria-label', title);
    }
    b.setAttribute('aria-pressed', String(on));
    const text = badge ? String(badge) : '';
    let el = b.querySelector('.activity-badge');
    if (!text) return el?.remove();
    if (!el) b.append((el = Object.assign(document.createElement('span'), { className: 'activity-badge' })));
    if (el.textContent !== text) el.textContent = text;
  }

  function paneButton(id) {
    const def = panes.get(id);
    const b = activityButton(`pane:${id}`, def, () => def.icon(), () => showPane(id));
    setButtonState(b, { on: id === pane && !sideHidden() && !(id === 'agents' && openId), title: def.title() });
    return b;
  }

  function viewButton(id) {
    const b = activityButton(`view:${id}`, views.get(id), () => viewIcon(id), () => openView(id)); // already open: stays
    setButtonState(b, { on: id === openId, title: viewTitle(id), badge: badges.get(id) });
    return b;
  }

  // An icon from extensions' icon field: an image file of the extension ("open.svg"), SVG markup
  // ("<svg ...>", drawn with the text color) or a short text such as an emoji.
  function buttonIcon(extId, icon) {
    const text = String(icon || '').trim();
    if (/^<svg[\s>]/i.test(text)) return Object.assign(document.createElement('span'), { className: 'activity-svg', innerHTML: text });
    if (/^[\w./-]+\.(svg|png|jpe?g|gif|webp)$/i.test(text)) {
      const img = document.createElement('img');
      img.src = urlOf(extId, text);
      img.alt = '';
      img.draggable = false;
      return img;
    }
    return Object.assign(document.createElement('span'), { textContent: text ? [...text].slice(0, 4).join('') : '🧩' });
  }

  function extButton(key) {
    const { ext, def } = extButtons.get(key);
    const b = activityButton(`button:${key}`, def, () => buttonIcon(ext, def.icon), () => {
      try {
        Promise.resolve(def.run()).catch((err) => console.warn(`[ext:${ext}] button`, err));
      } catch (err) {
        console.warn(`[ext:${ext}] button`, err);
      }
    });
    let title = '';
    try {
      title = String((typeof def.title === 'function' ? def.title() : def.title) || '');
    } catch {}
    setButtonState(b, { on: false, title, badge: null });
    b.dataset.ext = ext;
    return b;
  }

  // Moves nodes only when the items changed: cheap, but there is no need.
  const fill = (box, nodes) => {
    if (box && (nodes.length !== box.children.length || nodes.some((n, i) => box.children[i] !== n))) box.replaceChildren(...nodes);
  };

  function paintActivity() {
    const top = activityEl?.querySelector('.activity-top');
    if (!top) return;
    const ids = [...views.keys()].filter((id) => !views.get(id).hidden && (views.get(id).builtIn || live.has(id)));
    ids.sort((a, b) => Number(!!views.get(b).builtIn) - Number(!!views.get(a).builtIn));
    // Each extension's screen icon, then its buttons, on the bar it picked.
    const extIds = [...new Set([...ids, ...[...extButtons.values()].map((x) => x.ext)])];
    const on = { activity: [], project: [], top: [] };
    for (const id of extIds) {
      const place = barOf(id);
      const bar = on[place === 'activity' && live.get(id)?.info.projects ? 'project' : place];
      if (ids.includes(id)) bar.push(viewButton(id));
      for (const [key, x] of extButtons) if (x.ext === id && live.has(id)) bar.push(extButton(key));
    }
    fill(top, [...[...panes.keys()].map(paneButton), ...(on.activity.length ? [activitySep] : []), ...on.activity, ...(on.project.length ? [projectSep] : []), ...on.project]);
    fill(topbarEl, on.top);
    if (topbarEl) topbarEl.hidden = !on.top.length;
  }

  // The open screen's icon in its header, kept per screen for the same reason as the bar's.
  const headIcons = new Map(); // id -> { owner, node }

  function paintViewHead() {
    if (!openId) return;
    let head = headIcons.get(openId);
    if (head?.owner !== views.get(openId)) headIcons.set(openId, (head = { owner: views.get(openId), node: viewIcon(openId) }));
    const iconBox = viewEl.querySelector('.ext-view-icon');
    if (iconBox.firstChild !== head.node || iconBox.childNodes.length !== 1) iconBox.replaceChildren(head.node);
    viewEl.querySelector('.ext-view-title').textContent = viewTitle(openId);
    const close = viewEl.querySelector('.ext-view-close');
    close.title = t('changes.close');
    close.setAttribute('aria-label', close.title);
  }

  function renderView({ force = false } = {}) {
    const view = openId && views.get(openId);
    if (!view) return;
    if (!force && view.keep?.()) return; // e.g. a form being filled
    const scroll = viewBody.scrollTop;
    viewBody.replaceChildren();
    try {
      view.render(viewBody);
    } catch (err) {
      console.warn(`[ext:${openId}] view`, err);
      viewBody.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: String(err?.message || err) }));
    }
    viewBody.scrollTop = scroll;
  }

  function leaveView() {
    try {
      views.get(openId)?.leave?.();
    } catch (err) {
      console.warn(`[ext:${openId}] leave`, err);
    }
  }

  function openView(id) {
    if (!views.has(id)) return;
    if (openId === id) return renderView();
    if (openId) leaveView();
    closeMenu();
    if (memoryCwd) closeMemory();
    openId = id;
    window.api.ui.set(VIEW_KEY, id);
    viewEl.classList.remove('hidden');
    viewBody.scrollTop = 0;
    paintViewHead();
    renderView({ force: true });
    // Its side bar comes with it; another extension's goes away.
    // A screen from the Extensions list (the details) keeps that list; any other without its own
    // side bar hides it.
    if (sides.has(id)) setPane(`ext:${id}`);
    else if (!views.get(id).builtIn || pane !== 'extensions') setPane(NONE);
    paintActivity();
    paintLayout();
  }

  // layout: false when whoever closes it repaints the layout itself.
  function closeView({ layout = true } = {}) {
    if (!openId) return;
    leaveView();
    const owner = openId;
    openId = null;
    if (sideOf(pane) === owner || pane === NONE) setPane('agents'); // its side bar goes with it
    window.api.ui.set(VIEW_KEY, null);
    viewBody.replaceChildren();
    viewEl.classList.add('hidden');
    paintActivity();
    if (layout) {
      paintLayout();
      focusActive();
    }
  }

  viewEl.querySelector('.ext-view-close').addEventListener('click', () => dismissView());
  document.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key !== 'Escape' || !openId || document.querySelector('.modal:not(.hidden)')) return;
      const target = ev.target;
      if (target?.closest?.('#convo, #search-panel, .tb-search, .palette')) return; // Esc there belongs to them
      if (target?.matches?.('input, textarea, select') && viewEl.contains(target)) return target.blur();
      ev.stopPropagation();
      if (views.get(openId)?.escape?.()) return; // the screen used it (e.g. closed a card)
      dismissView();
    },
    true,
  );

  // ---------- Panel beside the conversation ----------
  // An extension's panel (ext.panel.set) on the right of the open conversation, both on screen at
  // the same time. One at a time. It shows only with the conversation, and which one is open and
  // its width come back on the next launch.
  const PANEL_KEY = 'convo-panel';
  const PANEL_WIDTH_KEY = 'convo-panel-width';
  const PANEL_MIN = 240;
  const PANEL_MAX = 900;
  const panels = new Map(); // ext id -> { title?, render(body, agent), keep?(agent), leave?() }
  const convoSection = document.getElementById('convo');
  const panelEl = document.getElementById('convo-panel');
  const panelBody = panelEl.querySelector('.convo-panel-body');
  const panelGrip = panelEl.querySelector('.convo-panel-grip');
  // The one the user left open. It stays while its extension reloads or is away (another
  // project's), and shows again when it is back.
  let panelId = window.api.ui.get(PANEL_KEY);
  let panelShown = null; // the one drawn now
  let panelAgent = null; // the conversation it was drawn for

  const openPanelId = () => (panels.has(panelId) ? panelId : null);

  function setPanelWidth(px, save) {
    const width = Math.round(Math.max(PANEL_MIN, Math.min(PANEL_MAX, px)));
    convoSection.style.setProperty('--convo-panel-w', `${width}px`);
    if (save) window.api.ui.set(PANEL_WIDTH_KEY, width);
  }
  const savedWidth = Number(window.api.ui.get(PANEL_WIDTH_KEY));
  if (savedWidth) setPanelWidth(savedWidth);

  function paintPanelHead() {
    if (!panelShown) return;
    let title = '';
    try {
      title = panels.get(panelShown).title?.() || '';
    } catch {}
    panelEl.querySelector('.convo-panel-title').textContent = title || live.get(panelShown)?.info.name || panelShown;
  }

  // Draws the open panel, or takes it away. Without force, a panel that says keep(agent) stays as
  // it is (e.g. something being typed).
  function paintPanel({ force = false } = {}) {
    const id = openPanelId();
    const agent = agents.has(activeId) ? agentInfo(agents.get(activeId)) : null;
    const changed = id !== panelShown;
    if (changed && panelShown) {
      try {
        panels.get(panelShown)?.leave?.();
      } catch (err) {
        console.warn(`[ext:${panelShown}] panel leave`, err);
      }
    }
    panelShown = id;
    panelEl.hidden = !id;
    convoSection.classList.toggle('with-panel', !!id);
    if (!id) return panelBody.replaceChildren();
    if (changed) panelEl.querySelector('.convo-panel-icon').replaceChildren(iconNode(live.get(id)?.info));
    const def = panels.get(id);
    if (!force && !changed && def.keep?.(agent)) return;
    panelAgent = activeId;
    paintPanelHead();
    const scroll = changed ? 0 : panelBody.scrollTop;
    panelBody.replaceChildren();
    try {
      def.render(panelBody, agent);
    } catch (err) {
      console.warn(`[ext:${id}] panel`, err);
      panelBody.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: String(err?.message || err) }));
    }
    panelBody.scrollTop = scroll;
  }

  function openPanel(id) {
    if (!panels.has(id)) return;
    panelId = id;
    window.api.ui.set(PANEL_KEY, id);
    paintPanel();
    // It lives beside the conversation: a screen in the center gives its place back.
    showEmployees();
    setConvoOpen(true);
    paintAgentBar();
  }

  function closePanel(id) {
    if (!panelId || (id && panelId !== id)) return;
    panelId = null;
    window.api.ui.set(PANEL_KEY, null);
    const typing = panelEl.contains(document.activeElement);
    paintPanel();
    paintAgentBar();
    if (typing) focusActive();
  }

  panelEl.querySelector('.convo-panel-close').addEventListener('click', () => closePanel());

  // The grip on its left edge: drag it, or use the arrow keys. The terminal follows (it watches
  // its own size).
  panelGrip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    panelGrip.setPointerCapture(ev.pointerId);
    panelGrip.classList.add('dragging');
    const right = panelEl.getBoundingClientRect().right;
    const move = (e) => setPanelWidth(right - e.clientX);
    const end = () => {
      panelGrip.removeEventListener('pointermove', move);
      panelGrip.classList.remove('dragging');
      setPanelWidth(panelEl.offsetWidth, true);
    };
    panelGrip.addEventListener('pointermove', move);
    panelGrip.addEventListener('lostpointercapture', end, { once: true });
  });
  panelGrip.addEventListener('keydown', (ev) => {
    const step = { ArrowLeft: 20, ArrowRight: -20 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    setPanelWidth(panelEl.offsetWidth + step, true);
  });

  // ---------- Agent bar ----------
  // Buttons next to the agent's name at the top of the conversation. A provider gets the open
  // agent and returns [{ icon, label, title, run, on, busy, state, menu }]. With `menu` (a list of
  // entries, or a function that returns one) the button opens a dropdown menu like the app's
  // menus. Entry: { icon, avatar, label, hint, title, run, busy, state, disabled, danger } or
  // { separator: true }.
  const agentBarEl = document.getElementById('convo-ext');
  const agentBar = new Map(); // provider -> extension id
  const barMenuEl = document.createElement('div');
  barMenuEl.className = 'menu convo-ext-menu hidden';
  barMenuEl.setAttribute('role', 'menu');
  document.body.append(barMenuEl);
  let barMenuKey = null; // which button has the menu open: `${ext}\n${label}`
  let barItems = [];

  const barKey = (item) => `${item.ext}\n${item.label || item.icon || ''}`;
  const stateCls = (item) => [item.busy && 'busy', ['done', 'failed'].includes(item.state) && item.state].filter(Boolean);

  function closeBarMenu() {
    if (!barMenuKey) return;
    barMenuKey = null;
    barMenuEl.classList.add('hidden');
    for (const b of agentBarEl?.querySelectorAll('.convo-ext-btn.open') || []) b.classList.remove('open');
  }

  function paintBarMenu() {
    const item = barItems.find((i) => barKey(i) === barMenuKey);
    const anchor = [...(agentBarEl?.children || [])].find((b) => b.dataset.key === barMenuKey);
    if (!item || !anchor) return closeBarMenu();
    let entries = [];
    try {
      entries = (typeof item.menu === 'function' ? item.menu() : item.menu) || [];
    } catch (err) {
      console.warn(`[ext:${item.ext}] menu`, err);
    }
    const scroll = barMenuEl.scrollTop;
    barMenuEl.replaceChildren(
      ...entries.map((entry) => {
        if (entry?.separator) return Object.assign(document.createElement('div'), { className: 'menu-sep' });
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.className = ['convo-ext-entry', entry.danger && 'danger', ...stateCls(entry)].filter(Boolean).join(' ');
        b.disabled = !!entry.disabled || typeof entry.run !== 'function';
        if (entry.title) b.title = entry.title;
        b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-icon', textContent: entry.icon || '' }));
        for (const src of [].concat(entry.avatar || [])) {
          b.append(Object.assign(document.createElement('img'), { className: 'convo-ext-avatar', src, alt: '', draggable: false }));
        }
        b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-label', textContent: entry.label || '' }));
        if (entry.hint) b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-hint', textContent: entry.hint }));
        b.addEventListener('click', () => {
          closeBarMenu();
          entry.run();
        });
        return b;
      }),
    );
    barMenuEl.classList.remove('hidden');
    anchor.classList.add('open');
    const r = anchor.getBoundingClientRect();
    const w = barMenuEl.offsetWidth;
    barMenuEl.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    barMenuEl.style.top = `${r.bottom + 4}px`;
    barMenuEl.style.maxHeight = `${Math.max(120, window.innerHeight - r.bottom - 16)}px`;
    barMenuEl.scrollTop = scroll;
  }

  function paintAgentBar() {
    if (panelShown && panelAgent !== activeId) paintPanel(); // another conversation
    if (!agentBarEl) return;
    const agent = agents.get(activeId);
    const items = [];
    if (agent) {
      for (const [provider, id] of agentBar) {
        try {
          for (const item of provider(agentInfo(agent)) || []) {
            if (item && (typeof item.run === 'function' || item.menu)) items.push({ ...item, ext: id });
          }
        } catch (err) {
          console.warn(`[ext:${id}] agentBar`, err);
        }
      }
    }
    barItems = items;
    const { button } = OfficeHub.ui;
    agentBarEl.replaceChildren(
      ...items.map((item) => {
        const key = barKey(item);
        const cls = ['convo-ext-btn', item.menu && 'has-menu', item.on && 'on', ...stateCls(item)].filter(Boolean).join(' ');
        const b = button(cls, '', () => {
          if (!item.menu) return item.run();
          if (barMenuKey === key) return closeBarMenu();
          closeMenu(); // the app's own menu
          barMenuKey = key;
          paintBarMenu();
        }, item.title || item.label || '');
        if (typeof item.on === 'boolean') b.setAttribute('aria-pressed', String(item.on));
        if (item.menu) {
          b.setAttribute('aria-haspopup', 'menu');
          b.addEventListener('mousedown', (ev) => ev.stopPropagation()); // the click toggles it
        }
        if (item.icon) b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-icon', textContent: item.icon }));
        if (item.label) b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-label', textContent: item.label }));
        if (item.menu) b.append(Object.assign(document.createElement('span'), { className: 'convo-ext-caret', textContent: '▾' }));
        b.dataset.ext = item.ext;
        b.dataset.key = key;
        return b;
      }),
    );
    agentBarEl.hidden = !items.length;
    // An open menu follows the changes (e.g. a workflow that started or ended).
    if (barMenuKey) paintBarMenu();
  }

  document.addEventListener('mousedown', (ev) => {
    if (barMenuKey && !barMenuEl.contains(ev.target)) closeBarMenu();
  });
  document.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key === 'Escape' && barMenuKey) {
        ev.stopPropagation();
        closeBarMenu();
      }
    },
    true,
  );
  window.addEventListener('blur', closeBarMenu);
  window.addEventListener('resize', closeBarMenu);

  function makeApi(id) {
    const entry = live.get(id);
    const own = (dispose) => {
      entry.disposers.push(dispose);
      return dispose;
    };
    return {
      id,
      t: (key, vars) => fmt(entry.strings[key] ?? key, vars),
      appT: (key, vars) => t(key, vars),
      locale: () => i18n.locale,
      invoke: (channel, ...args) => window.api.extensions.invoke(id, channel, args),
      // What other extensions expose (ctx.expose in their main.js). Rejects when it is not there.
      extensions: { call: (other, name, ...args) => window.api.extensions.call(other, name, args) },
      on(channel, cb) {
        const list = (entry.eventHandlers[channel] ||= []);
        list.push(cb);
        return own(() => list.splice(list.indexOf(cb) >>> 0, 1));
      },
      onDispose: (fn) => own(fn),
      // The extension's screen: icon in the activity bar, opens in the center.
      view: {
        set: (view) =>
          own(
            contribute(entry, 'view', () => {
              views.set(id, { ...view, icon: () => iconNode(live.get(id)?.info), builtIn: false });
              paintActivity();
              if (reopenId === id) {
                reopenId = null;
                openView(id);
              }
              return () => {
                if (openId === id) closeView();
                views.delete(id);
                paintActivity();
              };
            }),
          ),
        open: () => openView(id),
        close: () => openId === id && closeView(),
        isOpen: () => openId === id,
        rerender: () => openId === id && renderView(),
        // Text on the icon (e.g. how many are running); empty or 0 hides it.
        setBadge: (text) => {
          if (text) badges.set(id, text);
          else badges.delete(id);
          paintActivity();
        },
      },
      // Its panel on the right of the conversation, both on screen together:
      // set({ title?, render(body, agent), keep?(agent), leave?() }). agent is the open conversation's
      // (or null); render runs again when another one opens.
      panel: {
        set: (panel) =>
          own(
            contribute(entry, 'panel', () => {
              panels.set(id, panel);
              if (panelId === id) paintPanel({ force: true });
              paintAgentBar();
              return () => {
                try {
                  if (panelShown === id) panel.leave?.();
                } catch (err) {
                  console.warn(`[ext:${id}] panel leave`, err);
                }
                panels.delete(id);
                if (panelShown === id) paintPanel();
                paintAgentBar();
              };
            }),
          ),
        open: () => openPanel(id),
        close: () => closePanel(id),
        toggle: () => (openPanelId() === id && !convoSection.hidden ? closePanel(id) : openPanel(id)),
        // On screen now: open, and the conversation is showing.
        isOpen: () => openPanelId() === id && !convoSection.hidden,
        // false when the user hid this place in the extension's details.
        available: () => panels.has(id),
        rerender: () => panelShown === id && paintPanel(),
      },
      // Buttons that run something, on the extension's bar (left or top, see barOf):
      // add({ icon, title, run }). icon: an image file of the extension, SVG markup or an emoji;
      // title: a text or a function (shown on hover). refresh() repaints the titles.
      buttons: {
        add: (def) =>
          own(
            contribute(entry, 'buttons', () => {
              const key = `${id}#${++buttonKeys}`;
              extButtons.set(key, { ext: id, def });
              paintActivity();
              return () => {
                extButtons.delete(key);
                activityButtons.delete(`button:${key}`);
                paintActivity();
              };
            }),
          ),
        refresh: () => paintActivity(),
        // Where the buttons are now: 'activity' (the bar on the left) or 'top'.
        bar: () => barOf(id),
      },
      // Its settings, on its details page in the Extensions screen: set({ render(body) }). They show
      // while it is on, whatever its places and projects are. rerender() when what they show changes.
      settings: {
        set: (settings) => {
          entry.settings = settings;
          paintSettings();
          return own(() => {
            if (entry.settings !== settings) return;
            entry.settings = null;
            paintSettings();
          });
        },
        rerender: () => {
          const body = document.querySelector(`.store-settings-body[data-ext="${id}"]`);
          if (body) renderSettings(id, body);
        },
      },
      // Its own side bar, shown in the app's side bar (with scroll) while its screen is open.
      // Comes with the screen, so it follows the "side bar" place.
      side: {
        set: (side) =>
          own(
            contribute(entry, 'view', () => {
              sides.set(id, side);
              if (openId === id) setPane(`ext:${id}`);
              return () => {
                if (sideOf(pane) === id) {
                  setPane('agents');
                  paintLayout();
                }
                sides.delete(id);
              };
            }),
          ),
        rerender: () => sideOf(pane) === id && renderSide(),
        isShown: () => sideOf(pane) === id && !sideHidden(),
      },
      // The app's theme, for what CSS variables don't reach: { id, dark, colors } (colors: the
      // theme's ui and term). onChange(fn) runs when it changes.
      theme: {
        get: () => themeInfo(),
        onChange: (fn) => own(AppTheme.onChange(() => fn(themeInfo()))),
      },
      palette: { add: (provider) => own(contribute(entry, 'palette', () => OfficeHub.addCommands(provider))) },
      agentBar: {
        add: (provider) =>
          own(
            contribute(entry, 'agentBar', () => {
              agentBar.set(provider, id);
              paintAgentBar();
              return () => {
                agentBar.delete(provider);
                paintAgentBar();
              };
            }),
          ),
        refresh: () => paintAgentBar(),
      },
      offices: {
        list: () => [...officeEls.keys()].map((cwd) => ({ cwd, name: officeOf(cwd).name, look: officeOf(cwd).look || {} })),
        open: (cwd) => switchOffice(cwd), // goes to the office, like picking it on the top bar
        // The office picked on the top bar, for the whole window. A screen shows this one and
        // follows onChange; set(cwd) picks another (e.g. a search hit of another office).
        current: () => currentOfficeCwd(),
        set: (cwd) => followOffice(cwd),
        onChange: (fn) => {
          officeListeners.add(fn);
          return own(() => officeListeners.delete(fn));
        },
        get: (cwd) => ({ cwd, name: officeOf(cwd).name, description: officeOf(cwd).description || '', look: officeOf(cwd).look || {} }),
        // Offices the side list keeps even without agents (e.g. with open tasks). In an empty
        // office the list shows label, a link that calls open(cwd).
        keep: (cwds, { label = '', open } = {}) => {
          const next = { cwds: new Set(cwds || []), label, open: open || (() => {}) };
          const before = keeps.get(id);
          keeps.set(id, next);
          const same = before && before.label === label && before.cwds.size === next.cwds.size && [...next.cwds].every((c) => before.cwds.has(c));
          if (!same) relayoutOffices();
          if (!entry.keepDisposer) {
            entry.keepDisposer = own(() => {
              keeps.delete(id);
              relayoutOffices();
            });
          }
        },
        // The office's room: { wall, floor, sofa }, indexes of art.room.palette (without one: automatic).
        setLook: async (cwd, look) => {
          const { office } = await window.api.updateOffice(cwd, { look });
          offices[cwd] = office;
          agentsChanged();
          return office.look || {};
        },
        // The office panel is gone, and so is its room: kept so older extensions still load.
        setRoomAction: () => () => {},
      },
      // Points in the ranking. tile and section were parts of the office panel, which is gone: they
      // do nothing, kept so older extensions still load.
      hub: {
        tile: () => () => {},
        section: () => () => {},
        // fn(cwd, agentId, month 'YYYY-MM') -> tasks the agent finished that month (10 points each).
        score: (fn) => {
          hubScores.set(fn, id);
          repaintHub();
          return own(() => hubScores.delete(fn) && repaintHub());
        },
        refresh: () => repaintHub(),
        // Reading the points: what every extension's score gives the agent in the month, and
        // whether any extension scores at all.
        scoreOf: (cwd, agentId, month) => hubScore(cwd, agentId, month),
        hasScores: () => hubScores.size > 0,
        // fn() when an extension called refresh or a score changed.
        onRefresh: (fn) => {
          hubListeners.add(fn);
          return own(() => hubListeners.delete(fn));
        },
      },
      // The time clock: milliseconds the agent worked in the month ('YYYY-MM', default this
      // month). The app keeps 70 days.
      clock: {
        workedInMonth: (agentId, month) => (typeof OfficeHub !== 'undefined' ? OfficeHub.workedInMonth(agentId, month) : 0),
      },
      agents: {
        list: (cwd) => [...agents.values()].filter((a) => !cwd || a.def.cwd === cwd).map(agentInfo),
        get: (agentId) => (agents.has(agentId) ? agentInfo(agents.get(agentId)) : null),
        active: () => (agents.has(activeId) ? agentInfo(agents.get(activeId)) : null), // the open conversation
        open: (agentId) => activate(agentId),
        // Answers a permission request without opening the conversation; resolves to an error text or null.
        answer: (agentId, allow) => answerApproval(agentId, allow),
        // Something about the agents changed (status, name, office, look).
        onChange: (fn) => {
          agentListeners.add(fn);
          return own(() => agentListeners.delete(fn));
        },
      },
      // The agent's ⋯ menu (in the employees list): fn(agent) -> [{ label, run(agentId) }].
      // A mark after the agent's name in the side list: fn(agent) -> { text, title } | null.
      // Call refreshMarks() when what it returns changes.
      agentMarks: {
        add: (fn) => {
          agentMarks.set(fn, id);
          paintMarks();
          return own(() => agentMarks.delete(fn) && paintMarks());
        },
        refresh: () => paintMarks(),
      },
      agentMenu: {
        add: (fn) => {
          agentMenus.set(fn, id);
          return own(() => agentMenus.delete(fn));
        },
      },
      // The history search: hits the extension's main part returned are opened here.
      search: {
        onOpen: (fn) => {
          hitOpeners.set(id, fn);
          return own(() => hitOpeners.get(id) === fn && hitOpeners.delete(id));
        },
      },
      // The window is in a browser on another computer (Remote's desktop mode): hide what opens
      // something on this one. showPage(iframe, url) shows an artifact:// page there. null here.
      remote: window.RemoteDesktop ? { showPage: window.RemoteDesktop.showPage } : null,
      // Your name and picture (you are a column on the task board, for example).
      me: () => ({ name: meName(), avatar: typeof meAvatarSrc !== 'undefined' ? meAvatarSrc : '' }),
      // The app's drawing kits: the office room (walls, floor, desks) and the pixel avatars.
      art: { room: window.OfficeRoom, avatar: window.HabblaudAvatar },
      ui: {
        ...OfficeHub.ui,
        chime: (kind) => OfficeHub.chime(kind),
        confirm: (text) => confirm(text),
        confetti: () => OfficeHub.confetti(),
        // A short message at the bottom right that closes by itself (see toast.js):
        // toast(text) or toast({ text, detail, tone: 'info' | 'ok' | 'error', icon, actions: [{ label, run }], duration }).
        toast: (opts) => Toast.show(opts),
        openExternal: (url) => window.api.openExternal(url),
        // "3 min ago", "yesterday 14:30"... in the app's language.
        when: (iso) => whenLabel(iso),
        tokens: (n) => shortTokens(n),
        tildify: (p) => tildify(p),
        // The app's Markdown editor (colored source): { value, setValue(text),
        // setPlaceholder(text), focus(), toEnd(), scrollTop, openSearch(), closeSearch(),
        // searchOpen }. opts: { onChange }. ⌘F / Ctrl+F opens find and replace.
        markdownEditor: (node, opts) => NotesEditor.create(node, { phrases: searchPhrases(), ...opts }),
        // Markdown -> HTML (GitHub flavor). Text is escaped and raw HTML shows as text, so the
        // result can go in innerHTML; links keep only http(s) and mailto. opts: { tasks: true }
        // enables the task checkboxes, each with data-task (see toggleTask).
        markdown: (text, opts) => NotesEditor.render(text, opts),
        // The text with the task at data-task checked or not; null if it is not there anymore.
        toggleTask: (text, offset, done) => NotesEditor.toggleTask(text, offset, done),
      },
    };
  }

  // The texts of the editor's find and replace panel (CodeMirror phrase keys).
  const SEARCH_PHRASES = {
    Find: 'find', Replace: 'replace', next: 'next', previous: 'previous', all: 'all',
    'match case': 'matchCase', regexp: 'regexp', 'by word': 'byWord', replace: 'replaceOne',
    'replace all': 'replaceAll', close: 'close', 'current match': 'currentMatch', 'on line': 'onLine',
    'replaced match on line $': 'replacedOne', 'replaced $ matches': 'replacedAll',
  };
  const searchPhrases = () =>
    Object.fromEntries(Object.entries(SEARCH_PHRASES).map(([k, key]) => [k, t(`editor.search.${key}`)]));

  function addNode(entry, node) {
    document.head.append(node);
    entry.nodes.push(node);
  }

  async function load(info) {
    const entry = { info, strings: {}, disposers: [], eventHandlers: {}, nodes: [], contribs: [] };
    live.set(info.id, entry);
    entry.strings = await window.api.extensions.strings(info.id).catch(() => ({}));
    if (info.style) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = urlOf(info.id, info.style);
      addNode(entry, link);
    }
    if (info.renderer) {
      const script = document.createElement('script');
      script.src = urlOf(info.id, info.renderer);
      pending.set(script.src, info.id);
      script.onerror = () => {
        entry.error = t('extensions.error.windowFailed');
        paintSettings();
      };
      script.onload = () => {
        pending.delete(script.src);
        paintSettings(); // the places it registered get their checkboxes
      };
      addNode(entry, script);
    }
  }

  function unload(id) {
    const entry = live.get(id);
    if (!entry) return;
    live.delete(id);
    for (const fn of entry.disposers.reverse()) {
      try {
        fn();
      } catch (err) {
        console.warn(`[ext:${id}] dispose`, err);
      }
    }
    for (const node of entry.nodes) node.remove();
  }

  // Loads what was turned on, removes what was turned off. A changed extension (reload)
  // is unloaded and loaded again.
  let list = [];
  async function sync() {
    list = await window.api.extensions.list().catch(() => []);
    const want = new Map(list.filter((e) => e.active).map((e) => [e.id, e]));
    for (const [id, entry] of live) {
      const next = want.get(id);
      if (!next || next.dir !== entry.info.dir || next.version !== entry.info.version || next.rev !== entry.info.rev || reloading.has(id)) unload(id);
    }
    reloading.clear();
    // Same extension, new options: show or hide its places without loading it again.
    let projectsChanged = false;
    for (const [id, entry] of live) {
      const before = JSON.stringify(entry.info.projects);
      entry.info = want.get(id);
      if (JSON.stringify(entry.info.projects) !== before) projectsChanged = true;
      for (const c of entry.contribs) applyContrib(entry, c);
    }
    paintActivity(); // the bar of the icons may have changed
    if (projectsChanged) {
      paintMarks();
      repaintHub();
      relayoutOffices(); // offices it keeps in the list
    }
    for (const [id, info] of want) if (!live.has(id)) await load(info);
    paintSettings();
  }
  const reloading = new Set();

  window.MiniOffice = {
    // Called by the extension's renderer.js while it loads.
    extension(setup) {
      const src = document.currentScript?.src;
      const id = src && pending.get(src);
      if (!id || !live.has(id)) return console.warn('[ext] MiniOffice.extension called outside an extension script');
      try {
        const dispose = setup(makeApi(id));
        if (typeof dispose === 'function') live.get(id).disposers.push(dispose);
      } catch (err) {
        console.warn(`[ext:${id}]`, err);
        live.get(id).error = String(err?.message || err);
        paintSettings();
      }
    },
  };

  window.api.extensions.onEvent((id, channel, payload) => {
    for (const cb of [...(live.get(id)?.eventHandlers[channel] || [])]) {
      try {
        cb(payload);
      } catch (err) {
        console.warn(`[ext:${id}] ${channel}`, err);
      }
    }
  });
  window.api.extensions.onChanged(sync);
  window.api.onI18n(async () => {
    for (const [id, entry] of live) entry.strings = await window.api.extensions.strings(id).catch(() => entry.strings);
    list = await window.api.extensions.list().catch(() => list);
    for (const info of list) if (live.has(info.id) && info.active) live.get(info.id).info = info;
    paintActivity();
    paintViewHead();
    renderView({ force: true });
    renderSide({ force: true });
    paintPanel({ force: true });
    paintAgentBar();
    paintSettings();
  });

  // ---------- For the store (extension-store.js) ----------

  // Something about the extensions changed: the store repaints.
  const changeListeners = new Set();
  function paintSettings() {
    for (const fn of changeListeners) {
      try {
        fn();
      } catch (err) {
        console.warn('[ext] store', err);
      }
    }
  }

  // Fills a box of the details page with the extension's own settings (ext.settings.set).
  function renderSettings(id, body) {
    body.replaceChildren();
    try {
      live.get(id)?.settings?.render(body);
    } catch (err) {
      console.warn(`[ext:${id}] settings`, err);
      body.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: String(err?.message || err) }));
    }
  }

  // A built-in screen (the extension details). hidden: no icon on the bar, it opens from the
  // side bar instead.
  function addView(id, def) {
    views.set(id, { ...def, builtIn: true });
    paintActivity();
    if (reopenId === id) {
      reopenId = null;
      openView(id);
    }
  }

  const errorText = (res) => {
    const key = `extensions.error.${res.error}`;
    const text = t(key, { detail: res.detail || '' });
    return text === key ? t('extensions.error', { detail: res.detail || res.error }) : text;
  };

  sync();
  return {
    sync,
    list: () => list,
    paintAgentBar,
    open: openView,
    closeView,
    viewOpen: () => openId,
    rerenderView: (id) => openId === id && renderView(),
    repaintViewHead: () => paintViewHead(),
    addView,
    addPane,
    showPane,
    pane: () => (sideHidden() ? null : pane),
    employeesSelected,
    showEmployees,
    agentsChanged,
    officeChanged,
    paintMarks,
    keptOffices: () => [...new Set([...keeps].flatMap(([id, k]) => [...k.cwds].filter((cwd) => availableIn(id, cwd))))],
    keepers: (cwd) => [...keeps].filter(([id, k]) => k.cwds.has(cwd) && availableIn(id, cwd)).map(([, k]) => k),
    // Items of the agent's ⋯ menu from extensions: [{ label, run(agentId) }].
    agentMenuItems: (agentId) => {
      const agent = agents.get(agentId);
      if (!agent) return [];
      return [...agentMenus].flatMap(([fn, extId]) => {
        if (!availableIn(extId, agent.def.cwd)) return [];
        try {
          return (fn(agentInfo(agent)) || []).map((item) => ({ label: item.label, run: () => item.run(agentId) }));
        } catch (err) {
          console.warn(`[ext:${extId}] agentMenu`, err);
          return [];
        }
      });
    },
    openHit: (hit) => {
      // An extension of some projects has no screen in the others: go to the hit's office first.
      if (hit.cwd && live.get(hit.ext)?.info.projects) followOffice(hit.cwd);
      const fn = hitOpeners.get(hit.ext);
      if (fn) fn(hit);
    },
    onChange: (fn) => changeListeners.add(fn),
    iconNode,
    errorText,
    // Places the extension's window part registered in (known once it ran).
    placesOf: (id) => PLACES.filter((place) => live.get(id)?.contribs.some((c) => c.place === place)),
    hasSettings: (id) => !!live.get(id)?.settings,
    renderSettings,
    windowError: (id) => live.get(id)?.error || null,
    markReloading: (id) => reloading.add(id),
  };
})();
