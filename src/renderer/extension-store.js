// Extensions, like VS Code's: the Extensions icon on the activity bar turns the side bar into the
// list of extensions (search, Installed, Disabled, Problems); clicking one opens its details in the
// center (icon, buttons, where it shows up, README). Official extensions that are not installed show
// under Recommended, with an Install button (nothing is installed by itself). The list header installs from a git repo (one
// extension or a repo with several; the official one is a click away) or from a folder, opens the
// extensions folder and looks for updates. Replaced the old Settings > Extensions tab.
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
  let status = {}; // the repos' work: { busy, error, official }
  // Install from a repo: the box under the header.
  // branch: the Branch field (empty = the repo's default branch, or "#ref" typed in the input).
  const repo = { open: false, input: '', branch: '', busy: false, result: null, picked: new Set() };
  // The branch picker on an installed extension's page: { [id]: { branches, defaultBranch } }.
  const branchLists = {};
  let branchBusy = null; // id switching branch right now
  let installing = null; // recommended extension being installed right now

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
    meta.append(el('span', '', ext.author || (ext.source?.official ? 'Mini Office' : '')));
    if (ext.source?.official) meta.append(el('span', 'store-tag', t('store.official')));
    if (ext.projects) meta.append(el('span', 'store-tag', t('store.projectTag')));
    if (ext.source?.update) meta.append(el('span', 'store-tag update', t('store.updateTag')));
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

  // An official extension that is not installed: its icon, name, description and Install.
  function recommendedItem(rec) {
    const item = el('div', 'store-item store-rec');
    const icon = el('span', 'store-item-icon');
    if (rec.iconData) {
      const img = el('img');
      img.src = rec.iconData;
      img.alt = '';
      img.draggable = false;
      icon.append(img);
    } else icon.append(el('span', '', rec.icon || '🧩'));
    const text = el('span', 'store-item-text');
    const top = el('span', 'store-item-top');
    top.append(el('span', 'store-item-name', rec.name));
    if (rec.version) top.append(el('span', 'store-item-version', rec.version));
    const meta = el('span', 'store-item-meta');
    meta.append(el('span', '', rec.author || 'Mini Office'), el('span', 'store-tag', t('store.official')));
    const go = button('store-btn primary store-rec-btn', installing === rec.id ? t('store.installing') : t('store.install'), () => installRecommended(rec));
    go.disabled = !!installing;
    meta.append(go);
    text.append(top, el('span', 'store-item-desc', rec.description), meta);
    item.append(icon, text);
    return item;
  }

  async function installRecommended(rec) {
    if (installing) return;
    installing = rec.id;
    flash('');
    repaintSide();
    const res = await window.api.extensions.installRecommended(rec.id);
    installing = null;
    if (res?.error) {
      flash(ExtensionHost.errorText(res), true);
      return repaintSide();
    }
    await ExtensionHost.sync();
    await readStatus();
    flash(t('extensions.installed', { name: rec.name }));
    openDetails(rec.id);
  }

  function paintList(listBox) {
    const all = ExtensionHost.list().filter(matches);
    const recommended = (status.recommended || []).filter(matches);
    const installed = all.filter((e) => e.valid && e.enabled);
    const disabled = all.filter((e) => e.valid && !e.enabled);
    const broken = all.filter((e) => !e.valid);
    const groups = [];
    if (installed.length || (!all.length && !recommended.length)) groups.push(group(t('store.installed'), installed));
    if (disabled.length) groups.push(group(t('store.disabled'), disabled));
    if (broken.length) groups.push(group(t('store.problems'), broken));
    if (recommended.length) {
      const box = el('section', 'store-group');
      const head = el('h4', 'store-group-head');
      head.append(el('span', '', t('store.recommended')), el('span', 'store-count', String(recommended.length)));
      box.append(head, ...recommended.map(recommendedItem));
      groups.push(box);
    }
    if (!all.length && !recommended.length) groups.push(el('p', 'hint store-none', query ? t('store.noMatch') : status.busy === 'official' ? t('store.status.official') : t('extensions.empty')));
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
    meta.append(el('span', '', ext.author || (ext.source?.official ? 'Mini Office' : '')), el('span', 'store-id', ext.id));
    if (ext.source?.official) meta.append(el('span', 'store-tag', t('store.official')));
    info.append(meta);
    if (ext.description) info.append(el('p', 'store-detail-desc', ext.description));

    const actions = el('div', 'store-actions');
    if (ext.source?.update) {
      actions.append(
        button('store-btn primary', t('store.update'), async () => {
          if (!ext.source.official && !confirm(t('store.confirmUpdate', { name: ext.name }))) return;
          const res = await act(() => window.api.extensions.update(ext.id));
          if (!res?.error) {
            readmeFor = null;
            flash(t('store.updated', { name: ext.name }));
            ExtensionHost.sync();
          }
        }),
      );
    }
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
          const text = t('extensions.confirmUninstall', { name: ext.name });
          if (!confirm(ext.source?.official ? `${text}\n\n${t('store.uninstallOfficial')}` : text)) return;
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
      button('store-btn on-computer', t('extensions.reveal'), () => window.api.extensions.reveal(ext.id)),
    );
    info.append(actions);
    head.append(info);
    box.append(head);

    const problem = ext.error || ExtensionHost.windowError(ext.id);
    if (problem) box.append(el('pre', 'store-error', problem));

    // The extension's own settings come before the app's options about it.
    if (ext.active && ExtensionHost.hasSettings(ext.id)) {
      const settings = el('section', 'store-settings');
      const body = el('div', 'store-settings-body');
      body.dataset.ext = ext.id;
      ExtensionHost.renderSettings(ext.id, body);
      settings.append(el('h3', '', t('extensions.settings')), body);
      box.append(settings);
    }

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

    // Which bar its icons (screen and buttons) go on: the left one or the top one.
    if (ext.active && (used.includes('view') || used.includes('buttons'))) {
      const bars = el('div', 'store-places');
      bars.append(el('h3', '', t('extensions.barTitle')));
      for (const bar of ['activity', 'top']) {
        const label = el('label', 'check');
        const input = el('input');
        input.type = 'radio';
        input.name = `store-bar-${ext.id}`;
        input.checked = (ext.bar || 'activity') === bar;
        input.addEventListener('change', () => input.checked && act(() => window.api.extensions.setBar(ext.id, bar)));
        label.append(input, el('span', '', t(`extensions.bar.${bar}`)));
        bars.append(label);
      }
      box.append(bars);
    }

    if (ext.active) box.append(...projectsBox(ext));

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
    if (ext.source) fact(t('store.source'), repoLabel(ext.source));
    fact(t('store.folder'), ext.dir);
    fact(t('store.status'), ext.active ? t('store.running') : ext.enabled ? t('store.notRunning') : t('store.disabled'));
    box.append(foot);
    if (ext.source) box.append(branchBox(ext));
    return box;
  }

  // Where it is available: every project or only the picked ones. Picking "only" starts with the
  // office on the top bar.
  function projectsBox(ext) {
    const save = (projects) => act(() => window.api.extensions.setProjects(ext.id, projects));
    const option = (type, checked, text, onChange) => {
      const label = el('label', 'check');
      const input = el('input');
      input.type = type;
      if (type === 'radio') input.name = `store-projects-${ext.id}`;
      input.checked = checked;
      input.addEventListener('change', () => onChange(input.checked));
      label.append(input, el('span', '', text));
      return label;
    };
    const modes = el('div', 'store-places');
    modes.append(
      el('h3', '', t('extensions.projectsTitle')),
      option('radio', !ext.projects, t('extensions.projects.all'), () => save(null)),
      option('radio', !!ext.projects, t('extensions.projects.some'), () => save([currentOfficeCwd()].filter(Boolean))),
    );
    if (!ext.projects) return [modes];
    const list = el('div', 'store-places store-projects');
    // A picked project without an office now stays on the list, so it can be unpicked.
    for (const cwd of new Set([...officeCwds(), ...ext.projects])) {
      const label = option('checkbox', ext.projects.includes(cwd), officeOf(cwd).name, (on) => save(on ? [...ext.projects, cwd] : ext.projects.filter((c) => c !== cwd)));
      label.title = tildify(cwd);
      list.append(label);
    }
    return [modes, list, el('p', 'hint', t(ext.projects.length ? 'extensions.projects.hint' : 'extensions.projects.none'))];
  }

  // Branch of the repo an extension came from: pick another one (or a tag) and install from it.
  function branchBox(ext) {
    const wrap = el('form', 'store-branch');
    wrap.append(el('h3', '', t('store.branch.title')));
    const list = branchLists[ext.id];
    const current = ext.source.ref || '';
    const row = el('div', 'store-repo-row');
    const input = el('input', 'store-search store-branch-input');
    input.type = 'text';
    input.spellcheck = false;
    input.value = current;
    input.placeholder = list?.defaultBranch ? t('store.branch.default', { name: list.defaultBranch }) : t('store.branch.placeholder');
    input.setAttribute('list', `store-branches-${ext.id}`);
    input.disabled = branchBusy === ext.id;
    const options = el('datalist');
    options.id = `store-branches-${ext.id}`;
    for (const name of list?.branches || []) {
      const o = el('option');
      o.value = name;
      options.append(o);
    }
    const go = el('button', 'store-btn', branchBusy === ext.id ? t('store.branch.switching') : t('store.branch.switch'));
    go.type = 'submit';
    go.disabled = branchBusy === ext.id;
    row.append(input, options, go);
    wrap.append(row, el('p', 'hint', ext.source.official ? t('store.branch.hintOfficial') : t('store.branch.hint')));
    wrap.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const next = input.value.trim();
      if (next === current) return;
      if (!confirm(t('store.branch.confirm', { name: ext.name, branch: next || list?.defaultBranch || t('store.branch.defaultName') }))) return;
      branchBusy = ext.id;
      paint();
      const res = await act(() => window.api.extensions.switchBranch(ext.id, next));
      branchBusy = null;
      if (!res?.error) {
        readmeFor = null;
        flash(t('store.branch.done', { name: ext.name, branch: next || list?.defaultBranch || t('store.branch.defaultName') }));
        await ExtensionHost.sync();
      }
      paint();
    });
    // The repo's branches, once per extension (git ls-remote).
    if (!list) {
      branchLists[ext.id] = { branches: [], defaultBranch: '' };
      window.api.extensions.branches(ext.id).then((res) => {
        if (res?.error) return;
        branchLists[ext.id] = res;
        if (selected === ext.id) paint();
      });
    }
    return wrap;
  }

  // Where an extension came from: "github.com/a/b › folder #branch".
  function repoLabel(source) {
    const url = source.url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
    return `${url}${source.subdir ? ` › ${source.subdir}` : ''}${source.ref ? ` #${source.ref}` : ''}`;
  }

  // ---------- Install from a repo ----------

  async function findRepo(input, branch = repo.branch) {
    if (repo.busy) return;
    repo.input = input.trim();
    repo.branch = String(branch || '').trim();
    if (!repo.input) return;
    repo.busy = true;
    repo.result = null;
    flash('');
    paintSide();
    const res = await window.api.extensions.repoPreview(repo.input, repo.branch);
    repo.busy = false;
    repo.lastBranches = res?.branches ? { branches: res.branches, defaultBranch: res.defaultBranch } : null;
    if (res?.error) {
      flash(ExtensionHost.errorText(res), true);
    } else {
      repo.result = res;
      // Picked at first: the ones that are valid and not installed from this same place.
      repo.picked = new Set(res.items.filter((x) => !x.error && !x.sameSource).map((x) => x.subdir));
      if (!repo.picked.size && res.items.length === 1 && !res.items[0].error) repo.picked.add(res.items[0].subdir);
    }
    paintSide();
  }

  async function installPicked() {
    const res = repo.result;
    if (!res || !repo.picked.size) return;
    if (!res.official && !confirm(t('extensions.trust'))) return;
    repo.busy = true;
    paintSide();
    const out = await window.api.extensions.repoInstall(repo.input, [...repo.picked], repo.branch);
    repo.busy = false;
    if (out?.error) {
      flash(ExtensionHost.errorText(out), true);
      return paintSide();
    }
    await ExtensionHost.sync();
    const names = out.installed.map((id) => ExtensionHost.list().find((e) => e.id === id)?.name || id);
    if (out.errors.length) flash(out.errors.map((e) => `${e.subdir || e.id}: ${ExtensionHost.errorText(e)}`).join('\n'), true);
    else flash(t('store.repo.done', { names: names.join(', ') }));
    if (!out.errors.length) Object.assign(repo, { open: false, result: null });
    paintSide();
    if (out.installed[0]) openDetails(out.installed[0]);
  }

  function repoBox() {
    const box = el('div', 'store-repo');
    const row = el('form', 'store-repo-row');
    const input = el('input', 'store-search store-repo-input');
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = t('store.repo.placeholder');
    input.value = repo.input;
    input.disabled = repo.busy;
    const find = el('button', 'store-btn', t('store.repo.find'));
    find.type = 'submit';
    find.disabled = repo.busy;
    row.append(input, find);
    // Branch or tag to download from. After a search it suggests the repo's branches.
    const branchRow = el('div', 'store-repo-row');
    const branch = el('input', 'store-search store-repo-input store-repo-branch');
    branch.type = 'text';
    branch.spellcheck = false;
    branch.value = repo.branch;
    branch.disabled = repo.busy;
    const known = repo.result || repo.lastBranches;
    branch.placeholder = known?.defaultBranch ? t('store.branch.default', { name: known.defaultBranch }) : t('store.branch.placeholder');
    branch.setAttribute('list', 'store-repo-branches');
    branch.setAttribute('aria-label', t('store.branch.title'));
    const options = el('datalist');
    options.id = 'store-repo-branches';
    for (const name of known?.branches || []) {
      const o = el('option');
      o.value = name;
      options.append(o);
    }
    branchRow.append(el('span', 'store-repo-label', t('store.branch.title')), branch, options);
    // Another branch after a search: look again, the extensions there may differ.
    branch.addEventListener('change', () => {
      if (repo.result && branch.value.trim() !== repo.branch) findRepo(input.value, branch.value);
    });
    row.addEventListener('submit', (ev) => {
      ev.preventDefault();
      findRepo(input.value, branch.value);
    });
    branchRow.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      findRepo(input.value, branch.value);
    });
    box.append(row, branchRow);
    const hint = el('p', 'hint store-repo-hint', t('store.repo.hint'));
    const official = button('link store-repo-official', t('store.repo.official'), () => findRepo(status.official || '', ''));
    official.disabled = repo.busy;
    box.append(hint, official);
    if (repo.busy) box.append(el('p', 'hint', t('store.repo.working')));
    const res = repo.result;
    if (res && !repo.busy) {
      const list = el('div', 'store-repo-list');
      for (const item of res.items) {
        const label = el('label', `store-repo-item${item.error ? ' bad' : ''}`);
        const check = el('input');
        check.type = 'checkbox';
        check.disabled = !!item.error;
        check.checked = repo.picked.has(item.subdir);
        check.addEventListener('change', () => {
          if (check.checked) repo.picked.add(item.subdir);
          else repo.picked.delete(item.subdir);
          paintSide();
        });
        const text = el('span', 'store-repo-text');
        const top = el('span', 'store-item-top');
        top.append(el('span', 'store-item-name', item.name));
        if (item.version) top.append(el('span', 'store-item-version', item.version));
        if (item.installed) top.append(el('span', 'store-tag', item.sameSource ? t('store.repo.installed') : t('store.repo.replaces')));
        text.append(top, el('span', 'store-item-desc', item.error ? ExtensionHost.errorText({ error: item.error.split(':')[0], detail: item.error.split(': ')[1] }) : item.description));
        label.append(check, text);
        list.append(label);
      }
      const go = button('store-btn primary', t('store.repo.install', { n: repo.picked.size }), installPicked);
      go.disabled = !repo.picked.size;
      box.append(list, go);
    }
    return box;
  }

  function statusLine() {
    if (status.busy === 'official') return el('p', 'hint store-status', t('store.status.official'));
    if (status.busy === 'check') return el('p', 'hint store-status', t('store.status.check'));
    if (status.error) return el('p', 'store-status error', ExtensionHost.errorText(status.error));
    return null;
  }

  async function checkUpdates() {
    flash('');
    const res = await window.api.extensions.checkUpdates();
    await ExtensionHost.sync();
    const n = res.updated.length + res.installed.length;
    if (res.errors.length) flash(ExtensionHost.errorText(res.errors[0]), true);
    else if (res.available.length) flash(t('store.updatesAvailable', { n: res.available.length }));
    else flash(n ? t('store.updatedN', { n }) : t('store.upToDate'));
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
        '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 3-7 2-7 4" /></svg>',
        t('store.repo.title'),
        () => {
          repo.open = !repo.open;
          paintSide();
          if (repo.open) sideEl.querySelector('.store-repo-input')?.focus();
        },
      ),
      headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg>',
        t('extensions.install'),
        installFromFolder,
      ),
      ...(window.RemoteDesktop ? [] : [headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /></svg>',
        t('extensions.openFolder'),
        () => window.api.extensions.reveal(null),
      )]),
      headerButton(
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" /></svg>',
        t('store.refresh'),
        checkUpdates,
      ),
    );
    head.querySelectorAll('.store-head-btn')[0].classList.toggle('on', repo.open);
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
    sideEl.replaceChildren(...[head, repo.open ? repoBox() : null, search, statusLine(), flashEl, listBox].filter(Boolean));
    paintList(listBox);
  }

  // The repos' work (downloading the official extensions, looking for updates) shows on the list.
  async function readStatus() {
    const next = await window.api.extensions.status().catch(() => ({}));
    const changed = JSON.stringify(next) !== JSON.stringify(status);
    status = next;
    if (changed) repaintSide();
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
  window.api.extensions.onChanged(readStatus);
  readStatus();
  window.api.onI18n(() => setTimeout(paintSide, 0));

  paintSide();
  return { open: () => ExtensionHost.showPane(PANE) };
})();
