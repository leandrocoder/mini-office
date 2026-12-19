// Since when each working agent has nothing going on, for the ones idle too long to leave the
// office by themselves (Settings > Agents). What counts as something going on is up to main.js.
const HOUR_MS = 60 * 60 * 1000;

function createIdle(now = Date.now) {
  const since = new Map(); // agentId -> time of the last action

  return {
    touch: (id) => since.set(id, now()),
    gone: (id) => since.delete(id),
    // An agent never seen before starts counting now.
    over(id, hours) {
      if (!since.has(id)) since.set(id, now());
      return now() - since.get(id) >= hours * HOUR_MS;
    },
  };
}

module.exports = { createIdle };
