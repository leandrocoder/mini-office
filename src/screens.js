// Cópia invisível do terminal de cada agente, no processo principal. O xterm da janela
// mostra a saída, mas fica no renderer; esta cópia deixa o app ler a tela (o texto e o
// menu de opções aberto) para o acesso pelo celular. Recebe a mesma saída e o mesmo
// tamanho do PTY, então as linhas quebram no mesmo lugar.
const { Terminal } = require('@xterm/headless');
const { parseMenu } = require('./menu');

const SCROLLBACK = 2000;
const screens = new Map(); // agentId -> { term, version }

function open(id, cols, rows) {
  close(id);
  const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
  screens.set(id, { term, version: 0 });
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

module.exports = { open, write, resize, close, settled, text, viewport, menu, version };
