// Execuções acompanhadas: um pedido que o app entregou a um agente (card do quadro ou
// send_task de um colega), do momento em que ele começa até o Stop. Servem para o card
// mudar de estado sozinho e para devolver a resposta a quem passou a tarefa.
//
// O pedido entregue pode esperar na fila do Claude (o agente estava no meio de outro
// pedido), então a execução só começa quando chega o UserPromptSubmit com o texto dela.
const fs = require('fs');

const MATCH_LEN = 60; // trecho do começo do pedido usado para reconhecê-lo
const REPLY_MAX = 4000;
const TAIL_BYTES = 512 * 1024;

const norm = (text) => String(text || '').replace(/\s+/g, ' ').trim();

function createRuns() {
  const byAgent = new Map(); // agentId -> [run], na ordem de entrega

  // run: { id, message, cardId?, cwd?, replyTo?, task? }. Devolve a execução registrada.
  function add(agentId, run) {
    const entry = { ...run, match: norm(run.message).slice(0, MATCH_LEN), state: 'queued', at: Date.now() };
    byAgent.set(agentId, [...(byAgent.get(agentId) || []), entry]);
    return entry;
  }

  const active = (agentId) => (byAgent.get(agentId) || []).find((r) => r.state !== 'queued') || null;

  // Um pedido entrou: começa a execução cuja mensagem é a dele.
  function prompt(agentId, text) {
    const list = byAgent.get(agentId) || [];
    const got = norm(text);
    const run = list.find((r) => r.state === 'queued' && got.includes(r.match));
    if (!run) return null;
    run.state = 'running';
    run.startedAt = Date.now();
    return run;
  }

  // O agente parou para esperar você (aprovação ou pergunta) ou voltou a trabalhar.
  function waiting(agentId, on) {
    const run = active(agentId);
    if (!run) return null;
    const next = on ? 'waiting' : 'running';
    if (run.state === next) return null;
    run.state = next;
    return run;
  }

  // O agente terminou o pedido: a execução que estava em andamento acaba.
  function stop(agentId) {
    const list = byAgent.get(agentId) || [];
    const run = active(agentId);
    if (!run) return null;
    byAgent.set(agentId, list.filter((r) => r !== run));
    run.state = 'done';
    return run;
  }

  // A sessão acabou: tudo que era deste agente para (os da fila nem começaram).
  function drop(agentId) {
    const list = byAgent.get(agentId) || [];
    byAgent.delete(agentId);
    return list;
  }

  // A entrega falhou: tira só esta execução.
  function remove(agentId, run) {
    byAgent.set(agentId, (byAgent.get(agentId) || []).filter((r) => r !== run));
  }

  return { add, prompt, waiting, stop, drop, remove, active, list: (agentId) => byAgent.get(agentId) || [] };
}

// Texto de uma linha do histórico, se for uma resposta do agente.
// Claude: { type: 'assistant', message: { content: [{ type: 'text', text }] } }.
// Codex: { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }.
function assistantText(entry) {
  if (entry?.type === 'assistant' && Array.isArray(entry.message?.content)) {
    if (entry.isSidechain) return ''; // subagente
    return entry.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  }
  const p = entry?.payload;
  if (entry?.type === 'response_item' && p?.type === 'message' && p.role === 'assistant' && Array.isArray(p.content)) {
    return p.content.filter((b) => b.type === 'output_text').map((b) => b.text).join('\n').trim();
  }
  return '';
}

// A última resposta com texto no histórico da sessão (lê só o fim do arquivo).
function lastAssistantText(file) {
  let text;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // a primeira linha do trecho pode vir cortada
    }
    const found = assistantText(entry);
    if (found) return found;
  }
  return '';
}

const clip = (text, max = REPLY_MAX) => {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

module.exports = { createRuns, lastAssistantText, assistantText, clip, MATCH_LEN };
