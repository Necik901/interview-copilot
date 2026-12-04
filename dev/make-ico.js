'use strict';

// 把 build/icon.png 转成多尺寸 build/icon.ico（PNG-in-ICO，Vista+ 支持）
const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'build', 'icon.ico');
const SRC = path.join(__dirname, '..', 'build', 'icon.png');

app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(SRC);
  if (img.isEmpty()) {
    console.error('源图片读取失败');
    app.quit();
    return;
  }

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = sizes.map((s) => img.resize({ width: s, height: s, quality: 'best' }).toPNG());

  const count = sizes.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);

  const entries = [];
  const datas = [];
  let offset = 6 + 16 * count;

  sizes.forEach((s, i) => {
    const data = pngs[i];
    const e = Buffer.alloc(16);
    e.writeUInt8(s >= 256 ? 0 : s, 0); // width
    e.writeUInt8(s >= 256 ? 0 : s, 1); // height
    e.writeUInt8(0, 2); // palette
    e.writeUInt8(0, 3); // reserved
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
    datas.push(data);
  });

  fs.writeFileSync(OUT, Buffer.concat([header, ...entries, ...datas]));
  console.log('ico saved:', OUT, fs.statSync(OUT).size, 'bytes, sizes:', sizes.join('/'));
  app.quit();
});
