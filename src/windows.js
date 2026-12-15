// The app's windows: what each one keeps for itself in data/ui.json, and which window an event
// that only one should answer goes to. The agents, the offices and the settings are the app's:
// every window shows the same ones. Electron free, so it can be tested (test/windows.test.js).

// Interface state (data/ui.json) each window has on its own. The rest is the app's. The last
// value of each also stays at the top level of the file: a new window starts from it.
const OWN_KEYS = new Set(['current-office', 'lastActive', 'ext-view', 'side-pane', 'sidebar-hidden', 'hub-width', 'hub-tab']);

const MIN_VISIBLE = 80; // px of the window that must be on a screen for it to open there

// The saved place of a window, or null when its screen is not there anymore.
function placeOf(bounds, displays) {
  if (!bounds || !['x', 'y', 'width', 'height'].every((k) => Number.isFinite(bounds[k]))) return null;
  const { x, y, width, height } = bounds;
  const seen = displays.some(({ workArea: a }) => {
    const w = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
    // The top bar has to be reachable, it is what moves the window.
    return w >= MIN_VISIBLE && y >= a.y - 10 && y <= a.y + a.height - MIN_VISIBLE;
  });
  return seen ? { x, y, width, height } : null;
}

// The windows saved in ui.json: [{ bounds, maximized, ui }].
function savedWindows(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((w) => w && typeof w === 'object')
    .slice(0, 20)
    .map((w) => ({
      bounds: w.bounds || null,
      maximized: !!w.maximized,
      ui: Object.fromEntries(Object.entries(w.ui && typeof w.ui === 'object' ? w.ui : {}).filter(([k]) => OWN_KEYS.has(k))),
    }));
}

// What a terminal answers by itself to a program's question (device attributes, cursor position,
// modes, colors...). Every window with the agent's terminal answers; only one may reach the agent.
// eslint-disable-next-line no-control-regex
const REPLY = /^(?:\x1b\[[?>]?[\d;]*[cnR]|\x1b\[\??[\d;]+\$y|\x1bP[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/;
const isTerminalReply = (data) => REPLY.test(data);

// Conversations open when the app last closed, handed to the windows that come back. Each
// conversation goes to one window only. mode is settings.restoreSessions.
function createRestore(ids) {
  let left = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))];
  return {
    claim({ mode, active, office, officeOf }) {
      const mine = left.filter((id) => (mode === 'active' ? id === active : mode === 'office' ? officeOf(id) === office : true));
      left = left.filter((id) => !mine.includes(id));
      return mine;
    },
  };
}

module.exports = { OWN_KEYS, placeOf, savedWindows, isTerminalReply, createRestore };
