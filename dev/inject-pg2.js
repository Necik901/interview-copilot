(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__test.onTranscript('请举例说明一次你说服别人接受你方案的经历。对方一开始是不同意的，你最后是怎么让他认同的？');
  for (let i = 0; i < 90; i++) {
    if (window.__test.answer.length > 0 && !document.querySelector('#answerText').classList.contains('streaming')) break;
    await wait(300);
  }
  await wait(700);
  return { main: document.querySelector('#answerText').textContent || '' };
})()
