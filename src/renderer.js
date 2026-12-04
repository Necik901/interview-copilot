'use strict';

/* ===================================================================
   面试提词器 · 渲染层逻辑
   =================================================================== */

const $ = (sel) => document.querySelector(sel);

/* ---------------- 全局状态 ---------------- */

let settings = null;
let recorder = null;
let listening = false;
let sessionStart = 0;
let timerHandle = null;

let pendingText = '';        // 正在累积、还没定稿的识别文本
let flushTimer = null;
let lastQuestion = '';
let lastAskAt = 0;

let currentQuestion = '';
let currentAnswer = '';
let generating = false;
let useBrowserSTT = false;
let browserRecog = null;

let history = [];            // [{q, a}]
let lastGood = null;         // 上一份有效答案，遇到「不是提问」时用来还原

const STATUS = { idle: '待机中', live: '监听中', speech: '在说话…', think: '组织回答中', err: '出错了' };

const TEST_MODE = new URLSearchParams(location.search).get('mode') === 'test';

/* ---------------- 小工具 ---------------- */

function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast ' + kind; }, 2600);
}

function setStatus(kind, text) {
  const pill = $('#statusPill');
  pill.className = 'status-pill' + (kind ? ' ' + kind : '');
  $('#statusText').textContent = text || STATUS[kind] || '';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function cleanModelText(s) {
  return String(s || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/`{1,3}/g, '')
    .replace(/^—\s*非提问.*$/m, '')
    .trim();
}

/* 把模型输出拆成「正文」和「备料」两块，流式过程中也要能正确拆分 */
function splitAnswer(text) {
  const s = String(text || '');
  // 完整标记：【备料】/ — 备料 —
  const full = s.match(/\n\s*[—\-–]{0,3}\s*【\s*备\s*料\s*】[^\n]*/);
  if (full) {
    return { main: s.slice(0, full.index).trim(), extra: s.slice(full.index + full[0].length) };
  }
  // 流式还没吐完的半个标记，先遮住，避免闪出「【备」这种碎片
  const partial = s.match(/\n\s*[—\-–]{0,3}\s*【[^】]{0,6}$/);
  if (partial) {
    return { main: s.slice(0, partial.index).trim(), extra: '', partial: true };
  }
  return { main: s, extra: '' };
}

function parseExtras(extra) {
  return String(extra || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/^[-—•·*]\s*/, '').trim())
    .filter((l) => l.length > 1);
}

function renderExtras(extra) {
  const box = $('#answerExtra');
  const list = $('#extraList');
  if (!box) return;
  const items = parseExtras(extra);
  if (!items.length) {
    box.hidden = true;
    list.innerHTML = '';
    return;
  }
  list.innerHTML = items.map((t) => '<li>' + escapeHtml(t) + '</li>').join('');
  const label = $('#extraLabel');
  if (label) label.textContent = `备料 · ${items.length} 条（点开看追问）`;
  box.classList.add('collapsed');
  box.hidden = false;
}

function renderAnswerPanel(fullText) {
  const { main, extra } = splitAnswer(fullText);
  const box = $('#answerText');
  const first = !box.dataset.filled;
  box.innerHTML = renderAnswer(main);
  renderExtras(extra);
  // 只在新答案的第一帧把视口拉到顶部；之后不再跟随滚动，
  // 否则长答案流式输出完会停在底部，用户得自己往上翻才能从第一句开始念
  if (first) {
    box.dataset.filled = '1';
    box.scrollTop = 0;
  }
  return main;
}

function renderAnswer(text) {
  const body = cleanModelText(text);
  if (!body) return '';

  const lines = body.split('\n');
  let html = '';
  let para = [];
  let list = [];

  const flushPara = () => {
    if (!para.length) return;
    html += '<p>' + para.map(escapeHtml).join('<br>') + '</p>';
    para = [];
  };
  const flushList = () => {
    if (!list.length) return;
    html += '<ul>' + list.map((x) => '<li>' + escapeHtml(x) + '</li>').join('') + '</ul>';
    list = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    const m = line.match(/^[-•·*]\s+(.*)$/);
    if (m) {
      flushPara();
      list.push(m[1]);
    } else if (!line) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return html;
}

/* ---------------- 初始化 ---------------- */

async function init() {
  settings = await window.api.settings.load();
  fillForm();
  applyUiPrefs(settings.ui);
  bindEvents();
  bindIpc();
  updateMicAvailability();

  if (!settings.llm.apiKey && !TEST_MODE) {
    setTimeout(() => {
      toast('先填一下 DeepSeek API Key，点右上角齿轮', 'warn');
      openSheet('model');
    }, 500);
  }

  if (TEST_MODE) {
    window.__test = {
      ask,
      onTranscript,
      saveSheet,
      onAudioSegment,
      get answer() { return currentAnswer; },
      get question() { return currentQuestion; },
    };
  }
}

function fillForm() {
  const { llm, stt, target, resume, vad, ui } = settings;

  $('#llmBaseUrl').value = llm.baseUrl || '';
  $('#llmApiKey').value = llm.apiKey || '';
  $('#llmModel').value = llm.model || 'deepseek-chat';

  $('#sttMode').value = stt.mode || 'api';
  $('#sttBaseUrl').value = stt.baseUrl || '';
  $('#sttApiKey').value = stt.apiKey || '';
  $('#sttModel').value = stt.model || '';
  toggleSttBox();

  $('#resumeText').value = resume || '';
  $('#resumeCount').textContent = (resume || '').length + ' 字';

  $('#targetRole').value = target.role || '';
  $('#targetCompany').value = target.company || '';
  $('#targetJd').value = target.jd || '';

  $('#audioSource').value = settings.audioSource || 'mic';
  $('#answerLength').value = (settings.answer && settings.answer.length) || 'standard';
  $('#interviewStyle').value = (settings.answer && settings.answer.style) || 'auto';

  $('#vadThreshold').value = vad.threshold;
  $('#vadSilence').value = vad.silenceMs;
  $('#thresholdVal').textContent = Number(vad.threshold).toFixed(3);
  $('#silenceVal').textContent = vad.silenceMs;

  $('#fontSize').value = ui.fontSize || 16;
  $('#opacity').value = ui.opacity || 100;
  $('#fontVal').textContent = ui.fontSize || 16;
  $('#opacityVal').textContent = ui.opacity || 100;
}

function applyUiPrefs(ui) {
  document.documentElement.style.setProperty('--answer-font', (ui.fontSize || 16) + 'px');
  const pin = $('#btnPin');
  if (ui.alwaysOnTop) pin.classList.add('on');
  else pin.classList.remove('on');
}

/* ---------------- 事件绑定 ---------------- */

function bindEvents() {
  // 窗口按钮
  $('#btnMin').onclick = () => window.api.win.minimize();
  $('#btnClose').onclick = () => window.api.win.close();
  $('#btnPin').onclick = async () => {
    const on = await window.api.win.toggleTop();
    $('#btnPin').classList.toggle('on', !!on);
    toast(on ? '窗口已置顶' : '取消置顶');
  };
  $('#btnSettings').onclick = () => openSheet();

  // 抽屉
  $('#btnCloseSheet').onclick = closeSheet;
  $('#overlay').addEventListener('mousedown', (e) => {
    if (e.target === $('#overlay')) closeSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#overlay').hidden) closeSheet();
  });

  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
      document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === t.dataset.tab));
    };
  });

  $('#btnSave').onclick = saveSheet;
  $('#btnReset').onclick = () => {
    if (!confirm('恢复默认设置？简历和 Key 会一起清掉。')) return;
    window.api.settings.save({
      llm: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: '' },
      stt: { mode: 'api', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '', model: 'FunAudioLLM/SenseVoiceSmall' },
    }).then((s) => { settings = s; fillForm(); toast('已恢复默认'); });
  };

  // 麦克风
  $('#btnMic').onclick = toggleMic;

  // 手动输入
  $('#btnSend').onclick = manualAsk;
  $('#manualInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); manualAsk(); }
  });

  // 答案操作
  $('#extraToggle').onclick = () => $('#answerExtra').classList.toggle('collapsed');

  $('#btnCopy').onclick = async () => {
    if (!currentAnswer) return toast('还没有回答可复制');
    // 正文在前，备料附在后面，粘出来就是一份完整的准备稿
    const { main, extra } = splitAnswer(currentAnswer);
    const items = parseExtras(extra);
    const text = items.length ? `${main}\n\n备料：\n${items.map((x) => '· ' + x).join('\n')}` : main;
    await window.api.copy(text);
    toast('已复制，可以直接看稿说');
  };
  $('#btnRegen').onclick = () => {
    if (!currentQuestion) return toast('还没有问题');
    ask(currentQuestion, true);
  };
  $('#btnClearQ').onclick = () => {
    pendingText = '';
    currentQuestion = '';
    lastQuestion = '';
    lastGood = null;
    currentAnswer = '';
    $('#questionText').innerHTML = '<span class="placeholder">开始监听后，听到的提问会自动出现在这里</span>';
    $('#answerText').innerHTML = '<div class="empty-state"><p>听清问题后，这里会给出可以直接念的回答</p></div>';
    renderExtras('');
    $('#answerMeta').textContent = '';
    $('#liveLine').textContent = '';
  };

  // 设置项联动
  $('#sttMode').onchange = toggleSttBox;
  $('#resumeText').addEventListener('input', (e) => {
    $('#resumeCount').textContent = e.target.value.length + ' 字';
  });
  $('#btnPickResume').onclick = pickResume;
  $('#btnTestLLM').onclick = testLLM;
  $('#btnTestSTT').onclick = testSTT;

  $('#vadThreshold').oninput = (e) => {
    $('#thresholdVal').textContent = Number(e.target.value).toFixed(3);
    if (recorder) recorder.setVad({ threshold: Number(e.target.value) });
  };
  $('#vadSilence').oninput = (e) => {
    $('#silenceVal').textContent = e.target.value;
    if (recorder) recorder.setVad({ silenceMs: Number(e.target.value) });
  };
  $('#fontSize').oninput = (e) => {
    $('#fontVal').textContent = e.target.value;
    document.documentElement.style.setProperty('--answer-font', e.target.value + 'px');
  };
  $('#opacity').oninput = (e) => {
    $('#opacityVal').textContent = e.target.value;
    window.api.win.setOpacity(Number(e.target.value));
  };

  // 拖拽文件到简历框
  const ta = $('#resumeText');
  ta.addEventListener('dragover', (e) => { e.preventDefault(); ta.style.borderColor = 'var(--accent)'; });
  ta.addEventListener('dragleave', () => { ta.style.borderColor = ''; });
  ta.addEventListener('drop', async (e) => {
    e.preventDefault();
    ta.style.borderColor = '';
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    try {
      const r = await window.api.resume.parse(f.path);
      ta.value = r.text;
      $('#resumeCount').textContent = r.text.length + ' 字';
      $('#resumeFileInfo').textContent = '已读入 ' + r.fileName;
      $('#resumeFileInfo').className = 'test-result ok';
    } catch (err) {
      toast(err.message, 'warn');
    }
  });
}

function bindIpc() {
  window.api.answer.onChunk((piece) => {
    currentAnswer += piece;
    const box = $('#answerText');
    box.classList.add('streaming');
    renderAnswerPanel(currentAnswer);
  });

  window.api.answer.onDone((full) => {
    if (full && full.length > currentAnswer.length) currentAnswer = full;
    finishAnswer();
  });

  window.api.answer.onError((e) => {
    const title = typeof e === 'string' ? e : e.title || '生成失败';
    const hint = typeof e === 'string' ? '' : e.hint || '';
    generating = false;
    $('#answerText').classList.remove('streaming');
    if (!currentAnswer) {
      renderExtras('');
      $('#answerText').innerHTML =
        `<div class="empty-state">` +
        `<p class="err-title">${escapeHtml(title)}</p>` +
        (hint ? `<p class="err-hint">${escapeHtml(hint)}</p>` : '') +
        `</div>`;
    }
    setStatus(lastQuestion ? 'live' : 'idle', listening ? STATUS.live : STATUS.idle);
    toast(title, 'warn');
  });
}

/* ---------------- 设置抽屉 ---------------- */

function openSheet(tab) {
  $('#overlay').hidden = false;
  if (tab) {
    const btn = document.querySelector(`.tab[data-tab="${tab}"]`);
    if (btn) btn.click();
  }
}
function closeSheet() { $('#overlay').hidden = true; }

function toggleSttBox() {
  const mode = $('#sttMode').value;
  $('#sttApiBox').style.display = mode === 'api' ? '' : 'none';
}

async function saveSheet() {
  const llmKey = $('#llmApiKey').value.trim();
  const sttKey = $('#sttApiKey').value.trim();

  const patch = {
    llm: {
      baseUrl: $('#llmBaseUrl').value.trim() || 'https://api.deepseek.com',
      apiKey: llmKey,
      model: $('#llmModel').value,
    },
    stt: {
      mode: $('#sttMode').value,
      baseUrl: $('#sttBaseUrl').value.trim() || 'https://api.siliconflow.cn/v1',
      apiKey: sttKey,
      model: $('#sttModel').value.trim() || 'FunAudioLLM/SenseVoiceSmall',
    },
    resume: $('#resumeText').value,
    audioSource: $('#audioSource').value,
    answer: { length: $('#answerLength').value, style: $('#interviewStyle').value },
    target: {
      role: $('#targetRole').value.trim(),
      company: $('#targetCompany').value.trim(),
      jd: $('#targetJd').value,
    },
    vad: {
      threshold: Number($('#vadThreshold').value),
      silenceMs: Number($('#vadSilence').value),
    },
    ui: {
      fontSize: Number($('#fontSize').value),
      opacity: Number($('#opacity').value),
    },
  };

  settings = await window.api.settings.save(patch);
  applyUiPrefs(settings.ui);
  if (recorder) recorder.setVad(settings.vad);
  updateMicAvailability();
  closeSheet();

  // 存疑的配置当场提示，别等到面试时才发现用不了
  if (llmKey && !/^sk-/.test(llmKey)) {
    toast('这个 Key 不是 sk- 开头 —— DeepSeek 的 Key 一定以 sk- 开头，多半复制错了', 'warn');
  } else if (llmKey && sttKey && llmKey === sttKey) {
    toast('两处 Key 完全相同。生成和语音识别是两家服务，Key 不该一样', 'warn');
  } else {
    toast('已保存');
  }
}

async function pickResume() {
  try {
    const r = await window.api.resume.pick();
    if (!r) return;
    $('#resumeText').value = r.text;
    $('#resumeCount').textContent = r.text.length + ' 字';
    $('#resumeFileInfo').textContent = '已读入 ' + r.fileName + (r.pages ? `（${r.pages} 页）` : '');
    $('#resumeFileInfo').className = 'test-result ok';
  } catch (e) {
    $('#resumeFileInfo').textContent = e.message;
    $('#resumeFileInfo').className = 'test-result bad';
  }
}

async function testLLM() {
  const el = $('#testLLMResult');
  el.className = 'test-result';
  el.textContent = '测试中…';
  await window.api.settings.save({
    llm: {
      baseUrl: $('#llmBaseUrl').value.trim(),
      apiKey: $('#llmApiKey').value.trim(),
      model: $('#llmModel').value,
    },
  });
  const r = await window.api.test.llm();
  el.className = 'test-result ' + (r.ok ? 'ok' : 'bad');
  el.textContent = r.message;
}

async function testSTT() {
  const el = $('#testSTTResult');
  el.className = 'test-result';
  el.textContent = '测试中…';
  await window.api.settings.save({
    stt: {
      baseUrl: $('#sttBaseUrl').value.trim(),
      apiKey: $('#sttApiKey').value.trim(),
      model: $('#sttModel').value.trim(),
    },
  });
  const r = await window.api.test.stt();
  el.className = 'test-result ' + (r.ok ? 'ok' : 'bad');
  el.textContent = r.message;
}

/* ---------------- 麦克风 ---------------- */

function updateMicAvailability() {
  const mode = (settings && settings.stt.mode) || 'api';
  const btn = $('#btnMic');
  if (mode === 'off') {
    btn.disabled = true;
    $('#micLabel').textContent = '仅手动';
    btn.style.opacity = 0.5;
  } else {
    btn.disabled = false;
    $('#micLabel').textContent = listening ? '停止听' : '开始听';
    btn.style.opacity = 1;
  }
}

async function toggleMic() {
  if (listening) return stopListening();
  return startListening();
}

async function startListening() {
  const mode = settings.stt.mode || 'api';

  if (mode === 'off') {
    toast('当前是「关闭识别」模式，只能手动输入问题', 'warn');
    return;
  }

  if (mode === 'api' && !settings.stt.apiKey) {
    toast('还没配置语音识别 Key', 'warn');
    openSheet('model');
    return;
  }

  try {
    if (mode === 'browser') {
      startBrowserSTT();
    } else {
      recorder = new MicRecorder({
        threshold: settings.vad.threshold,
        silenceMs: settings.vad.silenceMs,
        onSegment: onAudioSegment,
        onLevel: onLevel,
        onState: (s) => { if (s === 'speech') setStatus('live', '在说话…'); },
      });
      await recorder.start({ source: settings.audioSource || 'mic' });
    }

    listening = true;
    sessionStart = Date.now();
    setStatus('live', STATUS.live);
    $('#btnMic').classList.add('recording');
    $('#micLabel').textContent = '停止听';
    startTimer();
    $('#answerText').classList.remove('streaming');
  } catch (e) {
    console.error(e);
    if (e.name === 'NotAllowedError' || e.name === 'NotFoundError') {
      toast('拿不到麦克风权限，检查系统设置里是否允许本应用使用麦克风', 'warn');
    } else {
      toast('麦克风启动失败：' + e.message, 'warn');
    }
    setStatus('idle', STATUS.idle);
  }
}

function stopListening() {
  listening = false;
  if (recorder) {
    try { recorder.stop(); } catch {}
    recorder = null;
  }
  if (browserRecog) {
    try { browserRecog.stop(); } catch {}
    browserRecog = null;
  }
  stopTimer();
  setStatus('idle', STATUS.idle);
  $('#btnMic').classList.remove('recording');
  $('#micLabel').textContent = '开始听';
  $('#liveLine').textContent = '';
  onLevel(0);
}

function onLevel(v) {
  const bars = document.querySelectorAll('#levelMeter span');
  const lit = Math.round(v * bars.length);
  bars.forEach((b, i) => b.classList.toggle('hot', i < lit));
}

let transcribing = 0;
let emptyStreak = 0;      // 连续几段有声音却识别不出字
let emptyWarned = false;
let sttFailStreak = 0;    // 连续几次识别服务报错

async function onAudioSegment(arrayBuffer, meta) {
  // 兼容 ArrayBuffer / Uint8Array 两种形态，取到统一的 ArrayBuffer
  let buf = arrayBuffer;
  if (buf && buf.buffer instanceof ArrayBuffer) buf = buf.buffer;
  if (!(buf instanceof ArrayBuffer)) {
    console.warn('[audio] 收到无效音频片段', arrayBuffer, meta);
    return;
  }
  if (buf.byteLength < 2000) {
    console.warn('[audio] 片段太短，跳过', buf.byteLength, 'bytes', meta);
    return;
  }
  transcribing++;
  setStatus('live', '识别中…');
  try {
    const r = await window.api.stt.transcribe(buf);
    const text = r && r.ok ? r.text : '';
    if (!r || !r.ok) {
      // 识别服务报错：直接说清楚原因，别让音频片段静默消失
      sttFailStreak++;
      if (sttFailStreak === 1 || sttFailStreak % 5 === 0) {
        toast((r && r.error) || '语音识别失败', 'warn');
        if (r && r.hint) console.warn('[stt]', r.hint);
      }
      return;
    }
    sttFailStreak = 0;
    if (text) {
      emptyStreak = 0;
      onTranscript(text);
    } else if (meta && meta.durationMs >= 700) {
      console.warn('[audio] 识别结果为空', meta);
      emptyStreak++;
      if (emptyStreak >= 3 && !emptyWarned) {
        emptyWarned = true;
        toast('连续几段听不出字：把麦克风靠近一点，或到设置里换个识别模型', 'warn');
      }
    }
  } catch (e) {
    toast(e.message, 'warn');
  } finally {
    transcribing--;
    if (listening && transcribing === 0) setStatus('live', STATUS.live);
  }
}

/* 浏览器内置识别（兜底方案） */
function startBrowserSTT() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) throw new Error('当前环境不支持浏览器语音识别，请改用云端接口');

  browserRecog = new SR();
  browserRecog.lang = 'zh-CN';
  browserRecog.continuous = true;
  browserRecog.interimResults = true;

  browserRecog.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) onTranscript(r[0].transcript);
      else interim += r[0].transcript;
    }
    $('#liveLine').textContent = interim || pendingText;
  };

  browserRecog.onerror = (e) => {
    const map = {
      'network': '浏览器识别需要连接 Google 服务器，国内通常失败。建议改用云端接口。',
      'not-allowed': '麦克风权限被拒绝',
      'no-speech': '',
      'aborted': '',
    };
    const msg = map[e.error];
    if (msg) { toast(msg, 'warn'); if (e.error === 'network') stopListening(); }
  };

  browserRecog.onend = () => {
    if (listening && browserRecog) { try { browserRecog.start(); } catch {} }
  };

  browserRecog.start();
}

/* ---------------- 问题识别与生成 ---------------- */

function onTranscript(text) {
  const t = text.trim();
  if (!t || t.length < 2) return;
  pendingText = (pendingText + ' ' + t).trim();
  pendingText = pendingText.slice(-400);
  $('#liveLine').textContent = pendingText;
  scheduleFlush(1150);
}

function scheduleFlush(ms) {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    const q = pendingText.trim();
    if (!q || q.length < 4) return;
    if (q === lastQuestion) return;
    pendingText = '';
    $('#liveLine').textContent = '';
    ask(q);
  }, ms);
}

function manualAsk() {
  const input = $('#manualInput');
  const q = input.value.trim();
  if (!q) return;
  input.value = '';
  ask(q);
}

async function ask(question, isRegen = false) {
  const q = String(question || '').trim();
  if (!q) return;

  if (!settings.llm.apiKey) {
    toast('先填 DeepSeek API Key', 'warn');
    openSheet('model');
    return;
  }

  // 打断上一轮
  if (generating) { try { await window.api.answer.cancel(); } catch {} }

  currentQuestion = q;
  lastQuestion = q;
  lastAskAt = Date.now();
  currentAnswer = '';
  generating = true;

  const qBox = $('#questionText');
  qBox.textContent = q;

  const aBox = $('#answerText');
  aBox.innerHTML = '';
  delete aBox.dataset.filled;
  aBox.classList.add('streaming');
  $('#answerMeta').textContent = '';

  setStatus('think', '组织回答中');

  const t0 = Date.now();
  try {
    const res = await window.api.answer.start({
      question: q,
      resume: settings.resume || '',
      target: settings.target || {},
      history: isRegen ? history.slice(0, -1) : history,
    });
    if (res && res.ok) {
      if (res.text && res.text.length > currentAnswer.length) currentAnswer = res.text;
      finishAnswer(t0);
    }
  } catch (e) {
    generating = false;
    aBox.classList.remove('streaming');
    toast(e.message, 'warn');
  }
}

function finishAnswer(t0) {
  generating = false;
  const aBox = $('#answerText');
  aBox.classList.remove('streaming');
  renderAnswerPanel(currentAnswer);
  aBox.scrollTop = 0; // 念稿从第一句开始

  const notAQuestion = /非提问/.test(currentAnswer);

  if (notAQuestion) {
    // 判断成「不是提问」时，不要把上一题的答案擦掉——
    // 面到一半面试官随口一句「嗯，好的」就可能被切出来，答案没了最要命
    if (lastGood) {
      currentQuestion = lastGood.q;
      $('#questionText').textContent = lastGood.q;
      currentAnswer = lastGood.text;
      renderAnswerPanel(currentAnswer);
      $('#answerMeta').textContent = lastGood.meta;
      setStatus(listening ? 'live' : 'idle', listening ? '这句不像提问，继续听' : STATUS.idle);
    } else {
      aBox.innerHTML = '<div class="empty-state"><p>这段听着不像提问</p><p class="hint">可以不用答，继续听就行</p></div>';
      renderExtras('');
      currentAnswer = '';
      setStatus(listening ? 'live' : 'idle', listening ? STATUS.live : STATUS.idle);
    }
    return;
  }

  if (!currentAnswer.trim()) {
    aBox.innerHTML = '<div class="empty-state"><p>模型没有返回内容</p><p class="hint">再点一次「换一版」试试</p></div>';
    renderExtras('');
  } else {
    // 历史里只留正文，备料不进上下文，避免越滚越长、也避免下一轮重复这些细节
    const mainOnly = splitAnswer(currentAnswer).main;
    const prev = history[history.length - 1];
    if (!prev || prev.q !== currentQuestion) {
      history.push({ q: currentQuestion, a: mainOnly });
      if (history.length > 12) history.shift();
    } else {
      prev.a = mainOnly;
    }
  }

  const mainText = splitAnswer(currentAnswer).main;
  const cost = t0 ? ((Date.now() - t0) / 1000).toFixed(1) + 's' : '';
  const extraCount = parseExtras(splitAnswer(currentAnswer).extra).length;
  const meta = [
    mainText ? mainText.replace(/\s/g, '').length + ' 字' : '',
    extraCount ? `备料 ${extraCount} 条` : '',
    cost,
  ].filter(Boolean).join('  ·  ');
  $('#answerMeta').textContent = meta;

  if (currentAnswer.trim()) {
    lastGood = { q: currentQuestion, meta, text: currentAnswer };
  }

  setStatus(listening ? 'live' : 'idle', listening ? STATUS.live : STATUS.idle);
}

/* ---------------- 计时 ---------------- */

function startTimer() {
  stopTimer();
  timerHandle = setInterval(() => {
    const s = Math.floor((Date.now() - sessionStart) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('#timer').textContent = `${mm}:${ss}`;
  }, 500);
  $('#timer').textContent = '00:00';
}

function stopTimer() {
  if (timerHandle) clearInterval(timerHandle);
  timerHandle = null;
  $('#timer').textContent = '00:00';
}

/* ---------------- 启动 ---------------- */

window.addEventListener('DOMContentLoaded', init);
