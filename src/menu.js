// Menu de opções na tela do terminal: o pedido de aprovação e as perguntas do Claude
// Code ("❯ 1. Yes / 2. ... / 4. No"), as do Codex ("› 1. Yes, proceed (y)") e os menus
// sem número, como o "confiar nesta pasta?" ("❯ No, exit / Yes, I trust this folder").
// A opção marcada tem o cursor (❯, › ou >) antes do texto.

const MARKED = /^(\s*)([❯›>])\s+(\S.*?)\s*$/;
const NUMBERED = /^\s*([❯›>])?\s*(\d{1,2})[.)]\s+(.+?)\s*$/;
// A dica de teclas embaixo do menu. Num menu sem número ela é obrigatória: sem ela,
// um pedido antigo na tela ("❯ texto" + uma linha de continuação) pareceria um menu.
const HINT = /(enter to (select|confirm|continue)|esc to (cancel|go back|exit)|to navigate|press enter)/i;
// Pergunta de múltipla escolha: "[ ] texto" ou "[✔] texto".
const CHECKBOX = /^\[([^\]])\]\s+(.*)$/;
// A opção de resposta livre, enquanto ninguém digitou nada nela.
const OTHER = /^type something\b/i;
const MAX_GAP = 1; // linhas em branco aceitas entre duas opções

const indentOf = (line) => line.search(/\S/);

// Coluna do texto, sem contar o cursor.
const textCol = (line) => {
  const m = line.match(MARKED);
  return m ? line.indexOf(m[3], m[1].length + 1) : indentOf(line);
};

// A pergunta: a última linha com texto acima da primeira opção (sem as bordas).
function questionAbove(lines, start) {
  for (let i = start - 1; i >= 0 && start - i < 6; i--) {
    const text = lines[i].replace(/[│╌─]+/g, '').trim();
    if (text) return text;
  }
  return '';
}

function hintBelow(lines, last) {
  for (let i = last + 1; i < lines.length && i - last <= 3; i++) if (HINT.test(lines[i])) return true;
  return false;
}

// Opções numeradas em sequência a partir de 1; linhas mais recuadas logo depois de
// uma opção são a continuação do texto dela. Na múltipla escolha, a linha sem número que
// começa na coluna das caixinhas é o botão que envia ("Submit", ou "Next" quando há mais
// perguntas): entra como opção, na posição dela, porque as setas também param ali.
function numbered(lines, end) {
  let start = end;
  for (let i = end; i >= 0 && end - i < 40; i--) {
    const m = lines[i].match(NUMBERED);
    if (m && m[2] === '1') {
      start = i;
      break;
    }
  }
  const options = [];
  let selected = null;
  let gap = 0;
  let indent = 0;
  let boxCol = -1; // coluna das caixinhas (-1: não é múltipla escolha)
  let submit = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(NUMBERED);
    if (m && !submit && Number(m[2]) === options.length + 1) {
      const box = m[3].match(CHECKBOX);
      const option = { n: options.length + 1, label: box ? box[2] : m[3] };
      if (box) {
        option.checked = !!box[1].trim();
        boxCol = line.indexOf('[');
      }
      if (OTHER.test(option.label)) option.other = true;
      options.push(option);
      if (m[1]) selected = options.length;
      indent = line.search(/\d/);
      gap = 0;
    } else if (!line.trim()) {
      if (++gap > MAX_GAP) break;
    } else if (boxCol > 0 && !gap && !submit && textCol(line) === boxCol) {
      options.push({ n: options.length + 1, label: line.slice(boxCol).trim(), submit: true });
      if (MARKED.test(line)) selected = options.length;
      submit = true;
    } else if (options.length && !gap && !submit && !HINT.test(line) && indentOf(line) > indent) {
      // O Claude quebra caminhos longos no "-": a continuação volta colada.
      const last = options[options.length - 1];
      last.label += (last.label.endsWith('-') ? '' : ' ') + line.trim();
    } else {
      break;
    }
  }
  if (options.length < 2 || !selected) return null;
  return { question: questionAbove(lines, start), options, selected };
}

// Opções sem número: linhas vizinhas com o texto começando na mesma coluna da marcada.
function unnumbered(lines, end, col) {
  const isOption = (i) => {
    const line = lines[i];
    if (!line?.trim()) return false;
    if (indentOf(line) === col) return true;
    const m = line.match(MARKED);
    return !!m && line.indexOf(m[3]) === col;
  };
  const walk = (from, step) => {
    const found = [];
    let gap = 0;
    for (let i = from; i >= 0 && i < lines.length; i += step) {
      if (isOption(i)) {
        found.push(i);
        gap = 0;
      } else if (!lines[i].trim() && ++gap <= MAX_GAP) {
        continue;
      } else {
        break;
      }
    }
    return found;
  };
  const rows = [...walk(end - 1, -1).reverse(), end, ...walk(end + 1, 1)];
  if (rows.length < 2 || !hintBelow(lines, rows[rows.length - 1])) return null;
  const options = rows.map((i, k) => ({ n: k + 1, label: lines[i].slice(col).trim() }));
  return { question: questionAbove(lines, rows[0]), options, selected: rows.indexOf(end) + 1 };
}

// lines: as linhas da tela, de cima para baixo. Usa o último cursor da tela (o menu
// mais perto do fim). Devolve { question, options: [{ n, label }], selected } ou null.
// Uma opção também pode ter: checked (true/false, na múltipla escolha), submit (o botão que
// envia as marcadas) e other (a resposta livre: escolher é digitar nela).
function parseMenu(lines) {
  for (let end = lines.length - 1; end >= 0; end--) {
    const m = lines[end].match(MARKED);
    if (!m) continue;
    if (NUMBERED.test(lines[end])) return numbered(lines, end);
    // O cursor no "Submit" de uma múltipla escolha.
    const checklist = numbered(lines, end);
    if (checklist?.options[checklist.selected - 1].submit) return checklist;
    return unnumbered(lines, end, lines[end].indexOf(m[3]));
  }
  return null;
}

// Teclas para sair da opção marcada e chegar na opção n (setas, sem o Enter).
function keysTo(menu, n) {
  const diff = n - menu.selected;
  return (diff > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(diff));
}

module.exports = { parseMenu, keysTo };
