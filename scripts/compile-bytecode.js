// Compila arquivos JS do processo principal em bytecode V8 (.jsc) e troca cada um por um
// stub que carrega o .jsc. Roda com o Electron como Node (ELECTRON_RUN_AS_NODE=1), para o
// bytecode sair do mesmo V8 que vai executá-lo. Uso: chamado por scripts/package.js.
const fs = require('fs');
const path = require('path');
const v8 = require('v8');
const bytenode = require('bytenode');

v8.setFlagsFromString('--no-lazy'); // compila todas as funções agora, não só as de fora

(async () => {
  for (const file of process.argv.slice(2)) {
    const output = file.replace(/\.js$/, '.jsc');
    await bytenode.compileFile({ filename: file, output, compileAsModule: true });
    fs.writeFileSync(file, `require('bytenode');\nmodule.exports = require('./${path.basename(output)}');\n`);
  }
  console.log(`bytecode: ${process.argv.length - 2} arquivos (V8 ${process.versions.v8})`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
