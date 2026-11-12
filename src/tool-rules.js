// Bloqueios de ferramentas. Regras de deny no formato do Claude Code (WebFetch, Bash,
// Read(~/.ssh/**), mcp__servidor...) em dois níveis: as do escritório valem para todos os
// agentes da pasta, e cada agente tem as dele. A sessão recebe a soma pelo --settings.
// Ao contrário de um .claude/settings.json na pasta, que vale para qualquer sessão aberta
// ali, isto permite trancar só um agente.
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

// Regras que valem para este agente: as do escritório mais as dele.
function rulesFor(office, agent) {
  return cleanRules([...(office?.toolRules || []), ...(agent?.toolRules || [])]);
}

// Formato antigo (office.toolRules = { rules, agents }): regras "só para os marcados"
// passam para cada um desses agentes; regras "para todos" ficam no escritório.
// Devolve true se mudou algo.
function migrate(offices, agents) {
  let changed = false;
  for (const [cwd, office] of Object.entries(offices || {})) {
    const old = office?.toolRules;
    if (!old || Array.isArray(old)) continue;
    changed = true;
    const rules = cleanRules(old.rules);
    if (!Array.isArray(old.agents)) {
      if (rules.length) office.toolRules = rules;
      else delete office.toolRules;
      continue;
    }
    delete office.toolRules;
    for (const agent of agents || []) {
      if (agent.cwd === cwd && old.agents.includes(agent.id)) agent.toolRules = cleanRules([...(agent.toolRules || []), ...rules]);
    }
  }
  return changed;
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

module.exports = { cleanRules, rulesFor, migrate, projectDeny, removeFromProject };
