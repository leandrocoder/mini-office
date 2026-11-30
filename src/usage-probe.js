// Consulta o consumo de cada instalação do Claude e do Codex sem abrir sessão de
// agente. Quem fala com a conta são as próprias CLIs; o app não lê credenciais.
// - Claude: `claude -p /usage` é um comando local (0 turnos, sem custo de modelo).
// - Codex: o método account/rateLimits/read do `codex app-server`.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseClaudeUsage, readCodexWindows } = require('./usage');
const { defaultShell } = require('./platform');

const TIMEOUT = 30000;

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// Instalações = pastas de perfil. O ~/.claude é o perfil padrão e nunca recebe
// CLAUDE_CONFIG_DIR: com ela, o Claude trocaria o ~/.claude.json e o login do
// Keychain por outros, e pareceria deslogado. Nos demais, exigir o .claude.json
// evita que a CLI crie arquivos numa pasta que só tem um nome parecido.
function findInstalls(home, env = {}) {
  let names = [];
  try {
    names = fs.readdirSync(home);
  } catch {}
  const found = new Map();
  const defaultClaude = path.join(home, '.claude');

  const addClaude = (dir) => {
    if (!isDir(dir)) return;
    if (dir !== defaultClaude && !fs.existsSync(path.join(dir, '.claude.json'))) return;
    found.set(path.basename(dir), { account: path.basename(dir), provider: 'claude', dir, isDefault: dir === defaultClaude });
  };
  const addCodex = (dir) => {
    if (!isDir(dir)) return;
    if (!['config.toml', 'auth.json'].some((f) => fs.existsSync(path.join(dir, f)))) return;
    found.set(path.basename(dir), { account: path.basename(dir), provider: 'codex', dir });
  };

  for (const name of names) {
    if (name === '.claude' || name.startsWith('.claude-')) addClaude(path.join(home, name));
    if (name === '.codex' || name.startsWith('.codex-')) addCodex(path.join(home, name));
  }
  if (env.CLAUDE_CONFIG_DIR) addClaude(env.CLAUDE_CONFIG_DIR);
  if (env.CODEX_HOME) addCodex(env.CODEX_HOME);
  return [...found.values()];
}

// Devolve o stdout mesmo com código de saída != 0 (`auth status` sai com 1 quando
// não há login). null = o comando não rodou ou estourou o tempo.
function run(cmd, args, options) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), TIMEOUT);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(signal ? null : out);
    });
  });
}

// O app aberto pelo Finder não herda o PATH do terminal, onde as CLIs estão.
async function loginPath(env) {
  const shell = defaultShell(env);
  const out = await run(shell, ['-lic', 'printf "__MO_PATH__%s__MO_END__" "$PATH"'], { env });
  return out?.match(/__MO_PATH__(.*)__MO_END__/s)?.[1] || env.PATH;
}

function parseJson(text) {
  const start = text?.indexOf('{') ?? -1;
  if (start < 0) return null;
  try {
    // A CLI pode imprimir avisos antes do JSON.
    return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
}

async function probeClaude(install, baseEnv, cwd) {
  const env = { ...baseEnv };
  delete env.CLAUDE_CONFIG_DIR;
  if (!install.isDefault) env.CLAUDE_CONFIG_DIR = install.dir;

  const auth = parseJson(await run('claude', ['auth', 'status'], { env, cwd }));
  if (!auth) return { status: 'error' };
  if (!auth.loggedIn) return { status: 'loggedOut' };
  const who = { email: auth.email, plan: auth.subscriptionType };
  if (auth.authMethod !== 'claude.ai') return { ...who, status: 'noData' };

  const out = await run(
    'claude',
    ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'],
    { env, cwd },
  );
  const windows = parseClaudeUsage(parseJson(out)?.result);
  return Object.keys(windows).length ? { ...who, status: 'ok', windows } : { ...who, status: 'error' };
}

// O app-server fala JSON-RPC, uma mensagem por linha, e fica aberto até ser encerrado.
function probeCodex(install, baseEnv, cwd) {
  return new Promise((resolve) => {
    const child = spawn('codex', ['app-server'], {
      env: { ...baseEnv, CODEX_HOME: install.dir },
      cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const replies = {};
    let buffer = '';
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ status: 'error' }), TIMEOUT);

    const evaluate = () => {
      if (!replies[2] || !replies[3]) return;
      const account = replies[3].result?.account;
      if (!account) return finish({ status: 'loggedOut' });
      const who = { email: account.email, plan: account.planType };
      if (account.type !== 'chatgpt') return finish({ ...who, status: 'noData' });
      const windows = readCodexWindows(replies[2].result?.rateLimits);
      finish(Object.keys(windows).length ? { ...who, status: 'ok', windows } : { ...who, status: 'error' });
    };

    child.on('error', () => finish({ status: 'error' }));
    child.on('close', () => finish({ status: 'error' }));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const msg = parseJson(line);
        if (msg?.id === 2 || msg?.id === 3) replies[msg.id] = msg;
      }
      evaluate();
    });

    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'mini-office', version: '1.0.0' } } });
    send({ method: 'initialized' });
    send({ id: 2, method: 'account/rateLimits/read' });
    send({ id: 3, method: 'account/read', params: { refreshToken: false } });
  });
}

// Consulta tudo em paralelo. onInstalls recebe a lista antes das consultas e
// onResult cada resposta, assim que ela chega.
async function probeAll({ home, env, cwd, onInstalls, onResult }) {
  const installs = findInstalls(home, process.env);
  onInstalls(installs);
  if (!installs.length) return;
  const PATH = await loginPath(env);
  const fullEnv = { ...env, PATH };
  await Promise.all(
    installs.map(async (install) => {
      const probe = install.provider === 'codex' ? probeCodex : probeClaude;
      const result = await probe(install, fullEnv, cwd).catch(() => ({ status: 'error' }));
      onResult(install, result);
    }),
  );
}

module.exports = { findInstalls, probeAll, loginPath };
