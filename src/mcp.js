// Servidor MCP mínimo (JSON-RPC por HTTP) para os agentes usarem as ferramentas do
// Mini Office. Só atende o que o Claude Code precisa: initialize, tools/list e tools/call.
const FALLBACK_PROTOCOL = '2025-06-18';

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

// O que a ferramenta devolveu vira o conteúdo da resposta. Uma ferramenta de extensão pode já
// devolver uma resposta MCP ({ content: [...] }), às vezes em texto e embrulhada mais de uma vez:
// desembrulha, para o agente ler o quadro direto e não JSON dentro de JSON.
function toContent(value) {
  let v = value;
  for (let i = 0; i < 5; i++) {
    if (typeof v === 'string') {
      const t = v.trimStart();
      if (!t.startsWith('{"content"')) break;
      try {
        const parsed = JSON.parse(v);
        if (!Array.isArray(parsed?.content)) break;
        v = parsed;
      } catch {
        break;
      }
    } else if (v && typeof v === 'object' && Array.isArray(v.content)) {
      const only = v.content.length === 1 && v.content[0]?.type === 'text' ? v.content[0].text : null;
      if (typeof only !== 'string') return v.content;
      v = only;
    } else break;
  }
  return [{ type: 'text', text: typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v, null, 1) }];
}

// tools: [{ name, description, inputSchema, run(args) -> texto }]. Se `run` lançar um erro,
// ele volta como erro da ferramenta, para o agente ler o motivo.
// Devolve a resposta, ou null quando a mensagem é uma notificação (não tem resposta).
async function handleMessage(msg, tools) {
  if (!msg || msg.id === undefined || msg.id === null) return null;
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: params?.protocolVersion || FALLBACK_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'mini-office', version: '1.0.0' },
      });
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, {
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case 'tools/call': {
      const tool = tools.find((x) => x.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        return ok(id, { content: toContent(await tool.run(params.arguments || {})) });
      } catch (err) {
        return ok(id, { content: [{ type: 'text', text: err.message }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

module.exports = { toContent, handleMessage };
