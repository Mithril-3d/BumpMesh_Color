/*
 * Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { zipSync, strToU8 } from './fflateCompat.js';
import { QuantizedPointMap, TolerantPointMap } from './meshIndex.js';

// Array-chunked UTF-8 byte writer: avoids O(N) string concatenation spikes.
function createByteWriter(flushItems = 8192) {
  const enc = new TextEncoder();
  const byteChunks = [];
  let totalBytes = 0;
  let pending = [];
  function flush() {
    if (pending.length === 0) return;
    const b = enc.encode(pending.join(''));
    byteChunks.push(b);
    totalBytes += b.length;
    pending = [];
  }
  function emit(s) {
    pending.push(s);
    if (pending.length >= flushItems) flush();
  }
  function toBytes() {
    flush();
    const out = new Uint8Array(totalBytes);
    let off = 0;
    for (const b of byteChunks) { out.set(b, off); off += b.length; }
    return out;
  }
  return { emit, toBytes };
}

// Reusable 3MF packaging worker (falls back to inline build on init failure).
let _3mfWorker = null;
let _3mfWorkerFailed = false;
function _ensure3mfWorker() {
  if (_3mfWorkerFailed || typeof Worker === 'undefined') return Promise.resolve(null);
  if (_3mfWorker) return Promise.resolve(_3mfWorker);
  return new Promise((resolve) => {
    let w;
    try {
      w = new Worker(new URL('./export3mfWorker.js', import.meta.url), { type: 'module' });
    } catch {
      _3mfWorkerFailed = true;
      resolve(null);
      return;
    }
    const fail = () => {
      _3mfWorkerFailed = true;
      try { w.terminate(); } catch {}
      resolve(null);
    };
    const timer = setTimeout(fail, 10000);
    w.onmessage = (e) => {
      if (e.data && e.data.type === 'ready') {
        clearTimeout(timer);
        w.onmessage = null;
        w.onerror = null;
        _3mfWorker = w;
        resolve(w);
      }
    };
    w.onerror = () => { clearTimeout(timer); fail(); };
  });
}

async function _run3mfInWorker(payload, onProgress) {
  const w = await _ensure3mfWorker();
  if (!w) return null;
  return new Promise((resolve, reject) => {
    const cleanup = () => { w.onmessage = null; w.onerror = null; w.onmessageerror = null; };
    const kill = () => { cleanup(); try { w.terminate(); } catch {} _3mfWorker = null; };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { if (onProgress) onProgress(m.p, m.label); }
      else if (m.type === 'done') { cleanup(); resolve(m.bytes); }
      else if (m.type === 'error') { cleanup(); reject(new Error(m.message)); }
    };
    w.onerror = (e) => { kill(); reject(new Error((e && e.message) || '3MF worker crashed')); };
    w.onmessageerror = () => { kill(); reject(new Error('3MF worker message error')); };
    try {
      w.postMessage({ cmd: 'build', ...payload });
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

/**
 * Trigger a browser download for a binary buffer.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {string} filename
 * @param {string} [mime]
 */
function triggerDownload(buffer, filename, mime = 'application/octet-stream') {
  if (typeof document === 'undefined') return buffer;
  // Safari compatibility: Force application/octet-stream if mime includes '+xml' (e.g. 3MF specification mime).
  // Safari treats '+xml' as a displayable document and attempts to navigate the active tab to the blob URL,
  // triggering "WebKitBlobResource error 1" on large binary archives.
  const safeMime = (mime && mime.includes('+xml')) ? 'application/octet-stream' : (mime || 'application/octet-stream');
  const blob = new Blob([buffer], { type: safeMime });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.rel      = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      if (a.parentNode) document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }, 60000);
  return buffer;
}

/**
 * Decode thumbnail base64 data URL to Uint8Array, with fallback minimal PNG
 * to ensure 3MF files always carry a valid thumbnail.
 */
function decodeThumbnail(dataUrl) {
  if (dataUrl && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
    try {
      const b64 = dataUrl.slice('data:image/png;base64,'.length);
      const binStr = atob(b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      if (bytes.length > 0) return bytes;
    } catch (e) {
      console.warn('[decodeThumbnail] Failed to decode dataUrl:', e);
    }
  }

  // Fallback: 1x1 pixel valid PNG byte array
  // PNG signature + IHDR (1x1 RGBA) + IDAT + IEND
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00,
    0x00, 0x00, 0x04, 0x00, 0x01, 0x27, 0x34, 0x50,
    0x78, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82
  ]);
}

/**
 * Fast binary STL exporter — writes directly from BufferGeometry arrays.
 *
 * Eliminates Three.js STLExporter overhead:
 * - No Mesh/Material creation
 * - No identity matrix multiplication per vertex
 * - No redundant normal recomputation
 * - Bulk Uint8Array.set() instead of per-float DataView calls
 *
 * @param {THREE.BufferGeometry} geometry  – non-indexed with position + normal
 * @param {string} [filename]
 */
export function exportSTL(geometry, filename = 'textured.stl') {
  const posArr = geometry.attributes.position.array;
  const norArr = geometry.attributes.normal
    ? geometry.attributes.normal.array
    : null;
  const triCount = (posArr.length / 9) | 0;

  // Binary STL: 80-byte header + 4-byte tri count + 50 bytes per triangle
  const bufLen = 84 + 50 * triCount;
  const buffer = new ArrayBuffer(bufLen);
  const bytes  = new Uint8Array(buffer);
  const view   = new DataView(buffer);

  // Header: 80 bytes (already zero-filled)
  view.setUint32(80, triCount, true);

  // Reinterpret source arrays as raw bytes for bulk copy
  const posSrc = new Uint8Array(posArr.buffer, posArr.byteOffset, posArr.byteLength);
  const norSrc = norArr
    ? new Uint8Array(norArr.buffer, norArr.byteOffset, norArr.byteLength)
    : null;

  for (let i = 0; i < triCount; i++) {
    const dst    = 84 + i * 50;
    const srcOff = i * 36; // 9 floats * 4 bytes

    if (norSrc) {
      // Normal: copy first vertex normal (12 bytes) — flat shading, all 3 identical
      bytes.set(norSrc.subarray(srcOff, srcOff + 12), dst);
    } else {
      // Compute face normal from cross product
      const b = i * 9;
      const ux = posArr[b+3]-posArr[b], uy = posArr[b+4]-posArr[b+1], uz = posArr[b+5]-posArr[b+2];
      const vx = posArr[b+6]-posArr[b], vy = posArr[b+7]-posArr[b+1], vz = posArr[b+8]-posArr[b+2];
      const nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
      const len = Math.sqrt(nx*nx + ny*ny + nz*nz) || 1;
      view.setFloat32(dst,     nx/len, true);
      view.setFloat32(dst + 4, ny/len, true);
      view.setFloat32(dst + 8, nz/len, true);
    }

    // Vertices: 36 bytes (3 vertices * 3 floats * 4 bytes)
    bytes.set(posSrc.subarray(srcOff, srcOff + 36), dst + 12);

    // Attribute byte count: 0 (already zero-filled)
  }

  triggerDownload(buffer, filename);
}

/**
 * 3MF exporter — builds a ZIP-packaged XML mesh in the Microsoft 3D
 * Manufacturing core format (2015/02).
 *
 * Vertices are deduplicated (positions quantized to 4 decimals, i.e. 0.0001 mm
 * tolerance) so the output is both smaller than binary STL and round-trippable
 * by this project's own 3MF loader.
 *
 * @param {THREE.BufferGeometry} geometry  – non-indexed with position attribute
 * @param {string} [filename]
 */
export async function build3MFBytes(posArr, thumbnailDataUrl = null, onProgress = null) {
  const triCount = (posArr.length / 9) | 0;

  if (onProgress) onProgress(0.82, 'progress.weldingMesh');
  await new Promise(r => setTimeout(r, 0));

  // ── Deduplicate vertices using TolerantPointMap (0.2 µm tolerance) ────────
  // Guarantees zero open edges across cut planes and grid boundaries without collapsing micro-facets
  const welder = new TolerantPointMap(0.0002);
  const triIdx = new Uint32Array(triCount * 3);

  for (let i = 0; i < triCount; i++) {
    for (let j = 0; j < 3; j++) {
      const b = i * 9 + j * 3;
      triIdx[i * 3 + j] = welder.getOrSet(posArr[b], posArr[b + 1], posArr[b + 2]);
    }
  }

  const uniqueXYZ = welder.uniqueXYZ;
  const vertCount = uniqueXYZ.length / 3;

  if (onProgress) onProgress(0.88, 'progress.building3mf');
  await new Promise(r => setTimeout(r, 0));

  // ── Build 3dmodel.model XML as Uint8Array chunks ─────────────────────────
  const thumbBytes = decodeThumbnail(thumbnailDataUrl);
  const { emit, toBytes } = createByteWriter();

  emit(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" ' +
    'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n' +
    '<metadata name="Application">BumpMesh Color</metadata>\n' +
    (thumbBytes ? '<metadata name="Thumbnail">/Metadata/thumbnail.png</metadata>\n' : '') +
    '<resources>\n' +
    '<object id="1" type="model">\n' +
    '<mesh>\n' +
    '<vertices>\n'
  );

  // Vertices: trim trailing zeros to keep the file compact.
  const fmt = (n) => {
    const r = Math.round(n * 1000) / 1000;
    return r === 0 ? '0' : String(r);
  };
  for (let i = 0; i < vertCount; i++) {
    const b = i * 3;
    emit(
      `        <vertex x="${fmt(uniqueXYZ[b])}" y="${fmt(uniqueXYZ[b+1])}" z="${fmt(uniqueXYZ[b+2])}"/>\n`
    );
  }

  emit('      </vertices>\n      <triangles>\n');

  // Triangles: drop degenerate faces (indices collapsed by dedup)
  const seenFaces = new Set();
  const canBitPack = vertCount < 2000000;
  for (let i = 0; i < triCount; i++) {
    const v1 = triIdx[i * 3];
    const v2 = triIdx[i * 3 + 1];
    const v3 = triIdx[i * 3 + 2];
    if (v1 === v2 || v2 === v3 || v3 === v1) continue;

    // Directed cyclic deduplication: preserves legitimate back-to-back opposite facing triangles
    let a = v1, b = v2, c = v3;
    if (b < a && b < c) { const t = a; a = b; b = c; c = t; }
    else if (c < a && c < b) { const t = c; c = b; b = a; a = t; }
    const faceKey = canBitPack
      ? ((BigInt(a) << 42n) | (BigInt(b) << 21n) | BigInt(c))
      : `${a},${b},${c}`;
    if (seenFaces.has(faceKey)) continue;
    seenFaces.add(faceKey);

    emit(`        <triangle v1="${v1}" v2="${v2}" v3="${v3}"/>\n`);
  }

  // Calculate mesh bounding box to determine optimal bed placement transform
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const b = i * 3;
    const x = uniqueXYZ[b], y = uniqueXYZ[b + 1], z = uniqueXYZ[b + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  let tx = 0, ty = 0, tz = 0;
  if (minX < 20 || minY < 20 || (minX < 0 && maxX > 0)) {
    tx = 125.0 - cx;
    ty = 125.0 - cy;
  }
  if (minZ < -0.001) {
    tz = -minZ;
  }

  emit(
    '</triangles>\n' +
    '</mesh>\n' +
    '</object>\n' +
    '</resources>\n' +
    `<build>\n<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${fmt(tx)} ${fmt(ty)} ${fmt(tz)}"/>\n</build>\n` +
    '</model>\n'
  );
  const modelBytes = toBytes();

  // ── Static package files ─────────────────────────────────────────────────
  let contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n';
  if (thumbBytes) {
    contentTypesXml += '<Default Extension="png" ContentType="image/png"/>\n';
  }
  contentTypesXml += '</Types>\n';

  let relsXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n';
  if (thumbBytes) {
    relsXml +=
      '<Relationship Target="/Metadata/thumbnail.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>\n' +
      '<Relationship Target="/Metadata/plate_1.png" Id="rel-3" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-middle"/>\n' +
      '<Relationship Target="/Metadata/plate_1_small.png" Id="rel-4" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-small"/>\n';
  }
  relsXml += '</Relationships>\n';
  // ── Zip (PNG thumbnails stored uncompressed: already PNG-compressed) ─────
  const zipFiles = {
    '[Content_Types].xml': strToU8(contentTypesXml),
  };
  if (thumbBytes) {
    const pngStored = [thumbBytes, { level: 0 }];
    zipFiles['Metadata/thumbnail.png']       = pngStored;
    zipFiles['Metadata/thumbnail_small.png'] = pngStored;
    zipFiles['Metadata/plate_1.png']         = pngStored;
    zipFiles['Metadata/plate_1_small.png']   = pngStored;
  }
  zipFiles['_rels/.rels']      = strToU8(relsXml);
  zipFiles['3D/3dmodel.model'] = modelBytes;

  if (onProgress) onProgress(0.93, 'progress.packaging3mf');
  await new Promise(r => setTimeout(r, 0));

  const zipped = zipSync(zipFiles, { level: 1 });

  if (onProgress) onProgress(0.99, 'progress.done');
  return zipped;
}

export async function export3MF(geometry, filename = 'textured.3mf', thumbnailDataUrl = null, onProgress = null) {
  const posArr = geometry.attributes.position.array;
  const zipped = await _run3mfInWorker({ mode: 'single', posArr, thumbnailDataUrl }, onProgress)
    ?? await build3MFBytes(posArr, thumbnailDataUrl, onProgress);
  return triggerDownload(
    zipped,
    filename,
    'application/octet-stream'
  );
}


/**
 * Encode toolhead ID into the TriangleSelector nibble-packed serialization
 * required by PrusaSlicer (slic3rpe:mmu_segmentation) and Bambu Studio (paint_color).
 *
 * Leaf encoding for unsplit triangle (split = 0):
 *   Tool 1 -> '4'
 *   Tool 2 -> '8'
 *   Tool 3 -> '0C'
 *   Tool 4 -> '1C'
 *   Tool K -> (K - 3).toString(16).toUpperCase() + 'C'
 */
export function encodeTrianglePaint(toolId) {
  if (toolId <= 0) return '0';
  if (toolId === 1) return '4';
  if (toolId === 2) return '8';
  return (toolId - 3).toString(16).toUpperCase() + 'C';
}

/**
 * Multi-material 3MF exporter — builds a single watertight solid mesh with
 * per-triangle tool/color attributes (facet painting) compatible with PrusaSlicer,
 * Bambu Studio, and OrcaSlicer.
 *
 * Slicing a single watertight manifold guarantees:
 * - No "multipart object detected" prompt
 * - 0 open edges, 0 non-manifold warnings (1 unified solid shell)
 * - Perfect 1st-layer bed contact (no "nothing to extrude on first layer" error)
 * - Automatic tool changes and multi-color perimeters/infill
 *
 * @param {THREE.BufferGeometry} geometry - Displaced watertight solid mesh
 * @param {Int32Array|Array<number>} triTools - Tool ID (1..K) for each triangle
 * @param {Array<{ id: number, color: number[], hex: string, toolId: number }>} palette
 * @param {string} [filename]
 * @param {string} [thumbnailDataUrl]
 */
export async function buildMultiColor3MFBytes(posArr, triTools, palette, thumbnailDataUrl = null, onProgress = null) {
  const thumbBytes = decodeThumbnail(thumbnailDataUrl);
  const { emit, toBytes } = createByteWriter();

  const fmt = (n) => {
    const r = Math.round(n * 1000) / 1000;
    return r === 0 ? '0' : String(r);
  };

  const triCount = (posArr.length / 9) | 0;

  if (onProgress) onProgress(0.82, 'progress.weldingMesh');
  await new Promise(r => setTimeout(r, 0));

  // Deduplicate vertices using TolerantPointMap (0.2 µm tolerance)
  const welder = new TolerantPointMap(0.0002);
  const triIdx = new Uint32Array(triCount * 3);

  for (let i = 0; i < triCount; i++) {
    for (let j = 0; j < 3; j++) {
      const b = i * 9 + j * 3;
      triIdx[i * 3 + j] = welder.getOrSet(posArr[b], posArr[b + 1], posArr[b + 2]);
    }
  }

  const uniqueXYZ = welder.uniqueXYZ;
  const vertCount = uniqueXYZ.length / 3;

  if (onProgress) onProgress(0.88, 'progress.building3mf');
  await new Promise(r => setTimeout(r, 0));

  emit(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" ' +
    'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ' +
    'xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n' +
    '  <metadata name="slic3rpe:MmPaintingVersion">1</metadata>\n' +
    '  <metadata name="Application">BumpMesh Color</metadata>\n' +
    (thumbBytes ? '  <metadata name="Thumbnail">/Metadata/thumbnail.png</metadata>\n' : '') +
    '  <resources>\n'
  );

  // Mesh geometry object
  const meshObjectId = 1;
  const volumeObjectId = 2;
  const rootObjectId = 3;

  emit(`    <object id="${meshObjectId}">\n`);
  emit('      <mesh>\n        <vertices>\n');

  for (let i = 0; i < vertCount; i++) {
    const b = i * 3;
    emit(`          <vertex x="${fmt(uniqueXYZ[b])}" y="${fmt(uniqueXYZ[b+1])}" z="${fmt(uniqueXYZ[b+2])}"/>\n`);
  }

  emit('        </vertices>\n        <triangles>\n');

  // Stream PrusaSlicer 3.0+ facet annotation JSON directly into UTF-8 chunks
  // (avoids allocating millions of JS objects + giant JSON.stringify spike).
  const facetJsonWriter = createByteWriter();
  facetJsonWriter.emit('[{"mmSegmentationFacets":[');

  const seenFacesMulti = new Set();
  const canBitPack = vertCount < 2000000;
  let validTriIdx = 0;

  for (let i = 0; i < triCount; i++) {
    const v1 = triIdx[i * 3];
    const v2 = triIdx[i * 3 + 1];
    const v3 = triIdx[i * 3 + 2];
    if (v1 === v2 || v2 === v3 || v3 === v1) continue;

    // Directed cyclic deduplication: preserves legitimate back-to-back opposite facing triangles
    let a = v1, b = v2, c = v3;
    if (b < a && b < c) { const t = a; a = b; b = c; c = t; }
    else if (c < a && c < b) { const t = c; c = b; b = a; a = t; }
    const faceKey = canBitPack
      ? ((BigInt(a) << 42n) | (BigInt(b) << 21n) | BigInt(c))
      : `${a},${b},${c}`;
    if (seenFacesMulti.has(faceKey)) continue;
    seenFacesMulti.add(faceKey);

    const toolId = (triTools && triTools[i]) ? triTools[i] : 1;
    const paintCode = encodeTrianglePaint(toolId);
    emit(
      `          <triangle v1="${v1}" v2="${v2}" v3="${v3}" slic3rpe:mmu_segmentation="${paintCode}" paint_color="${paintCode}"/>\n`
    );
    facetJsonWriter.emit(
      (validTriIdx > 0 ? ',' : '') + `{"triangle":${validTriIdx},"dividing":"${paintCode}"}`
    );
    validTriIdx++;
  }

  facetJsonWriter.emit(`],"mmSegmentationFacetsVersion":1,"id":${volumeObjectId}}]`);
  const facetsAnnotationBytes = facetJsonWriter.toBytes();

  emit('        </triangles>\n      </mesh>\n    </object>\n');

  // Calculate mesh bounding box to determine optimal bed placement transform
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const b = i * 3;
    const x = uniqueXYZ[b], y = uniqueXYZ[b + 1], z = uniqueXYZ[b + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  let tx = 0, ty = 0, tz = 0;
  if (minX < 20 || minY < 20 || (minX < 0 && maxX > 0)) {
    tx = 125.0 - cx;
    ty = 125.0 - cy;
  }
  if (minZ < -0.001) {
    tz = -minZ;
  }

  emit(
    `    <object id="${volumeObjectId}" name="BumpMesh_Color">\n` +
    '      <components>\n' +
    `        <component objectid="${meshObjectId}"/>\n` +
    '      </components>\n' +
    '    </object>\n' +
    `    <object id="${rootObjectId}" name="BumpMesh_Color">\n` +
    '      <components>\n' +
    `        <component objectid="${volumeObjectId}"/>\n` +
    '      </components>\n' +
    '    </object>\n' +
    '  </resources>\n' +
    '  <build>\n' +
    `    <item objectid="${rootObjectId}" transform="1 0 0 0 1 0 0 0 1 ${fmt(tx)} ${fmt(ty)} ${fmt(tz)}"/>\n` +
    '  </build>\n' +
    '</model>\n'
  );
  const modelBytes = toBytes();

  // Bambu Studio & OrcaSlicer config
  const bambuConfigXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<config>\n' +
    `  <object id="${rootObjectId}">\n` +
    '    <metadata key="name" value="BumpMesh_Color"/>\n' +
    '  </object>\n' +
    '</config>\n';

  // Static package files
  let contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n' +
    '<Default Extension="config" ContentType="text/xml"/>\n' +
    '<Default Extension="json" ContentType="application/json"/>\n';
  if (thumbBytes) {
    contentTypesXml += '<Default Extension="png" ContentType="image/png"/>\n';
  }
  contentTypesXml += '</Types>\n';

  let relsXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n';
  if (thumbBytes) {
    relsXml +=
      '<Relationship Target="/Metadata/thumbnail.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>\n' +
      '<Relationship Target="/Thumbnails/thumbnail.png" Id="rel-2-spec" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>\n' +
      '<Relationship Target="/Auxiliaries/.thumbnails/thumbnail_3mf.png" Id="rel-2-bambu" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>\n' +
      '<Relationship Target="/Metadata/plate_1.png" Id="rel-3" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-middle"/>\n' +
      '<Relationship Target="/Metadata/plate_1_small.png" Id="rel-4" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-small"/>\n';
  }
  relsXml +=
    '<Relationship Target="/Metadata/model_settings.config" Id="rel-5" Type="http://schemas.bambulab.com/package/2021/model_settings"/>\n' +
    '</Relationships>\n';

  const zipFiles = {
    '[Content_Types].xml': strToU8(contentTypesXml),
  };

  if (thumbBytes) {
    const pngStored = [thumbBytes, { level: 0 }];
    zipFiles['Metadata/thumbnail.png']                       = pngStored;
    zipFiles['Metadata/thumbnail_small.png']                 = pngStored;
    zipFiles['Thumbnails/thumbnail.png']                     = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_3mf.png']    = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_middle.png'] = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_small.png']  = pngStored;
    zipFiles['Metadata/plate_1.png']                         = pngStored;
    zipFiles['Metadata/plate_1_small.png']                   = pngStored;
  }

  zipFiles['_rels/.rels']                              = strToU8(relsXml);
  zipFiles['Metadata/model_settings.config']           = strToU8(bambuConfigXml);
  zipFiles['Metadata/Slic3r_facets_annotation.json']   = facetsAnnotationBytes;
  zipFiles['3D/3dmodel.model']                         = modelBytes;

  if (onProgress) onProgress(0.93, 'progress.packaging3mf');
  await new Promise(r => setTimeout(r, 0));

  const zipped = zipSync(zipFiles, { level: 1 });

  if (onProgress) onProgress(0.99, 'progress.done');
  return zipped;
}

export async function exportMultiColor3MF(geometry, triTools, palette, filename = 'textured_multicolor.3mf', thumbnailDataUrl = null, onProgress = null, options = null) {
  if (options && options.multiVolume) {
    return exportMultiVolume3MF(geometry, triTools, palette, filename, thumbnailDataUrl, onProgress);
  }
  const posArr = geometry.attributes.position.array;
  const zipped = await _run3mfInWorker({ mode: 'multicolor', posArr, triTools, palette, thumbnailDataUrl }, onProgress)
    ?? await buildMultiColor3MFBytes(posArr, triTools, palette, thumbnailDataUrl, onProgress);
  return triggerDownload(
    zipped,
    filename,
    'application/octet-stream'
  );
}

/**
 * Multi-volume (multi-part) 3MF exporter for Interleaved / Weave Tube meshes.
 *
 * Instead of triangle-level MMU painting (slic3rpe:mmu_segmentation) — where
 * PrusaSlicer's painting engine projects painted horizontal faces vertically across
 * adjacent layers and distorts flat layers next to woven layers — this groups
 * watertight per-layer solids by tool ID into separate volumes inside a single
 * assembly object with explicit per-volume `extruder` assignments in
 * `Metadata/Slic3r_PE_model.config` (PrusaSlicer / OrcaSlicer) and
 * `Metadata/model_settings.config` (Bambu Studio / OrcaSlicer).
 */
export async function buildMultiVolume3MFBytes(posArr, triTools, palette, filename = 'textured_multicolor.3mf', thumbnailDataUrl = null, onProgress = null) {
  const thumbBytes = decodeThumbnail(thumbnailDataUrl);
  const { emit, toBytes } = createByteWriter();

  const fmt = (n) => {
    const r = Math.round(n * 1000) / 1000;
    return r === 0 ? '0' : String(r);
  };
  const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const triCount = (posArr.length / 9) | 0;

  if (onProgress) onProgress(0.82, 'progress.weldingMesh');
  await new Promise(r => setTimeout(r, 0));

  // Bucket triangle indices by toolId (preserving palette order first, then any extra tools)
  const toolOrder = [];
  const toolBuckets = new Map();
  if (Array.isArray(palette)) {
    for (const p of palette) {
      const tid = p?.toolId;
      if (tid != null && !toolBuckets.has(tid)) {
        toolOrder.push(tid);
        toolBuckets.set(tid, []);
      }
    }
  }
  for (let i = 0; i < triCount; i++) {
    const tid = (triTools && triTools[i]) ? triTools[i] : 1;
    let bucket = toolBuckets.get(tid);
    if (!bucket) {
      bucket = [];
      toolBuckets.set(tid, bucket);
      toolOrder.push(tid);
    }
    bucket.push(i);
  }

  // Weld vertices independently per tool so adjacent layers of different tools never
  // share coplanar vertices (prevents non-manifold edges and cross-tool interference).
  const volumes = [];
  let totalVerts = 0;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (const tid of toolOrder) {
    const bucket = toolBuckets.get(tid);
    if (!bucket || bucket.length === 0) continue;

    // Fast zero-allocation quantized welding (0.1 um grid): weave tube outputs exact
    // Math.fround shared coordinates per layer, so 27-cell tolerant lookup is unnecessary.
    const estVerts = Math.max(256, (bucket.length * 0.6) | 0);
    const welder = new QuantizedPointMap(1e4, estVerts);
    let uCap = estVerts * 3;
    let uXYZ = new Float32Array(uCap);
    let vCount = 0;
    const validTris = new Uint32Array(bucket.length * 3);
    let validTriLen = 0;

    for (let k = 0; k < bucket.length; k++) {
      const ti = bucket[k];
      const b0 = ti * 9;
      let v0, v1, v2;
      {
        const x = posArr[b0], y = posArr[b0 + 1], z = posArr[b0 + 2];
        v0 = welder.getOrSet(x, y, z, vCount);
        if (welder.inserted) {
          const off = vCount * 3;
          if (off + 3 > uCap) { uCap *= 2; const n = new Float32Array(uCap); n.set(uXYZ); uXYZ = n; }
          uXYZ[off] = x; uXYZ[off + 1] = y; uXYZ[off + 2] = z;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          vCount++;
        }
      }
      {
        const x = posArr[b0 + 3], y = posArr[b0 + 4], z = posArr[b0 + 5];
        v1 = welder.getOrSet(x, y, z, vCount);
        if (welder.inserted) {
          const off = vCount * 3;
          if (off + 3 > uCap) { uCap *= 2; const n = new Float32Array(uCap); n.set(uXYZ); uXYZ = n; }
          uXYZ[off] = x; uXYZ[off + 1] = y; uXYZ[off + 2] = z;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          vCount++;
        }
      }
      {
        const x = posArr[b0 + 6], y = posArr[b0 + 7], z = posArr[b0 + 8];
        v2 = welder.getOrSet(x, y, z, vCount);
        if (welder.inserted) {
          const off = vCount * 3;
          if (off + 3 > uCap) { uCap *= 2; const n = new Float32Array(uCap); n.set(uXYZ); uXYZ = n; }
          uXYZ[off] = x; uXYZ[off + 1] = y; uXYZ[off + 2] = z;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          vCount++;
        }
      }
      if (v0 === v1 || v1 === v2 || v2 === v0) continue;
      validTris[validTriLen++] = v0;
      validTris[validTriLen++] = v1;
      validTris[validTriLen++] = v2;
    }
    if (validTriLen === 0) continue;

    volumes.push({
      toolId: tid,
      vertOffset: totalVerts,
      uniqueXYZ: uXYZ.subarray(0, vCount * 3),
      vertCount: vCount,
      tris: validTris.subarray(0, validTriLen),
      triCount: validTriLen / 3,
      firstId: 0,
      lastId: 0,
    });
    totalVerts += vCount;
  }

  if (onProgress) onProgress(0.88, 'progress.building3mf');
  await new Promise(r => setTimeout(r, 0));

  const baseName = xmlEsc(filename.replace(/\.3mf$/i, '') || 'BumpMesh_Color');

  emit(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" ' +
    'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ' +
    'xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n' +
    '  <metadata name="slic3rpe:Version3mf">1</metadata>\n' +
    '  <metadata name="Application">BumpMesh Color</metadata>\n' +
    (thumbBytes ? '  <metadata name="Thumbnail">/Metadata/thumbnail.png</metadata>\n' : '') +
    '  <resources>\n' +
    '    <object id="1" type="model">\n' +
    '      <mesh>\n        <vertices>\n'
  );

  for (const vol of volumes) {
    const uXYZ = vol.uniqueXYZ;
    for (let i = 0; i < vol.vertCount; i++) {
      const b = i * 3;
      emit(`          <vertex x="${fmt(uXYZ[b])}" y="${fmt(uXYZ[b + 1])}" z="${fmt(uXYZ[b + 2])}"/>\n`);
    }
  }

  emit('        </vertices>\n        <triangles>\n');

  let globalTriCursor = 0;
  for (const vol of volumes) {
    vol.firstId = globalTriCursor;
    const off = vol.vertOffset;
    const tris = vol.tris;
    for (let i = 0; i < tris.length; i += 3) {
      emit(`          <triangle v1="${tris[i] + off}" v2="${tris[i + 1] + off}" v3="${tris[i + 2] + off}"/>\n`);
    }
    globalTriCursor += vol.triCount;
    vol.lastId = globalTriCursor - 1;
  }

  const cx = isFinite(minX) ? (minX + maxX) * 0.5 : 0;
  const cy = isFinite(minY) ? (minY + maxY) * 0.5 : 0;
  let tx = 0, ty = 0, tz = 0;
  if (minX < 20 || minY < 20 || (minX < 0 && maxX > 0)) {
    tx = 125.0 - cx;
    ty = 125.0 - cy;
  }
  if (isFinite(minZ) && minZ < -0.001) {
    tz = -minZ;
  }

  emit(
    '        </triangles>\n      </mesh>\n    </object>\n' +
    '  </resources>\n' +
    '  <build>\n' +
    `    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${fmt(tx)} ${fmt(ty)} ${fmt(tz)}" printable="1"/>\n` +
    '  </build>\n' +
    '</model>\n'
  );
  const modelBytes = toBytes();

  // PrusaSlicer / OrcaSlicer / SuperSlicer native per-volume extruder config
  let slic3rModelConfig =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<config>\n' +
    '  <object id="1" instances_count="1">\n' +
    `    <metadata type="object" key="name" value="${baseName}"/>\n`;
  for (const vol of volumes) {
    slic3rModelConfig +=
      `    <volume firstid="${vol.firstId}" lastid="${vol.lastId}">\n` +
      `      <metadata type="volume" key="name" value="Tool ${vol.toolId}"/>\n` +
      '      <metadata type="volume" key="volume_type" value="ModelPart"/>\n' +
      `      <metadata type="volume" key="extruder" value="${vol.toolId}"/>\n` +
      '      <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n' +
      '    </volume>\n';
  }
  slic3rModelConfig += '  </object>\n</config>\n';

  // Bambu Studio / OrcaSlicer model_settings.config
  let bambuConfigXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<config>\n' +
    '  <object id="1">\n' +
    `    <metadata key="name" value="${baseName}"/>\n`;
  for (let idx = 0; idx < volumes.length; idx++) {
    const vol = volumes[idx];
    bambuConfigXml +=
      `    <part id="${idx + 1}" subtype="normal_part">\n` +
      `      <metadata key="name" value="Tool ${vol.toolId}"/>\n` +
      `      <metadata key="extruder" value="${vol.toolId}"/>\n` +
      `      <metadata key="source_object_id" value="0"/>\n` +
      `      <metadata key="source_volume_id" value="${idx}"/>\n` +
      `      <mesh_stat face_count="${vol.triCount}"/>\n` +
      '    </part>\n';
  }
  bambuConfigXml += '  </object>\n</config>\n';

  let contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n' +
    '<Default Extension="config" ContentType="text/xml"/>\n';
  if (thumbBytes) {
    contentTypesXml += '<Default Extension="png" ContentType="image/png"/>\n';
  }
  contentTypesXml += '</Types>\n';

  let relsXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n';
  if (thumbBytes) {
    relsXml +=
      '<Relationship Target="/Metadata/thumbnail.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2021/metadata/thumbnail"/>\n' +
      '<Relationship Target="/Thumbnails/thumbnail.png" Id="rel-2-spec" Type="http://schemas.openxmlformats.org/package/2021/metadata/thumbnail"/>\n';
  }
  relsXml +=
    '<Relationship Target="/Metadata/model_settings.config" Id="rel-5" Type="http://schemas.bambulab.com/package/2021/model_settings"/>\n' +
    '</Relationships>\n';

  const zipFiles = {
    '[Content_Types].xml': strToU8(contentTypesXml),
  };
  if (thumbBytes) {
    const pngStored = [thumbBytes, { level: 0 }];
    zipFiles['Metadata/thumbnail.png']                       = pngStored;
    zipFiles['Metadata/thumbnail_small.png']                 = pngStored;
    zipFiles['Thumbnails/thumbnail.png']                     = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_3mf.png']    = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_middle.png'] = pngStored;
    zipFiles['Auxiliaries/.thumbnails/thumbnail_small.png']  = pngStored;
    zipFiles['Metadata/plate_1.png']                         = pngStored;
    zipFiles['Metadata/plate_1_small.png']                   = pngStored;
  }

  zipFiles['_rels/.rels']                    = strToU8(relsXml);
  zipFiles['Metadata/Slic3r_PE_model.config'] = strToU8(slic3rModelConfig);
  zipFiles['Metadata/model_settings.config'] = strToU8(bambuConfigXml);
  zipFiles['3D/3dmodel.model']               = modelBytes;

  if (onProgress) onProgress(0.93, 'progress.packaging3mf');
  await new Promise(r => setTimeout(r, 0));

  const zipped = zipSync(zipFiles, { level: 1 });

  if (onProgress) onProgress(0.99, 'progress.done');
  return zipped;
}

export async function exportMultiVolume3MF(geometry, triTools, palette, filename = 'textured_multicolor.3mf', thumbnailDataUrl = null, onProgress = null) {
  const posArr = geometry.attributes.position.array;
  const zipped = await _run3mfInWorker({ mode: 'multivolume', posArr, triTools, palette, filename, thumbnailDataUrl }, onProgress)
    ?? await buildMultiVolume3MFBytes(posArr, triTools, palette, filename, thumbnailDataUrl, onProgress);
  return triggerDownload(
    zipped,
    filename,
    'application/octet-stream'
  );
}


