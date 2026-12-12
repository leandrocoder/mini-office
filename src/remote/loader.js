/* global MoRtc */
// Loader of the phone page, published on GitHub Pages. It only pairs and connects: it talks to
// Mini Office on the computer over WebRTC (src/remote/rtc.js), with the computer's id and the
// token that came in the QR code (#h=...&k=...). The token never leaves the phone: the
// authentication is an HMAC over the nonces and the DTLS fingerprints (see hub.js of the Remote
// extension, in the mini-office-extensions repo).
//
// The UI comes from the computer itself through the /api/ui route after connecting (the Remote
// extension's ui/ folder), and stays on the phone until the computer sends another version. So
// the phone screen is always the one of the Remote extension installed there, without waiting
// for a deploy or the Pages cache.
//
// The UI talks to the computer through window.MoLoader (see the end of this file).
'use strict';

(() => {
  // Version of the contract between the loader and the UI. Changed MoLoader in a way the old or
  // new UI doesnt understand? Bump it here and MIN_LOADER in ui.js of the Remote extension.
  const LOADER_VERSION = 1;
  // Trocado pela hora e pelo commit do build em scripts/build-site.js ("hora|commit").
  const SITE_BUILD = '__SITE_BUILD__';

  const PAIR_KEY = 'mini-office-pair';
  const UI_KEY = 'mini-office-ui';
  const REQUEST_TIMEOUT_MS = 90000; // entregar uma mensagem pode esperar o agente ficar pronto
  const ATTEMPT_TIMEOUT_MS = 15000;

  // Antes de a interface chegar não há textos traduzidos: estas telas ficam em inglês.
  const TEXT = {
    pairHow: 'Open Mini Office on your computer, open the Remote extension (install it from Extensions if it is not there) and scan the QR code.',
    pairExpired: 'This access code is no longer valid. Scan the QR code again.',
    connecting: 'Connecting to Mini Office…',
    unreachable: 'Mini Office is not reachable. Check that it is open on your computer with mobile access turned on. Trying again…',
    noBrowser: 'This browser cannot connect to Mini Office.',
    macOld: 'Mini Office on your computer is out of date. Update it and open this page again.',
    pageOld: 'This page is out of date.',
    reload: 'Reload',
    learn: 'What is Mini Office? →',
  };

  const bootEl = document.getElementById('boot');

  let pair = null; // { h: id do Mac no signaling, k: token }
  let ui = null; // { hash, build, files } montada na página
  let uiNodes = [];

  // ---------- Telas do carregador ----------

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function stamp() {
    const [at, commit] = SITE_BUILD.split('|');
    const when = new Date(at);
    const time = Number.isNaN(when.getTime()) ? 'dev' : when.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
    return el('div', { class: 'stamp', text: `Page ${commit ? `${time} · ${commit}` : time}` });
  }

  function screen(...children) {
    bootEl.replaceChildren(el('div', { class: 'boot-box' }, el('img', { src: 'icon.png', alt: '', class: 'logo' }), el('h1', { text: 'Mini Office' }), ...children), stamp());
    bootEl.classList.remove('hidden');
  }

  const message = (text, error = false) => screen(el('p', { class: error ? 'error' : '', text }));

  function showPairing(expired = false) {
    unmountUi();
    screen(
      expired ? el('p', { class: 'error', text: TEXT.pairExpired }) : null,
      el('p', { text: TEXT.pairHow }),
      el('a', { href: '../', class: 'learn', text: TEXT.learn }),
    );
  }

  function showReload(text) {
    screen(el('p', { class: 'error', text }), el('button', { type: 'button', class: 'primary', onclick: () => location.reload(), text: TEXT.reload }));
  }

  // ---------- Pareamento guardado ----------

  function storage(fn) {
    try {
      return fn(window.localStorage);
    } catch {
      return null;
    }
  }

  function readPair() {
    const h = location.hash.match(/[#&]h=([a-z0-9]+)/);
    const k = location.hash.match(/[#&]k=([\w-]+)/);
    if (h && k) {
      const next = { h: h[1], k: k[1] };
      storage((s) => s.setItem(PAIR_KEY, JSON.stringify(next)));
      history.replaceState(null, '', location.pathname);
      return next;
    }
    try {
      const saved = JSON.parse(storage((s) => s.getItem(PAIR_KEY)) || 'null');
      return saved?.h && saved?.k ? saved : null;
    } catch {
      return null;
    }
  }

  // ---------- Conexão com o Mac (WebRTC) ----------

  let sig = null;
  let pc = null;
  let channel = null;
  let framer = null;
  let connectionId = '';
  let remoteSet = false;
  let pendingCandidates = [];
  let authed = false;
  let auth = null; // { macProof } esperado do Mac
  let attemptTimer = null;
  let retryTimer = null;
  let stopped = false;
  let reqSeq = 0;
  const requests = new Map(); // id -> { resolve, timer }
  let readyWaiters = [];

  const listeners = { ready: [], event: [], conn: [] };
  const emit = (type, ...args) => {
    for (const fn of listeners[type]) {
      try {
        fn(...args);
      } catch (err) {
        console.error(err);
      }
    }
  };

  function setConn(on) {
    emit('conn', on);
  }

  const b64url = (buf) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  async function hmac(key, parts) {
    const enc = new TextEncoder();
    const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(parts.join('|'))));
  }

  function startTransport() {
    stopped = false;
    if (sig) return sig.nudge();
    sig = new MoRtc.SignalingClient(`mop${MoRtc.randomId(16)}`, MoRtc.randomId(16));
    sig.onMessage = onSignal;
    sig.onOpen = () => {
      if (!channel) call();
    };
    sig.connect();
  }

  function teardown() {
    clearTimeout(attemptTimer);
    const c = channel;
    const p = pc;
    channel = null;
    framer = null;
    pc = null;
    remoteSet = false;
    pendingCandidates = [];
    auth = null;
    if (authed) {
      authed = false;
      setConn(false);
    }
    for (const r of requests.values()) {
      clearTimeout(r.timer);
      r.resolve({ error: 'failed' });
    }
    requests.clear();
    try {
      c?.close();
      p?.close();
    } catch {}
  }

  function retry(delay) {
    teardown();
    clearTimeout(retryTimer);
    if (stopped) return;
    retryTimer = setTimeout(() => (sig?.connected ? call() : sig?.nudge()), delay);
  }

  async function call() {
    const s = sig;
    if (!s || !s.connected || stopped) return;
    teardown();
    connectionId = `dc_${MoRtc.randomId(10)}`;
    const cid = connectionId;
    const peer = new RTCPeerConnection({ iceServers: MoRtc.ICE_SERVERS });
    pc = peer;
    const ch = peer.createDataChannel(MoRtc.CHANNEL);
    channel = ch;
    framer = MoRtc.framer(ch, (text) => {
      if (channel === ch) onText(text);
    });
    ch.onclose = () => {
      if (channel === ch) retry(1000);
    };
    peer.onicecandidate = (e) => {
      if (e.candidate && pc === peer) s.send('CANDIDATE', pair.h, MoRtc.candidatePayload(e.candidate, cid));
    };
    peer.onconnectionstatechange = () => {
      if (pc === peer && peer.connectionState === 'failed') retry(1000);
    };
    // Sem resposta a tempo (o Mac está desligado, ou a rede bloqueia): de novo.
    attemptTimer = setTimeout(() => {
      if (pc === peer && !authed) {
        if (!ui) message(TEXT.unreachable);
        retry(2000);
      }
    }, ATTEMPT_TIMEOUT_MS);
    try {
      await peer.setLocalDescription(await peer.createOffer());
      if (pc === peer && peer.localDescription) s.send('OFFER', pair.h, MoRtc.offerPayload(peer.localDescription.sdp, cid));
    } catch {
      retry(2000);
    }
  }

  async function onSignal(m) {
    if (m.src !== pair?.h) return;
    const p = pc;
    if (!p) return;
    if (m.type === 'ANSWER' && m.payload?.connectionId === connectionId && m.payload.sdp) {
      try {
        await p.setRemoteDescription(m.payload.sdp);
        remoteSet = true;
        for (const c of pendingCandidates.splice(0)) await p.addIceCandidate(c).catch(() => {});
      } catch {
        retry(2000);
      }
    } else if (m.type === 'CANDIDATE' && m.payload?.connectionId === connectionId && m.payload.candidate) {
      if (remoteSet) await p.addIceCandidate(m.payload.candidate).catch(() => {});
      else pendingCandidates.push(m.payload.candidate);
    }
  }

  async function onText(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.t === 'hi' && !authed && pc) {
      const phoneFp = MoRtc.fingerprint(pc.localDescription?.sdp);
      const macFp = MoRtc.fingerprint(pc.remoteDescription?.sdp);
      const nonce = MoRtc.randomId(24);
      const parts = [m.nonce, nonce, phoneFp, macFp];
      const ch = channel;
      const proof = await hmac(pair.k, ['phone', ...parts]);
      const macProof = await hmac(pair.k, ['mac', ...parts]);
      if (channel !== ch) return;
      auth = { macProof };
      framer.send(JSON.stringify({ t: 'auth', nonce, proof }));
    } else if (m.t === 'ok' && auth && !authed) {
      // Só o Mac de verdade sabe o token: sem a prova dele, não manda nada.
      if (m.proof !== auth.macProof) return retry(5000);
      authed = true;
      clearTimeout(attemptTimer);
      for (const w of readyWaiters.splice(0)) w();
      onAuthed();
    } else if (m.t === 'denied') {
      stopped = true;
      teardown();
      showPairing(true);
    } else if (m.t === 'res' && authed) {
      const r = requests.get(m.id);
      if (!r) return;
      requests.delete(m.id);
      clearTimeout(r.timer);
      const data = m.data && typeof m.data === 'object' ? m.data : {};
      if (m.status >= 400 && !data.error) data.error = 'failed';
      r.resolve(data);
    } else if (m.t === 'event' && authed) {
      emit('event', m.event, m.data);
    }
  }

  function whenReady() {
    if (authed) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        readyWaiters = readyWaiters.filter((w) => w !== waiter);
        resolve(ok);
      };
      const waiter = () => done(true);
      const timer = setTimeout(() => done(false), ATTEMPT_TIMEOUT_MS);
      readyWaiters.push(waiter);
    });
  }

  // Pedido à API do Mac. Sempre devolve um objeto; falha vira { error }.
  async function api(path, body) {
    if (!(await whenReady())) return { error: 'offline' };
    const id = ++reqSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        resolve({ error: 'failed' });
      }, REQUEST_TIMEOUT_MS);
      requests.set(id, { resolve, timer });
      const ok = framer?.send(JSON.stringify({ t: 'req', id, method: body ? 'POST' : 'GET', path, body: body || null }));
      if (!ok) {
        clearTimeout(timer);
        requests.delete(id);
        resolve({ error: 'offline' });
      }
    });
  }

  // O iPhone derruba a conexão com a página no fundo: volta na hora ao abrir.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !pair || stopped) return;
    if (!authed) {
      sig?.nudge();
      if (sig?.connected) call();
    }
  });

  // ---------- Interface vinda do Mac ----------

  function savedUi() {
    try {
      const saved = JSON.parse(storage((s) => s.getItem(UI_KEY)) || 'null');
      return saved?.hash && saved.files ? saved : null;
    } catch {
      return null;
    }
  }

  // Conectou (ou reconectou) e o Mac provou que é ele. Confere a versão da interface:
  // manda o hash da que está guardada e o Mac só manda os arquivos se mudou.
  async function onAuthed() {
    const have = ui || savedUi();
    const res = await api('/api/ui', { have: have?.hash || '', loader: LOADER_VERSION });
    if (!authed) return; // caiu no meio; a próxima conexão tenta de novo
    if (res.error === 'notFound') return message(TEXT.macOld, true);
    if (res.error === 'loaderOld') return showReload(TEXT.pageOld);
    if (res.error) return retry(2000);
    const next = res.files ? { hash: res.hash, build: res.build || null, files: res.files } : have;
    if (!next || next.hash !== res.hash) return retry(2000);
    if (res.files) {
      storage((s) => s.removeItem(UI_KEY));
      storage((s) => s.setItem(UI_KEY, JSON.stringify(next)));
    }
    // O app do Mac mudou com a página aberta: recarrega com a interface nova.
    if (ui && ui.hash !== next.hash) return location.reload();
    if (!ui) await mountUi(next);
    setConn(true);
    emit('ready');
  }

  const blobUrl = (text, type) => URL.createObjectURL(new Blob([text], { type }));

  function loadScript(code) {
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = blobUrl(code, 'text/javascript');
      s.onload = s.onerror = () => resolve();
      document.body.append(s);
      uiNodes.push(s);
    });
  }

  // { html, css, js: [código, ...] }: o HTML entra no body e os scripts rodam em ordem.
  // Vêm por Blob URL porque o CSP não deixa rodar código escrito direto na página.
  async function mountUi(next) {
    ui = next;
    const css = el('link', { rel: 'stylesheet', href: blobUrl(next.files.css || '', 'text/css') });
    await new Promise((resolve) => {
      css.onload = css.onerror = resolve;
      document.head.append(css);
    });
    uiNodes.push(css);
    const tpl = document.createElement('template');
    tpl.innerHTML = next.files.html || '';
    const nodes = [...tpl.content.childNodes];
    document.body.prepend(...nodes);
    uiNodes.push(...nodes);
    bootEl.classList.add('hidden');
    for (const code of next.files.js || []) await loadScript(code);
  }

  // O acesso foi trocado no Mac: some com a interface e volta para a tela de parear.
  function unmountUi() {
    for (const n of uiNodes) n.remove();
    uiNodes = [];
    if (ui) {
      ui = null;
      document.body.className = '';
      listeners.ready = [];
      listeners.event = [];
      listeners.conn = [];
    }
  }

  // ---------- O que a interface usa ----------

  window.MoLoader = {
    version: LOADER_VERSION,
    api,
    randomId: (length) => MoRtc.randomId(length),
    get connected() {
      return authed;
    },
    // Hora e commit do build do app do Mac que mandou a interface (null em dev).
    get build() {
      return ui?.build || null;
    },
    // Chamado a cada conexão pronta: a primeira (logo depois de a interface carregar) e
    // cada volta depois de cair.
    onReady(fn) {
      listeners.ready.push(fn);
    },
    onEvent(fn) {
      listeners.event.push(fn);
    },
    onConn(fn) {
      listeners.conn.push(fn);
    },
  };

  // ---------- Início ----------

  // O service worker deixa o carregador sempre na versão nova e instalável no Android.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  pair = readPair();
  if (!pair) {
    showPairing();
  } else if (!window.RTCPeerConnection || !window.crypto?.subtle) {
    message(TEXT.noBrowser, true);
  } else {
    message(TEXT.connecting);
    startTransport();
  }
})();
