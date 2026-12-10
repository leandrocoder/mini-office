// Toasts: short messages at the bottom right of the window that close by themselves. The app and
// the extensions (ext.ui.toast) use the same stack.
//
// Toast.show(text) or Toast.show({ text, detail, tone, icon, actions, duration })
//   text      the line in bold
//   detail    optional second line (muted)
//   tone      'info' (default), 'ok' or 'error'
//   icon      optional, defaults to the tone's (✓, ✕)
//   actions   optional buttons: [{ label, run }]. A click runs it and closes the toast.
//   duration  ms until it closes; 0 keeps it until closed. Default 5 s, 12 s for errors.
// Returns { close }.
//
// Text goes in as text (never HTML). Hovering a toast holds it open.
const Toast = (() => {
  const MAX = 4;
  const ICONS = { ok: '✓', error: '✕', info: '' };
  let stack = null;

  function root() {
    if (stack?.isConnected) return stack;
    stack = document.createElement('div');
    stack.id = 'toasts';
    document.body.append(stack);
    return stack;
  }

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function show(opts) {
    const o = typeof opts === 'string' ? { text: opts } : opts || {};
    const tone = ['ok', 'error', 'info'].includes(o.tone) ? o.tone : 'info';
    const duration = Number.isFinite(o.duration) ? Math.max(0, o.duration) : tone === 'error' ? 12000 : 5000;
    const node = el('div', `toast ${tone}`);
    node.setAttribute('role', tone === 'error' ? 'alert' : 'status');

    const icon = o.icon ?? ICONS[tone];
    if (icon) node.append(el('span', 'toast-icon', String(icon)));
    const body = el('div', 'toast-body');
    body.append(el('div', 'toast-text', String(o.text || '')));
    if (o.detail) body.append(el('div', 'toast-detail', String(o.detail)));
    const actions = Array.isArray(o.actions) ? o.actions.filter((a) => a && a.label) : [];
    if (actions.length) {
      const row = el('div', 'toast-actions');
      for (const action of actions) {
        const btn = el('button', 'toast-action', String(action.label));
        btn.type = 'button';
        btn.addEventListener('click', () => {
          close();
          try {
            action.run?.();
          } catch (err) {
            console.warn('[toast] action', err);
          }
        });
        row.append(btn);
      }
      body.append(row);
    }
    const x = el('button', 'toast-close', '×');
    x.type = 'button';
    x.title = typeof t === 'function' ? t('toast.close') : 'Close';
    x.setAttribute('aria-label', x.title);
    x.addEventListener('click', () => close());
    node.append(body, x);

    let timer = null;
    let closed = false;
    const arm = () => {
      clearTimeout(timer);
      if (duration) timer = setTimeout(close, duration);
    };
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 180);
    }
    node.addEventListener('mouseenter', () => clearTimeout(timer));
    node.addEventListener('mouseleave', arm);

    const box = root();
    box.append(node);
    // Too many at once: the oldest go first.
    const live = [...box.querySelectorAll('.toast:not(.leaving)')];
    for (const old of live.slice(0, Math.max(0, live.length - MAX))) old.querySelector('.toast-close')?.click();
    arm();
    return { close };
  }

  return { show };
})();
