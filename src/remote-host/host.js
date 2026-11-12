/* global MoRtc */
// Janela invisível do acesso pelo celular: fica registrada no servidor de signaling com o
// id do Mac, aceita as conexões WebRTC dos celulares e repassa os textos do data channel
// para o processo principal, que autentica e responde (src/remote.js).
'use strict';

const bridge = window.remoteHost;
const MAX_PEERS = 12;

let sig = null;
let seq = 0;
const peers = new Map(); // key -> { src, cid, pc, framer, remoteSet, pending, opened }

function status(s) {
  bridge.status(s);
}

function drop(key, notify = true) {
  const p = peers.get(key);
  if (!p) return;
  peers.delete(key);
  try {
    p.pc.close();
  } catch {}
  if (notify && p.opened) bridge.close(key);
}

function dropAll() {
  for (const key of [...peers.keys()]) drop(key);
}

function apply(config) {
  sig?.close();
  sig = null;
  dropAll();
  if (!config) return status('off');
  status('connecting');
  const s = new MoRtc.SignalingClient(config.hostId, config.signalToken);
  s.onOpen = () => status('online');
  s.onDown = () => status('offline');
  s.onIdTaken = () => status('idTaken');
  s.onMessage = (m) => onSignal(s, m);
  sig = s;
  s.connect();
}

async function onSignal(s, m) {
  const cid = m.payload?.connectionId;
  if (m.type === 'OFFER' && cid && m.payload.sdp) {
    for (const [key, p] of [...peers]) if (p.src === m.src) drop(key);
    if (peers.size >= MAX_PEERS) return;
    const key = `p${++seq}`;
    const pc = new RTCPeerConnection({ iceServers: MoRtc.ICE_SERVERS });
    const peer = { src: m.src, cid, pc, framer: null, remoteSet: false, pending: [], opened: false };
    peers.set(key, peer);
    pc.onicecandidate = (e) => {
      if (e.candidate) s.send('CANDIDATE', m.src, MoRtc.candidatePayload(e.candidate, cid));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop(key);
    };
    pc.ondatachannel = (e) => {
      const ch = e.channel;
      if (ch.label !== MoRtc.CHANNEL || peer.framer) return ch.close();
      peer.framer = MoRtc.framer(ch, (text) => bridge.message(key, text));
      ch.onopen = () => {
        peer.opened = true;
        bridge.open(key, {
          phoneFp: MoRtc.fingerprint(pc.remoteDescription?.sdp),
          macFp: MoRtc.fingerprint(pc.localDescription?.sdp),
        });
      };
      ch.onclose = () => drop(key);
    };
    try {
      await pc.setRemoteDescription(m.payload.sdp);
      peer.remoteSet = true;
      for (const c of peer.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.localDescription) s.send('ANSWER', m.src, MoRtc.answerPayload(pc.localDescription.sdp, cid));
    } catch (err) {
      console.warn('[celular] handshake falhou', err);
      drop(key);
    }
  } else if (m.type === 'CANDIDATE' && cid && m.payload.candidate) {
    const peer = [...peers.values()].find((p) => p.cid === cid && p.src === m.src);
    if (!peer) return;
    if (peer.remoteSet) await peer.pc.addIceCandidate(m.payload.candidate).catch(() => {});
    else peer.pending.push(m.payload.candidate);
  } else if (m.type === 'LEAVE' || m.type === 'EXPIRE') {
    for (const [key, p] of [...peers]) if (p.src === m.src) drop(key);
  }
}

bridge.onConfig(apply);
bridge.onSend((key, text) => peers.get(key)?.framer?.send(text));
bridge.onDrop((key) => drop(key, false));
bridge.ready();
