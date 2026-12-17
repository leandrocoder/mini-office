// JSON that keeps what Electron's IPC keeps and plain JSON loses: bytes (Buffer, typed arrays) and
// the undefined of an argument left out. The browser side of it is in src/remote/desktop/loader.js.
const BIN = '\u0000b';
const UNDEF = '\u0000u';
const DATE = '\u0000d';

// Bytes ready to go: a Buffer inside an object would first turn into a list of numbers.
const bytes = (buf) => ({ [BIN]: buf.toString('base64') });

function pack(value) {
  return JSON.stringify(value, function (key, v) {
    const raw = this[key]; // before toJSON: a Buffer turns into a list of numbers
    if (ArrayBuffer.isView(raw)) return { [BIN]: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') };
    if (raw instanceof ArrayBuffer) return { [BIN]: Buffer.from(raw).toString('base64') };
    if (raw instanceof Date) return { [DATE]: raw.getTime() };
    if (raw === undefined && Array.isArray(this)) return { [UNDEF]: 1 };
    return v;
  });
}

function unpack(text) {
  return JSON.parse(text, (_key, v) => {
    if (v && typeof v === 'object') {
      if (typeof v[BIN] === 'string') return new Uint8Array(Buffer.from(v[BIN], 'base64'));
      if (typeof v[DATE] === 'number') return new Date(v[DATE]);
      if (v[UNDEF] === 1) return undefined;
    }
    return v;
  });
}

module.exports = { pack, unpack, bytes };
