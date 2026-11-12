const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listMemory, parseFrontmatter, parseIndex, memoryDir } = require('../src/memory');

const CWD = '/work/my.project';

function profile(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-office-memory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (files) {
    const dir = memoryDir(root, CWD);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  }
  return root;
}

const memo = (name, type, body = 'body') =>
  `---\nname: ${name}\ndescription: "about \\"${name}\\""\nmetadata:\n  type: ${type}\n---\n\n${body}\n`;

test('memoryDir troca o que não é letra ou número por hífen', () => {
  assert.equal(memoryDir('/h/.claude', CWD), '/h/.claude/projects/-work-my-project/memory');
});

test('parseFrontmatter lê chaves de topo, um nível aninhado e aspas', () => {
  const { meta, body } = parseFrontmatter(memo('a', 'feedback', 'text'));
  assert.deepEqual(meta, { name: 'a', description: 'about "a"', metadata: { type: 'feedback' } });
  assert.equal(body, '\ntext\n');
  assert.deepEqual(parseFrontmatter('no front').meta, {});
});

test('parseIndex segue a ordem dos links e ignora repetidos', () => {
  const text = '- [B](b.md) — x\n- [A](a.md)\n- [B again](b.md)\n- [Self](MEMORY.md)';
  assert.deepEqual(parseIndex(text), [
    { file: 'b.md', title: 'B' },
    { file: 'a.md', title: 'A' },
  ]);
});

test('listMemory: índice primeiro, ordem do índice, faltando e fora do índice', (t) => {
  const root = profile(t, {
    'MEMORY.md': '- [B](b.md)\n- [Gone](gone.md)\n- [A](a.md)\n',
    'a.md': memo('a', 'user'),
    'b.md': memo('b', 'project'),
    'c.md': memo('c', 'reference'),
    'notes.txt': 'ignored',
  });
  const { profiles } = listMemory(CWD, [root]);
  assert.equal(profiles.length, 1);
  const entries = profiles[0].entries;
  assert.deepEqual(
    entries.map((e) => [e.file, e.type, !!e.missing, !!e.unlisted]),
    [
      ['MEMORY.md', 'index', false, false],
      ['b.md', 'project', false, false],
      ['gone.md', '', true, false],
      ['a.md', 'user', false, false],
      ['c.md', 'reference', false, true],
    ],
  );
  assert.equal(entries[1].description, 'about "b"');
  assert.match(entries[1].content, /^---\nname: b/);
});

test('listMemory: sem pasta ou vazia não é erro, e devolve onde ficaria', (t) => {
  const none = profile(t);
  const empty = profile(t, {});
  const result = listMemory(CWD, [none, empty]);
  assert.deepEqual(result.profiles, []);
  assert.deepEqual(result.dirs, [memoryDir(none, CWD), memoryDir(empty, CWD)]);
});

test('listMemory junta os perfis que têm memória', (t) => {
  const a = profile(t, { 'x.md': memo('x', 'user') });
  const b = profile(t, { 'y.md': memo('y', 'feedback') });
  const { profiles } = listMemory(CWD, [a, b]);
  assert.deepEqual(
    profiles.map((p) => [p.profile, p.entries.map((e) => e.name)]),
    [
      [path.basename(a), ['x']],
      [path.basename(b), ['y']],
    ],
  );
});
