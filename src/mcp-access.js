// Acesso por agente aos servidores MCP de uma pasta. Um servidor pode ficar liberado para
// todos os agentes do escritório (o normal) ou só para os agentes marcados. Para quem não
// tem acesso, a sessão recebe uma regra de deny (mcp__<servidor>, que tira todas as
// ferramentas dele) e, se o servidor vem do .mcp.json, ele nem conecta.
// Os arquivos da pasta e do perfil do Claude não são alterados.
const fs = require('fs');
const path = require('path');

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// Servidores que uma sessão nesta pasta pode ver: os do .mcp.json (projeto), os do
// ~/.claude.json só desta pasta (local) e os de todas as pastas (usuário), em todos os perfis.
// Devolve [{ name, scope }] sem repetir nome (o escopo mais perto da pasta vence).
function listServers(cwd, claudeJsonFiles) {
  const found = new Map();
  const add = (names, scope) => {
    for (const name of names) if (!found.has(name)) found.set(name, { name, scope });
  };
  add(Object.keys(readJson(path.join(cwd, '.mcp.json'))?.mcpServers || {}), 'project');
  const configs = claudeJsonFiles.map(readJson).filter(Boolean);
  for (const c of configs) add(Object.keys(c.projects?.[cwd]?.mcpServers || {}), 'local');
  for (const c of configs) add(Object.keys(c.mcpServers || {}), 'user');
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const NAME = /^[\w.-]{1,80}$/;

// access: { servidor: [ids dos agentes com acesso] }. Só servidores restritos aparecem.
function cleanAccess(raw, agentIds) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const known = new Set(agentIds);
  for (const [name, ids] of Object.entries(raw)) {
    if (!NAME.test(name) || !Array.isArray(ids)) continue;
    out[name] = [...new Set(ids.filter((id) => known.has(id)))];
  }
  return out;
}

// Servidores que este agente não pode usar.
const deniedFor = (access, agentId) =>
  Object.entries(access || {})
    .filter(([, ids]) => !ids.includes(agentId))
    .map(([name]) => name)
    .sort();

// O que vai no --settings da sessão para bloquear esses servidores.
function blockSettings(denied) {
  if (!denied.length) return {};
  return { deny: denied.map((name) => `mcp__${name}`), disabledMcpjsonServers: denied };
}

// Ao demitir um agente, ele sai das listas.
function withoutAgent(access, agentId) {
  return Object.fromEntries(Object.entries(access || {}).map(([name, ids]) => [name, ids.filter((id) => id !== agentId)]));
}

module.exports = { listServers, cleanAccess, deniedFor, blockSettings, withoutAgent };
