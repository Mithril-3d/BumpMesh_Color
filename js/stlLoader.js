/*
 * Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { unzipSync } from 'fflate';
import * as THREE from 'three';

const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MB

const stlLoader = new STLLoader();
const objLoader = new OBJLoader();

/**
 * Load an STL from a File object.
 * Returns { geometry, bounds } where bounds = { min, max, center, size } (THREE.Vector3).
 * The geometry is translated so its bounding-box centre is at the world origin.
 */
export async function loadSTLFile(file) {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      'File too large (' + Math.round(file.size / 1024 / 1024) + ' MB). Maximum supported: ' + (MAX_FILE_SIZE / 1024 / 1024) + ' MB.'
    );
  }
  const buffer = await file.arrayBuffer();
  const geometry = stlLoader.parse(buffer);
  const { nanCount, degenerateCount, originOffset } = setupGeometry(geometry);
  const bounds = computeBounds(geometry);
  return { geometry, bounds, nanCount, degenerateCount, originOffset };
}

/**
 * Load an STL from a URL (e.g. preset models).
 */
export async function loadSTLFromUrl(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error('Failed to fetch STL from ' + url + ': ' + resp.status + ' ' + resp.statusText);
  }
  const buffer = await resp.arrayBuffer();
  const geometry = stlLoader.parse(buffer);
  const { nanCount, degenerateCount, originOffset } = setupGeometry(geometry);
  const bounds = computeBounds(geometry);
  return { geometry, bounds, nanCount, degenerateCount, originOffset };
}

/**
 * Load an OBJ from a URL (e.g. a bundled preset model with UVs).
 * Returns a Promise<{ geometry, bounds, nanCount, degenerateCount, originOffset }>.
 */
export async function loadOBJFromUrl(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error('Failed to fetch OBJ from ' + url + ': ' + resp.status + ' ' + resp.statusText);
  }
  const text = await resp.text();
  const group = objLoader.parse(text);
  const geometry = mergeGroupGeometries(group);
  const { nanCount, degenerateCount, originOffset } = setupGeometry(geometry);
  const bounds = computeBounds(geometry);
  return { geometry, bounds, nanCount, degenerateCount, originOffset };
}

/**
 * Scan a non-indexed geometry's position array and remove:
 *   - triangles with any non-finite (NaN / ±Infinity) coordinate
 *   - degenerate triangles whose area is below 1e-12 mm²
 *
 * Operates in-place by compacting the Float32Array and replacing the
 * BufferAttribute. Any existing normal attribute is deleted so that
 * setupGeometry will recompute it on the clean data.
 * Also compacts uv (2 floats/vert) and color (3 floats/vert) if present.
 *
 * Returns { nanCount, degenerateCount } so callers can warn the user.
 */
function validateAndCleanGeometry(geometry) {
  const pos  = geometry.attributes.position;
  const src  = pos.array;           // Float32Array, 9 floats per triangle
  const triCount = src.length / 9;
  const uvAttr = geometry.attributes.uv || null;
  const uvSrc  = uvAttr ? uvAttr.array : null; // 6 floats per triangle
  const colAttr = geometry.attributes.color || null;
  const colSrc  = colAttr ? colAttr.array : null; // 9 floats per triangle

  let writeIdx = 0;
  let writeUvIdx = 0;
  let nanCount = 0;
  let degenerateCount = 0;

  for (let t = 0; t < triCount; t++) {
    const b  = t * 9;
    const ax = src[b],   ay = src[b+1], az = src[b+2];
    const bx = src[b+3], by = src[b+4], bz = src[b+5];
    const cx = src[b+6], cy = src[b+7], cz = src[b+8];

    if (!isFinite(ax) || !isFinite(ay) || !isFinite(az) ||
        !isFinite(bx) || !isFinite(by) || !isFinite(bz) ||
        !isFinite(cx) || !isFinite(cy) || !isFinite(cz)) {
      nanCount++;
      continue;
    }

    // Cross product of (B−A) × (C−A); skip if area² < 1e-24 (area < 1e-12)
    const ux = bx-ax, uy = by-ay, uz = bz-az;
    const vx = cx-ax, vy = cy-ay, vz = cz-az;
    const area2 = (uy*vz-uz*vy)**2 + (uz*vx-ux*vz)**2 + (ux*vy-uy*vx)**2;
    if (area2 < 1e-24) {
      degenerateCount++;
      continue;
    }

    if (writeIdx !== b) {
      src[writeIdx]   = ax; src[writeIdx+1] = ay; src[writeIdx+2] = az;
      src[writeIdx+3] = bx; src[writeIdx+4] = by; src[writeIdx+5] = bz;
      src[writeIdx+6] = cx; src[writeIdx+7] = cy; src[writeIdx+8] = cz;
      if (uvSrc) {
        const ub = t * 6;
        for (let k = 0; k < 6; k++) uvSrc[writeUvIdx + k] = uvSrc[ub + k];
      }
      if (colSrc) {
        for (let k = 0; k < 9; k++) colSrc[writeIdx + k] = colSrc[b + k];
      }
    }
    writeIdx += 9;
    writeUvIdx += 6;
  }

  const removed = nanCount + degenerateCount;
  if (removed > 0) {
    geometry.setAttribute('position', new THREE.BufferAttribute(src.slice(0, writeIdx), 3));
    if (uvSrc) {
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvSrc.slice(0, writeUvIdx), 2));
    }
    if (colSrc) {
      geometry.setAttribute('color', new THREE.BufferAttribute(colSrc.slice(0, writeIdx), 3));
    }
    geometry.deleteAttribute('normal'); // stale — recomputed below
  }

  if (writeIdx === 0) {
    throw new Error(
      `All ${triCount} triangles in the mesh are invalid (${nanCount} NaN, ${degenerateCount} degenerate). Cannot load file.`
    );
  }

  return { nanCount, degenerateCount };
}

/**
 * Check signed volume of a centred non-indexed triangle mesh.
 * If negative (all faces wound inward, e.g. flipped STL exports), swap v1 <-> v2
 * on every triangle in-place so normals point outward.
 * Cost: ~2-5 ms for 1M triangles; zero extra work when winding is already outward.
 */
function fixInvertedWinding(geometry) {
  const posAttr = geometry.attributes.position;
  if (!posAttr) return false;
  const pos = posAttr.array;
  const len = pos.length;
  let signedVol6 = 0;
  for (let i = 0; i < len; i += 9) {
    const ax = pos[i],     ay = pos[i + 1], az = pos[i + 2];
    const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
    const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
    signedVol6 += ax * (by * cz - bz * cy)
                + ay * (bz * cx - bx * cz)
                + az * (bx * cy - by * cx);
  }
  if (signedVol6 >= 0) return false;

  // Swap vertex 1 and vertex 2 of every triangle to flip winding outward
  for (let i = 0; i < len; i += 9) {
    let tmp;
    tmp = pos[i + 3]; pos[i + 3] = pos[i + 6]; pos[i + 6] = tmp;
    tmp = pos[i + 4]; pos[i + 4] = pos[i + 7]; pos[i + 7] = tmp;
    tmp = pos[i + 5]; pos[i + 5] = pos[i + 8]; pos[i + 8] = tmp;
  }
  posAttr.needsUpdate = true;

  const uvAttr = geometry.attributes.uv;
  if (uvAttr) {
    const uv = uvAttr.array;
    for (let i = 0; i < uv.length; i += 6) {
      let tmp;
      tmp = uv[i + 2]; uv[i + 2] = uv[i + 4]; uv[i + 4] = tmp;
      tmp = uv[i + 3]; uv[i + 3] = uv[i + 5]; uv[i + 5] = tmp;
    }
    uvAttr.needsUpdate = true;
  }

  const colAttr = geometry.attributes.color;
  if (colAttr) {
    const col = colAttr.array;
    for (let i = 0; i < col.length; i += 9) {
      let tmp;
      tmp = col[i + 3]; col[i + 3] = col[i + 6]; col[i + 6] = tmp;
      tmp = col[i + 4]; col[i + 4] = col[i + 7]; col[i + 7] = tmp;
      tmp = col[i + 5]; col[i + 5] = col[i + 8]; col[i + 8] = tmp;
    }
    colAttr.needsUpdate = true;
  }

  geometry.deleteAttribute('normal');
  console.log(`[stlLoader] Inverted winding detected (signedVol=${(signedVol6 / 6).toFixed(1)} mm³); flipped ${len / 9} triangles outward.`);
  return true;
}

/**
 * Validate, centre, and compute normals for a freshly parsed geometry.
 * Returns { nanCount, degenerateCount, originOffset, flippedWinding }: removed-triangle counts
 * for caller warnings, plus the translation that was subtracted to centre the
 * mesh. The app folds originOffset into its pose transform and undoes it on
 * export so files keep their original world coordinates and stay aligned with
 * sibling parts (issue #82).
 */
export function setupGeometry(geometry) {
  const { nanCount, degenerateCount } = validateAndCleanGeometry(geometry);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const centre = new THREE.Vector3();
  box.getCenter(centre);
  geometry.translate(-centre.x, -centre.y, -centre.z);
  geometry.computeBoundingBox();
  const flippedWinding = fixInvertedWinding(geometry);
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  return { nanCount, degenerateCount, originOffset: centre, flippedWinding };
}

/**
 * Compute the bounds object that all UV mapping functions depend on.
 * Must be called after the geometry has been centred.
 */
export function computeBounds(geometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const min  = box.min.clone();
  const max  = box.max.clone();
  const size = new THREE.Vector3();
  box.getSize(size);
  const center = new THREE.Vector3();
  box.getCenter(center);
  return { min, max, center, size };
}

/**
 * Triangle count helper.
 */
export function getTriangleCount(geometry) {
  const pos = geometry.attributes.position;
  return geometry.index
    ? geometry.index.count / 3
    : pos.count / 3;
}

/**
 * Total surface area of a geometry, in the same units as the position attribute.
 * Sums ½‖(v1 − v0) × (v2 − v0)‖ over every triangle.  Handles both indexed and
 * non-indexed BufferGeometries.
 */
export function computeSurfaceArea(geometry) {
  const posAttr = geometry.attributes.position;
  if (!posAttr) return 0;
  const pos = posAttr.array;
  const idx = geometry.index ? geometry.index.array : null;
  let area = 0;

  const get = (vi, out) => {
    const o = vi * 3;
    out[0] = pos[o]; out[1] = pos[o + 1]; out[2] = pos[o + 2];
  };
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];

  const triCount = idx ? idx.length / 3 : pos.length / 9;
  for (let t = 0; t < triCount; t++) {
    if (idx) {
      get(idx[t * 3],     a);
      get(idx[t * 3 + 1], b);
      get(idx[t * 3 + 2], c);
    } else {
      const o = t * 9;
      a[0] = pos[o];     a[1] = pos[o + 1]; a[2] = pos[o + 2];
      b[0] = pos[o + 3]; b[1] = pos[o + 4]; b[2] = pos[o + 5];
      c[0] = pos[o + 6]; c[1] = pos[o + 7]; c[2] = pos[o + 8];
    }
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    area += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
  }
  return area;
}

/**
 * Load an OBJ from a File object.
 * Returns { geometry, bounds }.
 */
export function loadOBJFile(file) {
  if (file.size > MAX_FILE_SIZE) {
    return Promise.reject(new Error(
      'File too large (' + Math.round(file.size / 1024 / 1024) + ' MB). Maximum supported: ' + (MAX_FILE_SIZE / 1024 / 1024) + ' MB.'
    ));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const group = objLoader.parse(e.target.result);
        const geometry = mergeGroupGeometries(group);
        const { nanCount, degenerateCount, originOffset } = setupGeometry(geometry);
        const bounds = computeBounds(geometry);
        resolve({ geometry, bounds, nanCount, degenerateCount, originOffset });
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsText(file);
  });
}

/**
 * Load a 3MF from a File object.
 * Custom parser that handles Bambu Studio / PrusaSlicer multi-file 3MF
 * where meshes live in 3D/Objects/ subfiles referenced via the production
 * extension (p:path on <component> elements).
 * Returns { geometry, bounds }.
 */
export async function load3MFFile(file) {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      'File too large (' + Math.round(file.size / 1024 / 1024) + ' MB). Maximum supported: ' + (MAX_FILE_SIZE / 1024 / 1024) + ' MB.'
    );
  }
  const buffer = await file.arrayBuffer();
  const geometry = parse3MF(new Uint8Array(buffer));
  const { nanCount, degenerateCount, originOffset } = setupGeometry(geometry);
  const bounds = computeBounds(geometry);
  return { geometry, bounds, nanCount, degenerateCount, originOffset };
}

const MAX_3MF_TRIANGLES = 10_000_000;
const MAX_3MF_DEPTH     = 32;

// Fast direct text scanner for <vertices> and <triangles> inside a 3MF <mesh> block.
// Avoids allocating hundreds of thousands of XML DOM nodes via DOMParser (5-15x faster).
function _fastParse3MFMeshBlock(meshXml) {
  const vStart = meshXml.indexOf('<vertices');
  const vEnd   = vStart >= 0 ? meshXml.indexOf('</vertices>', vStart) : -1;
  const tStart = meshXml.indexOf('<triangles');
  const tEnd   = tStart >= 0 ? meshXml.indexOf('</triangles>', tStart) : -1;
  if (vStart < 0 || vEnd < 0 || tStart < 0 || tEnd < 0) return null;

  const vBlock = meshXml.slice(vStart, vEnd);
  const tBlock = meshXml.slice(tStart, tEnd);

  // Growable typed arrays for vertices (x, y, z)
  let vCap = Math.max(1024, (vBlock.length / 40) | 0) * 3;
  let verts = new Float32Array(vCap);
  let vLen = 0;

  // Fast path: standard attribute order x="..." y="..." z="..."
  const vReFast = /<vertex\s+x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/g;
  let m;
  let usedFast = false;
  while ((m = vReFast.exec(vBlock)) !== null) {
    usedFast = true;
    if (vLen + 3 > vCap) {
      vCap *= 2;
      const next = new Float32Array(vCap);
      next.set(verts);
      verts = next;
    }
    verts[vLen++] = parseFloat(m[1]);
    verts[vLen++] = parseFloat(m[2]);
    verts[vLen++] = parseFloat(m[3]);
  }
  if (!usedFast) {
    // General attribute order / single-quote fallback
    const vTagRe = /<vertex\b([^>]*?)\/?>/g;
    const attrX = /\bx=["']([^"']+)["']/;
    const attrY = /\by=["']([^"']+)["']/;
    const attrZ = /\bz=["']([^"']+)["']/;
    while ((m = vTagRe.exec(vBlock)) !== null) {
      const attrs = m[1];
      const mx = attrX.exec(attrs), my = attrY.exec(attrs), mz = attrZ.exec(attrs);
      if (!mx || !my || !mz) return null;
      if (vLen + 3 > vCap) {
        vCap *= 2;
        const next = new Float32Array(vCap);
        next.set(verts);
        verts = next;
      }
      verts[vLen++] = parseFloat(mx[1]);
      verts[vLen++] = parseFloat(my[1]);
      verts[vLen++] = parseFloat(mz[1]);
    }
  }
  const vertCount = vLen / 3;
  if (vertCount === 0) return null;

  // Growable typed arrays for triangles (v1, v2, v3)
  let tCap = Math.max(1024, (tBlock.length / 36) | 0) * 3;
  let tris = new Uint32Array(tCap);
  let tLen = 0;

  const tReFast = /<triangle\s+v1="([0-9]+)"\s+v2="([0-9]+)"\s+v3="([0-9]+)"/g;
  let usedTriFast = false;
  while ((m = tReFast.exec(tBlock)) !== null) {
    usedTriFast = true;
    const i1 = Number(m[1]), i2 = Number(m[2]), i3 = Number(m[3]);
    if (i1 >= vertCount || i2 >= vertCount || i3 >= vertCount) {
      throw new Error('Invalid triangle index in 3MF file');
    }
    if (tLen + 3 > tCap) {
      tCap *= 2;
      const next = new Uint32Array(tCap);
      next.set(tris);
      tris = next;
    }
    tris[tLen++] = i1;
    tris[tLen++] = i2;
    tris[tLen++] = i3;
  }
  if (!usedTriFast) {
    const tTagRe = /<triangle\b([^>]*?)\/?>/g;
    const a1 = /\bv1=["']([^"']+)["']/;
    const a2 = /\bv2=["']([^"']+)["']/;
    const a3 = /\bv3=["']([^"']+)["']/;
    while ((m = tTagRe.exec(tBlock)) !== null) {
      const attrs = m[1];
      const m1 = a1.exec(attrs), m2 = a2.exec(attrs), m3 = a3.exec(attrs);
      if (!m1 || !m2 || !m3) return null;
      const r1 = m1[1].trim(), r2 = m2[1].trim(), r3 = m3[1].trim();
      if (!/^[0-9]+$/.test(r1) || !/^[0-9]+$/.test(r2) || !/^[0-9]+$/.test(r3)) {
        throw new Error('Invalid triangle index in 3MF file');
      }
      const i1 = Number(r1), i2 = Number(r2), i3 = Number(r3);
      if (i1 >= vertCount || i2 >= vertCount || i3 >= vertCount) {
        throw new Error('Invalid triangle index in 3MF file');
      }
      if (tLen + 3 > tCap) {
        tCap *= 2;
        const next = new Uint32Array(tCap);
        next.set(tris);
        tris = next;
      }
      tris[tLen++] = i1;
      tris[tLen++] = i2;
      tris[tLen++] = i3;
    }
  }
  if (tLen === 0) return null;

  return {
    vertices: verts.subarray(0, vLen),
    triangles: tris.subarray(0, tLen),
  };
}

// ── Custom 3MF parser ────────────────────────────────────────────────────────

export function parse3MF(data) {
  const files = unzipSync(data);
  const decoder = new TextDecoder();
  const parser  = new DOMParser();
  const textCache = new Map();
  const xmlCache  = new Map();

  function readText(path) {
    const clean = path.replace(/^\//, '');
    if (textCache.has(clean)) return textCache.get(clean);
    const bytes = files[clean] || files['/' + clean];
    if (!bytes) { textCache.set(clean, null); return null; }
    const txt = decoder.decode(bytes);
    textCache.set(clean, txt);
    return txt;
  }

  // Helper: read a file from the zip (cached; strips heavy <mesh> bodies when
  // stripMesh=true so DOMParser only builds lightweight structure nodes).
  function readXML(path, stripMesh = false) {
    const clean = path.replace(/^\//, '');
    const cacheKey = stripMesh ? (clean + '::struct') : clean;
    if (xmlCache.has(cacheKey)) return xmlCache.get(cacheKey);
    let txt = readText(clean);
    if (!txt) { xmlCache.set(cacheKey, null); return null; }
    if (stripMesh) {
      txt = txt.replace(/<mesh\b[^>]*>[\s\S]*?<\/mesh>/g, '<mesh/>');
    }
    const doc = parser.parseFromString(txt, 'application/xml');
    xmlCache.set(cacheKey, doc);
    return doc;
  }

  // Namespace-aware element queries
  const NS_CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
  const NS_PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';

  // 3MF Core Spec unit values → millimeters. Used to normalise incoming models
  // to this project's internal mm convention. Note: in multi-file production
  // 3MFs, per-spec each .model file could theoretically declare its own unit,
  // but in practice slicers always use one unit globally — we use the root
  // model's unit for the whole build.
  const UNIT_TO_MM = {
    micron:     0.001,
    millimeter: 1,
    centimeter: 10,
    inch:       25.4,
    foot:       304.8,
    meter:      1000,
  };

  // Parse slicer metadata configs (PrusaSlicer Slic3r_PE_model.config & Bambu/Orca model_settings.config)
  // so that non-printable helper volumes (negative volumes, modifiers, support blockers/enforcers)
  // are excluded instead of being merged as solid geometry.
  const NON_PRINT_VOLUME_TYPES = new Set([
    'negativepart', 'negative_part', 'negativevolume', 'negative_volume',
    'modifierpart', 'modifier_part', 'parametermodifier',
    'supportblocker', 'support_blocker',
    'supportenforcer', 'support_enforcer',
  ]);
  // objectId -> Array<[firstTri, lastTri]> (inclusive 0-based triangle indices)
  const excludedTriRangesByObjId = new Map();
  // Set of objectIds whose entire mesh is a non-printable part (Bambu/Orca model_settings.config)
  const excludedPartIds = new Set();

  const prusaConfigDoc = readXML('Metadata/Slic3r_PE_model.config');
  if (prusaConfigDoc) {
    const cfgObjs = prusaConfigDoc.getElementsByTagName('object');
    for (const cfgObj of cfgObjs) {
      const oid = cfgObj.getAttribute('id');
      if (!oid) continue;
      const vols = cfgObj.getElementsByTagName('volume');
      for (const vol of vols) {
        const firstId = parseInt(vol.getAttribute('firstid'), 10);
        const lastId  = parseInt(vol.getAttribute('lastid'), 10);
        if (!Number.isInteger(firstId) || !Number.isInteger(lastId) || lastId < firstId) continue;
        let isNonPrint = false;
        const metas = vol.getElementsByTagName('metadata');
        for (const m of metas) {
          const key = (m.getAttribute('key') || '').toLowerCase();
          const val = (m.getAttribute('value') || '').toLowerCase();
          if ((key === 'volume_type' || key === 'subtype') && NON_PRINT_VOLUME_TYPES.has(val)) {
            isNonPrint = true;
            break;
          }
          if (key === 'modifier' && (val === '1' || val === 'true')) {
            isNonPrint = true;
            break;
          }
        }
        if (isNonPrint) {
          let ranges = excludedTriRangesByObjId.get(oid);
          if (!ranges) { ranges = []; excludedTriRangesByObjId.set(oid, ranges); }
          ranges.push([firstId, lastId]);
        }
      }
    }
  }

  const bambuConfigDoc = readXML('Metadata/model_settings.config');
  if (bambuConfigDoc) {
    const parts = bambuConfigDoc.getElementsByTagName('part');
    for (const part of parts) {
      const pid = part.getAttribute('id');
      const subtype = (part.getAttribute('subtype') || '').toLowerCase();
      if (pid && NON_PRINT_VOLUME_TYPES.has(subtype)) {
        excludedPartIds.add(pid);
      }
    }
  }

  // Parse all model files and collect objects by (filePath, id)
  // objectMap: "path#id" → { vertices: Float32Array, triangles: Uint32Array, id: string }
  const objectMap = new Map();

  // Find all .model files in the zip
  const modelPaths = Object.keys(files).filter(f => f.endsWith('.model'));

  for (const path of modelPaths) {
    const normPath = path.replace(/^\//, '').replace(/\\/g, '/');
    const rawText = readText(path);
    if (!rawText) continue;

    // Fast path: scan <object ...> blocks directly in text so huge <mesh> blocks
    // never touch DOMParser. Fall back to full DOMParser if any mesh block uses
    // unusual XML syntax (e.g. namespace prefixes on <vertex>/<triangle>).
    let fastOk = true;
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
    let om;
    const parsedFast = [];
    while ((om = objRe.exec(rawText)) !== null) {
      const attrs = om[1];
      const body  = om[2];
      const idMatch   = /\bid=["']([^"']+)["']/.exec(attrs);
      const typeMatch = /\btype=["']([^"']+)["']/.exec(attrs);
      const id = idMatch ? idMatch[1] : null;
      const objType = (typeMatch ? typeMatch[1] : 'model').toLowerCase();
      if (!id || objType === 'support' || objType === 'other') continue;

      const meshStart = body.indexOf('<mesh');
      if (meshStart < 0) continue; // component-only object
      const meshEnd = body.indexOf('</mesh>', meshStart);
      if (meshEnd < 0) { fastOk = false; break; }

      const meshData = _fastParse3MFMeshBlock(body.slice(meshStart, meshEnd + 7));
      if (!meshData) { fastOk = false; break; }
      parsedFast.push({ id, vertices: meshData.vertices, triangles: meshData.triangles });
    }

    if (fastOk && parsedFast.length > 0) {
      for (const item of parsedFast) {
        objectMap.set(normPath + '#' + item.id, item);
      }
      continue;
    }

    // Fallback: full DOMParser for non-standard XML
    const doc = readXML(path, false);
    if (!doc) continue;
    const objects = doc.getElementsByTagNameNS(NS_CORE, 'object');
    for (const obj of objects) {
      const id = obj.getAttribute('id');
      const objType = (obj.getAttribute('type') || 'model').toLowerCase();
      if (objType === 'support' || objType === 'other') continue;
      const meshEl = obj.getElementsByTagNameNS(NS_CORE, 'mesh')[0];
      if (!meshEl) continue; // component-only object, no inline mesh

      const vertEls  = meshEl.getElementsByTagNameNS(NS_CORE, 'vertex');
      const triEls   = meshEl.getElementsByTagNameNS(NS_CORE, 'triangle');
      const vertices = new Float32Array(vertEls.length * 3);
      for (let i = 0; i < vertEls.length; i++) {
        vertices[i * 3]     = parseFloat(vertEls[i].getAttribute('x'));
        vertices[i * 3 + 1] = parseFloat(vertEls[i].getAttribute('y'));
        vertices[i * 3 + 2] = parseFloat(vertEls[i].getAttribute('z'));
      }
      const vertCount  = vertEls.length;
      const triangles  = new Uint32Array(triEls.length * 3);
      for (let i = 0; i < triEls.length; i++) {
        for (let j = 0; j < 3; j++) {
          const raw = triEls[i].getAttribute('v' + (j + 1));
          const idx = (raw !== null && /^[0-9]+$/.test(raw.trim())) ? Number(raw) : NaN;
          if (!Number.isInteger(idx) || idx >= vertCount) {
            throw new Error('Invalid triangle index in 3MF file');
          }
          triangles[i * 3 + j] = idx;
        }
      }

      objectMap.set(normPath + '#' + id, { vertices, triangles, id });
    }
  }

  if (objectMap.size === 0) throw new Error('No mesh data found in 3MF file');

  // Resolve the root model's build items → collect (objectRef, transform) pairs
  // Then recursively expand components to get final (meshRef, worldTransform) list.
  const rootPath = modelPaths.find(p => /^3D\/3dmodel\.model$/i.test(p.replace(/^\//, '')))
                || modelPaths[0];
  const rootDoc  = readXML(rootPath, true);

  // Read the model unit and build a uniform scale matrix that converts the
  // file's coordinates to millimeters. Pre-multiplying this into each build
  // item's transform propagates the scale through every nested component
  // transform — both rotation/scale parts and translation parts.
  const rootUnit  = (rootDoc.documentElement.getAttribute('unit') || 'millimeter').toLowerCase();
  const unitScale = UNIT_TO_MM[rootUnit] ?? 1;
  const unitMatrix = new THREE.Matrix4().makeScale(unitScale, unitScale, unitScale);

  // Collect final mesh instances: { meshKey, matrix }
  const instances = [];

  function parseTransform(str) {
    if (!str) return new THREE.Matrix4();
    const v = str.trim().split(/\s+/).map(Number);
    if (v.length === 12) {
      // 3MF row-major 3×4: m00 m01 m02  m10 m11 m12  m20 m21 m22  tx ty tz
      return new THREE.Matrix4().set(
        v[0], v[3], v[6], v[9],
        v[1], v[4], v[7], v[10],
        v[2], v[5], v[8], v[11],
        0,    0,    0,    1,
      );
    }
    return new THREE.Matrix4();
  }

  function resolveObject(filePath, objectId, parentMatrix, visiting = new Set(), depth = 0) {
    if (depth > MAX_3MF_DEPTH) {
      throw new Error('3MF component hierarchy too deep — possible cyclic reference');
    }

    const normFile = filePath.replace(/^\//, '').replace(/\\/g, '/');
    const key = normFile + '#' + objectId;

    if (visiting.has(key)) {
      throw new Error(`Cyclic component reference detected in 3MF file (${key})`);
    }
    visiting.add(key);

    // If this object has a mesh, emit an instance
    if (objectMap.has(key)) {
      instances.push({ meshKey: key, matrix: parentMatrix.clone() });
    }

    // Also check for components (the object may have both mesh + components,
    // or only components referencing other objects)
    const doc = readXML(filePath, true);
    if (!doc) { visiting.delete(key); return; }
    const objects = doc.getElementsByTagNameNS(NS_CORE, 'object');
    for (const obj of objects) {
      if (obj.getAttribute('id') !== objectId) continue;
      const components = obj.getElementsByTagNameNS(NS_CORE, 'component');
      for (const comp of components) {
        const compObjId = comp.getAttribute('objectid');
        // p:path attribute tells us which file the referenced object lives in
        let compPath = comp.getAttributeNS(NS_PROD, 'path')
                    || comp.getAttribute('p:path')
                    || filePath;
        if (!compPath.startsWith('/') && !compPath.startsWith('3D')) {
          compPath = '/' + compPath;
        }
        const compTransform = parseTransform(comp.getAttribute('transform'));
        const combined = parentMatrix.clone().multiply(compTransform);
        resolveObject(compPath, compObjId, combined, visiting, depth + 1);
      }
    }

    visiting.delete(key);
  }

  // Start from <build> items in root model
  const buildItems = rootDoc.getElementsByTagNameNS(NS_CORE, 'item');
  if (buildItems.length > 0) {
    for (const item of buildItems) {
      const objId = item.getAttribute('objectid');
      const itemTransform = parseTransform(item.getAttribute('transform'));
      const seedMatrix = unitMatrix.clone().multiply(itemTransform);
      resolveObject(rootPath, objId, seedMatrix);
    }
  } else {
    // No build section — just use all meshes directly with the unit scale applied
    for (const [key] of objectMap) {
      instances.push({ meshKey: key, matrix: unitMatrix.clone() });
    }
  }

  if (instances.length === 0) {
    // Fallback: use all parsed meshes with the unit scale applied
    for (const [key] of objectMap) {
      instances.push({ meshKey: key, matrix: unitMatrix.clone() });
    }
  }

  // Build non-indexed BufferGeometry from all instances, filtering out
  // non-printable slicer helper volumes (negative volumes, modifiers, blockers).
  function isTriExcluded(objId, triIndex) {
    const ranges = excludedTriRangesByObjId.get(objId);
    if (!ranges) return false;
    for (let r = 0; r < ranges.length; r++) {
      if (triIndex >= ranges[r][0] && triIndex <= ranges[r][1]) return true;
    }
    return false;
  }

  function countInstanceTris(applyFilter) {
    let count = 0;
    for (const inst of instances) {
      const mesh = objectMap.get(inst.meshKey);
      if (!mesh) continue;
      if (applyFilter && excludedPartIds.has(mesh.id)) continue;
      const nTri = mesh.triangles.length / 3;
      if (!applyFilter || !excludedTriRangesByObjId.has(mesh.id)) {
        count += nTri;
      } else {
        for (let ti = 0; ti < nTri; ti++) {
          if (!isTriExcluded(mesh.id, ti)) count++;
        }
      }
    }
    return count;
  }

  let applyFilter = (excludedTriRangesByObjId.size > 0 || excludedPartIds.size > 0);
  let totalTris = countInstanceTris(applyFilter);
  if (totalTris === 0 && applyFilter) {
    applyFilter = false;
    totalTris = countInstanceTris(false);
  }

  if (totalTris > MAX_3MF_TRIANGLES) {
    throw new Error(
      `3MF file contains ${totalTris.toLocaleString()} triangles, exceeding the ${MAX_3MF_TRIANGLES.toLocaleString()} limit`
    );
  }

  const positions = new Float32Array(totalTris * 9);
  let writeOffset = 0;
  const tmpV = new THREE.Vector3();

  for (const inst of instances) {
    const mesh = objectMap.get(inst.meshKey);
    if (!mesh) continue;
    if (applyFilter && excludedPartIds.has(mesh.id)) continue;
    const { vertices, triangles, id } = mesh;
    const hasRanges = applyFilter && excludedTriRangesByObjId.has(id);
    for (let t = 0, ti = 0; t < triangles.length; t += 3, ti++) {
      if (hasRanges && isTriExcluded(id, ti)) continue;
      for (let v = 0; v < 3; v++) {
        const vi = triangles[t + v];
        tmpV.set(vertices[vi * 3], vertices[vi * 3 + 1], vertices[vi * 3 + 2]);
        tmpV.applyMatrix4(inst.matrix);
        positions[writeOffset++] = tmpV.x;
        positions[writeOffset++] = tmpV.y;
        positions[writeOffset++] = tmpV.z;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
}

/**
 * Unified loader: dispatches to the right parser based on file extension.
 * `opts` is only meaningful for STEP files ({ quality, onProgress }); the
 * STEP loader is imported lazily so its worker code stays off the critical
 * path for the common STL case.
 */
export function loadModelFile(file, opts) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'zip') {
    return import('./zipModelLoader.js?v=20261121_10').then((m) => m.loadZipModelFile(file, opts));
  }
  if (ext === 'obj') return loadOBJFile(file);
  if (ext === '3mf') return load3MFFile(file);
  if (ext === 'step' || ext === 'stp') {
    return import('./stepLoader.js').then((m) => m.loadSTEPFile(file, opts));
  }
  return loadSTLFile(file);
}

/**
 * Extract and merge all mesh geometries from a Group (OBJ/3MF) into a single
 * non-indexed BufferGeometry suitable for the texturizer pipeline.
 */
export function mergeGroupGeometries(group) {
  const geometries = [];
  group.traverse((child) => {
    if (child.isMesh && child.geometry) {
      // Apply the mesh's world transform to the geometry
      const geo = child.geometry.clone();
      child.updateWorldMatrix(true, false);
      geo.applyMatrix4(child.matrixWorld);
      // Convert indexed → non-indexed so vertex layout matches our pipeline
      if (geo.index) {
        geometries.push(geo.toNonIndexed());
        geo.dispose();
      } else {
        geometries.push(geo);
      }
    }
  });
  if (geometries.length === 0) throw new Error('No mesh data found in file');
  if (geometries.length === 1) return geometries[0];

  // Merge multiple geometries into one
  const totalVerts = geometries.reduce((sum, g) => sum + g.attributes.position.count, 0);
  const mergedPos = new Float32Array(totalVerts * 3);
  let mergedNrm = null;
  let mergedUV  = null;
  let mergedCol = null;
  const hasNormals = geometries.every(g => g.attributes.normal);
  const hasUVs     = geometries.some(g => g.attributes.uv);
  const hasColors  = geometries.some(g => g.attributes.color);
  if (hasNormals) mergedNrm = new Float32Array(totalVerts * 3);
  if (hasUVs)     mergedUV  = new Float32Array(totalVerts * 2);
  if (hasColors)  mergedCol = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of geometries) {
    const count = g.attributes.position.count;
    const posArr = g.attributes.position.array;
    mergedPos.set(posArr, offset * 3);
    if (hasNormals && mergedNrm) {
      mergedNrm.set(g.attributes.normal.array, offset * 3);
    }
    if (hasUVs && mergedUV && g.attributes.uv) {
      mergedUV.set(g.attributes.uv.array, offset * 2);
    }
    if (hasColors && mergedCol && g.attributes.color) {
      const colAttr = g.attributes.color;
      const colArr = colAttr.array;
      const itemSize = colAttr.itemSize || 3;
      if (itemSize === 3) {
        mergedCol.set(colArr, offset * 3);
      } else {
        for (let v = 0; v < count; v++) {
          const src = v * itemSize;
          const dst = (offset + v) * 3;
          mergedCol[dst]     = colArr[src];
          mergedCol[dst + 1] = colArr[src + 1];
          mergedCol[dst + 2] = colArr[src + 2];
        }
      }
    }
    offset += count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));
  if (mergedNrm) merged.setAttribute('normal', new THREE.BufferAttribute(mergedNrm, 3));
  if (mergedUV)  merged.setAttribute('uv',     new THREE.BufferAttribute(mergedUV, 2));
  if (mergedCol) merged.setAttribute('color',  new THREE.BufferAttribute(mergedCol, 3));
  return merged;
}
