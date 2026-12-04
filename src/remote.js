// Acesso pelo celular: a página do celular (publicada no GitHub Pages) conversa com o Mac
// por WebRTC. A janela invisível src/remote-host cuida do signaling e dos data channels e
// passa os textos para cá; aqui ficam a autenticação e a API (ver remoteApi no main.js).
//
// Autenticação, sem mandar o token pelo canal: o Mac manda um nonce, o celular responde
// com um HMAC do token sobre os dois nonces e os fingerprints DTLS das duas pontas, e o
// Mac responde com o HMAC dele. Quem não tem o token não passa, e um servidor de signaling
// que trocasse os SDPs para ficar no meio veria fingerprints diferentes de cada lado.
const crypto = require('crypto');

const MAX_TEXT = 256 * 1024;
const AUTH_TIMEOUT_MS = 20000;
const MAX_PEERS = 12;

const newToken = () => crypto.randomBytes(24).toString('base64url');

// Id no servidor de signaling: só letras e números (32 símbolos, sem viés no módulo).
function newId(length = 24) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.randomBytes(length)].map((b) => chars[b % 32]).join('');
}

function proof(token, role, macNonce, phoneNonce, phoneFp, macFp) {
  return crypto.createHmac('sha256', String(token)).update([role, macNonce, phoneNonce, phoneFp, macFp].join('|')).digest('base64url');
}

const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// api: funções do app (ver main.js). send(key, texto) e drop(key) falam com a janela invisível.
function createRemote({ api, send, drop }) {
  let token = null;
  const peers = new Map(); // key -> { authed, nonce, phoneFp, macFp, timer }

  const out = (key, data) => send(key, JSON.stringify(data));

  function kick(key) {
    const p = peers.get(key);
    if (p) clearTimeout(p.timer);
    peers.delete(key);
    drop(key);
  }

  // Rotas da API: [método, padrão, função(match, body)].
  const routes = [
    ['GET', /^\/api\/hello$/, () => api.hello()],
    ['POST', /^\/api\/ui$/, (_m, b) => api.ui(b)],
    ['POST', /^\/api\/push$/, (_m, b) => api.pushInfo(String(b.endpoint || ''))],
    ['POST', /^\/api\/push\/subscribe$/, (_m, b) => api.pushSubscribe(b.subscription)],
    ['POST', /^\/api\/push\/unsubscribe$/, (_m, b) => api.pushUnsubscribe(String(b.endpoint || ''))],
    ['POST', /^\/api\/push\/test$/, (_m, b) => api.pushTest(String(b.endpoint || ''))],
    ['GET', /^\/api\/state$/, () => api.state()],
    ['GET', /^\/api\/form$/, () => api.form()],
    ['POST', /^\/api\/agents$/, (_m, b) => api.create(b)],
    ['GET', /^\/api\/agents\/([\w-]+)$/, (m) => api.agent(m[1])],
    ['GET', /^\/api\/agents\/([\w-]+)\/profile$/, (m) => api.profile(m[1])],
    ['POST', /^\/api\/agents\/([\w-]+)\/profile$/, (m, b) => api.update(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/choose$/, (m, b) => api.choose(m[1], Number(b.option))],
    ['POST', /^\/api\/agents\/([\w-]+)\/keys$/, (m, b) => api.keys(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/message$/, (m, b) => api.message(m[1], String(b.text || ''))],
    ['POST', /^\/api\/agents\/([\w-]+)\/upload$/, (m, b) => api.upload(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/start$/, (m, b) => api.start(m[1], !!b.resume)],
    ['POST', /^\/api\/agents\/([\w-]+)\/stop$/, (m) => api.stop(m[1])],
    ['GET', /^\/api\/boards$/, () => api.boards()],
    ['POST', /^\/api\/notes\/get$/, (_m, b) => api.notes(String(b.cwd || ''))],
    ['POST', /^\/api\/notes$/, (_m, b) => api.setNote(String(b.cwd || ''), String(b.id || ''), String(b.text ?? ''))],
    ['POST', /^\/api\/boards\/start$/, (_m, b) => api.startCard(String(b.cwd || ''), String(b.id || ''))],
    ['POST', /^\/api\/boards\/card$/, (_m, b) => api.card(String(b.cwd || ''), String(b.id || ''))],
    ['POST', /^\/api\/boards\/add$/, (_m, b) => api.addCard(String(b.cwd || ''), { title: b.title, details: b.details, column: String(b.column || 'todo'), start: !!b.start })],
    ['POST', /^\/api\/boards\/edit$/, (_m, b) => api.editCard(String(b.cwd || ''), String(b.id || ''), { title: b.title, details: b.details })],
    ['POST', /^\/api\/boards\/move$/, (_m, b) => api.moveCard(String(b.cwd || ''), String(b.id || ''), String(b.column || ''))],
    ['POST', /^\/api\/boards\/delete$/, (_m, b) => api.deleteCard(String(b.cwd || ''), String(b.id || ''))],
    ['POST', /^\/api\/artifacts$/, (_m, b) => api.artifacts(String(b.cwd || ''))],
    ['POST', /^\/api\/artifacts\/html$/, (_m, b) => api.artifactHtml(String(b.key || ''))],
    ['POST', /^\/api\/artifacts\/create$/, (_m, b) => api.createArtifact({ agentId: b.agentId, kind: String(b.kind || ''), text: b.text })],
  ];

  async function dispatch(method, pathname, body) {
    let wrongMethod = false; // o mesmo caminho pode ter GET e POST
    for (const [verb, pattern, run] of routes) {
      const m = String(pathname).match(pattern);
      if (!m) continue;
      if (method !== verb) {
        wrongMethod = true;
        continue;
      }
      try {
        const result = await run(m, body && typeof body === 'object' ? body : {});
        if (result === null || result === undefined) return { status: 404, data: { error: 'notFound' } };
        return { status: result.error ? 400 : 200, data: result };
      } catch (err) {
        console.warn('[celular] falha na API', pathname, err.message);
        return { status: 500, data: { error: 'failed' } };
      }
    }
    if (wrongMethod) return { status: 405, data: { error: 'failed' } };
    return { status: 404, data: { error: 'notFound' } };
  }

  // Um data channel abriu. fps: os fingerprints DTLS que a janela invisível leu dos SDPs.
  function connect(key, { phoneFp, macFp } = {}) {
    if (!token || !phoneFp || !macFp || peers.size >= MAX_PEERS) return drop(key);
    const nonce = crypto.randomBytes(18).toString('base64url');
    const timer = setTimeout(() => kick(key), AUTH_TIMEOUT_MS);
    peers.set(key, { authed: false, nonce, phoneFp: String(phoneFp), macFp: String(macFp), timer });
    out(key, { t: 'hi', nonce });
  }

  function message(key, text) {
    const p = peers.get(key);
    if (!p) return;
    if (typeof text !== 'string' || text.length > MAX_TEXT) return kick(key);
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return kick(key);
    }
    if (!m || typeof m !== 'object') return kick(key);

    if (!p.authed) {
      if (m.t !== 'auth' || typeof m.nonce !== 'string' || m.nonce.length < 16 || m.nonce.length > 64) return kick(key);
      const want = proof(token, 'phone', p.nonce, m.nonce, p.phoneFp, p.macFp);
      if (!sameText(want, m.proof || '')) {
        out(key, { t: 'denied' });
        clearTimeout(p.timer);
        p.timer = setTimeout(() => kick(key), 500); // dá tempo do aviso chegar
        p.denied = true;
        return;
      }
      clearTimeout(p.timer);
      p.authed = true;
      out(key, { t: 'ok', proof: proof(token, 'mac', p.nonce, m.nonce, p.phoneFp, p.macFp) });
      return;
    }

    if (m.t === 'req' && Number.isInteger(m.id)) {
      dispatch(String(m.method), String(m.path), m.body).then(({ status, data }) => {
        if (peers.get(key) === p) out(key, { t: 'res', id: m.id, status, data });
      });
    }
  }

  function disconnect(key) {
    const p = peers.get(key);
    if (p) clearTimeout(p.timer);
    peers.delete(key);
  }

  function disconnectAll() {
    for (const p of peers.values()) clearTimeout(p.timer);
    peers.clear();
  }

  // Troca o token: quem estava conectado perde o acesso na hora.
  function setToken(next) {
    token = next;
    for (const [key, p] of [...peers]) {
      if (p.authed) out(key, { t: 'denied' });
      kick(key);
    }
  }

  function broadcast(event, data) {
    for (const [key, p] of peers) if (p.authed) out(key, { t: 'event', event, data: data ?? null });
  }

  const clients = () => [...peers.values()].filter((p) => p.authed).length;

  return { connect, message, disconnect, disconnectAll, setToken, broadcast, clients, dispatch };
}

module.exports = { createRemote, newToken, newId, proof };
