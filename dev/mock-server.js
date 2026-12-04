'use strict';

/**
 * 本地 mock 服务：模拟 DeepSeek（OpenAI 兼容）的流式回答 + 语音转录接口，
 * 只用于开发期验证 UI 的流式渲染链路，不参与打包。
 *
 * 用法：node dev/mock-server.js  然后把应用里的接口地址改成 http://127.0.0.1:5599/v1
 */

const http = require('http');

const PORT = 5599;

const ANSWER = `主要是想把技术深度再往上走一层。我现在带一个六个人的小组，做内部数据中台，业务量很稳，但过去一年多架构上没碰到真正难的题，我担心自己停在熟练工的位置上。

- 去年把核心报表任务从 40 分钟压到 4 分钟
- 主导过一次分库分表，扛住了大促 3 倍峰值
- 顺手把发布流程从每周一次改成每天可发

所以更想找一个业务复杂度更高、能碰到真实高并发场景的团队。想请教一下，这个岗位现在最大的技术难点是什么？`;

const server = http.createServer((req, res) => {
  const url = req.url || '';
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    console.log(`[mock] ${req.method} ${url}`);

    if (url.includes('/audio/transcriptions')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: '你为什么想离开现在的公司？' }));
      return;
    }

    if (url.includes('/chat/completions')) {
      let payload = {};
      try { payload = JSON.parse(body); } catch {}

      if (!payload.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '正常' } }] }));
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const chars = Array.from(ANSWER);
      let i = 0;
      const timer = setInterval(() => {
        if (i >= chars.length) {
          res.write('data: [DONE]\n\n');
          clearInterval(timer);
          res.end();
          return;
        }
        const piece = chars.slice(i, i + 3).join('');
        i += 3;
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
      }, 28);

      // 注意：必须监听 res 的 close，监听 req 的 close 会在请求体读完时立刻触发
      res.on('close', () => clearInterval(timer));
      res.flushHeaders();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock server listening on http://127.0.0.1:${PORT}/v1`);
});
