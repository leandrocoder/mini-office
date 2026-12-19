const test = require('node:test');
const assert = require('node:assert');
const { createIdle } = require('../src/idle');

const HOUR = 60 * 60 * 1000;

test('an agent is over the limit only after that long without an action', () => {
  let now = 1000;
  const idle = createIdle(() => now);
  idle.touch('a');
  now += 4 * HOUR - 1;
  assert.equal(idle.over('a', 4), false);
  now += 1;
  assert.equal(idle.over('a', 4), true);
  assert.equal(idle.over('a', 5), false); // the limit can change at any time
  idle.touch('a');
  assert.equal(idle.over('a', 4), false);
});

test('an agent never seen, or back after leaving, counts from now', () => {
  let now = 1000;
  const idle = createIdle(() => now);
  assert.equal(idle.over('a', 1), false);
  now += HOUR;
  assert.equal(idle.over('a', 1), true);
  idle.gone('a');
  assert.equal(idle.over('a', 1), false);
});
