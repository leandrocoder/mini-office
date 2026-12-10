// Employee of the month extension: a ranking per office for the month. Points: 1 for each 15
// minutes of work (the app's time clock) plus what other extensions score (Tasks gives 10 per card
// finished on the board). Its own screen (icon on the left bar) with the offices on the side bar
// and the podium and table of the selected one, a box with the leader on the office panel, a 👑
// after the name of each office's leader in the side list, and "Employee of the month: <office>"
// in the palette (⌘P). Nothing is saved: everything comes from the clock and the scores.
MiniOffice.extension((ext) => {
  const { el, button } = ext.ui;
  const t = ext.t;
  const REFRESH_MS = 60000;
  const MS_PER_POINT = 15 * 60000;
  const TASK_POINTS = 10;

  let selected = null; // office shown on the screen
  let monthOffset = 0; // 0 = this month, -1 = the one before...

  const monthKey = (offset = 0) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const monthLabel = (key) => {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(ext.locale(), { month: 'long', year: 'numeric' });
  };

  function duration(ms) {
    const min = Math.floor(ms / 60000);
    if (min < 1) return ext.appT('hub.clock.lessThanMinute');
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (!h) return ext.appT('hub.clock.minutes', { m });
    return ext.appT('hub.clock.hours', { h, m: String(m).padStart(2, '0') });
  }

  function ranking(cwd, month = monthKey()) {
    return ext.agents
      .list(cwd)
      .map((agent) => {
        const done = ext.hub.scoreOf(cwd, agent.id, month);
        const ms = ext.clock.workedInMonth(agent.id, month);
        return { agent, done, ms, points: done * TASK_POINTS + Math.floor(ms / MS_PER_POINT) };
      })
      .sort((a, b) => b.points - a.points || b.ms - a.ms);
  }

  // The leader of this month in each office (only if they scored).
  function leaders() {
    const ids = new Set();
    for (const office of ext.offices.list()) {
      const top = ranking(office.cwd)[0];
      if (top?.points > 0) ids.add(top.agent.id);
    }
    return ids;
  }

  let crowned = new Set();
  function refreshCrowns() {
    const next = leaders();
    if ([...next].join() === [...crowned].join()) return;
    crowned = next;
    ext.agentMarks.refresh();
  }

  // ---------- Screen ----------

  function pickOffice() {
    const offices = ext.offices.list().map((o) => o.cwd);
    if (selected && offices.includes(selected)) return selected;
    const current = ext.agents.active()?.cwd;
    return offices.includes(current) ? current : offices[0] || null;
  }

  function openOffice(cwd) {
    selected = cwd;
    if (ext.view.isOpen()) {
      ext.view.rerender();
      ext.side.rerender();
    } else ext.view.open();
  }

  function renderScreen(container) {
    const cwd = pickOffice();
    if (!cwd) return container.replaceChildren(el('p', 'hint', t('noOffice')));
    selected = cwd;
    const month = monthKey(monthOffset);
    const rows = ranking(cwd, month);
    const scored = ext.hub.hasScores();

    const nav = el('div', 'eom-nav');
    const prev = button('link', '‹', () => {
      monthOffset -= 1;
      ext.view.rerender();
    });
    prev.title = t('month.prev');
    prev.setAttribute('aria-label', prev.title);
    nav.append(prev);
    if (monthOffset < 0) {
      const next = button('link', '›', () => {
        monthOffset += 1;
        ext.view.rerender();
      });
      next.title = t('month.next');
      next.setAttribute('aria-label', next.title);
      nav.append(next);
    }

    const box = ext.ui.section(`🏆 ${t('heading', { month: monthLabel(month) })}`, nav);
    box.classList.add('eom');
    box.append(el('p', 'hint', t(scored ? 'how' : 'howTime')));
    if (monthOffset < -1) box.append(el('p', 'hint', t('month.partial')));
    if (!rows.length) {
      box.append(el('p', 'hint', t('noTeam')));
      return container.replaceChildren(box);
    }

    const podium = el('div', 'hub-podium');
    const medals = ['🥇', '🥈', '🥉'];
    for (const i of [1, 0, 2]) {
      // second, first, third: the first stands in the middle and higher
      const r = rows[i];
      if (!r) continue;
      const spot = el('div', `hub-spot place-${i + 1}`);
      const img = el('img', 'hub-spot-avatar');
      img.src = r.agent.avatar;
      img.alt = '';
      spot.append(
        el('div', 'hub-medal', medals[i]),
        img,
        el('div', 'hub-spot-name', r.agent.name),
        el('div', 'hub-spot-points', t('points', { n: r.points })),
        el('div', 'hub-step', String(i + 1)),
      );
      podium.append(spot);
    }
    box.append(podium);

    const table = el('ol', 'hub-rank-list');
    for (const r of rows) {
      const li = el('li');
      li.append(
        el('span', 'hub-rank-name', r.agent.name),
        ...(scored ? [el('span', 'hub-rank-stat', t('done', { n: r.done }))] : []),
        el('span', 'hub-rank-stat', `⏱ ${duration(r.ms)}`),
        el('span', 'hub-rank-points', t('points', { n: r.points })),
      );
      table.append(li);
    }
    box.append(table);
    if (rows[0].points === 0) box.append(el('p', 'hint', t('nobody')));
    container.replaceChildren(box);
  }

  function renderSide(container) {
    const offices = ext.offices.list();
    if (!offices.length) container.append(el('p', 'hint', t('noOffice')));
    const current = pickOffice();
    for (const office of offices) {
      const item = button(`side-item${office.cwd === current ? ' on' : ''}`, '', () => openOffice(office.cwd), office.cwd);
      const top = ranking(office.cwd)[0];
      item.append(el('span', 'eom-side-icon', '🏆'), el('span', 'side-item-label', office.name));
      if (top?.points > 0) item.append(el('span', 'side-item-count', top.agent.name));
      container.append(item);
    }
  }

  // ---------- Registration ----------

  ext.view.set({ title: () => t('title'), render: renderScreen });
  ext.side.set({ render: renderSide });

  ext.agentMarks.add((agent) => (crowned.has(agent.id) ? { text: '👑', title: t('crown') } : null));

  ext.palette.add(() =>
    ext.offices.list().map((o) => ({
      icon: '🏆',
      label: t('palette', { office: o.name }),
      run: () => {
        monthOffset = 0;
        openOffice(o.cwd);
      },
    })),
  );

  // Office panel: who leads this month.
  ext.hub.section((cwd) => {
    const top = ranking(cwd)[0];
    const box = ext.ui.section(
      `🏆 ${t('hub.title')}`,
      button('link', t('hub.open'), () => {
        monthOffset = 0;
        openOffice(cwd);
      }),
    );
    if (!top || top.points === 0) {
      box.append(el('p', 'hint', top ? t('nobody') : t('noTeam')));
      return box;
    }
    const row = el('div', 'eom-leader');
    const img = el('img');
    img.alt = '';
    img.src = top.agent.avatar;
    row.append(img, el('span', 'eom-leader-name', `👑 ${t('hub.leader', { name: top.agent.name, points: t('points', { n: top.points }) })}`));
    box.append(row);
    return box;
  });

  // The points change slowly (the clock, a card done): a look every minute is enough.
  const update = () => {
    refreshCrowns();
    if (ext.view.isOpen()) {
      ext.view.rerender();
      ext.side.rerender();
    }
  };
  const timer = setInterval(update, REFRESH_MS);
  ext.onDispose(() => clearInterval(timer));
  ext.agents.onChange(refreshCrowns);
  ext.hub.onRefresh(() => {
    // A score changed (e.g. a card went to Done): the crowns and the open screen follow.
    refreshCrowns();
    if (ext.view.isOpen()) ext.view.rerender();
  });
  refreshCrowns();
});
