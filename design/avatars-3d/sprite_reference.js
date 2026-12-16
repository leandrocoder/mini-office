// Draws the app's own 2D sprite of one or more avatars (front, left, back, right) into a PNG, to model from.
// node sprite_reference.js <out.png> <look.json> [more look.json...]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const bundle = path.join(__dirname, '../../src/renderer/vendor/habblaud-avatar.js');
let src = fs.readFileSync(bundle, 'utf8');
const end = src.lastIndexOf('return __toCommonJS(entry_exports)');
if (end < 0) throw new Error('habblaud-avatar.js changed: cannot find its exports');
src = `${src.slice(0, end)}globalThis.renderSprite = renderCharacter;${src.slice(end)}`;
(0, eval)(src);

const [out, ...looks] = process.argv.slice(2);
if (!looks.length) throw new Error('usage: node sprite_reference.js <out.png> <look.json>...');
const K = 12, W = 24, H = 34, BG = [120, 130, 140];
const rows = [];
for (const file of looks) {
  const appearance = { lanyard: null, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  const views = ['down', 'left', 'up', 'right'].map((dir) => globalThis.renderSprite({ appearance, dir, pose: 'stand', frame: 0 }).buf);
  for (let y = 0; y < H; y++) {
    const line = [0];
    for (const b of views) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const c = b.data[i + 3] > 127 ? [b.data[i], b.data[i + 1], b.data[i + 2]] : BG;
      for (let k = 0; k < K; k++) line.push(...c);
    }
    for (let k = 0; k < K; k++) rows.push(Buffer.from(line));
  }
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
};
const head = Buffer.alloc(13);
head.writeUInt32BE(W * 4 * K, 0);
head.writeUInt32BE(H * K * looks.length, 4);
head.set([8, 2], 8);
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]));
