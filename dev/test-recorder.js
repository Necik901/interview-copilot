'use strict';
/**
 * 回归测试：验证「采集 -> VAD 切句 -> WAV 编码 -> IPC -> 转录接口」这条完整链路。
 * 用合成音频驱动 MicRecorder._handle，不需要真实麦克风。
 *
 * 运行：CONFIG_PATH=dev/test-settings.json npx electron dev/test-recorder.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = process.env.DEBUG_WAV; // 可选：把生成的片段存盘

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'), { query: { mode: 'test' } });
  // 等 renderer 初始化完
  await new Promise((r) => setTimeout(r, 800));

  const script = `
    (async () => {
      const log = [];
      const segs = [];

      // 1) 造一个假的采集器：不碰真实麦克风，直接喂帧
      const rec = new MicRecorder({
        threshold: 0.01,
        silenceMs: 1150,
        minSpeechMs: 380,
        onSegment: (buf, meta) => segs.push({ buf, meta }),
        onLevel: () => {},
        onState: () => {},
      });
      rec.srcRate = 48000;
      rec.chunkMs = (2048 / 48000) * 1000;

      const FRAME = 2048;
      const speechFrame = (amp, i) => {
        const a = new Float32Array(FRAME);
        for (let k = 0; k < FRAME; k++) a[k] = amp * Math.sin((i * FRAME + k) * 0.05);
        return a;
      };
      const silentFrame = () => new Float32Array(FRAME);

      // 1.2 秒「说话」
      for (let i = 0; i < 28; i++) rec._handle(speechFrame(0.25, i));
      // 1.5 秒静音，触发切句
      for (let i = 0; i < 36; i++) rec._handle(silentFrame());

      log.push('切句数量 = ' + segs.length);
      if (!segs.length) return { ok: false, log };

      const s0 = segs[0];
      const b = s0.buf;
      const isAB = b instanceof ArrayBuffer;
      const bytes = isAB ? b.byteLength : (b && b.buffer ? b.buffer.byteLength : -1);
      log.push('payload 类型 = ' + Object.prototype.toString.call(b));
      log.push('payload 字节数 = ' + bytes);
      log.push('时长 = ' + (s0.meta && s0.meta.durationMs) + 'ms');

      // 2) IP 头校验
      let riff = '?', wave = '?';
      if (isAB) {
        const u8 = new Uint8Array(b);
        riff = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
        wave = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
      }
      log.push('头部 = ' + riff + '/' + wave);

      if (${OUT ? 'true' : 'false'}) {
        try {
          window.__dumpWav = Array.from(new Uint8Array(isAB ? b : b.buffer));
        } catch {}
      }

      // 3) 走完整 IPC + 真实接口
      let stt = '';
      try {
        stt = await window.api.stt.transcribe(isAB ? b : b.buffer);
      } catch (e) {
        stt = 'ERR:' + e.message;
      }
      log.push('转录返回 = ' + JSON.stringify(stt));

      const ok = segs.length === 1 && bytes > 2000 && riff === 'RIFF' && wave === 'WAVE' && !String(stt).startsWith('ERR:');
      return { ok, log, bytes };
    })()
  `;

  let out;
  try {
    out = await win.webContents.executeJavaScript(script);
  } catch (e) {
    out = { ok: false, log: ['脚本异常: ' + e.message] };
  }

  console.log('===== 采集链路测试 =====');
  for (const line of out.log || []) console.log('  ' + line);
  console.log('结果:', out.ok ? 'PASS' : 'FAIL');

  if (OUT) {
    try {
      const arr = await win.webContents.executeJavaScript('window.__dumpWav || null');
      if (arr) { fs.writeFileSync(OUT, Buffer.from(arr)); console.log('片段已存:', OUT); }
    } catch {}
  }

  app.exit(out.ok ? 0 : 1);
});
