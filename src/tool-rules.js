// Bloqueios de ferramentas por agente. Um escritório guarda uma lista de regras de deny
// no formato do Claude Code (WebFetch, Bash, Read(~/.ssh/**), mcp__servidor...) e para
// quem elas valem: todos os agentes da pasta ou só os marcados. A sessão de cada agente
// recebe as regras dele pelo --settings. Ao contrário de um .claude/settings.json na
// pasta, que vale para qualquer sessão aberta ali, isto permite trancar só um agente.
const fs = require('fs');
const path = require('path');

const RULE = /^[\w*().~/\\\-:@ ,.[\]{}=+!?#$%&'"|<>^]{1,300}$/;
const RULES_MAX = 200;

// Texto (uma regra por linha) ou lista -> regras limpas, sem repetir.
function cleanRules(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split('\n');
  const out = [];
  for (const item of list) {
    const rule = String(item).trim();
    if (rule && !rule.startsWith('#') && RULE.test(rule) && !out.includes(rule)) out.push(rule);
  }
  return out.slice(0, RULES_MAX);
}

// office.toolRules: { rules: [...], agents: null (todos) | [ids] }.
function cleanToolRules(raw, agentIds) {
  const rules = cleanRules(raw?.rules);
  if (!rules.length) return null;
  const known = new Set(agentIds);
  const agents = Array.isArray(raw?.agents) ? [...new Set(raw.agents.filter((id) => known.has(id)))] : null;
  return { rules, agents };
}

// Regras que valem para este agente.
function rulesFor(toolRules, agentId) {
  if (!toolRules?.rules?.length) return [];
  if (toolRules.agents && !toolRules.agents.includes(agentId)) return [];
  return toolRules.rules;
}

const projectSettings = (cwd) => path.join(cwd, '.claude', 'settings.json');

// Regras de deny do .claude/settings.json da pasta (que hoje valem para todo mundo ali).
function projectDeny(cwd) {
  try {
    const data = JSON.parse(fs.readFileSync(projectSettings(cwd), 'utf8'));
    return cleanRules(data?.permissions?.deny || []);
  } catch {
    return [];
  }
}

// Tira estas regras do deny do .claude/settings.json da pasta. O resto do arquivo fica.
// Devolve quantas saíram, ou { error }.
function removeFromProject(cwd, rules) {
  const file = projectSettings(cwd);
  let data;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    data = JSON.parse(text);
  } catch {
    return { error: 'unreadable' };
  }
  const deny = data?.permissions?.deny;
  if (!Array.isArray(deny)) return { removed: 0 };
  const drop = new Set(rules);
  const kept = deny.filter((r) => !drop.has(String(r).trim()));
  const removed = deny.length - kept.length;
  if (!removed) return { removed: 0 };
  if (kept.length) data.permissions.deny = kept;
  else delete data.permissions.deny;
  const indent = (text.match(/^[ \t]+/m) || ['  '])[0];
  const tmp = `${file}.mini-office.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, indent) + (text.endsWith('\n') ? '\n' : ''));
  fs.renameSync(tmp, file);
  return { removed };
}

// Ao demitir um agente, ele sai da lista.
function withoutAgent(toolRules, agentId) {
  if (!toolRules?.agents) return toolRules;
  return { ...toolRules, agents: toolRules.agents.filter((id) => id !== agentId) };
}

module.exports = { cleanRules, cleanToolRules, rulesFor, projectDeny, removeFromProject, withoutAgent };
