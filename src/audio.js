'use strict';

/**
 * MicRecorder —— 麦克风采集 + 能量 VAD 切句 + WAV 编码
 *
 * 思路：
 *   1. 用 getUserMedia 拿麦克风，AudioContext 按系统默认采样率（常见 48k）采集；
 *   2. 每 ~42ms 一块算 RMS，超过阈值判定为「正在说话」；
 *   3. 保留 300ms 预缓冲，避免第一个字被切掉；
 *   4. 连续静音超过 silenceMs（默认 850ms）且本段有效语音够长 -> 切段；
 *   5. 片段重采样到 16k 单声道、编码成 16bit PCM WAV，交给上层去识别。
 */
class MicRecorder {
  constructor(opts = {}) {
    this.onSegment = opts.onSegment || (() => {});
    this.onLevel = opts.onLevel || (() => {});
    this.onState = opts.onState || (() => {});

    this.threshold = opts.threshold ?? 0.016;
    this.silenceMs = opts.silenceMs ?? 850;
    this.minSpeechMs = opts.minSpeechMs ?? 380;
    this.maxSegmentMs = opts.maxSegmentMs ?? 15000;
    this.prebufferMs = 300;

    this.ctx = null;
    this.stream = null;
    this.proc = null;
    this.gain = null;
    this.running = false;

    this.srcRate = 48000;
    this.chunkMs = 42.67;

    this._reset();
  }

  _reset() {
    this.chunks = [];          // 当前片段的 Float32Array 列表
    this.pre = [];             // 预缓冲
    this.preMax = 8;
    this.speechMs = 0;
    this.silenceMsAcc = 0;
    this.totalMs = 0;
    this.inSpeech = false;
  }

  setVad({ threshold, silenceMs, minSpeechMs } = {}) {
    if (typeof threshold === 'number') this.threshold = threshold;
    if (typeof silenceMs === 'number') this.silenceMs = silenceMs;
    if (typeof minSpeechMs === 'number') this.minSpeechMs = minSpeechMs;
  }

  async start(options = {}) {
    if (this.running) return;
    const source = options.source || 'mic';
    this.source = source;

    this.stream = await acquireAudioStream(source);
    if (!this.stream || !this.stream.getAudioTracks().length) {
      throw new Error(source === 'system' ? '没有抓到系统声音，检查一下是否被其他程序独占' : '没有可用的麦克风');
    }

    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.srcRate = this.ctx.sampleRate;
    this.chunkMs = (2048 / this.srcRate) * 1000;

    const sourceNode = this.ctx.createMediaStreamSource(this.stream);
    this.proc = this.ctx.createScriptProcessor(2048, 1, 1);

    // 输出端接一个 0 增益，避免把采集到的声音再回放到扬声器
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 0;

    this.proc.onaudioprocess = (e) => {
      if (!this.running) return;
      const input = e.inputBuffer.getChannelData(0);
      this._handle(input);
    };

    sourceNode.connect(this.proc);
    this.proc.connect(this.gain);
    this.gain.connect(this.ctx.destination);

    this.running = true;
    this._reset();
    this.onState('listening');
  }

  stop() {
    this.running = false;
    this._flush(true);
    try { this.proc && this.proc.disconnect(); } catch {}
    try { this.gain && this.gain.disconnect(); } catch {}
    try { this.stream && this.stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { this.ctx && this.ctx.close(); } catch {}
    this.proc = null;
    this.gain = null;
    this.stream = null;
    this.ctx = null;
    this._reset();
    this.onLevel(0);
    this.onState('idle');
  }

  _handle(input) {
    // RMS
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);
    this.onLevel(Math.min(1, rms * 12));

    const loud = rms > this.threshold;

    if (!this.inSpeech) {
      if (loud) {
        this.inSpeech = true;
        this.speechMs = this.chunkMs;
        this.silenceMsAcc = 0;
        // 把预缓冲一起带上
        this.chunks = this.pre.slice();
        this.pre = [];
        this.chunks.push(new Float32Array(input));
        this.totalMs = this.chunks.length * this.chunkMs;
        this.onState('speech');
      } else {
        this.pre.push(new Float32Array(input));
        if (this.pre.length > this.preMax) this.pre.shift();
      }
      return;
    }

    // 已在说话中
    this.chunks.push(new Float32Array(input));
    this.totalMs += this.chunkMs;

    if (loud) {
      this.speechMs += this.chunkMs;
      this.silenceMsAcc = 0;
    } else {
      this.silenceMsAcc += this.chunkMs;
    }

    if (this.silenceMsAcc >= this.silenceMs && this.speechMs >= this.minSpeechMs) {
      this._flush(false);
    } else if (this.totalMs >= this.maxSegmentMs) {
      // 说太久（连续讲了一大段），强制切一次
      this._flush(false);
    }
  }

  _flush(force) {
    if (!this.chunks.length) {
      this._reset();
      return;
    }
    const parts = this.chunks;
    this._reset();

    let len = 0;
    for (const p of parts) len += p.length;
    const merged = new Float32Array(len);
    let off = 0;
    for (const p of parts) { merged.set(p, off); off += p.length; }

    const durMs = (len / this.srcRate) * 1000;
    if (durMs < Math.min(this.minSpeechMs, force ? 200 : this.minSpeechMs)) return;

    const down = downsample(merged, this.srcRate, 16000);
    const wav = encodeWav(down, 16000);
    // encodeWav 返回的就是 ArrayBuffer，这里不要取 .buffer（ArrayBuffer 没有 .buffer，
    // 取了会得到 undefined，上层会被静默丢弃 —— 曾经导致「说话有反应但永远识别不出文字」）
    this.onState('listening');
    this.onSegment(wav, { durationMs: Math.round(durMs), sampleRate: 16000 });
  }
}

/* ---------------- 工具函数 ---------------- */

/**
 * 取音频流
 *  mic    —— 物理麦克风：现场面试、或会议外放时用
 *  system —— 系统声音（回环）：线上会议戴耳机时用，能直接听到对方的声音
 */
async function acquireAudioStream(source) {
  if (source === 'system') {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,   // Chromium 要求必须带一路视频才能拿到音频，之后会丢掉
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const audioTracks = stream.getAudioTracks();
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('系统声音捕获失败：这台机器或当前会议软件不支持回环采集，请改回「麦克风」');
    }
    return new MediaStream(audioTracks);
  }

  return await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
}

function downsample(input, from, to) {
  if (to >= from) return input;
  const ratio = from / to;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function encodeWav(samples, sampleRate) {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(offset, s, true);
  }
  return buf;
}

window.MicRecorder = MicRecorder;
