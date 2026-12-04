(async () => {
  const t0 = Date.now();
  const res = await fetch('http://127.0.0.1:5599/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' },
    body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }], stream: true }),
  });
  console.log('status', res.status, 'body?', !!res.body);
  const reader = res.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '', full = '', n = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') { console.log('DONE at', Date.now() - t0, 'ms'); continue; }
      try {
        const j = JSON.parse(d);
        const p = j.choices?.[0]?.delta?.content || '';
        if (p) { n++; full += p; }
      } catch (e) { console.log('parse err', d.slice(0, 40)); }
    }
  }
  console.log('chunks', n, 'len', full.length);
  console.log('preview:', full.slice(0, 60));
})();
