(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = new URLSearchParams(location.search).get('q') || '你上一份实习主要做了什么？遇到过最麻烦的问题是什么？';
  window.__test.onTranscript(q);
  for (let i = 0; i < 60; i++) {
    if (window.__test.answer.length > 0 && !document.querySelector('#answerText').classList.contains('streaming')) break;
    await wait(300);
  }
  await wait(1200);
  const raw = window.__test.answer;
  return {
    mainLen: (document.querySelector('#answerText').textContent || '').replace(/\s/g, '').length,
    extraCount: document.querySelectorAll('#extraList li').length,
    hasMark: /【备料】/.test(raw),
    rawLen: raw.length,
    tail: raw.slice(-140),
  };
})()
