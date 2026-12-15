// Cópia invisível do terminal de cada agente, no processo principal. O xterm da janela
// mostra a saída, mas fica no renderer; esta cópia deixa o app ler a tela (o texto e o
// menu de opções aberto) para o acesso pelo celular. Recebe a mesma saída e o mesmo
// tamanho do PTY, então as linhas quebram no mesmo lugar.
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const { parseMenu } = require('./menu');

const SCROLLBACK = 2000;
const screens = new Map(); // agentId -> { term, version }

function open(id, cols, rows) {
  close(id);
  const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
  const serializer = new SerializeAddon();
  term.loadAddon(serializer);
  screens.set(id, { term, serializer, version: 0 });
}

function write(id, data) {
  const s = screens.get(id);
  if (!s) return;
  s.term.write(data);
  s.version++;
}

function resize(id, cols, rows) {
  const s = screens.get(id);
  if (s && cols > 0 && rows > 0) s.term.resize(cols, rows);
}

function close(id) {
  screens.get(id)?.term.dispose();
  screens.delete(id);
}

// O write do xterm é assíncrono: espera a saída que já chegou ser processada.
function settled(id) {
  const s = screens.get(id);
  return s ? new Promise((resolve) => s.term.write('', resolve)) : Promise.resolve();
}

// The whole terminal as text that draws it again, for a window that opens the agent while it is
// already working. version: the output in it (each write counts one); what comes after is not.
function snapshot(id) {
  const s = screens.get(id);
  if (!s) return Promise.resolve(null);
  const at = s.version;
  return new Promise((resolve) => {
    // The callback runs right after the output of before, ahead of any write that came later.
    s.term.write('', () => {
      if (screens.get(id) !== s) return resolve(null);
      resolve({ data: s.serializer.serialize(), version: at, cols: s.term.cols, rows: s.term.rows });
    });
  });
}

function lineText(buffer, i) {
  return buffer.getLine(i)?.translateToString(true) ?? '';
}

// As últimas `max` linhas (a tela e o que rolou para cima), sem as linhas vazias do fim.
// Linhas que o terminal quebrou por falta de espaço voltam a ser uma só.
function text(id, max = 300) {
  const s = screens.get(id);
  if (!s) return null;
  const buffer = s.term.buffer.active;
  const out = [];
  for (let i = Math.max(0, buffer.length - max); i < buffer.length; i++) {
    const line = buffer.getLine(i);
    const str = lineText(buffer, i);
    if (line?.isWrapped && out.length) out[out.length - 1] += str;
    else out.push(str);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { lines: out, cols: s.term.cols, version: s.version };
}

// Só a parte visível, que é onde fica o menu aberto (linhas quebradas pelo terminal juntas).
function viewport(id) {
  const s = screens.get(id);
  if (!s) return [];
  const buffer = s.term.buffer.active;
  const lines = [];
  for (let i = 0; i < s.term.rows; i++) {
    const str = lineText(buffer, buffer.viewportY + i);
    if (buffer.getLine(buffer.viewportY + i)?.isWrapped && lines.length) lines[lines.length - 1] += str;
    else lines.push(str);
  }
  return lines;
}

const menu = (id) => parseMenu(viewport(id));

const version = (id) => screens.get(id)?.version ?? 0;

module.exports = { open, write, resize, close, settled, snapshot, text, viewport, menu, version };
