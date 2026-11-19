// Repositório onde o agente está mexendo: a pasta do agente pode ser a de uma
// empresa, com vários repositórios dentro, então a pasta sozinha não diz em qual
// repo ele está. Aqui só tiramos o caminho de cada ferramenta; achar a raiz do
// repo (git) fica com quem chama.
const fs = require('fs');
const path = require('path');

// Ler e buscar não contam: o agente consulta outros repos sem trabalhar neles.
const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');

// Caminho que a ferramenta tocou, ou null. Relativo vira absoluto a partir de cwd.
function pathFromTool(tool, input = {}, cwd) {
  let target = null;
  if (WRITE_TOOLS.has(tool)) target = input.file_path || input.notebook_path;
  else if (tool === 'apply_patch' || tool === 'ApplyPatch') {
    target = (String(input.command || input.patch || '').match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m) || [])[1];
  } else if (tool === 'Bash' || tool === 'shell' || tool === 'exec_command') {
    // Só o "cd pasta" do começo do comando; o resto seria adivinhar.
    const cmd = String(input.command || input.cmd || '');
    target = (cmd.match(/^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/) || [])[1];
    if (target) target = unquote(target);
    else if (typeof input.workdir === 'string') target = input.workdir;
  }
  if (typeof target !== 'string' || !target.trim()) return null;
  target = target.trim().replace(/^~(?=\/|$)/, require('os').homedir());
  return path.resolve(cwd || '/', target);
}

// Arquivos que uma ferramenta de escrita vai mexer (absolutos), para as mudanças do agente.
// O Bash fica de fora: não dá para saber com certeza o que um comando muda.
function filesFromTool(tool, input = {}, cwd) {
  let targets = [];
  if (WRITE_TOOLS.has(tool)) targets = [input.file_path || input.notebook_path];
  else if (tool === 'apply_patch' || tool === 'ApplyPatch') {
    const patch = String(input.command || input.patch || input.input || '');
    targets = [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1]);
  }
  const home = require('os').homedir();
  return [
    ...new Set(
      targets
        .filter((x) => typeof x === 'string' && x.trim())
        .map((x) => path.resolve(cwd || '/', x.trim().replace(/^~(?=\/|$)/, home))),
    ),
  ];
}

// Pasta existente mais próxima: um arquivo novo pode estar numa pasta que ainda não existe.
function existingDir(p) {
  let dir = p;
  for (;;) {
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {}
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

module.exports = { pathFromTool, filesFromTool, existingDir };
