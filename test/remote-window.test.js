const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pack, unpack } = require('../src/wire');
const { createRemoteWindows, createFiles, listFolder, makeFolder } = require('../src/remote-window');
const pages = require('../src/pages');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-remote-'));
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('the wire keeps bytes, dates and arguments left out', () => {
  const back = unpack(pack({ a: [1, undefined, null], b: Buffer.from([1, 2, 255]), c: new Uint8Array([7]).buffer, d: new Date(5), e: undefined }));
  assert.deepEqual([...back.a], [1, undefined, null]);
  assert.deepEqual([...back.b], [1, 2, 255]);
  assert.deepEqual([...back.c], [7]);
  assert.equal(back.d.getTime(), 5);
  assert.equal('e' in back, false);
});

function setup(opts = {}) {
  const sent = [];
  const log = [];
  const attached = new Set(['a1']);
  const handlers = new Map([
    ['sum', (_e, a, b) => (log.push('sum'), a + b)],
    ['slow', () => wait(30).then(() => 'late')],
    ['boom', () => { throw new Error('no'); }],
    ['dialog:pickFolder', () => log.push('dialog')],
    ['ext:invoke', () => 'ran'],
  ]);
  const listeners = new Map([['note', (e, x) => log.push([e.sender.id, x])]]);
  const windows = createRemoteWindows({
    handlers,
    listeners,
    open: (w) => (w.attachedTo = () => [...attached]),
    reset: () => log.push('reset'),
    away: (_w, gone) => log.push(gone ? 'away' : 'back'),
    close: () => log.push('closed'),
    isAttached: (id) => attached.has(id),
    boot: () => ({ ok: 1 }),
    readFile: () => null,
    refuses: (_w, channel, args) => channel === 'ext:invoke' && args[0] === 'remote',
    log: () => {},
    ...opts,
  });
  const link = (to = sent) => ({ send: (text, bulk) => to.push({ ...unpack(text), bulk: !!bulk }) });
  const w = windows.create(link());
  const say = (i, c, ...a) => w.message(pack({ i, c, a, u: i }));
  const reply = (i) => sent.find((m) => m.r === i);
  return { w, say, reply, sent, log, link };
}

test('a call runs, answers, and says why it failed', async () => {
  const { w, say, reply, log } = setup();
  say(1, 'sum', 2, 3);
  say(2, 'boom');
  say(3, 'nothing');
  say(4, 'note', 'hey');
  await wait();
  assert.equal(reply(1).v, 5);
  assert.equal(reply(2).x, 'no');
  assert.match(reply(3).x, /No handler/);
  assert.deepEqual(log.at(-1), [w.id, 'hey']);
});

test('what opens on the computer, and who gets in, are not for a browser', async () => {
  const { say, reply, log } = setup();
  say(1, 'dialog:pickFolder');
  say(2, 'ext:invoke', 'remote', 'answerBrowser');
  say(3, 'ext:invoke', 'notes', 'list');
  await wait();
  assert.match(reply(1).x, /not available/);
  assert.match(reply(2).x, /not available/);
  assert.equal(reply(3).v, 'ran');
  assert.equal(log.includes('dialog'), false);
});

test('the same call again does not run twice', async () => {
  const { say, sent, log } = setup();
  say(1, 'sum', 1, 1);
  await wait();
  say(1, 'sum', 1, 1);
  await wait();
  assert.equal(log.filter((x) => x === 'sum').length, 1);
  assert.equal(sent.filter((m) => m.r === 1).length, 2);
});

test('events go together, and terminals only to who shows them', async () => {
  const { w, sent } = setup();
  w.entry.remote.event('pty:data', ['a1', 'x', 1]);
  w.entry.remote.event('pty:data', ['other', 'x', 1]);
  w.entry.remote.event('state:changed', []);
  await wait();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].l, [['pty:data', ['a1', 'x', 1]], ['state:changed', []]]);
});

test('an event comes before the answer of the call that caused it', async () => {
  const { w, say, sent } = setup();
  say(1, 'slow');
  w.entry.remote.event('early', []);
  await wait(50);
  assert.deepEqual(sent.map((m) => (m.e ? 'event' : 'answer')), ['event', 'answer']);
});

test('a connection that comes back gets what it missed and the terminals drawn again', async () => {
  const { w, sent, log, link } = setup();
  w.entry.remote.event('one', []);
  await wait();
  w.down();
  w.entry.remote.event('pty:data', ['a1', 'lost', 2]);
  w.entry.remote.event('two', []);
  await wait();
  assert.equal(sent.length, 1);
  const next = [];
  assert.equal(w.resume(link(next), 1), true);
  await wait();
  const names = next.flatMap((m) => m.l.map(([c]) => c));
  assert.deepEqual(names, ['two', 'agent:started']);
  assert.deepEqual(log, ['away', 'back']);
});

test('a slow connection skips the terminals and catches up with a snapshot', async () => {
  const { w, sent } = setup();
  w.pressure(true);
  for (let i = 0; i < 50; i++) w.entry.remote.event('pty:data', ['a1', 'x', i]);
  await wait();
  assert.equal(sent.length, 0);
  w.pressure(false);
  await wait();
  assert.deepEqual(sent[0].l, [['agent:started', ['a1']]]);
});

test('without coming back the window closes, and cannot be resumed', async () => {
  const { w, log, link } = setup({ graceMs: 20 });
  w.down();
  await wait(60);
  assert.equal(log.at(-1), 'closed');
  assert.equal(w.isClosed(), true);
  assert.equal(w.resume(link([]), 0), false);
});

test('only files of the interface are served, with the page made for a browser', () => {
  const root = path.join(__dirname, '..');
  const ext = tmp();
  fs.writeFileSync(path.join(ext, 'renderer.js'), 'x');
  const read = createFiles({ root, extFile: (id, rel) => (id === 'mine' ? path.join(ext, rel) : null) });
  const body = (f) => (f.gz ? zlib.gunzipSync(f.body) : f.body).toString();
  const page = body(read('app/src/renderer/index.html'));
  assert.match(page, /remote-shim\.js"><\/script>\s*<script src="__preload\.js/);
  assert.doesNotMatch(page, /mo-ext:|artifact:/);
  assert.match(body(read('app/src/renderer/__preload.js')), /RemoteShim\.require/);
  assert.equal(read('app/src/renderer/remote-shim.js').type, 'text/javascript; charset=utf-8');
  assert.ok(read('app/node_modules/@xterm/xterm/lib/xterm.js'));
  for (const bad of ['app/src/main.js', 'app/package.json', 'app/src/renderer/../main.js', 'app/src/renderer/../../package.json', '/etc/passwd', 'ext/other/renderer.js', 'app/src/renderer']) assert.equal(read(bad), null, bad);
  assert.equal(body(read('ext/mine/renderer.js')), 'x');
});

test('the folder picker lists folders and creates one', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'b'));
  fs.mkdirSync(path.join(dir, '.hidden'));
  fs.writeFileSync(path.join(dir, 'file'), '');
  assert.deepEqual((await makeFolder(dir, 'a 1')).path, path.join(dir, 'a 1'));
  const res = await listFolder(dir, os.homedir());
  assert.deepEqual(res.dirs, ['a 1', 'b']);
  assert.equal(res.parent, path.dirname(dir));
  assert.equal((await listFolder('', dir)).path, dir);
  assert.equal((await listFolder(path.join(dir, 'nope'), dir)).error, 'ENOENT');
  for (const bad of ['', '..', 'a/b']) assert.equal((await makeFolder(dir, bad)).error, 'badName');
  assert.equal((await makeFolder(dir, 'b')).error, 'EEXIST');
});

test('an artifact goes as one text, with the files next to it and nothing from outside', () => {
  const dir = tmp();
  const outside = path.join(tmp(), 'secret.js');
  fs.writeFileSync(outside, 'secret');
  fs.writeFileSync(path.join(dir, 'a.css'), 'body{background:url(i.png)}');
  fs.writeFileSync(path.join(dir, 'i.png'), 'png');
  fs.writeFileSync(path.join(dir, 'd.json'), '{"n":1}');
  const file = path.join(dir, 'p.html');
  fs.writeFileSync(file, `<!doctype html><link rel="stylesheet" href="a.css"><img src='i.png?v=1'><script src="https://cdn.example/x.js"></script><script src="../../../../../..${outside}"></script>`);
  const url = pages.allow(file);
  const { html } = pages.inline(url);
  assert.match(html, /^<!doctype html><script>/);
  const css = Buffer.from(html.match(/data:text\/css;base64,([^"]+)/)[1], 'base64').toString();
  assert.match(css, /url\("data:image\/png;base64,/);
  assert.match(html, /<img src="data:image\/png;base64,cG5n"/);
  assert.match(html, /src="https:\/\/cdn\.example\/x\.js"/);
  assert.equal(html.includes(Buffer.from('secret').toString('base64')), false);
  assert.equal(pages.fileNextTo(url, 'd.json').body.toString(), '{"n":1}');
  assert.equal(pages.fileNextTo(url, '../x').error, 'notFound');
  assert.equal(pages.inline(pages.toUrl(outside)).error, 'notFound');
});
