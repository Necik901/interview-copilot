// 对比不同参数/模型下的转录延迟与结果，定位「慢」是参数问题还是网络问题
const fs = require('fs');
const path = require('path');
const cfgPath = process.env.CONFIG_PATH || path.join(process.env.HOME || process.env.USERPROFILE, 'AppData/Roaming/面试提词器/settings.json');
const s = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const buf = fs.readFileSync(process.argv[2] || 'dev/speech.wav');
const base = s.stt.baseUrl.replace(/\/+$/, '');

async function run(label, model, extra) {
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'a.wav');
  form.append('model', model);
  for (const [k, v] of Object.entries(extra || {})) if (v != null) form.append(k, v);
  const t0 = Date.now();
  try {
    const res = await fetch(base + '/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + s.stt.apiKey },
      body: form,
    });
    const j = await res.json().catch(() => ({}));
    console.log('%s  HTTP %d  %dms  -> %s', label.padEnd(34), res.status, Date.now() - t0, JSON.stringify(j.text || j).slice(0, 60));
  } catch (e) {
    console.log('%s  异常 %dms  %s', label.padEnd(34), Date.now() - t0, e.message);
  }
}

(async () => {
  console.log('音频: %s (%d 字节, %d 秒)', process.argv[2] || 'dev/speech.wav', buf.length, Math.round(buf.length / 32000));
  await run('SenseVoice 最小参数', 'FunAudioLLM/SenseVoiceSmall', {});
  await run('SenseVoice +response_format', 'FunAudioLLM/SenseVoiceSmall', { response_format: 'json' });
  await run('SenseVoice +language', 'FunAudioLLM/SenseVoiceSmall', { language: 'zh' });
  await run('SenseVoice 全参数(当前用法)', 'FunAudioLLM/SenseVoiceSmall', { language: 'zh', response_format: 'json' });
  await run('Qwen3-ASR-1.7B', 'Qwen/Qwen3-ASR-1.7B', {});
})();
