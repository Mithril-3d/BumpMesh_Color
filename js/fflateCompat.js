/*
 * Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * fflateCompat.js — single resolution point for fflate across page (import map),
 * Node test scripts, and Web Workers (which ignore the page's import map).
 * KEEP THE URL IN SYNC with the import map in index.html.
 */
const CDN_FFLATE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js';

let fflateMod;
try {
  fflateMod = await import('fflate');
} catch {
  fflateMod = await import(CDN_FFLATE);
}

export const { zipSync, unzipSync, strToU8, strFromU8 } = fflateMod;
