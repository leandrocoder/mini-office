/* global MoRtc */
// Desktop mode: the whole Mini Office window in a browser. This page only connects. The link
// copied from the Remote extension brings the computer's id and the desktop token (#h=...&k=...);
// a new browser then waits for an approval on that computer (remote/desktop.js of the extension).
//
// The interface is the app's own (src/renderer), read from the computer through the connection: it
// runs in a frame under s/<session>/, whose files the service worker asks this page for. There,
// src/renderer/remote-shim.js takes the place of Electron and talks to window.MoDesktop, below.
// The messages are described in src/remote-window.js.
'use strict';

(() => {
  const PAIR_KEY = 'mini-office-desktop-pair';
  const BROWSER_KEY = 'mini-office-desktop-browser';
  const ATTEMPT_TIMEOUT_MS = 20000;
  const PING_MS = 8000;
  const SILENCE_MS = 20000;
  const SITE_BUILD = '__SITE_BUILD__';

  const TEXTS = {
    en: {
      how: 'To open Mini Office here, open the Remote extension on your computer, turn on desktop access and copy its link.',
      denied: 'This link is no longer valid. Copy the link again from the Remote extension on your computer.',
      off: 'Desktop access is turned off on your computer.',
      refused: 'This browser was not allowed in.',
      busy: 'Other browsers are waiting for approval on your computer. Answer them first.',
      connecting: 'Connecting to your computer…',
      loading: 'Opening Mini Office…',
      unreachable: 'Your computer is not answering. Check that it is awake, with Mini Office open and desktop access turned on. Trying again…',
      ask: 'Approve this browser on your computer: in Mini Office, open the Remote extension and check that it shows this code.',
      noBrowser: 'This browser cannot run Mini Office. Use an up-to-date Chrome, Edge, Firefox or Safari, outside a private window.',
      retry: 'Try again',
      learn: 'What is Mini Office?',
      lost: 'Connection lost. Reconnecting…',
      forgotten: 'This browser forgot your computer.',
    },
    pt: {
      how: 'Para abrir o Mini Office aqui, abra a extensão Remote no seu computador, ligue o acesso desktop e copie o link.',
      denied: 'Este link não vale mais. Copie o link de novo na extensão Remote do seu computador.',
      off: 'O acesso desktop está desligado no seu computador.',
      refused: 'Este navegador não foi autorizado.',
      busy: 'Outros navegadores estão esperando aprovação no seu computador. Responda a eles primeiro.',
      connecting: 'Conectando ao seu computador…',
      loading: 'Abrindo o Mini Office…',
      unreachable: 'Seu computador não responde. Confira se ele está acordado, com o Mini Office aberto e o acesso desktop ligado. Tentando de novo…',
      ask: 'Aprove este navegador no seu computador: no Mini Office, abra a extensão Remote e confira se ela mostra este código.',
      noBrowser: 'Este navegador não consegue rodar o Mini Office. Use um Chrome, Edge, Firefox ou Safari atualizado, fora da janela anônima.',
      retry: 'Tentar de novo',
      learn: 'O que é o Mini Office?',
      lost: 'Conexão perdida. Reconectando…',
      forgotten: 'Este navegador esqueceu o seu computador.',
    },
    es: {
      how: 'Para abrir Mini Office aquí, abre la extensión Remote en tu computadora, activa el acceso de escritorio y copia el enlace.',
      denied: 'Este enlace ya no es válido. Copia el enlace de nuevo en la extensión Remote de tu computadora.',
      off: 'El acceso de escritorio está apagado en tu computadora.',
      refused: 'Este navegador no fue autorizado.',
      busy: 'Otros navegadores esperan aprobación en tu computadora. Respóndeles primero.',
      connecting: 'Conectando con tu computadora…',
      loading: 'Abriendo Mini Office…',
      unreachable: 'Tu computadora no responde. Revisa que esté despierta, con Mini Office abierto y el acceso de escritorio activado. Intentando de nuevo…',
      ask: 'Aprueba este navegador en tu computadora: en Mini Office, abre la extensión Remote y comprueba que muestra este código.',
      noBrowser: 'Este navegador no puede ejecutar Mini Office. Usa Chrome, Edge, Firefox o Safari actualizado, fuera de una ventana privada.',
      retry: 'Intentar de nuevo',
      learn: '¿Qué es Mini Office?',
      lost: 'Conexión perdida. Reconectando…',
      forgotten: 'Este navegador olvidó tu computadora.',
    },
  };
  const lang = (navigator.languages || [navigator.language]).map((l) => String(l).slice(0, 2).toLowerCase()).find((l) => TEXTS[l]) || 'en';
  const TEXT = TEXTS[lang];
  document.documentElement.lang = lang;

  const bootEl = document.getElementById('boot');
  const lostEl = document.getElementById('lost');

  // ---------- Screens ----------

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function screen(...children) {
    bootEl.replaceChildren(el('img', { src: 'icon.png', alt: '', class: 'logo' }), el('h1', { text: 'Mini Office' }), ...children.filter(Boolean));
    bootEl.dataset.build = SITE_BUILD;
    bootEl.hidden = false;
  }

  const message = (text) => screen(el('p', { role: 'status', text }));

  // The end of the line: nothing happens by itself after this one.
  function stop(text, { retry = false, learn = false } = {}) {
    stopped = true;
    teardown();
    sig?.close();
    sig = null;
    session = null;
    closeFrame();
    lostEl.hidden = true;
    screen(
      el('p', { class: 'error', role: 'alert', text }),
      retry && el('button', { type: 'button', onclick: () => location.reload(), text: TEXT.retry }),
      learn && el('a', { href: '../', text: TEXT.learn }),
    );
  }

  // ---------- What is kept in this browser ----------

  function stored(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      return value;
    } catch {
      return null;
    }
  }

  // #h=<computer>&k=<token> comes from the copied link; #office=<folder> from "new window".
  const hash = new URLSearchParams(location.hash.slice(1));
  const firstOffice = hash.get('office');

  function readPair() {
    const [h, k] = [hash.get('h') || '', hash.get('k') || ''];
    if (location.hash) history.replaceState(null, '', location.pathname);
    if (/^[a-z0-9]+$/.test(h) && /^[\w-]+$/.test(k)) return stored(PAIR_KEY, { h, k });
    const saved = stored(PAIR_KEY);
    return saved?.h && saved.k ? saved : null;
  }

  function readBrowser() {
    const saved = stored(BROWSER_KEY);
    if (saved?.id && saved.key) return saved;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return stored(BROWSER_KEY, { id: MoRtc.randomId(24), key: b64url(bytes) });
  }

  // "Chrome, Windows": how this browser shows on the computer's list.
  function browserName() {
    const ua = navigator.userAgent;
    const app = [['Edg/', 'Edge'], ['OPR/', 'Opera'], ['Firefox/', 'Firefox'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari']].find(([k]) => ua.includes(k))?.[1] || 'Browser';
    const system = [['Windows', 'Windows'], ['Android', 'Android'], ['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Mac', 'macOS'], ['CrOS', 'ChromeOS'], ['Linux', 'Linux']].find(([k]) => ua.includes(k))?.[1] || '';
    return system ? `${app}, ${system}` : app;
  }

  // ---------- JSON with bytes (src/wire.js, for the browser) ----------

  const BIN = '\u0000b';
  const UNDEF = '\u0000u';
  const DATE = '\u0000d';
  const tag = (v) => Object.prototype.toString.call(v); // the frame has its own Date and ArrayBuffer

  function toBase64(buffer) {
    const bytes = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function fromBase64(text) {
    const s = atob(text);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes;
  }

  const b64url = (buf) => toBase64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  function pack(value) {
    return JSON.stringify(value, function (key, v) {
      const raw = this[key];
      if (ArrayBuffer.isView(raw) || tag(raw) === '[object ArrayBuffer]') return { [BIN]: toBase64(raw) };
      if (tag(raw) === '[object Date]') return { [DATE]: raw.getTime() };
      if (raw === undefined && Array.isArray(this)) return { [UNDEF]: 1 };
      return v;
    });
  }

  function unpack(text) {
    return JSON.parse(text, (_key, v) => {
      if (v && typeof v === 'object') {
        if (typeof v[BIN] === 'string') return fromBase64(v[BIN]);
        if (typeof v[DATE] === 'number') return new Date(v[DATE]);
        if (v[UNDEF] === 1) return undefined;
      }
      return v;
    });
  }

  // ---------- Connection (WebRTC) ----------

  let pair = null;
  let browser = null;
  let sig = null;
  let pc = null;
  let channel = null;
  let lanes = null;
  let connectionId = '';
  let remoteSet = false;
  let candidates = [];
  let expected = null; // the proof the computer has to give
  let verified = false;
  let online = false; // inside, with a window there
  let session = null;
  let stopped = false;
  let attemptTimer = null;
  let retryTimer = null;
  let pingTimer = null;
  let heardAt = 0;

  async function hmac(parts) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(pair.k), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(parts.join('|'))));
  }

  function setOnline(on) {
    if (online === on) return;
    online = on;
    if (frame) lostEl.hidden = on;
    lostEl.textContent = TEXT.lost;
    page?.online(on);
  }

  function teardown() {
    clearTimeout(attemptTimer);
    clearInterval(pingTimer);
    const [c, p] = [channel, pc];
    channel = pc = lanes = expected = null;
    remoteSet = verified = false;
    candidates = [];
    setOnline(false);
    try {
      c?.close();
      p?.close();
    } catch {}
  }

  function retry(delay) {
    teardown();
    clearTimeout(retryTimer);
    if (!stopped) retryTimer = setTimeout(() => (sig?.connected ? call() : sig?.nudge()), delay);
  }

  function start() {
    sig = new MoRtc.SignalingClient(`mod${MoRtc.randomId(16)}`, MoRtc.randomId(16));
    sig.onMessage = onSignal;
    sig.onOpen = () => channel || call();
    sig.connect();
  }

  async function call() {
    const s = sig;
    if (!s?.connected || stopped) return;
    teardown();
    const cid = (connectionId = `dc_${MoRtc.randomId(10)}`);
    const peer = (pc = new RTCPeerConnection({ iceServers: MoRtc.ICE_SERVERS }));
    const ch = (channel = peer.createDataChannel(MoRtc.DESKTOP_CHANNEL));
    lanes = MoRtc.lanes(ch, (text) => channel === ch && onText(text));
    ch.onclose = () => channel === ch && retry(500);
    peer.onicecandidate = (e) => {
      if (e.candidate && pc === peer) s.send('CANDIDATE', pair.h, MoRtc.candidatePayload(e.candidate, cid));
    };
    peer.onconnectionstatechange = () => {
      if (pc === peer && peer.connectionState === 'failed') retry(500);
    };
    attemptTimer = setTimeout(() => {
      if (pc !== peer || verified) return;
      if (!frame) message(TEXT.unreachable);
      retry(1500);
    }, ATTEMPT_TIMEOUT_MS);
    try {
      await peer.setLocalDescription(await peer.createOffer());
      if (pc === peer) s.send('OFFER', pair.h, MoRtc.offerPayload(peer.localDescription.sdp, cid));
    } catch {
      if (pc === peer) retry(2000);
    }
  }

  async function onSignal(m) {
    const p = pc;
    if (!p || m.src !== pair.h) return;
    // The server could not deliver: the computer is not there (yet).
    if (m.type === 'EXPIRE' && !verified) {
      if (!frame) message(TEXT.unreachable);
      return retry(2000);
    }
    if (m.payload?.connectionId !== connectionId) return;
    if (m.type === 'ANSWER' && m.payload.sdp) {
      try {
        await p.setRemoteDescription(m.payload.sdp);
        if (pc !== p) return;
        remoteSet = true;
        for (const c of candidates.splice(0)) await p.addIceCandidate(c).catch(() => {});
      } catch {
        if (pc === p) retry(2000);
      }
    } else if (m.type === 'CANDIDATE' && m.payload.candidate) {
      if (remoteSet) await p.addIceCandidate(m.payload.candidate).catch(() => {});
      else candidates.push(m.payload.candidate);
    }
  }

  const control = (data) => lanes?.send(JSON.stringify(data));

  async function onText(text) {
    heardAt = Date.now();
    if (stopped) return;
    if (text[0] === 'w') return online && onWindow(text.slice(1));
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    switch (m.t) {
      case 'hi': {
        if (expected || !pc) return;
        const ch = channel;
        const nonce = MoRtc.randomId(24);
        const parts = [m.nonce, nonce, MoRtc.fingerprint(pc.localDescription?.sdp), MoRtc.fingerprint(pc.remoteDescription?.sdp)];
        const [mine, theirs] = await Promise.all([hmac(['browser', ...parts]), hmac(['computer', ...parts])]);
        if (channel !== ch) return;
        expected = theirs;
        return control({ t: 'auth', nonce, proof: mine });
      }
      case 'ok':
        // Only the real computer knows the token: without its proof nothing else is sent.
        if (verified || !expected || m.proof !== expected) return retry(5000);
        verified = true;
        clearTimeout(attemptTimer);
        startPing();
        return control({ t: 'hello', id: browser.id, key: browser.key, name: browserName(), resume: session ? { id: session, seen } : undefined });
      case 'ask':
        return verified && screen(el('p', { text: TEXT.ask }), el('p', { class: 'code', role: 'status', text: m.code }));
      case 'in':
        return verified && enter(m);
      case 'denied':
        // Before the proof it can be anyone saying it; the pairing stays, in case it was not true.
        return stop(TEXT.denied, { retry: true });
      case 'off':
      case 'busy':
      case 'refused':
        return verified && stop(TEXT[m.t], { retry: true });
    }
  }

  // A connection that died without saying so (another network, a computer that slept).
  function startPing() {
    clearInterval(pingTimer);
    let last = Date.now();
    heardAt = last;
    pingTimer = setInterval(() => {
      const now = Date.now();
      const slept = now - last > PING_MS * 3; // this page was the one sleeping: ask again first
      last = now;
      if (slept) heardAt = now - SILENCE_MS + PING_MS;
      if (now - heardAt > SILENCE_MS) return retry(0);
      control({ t: 'ping' });
    }, PING_MS);
  }

  const comeBack = () => {
    if (!sig || stopped || online) return;
    clearTimeout(retryTimer);
    if (sig.connected) {
      if (!verified) call();
    } else sig.nudge();
  };
  window.addEventListener('online', comeBack);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && comeBack());

  // ---------- The window there ----------

  let calls = new Map(); // number -> { text, resolve, reject }
  let count = 0;
  let seen = 0; // last event
  let acked = 0;
  let ackTimer = null;

  function enter({ session: id, resumed }) {
    if (resumed) {
      session = id;
      setOnline(true);
      // Nothing runs twice there: what it already answered comes from its memory.
      for (const c of calls.values()) lanes.send(`w${c.text()}`, c.bulk);
      return;
    }
    for (const c of calls.values()) c.reject(new Error('The connection was restarted'));
    calls = new Map();
    count = seen = acked = 0;
    const again = session !== null;
    session = id;
    setOnline(true);
    if (again) closeFrame();
    openFrame();
  }

  function invoke(name, args = []) {
    return new Promise((resolve, reject) => {
      const i = ++count;
      const body = pack(args);
      const bulk = body.length > 48 * 1024;
      const text = () => `{"i":${i},"c":${JSON.stringify(name)},"a":${body},"u":${calls.keys().next().value ?? i},"s":${seen}}`;
      calls.set(i, { text, resolve, reject, bulk });
      if (online) lanes.send(`w${text()}`, bulk);
    });
  }

  function onWindow(text) {
    const m = unpack(text);
    if (m.r) {
      const c = calls.get(m.r);
      if (!c) return;
      calls.delete(m.r);
      if (m.x !== undefined) c.reject(new Error(m.x));
      else c.resolve(m.v);
    } else if (m.e) {
      if (m.e <= seen) return;
      seen = m.e;
      for (const [name, args] of m.l) {
        if (page) page.event(name, args);
        else if (early.length < 5000) early.push([name, args]);
      }
      const ack = () => {
        ackTimer = null;
        if (online && seen > acked) lanes.send(`w{"s":${(acked = seen)}}`);
      };
      if (seen - acked > 64) ack();
      else ackTimer ||= setTimeout(ack, 1000);
    }
  }

  // ---------- Files of the interface, for the service worker ----------

  const cacheName = () => `mini-office-desktop-${pair.h}`;
  const openCache = () => caches.open(cacheName()).catch(() => null);

  async function inflate(bytes) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }

  // Asked every time with the hash of the copy here: an update of the app or of an extension shows
  // up at once, and what is the same doesnt come again.
  async function readFile(path) {
    if (path === 'app/src/renderer/index.html') await newPage();
    const cache = await openCache();
    const key = new URL(`cache/${encodeURIComponent(path)}`, location.href).href;
    const hit = await cache?.match(key);
    const file = await invoke('remote:file', [path, hit?.headers.get('X-Hash') || '']);
    if (!file) return {};
    if (!file.body && hit) return { type: hit.headers.get('Content-Type'), body: await hit.arrayBuffer() };
    const body = file.gz ? await inflate(file.body) : file.body;
    await cache?.put(key, new Response(body, { headers: { 'Content-Type': file.type, 'X-Hash': file.hash } })).catch(() => {});
    return { type: file.type, body: body.buffer };
  }

  navigator.serviceWorker?.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m?.type !== 'file' || m.session !== session) return;
    const [port] = ev.ports;
    readFile(m.path).then(
      (file) => port.postMessage(file, file.body ? [file.body] : []),
      () => port.postMessage({}),
    );
  });

  async function startWorker() {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    const worker = reg.active || reg.waiting || reg.installing;
    if (worker.state === 'activated') return;
    await new Promise((resolve, reject) => {
      const look = () => (worker.state === 'activated' ? resolve() : worker.state === 'redundant' && (reg.active ? resolve() : reject(new Error('worker'))));
      worker.addEventListener('statechange', look);
      look();
    });
  }

  // ---------- The interface ----------

  let frame = null;
  let page = null; // the frame's side: { event(name, args), online(on) }
  let early = []; // events before it listens
  let boot = null;

  // Its index.html was asked for: a window starting (or loading again) there too.
  async function newPage() {
    page = null;
    early = [];
    boot = await invoke('remote:boot');
    if (firstOffice && !newPage.done) {
      boot.ui['current-office'] = firstOffice;
      invoke('ui:set', ['current-office', firstOffice]);
    }
    newPage.done = true;
  }

  function openFrame() {
    if (!bootEl.hidden) message(TEXT.loading);
    frame = document.createElement('iframe');
    frame.title = 'Mini Office';
    frame.allow = 'clipboard-read; clipboard-write; fullscreen; autoplay';
    frame.src = `s/${session}/app/src/renderer/index.html`;
    document.body.append(frame);
  }

  function closeFrame() {
    frame?.remove();
    frame = page = null;
  }

  let leaving = false;
  window.addEventListener('beforeunload', (ev) => {
    // ⌘W is the browser's here: one press would close everything.
    if (frame && online && !leaving) ev.preventDefault();
  });
  // The link pasted in a tab that is already here only changes the #.
  window.addEventListener('hashchange', () => {
    leaving = true;
    location.reload();
  });
  window.addEventListener('pagehide', () => online && invoke('remote:bye').catch(() => {}));
  // Back from the browser's memory, with the window there already closed.
  window.addEventListener('pageshow', (ev) => ev.persisted && location.reload());

  window.MoDesktop = {
    get boot() {
      return boot;
    },
    get online() {
      return online;
    },
    files: () => new URL(`s/${session}/`, location.href).href,
    viewer: new URL('view.html', location.href).href,
    invoke,
    toBase64,
    // The frame is ready for what the computer sends.
    attach(next) {
      page = next;
      bootEl.hidden = true;
      frame.focus();
      for (const [name, args] of early.splice(0)) page.event(name, args);
    },
    newWindow: (office) => window.open(`${location.pathname}${office ? `#office=${encodeURIComponent(office)}` : ''}`, '_blank'),
    reload() {
      leaving = true;
      location.reload();
    },
    // Out of this browser: the link, its key and the copies of the files.
    async forget() {
      leaving = true;
      stored(PAIR_KEY, null);
      stored(BROWSER_KEY, null);
      await caches.delete(cacheName()).catch(() => {});
      control({ t: 'forget' }); // off the list there too
      stopped = true;
      await new Promise((r) => setTimeout(r, 400));
      stop(TEXT.forgotten, { learn: true });
    },
  };

  // ---------- Start ----------

  (async () => {
    if (window.top !== window) return; // never inside another site's page
    pair = readPair();
    if (!pair) return screen(el('p', { text: TEXT.how }), el('a', { href: '../', text: TEXT.learn }));
    if (!window.RTCPeerConnection || !window.crypto?.subtle || !navigator.serviceWorker || !window.DecompressionStream || !(browser = readBrowser())) return stop(TEXT.noBrowser);
    message(TEXT.connecting);
    try {
      await startWorker();
    } catch {
      return stop(TEXT.noBrowser);
    }
    start();
  })();
})();
