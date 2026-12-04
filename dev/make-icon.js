'use strict';

// 把 dev/icon.html 渲染成 build/icon.png（512x512，带透明通道），供 electron-builder 使用
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true },
  });

  await win.loadFile(path.join(__dirname, 'icon.html'));
  await new Promise((r) => setTimeout(r, 800));

  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  const outDir = path.join(__dirname, '..', 'build');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'icon.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('icon saved:', out, img.getSize());
  app.quit();
});
