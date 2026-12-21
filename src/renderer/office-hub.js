// What goes around the conversation. Runs after renderer.js and uses its functions and state
// (agents, officeOf, t...). It had the office panel too, which is gone: the office's settings are
// the first tab of Settings, and each extension has its own screen.
//
// - Time clock: how long each employee worked (extensions read it, e.g. Employee of the month).
// - Sound when someone finishes or calls you.
// - Confetti (extensions call it, e.g. when a card goes to Done).
// - Focus mode: silences the Dock and the notifications for a while.
// - Command palette (⌘P).

const OfficeHub = (() => {
  const CLOCK_KEY = 'clock';
  const CHIME_KEY = 'chime';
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
  }

  function workedInMonth(id, month = monthKey()) {
    let total = 0;
    for (const [day, map] of Object.entries(clock)) if (day.startsWith(month)) total += map[id] || 0;
    return total;
  }

  // The timeline was removed: drop what it left in data/ui.json.
  if (window.api.ui.get('timeline') !== null) store.set('timeline', null);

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

  const ext = () => (typeof ExtensionHost !== 'undefined' ? ExtensionHost : null);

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

  // Turned on or off in another window.
  window.api.onQuiet((until) => {
    quietUntil = until || 0;
    paintQuiet();
  });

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

  // A titled box, for the extensions' screens (ext.ui.section).
  function section(title, extra) {
    const box = el('section', 'hub-section');
    const head = el('div', 'hub-section-head');
    head.append(el('h3', '', title));
    if (extra) head.append(extra);
    box.append(head);
    return box;
  }

  // ---------- Eventos dos agentes ----------

  // loud: this window is the one that plays the sound (every window gets the event).
  window.api.onAttention((id, kind, loud) => {
    if (kind && loud && agents.has(id)) chime(kind);
  });

  // ---------- Paleta de comandos (⌘P) ----------

  const extCommands = new Set(); // functions from extensions that return palette items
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
      add('🏢', t('palette.office', { office: name }), () => switchOffice(cwd));
      add('◫', t('palette.memory', { office: name }), () => openMemory(cwd));
    }
    for (const agent of agents.values()) {
      const office = officeOf(agent.def.cwd).name;
      add('💬', t('palette.goto', { name: agent.def.name }), () => activate(agent.def.id), office);
      if (!agent.running && !missingFolders.has(agent.def.cwd)) {
        add('▶', t('palette.start', { name: agent.def.name }), () => {
          activate(agent.def.id).then(() => startWork(agent.def.id));
        }, office);
      }
      if (canClear(agent)) add('⟲', t('palette.clear', { name: agent.def.name }), () => clearConversation(agent.def.id), office);
    }
    add('➕', t('palette.newAgent'), () => openForm());
    add('⧉', t('palette.newWindow'), () => window.api.newWindow());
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
    for (const id of themeChoices()) if (id !== AppTheme.choice()) add('🎨', t('palette.theme', { name: themeName(id) }), () => AppTheme.choose(id));
    for (const provider of extCommands) {
      try {
        for (const c of provider() || []) if (c && typeof c.run === 'function') add(c.icon || '🧩', String(c.label || ''), c.run, String(c.hint || ''));
      } catch (err) {
        console.warn('[ext] palette', err);
      }
    }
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
  }
  window.api.quietUntil().then((until) => {
    quietUntil = until || 0;
    paintQuiet();
  });
  paintQuiet();
  setInterval(tickClock, CLOCK_TICK_MS);

  return {
    refresh: () => ext()?.paintMarks(),
    relabel: () => {
      paintQuiet();
      ext()?.paintMarks();
    },
    // Milliseconds the agent worked in the month ('YYYY-MM'), from the time clock.
    workedInMonth,
    openPalette,
    // For extensions (see extensions.js in the renderer).
    addCommands(provider) {
      extCommands.add(provider);
      return () => extCommands.delete(provider);
    },
    ui: { el, button, section },
    confetti: () => confetti(),
    chimeOn,
    setChime: (on) => store.set(CHIME_KEY, !!on),
    chime,
  };
})();
