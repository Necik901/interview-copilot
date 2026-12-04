'use strict';

// 给打包出来的 exe 写入图标与版本信息（electron-builder 在无签名工具缓存时会跳过这一步）
const { rcedit } = require('rcedit');
const path = require('path');
const fs = require('fs');

const exe = process.argv[2] || path.join(__dirname, '..', 'dist', 'win-unpacked', 'InterviewCopilot.exe');
const ico = path.join(__dirname, '..', 'build', 'icon.ico');

(async () => {
  if (!fs.existsSync(exe)) throw new Error('找不到 exe: ' + exe);
  if (!fs.existsSync(ico)) throw new Error('找不到 ico: ' + ico);

  await rcedit(exe, {
    icon: ico,
    'file-version': '1.0.0.0',
    'product-version': '1.0.0.0',
    'version-string': {
      CompanyName: 'Interview Copilot',
      FileDescription: '面试提词器 - 实时面试辅助',
      ProductName: '面试提词器',
      OriginalFilename: 'InterviewCopilot.exe',
      LegalCopyright: '',
    },
  });
  console.log('icon applied ->', exe);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
