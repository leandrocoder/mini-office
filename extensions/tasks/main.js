// Tasks extension, main process part: a task board per office, and everything that makes cards
// move by themselves.
//
// - Cards: add, rename, details, move (drag), delete, start (hand it to the agent of its column).
// - Runs: a started card follows the agent (queued, running, waiting for you, done) through the
//   app's run events. A task one agent passes to another (send_task) shows as a card too.
// - Recurring cards (recurrence.js), GitHub triggers (triggers.js), Jira issues as cards
//   (jira.js), hand-offs ("then to Ana, then to me") and the automatic queue per office.
// - MCP tools for the agents: add_task, list_tasks, update_task, move_task, delete_task.
// - Search (the history search finds cards) and the phone (the board on the phone).
//
// Data lives in this extension's folder (board-store.js). The first run moves the boards, the
// office settings and the Jira connection the app kept before (ctx.legacy).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const recurrence = require('./recurrence');
const triggers = require('./triggers');
const jira = require('./jira');
const { openBoardStore, repairBoards, atomicWrite } = require('./board-store');

const CARD_TITLE_MAX = 300;
const CARD_DETAILS_MAX = 100000;
const HANDOFF_STEPS = 4;
const TICK_MS = 15000;
const TRIGGER_POLL_MS = 5 * 60 * 1000;
const JIRA_POLL_MS = 60 * 1000;
const REPLY_READ_DELAY_MS = 1500; // the Stop arrives before the history has the last answer
const BUSY_RUN = new Set(['queued', 'running', 'waiting']);

const cleanCardTitle = (title) => String(title || '').trim().slice(0, CARD_TITLE_MAX);
const cleanCardDetails = (text) => String(text || '').replace(/\r\n/g, '\n').slice(0, CARD_DETAILS_MAX).trimEnd();
const cleanTask = (text) => String(text || '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trim();
const clip = (text, max = 4000) => {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const jiraDeletable = (card) => !card.jira || !!card.jira.gone;

function activate(ctx) {
  const t = ctx.t;
  const store = openBoardStore(ctx.dataDir);
  const timers = [];
  const startingCards = new Set(); // ids of cards being handed to an agent (can take 45 s)
  const deliveringTo = new Set(); // agents getting a card right now

  // ---------- Data ----------

  // Office settings of the board: { [cwd]: { autoQueue?, jira? } }.
  let officeSettings = ctx.storage.get('offices') || {};
  const settingsOf = (cwd) => officeSettings[cwd] || {};
  function setOfficeSettings(cwd, patch) {
    const next = { ...settingsOf(cwd), ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === null || next[key] === false) delete next[key];
    if (Object.keys(next).length) officeSettings[cwd] = next;
    else delete officeSettings[cwd];
    ctx.storage.set('offices', officeSettings);
  }

  const agentsOf = (cwd) => ctx.agents.list(cwd);
  const isAgentOf = (cwd, id) => agentsOf(cwd).some((a) => a.id === id);
  const officeName = (cwd) => ctx.offices.get(cwd).name;

  migrateFromApp();
  const boards = repairBoards(store.load(), isAgentOf);
  let jiraConnData = loadJiraConn();

  // The app kept the boards, the office settings and the Jira connection before this
  // extension existed. Copy them here once; only then the app lets go of its copy.
  function migrateFromApp() {
    if (ctx.storage.get('migrated') || !ctx.legacy) return;
    const old = ctx.legacy.boards() || {};
    for (const [cwd, cards] of Object.entries(old)) {
      for (const card of cards) if (card.hasDetails) store.writeDetails(card.id, ctx.legacy.readDetails(card.id));
      store.save(cwd, cards);
    }
    officeSettings = { ...ctx.legacy.officeSettings(), ...officeSettings };
    ctx.storage.set('offices', officeSettings);
    const jiraFile = ctx.legacy.jiraFile;
    if (jiraFile && fs.existsSync(jiraFile) && !fs.existsSync(path.join(ctx.dataDir, 'jira.json'))) {
      fs.mkdirSync(ctx.dataDir, { recursive: true });
      fs.copyFileSync(jiraFile, path.join(ctx.dataDir, 'jira.json'));
    }
    ctx.storage.set('migrated', true);
    ctx.legacy.finish(); // the app removes its copy now that this one is on disk
  }

  const cardsOf = (cwd) => boards[cwd] || [];
  const findCard = (cwd, id) => cardsOf(cwd).find((c) => c.id === id);

  // Offices with a task not done: the side list keeps them even without agents.
  const pendingOffices = () => Object.keys(boards).filter((cwd) => boards[cwd].some((card) => card.column !== 'done'));

  function saveBoard(cwd, cards) {
    // When the card was done: the office panel uses it in the day summary and the ranking.
    for (const card of cards) {
      if (card.column === 'done') card.doneAt ||= new Date().toISOString();
      else delete card.doneAt;
    }
    if (cards.length) boards[cwd] = cards;
    else delete boards[cwd];
    store.save(cwd, cards);
    ctx.send('changed', { cwd, cards, pending: pendingOffices() });
    ctx.remote?.broadcast('boards');
    return cards;
  }

  // The card changed in place (run state, schedule): write it and tell the window and the phone.
  function touch(cwd) {
    store.save(cwd, cardsOf(cwd));
    pushBoard(cwd);
  }

  function pushBoard(cwd) {
    ctx.send('updated', { cwd, cards: cardsOf(cwd), starting: [...startingCards], pending: pendingOffices() });
    ctx.remote?.broadcast('boards');
  }

  const columnAgent = (cwd, card) => agentsOf(cwd).find((a) => a.id === card.column) || null;

  // Columns of an office's board, in screen order.
  function boardColumns(cwd) {
    return [
      { id: 'todo', name: 'To do' },
      { id: 'me', name: ctx.me().name || 'User' },
      ...agentsOf(cwd).map((a) => ({ id: a.id, name: a.name })),
      { id: 'done', name: 'Done' },
    ];
  }

  // Hand-off: who gets the card when the one with it finishes. Agents of the same office or
  // 'me' (you), at most 4 steps, 'me' ends the list.
  function cleanHandoff(cwd, raw) {
    if (!Array.isArray(raw)) return [];
    const steps = [];
    for (const step of raw.slice(0, HANDOFF_STEPS)) {
      const ok = step === 'me' || isAgentOf(cwd, step);
      if (!ok || steps[steps.length - 1] === step) continue;
      steps.push(step);
      if (step === 'me') break;
    }
    return steps;
  }

  // ---------- Card operations ----------

  function addCard(cwd, rawTitle, { details: rawDetails, column = 'todo', from } = {}) {
    const title = cleanCardTitle(rawTitle);
    if (!title) return null;
    const id = crypto.randomUUID();
    const details = cleanCardDetails(rawDetails);
    if (details) store.writeDetails(id, details); // before the board
    const card = { id, title, column: 'todo', createdAt: new Date().toISOString(), ...(details ? { hasDetails: true } : {}), ...(from ? { from } : {}) };
    saveBoard(cwd, [...cardsOf(cwd), card]);
    if (column !== 'todo') moveCard(cwd, id, String(column));
    return card;
  }

  function renameCard(cwd, id, rawTitle) {
    const card = findCard(cwd, id);
    const title = cleanCardTitle(rawTitle);
    if (!card || !title || card.jira) return cardsOf(cwd); // Jira card: the title comes from there
    card.title = title;
    return saveBoard(cwd, cardsOf(cwd));
  }

  function setDetails(card, raw) {
    const details = cleanCardDetails(raw);
    store.writeDetails(card.id, details);
    if (details) card.hasDetails = true;
    else delete card.hasDetails;
  }

  function saveCard(cwd, id, { title: rawTitle, details, recurrence: rawRecurrence, trigger: rawTrigger, handoff: rawHandoff }) {
    const cards = cardsOf(cwd);
    const card = cards.find((c) => c.id === id);
    const title = cleanCardTitle(rawTitle);
    if (!card || !title || card.jira) return cards; // Jira card: it can only move
    setDetails(card, details);
    card.title = title;
    const schedule = recurrence.cleanRecurrence(rawRecurrence, card.recurrence, Date.now());
    if (schedule) {
      card.recurrence = schedule;
      delete card.startedAt; // a recurring card can run again; what counts is the last run
    } else {
      delete card.recurrence;
    }
    const trigger = triggers.cleanTrigger(rawTrigger, card.trigger);
    if (trigger) {
      card.trigger = trigger;
      delete card.startedAt; // can run again on every event
      later(pollTriggers, 1000); // the first check records what is already there
    } else {
      delete card.trigger;
    }
    const handoff = cleanHandoff(cwd, rawHandoff);
    if (handoff.length) card.handoff = handoff;
    else delete card.handoff;
    const saved = saveBoard(cwd, cards);
    updateKeepAwake();
    return saved;
  }

  // Puts the card in the column, before beforeId (without it, at the end of the column).
  function moveCard(cwd, id, column, beforeId) {
    const cards = cardsOf(cwd);
    const card = cards.find((c) => c.id === id);
    const validColumn = column === 'todo' || column === 'done' || column === 'me' || isAgentOf(cwd, column);
    if (!card || !validColumn) return cards;
    const from = card.column;
    if (card.column !== column) {
      // Who finished it is kept, so the employee's tasks show the ones they did.
      if (column === 'done' && card.column !== 'todo') card.doneBy = card.column;
      else if (column !== 'done') delete card.doneBy;
      delete card.startedAt; // in the new column it was not started yet
      delete card.handoffNote; // the pending hand-off was for whoever had it before
      if (card.column !== 'done') delete card.run;
      if (card.recurrence) card.recurrence = recurrence.resumed(card.recurrence, Date.now());
    }
    card.column = column;
    const rest = cards.filter((c) => c !== card);
    const at = rest.findIndex((c) => c.id === beforeId);
    rest.splice(at < 0 ? rest.length : at, 0, card);
    const saved = saveBoard(cwd, rest);
    updateKeepAwake();
    if (card.jira && from !== column) pushJiraMove(cwd, card, from);
    return saved;
  }

  function deleteCard(cwd, id) {
    const cards = saveBoard(cwd, cardsOf(cwd).filter((c) => c.id !== id));
    store.writeDetails(id, '');
    return cards;
  }

  // ---------- Handing cards to agents ----------

  // The title and the details reach the agent as a request from you.
  async function deliverCard(cwd, card, target, extra = '') {
    startingCards.add(card.id);
    deliveringTo.add(target.id);
    try {
      const details = card.hasDetails ? store.readDetails(card.id) : '';
      const message = cleanTask([card.title, details, extra].filter(Boolean).join('\n\n'));
      const { error } = await ctx.agents.deliver(target.id, message, { meta: { cwd, cardId: card.id } });
      if (error) return error;
      setCardRun(cwd, card.id, 'queued');
      return null;
    } finally {
      startingCards.delete(card.id);
      deliveringTo.delete(target.id);
    }
  }

  // Hands the card to the agent of its column (Start task, in the window or on the phone).
  async function startCard(cwd, id) {
    const card = findCard(cwd, id);
    const target = card && columnAgent(cwd, card);
    if (!target || (card.startedAt && !card.recurrence) || startingCards.has(id)) return { cards: cardsOf(cwd) };
    const error = await deliverCard(cwd, card, target);
    if (!error) {
      // "Run now" on a recurring card doesnt touch its schedule.
      if (card.recurrence) {
        card.recurrence = { ...card.recurrence, lastRunAt: new Date().toISOString() };
        delete card.recurrence.lastError;
        delete card.recurrence.retryAt;
      } else {
        card.startedAt = new Date().toISOString();
      }
      store.save(cwd, cardsOf(cwd));
    }
    return { cards: cardsOf(cwd), error };
  }

  // Starts the card and tells the window while it waits (the agent may need to start first).
  async function startAndPush(cwd, id) {
    const started = startCard(cwd, id);
    pushBoard(cwd);
    const result = await started;
    pushBoard(cwd);
    return result;
  }

  function setCardRun(cwd, cardId, state, extra = {}) {
    const card = findCard(cwd, cardId);
    if (!card) return;
    card.run = { ...extra, state, at: new Date().toISOString() };
    touch(cwd);
  }

  // The agent can take the next card: in the office, ready, not busy with you.
  function freeAgent(id) {
    if (deliveringTo.has(id)) return false;
    const state = ctx.agents.state(id);
    return !!state && !state.leaving && state.free;
  }

  // ---------- Runs: the card follows the agent ----------

  ctx.on('run', ({ owner, agentId, meta, state, tokens, lastMessage }) => {
    if (owner !== ctx.id || !meta?.cardId) return;
    if (state === 'failed') {
      // A task passed by another agent that did not arrive: its card goes away.
      if (meta.delegated) deleteCard(meta.cwd, meta.cardId);
      return pushBoard(meta.cwd);
    }
    setCardRun(meta.cwd, meta.cardId, state, tokens ? { tokens } : {});
    if (state === 'review') passCardOn(agentId, meta, lastMessage);
  });

  // A task one agent passes to another (send_task) shows as a card in the other's column, already started.
  ctx.agents.onDelegate(({ sender, target, task }) => {
    const firstLine = task.split('\n').find((l) => l.trim()) || task;
    const card = {
      id: crypto.randomUUID(),
      title: cleanCardTitle(firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine),
      column: target.id,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      from: sender.name,
      run: { state: 'queued', at: new Date().toISOString() },
    };
    if (task.length > card.title.length) {
      store.writeDetails(card.id, task);
      card.hasDetails = true;
    }
    saveBoard(target.cwd, [...cardsOf(target.cwd), card]);
    pushBoard(target.cwd);
    return { cwd: target.cwd, cardId: card.id, delegated: true };
  });

  // Hand-off: the card goes to the next step with the last answer of who finished.
  // The delivery waits for the tick (handoffNote), when the next one is free.
  function passCardOn(agentId, meta, lastMessage) {
    const find = () => findCard(meta.cwd, meta.cardId);
    const card = find();
    if (!card?.handoff?.length || card.column !== agentId || card.recurrence || card.trigger) return;
    later(() => {
      const c = find();
      if (!c?.handoff?.length || c.column !== agentId) return;
      const ender = ctx.agents.get(agentId);
      const [next, ...rest] = cleanHandoff(meta.cwd, c.handoff);
      if (!next) {
        delete c.handoff;
        return touch(meta.cwd);
      }
      const said = typeof lastMessage === 'string' && lastMessage.trim() ? lastMessage : ctx.agents.lastReply(agentId);
      if (rest.length) c.handoff = rest;
      else delete c.handoff;
      moveCard(meta.cwd, c.id, next);
      if (next !== 'me') c.handoffNote = t('handoff.note', { name: ender?.name || '?', reply: clip(said) || t('handoff.empty') });
      c.from = ender?.name || c.from;
      touch(meta.cwd);
    }, REPLY_READ_DELAY_MS);
  }

  async function runHandoffCard(cwd, card, target) {
    const delivery = deliverCard(cwd, card, target, card.handoffNote);
    pushBoard(cwd);
    const error = await delivery.catch(() => 'failed');
    if (error === 'waiting') return pushBoard(cwd); // tries again when they are free
    if (!error) card.startedAt = new Date().toISOString();
    else ctx.notify(target.name, t(`startError.${error}`, { name: target.name }));
    delete card.handoffNote; // with an error the card stays in their column for you to start
    touch(cwd);
  }

  // An agent left the app: their cards go back to To do.
  ctx.on('agentRemoved', ({ id, cwd }) => {
    let changed = false;
    for (const card of cardsOf(cwd)) {
      if (card.column !== id) continue;
      card.column = 'todo';
      delete card.startedAt;
      changed = true;
    }
    if (changed) saveBoard(cwd, cardsOf(cwd));
  });

  // The office's folder moved: its board goes with it.
  ctx.on('officeRelinked', (from, to) => {
    if (boards[from]) {
      const moved = [...cardsOf(to), ...boards[from]];
      delete boards[from];
      store.save(from, []);
      saveBoard(to, moved);
    }
    if (officeSettings[from]) {
      setOfficeSettings(to, officeSettings[from]);
      setOfficeSettings(from, { autoQueue: null, jira: null });
    }
  });

  // ---------- Recurring cards, triggers, hand-offs and the queue ----------
  // Only with the app open and the card in an agent's column. What was due while the app was
  // closed or the computer slept runs once, not once per missed time.

  async function runRecurringCard(cwd, card, target) {
    const delivery = deliverCard(cwd, card, target);
    pushBoard(cwd);
    let error;
    try {
      error = await delivery;
    } catch (err) {
      console.error('[tasks] recurring task failed', err);
      error = 'failed';
    }
    const rec = card.recurrence;
    // 'waiting': you need to answer the agent; it stays due and tries again when they are free.
    if (rec && error !== 'waiting') {
      const now = Date.now();
      card.recurrence = error ? recurrence.afterFailure(rec, now, error) : recurrence.afterSuccess(rec, now);
      // Warn only when the problem shows up, not on every retry.
      if (error && rec.lastError !== error) ctx.notify(target.name, t(`startError.${error}`, { name: target.name }));
    }
    touch(cwd);
  }

  function runDueCards() {
    const now = Date.now();
    for (const [cwd, cards] of Object.entries(boards)) {
      for (const card of cards) {
        if (card.handoffNote && !startingCards.has(card.id)) {
          const target = columnAgent(cwd, card);
          if (target && freeAgent(target.id)) runHandoffCard(cwd, card, target);
          continue;
        }
        if (card.trigger?.pending?.length && !startingCards.has(card.id)) {
          const target = columnAgent(cwd, card);
          if (target && freeAgent(target.id)) runTriggeredCard(cwd, card, target);
          continue;
        }
        if (!card.recurrence || startingCards.has(card.id) || !recurrence.isDue(card.recurrence, now)) continue;
        const target = columnAgent(cwd, card);
        if (target && freeAgent(target.id)) runRecurringCard(cwd, card, target);
      }
    }
    runQueues();
  }

  // Automatic queue: in an office with it on, whoever is in the office and free takes the next
  // card of their column (top to bottom). Recurring and triggered cards have their own schedule.
  function nextQueued(cwd, agent) {
    const mine = cardsOf(cwd).filter((c) => c.column === agent.id);
    if (mine.some((c) => startingCards.has(c.id) || c.handoffNote || BUSY_RUN.has(c.run?.state))) return null;
    return mine.find((c) => !c.startedAt && !c.recurrence && !c.trigger) || null;
  }

  function runQueues() {
    for (const [cwd, cfg] of Object.entries(officeSettings)) {
      if (!cfg.autoQueue) continue;
      for (const agent of agentsOf(cwd)) {
        const state = ctx.agents.state(agent.id);
        if (!state?.running || !state.ready || !freeAgent(agent.id)) continue;
        const card = nextQueued(cwd, agent);
        if (!card) continue;
        startAndPush(cwd, card.id).catch((err) => console.warn('[tasks] queue failed', err.message));
      }
    }
  }

  let pollingTriggers = false;
  // One check per folder and type, for every card with a trigger in an agent's column.
  async function pollTriggers() {
    if (pollingTriggers) return;
    pollingTriggers = true;
    try {
      const env = await ctx.toolEnv();
      const results = new Map(); // "cwd\0type" -> gh answer
      for (const [cwd, cards] of Object.entries(boards)) {
        for (const card of cards) {
          if (!card.trigger || !columnAgent(cwd, card)) continue;
          const key = `${cwd}\0${card.trigger.type}`;
          if (!results.has(key)) results.set(key, await triggers.query(card.trigger.type, cwd, env));
          const result = results.get(key);
          if (result.error) {
            card.trigger.lastError = result.error;
            continue;
          }
          delete card.trigger.lastError;
          const { fresh, seen } = triggers.diff(card.trigger, triggers.events(card.trigger.type, result.items));
          card.trigger.seen = seen;
          card.trigger.checkedAt = new Date().toISOString();
          if (fresh.length) card.trigger.pending = [...(card.trigger.pending || []), ...fresh].slice(-20);
        }
        touch(cwd);
      }
      runDueCards();
    } catch (err) {
      console.warn('[tasks] triggers failed', err.message);
    } finally {
      pollingTriggers = false;
    }
  }

  async function runTriggeredCard(cwd, card, target) {
    const event = card.trigger.pending[0];
    const delivery = deliverCard(cwd, card, target, triggers.describe(card.trigger.type, event));
    pushBoard(cwd);
    const error = await delivery.catch(() => 'failed');
    if (!error) {
      card.trigger.pending = card.trigger.pending.slice(1);
      card.trigger.lastRunAt = new Date().toISOString();
    } else if (error !== 'waiting') {
      card.trigger.lastError = error;
    }
    touch(cwd);
  }

  // Computer awake while there is a recurring or triggered card in an agent's column (the app
  // only does it with "Keep the computer awake" on).
  function updateKeepAwake() {
    ctx.power.keepAwake(Object.entries(boards).some(([cwd, cards]) => cards.some((c) => (c.recurrence || c.trigger) && columnAgent(cwd, c))));
  }

  // ---------- Jira: the issues of the office's filter become cards (see jira.js) ----------
  // The title and the description come from Jira and dont change here; moving the card makes
  // the transition there. card.jira = { id, key, url, status: { name, category }, updated, gone?, error? }
  // gone: the issue left the filter. The card stays still, with the link, and can be deleted.

  const jiraFile = path.join(ctx.dataDir, 'jira.json');
  const jiraOffices = new Map(); // cwd -> { error, checkedAt, count }
  const jiraPushing = new Set(); // ids of cards with a transition on the way
  let pollingJira = false;

  // The token is encrypted by the system (Keychain on Mac). Without that, it is not kept.
  function loadJiraConn() {
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'jira.json'), 'utf8'));
      const token = saved.token && ctx.secrets.available() ? ctx.secrets.decrypt(saved.token) : '';
      return { site: jira.cleanSite(saved.site), email: String(saved.email || ''), token };
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[tasks] jira connection', err);
      return null;
    }
  }

  function saveJiraConn(conn) {
    if (!conn) {
      fs.rmSync(jiraFile, { force: true });
      jiraConnData = null;
      return;
    }
    const token = ctx.secrets.encrypt(conn.token);
    atomicWrite(jiraFile, JSON.stringify({ site: conn.site, email: conn.email, token }, null, 2), 0o600);
    jiraConnData = conn;
  }

  const jiraConn = () => (jiraConnData?.site && jiraConnData.email && jiraConnData.token ? jiraConnData : null);

  async function pollJira() {
    const conn = jiraConn();
    if (pollingJira || !conn) return;
    pollingJira = true;
    try {
      for (const cwd of new Set([...Object.keys(officeSettings), ...Object.keys(boards)])) {
        const cfg = settingsOf(cwd).jira;
        if (!cfg) {
          if (unlinkJiraCards(cwd)) touch(cwd); // the office stopped using Jira
          continue;
        }
        const before = JSON.stringify(cardsOf(cwd));
        try {
          const count = await syncJiraOffice(conn, cwd, cfg);
          jiraOffices.set(cwd, { checkedAt: new Date().toISOString(), count });
        } catch (err) {
          console.error('[tasks] jira sync', cwd, err.message);
          jiraOffices.set(cwd, { error: err.code || 'http', detail: err.message, checkedAt: new Date().toISOString() });
        }
        if (JSON.stringify(cardsOf(cwd)) !== before) touch(cwd);
      }
    } finally {
      pollingJira = false;
    }
  }

  function unlinkJiraCards(cwd) {
    let changed = false;
    for (const card of cardsOf(cwd)) {
      if (card.jira && !card.jira.gone) {
        card.jira.gone = true;
        changed = true;
      }
    }
    return changed;
  }

  // Brings the issue to the card. A transition on the way wins over the status read now.
  function applyJiraIssue(cwd, card, issue, doneStatus) {
    delete card.jira.gone;
    card.jira.url = issue.url;
    card.jira.key = issue.key;
    if (issue.updated !== card.jira.updated) {
      card.title = cleanCardTitle(issue.title) || issue.key;
      setDetails(card, issue.details);
      card.jira.updated = issue.updated;
    }
    if (jiraPushing.has(card.id)) return;
    const statusChanged = issue.status.name !== card.jira.status?.name;
    card.jira.status = issue.status;
    if (!statusChanged) return;
    delete card.jira.error;
    const column = jira.columnFor(issue.status, card.column, doneStatus);
    // Card being handed to an agent now: it moves on the next sync.
    if (column !== card.column && !startingCards.has(card.id)) moveCard(cwd, card.id, column);
  }

  async function syncJiraOffice(conn, cwd, cfg) {
    const doneStatus = jira.doneStatusOf(cfg);
    const issues = await jira.search(conn, jira.officeJql(cfg));
    const before = JSON.stringify(cardsOf(cwd));
    const linked = new Map(cardsOf(cwd).filter((c) => c.jira).map((c) => [c.jira.id, c]));
    const added = [];
    for (const issue of issues) {
      const card = linked.get(issue.id);
      if (card) {
        linked.delete(issue.id);
        applyJiraIssue(cwd, card, issue, doneStatus);
        continue;
      }
      if (issue.status.category === 'done') continue; // already closed: it doesnt come in
      const fresh = {
        id: crypto.randomUUID(),
        title: cleanCardTitle(issue.title) || issue.key,
        column: jira.columnFor(issue.status, null, doneStatus),
        createdAt: new Date().toISOString(),
        jira: { id: issue.id, key: issue.key, url: issue.url, status: issue.status, updated: issue.updated },
      };
      setDetails(fresh, issue.details); // the text before the board
      added.push(fresh);
    }
    // Left the filter (closed, reassigned, deleted): read the status one last time.
    for (const card of linked.values()) {
      if (card.jira.gone || jiraPushing.has(card.id)) continue;
      try {
        applyJiraIssue(cwd, card, await jira.getIssue(conn, card.jira.key), doneStatus);
      } catch (err) {
        if (err.code !== 'notFound' && err.code !== 'forbidden') throw err;
      }
      card.jira.gone = true;
    }
    const cards = [...cardsOf(cwd), ...added];
    if (added.length || JSON.stringify(cards) !== before) saveBoard(cwd, cards);
    return issues.length;
  }

  // The card changed column here: make the transition in Jira. If Jira refuses, the card goes back.
  async function pushJiraMove(cwd, card, from) {
    const conn = jiraConn();
    const cfg = settingsOf(cwd).jira;
    if (!conn || !cfg || card.jira.gone) return;
    const doneStatus = jira.doneStatusOf(cfg);
    const column = card.column;
    if (jira.statusMatches(card.jira.status, column, doneStatus)) return;
    jiraPushing.add(card.id);
    try {
      let list = await jira.transitions(conn, card.jira.key);
      let tr = jira.pickTransition(list, column, doneStatus);
      // A workflow that doesnt let you skip a step (To Do -> In Review): go through In Progress first.
      if (!tr && column !== 'me' && !jira.statusMatches(card.jira.status, 'me', doneStatus)) {
        const step = jira.pickTransition(list, 'me', doneStatus);
        if (step) {
          await jira.transition(conn, card.jira.key, step.id);
          card.jira.status = { name: step.name, category: step.category };
          list = await jira.transitions(conn, card.jira.key);
          tr = jira.pickTransition(list, column, doneStatus);
        }
      }
      if (!tr) throw new jira.JiraError('noTransition');
      await jira.transition(conn, card.jira.key, tr.id);
      card.jira.status = { name: tr.name, category: tr.category };
      delete card.jira.error;
      jiraPushing.delete(card.id);
      store.save(cwd, cardsOf(cwd));
    } catch (err) {
      console.error('[tasks] jira transition', card.jira.key, err.message);
      jiraPushing.delete(card.id);
      card.jira.error = err.code || 'http';
      // Back to the column that matches the status there (no new transition).
      const back = jira.statusMatches(card.jira.status, from, doneStatus) ? from : jira.columnFor(card.jira.status, from, doneStatus);
      if (card.column === column && cardsOf(cwd).includes(card)) moveCard(cwd, card.id, back);
      else store.save(cwd, cardsOf(cwd));
    }
    pushBoard(cwd);
  }

  // ---------- Window ----------

  ctx.handle('list', (cwd) => cardsOf(cwd));
  ctx.handle('state', () => ({ boards, starting: [...startingCards], pending: pendingOffices(), offices: officeSettings }));
  ctx.handle('add', (cwd, title, opts) => {
    addCard(cwd, title, opts || {});
    return cardsOf(cwd);
  });
  ctx.handle('rename', (cwd, id, title) => renameCard(cwd, id, title));
  ctx.handle('details', (cwd, id) => (findCard(cwd, id)?.hasDetails ? store.readDetails(id) : ''));
  ctx.handle('save', (cwd, id, card) => saveCard(cwd, id, card || {}));
  ctx.handle('move', (cwd, id, column, beforeId) => moveCard(cwd, id, column, beforeId));
  ctx.handle('start', (cwd, id) => startCard(cwd, id));
  ctx.handle('delete', (cwd, id) => {
    const card = findCard(cwd, id);
    if (card && !jiraDeletable(card)) return cardsOf(cwd);
    return deleteCard(cwd, id);
  });

  // Office settings of the board: automatic queue and the Jira filter.
  ctx.handle('officeSettings', (cwd) => ({ ...settingsOf(cwd) }));
  ctx.handle('setOfficeSettings', (cwd, patch = {}) => {
    const next = {};
    if (patch.autoQueue !== undefined) next.autoQueue = patch.autoQueue ? true : null;
    if (patch.jira !== undefined) {
      const cfg = jira.cleanOfficeJira(patch.jira);
      if (JSON.stringify(cfg) !== JSON.stringify(settingsOf(cwd).jira || null)) later(pollJira, 500);
      next.jira = cfg || null;
    }
    setOfficeSettings(cwd, next);
    ctx.send('officeSettings', { cwd, settings: { ...settingsOf(cwd) } });
    return { ...settingsOf(cwd) };
  });

  // Jira connection (the extension's settings).
  ctx.handle('jira.get', () => ({
    site: jiraConnData?.site || '',
    email: jiraConnData?.email || '',
    hasToken: !!jiraConnData?.token,
    canEncrypt: ctx.secrets.available(),
  }));
  // Tests before keeping: a wrong token is not saved. Without a new token, uses the one kept.
  ctx.handle('jira.connect', async (raw) => {
    const site = jira.cleanSite(raw?.site);
    const email = String(raw?.email || '').trim();
    const token = String(raw?.token || '').trim() || (jiraConnData?.site === site && jiraConnData?.email === email ? jiraConnData.token : '');
    if (!site || !email || !token) return { error: 'missing' };
    if (!ctx.secrets.available()) return { error: 'noEncryption' };
    try {
      const me = await jira.myself({ site, email, token });
      saveJiraConn({ site, email, token });
      later(pollJira, 500);
      return { ok: true, name: me?.displayName || email };
    } catch (err) {
      return { error: err.code || 'http', detail: err.message };
    }
  });
  ctx.handle('jira.disconnect', () => {
    saveJiraConn(null);
    jiraOffices.clear();
  });
  ctx.handle('jira.office', (cwd) => ({ connected: !!jiraConn(), defaultDone: jira.DEFAULT_DONE_STATUS, ...(jiraOffices.get(cwd) || {}) }));
  ctx.handle('jira.defaultJql', (project) => {
    const key = jira.cleanProject(project);
    return key ? jira.defaultJql(key) : '';
  });

  // ---------- MCP tools for the agents ----------

  function boardCard(cwd, id) {
    const card = findCard(cwd, String(id || ''));
    if (!card) throw new Error(`No card with id "${id}" on the ${officeName(cwd)} board. Use list_tasks to see the cards.`);
    return card;
  }

  function listTaskCards(caller) {
    const cwd = caller.cwd;
    const columns = boardColumns(cwd);
    const known = new Set(columns.map((c) => c.id));
    return {
      office: officeName(cwd),
      columns,
      cards: cardsOf(cwd).map((card) => {
        const column = known.has(card.column) ? card.column : 'todo'; // agent left: the board shows it in To do
        return {
          id: card.id,
          title: card.title,
          column: { id: column, name: columns.find((c) => c.id === column).name },
          details: card.hasDetails ? store.readDetails(card.id) : '',
          createdAt: card.createdAt || null,
          startedAt: card.startedAt || null,
          ...(card.run ? { status: card.run.state } : {}),
          ...(card.from ? { from: card.from } : {}),
          ...(card.trigger ? { trigger: card.trigger.type } : {}),
          ...(card.recurrence ? { recurrence: card.recurrence } : {}),
          ...(card.jira ? { jira: { key: card.jira.key, url: card.jira.url, status: card.jira.status?.name || '', readOnly: true } } : {}),
        };
      }),
    };
  }

  ctx.mcp.tool({
    name: 'add_task',
    description:
      "Add a task card to your office's task board (To do column) without starting it. Use it to plan work the user will start later. Keep the title short and put all the context in details, since whoever starts the card does not see this conversation. Returns the new card id.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short card title.' },
        details: { type: 'string', description: 'Optional. Everything needed to do the task, in Markdown.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    run: (caller, { title, details }) => {
      const card = addCard(caller.cwd, title, { details });
      if (!card) throw new Error('The title is empty.');
      pushBoard(caller.cwd); // the board can be open
      return `Added "${card.title}" to the To do column of the ${officeName(caller.cwd)} board. Card id: ${card.id}`;
    },
  });

  ctx.mcp.tool({
    name: 'list_tasks',
    description:
      "List the cards on your office's task board, in board order. Each card has id, title, column (id and name), details (Markdown, empty if none), createdAt, startedAt (when it was delivered to an agent, if ever) and recurrence (if it repeats). Also returns the board's columns: \"todo\" (To do), \"me\" (the user), one per agent of the office (column id = agent id), and \"done\" (Done). Use the ids from here with update_task, move_task and delete_task.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (caller) => JSON.stringify(listTaskCards(caller), null, 1),
  });

  ctx.mcp.tool({
    name: 'update_task',
    description:
      "Edit a card on your office's task board. Pass the card id and at least one of title or details. A field you leave out stays as it is; details set to an empty string removes them. Does not move or start the card. Cards that come from Jira (they have a jira field in list_tasks) are read-only and can't be edited.",
    inputSchema: {
      type: 'object',
      properties: {
        card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' },
        title: { type: 'string', description: 'Optional. New short title.' },
        details: { type: 'string', description: 'Optional. New details in Markdown, replacing the old ones. Empty string removes them.' },
      },
      required: ['card_id'],
      additionalProperties: false,
    },
    run: (caller, { card_id, title: rawTitle, details: rawDetails }) => {
      const cwd = caller.cwd;
      const card = boardCard(cwd, card_id);
      if (card.jira) throw new Error(`"${card.title}" comes from Jira (${card.jira.key}) and is read-only here: edit it in Jira (${card.jira.url}). You can only move it, with move_task.`);
      if (rawTitle === undefined && rawDetails === undefined) throw new Error('Pass a title, details or both.');
      const title = rawTitle === undefined ? card.title : cleanCardTitle(rawTitle);
      if (!title) throw new Error('The title is empty.');
      if (rawDetails !== undefined) setDetails(card, rawDetails);
      card.title = title;
      saveBoard(cwd, cardsOf(cwd));
      pushBoard(cwd);
      return `Updated card ${card.id} ("${title}").`;
    },
  });

  ctx.mcp.tool({
    name: 'move_task',
    description:
      "Move a card to another column of your office's task board, at the end of that column. Columns: \"todo\" (To do), \"done\" (Done), \"me\" (assigned to the user), or an agent id from list_tasks to assign it to that agent. Moving to an agent column does not start the task, the user starts it from the board. Use \"done\" when the work is finished. A card that comes from Jira also moves its Jira issue: To do -> To Do, an agent or the user -> In Progress, Done -> the office's review status (In Review).",
    inputSchema: {
      type: 'object',
      properties: {
        card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' },
        column: { type: 'string', description: 'Target column id: "todo", "done", "me" or an agent id of this office.' },
      },
      required: ['card_id', 'column'],
      additionalProperties: false,
    },
    run: (caller, { card_id, column }) => {
      const cwd = caller.cwd;
      const card = boardCard(cwd, card_id);
      const target = boardColumns(cwd).find((c) => c.id === column);
      if (!target) throw new Error(`Unknown column "${column}". Use "todo", "done", "me" or an agent id from list_tasks.`);
      if (startingCards.has(card.id)) throw new Error('This card is being delivered to an agent right now. Try again in a moment.');
      moveCard(cwd, card.id, column);
      pushBoard(cwd);
      const synced = card.jira && !card.jira.gone ? ` The Jira issue ${card.jira.key} follows; if Jira refuses the move, the card goes back.` : '';
      return `Moved "${card.title}" to ${target.name}.${synced}`;
    },
  });

  ctx.mcp.tool({
    name: 'delete_task',
    description:
      "Delete a card from your office's task board for good, details included. Use it for cards that are wrong or replaced by another one. For finished work, prefer move_task to \"done\". Cards that come from Jira can't be deleted.",
    inputSchema: {
      type: 'object',
      properties: { card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' } },
      required: ['card_id'],
      additionalProperties: false,
    },
    run: (caller, { card_id }) => {
      const cwd = caller.cwd;
      const card = boardCard(cwd, card_id);
      if (startingCards.has(card.id)) throw new Error('This card is being delivered to an agent right now. Try again in a moment.');
      if (!jiraDeletable(card)) throw new Error(`"${card.title}" comes from Jira (${card.jira.key}) and can't be deleted here. It leaves the board on its own when the issue leaves the office's Jira filter. You can move it with move_task.`);
      deleteCard(cwd, card.id);
      pushBoard(cwd);
      return `Deleted "${card.title}".`;
    },
  });

  // ---------- History search: cards too ----------

  ctx.search.provide((query, limit = 10) => {
    const q = ctx.search.fold(query).trim();
    if (q.length < 2) return [];
    const hits = [];
    for (const [cwd, cards] of Object.entries(boards)) {
      for (const card of cards) {
        const details = card.hasDetails ? store.readDetails(card.id) : '';
        const inTitle = ctx.search.fold(card.title).includes(q);
        if (!inTitle && !ctx.search.fold(details).includes(q)) continue;
        hits.push({
          kind: 'card',
          icon: '🗂',
          cwd,
          cardId: card.id,
          title: card.title,
          meta: t('search.card', { office: officeName(cwd) }),
          snippet: inTitle ? '' : ctx.search.snippet(details, query),
          at: card.createdAt || null,
        });
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  });

  // ---------- Phone ----------

  if (ctx.remote) {
    const phoneCard = (cwd, c, known) => ({
      id: c.id,
      title: c.title,
      column: known.has(c.column) ? c.column : 'todo',
      startedAt: c.startedAt || null,
      recurring: !!c.recurrence,
      hasDetails: !!c.hasDetails,
      starting: startingCards.has(c.id),
      run: c.run?.state || null,
      tokens: c.run?.tokens || null,
      from: c.from || null,
      jiraKey: c.jira?.key || null,
      jiraUrl: c.jira?.url || null,
      runAt: c.run?.at || null,
      createdAt: c.createdAt || null,
      doneAt: c.doneAt || null,
      readOnly: !!c.jira,
      deletable: jiraDeletable(c),
    });
    ctx.remote.handle('boards', (phoneOffices) => ({
      // Every office the phone shows, with or without cards: you can add the first card there.
      offices: [...new Set([...phoneOffices, ...Object.keys(boards)])].map((cwd) => {
        const columns = boardColumns(cwd);
        const known = new Set(columns.map((c) => c.id));
        return { cwd, name: officeName(cwd), columns, cards: cardsOf(cwd).map((c) => phoneCard(cwd, c, known)) };
      }),
    }));
    ctx.remote.handle('startCard', async (cwd, id) => {
      if (!findCard(cwd, id)) return null;
      const { error } = await startAndPush(cwd, id);
      return error ? { error } : { ok: true };
    });
    // One card with its details and progress: who has it and whether it ran.
    ctx.remote.handle('card', (cwd, id) => {
      const card = findCard(cwd, id);
      if (!card) return null;
      const agent = columnAgent(cwd, card);
      return {
        details: card.hasDetails ? store.readDetails(card.id) : '',
        handoff: (card.handoff || []).map((step) => (step === 'me' ? ctx.me().name || 'Me' : ctx.agents.get(step)?.name || step)),
        agentId: agent?.id || null,
        started: !!(card.startedAt || card.run || card.recurrence?.lastRunAt),
      };
    });
    // New card from the phone. column: 'todo', 'me' or an agent of the office; start: hand it
    // to that agent right away.
    ctx.remote.handle('addCard', async (cwd, { title, details, column = 'todo', start = false } = {}, allowed = false) => {
      if (!allowed && !boards[cwd]) return { error: 'noOffice' };
      const card = addCard(cwd, title, { details, column });
      if (!card) return { error: 'empty' };
      pushBoard(cwd);
      if (start && columnAgent(cwd, card)) {
        const { error } = await startAndPush(cwd, card.id);
        if (error) return { ok: true, id: card.id, error };
      }
      return { ok: true, id: card.id };
    });
    ctx.remote.handle('editCard', (cwd, id, { title: rawTitle, details } = {}) => {
      const card = findCard(cwd, id);
      if (!card) return null;
      if (card.jira) return { error: 'readOnly' };
      const title = cleanCardTitle(rawTitle);
      if (!title) return { error: 'empty' };
      setDetails(card, details);
      card.title = title;
      saveBoard(cwd, cardsOf(cwd));
      pushBoard(cwd);
      return { ok: true };
    });
    // Assigns the card: moves it to that column (the end of it), like dragging it in the app.
    ctx.remote.handle('moveCard', (cwd, id, column) => {
      const card = findCard(cwd, id);
      if (!card) return null;
      if (startingCards.has(id)) return { error: 'busy' };
      if (!boardColumns(cwd).some((c) => c.id === column)) return { error: 'failed' };
      moveCard(cwd, id, column);
      pushBoard(cwd);
      return { ok: true };
    });
    ctx.remote.handle('deleteCard', (cwd, id) => {
      const card = findCard(cwd, id);
      if (!card) return null;
      if (startingCards.has(id)) return { error: 'busy' };
      if (!jiraDeletable(card)) return { error: 'readOnly' };
      deleteCard(cwd, id);
      pushBoard(cwd);
      return { ok: true };
    });
  }

  // ---------- Timers ----------

  function later(fn, ms) {
    const id = setTimeout(fn, ms);
    timers.push(() => clearTimeout(id));
  }
  function every(fn, ms) {
    const id = setInterval(fn, ms);
    timers.push(() => clearInterval(id));
  }

  every(runDueCards, TICK_MS);
  later(pollTriggers, 20000);
  every(pollTriggers, TRIGGER_POLL_MS);
  later(pollJira, 8000);
  every(pollJira, JIRA_POLL_MS);
  updateKeepAwake();

  ctx.onDispose(() => {
    for (const stop of timers) stop();
    ctx.power.keepAwake(false);
  });
}

module.exports = { activate, cleanCardTitle, cleanCardDetails };
