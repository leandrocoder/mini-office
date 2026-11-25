// Tudo que o app grava fica em <userData>/data/, para a pessoa achar e ler os arquivos:
//
// <userData>/data/
//   settings.json               ajustes
//   app.json                    me, officeOrder, agentOrder
//   agents/<id>.json            um agente
//   offices/<hash>/office.json  nome, descrição e notas do escritório
//   offices/<hash>/board.json   cards do quadro (sem o texto longo)
//   task-details/<cardId>.md    texto longo de um card
//   ui.json                     painel: timeline, relógio de horas, larguras, aba aberta
//   usage.json                  consumo das contas
//   remote.json                 token do acesso pelo celular
//   artifacts/<agentId>/        páginas que os agentes geram
//   uploads/<agentId>/          arquivos mandados pelo celular
//   personas/<agentId>.md       persona da "Outra CLI"
//   worktrees/                  worktrees dos agentes
//   corrupt/                    arquivos que não deu para ler
//
// O resto de <userData> (Cache, Local Storage, GPUCache...) é do Electron.
//
// Antes os arquivos ficavam soltos em <userData> e os agentes/escritórios em <userData>/store/.
// prepareDataDir move tudo para data/ na primeira abertura. Rename na mesma pasta é atômico;
// se o app cair no meio, a próxima abertura continua de onde parou.
const fs = require('fs');
const path = require('path');

const DATA_DIR = 'data';
const OLD_STORE = 'store';
// Fora de store/. worktrees/ fica fora da lista: o git guarda o caminho de cada worktree, e
// mover quebraria o vínculo. As antigas continuam onde estão; as novas vão para data/.
const LOOSE = ['settings.json', 'usage.json', 'remote.json', 'agents.json', 'agents.json.v1.bak', 'task-details', 'artifacts', 'uploads', 'personas'];

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// Move src para dst. Se dst já existe: pastas se juntam; arquivo repetido fica nos dois,
// o antigo com sufixo, para nada se perder.
function move(src, dst) {
  if (!fs.existsSync(src)) return;
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    return;
  }
  if (isDir(src) && isDir(dst)) {
    for (const name of fs.readdirSync(src)) move(path.join(src, name), path.join(dst, name));
    try {
      fs.rmdirSync(src);
    } catch {
      // ficou algo que não deu para mover
    }
    return;
  }
  fs.renameSync(src, `${dst}.old-${stamp()}`);
}

function prepareDataDir(userData) {
  const dir = path.join(userData, DATA_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const oldStore = path.join(userData, OLD_STORE);
  if (isDir(oldStore)) {
    // app.json por último: é ele que diz que a pasta de dados já está ativa.
    const names = fs.readdirSync(oldStore).sort((a, b) => (a === 'app.json') - (b === 'app.json'));
    for (const name of names) move(path.join(oldStore, name), path.join(dir, name));
    try {
      fs.rmdirSync(oldStore);
    } catch {}
  }
  for (const name of LOOSE) move(path.join(userData, name), path.join(dir, name));
  return dir;
}

module.exports = { prepareDataDir, DATA_DIR };
