// 假模型：本机起一个 OpenAI 兼容的对话接口，测试写好它每一次怎么回，DSH 照常走会话、工具和页面。
// 不连外网、不花钱；收到过的每次请求都留着，用来核对“模型到底看到了什么”。
import http from 'node:http';

/**
 * 用法：const model = await startFakeModel(); startDsh({ patch: model.patch }); model.script(...步骤)。
 * 每一步是 { text } 或 { tool, args }，或者一个函数 (请求) => 步骤；步骤用完后一律回一句“好的。”。
 */
export async function startFakeModel() {
  const requests = [], steps = [];
  let serial = 0;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', async () => {
      if (!request.url.endsWith('/chat/completions')) { response.writeHead(404).end(); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      const next = steps.shift() ?? { text: '好的。' }, step = typeof next === 'function' ? await next(body) : next;
      const id = `fake-${++serial}`;
      const send = (delta, finish = null) => response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (step.tool) {
        send({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${serial}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] });
        send({}, 'tool_calls');
      } else { send({ role: 'assistant', content: step.text }); send({}, 'stop'); }
      response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: body.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  // 变量名避开 KEY、TOKEN 这些结尾：startDsh 会把带这些字样的环境变量全去掉，免得误用真凭据。
  process.env.WHALEWING_E2E_FAKE_MODEL = 'fake';
  return {
    requests,
    script(...items) { steps.push(...items); },
    patch: [
      '- id: llm-pi-ai', '  config:', '    providers:', '      fake:', '        displayName: 假模型', '        api: openai-completions',
      `        baseURL: http://127.0.0.1:${server.address().port}/v1`, '        apiKeyEnv: WHALEWING_E2E_FAKE_MODEL', '        models:', '          - id: fake-chat',
      '- id: agent-default-model', '  config:', '    provider: fake', '    model: fake-chat',
    ].join('\n') + '\n',
    async stop() { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); },
  };
}
