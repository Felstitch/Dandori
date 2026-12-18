// Writes the phone app icons (public/icons) from electron/icon.png. Run: npx electron scripts/make-pwa-icons.js
const { app, nativeImage } = require('electron');
const fs = require('fs'); const path = require('path');
app.whenReady().then(() => {
  const src = nativeImage.createFromPath(path.join(__dirname, '..', 'electron', 'icon.png'));
  for (const s of [192, 512, 180]) fs.writeFileSync(path.join(__dirname, '..', 'public', 'icons', s === 180 ? 'apple-touch-icon.png' : `icon-${s}.png`), src.resize({ width: s, height: s, quality: 'best' }).toPNG());
  app.quit();
});
