// Extensions, like VS Code's: the Extensions icon on the activity bar turns the side bar into the
// list of extensions (search, Installed, Disabled, Problems); clicking one opens its details in the
// center (icon, buttons, where it shows up, README). Installing from a folder and opening the
// extensions folder are in the list header. Replaced the old Settings > Extensions tab.
//
// Runs after extensions.js and uses ExtensionHost and the renderer's functions (t, OfficeHub...).

const ExtensionStore = (() => {
  const PANE = 'extensions'; // side bar pane
  const DETAILS = 'extension'; // center screen with one extension (not on the bar)
  const { el, button } = OfficeHub.ui;
  const sideEl = document.getElementById('side-extensions');

  let selected = null; // extension id shown in the details
  let query = '';
  let flashText = '';
  let flashError = false;
  let body = null; // the details screen body while open
  let readmeFor = null; // id whose README is loaded
  let readmeText = '';

  // Three squares and a loose one, like VS Code's extensions icon.
  const ICON_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="8.5" width="6" height="6" rx="1" /><rect x="3.5" y="14.5" width="6" height="6" rx="1" /><rect x="9.5" y="14.5" width="6" height="6" rx="1" /><rect x="13" y="3.5" width="6" height="6" rx="1" transform="rotate(18 16 6.5)" /></svg>';

  function storeIcon() {
    const span = document.createElement('span');
    span.className = 'store-bar-icon';
    span.innerHTML = ICON_SVG;
    return span;
  }

  function flash(text, error = false) {
    flashText = text;
    flashError = error;
    const node = sideEl?.querySelector('.store-flash');
    if (node) {
      node.textContent = text;
      node.classList.toggle('error', error);
    }
  }

  const fold = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();

  function matches(ext) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const hay = fold(`${ext.name} ${ext.id} ${ext.description} ${ext.author}`);
    return words.every((w) => hay.includes(w));
  }

  // Big or small icon of an extension: its image, its emoji, or the puzzle piece.
  function extIcon(ext, cls) {
    const box = el('span', cls);
    box.append(ExtensionHost.iconNode(ext.valid ? ext : null));
    return box;
  }

  // ---------- Markdown (README) ----------
  // Just what a README needs: headings, paragraphs, lists, code, quotes, links, bold, italic.
  // Built as DOM nodes, never as HTML, so a README cannot run anything.

  function inline(text) {
    const out = document.createDocumentFragment();
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g;
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index > last) out.append(text.slice(last, m.index));
      const tok = m[0];
      if (m[1]) out.append(el('code', '', tok.slice(1, -1)));
      else if (m[2]) out.append(el('strong', '', tok.slice(2, -2)));
      else if (m[3]) out.append(el('em', '', tok.slice(1, -1)));
      else {
        const [, label, url] = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
        if (/^https?:\/\//i.test(url)) {
          const a = el('a', 'store-link', label);
          a.href = url;
          a.title = url;
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            window.api.openExternal(url);
          });
          out.append(a);
        } else out.append(el('span', '', label));
      }
      last = m.index + tok.length;
    }
    if (last < text.length) out.append(text.slice(last));
    return out;
  }

  function markdown(src) {
    const root = el('div', 'store-md');
    const lines = String(src).replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    let para = [];
    const flushPara = () => {
      if (!para.length) return;
      const p = el('p');
      p.append(inline(para.join(' ')));
      root.append(p);
      para = [];
    };
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*```/);
      if (fence) {
        flushPara();
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
        i++;
        const pre = el('pre');
        pre.append(el('code', '', code.join('\n')));
        root.append(pre);
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        flushPara();
        const h = el(`h${Math.min(heading[1].length + 1, 6)}`);
        h.append(inline(heading[2]));
        root.append(h);
        i++;
        continue;
      }
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        flushPara();
        const ordered = /^\s*\d+\./.test(line);
        const listEl = el(ordered ? 'ol' : 'ul');
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          let item = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, '');
          i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
          const li = el('li');
          li.append(inline(item));
          listEl.append(li);
        }
        root.append(listEl);
        continue;
      }
      if (/^\s*>/.test(line)) {
        flushPara();
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
        const bq = el('blockquote');
        bq.append(inline(quote.join(' ')));
        root.append(bq);
        continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
        flushPara();
        root.append(el('hr'));
        i++;
        continue;
      }
      if (!line.trim()) flushPara();
      else para.push(line.trim());
      i++;
    }
    flushPara();
    return root;
  }

  // ---------- List ----------

  function listItem(ext) {
    const shown = ext.id === selected && ExtensionHost.viewOpen() === DETAILS;
    const item = el('button', `store-item${shown ? ' on' : ''}${ext.enabled ? '' : ' off'}`);
    item.type = 'button';
    item.append(extIcon(ext, 'store-item-icon'));
    const text = el('span', 'store-item-text');
    const top = el('span', 'store-item-top');
    top.append(el('span', 'store-item-name', ext.name));
    if (ext.version) top.append(el('span', 'store-item-version', ext.version));
    text.append(top, el('span', 'store-item-desc', ext.description || (ext.error ? ext.error.split('\n')[0] : '')));
    const meta = el('span', 'store-item-meta');
    meta.append(el('span', '', ext.author || (ext.builtIn ? 'Mini Office' : '')));
    if (ext.builtIn) meta.append(el('span', 'store-tag', t('extensions.builtIn')));
    if (ext.error || ExtensionHost.windowError(ext.id)) meta.append(el('span', 'store-tag error', t('store.problem')));
    text.append(meta);
    item.append(text);
    item.addEventListener('click', () => openDetails(ext.id));
    return item;
  }

  function group(title, items) {
    const box = el('section', 'store-group');
    const head = el('h4', 'store-group-head');
    head.append(el('span', '', title), el('span', 'store-count', String(items.length)));
    box.append(head);
    for (const ext of items) box.append(listItem(ext));
    return box;
  }

  function paintList(listBox) {
    const all = ExtensionHost.list().filter(matches);
    const installed = all.filter((e) => e.valid && e.enabled);
    const disabled = all.filter((e) => e.valid && !e.enabled);
    const broken = all.filter((e) => !e.valid);
    const groups = [];
    if (installed.length || !all.length) groups.push(group(t('store.installed'), installed));
    if (disabled.length) groups.push(group(t('store.disabled'), disabled));
    if (broken.length) groups.push(group(t('store.problems'), broken));
    if (!all.length) groups.push(el('p', 'hint store-none', query ? t('store.noMatch') : t('extensions.empty')));
    listBox.replaceChildren(...groups);
  }

  // ---------- Details ----------

  async function act(fn) {
    flash('');
    const res = await fn();
    if (res?.error) flash(ExtensionHost.errorText(res), true);
    return res;
  }

  function details(ext) {
    const box = el('div', 'store-detail');
    if (!ext) {
      box.append(el('p', 'hint store-empty', t('store.pick')));
      return box;
    }
    const head = el('div', 'store-detail-head');
    head.append(extIcon(ext, 'store-detail-icon'));
    const info = el('div', 'store-detail-info');
    const title = el('div', 'store-detail-title');
    title.append(el('h2', '', ext.name));
    if (ext.version) title.append(el('span', 'store-detail-version', `v${ext.version}`));
    info.append(title);
    const meta = el('div', 'store-detail-meta');
    meta.append(el('span', '', ext.author || (ext.builtIn ? 'Mini Office' : '')), el('span', 'store-id', ext.id));
    if (ext.builtIn) meta.append(el('span', 'store-tag', t('extensions.builtIn')));
    info.append(meta);
    if (ext.description) info.append(el('p', 'store-detail-desc', ext.description));

    const actions = el('div', 'store-actions');
    if (ext.valid) {
      actions.append(
        ext.enabled
          ? button('store-btn', t('store.disable'), () => act(() => window.api.extensions.setEnabled(ext.id, false)))
          : button('store-btn primary', t('store.enable'), () => act(() => window.api.extensions.setEnabled(ext.id, true))),
      );
    }
    if (!ext.builtIn) {
      actions.append(
        button('store-btn danger', t('extensions.uninstall'), async () => {
          if (!confirm(t('extensions.confirmUninstall', { name: ext.name }))) return;
          const res = await act(() => window.api.extensions.uninstall(ext.id));
          if (!res?.error && !ExtensionHost.list().some((e) => e.id === ext.id)) selected = null;
        }),
      );
    }
    actions.append(
      button('store-btn', t('extensions.reload'), () => {
        ExtensionHost.markReloading(ext.id);
        readmeFor = null;
        return act(() => window.api.extensions.reload(ext.id));
      }, t('extensions.reloadHint')),
      button('store-btn', t('extensions.reveal'), () => window.api.extensions.reveal(ext.id)),
    );
    info.append(actions);
    head.append(info);
    box.append(head);

    if (ext.overrides) box.append(el('p', 'hint store-note', t('extensions.overrides')));
    const problem = ext.error || ExtensionHost.windowError(ext.id);
    if (problem) box.append(el('pre', 'store-error', problem));

    // Where it shows up: one checkbox per place it registered in.
    const used = ExtensionHost.placesOf(ext.id);
    if (ext.active && used.length) {
      const places = el('div', 'store-places');
      places.append(el('h3', '', t('extensions.showIn')));
      for (const place of used) {
        const label = el('label', 'check');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = ext.options?.[place] !== false;
        input.addEventListener('change', () => act(() => window.api.extensions.setOption(ext.id, place, input.checked)));
        label.append(input, el('span', '', t(`extensions.place.${place}`)));
        places.append(label);
      }
      box.append(places);
    }

    const readme = el('div', 'store-readme');
    if (readmeFor === ext.id) {
      readme.append(readmeText ? markdown(readmeText) : el('p', 'hint', t('store.noReadme')));
    } else {
      readme.append(el('p', 'hint', '…'));
      window.api.extensions.readme(ext.id).then((text) => {
        readmeFor = ext.id;
        readmeText = text || '';
        if (selected === ext.id) paint();
      });
    }
    box.append(readme);

    const foot = el('dl', 'store-facts');
    const fact = (k, v) => v && foot.append(el('dt', '', k), el('dd', '', v));
    fact(t('store.folder'), ext.dir);
    fact(t('store.status'), ext.active ? t('store.running') : ext.enabled ? t('store.notRunning') : t('store.disabled'));
    box.append(foot);
    return box;
  }

  // ---------- Side bar list ----------

  function headerButton(svg, title, onClick) {
    const b = button('store-head-btn', '', onClick, title);
    b.setAttribute('aria-label', title);
    b.innerHTML = svg;
    return b;
  }

  async function installFromFolder() {
    if (!confirm(t('extensions.trust'))) return;
    const res = await window.api.extensions.install();
    if (res?.canceled) return;
    if (res?.error) return flash(ExtensionHost.errorText(res), true);
    await ExtensionHost.sync();
    flash(t('extensions.installed', { name: ExtensionHost.list().find((e) => e.id === res.id)?.name || res.id }));
    openDetails(res.id);
  }

  function paintSide() {
    if (!sideEl) return;
    const head = el('div', 'store-side-head');
    head.append(
      el('span', 'store-side-title', t('extensions.title')),
      headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg>',
        t('extensions.install'),
        installFromFolder,
      ),
      headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /></svg>',
        t('extensions.openFolder'),
        () => window.api.extensions.reveal(null),
      ),
      headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" /></svg>',
        t('store.refresh'),
        () => ExtensionHost.sync(),
      ),
    );
    const search = el('input', 'store-search');
    search.type = 'search';
    search.placeholder = t('store.search');
    search.value = query;
    search.spellcheck = false;
    const listBox = el('div', 'store-list');
    search.addEventListener('input', () => {
      query = search.value;
      paintList(listBox); // only the list: the field keeps the focus
    });
    const flashEl = el('p', `store-flash hub-flash${flashError ? ' error' : ''}`, flashText);
    sideEl.replaceChildren(head, search, flashEl, listBox);
    paintList(listBox);
  }

  // Repaints only the list when the search has the focus (keeps what is being typed).
  function repaintSide() {
    const listBox = sideEl?.querySelector('.store-list');
    if (listBox && document.activeElement?.classList?.contains('store-search')) paintList(listBox);
    else paintSide();
  }

  // ---------- Details (center) ----------

  function openDetails(id) {
    if (selected !== id) readmeFor = null;
    selected = id;
    repaintSide(); // the selected item is marked
    if (ExtensionHost.viewOpen() === DETAILS) {
      ExtensionHost.repaintViewHead();
      ExtensionHost.rerenderView(DETAILS);
    } else ExtensionHost.open(DETAILS);
  }

  function render(container) {
    body = container;
    const all = ExtensionHost.list();
    if (!all.some((e) => e.id === selected)) selected = all.find((e) => e.valid)?.id || all[0]?.id || null;
    container.append(details(all.find((e) => e.id === selected)));
  }

  function paint() {
    repaintSide();
    if (!body) return;
    ExtensionHost.repaintViewHead();
    ExtensionHost.rerenderView(DETAILS);
  }

  const selectedExt = () => ExtensionHost.list().find((e) => e.id === selected);

  ExtensionHost.addView(DETAILS, {
    hidden: true, // opens from the side bar list
    title: () => selectedExt()?.name || t('extensions.title'),
    icon: () => {
      const ext = selectedExt();
      return ext ? ExtensionHost.iconNode(ext.valid ? ext : null) : storeIcon();
    },
    render,
    leave() {
      body = null;
      repaintSide(); // nothing selected on screen anymore
    },
  });

  ExtensionHost.addPane(PANE, {
    title: () => t('extensions.title'),
    icon: storeIcon,
    shown: () => {
      paintSide();
      ExtensionHost.sync();
      // The conversation steps aside: the center shows an extension, like VS Code.
      if (!ExtensionHost.viewOpen()) {
        const all = ExtensionHost.list();
        const id = all.some((e) => e.id === selected) ? selected : all.find((e) => e.valid)?.id || all[0]?.id;
        if (id) openDetails(id);
      }
    },
  });

  // List changed (installed, turned on/off, reload): repaint the list and the details.
  ExtensionHost.onChange(paint);
  window.api.onI18n(() => setTimeout(paintSide, 0));

  paintSide();
  return { open: () => ExtensionHost.showPane(PANE) };
})();
