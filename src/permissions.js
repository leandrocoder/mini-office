// The macOS permissions Mini Office can use, for Settings → Permissions: what is on, what is
// missing, and opening the right place in System Settings. macOS has no permission for everything
// at once, and only the person can turn these on. Other systems have none of them.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PANE = 'x-apple.systempreferences:com.apple.preference.security?';
const PANES = { disk: 'Privacy_AllFiles', accessibility: 'Privacy_Accessibility', microphone: 'Privacy_Microphone' };

// macOS doesn't tell who has Full Disk Access: this file only opens with it. Nothing is read from it.
const PROBE = path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db');

function canOpen(file) {
  try {
    fs.closeSync(fs.openSync(file, 'r'));
    return true;
  } catch {
    return false;
  }
}

// prefs: Electron's systemPreferences; openUrl(url).
function createPermissions({ prefs, openUrl, isMac = process.platform === 'darwin', probe = () => canOpen(PROBE) }) {
  // [{ id, granted }] in the order of the screen; empty outside macOS.
  function list() {
    if (!isMac) return [];
    return [
      { id: 'disk', granted: !!probe() },
      { id: 'accessibility', granted: !!prefs.isTrustedAccessibilityClient(false) },
      { id: 'microphone', granted: prefs.getMediaAccessStatus('microphone') === 'granted' },
    ];
  }

  // The first time, macOS can ask for the microphone in a window of its own. After that, and for the
  // others, it is in System Settings.
  async function open(id) {
    if (!isMac || !Object.hasOwn(PANES, id)) return false;
    if (id === 'microphone' && prefs.getMediaAccessStatus('microphone') === 'not-determined') {
      await prefs.askForMediaAccess('microphone');
      return true;
    }
    await openUrl(PANE + PANES[id]);
    return true;
  }

  return { list, open };
}

module.exports = { createPermissions };
