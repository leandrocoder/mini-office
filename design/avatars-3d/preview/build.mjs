// Packs main.js, three.js and dist/kit.glb into one page that opens without a server.
// NODE_PATH=<folder with three 0.187> node design/avatars-3d/preview/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const here = new URL('.', import.meta.url);
const { outputFiles } = await build({
  entryPoints: [new URL('main.js', here).pathname], bundle: true, minify: true, write: false, format: 'iife',
  target: 'chrome120', loader: { '.glb': 'binary' }, nodePaths: process.env.NODE_PATH ? [process.env.NODE_PATH] : [],
});
const code = outputFiles[0].text.replaceAll('</script', '<\\/script');
const page = readFileSync(new URL('template.html', here), 'utf8').replace('/*APP*/', () => code);
writeFileSync(new URL('index.html', here), page);
console.log(`preview/index.html: ${Math.round(page.length / 1024)} KB`);
