// WebRTC entre o celular e o Mac, usado pelos dois lados: a página do celular e a janela
// invisível do Mini Office (src/remote-host). Os dois se encontram no servidor público de
// signaling do PeerJS (0.peerjs.com): cada um abre um WebSocket com um id e o servidor
// repassa OFFER / ANSWER / CANDIDATE entre os ids. Depois disso a conversa é direta pelo
// data channel (cifrado com DTLS), ou pelo relay TURN do PeerJS quando a rede não deixa.
//
// Falamos o protocolo do PeerJS sem a biblioteca. O servidor só repassa mensagens no
// formato do cliente dele (o SDP em payload.sdp.sdp, type 'data', um connectionId) e
// fecha o socket de quem manda outra coisa.
'use strict';

(function () {
  const SIGNAL_SERVER = 'wss://0.peerjs.com/peerjs';
  const SIGNAL_KEY = 'peerjs';
  const HEARTBEAT_MS = 5000; // o servidor esquece quem fica um minuto calado

  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    {
      urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
      username: 'peerjs',
      credential: 'peerjsp',
    },
  ];

  const CHANNEL = 'mini-office';
  // Mensagens grandes (a tela de um agente) vão em pedaços: nem todo navegador aceita
  // mensagens de mais de 64 KB no data channel.
  const CHUNK = 12000;
  const MAX_PARTS = 400;

  function randomId(length) {
    const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(length || 12));
    let s = '';
    for (const b of bytes) s += chars[b % chars.length];
    return s;
  }

  function offerPayload(sdp, connectionId) {
    return { sdp: { sdp, type: 'offer' }, type: 'data', connectionId, label: connectionId, reliable: true, serialization: 'raw' };
  }
  function answerPayload(sdp, connectionId) {
    return { sdp: { sdp, type: 'answer' }, type: 'data', connectionId };
  }
  function candidatePayload(candidate, connectionId) {
    return { candidate: candidate.toJSON(), type: 'data', connectionId };
  }

  // O fingerprint do certificado DTLS que o SDP anuncia. Os dois lados conferem os dois
  // fingerprints na autenticação: se o signaling trocasse um SDP para ficar no meio, os
  // fingerprints vistos pelo celular e pelo Mac não bateriam.
  function fingerprint(sdp) {
    const m = String(sdp || '').match(/^a=fingerprint:(\S+) (\S+)/m);
    return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : '';
  }

  // Um id no servidor de signaling. Reconecta sozinho (mesmo id e token, que o servidor
  // aceita de volta), guarda o que for mandado enquanto está fora e manda heartbeats.
  class SignalingClient {
    constructor(id, token) {
      this.id = id;
      this.token = token;
      this.onMessage = () => {};
      this.onOpen = () => {};
      this.onDown = () => {};
      this.onIdTaken = () => {};
      this.ws = null;
      this.open = false;
      this.closed = false;
      this.queue = [];
      this.heartbeat = 0;
      this.retry = 0;
      this.retryDelay = 1000;
    }

    get connected() {
      return this.open;
    }

    connect() {
      if (this.ws || this.closed) return;
      const url = `${SIGNAL_SERVER}?key=${SIGNAL_KEY}&id=${encodeURIComponent(this.id)}&token=${encodeURIComponent(this.token)}&version=1.5.4`;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch {
        this.scheduleRetry();
        return;
      }
      this.ws = ws;
      ws.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (m.type === 'OPEN') {
          this.open = true;
          this.retryDelay = 1000;
          for (const q of this.queue.splice(0)) ws.send(q);
          this.onOpen();
        } else if (m.type === 'ID-TAKEN') {
          this.onIdTaken();
        } else if (m.type && m.src) {
          this.onMessage(m);
        }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        const was = this.open;
        this.open = false;
        if (was) this.onDown();
        this.scheduleRetry();
      };
      ws.onerror = () => ws.close();
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => {
        if (this.open) ws.send('{"type":"HEARTBEAT"}');
      }, HEARTBEAT_MS);
    }

    // Tenta de novo agora (o celular voltou do fundo, por exemplo).
    nudge() {
      if (this.ws || this.closed) return;
      clearTimeout(this.retry);
      this.retryDelay = 1000;
      this.connect();
    }

    send(type, dst, payload) {
      const text = JSON.stringify({ type, payload, dst });
      if (this.open && this.ws) this.ws.send(text);
      else this.queue.push(text);
    }

    close() {
      this.closed = true;
      this.open = false;
      clearInterval(this.heartbeat);
      clearTimeout(this.retry);
      const ws = this.ws;
      this.ws = null;
      this.queue.length = 0;
      if (ws) {
        ws.onclose = null;
        try {
          ws.close();
        } catch {}
      }
    }

    scheduleRetry() {
      if (this.closed) return;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 10000);
    }
  }

  // Manda e recebe textos inteiros pelo data channel, cortando os grandes em pedaços.
  // Um pedaço é ["~", id, índice, total, trecho]; o resto é a mensagem como veio.
  function framer(channel, onText) {
    let seq = 0;
    const parts = new Map();
    channel.addEventListener('message', (e) => {
      const data = String(e.data);
      if (!data.startsWith('["~"')) return onText(data);
      let p;
      try {
        p = JSON.parse(data);
      } catch {
        return;
      }
      const [, id, i, n, s] = p;
      if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS || !Number.isInteger(i) || i < 0 || i >= n) return;
      let entry = parts.get(id);
      if (!entry) {
        if (parts.size > 8) parts.clear(); // pedaços perdidos de um canal que caiu
        entry = { got: 0, list: new Array(n) };
        parts.set(id, entry);
      }
      if (entry.list[i] === undefined) entry.got++;
      entry.list[i] = String(s);
      if (entry.got === n) {
        parts.delete(id);
        onText(entry.list.join(''));
      }
    });
    return {
      send(text) {
        if (channel.readyState !== 'open') return false;
        if (text.length <= CHUNK && !text.startsWith('["~"')) {
          channel.send(text);
          return true;
        }
        const n = Math.ceil(text.length / CHUNK);
        if (n > MAX_PARTS) return false;
        const id = ++seq;
        for (let i = 0; i < n; i++) channel.send(JSON.stringify(['~', id, i, n, text.slice(i * CHUNK, (i + 1) * CHUNK)]));
        return true;
      },
    };
  }

  const api = { ICE_SERVERS, CHANNEL, randomId, offerPayload, answerPayload, candidatePayload, fingerprint, SignalingClient, framer };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.MoRtc = api;
})();
