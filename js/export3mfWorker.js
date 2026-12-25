/*
 * Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * export3mfWorker.js — dedicated module-worker for 3MF welding, XML generation,
 * and ZIP packaging so the main UI thread never freezes during large 3MF exports.
 */
import {
  build3MFBytes,
  buildMultiColor3MFBytes,
  buildMultiVolume3MFBytes,
} from './exporter.js';

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || msg.cmd !== 'build') return;
  const onProgress = (p, label) => self.postMessage({ type: 'progress', p, label });
  try {
    let zipped;
    if (msg.mode === 'single') {
      zipped = await build3MFBytes(msg.posArr, msg.thumbnailDataUrl, onProgress);
    } else if (msg.mode === 'multicolor') {
      zipped = await buildMultiColor3MFBytes(msg.posArr, msg.triTools, msg.palette, msg.thumbnailDataUrl, onProgress);
    } else if (msg.mode === 'multivolume') {
      zipped = await buildMultiVolume3MFBytes(msg.posArr, msg.triTools, msg.palette, msg.filename, msg.thumbnailDataUrl, onProgress);
    } else {
      throw new Error(`Unknown 3MF worker mode: ${msg.mode}`);
    }
    self.postMessage({ type: 'done', bytes: zipped }, [zipped.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};

self.postMessage({ type: 'ready' });
