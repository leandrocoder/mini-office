// Workflows extension, window part: its own screen (icon on the left bar) with the offices on the
// side bar and the workflows of the selected one in the center (list, run, editor), the "Workflows" menu on the agent page and "Run workflow" in
// the palette (⌘P). The runner is in main.js.
MiniOffice.extension((ext) => {
  const { el, button, section, chime } = ext.ui;
  const t = ext.t;
  const STEP_ICON = { shell: '⌨', claude: '✳' };
  const CURRENT = '@current'; // the agent it is started from (see runner.js)
  const WORKFLOW = '@workflow'; // a step that uses the workflow's agent
  const key = (cwd, id) => `${cwd}\n${id}`;

  const workflows = new Map(); // cwd -> [workflow], loaded when the tab opens
  const runs = new Map(); // key -> last run state
  const openOutput = new Set(); // `${key}\n${step}`: outputs left open
  let editing = null; // { cwd, id|null, name, steps } while the editor is open
  let body = null; // the screen body while it is open
  let selected = null; // office shown on the screen
  let flashText = '';

  const isShown = (cwd) => body && ext.view.isOpen() && selected === cwd;
  const rerender = () => {
    ext.view.rerender();
    ext.side.rerender();
  };

  // Opens the screen on one office.
  function showOffice(cwd) {
    if (selected !== cwd) editing = null;
    selected = cwd;
    if (ext.view.isOpen()) {
      ext.view.rerender();
      ext.side.rerender();
    } else ext.view.open();
  }

  // Default office: the open conversation's, else the first one with workflows, else the first.
  function pickOffice() {
    const offices = ext.offices.list();
    if (selected && offices.some((o) => o.cwd === selected)) return selected;
    const active = ext.agents.active();
    if (active && offices.some((o) => o.cwd === active.cwd)) return active.cwd;
    return (offices.find((o) => workflows.get(o.cwd)?.length) || offices[0])?.cwd || null;
  }

  function paintBadge() {
    let n = 0;
    for (const state of runs.values()) if (state.state === 'running') n++;
    ext.view.setBadge(n || '');
  }

  const loading = new Set(); // offices being read now (the agent bar asks on every paint)

  async function load(cwd) {
    if (loading.has(cwd)) return;
    loading.add(cwd);
    let list;
    let states;
    try {
      [list, states] = await Promise.all([ext.invoke('list', cwd), ext.invoke('runs', cwd)]);
    } finally {
      loading.delete(cwd);
    }
    workflows.set(cwd, list || []);
    for (const state of states || []) runs.set(key(state.cwd, state.id), state);
    ext.agentBar.refresh();
    paintBadge();
    if (isShown(cwd) && !editing) rerender();
    else ext.side.rerender(); // counts in the side bar
  }

  async function save(cwd, list) {
    workflows.set(cwd, await ext.invoke('save', cwd, list));
    ext.agentBar.refresh();
    ext.side.rerender();
  }

  // The current agent outside the agent page: the open conversation, if it is from this office.
  const openAgent = (cwd) => {
    const a = ext.agents.active();
    return a?.cwd === cwd ? a : null;
  };

  // show: open the Workflows tab to follow the run (the agent page has its own buttons).
  // current: the agent it is started from; by default the open conversation.
  async function start(cwd, id, { show = true, current = openAgent(cwd)?.id } = {}) {
    const res = await ext.invoke('run', cwd, id, current || null);
    flashText = !res?.error || res.error === 'running' ? '' : res.error === 'noCurrent' ? t('error.noCurrent') : t('error.start');
    if (show && !isShown(cwd)) showOffice(cwd);
    else if (isShown(cwd)) rerender();
  }

  const agentName = (id) => (id === CURRENT ? t('agent.current') : ext.agents.get(id)?.name || t('step.goneAgent'));
  const stepAgent = (wf, step) => (step.agentId === WORKFLOW || !step.agentId ? wf.agent || CURRENT : step.agentId);
  const stepLabel = (wf, step) => (step.type === 'shell' ? step.command.split('\n')[0] : `${agentName(stepAgent(wf, step))}: ${step.prompt.split('\n')[0]}`);
  // Agents the workflow talks to, in order (CURRENT stays CURRENT). Same as runner.js.
  const agentsOf = (wf) => [...new Set(wf.steps.filter((s) => s.type === 'claude').map((s) => stepAgent(wf, s)))];

  // Avatar of an agent; CURRENT shows the current agent if there is one, else a ◎ mark.
  function avatar(id, current, cls = 'wf-avatar') {
    const a = id === CURRENT ? current : ext.agents.get(id);
    if (!a?.avatar) {
      const mark = el('span', `${cls} wf-avatar-mark`, id === CURRENT ? '◎' : '?');
      mark.title = agentName(id);
      return mark;
    }
    const img = el('img', cls);
    img.src = a.avatar;
    img.alt = '';
    img.draggable = false;
    img.title = id === CURRENT ? `${t('agent.current')}: ${a.name}` : a.name;
    return img;
  }

  function avatars(wf, current) {
    const box = el('span', 'wf-avatars');
    for (const id of agentsOf(wf)) box.append(avatar(id, current));
    return box;
  }
  const clock = (ms) => new Date(ms).toLocaleTimeString(ext.locale(), { hour: '2-digit', minute: '2-digit' });

  // ---------- List ----------

  // ---------- Side bar: the offices ----------

  // Each office with how many workflows it has (highlighted while one runs). Click shows them.
  function renderSide(container) {
    const offices = ext.offices.list();
    if (!offices.length) return container.append(el('p', 'hint wf-side-none', t('noOffice')));
    const current = pickOffice();
    for (const office of offices) {
      if (!workflows.has(office.cwd)) load(office.cwd);
      const list = workflows.get(office.cwd) || [];
      const running = list.filter((wf) => runs.get(key(office.cwd, wf.id))?.state === 'running').length;
      const row = button(`side-item${office.cwd === current ? ' on' : ''}${running ? ' busy' : ''}`, '', () => showOffice(office.cwd), office.cwd);
      row.append(el('span', 'wf-side-icon', '▤'), el('span', 'side-item-label', office.name));
      if (list.length) {
        const count = el('span', 'side-item-count', running ? `▶ ${running}` : String(list.length));
        count.title = running ? t('agentBar.running', { n: running }) : '';
        row.append(count);
      }
      container.append(row);
    }
  }

  // ---------- List ----------

  function renderList(cwd) {
    if (!cwd) {
      body.append(el('p', 'hint', t('noOffice')));
      return;
    }
    const list = workflows.get(cwd);
    const box = section(ext.offices.get(cwd).name, button('hub-action', `+ ${t('new')}`, () => edit(cwd, null)));
    box.append(el('p', 'hint', t('hint')), el('p', 'hub-flash error', flashText));
    if (!list) {
      box.append(el('p', 'hint', '…'));
      load(cwd);
    } else if (!list.length) box.append(el('p', 'hint', t('empty')));
    const wrap = el('div', 'wf-list');
    for (const wf of list || []) wrap.append(card(cwd, wf));
    box.append(wrap);
    body.append(box);
  }

  function card(cwd, wf) {
    const state = runs.get(key(cwd, wf.id));
    const running = state?.state === 'running';
    const node = el('div', 'wf-card');
    node.dataset.state = state?.state || 'idle';
    const head = el('div', 'wf-head');
    const title = el('div', 'wf-title');
    const current = openAgent(cwd);
    if (agentsOf(wf).length) title.append(avatars(wf, current));
    title.append(el('span', 'wf-name', wf.name));
    if (agentsOf(wf).length) title.append(el('span', 'wf-who', agentName(wf.agent || CURRENT)));
    if (state) {
      const who = state.runAs ? ` · ${ext.agents.get(state.runAs)?.name || ''}` : '';
      title.append(el('span', `wf-badge ${state.state}`, `${t(`state.${state.state}`)} · ${clock(state.endedAt || state.startedAt)}${who}`));
    }
    const actions = el('div', 'wf-actions');
    if (running) actions.append(button('hub-action wf-stop', `■ ${t('stop')}`, () => ext.invoke('cancel', cwd, wf.id)));
    else {
      const needsCurrent = agentsOf(wf).includes(CURRENT);
      const runTitle = needsCurrent ? (current ? t('runAs', { name: current.name }) : t('error.noCurrent')) : '';
      actions.append(
        button('hub-action wf-run', `▶ ${t('run')}`, () => start(cwd, wf.id), runTitle),
        button('hub-action', '✎', () => edit(cwd, wf.id), t('edit')),
        button('hub-action', '🗑', async () => {
          if (!ext.ui.confirm(t('confirmDelete', { name: wf.name }))) return;
          await save(cwd, workflows.get(cwd).filter((w) => w.id !== wf.id));
          rerender();
        }, t('delete')),
      );
    }
    head.append(title, actions);
    node.append(head);
    const steps = el('ol', 'wf-steps');
    wf.steps.forEach((step, i) => {
      const st = state?.steps?.[i];
      const li = el('li', `wf-step ${st?.state || 'idle'}`);
      const row = el('div', 'wf-step-row');
      row.title = step.type === 'shell' ? step.command : step.prompt;
      row.append(
        step.type === 'claude' ? avatar(stepAgent(wf, step), current, 'wf-avatar wf-step-avatar') : el('span', 'wf-step-icon', STEP_ICON[step.type]),
        el('span', 'wf-step-text', stepLabel(wf, step)),
      );
      if (st && st.state !== 'pending' && st.state !== 'skipped') {
        const mark = { running: '…', done: '✓', failed: '✕', cancelled: '■' }[st.state] || '';
        const code = st.type === 'shell' && st.code !== undefined && st.code !== 0 ? ` (${st.code})` : '';
        row.append(el('span', 'wf-step-state', `${mark}${code}`));
      }
      li.append(row);
      if (st?.output) {
        const k = `${key(cwd, wf.id)}\n${i}`;
        const det = el('details', 'wf-output');
        det.open = openOutput.has(k);
        det.addEventListener('toggle', () => (det.open ? openOutput.add(k) : openOutput.delete(k)));
        det.append(el('summary', '', t('output')), el('pre', '', st.output));
        li.append(det);
      }
      steps.append(li);
    });
    node.append(steps);
    return node;
  }

  // ---------- Editor ----------

  function edit(cwd, id) {
    const wf = (workflows.get(cwd) || []).find((w) => w.id === id);
    editing = {
      cwd,
      id,
      name: wf?.name || '',
      agent: wf?.agent || CURRENT,
      steps: wf ? wf.steps.map((s) => ({ ...s })) : [{ type: 'shell', command: '' }],
    };
    paintEditor();
  }

  function closeEditor() {
    editing = null;
    rerender();
  }

  function paintEditor() {
    const ed = editing;
    if (!ed || !isShown(ed.cwd)) return;
    const team = ext.agents.list(ed.cwd);
    const box = section(`${ed.id ? `✎ ${t('edit')}` : `+ ${t('new')}`} · ${ext.offices.get(ed.cwd).name}`);
    const name = el('input', 'wf-input');
    name.type = 'text';
    name.placeholder = t('namePlaceholder');
    name.value = ed.name;
    name.addEventListener('input', () => (ed.name = name.value));
    box.append(el('label', 'wf-label', t('name')), name);

    // Who runs it: the current agent or a fixed one. Agent steps use it unless they pick another.
    const option = (value, text, selected) => {
      const o = el('option', '', text);
      o.value = value;
      o.selected = selected;
      return o;
    };
    const runAs = el('select', 'wf-select');
    if (ed.agent !== CURRENT && !team.some((a) => a.id === ed.agent)) ed.agent = CURRENT;
    runAs.append(option(CURRENT, `◎ ${t('agent.current')}`, ed.agent === CURRENT), ...team.map((a) => option(a.id, a.name, a.id === ed.agent)));
    const runAsRow = el('div', 'wf-row wf-runas');
    const paintRunAsAvatar = () => runAsRow.firstChild.replaceWith(avatar(ed.agent, null));
    runAsRow.append(el('span'), runAs);
    paintRunAsAvatar();
    runAs.addEventListener('change', () => {
      ed.agent = runAs.value;
      paintRunAsAvatar();
    });
    box.append(el('label', 'wf-label', t('agent.label')), runAsRow, el('p', 'hint', t('agent.hint')));

    const steps = el('ol', 'wf-edit-steps');
    ed.steps.forEach((step, i) => {
      const li = el('li', 'wf-edit-step');
      const top = el('div', 'wf-edit-top');
      const type = el('select', 'wf-select');
      for (const v of ['shell', 'claude']) {
        const o = el('option', '', `${STEP_ICON[v]} ${t(`step.${v}`)}`);
        o.value = v;
        o.selected = step.type === v;
        type.append(o);
      }
      type.addEventListener('change', () => {
        ed.steps[i] =
          type.value === 'shell'
            ? { type: 'shell', command: step.prompt || '' }
            : { type: 'claude', agentId: WORKFLOW, prompt: step.command || '' };
        paintEditor();
      });
      top.append(el('span', 'wf-edit-num', `${i + 1}`), type);
      if (step.type === 'claude') {
        const who = el('select', 'wf-select');
        if (step.agentId !== WORKFLOW && !team.some((a) => a.id === step.agentId)) step.agentId = WORKFLOW;
        who.append(option(WORKFLOW, t('step.workflowAgent'), step.agentId === WORKFLOW), ...team.map((a) => option(a.id, a.name, a.id === step.agentId)));
        who.addEventListener('change', () => (step.agentId = who.value));
        top.append(who);
      }
      const move = (d) => {
        const j = i + d;
        if (j < 0 || j >= ed.steps.length) return;
        [ed.steps[i], ed.steps[j]] = [ed.steps[j], ed.steps[i]];
        paintEditor();
      };
      const up = button('wf-icon', '↑', () => move(-1), t('up'));
      up.disabled = i === 0;
      const down = button('wf-icon', '↓', () => move(1), t('down'));
      down.disabled = i === ed.steps.length - 1;
      const del = button('wf-icon', '×', () => {
        ed.steps.splice(i, 1);
        paintEditor();
      }, t('removeStep'));
      top.append(el('span', 'wf-grow'), up, down, del);
      const field = step.type === 'shell' ? 'command' : 'prompt';
      const area = el('textarea', 'wf-input wf-code');
      area.rows = step.type === 'shell' ? 2 : 3;
      area.spellcheck = step.type === 'claude';
      area.placeholder = t(`step.${step.type}Placeholder`);
      area.value = step[field] || '';
      area.addEventListener('input', () => (step[field] = area.value));
      li.append(top, area);
      steps.append(li);
    });
    box.append(el('label', 'wf-label', t('steps')), steps);

    const adds = el('div', 'wf-row');
    adds.append(
      button('hub-action', `+ ${STEP_ICON.shell} ${t('step.shell')}`, () => {
        ed.steps.push({ type: 'shell', command: '' });
        paintEditor();
      }),
      button('hub-action', `+ ${STEP_ICON.claude} ${t('step.claude')}`, () => {
        ed.steps.push({ type: 'claude', agentId: WORKFLOW, prompt: '' });
        paintEditor();
      }),
    );
    box.append(adds, el('p', 'hint', t('outputHint')));

    const flash = el('p', 'hub-flash error');
    const foot = el('div', 'wf-row wf-foot');
    foot.append(
      button('hub-action', t('cancel'), closeEditor),
      button('hub-action wf-run', t('save'), async () => {
        const filled = ed.steps.filter((s) => (s.type === 'shell' ? s.command?.trim() : s.prompt?.trim() && s.agentId));
        if (!filled.length) {
          flash.textContent = t('error.noSteps');
          return;
        }
        const others = workflows.get(ed.cwd) || [];
        const mine = { id: ed.id || undefined, name: ed.name.trim(), agent: ed.agent, steps: filled };
        await save(ed.cwd, ed.id ? others.map((w) => (w.id === ed.id ? mine : w)) : [...others, mine]);
        closeEditor();
      }),
    );
    box.append(flash, foot);
    body.replaceChildren(box);
    if (!ed.name && !ed.id) name.focus();
  }

  // ---------- Wiring ----------

  ext.view.set({
    title: () => t('tab'),
    render(container) {
      body = container;
      selected = pickOffice();
      if (editing && editing.cwd !== selected) editing = null;
      if (editing) return paintEditor();
      renderList(selected);
    },
    keep: () => !!editing, // a refresh doesnt close the editor
    leave() {
      body = null;
      editing = null;
      flashText = '';
    },
  });

  ext.side.set({ render: renderSide });

  ext.palette.add(() => {
    for (const office of ext.offices.list()) if (!workflows.has(office.cwd)) load(office.cwd); // shows up next time
    const items = [];
    for (const [cwd, list] of workflows) {
      const office = ext.offices.get(cwd).name;
      for (const wf of list) items.push({ icon: '▶', label: t('palette.run', { name: wf.name }), hint: office, run: () => start(cwd, wf.id) });
    }
    return items;
  });

  // Agent page: a "Workflows" button next to the name that opens a menu with the workflows of
  // the agent's office. Click runs one; while it runs, click stops it. The hint on the right
  // shows how the last run ended.
  ext.agentBar.add((agent) => {
    const cwd = agent.cwd;
    if (!workflows.has(cwd)) load(cwd);
    const list = workflows.get(cwd) || [];
    const running = list.filter((wf) => runs.get(key(cwd, wf.id))?.state === 'running').length;
    return [
      {
        icon: '⚡',
        label: running ? `${t('tab')} · ${running}` : t('tab'),
        title: running ? t('agentBar.running', { n: running }) : t('tab'),
        busy: running > 0,
        menu: () => {
          const entries = list.map((wf) => {
            const state = runs.get(key(cwd, wf.id));
            const busy = state?.state === 'running';
            // CURRENT is this agent here, so its avatar shows.
            const faces = agentsOf(wf)
              .map((id) => (id === CURRENT ? agent : ext.agents.get(id))?.avatar)
              .filter(Boolean);
            const who = agentsOf(wf).map((id) => (id === CURRENT ? agent.name : agentName(id))).join(', ');
            return {
              icon: busy ? '■' : '▶',
              avatar: faces,
              label: wf.name,
              hint: state ? (busy ? t('state.running') : `${t(`state.${state.state}`)} ${clock(state.endedAt)}`) : '',
              title: `${busy ? t('stop') : t('run')}: ${wf.name}${who ? ` (${who})` : ''}`,
              busy,
              state: state?.state,
              run: () => (busy ? ext.invoke('cancel', cwd, wf.id) : start(cwd, wf.id, { show: false, current: agent.id })),
            };
          });
          if (!entries.length) entries.push({ icon: '', label: workflows.has(cwd) ? t('agentBar.empty') : '…', disabled: true });
          entries.push({ separator: true }, { icon: '⚙︎', label: t('agentBar.manage'), run: () => showOffice(cwd) });
          return entries;
        },
      },
    ];
  });

  ext.on('state', (state) => {
    const prev = runs.get(key(state.cwd, state.id));
    runs.set(key(state.cwd, state.id), state);
    ext.agentBar.refresh();
    paintBadge();
    if (prev?.state === 'running' && state.state !== 'running') chime(state.state === 'done' ? 'reply' : 'call');
    if (ext.view.isOpen() && !editing) ext.view.rerender();
    ext.side.rerender(); // the side bar shows who is running too
  });

  // The palette lists workflows of every office, so load them up front.
  for (const office of ext.offices.list()) load(office.cwd);
});
