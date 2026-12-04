// 用真实采集出来的 WAV 走一遍 transcribe 的请求逻辑（与 main.js 保持一致）
const fs = require('fs');
const path = require('path');

const cfgPath = process.env.CONFIG_PATH || path.join(process.env.HOME || process.env.USERPROFILE, 'AppData/Roaming/面试提词器/settings.json');
const s = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const file = process.argv[2] || 'dev/seg.wav';

const raw = fs.readFileSync(file);
const buf = Buffer.from(raw);

// 与 main.js 中新增的校验保持一致
if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
  console.log('校验失败: 不是有效 WAV');
  process.exit(1);
}
console.log('WAV 校验通过，%d 字节，采样率 %d，声道 %d，位深 %d',
  buf.length, buf.readUInt32LE(24), buf.readUInt16LE(22), buf.readUInt16LE(34));

const base = s.stt.baseUrl.replace(/\/+$/, '');
const form = new FormData();
form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
form.append('model', s.stt.model);
if (s.stt.language) form.append('language', s.stt.language);
form.append('response_format', 'json');

(async () => {
  const t0 = Date.now();
  const res = await fetch(base + '/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + s.stt.apiKey },
    body: form,
  });
  const txt = await res.text();
  console.log('HTTP %d  %dms', res.status, Date.now() - t0);
  console.log('响应:', txt.slice(0, 300));
  console.log('（这段是正弦波不是人声，返回 text 为空是正常的，只要 200 就说明链路通）');
})();
