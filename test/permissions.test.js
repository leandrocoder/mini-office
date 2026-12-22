const test = require('node:test');
const assert = require('node:assert');
const { createPermissions } = require('../src/permissions');

function fixture({ mic = 'granted', trusted = false, disk = false, isMac = true } = {}) {
  const calls = [];
  const permissions = createPermissions({
    isMac,
    probe: () => disk,
    openUrl: async (url) => calls.push(url.split('?')[1]),
    prefs: {
      isTrustedAccessibilityClient: (ask) => (assert.equal(ask, false), trusted),
      getMediaAccessStatus: () => mic,
      askForMediaAccess: async (kind) => calls.push(`ask ${kind}`),
    },
  });
  return { permissions, calls };
}

test('lists what is on and what is missing', () => {
  assert.deepEqual(fixture({ trusted: true }).permissions.list(), [
    { id: 'disk', granted: false },
    { id: 'accessibility', granted: true },
    { id: 'microphone', granted: true },
  ]);
  assert.equal(fixture({ mic: 'denied' }).permissions.list()[2].granted, false);
});

test('opens the right place, and asks for the microphone only the first time', async () => {
  const { permissions, calls } = fixture({ mic: 'denied' });
  for (const id of ['disk', 'accessibility', 'microphone']) assert.equal(await permissions.open(id), true);
  assert.deepEqual(calls, ['Privacy_AllFiles', 'Privacy_Accessibility', 'Privacy_Microphone']);
  const first = fixture({ mic: 'not-determined' });
  await first.permissions.open('microphone');
  assert.deepEqual(first.calls, ['ask microphone']);
});

test('refuses unknown ids and does nothing outside macOS', async () => {
  const { permissions, calls } = fixture();
  assert.equal(await permissions.open('toString'), false);
  const other = fixture({ isMac: false });
  assert.deepEqual(other.permissions.list(), []);
  assert.equal(await other.permissions.open('disk'), false);
  assert.deepEqual([...calls, ...other.calls], []);
});
