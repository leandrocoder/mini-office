// Jira Cloud: as issues de um filtro (JQL) viram cards no quadro do escritório.
// O Jira manda no conteúdo: título e descrição vêm de lá e não são editados aqui.
// A única coisa que vai daqui para lá é a coluna, como uma transition:
//   todo                    -> status da categoria To Do
//   agente ou 'me'          -> status da categoria In Progress (fora o de revisão)
//   done                    -> o status de revisão do escritório (padrão "In Review")
// E de lá para cá:
//   To Do                   -> todo
//   In Progress             -> fica na coluna de agente ou 'me' em que estava, senão 'me'
//   status de revisão, Done -> done
// Este arquivo só fala com a API e traduz; o quadro em si fica no main.js.

const DEFAULT_DONE_STATUS = 'In Review';
const FIELDS = ['summary', 'description', 'status', 'updated'];
const PAGE_SIZE = 100;
const MAX_ISSUES = 500;
const TIMEOUT_MS = 20000;

// "empresa", "empresa.atlassian.net" ou a URL inteira viram https://empresa.atlassian.net.
function cleanSite(raw) {
  let text = String(raw || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  text = text.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(text)) return '';
  if (!text.includes('.')) text = `${text}.atlassian.net`;
  return `https://${text}`;
}

const cleanProject = (raw) => {
  const key = String(raw || '').trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,19}$/.test(key) ? key : '';
};

const defaultJql = (project) => `project = ${project} AND assignee = currentUser() AND statusCategory != Done`;

// Config do escritório: { project, jql?, doneStatus? }. Sem projeto e sem JQL, não tem Jira.
function cleanOfficeJira(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const project = cleanProject(raw.project);
  const jql = String(raw.jql || '').trim().slice(0, 2000);
  if (!project && !jql) return null;
  const out = {};
  if (project) out.project = project;
  if (jql) out.jql = jql;
  const done = String(raw.doneStatus || '').trim().slice(0, 60);
  if (done && done.toLowerCase() !== DEFAULT_DONE_STATUS.toLowerCase()) out.doneStatus = done;
  return out;
}

const officeJql = (cfg) => cfg.jql || defaultJql(cfg.project);
const doneStatusOf = (cfg) => cfg?.doneStatus || DEFAULT_DONE_STATUS;
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const issueUrl = (site, key) => `${site}/browse/${encodeURIComponent(key)}`;

// ---------- Status <-> coluna ----------

// Coluna de agente ou 'me': trabalho em andamento.
const isWorkColumn = (column) => column !== 'todo' && column !== 'done';

// Para onde o card vai quando o status no Jira é este. current = coluna atual (ou null, card novo).
function columnFor(status, current, doneStatus) {
  if (sameName(status?.name, doneStatus) || status?.category === 'done') return 'done';
  if (status?.category === 'new') return 'todo';
  return current && isWorkColumn(current) ? current : 'me';
}

// O status atual já combina com a coluna? Então mover não precisa de transition.
const statusMatches = (status, column, doneStatus) => {
  const target = columnFor(status, column, doneStatus);
  return isWorkColumn(column) ? isWorkColumn(target) : target === column;
};

// Escolhe a transition que leva o card ao status da coluna. transitions vem da API.
function pickTransition(transitions, column, doneStatus) {
  const list = (Array.isArray(transitions) ? transitions : []).map((tr) => ({
    id: String(tr.id),
    name: tr.to?.name || tr.name || '',
    category: tr.to?.statusCategory?.key || '',
  }));
  if (column === 'done') return list.find((tr) => sameName(tr.name, doneStatus)) || null;
  if (column === 'todo') return list.find((tr) => tr.category === 'new') || null;
  const working = list.filter((tr) => tr.category === 'indeterminate' && !sameName(tr.name, doneStatus));
  return working.find((tr) => sameName(tr.name, 'In Progress')) || working[0] || null;
}

// ---------- Descrição: ADF (formato do Jira) -> Markdown, só para ler ----------

function inline(nodes) {
  return (nodes || []).map(inlineNode).join('');
}

function inlineNode(node) {
  switch (node?.type) {
    case 'text': {
      let text = node.text || '';
      for (const mark of node.marks || []) {
        if (mark.type === 'code') text = `\`${text}\``;
        else if (mark.type === 'strong') text = `**${text}**`;
        else if (mark.type === 'em') text = `*${text}*`;
        else if (mark.type === 'strike') text = `~~${text}~~`;
        else if (mark.type === 'link' && mark.attrs?.href) text = `[${text}](${mark.attrs.href})`;
      }
      return text;
    }
    case 'hardBreak':
      return '\n';
    case 'mention':
      return node.attrs?.text || '@?';
    case 'emoji':
      return node.attrs?.text || node.attrs?.shortName || '';
    case 'inlineCard':
      return node.attrs?.url || '';
    case 'date':
      return node.attrs?.timestamp ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    case 'status':
      return node.attrs?.text ? `[${node.attrs.text}]` : '';
    default:
      return node?.content ? inline(node.content) : '';
  }
}

const indent = (text, pad) => text.split('\n').map((line, i) => (i === 0 || !line ? line : pad + line)).join('\n');

function block(node) {
  switch (node?.type) {
    case 'paragraph':
      return inline(node.content);
    case 'heading':
      return `${'#'.repeat(Math.min(6, node.attrs?.level || 1))} ${inline(node.content)}`;
    case 'bulletList':
    case 'orderedList': {
      const start = node.attrs?.order || 1;
      return (node.content || [])
        .map((item, i) => {
          const lead = node.type === 'bulletList' ? '- ' : `${start + i}. `;
          return lead + indent(blocks(item.content, '\n'), ' '.repeat(lead.length));
        })
        .join('\n');
    }
    case 'taskList':
      return (node.content || []).map((item) => `- [${item.attrs?.state === 'DONE' ? 'x' : ' '}] ${inline(item.content)}`).join('\n');
    case 'codeBlock':
      return `\`\`\`${node.attrs?.language || ''}\n${(node.content || []).map((x) => x.text || '').join('')}\n\`\`\``;
    case 'blockquote':
    case 'panel':
      return blocks(node.content).split('\n').map((line) => `> ${line}`).join('\n');
    case 'rule':
      return '---';
    case 'table':
      return (node.content || [])
        .map((row, i) => {
          const cells = (row.content || []).map((cell) => blocks(cell.content, ' ').replace(/\|/g, '\\|'));
          const line = `| ${cells.join(' | ')} |`;
          return i === 0 ? `${line}\n|${cells.map(() => ' --- |').join('')}` : line;
        })
        .join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '[anexo]';
    case 'expand':
    case 'nestedExpand':
      return [node.attrs?.title ? `**${node.attrs.title}**` : '', blocks(node.content)].filter(Boolean).join('\n\n');
    default:
      return node?.content ? blocks(node.content) : inlineNode(node);
  }
}

function blocks(nodes, sep = '\n\n') {
  return (nodes || []).map(block).filter((x) => x !== '').join(sep);
}

function adfToMarkdown(doc) {
  if (!doc) return '';
  if (typeof doc === 'string') return doc.trim(); // API v2 / texto puro
  return blocks(doc.content).trim();
}

// Issue da API -> o que o quadro precisa.
function summarizeIssue(site, issue) {
  const f = issue?.fields || {};
  return {
    id: String(issue?.id || ''),
    key: String(issue?.key || ''),
    url: issueUrl(site, issue?.key || ''),
    title: String(f.summary || issue?.key || '').trim(),
    details: adfToMarkdown(f.description),
    status: { name: f.status?.name || '', category: f.status?.statusCategory?.key || '' },
    updated: f.updated || null,
  };
}

// ---------- API ----------

class JiraError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.code = code; // auth, forbidden, notFound, badJql, network, http
    this.status = status;
  }
}

async function request(conn, method, apiPath, body) {
  if (!conn?.site || !conn.email || !conn.token) throw new JiraError('notConnected');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${conn.site}${apiPath}`, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Basic ${Buffer.from(`${conn.email}:${conn.token}`).toString('base64')}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new JiraError('network', err.message);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // corpo que não é JSON (página de erro do proxy, por exemplo)
  }
  if (res.ok) return data;
  const detail = [...(data?.errorMessages || []), ...Object.values(data?.errors || {})].join(' ') || `HTTP ${res.status}`;
  const code = res.status === 401 ? 'auth' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'notFound' : res.status === 400 ? 'badJql' : 'http';
  throw new JiraError(code, detail, res.status);
}

const myself = (conn) => request(conn, 'GET', '/rest/api/3/myself');

async function search(conn, jql) {
  const issues = [];
  let nextPageToken;
  do {
    const page = await request(conn, 'POST', '/rest/api/3/search/jql', {
      jql,
      fields: FIELDS,
      maxResults: PAGE_SIZE,
      ...(nextPageToken ? { nextPageToken } : {}),
    });
    issues.push(...(page?.issues || []));
    nextPageToken = page?.isLast === false || page?.nextPageToken ? page?.nextPageToken : null;
  } while (nextPageToken && issues.length < MAX_ISSUES);
  return issues.map((issue) => summarizeIssue(conn.site, issue));
}

async function getIssue(conn, key) {
  const issue = await request(conn, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(',')}`);
  return summarizeIssue(conn.site, issue);
}

async function transitions(conn, key) {
  const data = await request(conn, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
  return data?.transitions || [];
}

const transition = (conn, key, id) =>
  request(conn, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: String(id) } });

module.exports = {
  DEFAULT_DONE_STATUS,
  JiraError,
  cleanSite,
  cleanProject,
  cleanOfficeJira,
  defaultJql,
  officeJql,
  doneStatusOf,
  issueUrl,
  columnFor,
  statusMatches,
  pickTransition,
  adfToMarkdown,
  summarizeIssue,
  myself,
  search,
  getIssue,
  transitions,
  transition,
};
