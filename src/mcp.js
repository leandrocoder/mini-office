// Servidor MCP mínimo (JSON-RPC por HTTP) para os agentes usarem as ferramentas do
// Mini Office. Só atende o que o Claude Code precisa: initialize, tools/list e tools/call.
const FALLBACK_PROTOCOL = '2025-06-18';

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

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
        const text = await tool.run(params.arguments || {});
        return ok(id, { content: [{ type: 'text', text }] });
      } catch (err) {
        return ok(id, { content: [{ type: 'text', text: err.message }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

module.exports = { handleMessage };
