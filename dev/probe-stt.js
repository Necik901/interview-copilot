// 诊断脚本：直连硅基流动转录接口，判断是「鉴权/参数」问题还是「没采到音」问题
const fs = require('fs');
const path = require('path');
const os = require('os');

const settingsPath = process.env.CONFIG_PATH || path.join(os.homedir(), 'AppData/Roaming/面试提词器/settings.json');
const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
const key = (s.stt && s.stt.apiKey) || '';
const base = ((s.stt && s.stt.baseUrl) || 'https://api.siliconflow.cn/v1').replace(/\/+$/, '');
const model = (s.stt && s.stt.model) || 'FunAudioLLM/SenseVoiceSmall';

console.log('配置文件 :', settingsPath);
console.log('endpoint :', base + '/audio/transcriptions');
console.log('model    :', model);
console.log('key      : 长度 %d, 前缀 %s', key.length, JSON.stringify(key.slice(0, 4)));

function silentWav(sr, sec) {
  const n = sr * sec;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

async function attempt(label, extra) {
  const form = new FormData();
  form.append('file', new Blob([silentWav(16000, 1)], { type: 'audio/wav' }), 'a.wav');
  form.append('model', model);
  for (const [k, v] of Object.entries(extra)) if (v != null) form.append(k, v);
  const t0 = Date.now();
  try {
    const res = await fetch(base + '/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: form,
    });
    const txt = await res.text();
    console.log('\n[%s] HTTP %d  %dms\n  body: %s', label, res.status, Date.now() - t0, txt.slice(0, 300));
    return res.status;
  } catch (e) {
    console.log('\n[%s] 请求异常: %s', label, e.message);
    return -1;
  }
}

(async () => {
  // 只发 file + model，最贴近官方文档
  await attempt('最小参数 file+model', {});
  // 应用当前发的参数
  await attempt('应用参数 +language+response_format', { language: 'zh', response_format: 'json' });
})();
