// Tarefas em background de cada agente (comandos com run_in_background,
// subagentes assíncronos e Monitor). Nenhum hook avisa quando elas terminam,
// então o app lê o histórico .jsonl da sessão:
// - abre: o resultado da ferramenta traz o id (backgroundTaskId, agentId do
//   async_launched ou taskId do Monitor);
// - fecha: chega um <task-notification> com <status> final para o id, ou o
//   Claude chama TaskStop/KillShell para ele.
// Parar pela interface do Claude Code não deixa registro no histórico, então há
// mais duas checagens:
// - comandos e Monitor escrevem a saída em tasks/<id>.output, e o processo da
//   tarefa mantém esse arquivo aberto enquanto roda. Se ninguém mais estiver com
//   ele aberto (lsof), a tarefa acabou;
// - subagentes rodam dentro do processo do Claude; para eles vale o hook
//   SubagentStop (close).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { t } = require('./i18n');

const MAX_FIRST_READ = 8 * 1024 * 1024; // na 1ª leitura, só os últimos 8 MB

// Logo depois de abrir, o arquivo de saída pode ainda não estar com o processo: espera um pouco.
const GRACE_MS = 5000;

// agentId -> { file, offset, rest, taskDir, tools: Map(toolUseId -> {name, input}),
//              open: Map(taskId -> { label, outputFile, since }) }
const state = new Map();

function blankState(file) {
  return { file, offset: 0, rest: '', taskDir: null, tools: new Map(), open: new Map() };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

function short(s, max = 60) {
  const line = String(s || '').split('\n').find((l) => l.trim()) || '';
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}

// "Output is being written to: /private/tmp/.../tasks/<id>.output" no texto do resultado.
function outputFileOf(block) {
  const text = typeof block?.content === 'string' ? block.content : textOf(block?.content);
  return text.match(/Output is being written to: (\S+?\.output)\b/)?.[1] || null;
}

function openTask(st, id, label, outputFile) {
  if (outputFile) st.taskDir = path.dirname(outputFile);
  // Monitor não diz onde escreve; tenta a pasta de tarefas já conhecida da sessão.
  if (!outputFile && st.taskDir) {
    const guess = path.join(st.taskDir, `${id}.output`);
    if (fs.existsSync(guess)) outputFile = guess;
  }
  st.open.set(id, { label, outputFile, since: Date.now() });
}

function onLine(st, line) {
  if (!line.includes('"tool_use"') && !line.includes('toolUseResult') && !line.includes('task-notification')) return;
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return;
  }
  const content = o.message?.content;

  if (o.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (b?.type === 'tool_use') st.tools.set(b.id, { name: b.name, input: b.input || {} });
    }
    return;
  }
  if (o.type !== 'user') return;

  // Fim de uma tarefa. Avisos sem <status> (eventos do Monitor) não fecham nada.
  const text = textOf(content).trimStart();
  if (text.startsWith('<task-notification>')) {
    const status = text.match(/<status>([^<]*)<\/status>/)?.[1]?.trim();
    if (status && status !== 'running') {
      for (const [, id] of text.matchAll(/<task-id>([^<]+)<\/task-id>/g)) st.open.delete(id.trim());
    }
    return;
  }

  const result = o.toolUseResult;
  if (!result || typeof result !== 'object' || !Array.isArray(content)) return;
  const block = content.find((b) => b?.type === 'tool_result');
  const useId = block?.tool_use_id;
  const tool = st.tools.get(useId);
  st.tools.delete(useId);
  const input = tool?.input || {};

  if (result.backgroundTaskId) {
    const label = `⚙️ ${short(input.description || input.command) || t('background.command')}`;
    openTask(st, result.backgroundTaskId, label, outputFileOf(block));
  } else if (result.status === 'async_launched' && result.agentId) {
    // O outputFile do subagente é o histórico dele, que ninguém mantém aberto: não serve para a checagem.
    openTask(st, result.agentId, `🤖 ${short(result.description || input.description) || t('background.subagent')}`, null);
  } else if (tool?.name === 'Monitor' && result.taskId) {
    const label = `👀 ${short(input.description || input.command) || t('background.monitor')}`;
    openTask(st, result.taskId, label, outputFileOf(block));
  } else if (tool && /^(TaskStop|KillShell)$/.test(tool.name)) {
    const id = result.task_id || input.task_id || input.shell_id;
    if (id) st.open.delete(id);
  }
}

// Lê o que entrou no arquivo desde a última vez. Devolve true se a lista mudou.
function scan(agentId, file) {
  let st = state.get(agentId);
  if (!file) {
    if (!st?.open.size) return false;
    st.open.clear();
    return true;
  }
  if (!st || st.file !== file) {
    st = blankState(file);
    state.set(agentId, st);
  }
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return false;
  }
  if (size < st.offset) {
    // Arquivo encolheu (reescrito): começa de novo.
    const fresh = blankState(file);
    state.set(agentId, fresh);
    st = fresh;
  }
  if (size === st.offset) return false;

  const before = [...st.open.keys()].join('\n');
  let start = st.offset;
  if (start === 0 && size > MAX_FIRST_READ) start = size - MAX_FIRST_READ;
  const fd = fs.openSync(file, 'r');
  let chunk;
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    chunk = buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  // Começou no meio do arquivo: descarta a linha cortada.
  if (start > st.offset) chunk = chunk.slice(chunk.indexOf('\n') + 1);
  st.offset = size;

  const lines = (st.rest + chunk).split('\n');
  st.rest = lines.pop(); // linha ainda incompleta
  for (const line of lines) if (line) onLine(st, line);
  return before !== [...st.open.keys()].join('\n');
}

// O agente acabou de abrir: lê o histórico até o fim e esquece o que estava
// aberto, porque as tarefas da sessão anterior morreram com ela.
function baseline(agentId, file) {
  state.delete(agentId);
  if (!file) return;
  scan(agentId, file);
  state.get(agentId)?.open.clear();
}

function list(agentId) {
  return [...(state.get(agentId)?.open.values() || [])].map((t) => t.label);
}

// Fecha uma tarefa pelo id (ex.: SubagentStop). Devolve true se ela estava aberta.
function close(agentId, taskId) {
  return !!taskId && !!state.get(agentId)?.open.delete(taskId);
}

function realpath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null; // o arquivo sumiu
  }
}

// Caminhos (reais) que algum processo mantém abertos, ou null se o lsof falhou.
function heldFiles(files) {
  return new Promise((resolve) => {
    execFile('/usr/sbin/lsof', ['-Fn', '--', ...files], { timeout: 5000 }, (err, stdout) => {
      // Código 1 só quer dizer que algum arquivo não está aberto; o stdout continua valendo.
      if (err && err.code !== 1) return resolve(null);
      const held = new Set();
      for (const line of String(stdout).split('\n')) if (line.startsWith('n')) held.add(line.slice(1));
      resolve(held);
    });
  });
}

// Fecha os comandos/Monitor cujo arquivo de saída ninguém mais mantém aberto.
// Devolve true se a lista mudou.
async function sweep(agentId) {
  const st = state.get(agentId);
  if (!st?.open.size) return false;
  const now = Date.now();
  const checks = [];
  for (const [id, t] of st.open) {
    if (t.outputFile && now - t.since > GRACE_MS) checks.push({ id, real: realpath(t.outputFile) });
  }
  if (!checks.length) return false;
  const existing = checks.filter((c) => c.real).map((c) => c.real);
  const held = existing.length ? await heldFiles(existing) : new Set();
  if (!held) return false;
  // O estado pode ter mudado enquanto o lsof rodava (reinício do agente).
  if (state.get(agentId) !== st) return false;
  let changed = false;
  for (const c of checks) {
    if (!c.real || !held.has(c.real)) changed = st.open.delete(c.id) || changed;
  }
  return changed;
}

// A sessão acabou: o que estava em background morreu junto.
function reset(agentId) {
  const had = !!state.get(agentId)?.open.size;
  state.delete(agentId);
  return had;
}

module.exports = { scan, baseline, list, close, sweep, reset };
