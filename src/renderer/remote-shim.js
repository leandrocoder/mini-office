// Only in a browser (the Remote extension's desktop mode, see src/remote-window.js); a window of
// the app never loads this file. It stands in for Electron: src/preload.js runs on top of it as it
// is, with the calls going through the page that holds the connection (window.parent.MoDesktop,
// src/remote/desktop/loader.js). What would open something on the computer, in front of nobody,
// has another way here: folders are picked in a dialog of ours, files dropped or pasted are sent
// there, links open in this browser.
'use strict';

const RemoteShim = (() => {
  const host = window.parent.MoDesktop;
  const listeners = new Map(); // channel -> [fn]
  const boot = host.boot;
  let theme = boot.theme;

  const call = (channel, ...args) => host.invoke(channel, args);
  const text = (key, vars) => t(`remoteDesktop.${key}`, vars); // the app's t(), from renderer.js
  const isMac = navigator.userAgent.includes('Macintosh');

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (v !== false) node.setAttribute(k, v === true ? '' : v);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  // ---------- Folders of the computer ----------

  function pickFolder(defaultPath, title) {
    return new Promise((resolve) => {
      const back = document.activeElement;
      const input = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': text('folderPath') });
      const list = el('div', { class: 'rd-folders', role: 'listbox', tabindex: '0', 'aria-label': text('folders') });
      const error = el('p', { class: 'rd-error', role: 'alert', hidden: true });
      const choose = el('button', { type: 'button', class: 'primary', text: text('choose') });
      let at = null;
      let picked = -1;
      let asked = 0;

      const fail = (code) => {
        error.textContent = text(code === 'ENOENT' ? 'folderMissing' : code === 'EEXIST' ? 'folderExists' : code === 'badName' ? 'folderBadName' : 'folderFailed');
        error.hidden = false;
      };
      const join = (name) => (at.path.endsWith(at.sep) ? at.path : at.path + at.sep) + name;

      async function go(dir) {
        const turn = ++asked;
        choose.disabled = true;
        const res = await call('remote:folder', dir).catch(() => ({ error: 'failed' }));
        if (turn !== asked) return;
        choose.disabled = !at && !!res.error;
        if (res.error) {
          fail(res.error);
          if (!at) go(''); // the suggested folder is gone: start from home
          return;
        }
        error.hidden = true;
        at = res;
        picked = -1;
        input.value = at.path;
        paint();
        list.scrollTop = 0;
      }

      function paint() {
        const rows = at.dirs.map((name, i) =>
          el('div', { class: `rd-folder${i === picked ? ' on' : ''}`, role: 'option', id: `rd-folder-${i}`, 'aria-selected': String(i === picked), text: `📁 ${name}`, onclick: () => go(join(name)) }),
        );
        if (at.parent) rows.unshift(el('div', { class: 'rd-folder', role: 'option', 'aria-selected': 'false', text: '📁 ..', onclick: () => go(at.parent) }));
        if (!at.dirs.length) rows.push(el('p', { class: 'rd-empty', text: text('folderEmpty') }));
        list.replaceChildren(...rows);
        if (picked >= 0) list.setAttribute('aria-activedescendant', `rd-folder-${picked}`);
        else list.removeAttribute('aria-activedescendant');
        list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
      }

      function done(value) {
        dialog.remove();
        back?.focus?.();
        resolve(value);
      }

      async function create() {
        const name = prompt(text('newFolderName'));
        if (!name?.trim()) return;
        const res = await call('remote:newFolder', at.path, name).catch(() => ({ error: 'failed' }));
        if (res.error) return fail(res.error);
        go(res.path);
      }

      choose.addEventListener('click', () => {
        const typed = input.value.trim();
        if (!typed || typed === at?.path) return done(at.path);
        go(typed).then(() => error.hidden && done(at.path)); // a path written by hand has to exist
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') go(input.value.trim());
        else if (ev.key === 'ArrowDown') list.focus();
      });
      list.addEventListener('keydown', (ev) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
        if (step && at.dirs.length) picked = Math.max(0, Math.min(at.dirs.length - 1, picked + step));
        else if ((ev.key === 'Enter' || ev.key === 'ArrowRight') && picked >= 0) return go(join(at.dirs[picked]));
        else if ((ev.key === 'Backspace' || ev.key === 'ArrowLeft') && at.parent) return go(at.parent);
        else return;
        ev.preventDefault();
        paint();
      });

      const box = el(
        'div',
        { class: 'rd-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title || text('pickFolder') },
        el('h2', { text: title || text('pickFolder') }),
        el('p', { class: 'hint', text: text('onComputer') }),
        input,
        error,
        list,
        el('div', { class: 'rd-actions' }, el('button', { type: 'button', text: text('newFolder'), onclick: create }), el('span', { class: 'rd-space' }), el('button', { type: 'button', text: t('form.cancel'), onclick: () => done(null) }), choose),
      );
      const dialog = el('div', { class: 'rd-back' }, box);
      dialog.addEventListener('keydown', (ev) => {
        ev.stopPropagation(); // the app's shortcuts stay out
        if (ev.key === 'Escape') done(null);
        if (ev.key !== 'Tab') return;
        const all = [...box.querySelectorAll('input, button:not(:disabled), [tabindex="0"]')];
        const edge = ev.shiftKey ? all[0] : all[all.length - 1];
        if (document.activeElement !== edge) return;
        ev.preventDefault();
        (ev.shiftKey ? all[all.length - 1] : all[0]).focus();
      });
      document.body.append(dialog);
      input.focus();
      go(defaultPath || '');
    });
  }

  // ---------- Files from this computer to the agent's ----------

  const PART = 128 * 1024; // bytes; in base64 it fits the limit of src/uploads.js
  const MAX_FILE = 20 * 1024 * 1024;

  // Sends the file and returns its path there ('' when it did not go).
  async function upload(file, agentId) {
    const name = file.name || `image.${(file.type.split('/')[1] || 'png').replace(/\W.*/, '')}`;
    if (!agentId) return '';
    const failed = (key) => {
      Toast.show({ text: text(key, { name }), tone: 'error' });
      return '';
    };
    if (file.size > MAX_FILE) return failed('fileTooBig');
    let toast = null;
    const slow = setTimeout(() => (toast = Toast.show({ text: text('sending', { name }), duration: 0 })), 400);
    try {
      const uploadId = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const total = Math.max(1, Math.ceil(file.size / PART));
      let res = null;
      for (let index = 0; index < total; index++) {
        const data = host.toBase64(await file.slice(index * PART, (index + 1) * PART).arrayBuffer());
        res = await call('remote:upload', agentId, { uploadId, index, total, name, data });
        if (!res?.ok) return failed(res?.error === 'tooBig' ? 'fileTooBig' : 'sendFailed');
      }
      return res.path || failed('sendFailed');
    } catch {
      return failed('sendFailed'); // a folder, or a file that went away
    } finally {
      clearTimeout(slow);
      toast?.close();
    }
  }

  // The images the person copied here: the agent would look at the computer's clipboard.
  async function clipboardImages() {
    try {
      const files = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((x) => x.startsWith('image/'));
        if (type) files.push(new File([await item.getType(type)], `image.${type.split('/')[1]}`, { type }));
      }
      return files;
    } catch {
      return []; // not allowed, or not supported
    }
  }

  // ---------- Voice ----------
  // The voice of Claude Code listens to the microphone of the computer it runs on, not to this one.
  // Here the browser turns the speech into text, and it goes to the terminal without Enter. The
  // recognition is the outer page's: this frame is not allowed the microphone.

  let voice = null; // { rec, agent, hold }
  let voiceButton = null;
  let spaceHeld = false; // one hold starts it once, even if it ends before the key goes up

  function paintVoice(said = '') {
    voiceButton?.setAttribute('aria-pressed', String(!!voice));
    let bubble = document.querySelector('.rd-voice');
    if (!voice) return bubble?.remove();
    if (!bubble) document.body.append((bubble = el('div', { class: 'rd-voice', role: 'status' })));
    bubble.textContent = said || text('voiceListening');
  }

  function startVoice(agent, hold = false) {
    if (voice) return;
    const failed = (key) => Toast.show({ text: text(key), tone: 'error' });
    if (!agent?.running || !agent.term) return failed('voiceNoAgent');
    const Recognition = window.parent.SpeechRecognition || window.parent.webkitSpeechRecognition;
    if (!Recognition) return failed('voiceUnsupported');
    const rec = new Recognition();
    const session = { rec, agent, hold };
    let said = '';
    rec.lang = document.documentElement.lang || 'en';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      said = [...ev.results].map((r) => r[0].transcript).join(' ').replace(/\s+/g, ' ').trim();
      if (voice === session) paintVoice(said);
    };
    rec.onerror = (ev) => {
      if (ev.error === 'aborted') return;
      failed(ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? 'voiceDenied' : ev.error === 'no-speech' ? 'voiceNothing' : 'voiceFailed');
    };
    // The last words come after stop(), so the text only goes when it is over.
    rec.onend = () => {
      if (voice === session) voice = null;
      paintVoice();
      if (said && agent.running) agent.term?.paste(`${said} `);
    };
    try {
      rec.start();
    } catch {
      return failed('voiceFailed');
    }
    voice = session;
    paintVoice();
  }

  const stopVoice = () => voice?.rec.stop();

  // Holding Space in a terminal, like in Claude Code. The first one is typed as usual; the
  // repeated ones stay here, or the other computer would start to listen. True: dealt with.
  function voiceKey(agent, ev) {
    if (ev.code !== 'Space' || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return false;
    if (ev.type !== 'keydown') return spaceHeld;
    if (!ev.repeat) return false;
    ev.preventDefault();
    if (!spaceHeld) {
      spaceHeld = true;
      startVoice(agent, true);
    }
    return true;
  }

  function releaseSpace() {
    spaceHeld = false;
    if (voice?.hold) stopVoice();
  }

  // ---------- Links ----------

  function openExternal(url) {
    if (!/^(?:https?|mailto):/i.test(String(url))) return;
    if (/^https?:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url)) Toast.show({ text: text('localAddress'), detail: text('localAddressDetail', { url }), duration: 12000 });
    const opened = window.open(url, '_blank');
    if (opened) opened.opener = null;
    // Asked by something that took a while: the browser wants a click.
    else Toast.show({ text: text('popupBlocked'), detail: url, duration: 0, actions: [{ label: text('open'), run: () => window.open(url, '_blank', 'noopener') }] });
  }

  // ---------- Electron's names, for preload.js ----------

  const HERE = {
    'dialog:pickFolder': pickFolder,
    async 'ext:install'() {
      const dir = await pickFolder('', t('extensions.pickFolder'));
      return dir ? call('remote:installExtension', dir) : { canceled: true };
    },
    'open:external': openExternal,
    'window:new': (cwd) => host.newWindow(cwd),
    'updates:install': async () => ({ error: 'cancelled' }),
    'ext:reveal': () => {},
    'settings:reveal': () => {},
  };
  // ⌘T is the browser's: the texts show the key that works here.
  const keys = (bundle) => {
    for (const k of ['sidebar.newAgent', 'sidebar.hint']) if (bundle?.strings?.[k]) bundle.strings[k] = bundle.strings[k].replace('⌘T', isMac ? '⌥⌘T' : 'Alt+Shift+T');
    return bundle;
  };
  HERE['i18n:get'] = async () => keys(await call('i18n:get'));

  const here = (channel) => Object.hasOwn(HERE, channel) && HERE[channel];

  function event(channel, args) {
    if (channel === 'theme:changed') [theme] = args;
    if (channel === 'i18n:changed') keys(args[0]);
    if (channel === 'agent:attention') notify(args[0], args[1]);
    for (const fn of listeners.get(channel) || []) {
      try {
        fn({}, ...args);
      } catch (err) {
        console.error(err);
      }
    }
  }

  const electron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        window[name] = api;
        // After preload.js: from here on what happens there is heard.
        setTimeout(() => host.attach({ event, online: paintStatus }));
      },
    },
    ipcRenderer: {
      on: (channel, fn) => listeners.set(channel, [...(listeners.get(channel) || []), fn]),
      invoke: async (channel, ...args) => (here(channel) ? here(channel)(...args) : call(channel, ...args)),
      send(channel, ...args) {
        if (here(channel)) here(channel)(...args);
        else call(channel, ...args).catch((err) => console.warn(channel, err.message));
      },
      sendSync(channel) {
        if (channel === 'theme:get') return theme;
        if (channel === 'ui:load') return boot.ui;
        return null;
      },
    },
    webUtils: { getPathForFile: upload },
  };

  // ---------- Artifacts ----------
  // A page from the computer runs in a frame with no access to this one: it has scripts of its own,
  // and this page can do anything there. Its files come by message (see src/pages.js).

  const shown = new WeakMap(); // frame -> its url

  async function showPage(frame, url) {
    const token = {};
    shown.set(frame, token);
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox');
    const page = await call('remote:page', url).catch(() => ({ error: 'failed' }));
    if (shown.get(frame) !== token) return;
    const html = page.html ?? `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:24px;color:#888">${text('pageFailed')}`;
    const onMessage = async (ev) => {
      if (shown.get(frame) !== token || !frame.isConnected) return window.removeEventListener('message', onMessage);
      if (ev.source !== frame.contentWindow) return;
      const m = ev.data || {};
      if (m.type === 'view-ready') frame.contentWindow.postMessage({ type: 'view-html', html }, '*');
      else if (m.type === 'page-file') {
        const file = await call('remote:pageFile', url, String(m.path)).catch(() => ({}));
        frame.contentWindow?.postMessage({ type: 'page-file', id: m.id, body: file.body || null, mime: file.mime }, '*');
      } else if (m.type === 'page-open') {
        const file = await call('remote:pageFile', url, String(m.path)).catch(() => ({}));
        if (file.page) showPage(frame, file.url);
      }
    };
    window.addEventListener('message', onMessage);
    frame.src = `${host.viewer}?${Date.now()}`;
  }

  // ---------- Around the interface ----------

  let dot = null;

  function paintStatus(on = host.online) {
    if (!dot) return;
    dot.classList.toggle('off', !on);
    dot.title = text(on ? 'connected' : 'reconnecting');
  }

  // Who is using it: the computer doesnt warn about the agent that is open here.
  let focused = null;
  function tellFocus() {
    const on = document.visibilityState === 'visible' && window.parent.document.hasFocus();
    if (on === focused) return;
    focused = on;
    call('remote:focus', on).catch(() => {});
  }

  function notify(id, kind) {
    const N = window.parent.Notification;
    if (!kind || focused || N?.permission !== 'granted' || !settings?.notifications) return;
    const agent = agents.get(id);
    if (!agent) return;
    const n = new N(agent.def.name, { body: text(kind === 'reply' ? 'notifyReply' : 'notifyWaiting'), tag: id, icon: new URL('../../icon.png', host.files()).href });
    n.onclick = () => {
      window.parent.focus();
      activate(id);
      n.close();
    };
  }

  async function fullScreen() {
    const doc = window.parent.document;
    if (doc.fullscreenElement) return doc.exitFullscreen();
    await doc.documentElement.requestFullscreen().catch(() => {});
    // ⌘T, ⌘N and ⌘W reach the app there (Chrome and Edge).
    await window.parent.navigator.keyboard?.lock?.().catch(() => {});
  }

  function menu(button) {
    const old = document.querySelector('.rd-menu');
    if (old) return old.remove();
    const N = window.parent.Notification;
    const close = () => {
      box.remove();
      document.removeEventListener('mousedown', outside, true);
    };
    const outside = (ev) => !box.contains(ev.target) && !button.contains(ev.target) && close();
    const item = (key, hint, run, show = true) =>
      show && el('button', { type: 'button', role: 'menuitem', onclick: () => (close(), run()) }, el('span', { text: text(key) }), hint && el('kbd', { text: hint }));
    const box = el(
      'div',
      { class: 'rd-menu', role: 'menu' },
      item('fullScreen', '', fullScreen, !!document.documentElement.requestFullscreen),
      item('newWindow', isMac ? '⌥⌘N' : 'Alt+Shift+N', () => host.newWindow()),
      item('hire', isMac ? '⌥⌘T' : 'Alt+Shift+T', () => openForm()),
      item('notifications', '', () => N.requestPermission(), N?.permission === 'default'),
      item('reload', '', () => host.reload()),
      item('forget', '', () => confirm(text('forgetConfirm')) && host.forget()),
    );
    box.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        close();
        button.focus();
      }
    });
    const at = button.getBoundingClientRect();
    box.style.top = `${at.bottom + 4}px`;
    box.style.right = `${Math.max(8, window.innerWidth - at.right)}px`;
    document.body.append(box);
    box.querySelector('button').focus();
    document.addEventListener('mousedown', outside, true);
  }

  // Before the browser's own: ⌘T, ⌘N and ⌘W never get here outside full screen.
  function shortcuts(ev) {
    const other = isMac ? ev.metaKey && ev.altKey && !ev.ctrlKey : ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey;
    const same = (isMac ? ev.metaKey : ev.ctrlKey) && ev.shiftKey && !ev.altKey && ev.code === 'KeyN';
    if (!other && !same) return;
    if (ev.code === 'KeyN') host.newWindow();
    else if (ev.code === 'KeyT' && !document.querySelector('.modal:not(.hidden)')) openForm();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  window.addEventListener('DOMContentLoaded', () => {
    document.documentElement.dataset.remote = '';
    dot = el('span', { class: 'rd-dot' });
    const button = el('button', { type: 'button', class: 'tb-button rd-button', 'aria-haspopup': 'menu', onclick: () => menu(button) }, dot);
    voiceButton = el('button', { type: 'button', class: 'tb-button rd-mic', 'aria-pressed': 'false', onclick: () => (voice ? stopVoice() : startVoice(agents.get(activeId))) });
    voiceButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>';
    voiceButton.addEventListener('mousedown', (ev) => ev.preventDefault()); // the terminal keeps the focus
    document.querySelector('.tb-right').append(voiceButton, button);
    // The texts come a moment later (and can change language).
    const label = () => {
      button.setAttribute('aria-label', text('menu'));
      voiceButton.setAttribute('aria-label', text('voice'));
      voiceButton.title = text('voice');
      paintStatus();
    };
    Promise.resolve(call('i18n:get')).then(() => setTimeout(label));
    window.api.onI18n(() => setTimeout(label));
    document.addEventListener('keydown', shortcuts, true);
    document.addEventListener('keyup', (ev) => ev.code === 'Space' && setTimeout(releaseSpace), true);
    window.addEventListener('blur', releaseSpace);
    for (const w of [window, window.parent]) {
      w.addEventListener('focus', () => setTimeout(tellFocus));
      w.addEventListener('blur', () => setTimeout(tellFocus));
    }
    window.parent.document.addEventListener('visibilitychange', tellFocus);
    tellFocus();
  });

  // What the rest of the interface asks (null in a window of the app).
  window.RemoteDesktop = {
    isMac,
    fileUrl: (id, file) => `${host.files()}ext/${id}/${file}`,
    showPage,
    upload,
    clipboardImages,
    voiceKey,
  };

  return {
    require: (name) => {
      if (name === 'electron') return electron;
      throw new Error(`no ${name} here`);
    },
    process: { platform: 'browser' },
  };
})();
