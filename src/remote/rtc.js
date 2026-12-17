// WebRTC between the phone and the computer, used by both ends: this phone page and the Remote
// extension's hidden window (remote/host/rtc.js in the mini-office-extensions repo, a copy that
// must stay the same). Both meet on the public PeerJS signaling server (0.peerjs.com): each opens
// a WebSocket with an id and the server passes OFFER / ANSWER / CANDIDATE between the ids. After
// that they talk straight over the data channel (encrypted with DTLS), or over the PeerJS TURN
// relay when the network doesnt allow it.
//
// It speaks the PeerJS protocol without the library. The server only passes messages in its
// client's format (the SDP in payload.sdp.sdp, type 'data', a connectionId) and closes the socket
// of whoever sends anything else.
'use strict';

(function () {
  const SIGNAL_SERVER = 'wss://0.peerjs.com/peerjs';
  const SIGNAL_KEY = 'peerjs';
  const HEARTBEAT_MS = 5000; // the server forgets whoever stays quiet for a minute

  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    {
      urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
      username: 'peerjs',
      credential: 'peerjsp',
    },
  ];

  const CHANNEL = 'mini-office';
  // Big messages (an agent's screen) go in pieces: not every browser takes messages over
  // 64 KB on the data channel.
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

  // The fingerprint of the DTLS certificate the SDP announces. Both ends check both
  // fingerprints when authenticating: if the signaling swapped an SDP to sit in the middle, the
  // fingerprints the phone and the computer see would not match.
  function fingerprint(sdp) {
    const m = String(sdp || '').match(/^a=fingerprint:(\S+) (\S+)/m);
    return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : '';
  }

  // An id on the signaling server. It reconnects by itself (same id and token, which the server
  // takes back), keeps what is sent while it is out and sends heartbeats.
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

    // Try again now (the phone came back from the background, for example).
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

  // Sends and gets whole texts over the data channel, cutting the big ones in pieces.
  // A piece is ["~", id, index, total, part]; anything else is the message as it came.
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
        if (parts.size > 8) parts.clear(); // lost pieces of a channel that went down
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

  // The same for the desktop mode's channel, where files and terminals share the way: what is sent
  // waits here in two lines and bulk (files, big answers) only goes while the other one is empty,
  // so typing stays quick in the middle of a download. onPressure(true) when the connection cant
  // keep up with what is urgent, and (false) when it can again.
  const DESKTOP_CHANNEL = 'mini-office-desktop';
  const WIDE_PARTS = 8000; // ~96 MB
  const HIGH_WATER = 64 * 1024; // in the browser's own buffer
  const BULK_WATER = 32 * 1024;
  const PRESSURE = 192 * 1024;

  function lanes(channel, onText, { onPressure = () => {}, maxParts = WIDE_PARTS } = {}) {
    const urgent = [];
    const bulk = [];
    const parts = new Map();
    let waiting = 0; // characters in the urgent line
    let pressed = false;
    let seq = 0;
    channel.bufferedAmountLowThreshold = BULK_WATER / 2;

    function pump() {
      if (channel.readyState !== 'open') return;
      while (urgent.length && channel.bufferedAmount < HIGH_WATER) {
        const piece = urgent.shift();
        waiting -= piece.length;
        channel.send(piece);
      }
      while (!urgent.length && bulk.length && channel.bufferedAmount < BULK_WATER) channel.send(bulk.shift());
      if (pressed ? waiting < PRESSURE / 8 : waiting > PRESSURE) onPressure((pressed = !pressed));
    }

    channel.addEventListener('bufferedamountlow', pump);
    channel.addEventListener('message', (e) => {
      const data = String(e.data);
      if (data[0] !== '~') return onText(data);
      const m = data.slice(0, 64).match(/^~(\d+) (\d+) (\d+) /);
      if (!m) return;
      const [id, i, n] = [m[1], Number(m[2]), Number(m[3])];
      if (n < 1 || n > maxParts || i >= n) return;
      let entry = parts.get(id);
      if (!entry) {
        if (parts.size >= 64) return; // nobody sends that many at once
        parts.set(id, (entry = { got: 0, list: new Array(n) }));
      }
      if (entry.list.length !== n || entry.list[i] !== undefined) return;
      entry.list[i] = data.slice(m[0].length);
      if (++entry.got === n) {
        parts.delete(id);
        onText(entry.list.join(''));
      }
    });

    return {
      send(text, isBulk = false) {
        if (channel.readyState !== 'open') return false;
        const n = Math.ceil(text.length / CHUNK) || 1;
        if (n > maxParts) return false;
        const line = isBulk ? bulk : urgent;
        const id = ++seq;
        for (let i = 0; i < n; i++) {
          const piece = n === 1 && text[0] !== '~' ? text : `~${id} ${i} ${n} ${text.slice(i * CHUNK, (i + 1) * CHUNK)}`;
          line.push(piece);
          if (!isBulk) waiting += piece.length;
        }
        pump();
        return true;
      },
    };
  }

  const api = { ICE_SERVERS, CHANNEL, randomId, offerPayload, answerPayload, candidatePayload, fingerprint, SignalingClient, framer, DESKTOP_CHANNEL, lanes };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.MoRtc = api;
})();
