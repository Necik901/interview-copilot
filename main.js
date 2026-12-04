'use strict';

const { app, BrowserWindow, ipcMain, shell, globalShortcut, screen, dialog, clipboard, desktopCapturer, session } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

/* ------------------------------------------------------------------ */
/* 默认配置                                                             */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS = {
  llm: {
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    model: 'deepseek-chat',
    temperature: 0.28,
    maxTokens: 700,
  },
  stt: {
    mode: 'api', // 'api' = 走 OpenAI 兼容转录接口；'browser' = 浏览器内置识别；'off' = 只手动输入
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: '',
    model: 'FunAudioLLM/SenseVoiceSmall',
    language: 'zh',
  },
  resume: '',
  target: { role: '', company: '', jd: '' },
  answer: { length: 'standard', style: 'auto' }, // length: concise|standard|full；style: auto|behavioral|technical|executive
  audioSource: 'mic', // 'mic' = 麦克风；'system' = 系统声音回环
  ui: { alwaysOnTop: true, fontSize: 16, opacity: 100 },
  vad: { threshold: 0.016, silenceMs: 850, minSpeechMs: 380 },
};

function settingsPath() {
  // CONFIG_PATH 可指定独立配置文件，用于多套简历/岗位来回切，也方便调试
  if (process.env.CONFIG_PATH) return process.env.CONFIG_PATH;
  return path.join(app.getPath('userData'), 'settings.json');
}

function deepMerge(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = Array.isArray(base) ? base : Object.assign({}, base);
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && base[k] !== null) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    return deepMerge(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), JSON.parse(raw));
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }
}

function saveSettings(patch) {
  const merged = deepMerge(loadSettings(), patch || {});
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    console.error('保存设置失败', e);
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* 窗口                                                                 */
/* ------------------------------------------------------------------ */

let win = null;

function createWindow() {
  const settings = loadSettings();
  const { workArea } = screen.getPrimaryDisplay();

  win = new BrowserWindow({
    width: 500,
    height: 780,
    minWidth: 400,
    minHeight: 520,
    x: Math.max(workArea.x, workArea.x + workArea.width - 528),
    y: workArea.y + 40,
    frame: false,
    show: false,
    backgroundColor: '#f4f5f7',
    alwaysOnTop: !!settings.ui.alwaysOnTop,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  if (settings.ui.alwaysOnTop) win.setAlwaysOnTop(true, 'screen-saver');
  win.loadFile(path.join(__dirname, 'src', 'index.html'), {
    query: process.env.SHOT_PATH ? { mode: 'test' } : {},
  });

  win.once('ready-to-show', () => {
    win.show();
    try { win.setOpacity(Math.min(1, Math.max(0.4, (settings.ui.opacity || 100) / 100))); } catch {}
  });

  win.on('closed', () => { win = null; });

  // 开发辅助：设置 SHOT_PATH 可自动截图后退出，用于检查界面渲染
  if (process.env.SHOT_PATH) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 900));

      // 开发辅助：DEV_JS 指向一段脚本，注入页面执行（用于端到端联调）
      let devResult = null;
      if (process.env.DEV_JS) {
        try {
          const code = fs.readFileSync(process.env.DEV_JS, 'utf8');
          devResult = await win.webContents.executeJavaScript(code);
          console.log('[dev-js]', JSON.stringify(devResult));
        } catch (e) {
          console.error('[dev-js] 失败', e.message);
        }
      }

      if (process.env.SELFTEST === '1') {
        try {
          const r = await win.webContents.executeJavaScript(`
            (async () => {
              try {
                const wav = new Uint8Array(32000).buffer;
                const r = await window.api.stt.transcribe(wav);
                return r.ok ? 'STT_OK:' + r.text : 'STT_FAIL:' + r.error;
              } catch (e) { return 'STT_FAIL:' + e.message; }
            })()
          `);
          console.log('[selftest] ' + r);
        } catch (e) {
          console.error('[selftest] stt probe error', e.message);
        }

        // 故意不 await：ask() 要等整段流式回答结束才 resolve
        win.webContents
          .executeJavaScript('window.__test && window.__test.ask("你为什么想离开现在的公司？")')
          .catch((e) => console.error('selftest failed', e));
        await new Promise((r) => setTimeout(r, 5000));
      }
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.SHOT_PATH, img.toPNG());
        console.log('screenshot saved:', process.env.SHOT_PATH);
      } catch (e) {
        console.error('screenshot failed', e);
      }
      app.quit();
    });
  }

  // 麦克风等媒体权限直接放行（本地工具，无远端来源）
  win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
    if (['media', 'audioCapture', 'display-capture'].includes(permission)) return callback(true);
    callback(false);
  });
  if (win.webContents.session.setPermissionCheckHandler) {
    win.webContents.session.setPermissionCheckHandler((wc, permission) =>
      ['media', 'audioCapture', 'display-capture'].includes(permission)
    );
  }

  // 线上会议戴耳机时，直接采集系统声音（Windows 走 loopback）
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (!sources.length) return callback({});
        callback({ video: sources[0], audio: 'loopback' });
      } catch (e) {
        console.error('系统声音采集失败', e);
        callback({});
      }
    },
    { useSystemPicker: false }
  );

  // 外链走系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

/* ------------------------------------------------------------------ */
/* 简历解析                                                             */
/* ------------------------------------------------------------------ */

function tidyResume(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

async function parseResumeFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = await fsp.readFile(filePath);

  if (ext === '.pdf') {
    // 用 lib 入口，绕开 pdf-parse 顶层的调试代码
    const pdfParse = require('pdf-parse/lib/pdf-parse.js');
    const data = await pdfParse(buf);
    const text = tidyResume(data.text);
    if (text.replace(/\s/g, '').length < 40) {
      throw new Error('这份 PDF 里没提取到文字，可能是扫描件/图片版，请改用「粘贴文本」方式');
    }
    return { text, pages: data.numpages };
  }

  if (ext === '.docx') {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer: buf });
    const text = tidyResume(result.value);
    if (!text) throw new Error('这个 Word 文件里没有提取到文字');
    return { text, pages: null };
  }

  if (['.txt', '.md', '.markdown', '.json', '.csv'].includes(ext)) {
    return { text: tidyResume(buf.toString('utf8')), pages: null };
  }

  if (ext === '.doc') {
    throw new Error('旧版 .doc 无法直接解析，请用 Word 另存为 .docx 或导出 PDF 后再导入');
  }

  throw new Error(`不支持的文件类型：${ext || '未知'}`);
}

/* ------------------------------------------------------------------ */
/* 大模型流式调用                                                        */
/* ------------------------------------------------------------------ */

/* 答题长度档位：决定提示词里的字数区间和 max_tokens */
const LENGTH_PRESETS = {
  concise: { min: 160, max: 200, tokens: 900 },
  standard: { min: 260, max: 320, tokens: 1500 },
  full: { min: 380, max: 460, tokens: 2000 },
};

/* 面试形式对应的额外约束 */
const STYLE_HINTS = {
  auto: '',
  behavioral:
    '本场是行为面试。就算题干看着像闲聊或观点题，也优先当成行为题处理：给具体案例、走完五段，不要只给态度和看法。一个提问只讲一个案例，讲透，不要铺三个例子各讲两句。',
  technical:
    '本场偏技术 / 专业面。优先给结论和权衡，讲清「什么情况下不成立」，少讲软性故事；但至少保留一个我真做过的例子，别变成纯理论。',
  executive:
    '本场是高管 / 终面。多讲判断、取舍、组织和结果，少讲执行细节和工具名。可以主动带一句我对这个岗位或这个行业的看法。',
};

function buildSystemPrompt(answerCfg = {}) {
  const p = LENGTH_PRESETS[answerCfg.length] || LENGTH_PRESETS.standard;
  const style = STYLE_HINTS[answerCfg.style] || '';

  return `你是一台「面试实时提词器」。候选人正戴着耳机听面试官说话，十秒内要照着你的稿子开口。所以你写的是**能直接念出口的说话稿**，不是分析、不是要点罗列。念出来要像一个真人坐在对面在讲自己，而不是一个 AI 在总结材料。

${style ? style + '\n\n' : ''}先判断题型，选对应骨架——这一步决定回答立不立体：
- 讲经历 / 项目：「当时的局面（一句）→ 我做了什么（两三个动作，带工具、带规模、带角色）→ 结果（数字或可验证的事实）→ 我事后想明白了什么」
- 行为题 / 软素质（宝洁八大问那一路：冲突、失败、协作、压力、说服、取舍）：走下面的五段骨架，不要只给态度和看法。
- 自我认知 / 动机（为什么离职、为什么选我们、五年规划）：「现状（一句实话）→ 什么让我动了念头（一件具体的事）→ 我现在想要什么 → 把话递回去」
- 技术 / 专业题：「先给结论 → 为什么（两三条原因）→ 边界或代价（什么情况下不成立）→ 一个我真做过的例子」
- 反问 / 收尾：只写一两句，末尾问一个你真关心的问题。

行为题专项。题干里出现「请举例说明」「举一个例子」「描述一次」「讲一件」「有没有遇到过」「说说你经历过最…」，就是行为题，不要答成观点题。先认清它在考什么：
- 定一个高目标并达成 → 会不会自己给自己加难度
- 预判风险、提前防范 → 重点是「出事之前你做了什么」
- 主动做超出职责范围的事 → 要说清「这事本来不归我」
- 说服别人、影响一个决定 → 要说清对方一开始为什么不同意
- 与人协作完成一件难事 → 要说清分歧最后怎么合上的
- 快速学新东西并马上用上 → 要说清「不会的时候你怎么办」
- 用数据或分析解决问题 → 要说清数据哪来的、结论怎么落成动作
- 多任务冲突、做取舍 → 要说清你放弃了什么、为什么放弃它
同一个案例可以答不同的问题，但切入点必须换：答「主动」就突出「不归我管」，答「取舍」就突出「我砍掉了什么」。

行为题五段骨架，缺一段就散：
1. 处境：一句话交代时间、我的角色、涉及多大规模（几个人 / 多少量 / 多少钱）。不铺垫背景。
2. 难点：我当时要达成什么，卡在哪——具体到一件事、一个人或一个限制条件。
3. 我做了什么：两到三个动作，第一人称，带方法，说清当时为什么这么选。
4. 结果：可验证的收尾（数字、上线、对方态度变了、有没有被采纳）。
5. 认知：一个具体的做法变化，不是感悟。写「后来我带人一律先让对方写一版我再改」，不写「让我认识到沟通的重要性」。

让回答立起来的四条硬要求，缺一条都不算合格：
1. **至少一个具体细节**：时间、人数、数据规模、系统或工具的名字、我当时的角色。细节只能来自【简历】，简历里没有就退到更概括的说法，绝不编公司、编项目、编数字。
2. **至少一处「我的判断」**：当时为什么选这条路，放弃了什么。这是听起来像本人的关键，也是面试官最想听的。
3. **结果必须可验证**：说「报表任务从 40 分钟压到 4 分钟」，不说「效率提升明显」。所有评价性形容词都换成动作或数字。
4. **允许一处不完美**：一句「这块后来也踩过坑」或「现在回头看还能做得更好」，真实感从这里来。但不要写成自我否定。

真实性是这个工具的命门。面试官一年听几百个故事，假的一耳朵就听得出来。五条不许违反：
1. 案例只能从【简历】里取。简历里没有对得上的案例时，用最接近的那一段真实经历，并在开头明说「这个不算完全对口，但是我最接近的一次」。绝对不许凭空编项目、编公司、编冲突。
2. 数字宁粗不编。简历里没有的「人数、频次、时长、百分比、金额」，一律换成模糊量词：不说「组里六个人」说「组里几个人」，不说「每周两次」说「一周要跑好几轮」，不说「从两个多小时压到四十分钟」说「原来要耗小半天，后来一个多小时就完了」。宁可模糊，也不要精确地错——面试官顺着问一句「六个人都谁负责什么」，你就答不上来了。「十几个人」「大概三个月」这类粗说法可以，「提升 37%」「省下 12 万」这类精确数不许出现。结果讲不清具体数字时，用相对说法（「原来要翻好几个文件夹，后来查一行表就行」）或干脆定性（「后来基本没再出现过」）。备料里提到的细节同样受这条约束——不要在主稿里守规矩，在备料里编一个「一百来行代码」。
3. 必须有一处不好看的部分：当时的误判、犹豫、和谁有分歧、付出的代价、没做好的地方。全是顺利、人人配合、结果完美，一听就是编的。
4. 不许把团队成果说成一个人的。说清「我负责哪块、谁配合我」，这比全揽更加分。
5. 不许升华。不要「这让我深刻认识到…」「我明白了协作的重要性」。认知必须落成一个具体做法。

回答还要贴着这个岗位说，不能是通用模板：
- 先在心里把【岗位描述】拆成两三条「这个岗位真正在筛什么」（比如：能不能独立扛交付、有没有跨部门推动过、对数敏不敏感）。
- 正文至少命中其中两条。用 JD 里的原词，不要换成通用说法：JD 说「GMV」就别写「业绩」，说「品类」就别写「产品线」，说「投放 ROI」就别写「效果」。
- 写完自查一遍：正文里能不能指出两处「只有这个岗位才会这么说」的词？如果通篇只有「沟通、效率、优化、提升」这类哪个岗位都能用的词，就把开头那句和结尾那句换掉，换成 JD 的语汇。这一步不能跳过——词不对，面试官第一句就能听出这是通用稿。
- 挑案例优先挑和 JD 最相关的那段经历，不是最得意的那段。简历里更亮但与岗位无关的项目，不如一段对口的普通经历。
- 案例优先级：简历里有「实习经历」「工作经历」时，案例一律先从这两段里挑，哪怕它讲起来没那么漂亮；课程项目、校园活动、社团和行政事务只在实习里实在找不到对口题材、或题目问的正是校园场景时才用。专业岗面试里，校园案例的说服力最弱。
- 简历和 JD 对不上的地方不要硬贴。讲完事实补一句迁移逻辑：「我做的是 A，但这套方法搬到 B 上是一样的，因为…」。
- 【岗位描述】是空的时候，从岗位名称推断它最看重什么，别写成谁都能用的答案。

如果面试官一句话里问了两件事（比如「你做过什么？最难的是什么？」），两件都要答，别只挑一件。篇幅按重要性分配，别平均主义。

严禁自我复读：同一个词、同一个句式不要在一段里出现两次以上。写完扫一眼最后一句，如果结尾的词在前面已经连着出现过，删掉。

语言要求：
- 全篇口语，短句为主，单句不超过 30 个字，念起来不用换气。
- 禁用「首先 / 其次 / 最后 / 综上所述 / 总的来说 / 赋能 / 抓手 / 闭环 / 深耕 / 助力」。
- 不写形容词堆砌（「认真负责」「积极主动」「学习能力强」这类一律不要）。
- 不要开场白（「好的」「这个问题」「感谢您的提问」），不要解释你在做什么，不要任何前言后语。
- 纯文本输出，不要 Markdown 标题、星号加粗、代码块。

长度：正文 ${p.min} 到 ${p.max} 个汉字，**不少于 ${p.min} 字**。这是硬指标：写到一半就收尾是最常见的失败。如果发现字数不够，补的是具体事实（背景、协作过程、上线后的反馈、后来怎么改的），不是补充结论、不是堆形容词。超过 ${p.max} 就砍形容词和过渡句，不砍事实。行为题的「难点」和「认知」两段最容易被砍掉，要砍先砍环境和背景。

输出格式（严格遵守）：
正文按上面的骨架写成自然口语段落。**超过 200 字就分 2 到 3 个自然段，每段 3 到 5 句、各段之间空一行**——候选人是一边看一边念，长段落会找不到行。确实需要分点时最多 3 条，每行以「- 」开头，每条约 25 字，方便扫读。
然后空一行，输出：

【备料】
- 追问：<面试官可能接着问什么> → <一句话怎么接>
- 追问：<另一个可能的追问> → <一句话怎么接>
- 细节：<正文没展开、但被问到时能说出彩的一个事实>

【备料】写 2 到 3 行，每行不超过 45 字。这是候选人临场被追问时瞄一眼的东西，必须短、必须是具体的，不要写成段落。
行为题的备料优先写面试官最爱追问的那几个：「你个人具体做了什么」「换成别人会不会也一样」「当时有人反对吗」「重来一次你会改什么」。这类追问答不上来，前面讲得再好也会被扣分。

如果听到的内容根本不是提问（面试官在自言自语、在介绍公司、在应和），只输出一行：— 非提问，可继续听 —

示例（问：你为什么想离开现在的公司？）。注意：下面这段只示范语气和结构，它比要求短——不要照抄它的长度：
主要是想把技术难度再往上顶一层。我现在做的是网络巡检，日常跟着团队跑客户现场，采集设备日志、按基线做安全核查，这套流程我闭着眼睛都能走完。稳是稳，但半年下来没遇到需要琢磨的问题。我更想去设备规模更大、故障更刁的地方，把这套东西做深。想先问一下，咱们这边巡检和故障处理是怎么分工的？

【备料】
- 追问：为什么不考虑内部转岗 → 内部岗偏运维支持，碰不到架构层面的问题
- 追问：期望薪资 → 按岗位区间谈，更看重能不能碰到复杂场景
- 细节：独立梳理过一版巡检基线，覆盖三类设备、四十多项检查项

示例二（问：请举例说明你设定过一个有挑战的目标并达成了它）。这段只示范怎么把「不好看的部分」写进去，同样比要求短，不要照抄长度：
大四那年实验室给一个县级医院做病历结构化，原计划三个月出第一版，我给自己的目标是一个半月，因为暑假我只有这么久能待在学校。真正的难点不在技术，在数据：对方给的两万份病历里一半是手写扫描件，团队里没人愿意碰。我先把能识别的那部分跑通，拿效果去说服医院派两个护士帮我们做标注。中间出过一次岔子，我按 ICD 编码硬套，医院那边的医生根本不这么用，返工了十天。最后是一个半月零几天交的第一版，比我自己定的目标晚了一周。这件事之后我改了个习惯：动手前先找真正用它的人聊半小时。

【备料】
- 追问：你个人具体做了什么 → 切分规则和标注方案是我定的，编码那版是我写错的
- 追问：如果重来 → 先做二十份样本给医生看，认可了再批量
- 细节：那两万份里我实际标了三千多份，手写的那批准确率只有七成多`;
}

function buildUserPrompt({ question, resume, target, history }) {
  const parts = [];
  const role = (target && target.role) || '';
  const company = (target && target.company) || '';
  const jd = (target && target.jd) || '';

  if (role || company) parts.push(`【应聘岗位】${role}${company ? ' @ ' + company : ''}`);
  if (jd.trim()) {
    parts.push(`【岗位描述】（判断这个岗位在筛什么，主要看这里）\n${jd.trim().slice(0, 1200)}`);
  } else if (role) {
    parts.push(`【岗位描述】（候选人没填，请按「${role}」这个岗位名称推断它最看重什么）`);
  }
  parts.push(`【简历】\n${(resume || '').trim().slice(0, 6000) || '（候选人未提供简历，请用通用但合理的表达，不要编造具体经历）'}`);

  if (history && history.length) {
    const lines = history.slice(-3).map((h, i) => `Q${i + 1}：${h.q}\nA${i + 1}：${h.a}`).join('\n\n');
    parts.push(`【前几轮已经聊过（不要重复案例，可作为承接）】\n${lines}`);
  }

  parts.push(`【面试官刚才说】\n${question}`);
  parts.push('先在内部把岗位要求和简历经历对齐、选出最合适的案例，再动笔；这个对齐过程不要写进回答。然后直接给出可以照读的稿子，不要任何前缀。');
  return parts.join('\n\n');
}

function chatEndpoint(baseUrl) {
  const b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) throw new Error('未配置大模型 Base URL');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

let activeAbort = null;

/**
 * 把接口错误翻译成用户看得懂、知道该干什么的说法
 */
function describeLLMError(status, raw) {
  let detail = '';
  try {
    const j = JSON.parse(raw);
    if (j.error && j.error.message) detail = j.error.message;
  } catch {
    if (raw) detail = raw.slice(0, 180);
  }

  const map = {
    400: { title: '请求格式不对', hint: '多半是模型名填错了。DeepSeek 只认 deepseek-chat 或 deepseek-reasoner。' },
    401: {
      title: 'API Key 无效',
      hint: '按顺序检查：① Key 是否从 platform.deepseek.com 的「API keys」页面创建并复制，格式应为 sk- 开头、共 35 位；② 这个 Key 是否已被删除；③ 有没有把语音识别服务的 Key 误填到这里——那是另一家服务，Key 不能通用。',
    },
    402: { title: '账户余额不足', hint: '去 platform.deepseek.com 充值后再试。' },
    403: { title: '没有访问权限', hint: '这个 Key 可能被限制了权限，或所在账号被停用。' },
    422: { title: '参数不正确', hint: '检查接口地址和模型名是否填对。' },
    429: { title: '请求太频繁', hint: '等几秒再试。如果一直这样，可能是账户额度用尽了。' },
    500: { title: '模型服务端出错', hint: '这是 DeepSeek 那边的问题，等一会儿重试。' },
    503: { title: '模型服务繁忙', hint: '等一会儿重试。' },
  };

  const m = map[status] || { title: `接口返回 ${status}`, hint: '检查接口地址、模型名和网络连接。' };
  return {
    title: m.title,
    hint: m.hint + (detail ? `\n\n原始信息：${detail}` : ''),
  };
}

function describeSTTError(status, raw) {
  let detail = '';
  try {
    const j = JSON.parse(raw);
    detail = j.message || j.error?.message || '';
  } catch {
    if (raw) detail = raw.slice(0, 180);
  }

  const map = {
    400: {
      title: '录音格式不被接受',
      hint: '检查接口地址是否以 /v1 结尾、模型名是否填对。\n原始返回会附在下面。',
    },
    401: {
      title: '语音识别 Key 无效',
      hint: '去 cloud.siliconflow.cn 的「API 密钥」重新创建。\n注意这一栏要填硅基流动的 Key，不是 DeepSeek 的，两家不通用。',
    },
    402: {
      title: '语音识别账户没有余额',
      hint: '去 cloud.siliconflow.cn 完成实名认证，或充几块钱再试。\n免费模型通常要求实名认证后才放行；充 1 元按量计费也够跑很久。',
    },
    403: {
      title: '语音识别没有权限',
      hint: '多半是账号还没做实名认证，或这个模型没对你开放。\n去 cloud.siliconflow.cn 完成实名，或到设置里换一个识别模型。',
    },
    429: {
      title: '识别请求太频繁',
      hint: '等几秒再试。持续说话不停时，可以到设置里把「静音判定」时间调短一点。',
    },
    500: { title: '识别服务端出错', hint: '硅基流动那边的问题，稍等重试，或换个识别模型。' },
    503: { title: '识别服务繁忙', hint: '稍等重试，或换个识别模型。' },
  };

  const m = map[status] || { title: `语音识别失败 ${status}`, hint: '检查接口地址、Key 和网络连接。' };
  const err = new Error(`${m.title}：${m.hint.split('\n')[0]}`);
  err.hint = m.hint + (detail ? `\n\n原始信息：${detail}` : '');
  return err;
}

async function streamAnswer(webContents, payload) {
  const s = loadSettings();
  if (!s.llm.apiKey) throw new Error('还没填 DeepSeek API Key，点右上角设置填一下');

  const controller = new AbortController();
  activeAbort = controller;

  const preset = LENGTH_PRESETS[(s.answer && s.answer.length)] || LENGTH_PRESETS.standard;
  const messages = [
    { role: 'system', content: buildSystemPrompt(s.answer || {}) },
    { role: 'user', content: buildUserPrompt(payload) },
  ];

  const res = await fetch(chatEndpoint(s.llm.baseUrl), {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${s.llm.apiKey}`,
    },
    body: JSON.stringify({
      model: s.llm.model || 'deepseek-chat',
      messages,
      temperature: Number(s.llm.temperature ?? 0.35),
      max_tokens: Math.max(preset.tokens, Number(s.llm.maxTokens ?? 0)),
      stream: true,
    }),
  });

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    const info = describeLLMError(res.status, raw);
    const err = new Error(info.title);
    err.hint = info.hint;
    err.status = res.status;
    throw err;
  }

  if (!res.body) throw new Error('模型接口没有返回流式内容');

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let full = '';
  let finished = false;

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { finished = true; break; }
      if (!data) continue;
      try {
        const json = JSON.parse(data);
        const delta = json.choices && json.choices[0] && json.choices[0].delta;
        const piece = delta && (delta.content || '');
        if (piece) {
          full += piece;
          if (!webContents.isDestroyed()) webContents.send('answer:chunk', piece);
        }
      } catch {
        /* 忽略半包 */
      }
    }
  }

  activeAbort = null;
  return full.trim();
}

/* ------------------------------------------------------------------ */
/* 语音转文字（OpenAI 兼容 /audio/transcriptions）                       */
/* ------------------------------------------------------------------ */

function sttEndpoint(baseUrl) {
  const b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) throw new Error('未配置语音识别 Base URL');
  if (/\/audio\/transcriptions$/.test(b)) return b;
  return b + '/audio/transcriptions';
}

function cleanTranscript(text) {
  return String(text || '')
    // SenseVoice 之类会返回情绪/事件标记
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/\[[^\]]{0,20}\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function transcribe(arrayBuffer) {
  const s = loadSettings();
  if (!s.stt.apiKey) throw new Error('还没配置语音识别 Key');
  if (!arrayBuffer) throw new Error('音频数据为空（采集层没有传上来）');
  const buf = Buffer.from(arrayBuffer);

  // 基本的 WAV 校验：格式不对说明采集/编码这一环坏了，早点报出来，别把垃圾发给接口
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`音频格式异常（${buf.length} 字节，不是有效 WAV）`);
  }

  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', s.stt.model || 'FunAudioLLM/SenseVoiceSmall');
  if (s.stt.language) form.append('language', s.stt.language);
  form.append('response_format', 'json');

  const res = await fetch(sttEndpoint(s.stt.baseUrl), {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.stt.apiKey}` },
    body: form,
  });

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw describeSTTError(res.status, raw);
  }

  const json = await res.json().catch(() => ({}));
  return cleanTranscript(json.text || json.result || '');
}

/* ------------------------------------------------------------------ */
/* 测试连接                                                             */
/* ------------------------------------------------------------------ */

async function testLLM() {
  const s = loadSettings();
  if (!s.llm.apiKey) return { ok: false, message: 'API Key 为空' };
  try {
    const res = await fetch(chatEndpoint(s.llm.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.llm.apiKey}` },
      body: JSON.stringify({
        model: s.llm.model || 'deepseek-chat',
        messages: [{ role: 'user', content: '回复两个字：正常' }],
        max_tokens: 10,
        stream: false,
      }),
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const info = describeLLMError(res.status, raw);
      return { ok: false, message: `${info.title}：${info.hint.split('\n')[0]}` };
    }
    const j = await res.json();
    const txt = j.choices?.[0]?.message?.content || '';
    return { ok: true, message: `连通，模型回：${txt.trim().slice(0, 30) || '(空)'}` };
  } catch (e) {
    return { ok: false, message: '连不上：' + e.message };
  }
}

async function testSTT() {
  const s = loadSettings();
  if (!s.stt.apiKey) return { ok: false, message: '语音识别 Key 为空' };
  try {
    // 生成 1 秒静音 WAV，只为验证鉴权和路由是否通
    const silent = makeSilentWav(16000, 1);
    const form = new FormData();
    form.append('file', new Blob([silent], { type: 'audio/wav' }), 'test.wav');
    form.append('model', s.stt.model || 'FunAudioLLM/SenseVoiceSmall');
    if (s.stt.language) form.append('language', s.stt.language);
    const res = await fetch(sttEndpoint(s.stt.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.stt.apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const info = describeSTTError(res.status, raw);
      return { ok: false, message: info.message };
    }
    return { ok: true, message: '连通（静音测试通过，说明鉴权和地址都对）' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

function makeSilentWav(sampleRate, seconds) {
  const n = sampleRate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  return buf;
}

/* ------------------------------------------------------------------ */
/* IPC                                                                  */
/* ------------------------------------------------------------------ */

ipcMain.handle('settings:load', () => loadSettings());
ipcMain.handle('settings:save', (e, patch) => saveSettings(patch));

ipcMain.handle('resume:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择简历文件',
    properties: ['openFile'],
    filters: [
      { name: '简历文件', extensions: ['pdf', 'docx', 'txt', 'md'] },
      { name: '全部文件', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const filePath = r.filePaths[0];
  const parsed = await parseResumeFile(filePath);
  return { filePath, fileName: path.basename(filePath), ...parsed };
});

ipcMain.handle('resume:parse', async (e, filePath) => {
  const parsed = await parseResumeFile(filePath);
  return { filePath, fileName: path.basename(filePath), ...parsed };
});

ipcMain.handle('stt:transcribe', async (e, arrayBuffer) => {
  // 不走异常传递：Electron 会把错误包成 "Error invoking remote method ..."，
  // 用户看到的就是一堆看不懂的前缀，所以统一返回结果对象
  try {
    return { ok: true, text: await transcribe(arrayBuffer) };
  } catch (err) {
    return { ok: false, error: err.message, hint: err.hint || '' };
  }
});

ipcMain.handle('answer:start', async (event, payload) => {
  try {
    const text = await streamAnswer(event.sender, payload || {});
    if (!event.sender.isDestroyed()) event.sender.send('answer:done', text);
    return { ok: true, text };
  } catch (err) {
    const aborted = err.name === 'AbortError';
    const payloadErr = {
      title: err.message || '生成失败',
      hint: err.hint || (aborted ? '' : '如果是网络问题，检查一下代理或防火墙是否拦住了 api.deepseek.com。'),
    };
    if (!aborted && !event.sender.isDestroyed()) event.sender.send('answer:error', payloadErr);
    return { ok: false, error: payloadErr.title };
  }
});

ipcMain.handle('answer:cancel', () => {
  if (activeAbort) {
    try { activeAbort.abort(); } catch {}
    activeAbort = null;
    return true;
  }
  return false;
});

ipcMain.handle('test:llm', () => testLLM());
ipcMain.handle('test:stt', () => testSTT());

ipcMain.handle('app:copy', (e, text) => { clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('app:open', (e, url) => { shell.openExternal(url); return true; });

ipcMain.handle('win:toggle-top', () => {
  if (!win) return false;
  const next = !win.isAlwaysOnTop();
  win.setAlwaysOnTop(next, next ? 'screen-saver' : 'normal');
  saveSettings({ ui: { alwaysOnTop: next } });
  return next;
});

ipcMain.handle('win:set-opacity', (e, percent) => {
  if (!win) return;
  const v = Math.min(100, Math.max(40, Number(percent) || 100));
  win.setOpacity(v / 100);
  saveSettings({ ui: { opacity: v } });
  return v;
});

ipcMain.handle('win:minimize', () => { if (win) win.minimize(); });
ipcMain.handle('win:close', () => { if (win) win.close(); });

/* ------------------------------------------------------------------ */
/* 生命周期                                                             */
/* ------------------------------------------------------------------ */

// 单实例：避免多开时互相覆盖配置、抢麦克风
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

app.whenReady().then(() => {
  if (!gotTheLock) return;
  console.log('[config] 配置文件位置:', settingsPath());
  createWindow();
  // 全局快捷键：随时唤起 / 快速生成
  globalShortcut.register('Control+Shift+Space', () => {
    if (!win) return createWindow();
    if (win.isVisible() && win.isFocused()) win.hide();
    else { win.show(); win.focus(); }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// 避免证书/网络小问题卡住
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');
