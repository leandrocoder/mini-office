// Agenda de uma tarefa recorrente. Só contas, sem Electron, para dar para testar.
//
// card.recurrence = {
//   every, unit        de quanto em quanto tempo
//   nextRunAt          próxima execução (ISO). Também é a âncora: o horário não escorrega
//   retryAt            nova tentativa depois de uma falha; não mexe na âncora
//   lastRunAt          última entrega ao agente
//   lastError          por que a última tentativa falhou
// }

const MINUTE = 60 * 1000;
const FIXED_MS = { minutes: MINUTE, hours: 60 * MINUTE };
const CALENDAR_DAYS = { days: 1, weeks: 7 };
const UNITS = [...Object.keys(FIXED_MS), ...Object.keys(CALENDAR_DAYS)];
const EVERY_MAX = 999;
const RETRY_MS = 10 * MINUTE;

const time = (iso) => {
  if (!iso) return null; // new Date(null) seria 1970
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
};

// Dias e semanas contam no calendário local, para 09:00 continuar 09:00 quando muda o horário de verão.
function step(ms, { every, unit }) {
  if (FIXED_MS[unit]) return ms + every * FIXED_MS[unit];
  const d = new Date(ms);
  d.setDate(d.getDate() + every * CALENDAR_DAYS[unit]);
  return d.getTime();
}

// Primeira execução da grade depois de agora. Execuções perdidas não se acumulam.
function nextAfter(rec, now) {
  let ms = time(rec.nextRunAt) ?? now;
  const fixed = FIXED_MS[rec.unit];
  if (fixed && ms <= now) ms += Math.floor((now - ms) / (rec.every * fixed)) * rec.every * fixed;
  while (ms <= now) ms = step(ms, rec);
  return new Date(ms).toISOString();
}

// Normaliza o que veio do formulário. Retorna null se a recorrência está desligada ou é inválida.
function cleanRecurrence(raw, previous, now) {
  if (!raw) return null;
  const every = Math.floor(Number(raw.every));
  if (!UNITS.includes(raw.unit) || !(every >= 1 && every <= EVERY_MAX)) return null;
  // Só mudou o título: a agenda fica como está, inclusive uma execução esperando o agente.
  if (previous && previous.every === every && previous.unit === raw.unit && previous.nextRunAt === raw.nextRunAt) return previous;
  const rec = { every, unit: raw.unit };
  const first = time(raw.nextRunAt) ?? step(now, rec);
  rec.nextRunAt = first > now ? new Date(first).toISOString() : nextAfter({ ...rec, nextRunAt: new Date(first).toISOString() }, now);
  if (previous?.lastRunAt) rec.lastRunAt = previous.lastRunAt;
  return rec;
}

const dueAt = (rec) => time(rec.retryAt ?? rec.nextRunAt);

function isDue(rec, now) {
  const at = dueAt(rec);
  return at !== null && at <= now;
}

function afterSuccess(rec, now) {
  const { retryAt, lastError, ...rest } = rec;
  return { ...rest, lastRunAt: new Date(now).toISOString(), nextRunAt: nextAfter(rec, now) };
}

// Tenta de novo em pouco tempo, sem esperar a próxima da grade: uma tarefa diária que falhou
// às 09:00 não pode ficar para amanhã. Se a grade chegar antes, vale a grade.
function afterFailure(rec, now, error) {
  const next = time(nextAfter(rec, now));
  return { ...rec, lastError: error, retryAt: new Date(Math.min(now + RETRY_MS, next)).toISOString() };
}

// O card voltou para a coluna de um agente: o que passou enquanto estava parado não conta.
function resumed(rec, now) {
  const { retryAt, lastError, ...rest } = rec;
  return { ...rest, nextRunAt: nextAfter(rec, now) };
}

module.exports = { UNITS, EVERY_MAX, nextAfter, cleanRecurrence, isDue, afterSuccess, afterFailure, resumed };
