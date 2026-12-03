// Coordenador do escritório: um agente que cuida dos outros no seu lugar. Quando alguém do
// escritório pede aprovação ou faz uma pergunta, o pedido vai para o coordenador em vez de
// chamar você; ele olha a tela, aprova, nega, escolhe a opção ou chama você. De tempos em
// tempos ele recebe uma ronda com o estado da equipe e do quadro (quem está parado, cards sem
// dono, cards demorando) para distribuir e destravar o trabalho.
// Aqui ficam as partes sem estado: limpar a configuração e montar as mensagens.

const MARK = '[Mini Office coordinator]';
const EVERY = [0, 10, 15, 30, 60];
const SCREEN_LINES = 25;
const LONG_RUN_MS = 2 * 60 * 60 * 1000; // card em andamento há mais de 2 h
const IDLE_MS = 15 * 60 * 1000; // no escritório, sem pedido, há 15 min

// office.coordinator = { agentId, approvals, everyMinutes } ou null.
function cleanConfig(raw, agentIds) {
  if (!raw || typeof raw !== 'object' || typeof raw.agentId !== 'string') return null;
  if (agentIds && !agentIds.includes(raw.agentId)) return null;
  const every = Number(raw.everyMinutes);
  return {
    agentId: raw.agentId,
    approvals: raw.approvals !== false,
    everyMinutes: EVERY.includes(every) ? every : 15,
  };
}

const clipText = (s, n) => {
  const text = String(s || '').trim();
  return text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text;
};

// Últimas linhas da tela, sem as vazias, para o coordenador ver o pedido sem chamar read_screen.
function screenTail(lines, n = SCREEN_LINES) {
  return (lines || [])
    .slice(-n)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l, i, all) => l || (i > 0 && all[i - 1]))
    .join('\n');
}

function formatMenu(menu) {
  if (!menu?.options?.length) return '';
  return menu.options.map((o) => `  ${o.n}. ${o.label}${o.n === menu.selected ? '  (selected)' : ''}`).join('\n');
}

// Um item da caixa de entrada vira um bloco de texto.
// item: { type: 'approval'|'question'|'stuck'|'round', ... }
function formatItem(item) {
  switch (item.type) {
    case 'approval':
    case 'question': {
      const what = item.type === 'approval' ? 'is asking for approval' : 'is asking a question';
      const parts = [`## ${item.name} (id ${item.agentId}) ${what}`];
      if (item.task) parts.push(`Working on: ${clipText(item.task, 200)}`);
      if (item.tool?.tool) parts.push(`Tool: ${item.tool.tool}${item.tool.detail ? `\n\`\`\`\n${clipText(item.tool.detail, 1500)}\n\`\`\`` : ''}`);
      const menu = formatMenu(item.menu);
      if (menu) parts.push(`Options on screen:\n${menu}`);
      if (item.screen) parts.push(`Screen (last lines):\n\`\`\`\n${item.screen}\n\`\`\``);
      parts.push(
        item.type === 'approval'
          ? 'Decide with answer_approval (allow true/false). If it is risky or you are not sure, use call_user instead.'
          : 'Answer with choose_option (the option number) or message_agent. If only the user can answer, use call_user.',
      );
      return parts.join('\n\n');
    }
    case 'stuck':
      return [
        `## ${item.name} (id ${item.agentId}) looks stuck`,
        item.kind === 'loop'
          ? 'It called the same tool with the same input several times in a row.'
          : 'It has been working for a long time without any sign of progress.',
        item.screen ? `Screen (last lines):\n\`\`\`\n${item.screen}\n\`\`\`` : '',
        'Look with read_screen. You can interrupt_agent and then message_agent with guidance, or call_user.',
      ]
        .filter(Boolean)
        .join('\n\n');
    case 'round':
      return formatRound(item.snapshot);
    default:
      return '';
  }
}

// Tudo que chegou enquanto o coordenador estava ocupado vai numa mensagem só.
function formatInbox(items) {
  const blocks = items.map(formatItem).filter(Boolean);
  if (!blocks.length) return '';
  return `${MARK} You are the coordinator of this office. Handle the items below without asking the user, unless something is risky or only they can decide.\n\n${blocks.join('\n\n')}`;
}

// ---------- Ronda ----------

// snapshot: { now, agents: [{ id, name, inOffice, doing, waiting, stuck, idleSince, card }],
//             cards: [{ id, title, column, columnName, startedAt, runState }] }
function issues(snapshot) {
  const now = snapshot.now;
  const out = [];
  const todo = snapshot.cards.filter((c) => c.column === 'todo');
  for (const a of snapshot.agents) {
    if (a.waiting) out.push(`${a.name} is waiting for an answer`);
    if (a.stuck) out.push(`${a.name} looks stuck (${a.stuck})`);
  }
  const idle = snapshot.agents.filter((a) => a.inOffice && !a.waiting && a.idleSince && now - a.idleSince > IDLE_MS);
  const hasOwnCard = (a) => snapshot.cards.some((c) => c.column === a.id && !c.startedAt);
  if (todo.length && idle.some((a) => !hasOwnCard(a))) out.push(`${todo.length} card(s) in To do while someone is free`);
  for (const c of snapshot.cards) {
    if (c.startedAt && c.runState === 'running' && now - c.startedAt > LONG_RUN_MS) out.push(`"${clipText(c.title, 60)}" running for a long time`);
    if (c.runState === 'review' && c.column !== 'done') out.push(`"${clipText(c.title, 60)}" finished, waiting for review`);
  }
  return out;
}

// Muda quando algo que importa muda: só manda nova ronda se a situação é outra.
function digest(snapshot) {
  return JSON.stringify([issues(snapshot), snapshot.cards.map((c) => [c.id, c.column, c.runState]).sort()]);
}

const minutesAgo = (now, t) => `${Math.max(0, Math.round((now - t) / 60000))} min`;

function formatRound(snapshot) {
  const now = snapshot.now;
  const lines = ['## Office round', ''];
  const found = issues(snapshot);
  if (found.length) lines.push('Needs attention:', ...found.map((x) => `- ${x}`), '');
  lines.push('Team:');
  for (const a of snapshot.agents) {
    const state = !a.inOffice
      ? 'out of the office'
      : a.waiting
        ? 'WAITING for an answer'
        : a.stuck
          ? `STUCK (${a.stuck})`
          : a.doing
            ? `working: ${clipText(a.doing, 80)}`
            : a.idleSince
              ? `free for ${minutesAgo(now, a.idleSince)}`
              : 'free';
    lines.push(`- ${a.name} (id ${a.id}): ${state}${a.card ? ` · card: ${clipText(a.card, 80)}` : ''}`);
  }
  lines.push('', 'Board:');
  const byColumn = new Map();
  for (const c of snapshot.cards) {
    if (c.column === 'done') continue;
    if (!byColumn.has(c.columnName)) byColumn.set(c.columnName, []);
    byColumn.get(c.columnName).push(c);
  }
  if (!byColumn.size) lines.push('- (no open cards)');
  for (const [name, cards] of byColumn) {
    lines.push(`- ${name}:`);
    for (const c of cards.slice(0, 15)) {
      const extra = [c.runState, c.startedAt ? `started ${minutesAgo(now, c.startedAt)} ago` : ''].filter(Boolean).join(', ');
      lines.push(`  - [${c.id}] ${clipText(c.title, 90)}${extra ? ` (${extra})` : ''}`);
    }
    if (cards.length > 15) lines.push(`  - … and ${cards.length - 15} more`);
  }
  lines.push(
    '',
    'Keep work flowing: give To do cards to free colleagues (move_task to their column, or send_task), check on cards that take too long, review finished ones (move to Done or send back with feedback) and help anyone stuck. Do not start work nobody asked for. If everything is fine, do nothing and end your turn with one short line.',
  );
  return lines.join('\n');
}

module.exports = { MARK, EVERY, cleanConfig, screenTail, formatInbox, formatItem, issues, digest, formatRound };
