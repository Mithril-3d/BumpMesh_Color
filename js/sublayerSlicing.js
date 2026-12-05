/*
 * Copyright (c) 2026 CNCKitchen and contributors
 * Sublayer Staircase Slicing for Interleaved Multi-Tool 3MF Export
 *
 * Separates modeling pitch (shapePitch, e.g. 0.20 mm) from color pitch
 * (subPitch = shapePitch / toolIds.length, e.g. 0.10 mm for 2 colors):
 *   1. Single-pass O(T * avgSpan) plane slicing extracts 2D contour loops at each
 *      modeling step midpoint z_mid = minZ + (k + 0.5) * shapePitch.
 *   2. Simplifies & resamples 2D loops to nozzle-appropriate resolution so high-poly
 *      meshes stay fast and compact without losing curve or texture fidelity.
 *   3. For each modeling step k, emits N = toolIds.length independent watertight pancake
 *      slabs stacked vertically at thickness subPitch, applying per-layer XY displacement
 *      ("振り重ね") to each slab's sidewall contour.
 *   4. Caps top and bottom of every slab via THREE.ShapeUtils.triangulateShape (Earcut).
 */

import { THREE } from './threeCompat.js';
import { computeLouverDisplacement } from './layerBlending.js?v=20261128_01';

/**
 * Signed area of a 2D loop (positive = CCW outer contour, negative = CW hole).
 */
function computeSignedArea2D(pts) {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return 0.5 * area;
}

/**
 * Ray-casting point-in-polygon test in 2D.
 */
function pointInLoop2D(px, py, loop) {
  let inside = false;
  const n = loop.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = loop[i].x, yi = loop[i].y;
    const xj = loop[j].x, yj = loop[j].y;
    if (((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-12) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Single-pass O(T * avgSpan) extraction of directed 2D intersection segments
 * for all modeling step midplanes Z_k = minZ + (k + 0.5) * shapePitch.
 *
 * Uses consistent half-open side classification (z < zMid vs z >= zMid) so
 * vertices lying directly on a cut plane never produce duplicate/missing edges.
 */
function extractAllPlaneSegments(positions, normals, excludeWeights, triCount, minZ, shapePitch, numSteps) {
  const segsByStep = Array.from({ length: numSteps }, () => []);
  const invPitch = 1.0 / shapePitch;

  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const z0 = positions[b + 2];
    const z1 = positions[b + 5];
    const z2 = positions[b + 8];

    const triMinZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const triMaxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);

    // Find step indices k where zMid = minZ + (k + 0.5) * shapePitch lies in (triMinZ, triMaxZ]
    let kStart = Math.ceil((triMinZ - minZ) * invPitch - 0.5);
    let kEnd = Math.floor((triMaxZ - minZ) * invPitch - 0.5);
    if (kStart < 0) kStart = 0;
    if (kEnd >= numSteps) kEnd = numSteps - 1;
    if (kStart > kEnd) continue;

    const x0 = positions[b],     y0 = positions[b + 1];
    const x1 = positions[b + 3], y1 = positions[b + 4];
    const x2 = positions[b + 6], y2 = positions[b + 7];

    // Geometric face normal (for reliable winding orientation)
    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const fnx = e1y * e2z - e1z * e2y;
    const fny = e1z * e2x - e1x * e2z;
    const fnz = e1x * e2y - e1y * e2x;

    const nx0 = normals ? normals[b]     : fnx;
    const ny0 = normals ? normals[b + 1] : fny;
    const nz0 = normals ? normals[b + 2] : fnz;
    const nx1 = normals ? normals[b + 3] : fnx;
    const ny1 = normals ? normals[b + 4] : fny;
    const nz1 = normals ? normals[b + 5] : fnz;
    const nx2 = normals ? normals[b + 6] : fnx;
    const ny2 = normals ? normals[b + 7] : fny;
    const nz2 = normals ? normals[b + 8] : fnz;

    const isExcl = (excludeWeights && excludeWeights[t * 3] > 0.99) ? 1 : 0;

    for (let k = kStart; k <= kEnd; k++) {
      const zMid = minZ + (k + 0.5) * shapePitch;
      const b0 = z0 < zMid;
      const b1 = z1 < zMid;
      const b2 = z2 < zMid;
      const belowCount = (b0 ? 1 : 0) + (b1 ? 1 : 0) + (b2 ? 1 : 0);
      if (belowCount === 0 || belowCount === 3) continue;

      const loneIsBelow = (belowCount === 1);
      let lx, ly, lz, lnx, lny, lnz;
      let ax, ay, az, anx, any, anz;
      let bx, by, bz, bnx, bny, bnz;

      if (b0 === loneIsBelow) {
        lx = x0; ly = y0; lz = z0; lnx = nx0; lny = ny0; lnz = nz0;
        ax = x1; ay = y1; az = z1; anx = nx1; any = ny1; anz = nz1;
        bx = x2; by = y2; bz = z2; bnx = nx2; bny = ny2; bnz = nz2;
      } else if (b1 === loneIsBelow) {
        lx = x1; ly = y1; lz = z1; lnx = nx1; lny = ny1; lnz = nz1;
        ax = x2; ay = y2; az = z2; anx = nx2; any = ny2; anz = nz2;
        bx = x0; by = y0; bz = z0; bnx = nx0; bny = ny0; bnz = nz0;
      } else {
        lx = x2; ly = y2; lz = z2; lnx = nx2; lny = ny2; lnz = nz2;
        ax = x0; ay = y0; az = z0; anx = nx0; any = ny0; anz = nz0;
        bx = x1; by = y1; bz = z1; bnx = nx1; bny = ny1; bnz = nz1;
      }

      const dza = az - lz;
      const fa = Math.abs(dza) > 1e-12 ? (zMid - lz) / dza : 0.5;
      let pAnx = lnx + fa * (anx - lnx);
      let pAny = lny + fa * (any - lny);
      let pAnz = lnz + fa * (anz - lnz);
      const nlA = Math.hypot(pAnx, pAny, pAnz) || 1;
      let pA = {
        x: lx + fa * (ax - lx),
        y: ly + fa * (ay - ly),
        nx: pAnx / nlA,
        ny: pAny / nlA,
        nz: pAnz / nlA,
        excl: isExcl,
      };

      const dzb = bz - lz;
      const fb = Math.abs(dzb) > 1e-12 ? (zMid - lz) / dzb : 0.5;
      let pBnx = lnx + fb * (bnx - lnx);
      let pBny = lny + fb * (bny - lny);
      let pBnz = lnz + fb * (bnz - lnz);
      const nlB = Math.hypot(pBnx, pBny, pBnz) || 1;
      let pB = {
        x: lx + fb * (bx - lx),
        y: ly + fb * (by - ly),
        nx: pBnx / nlB,
        ny: pBny / nlB,
        nz: pBnz / nlB,
        excl: isExcl,
      };

      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      if (dx * dx + dy * dy < 1e-10) continue;

      // Orient pA -> pB so right-hand normal (dy, -dx) aligns with outward face normal (fnx, fny)
      if (fnx * dy - fny * dx < 0) {
        const tmp = pA; pA = pB; pB = tmp;
      }

      segsByStep[k].push({ a: pA, b: pB });
    }
  }

  return segsByStep;
}

/**
 * Chain directed 2D segments into closed loops.
 */
function chainSegmentsToLoops(segs) {
  if (segs.length < 3) return [];

  const SCALE = 1000; // 1 um quantization for endpoint matching
  const keyOf = (p) => `${Math.round(p.x * SCALE)},${Math.round(p.y * SCALE)}`;

  const startMap = new Map();
  for (let i = 0; i < segs.length; i++) {
    const k = keyOf(segs[i].a);
    let list = startMap.get(k);
    if (!list) { list = []; startMap.set(k, list); }
    list.push(i);
  }

  const used = new Uint8Array(segs.length);
  const loops = [];
  const openChains = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain = [segs[i].a, segs[i].b];
    const startKey = keyOf(segs[i].a);
    let curKey = keyOf(segs[i].b);
    let closed = false;

    while (true) {
      if (curKey === startKey && chain.length >= 4) {
        chain.pop();
        closed = true;
        break;
      }
      const candidates = startMap.get(curKey);
      if (!candidates) break;
      let nextIdx = -1;
      for (let c = 0; c < candidates.length; c++) {
        if (!used[candidates[c]]) {
          nextIdx = candidates[c];
          break;
        }
      }
      if (nextIdx === -1) break;
      used[nextIdx] = 1;
      const nextPt = segs[nextIdx].b;
      chain.push(nextPt);
      curKey = keyOf(nextPt);
    }

    if (closed) {
      if (chain.length >= 3 && Math.abs(computeSignedArea2D(chain)) > 1e-3) {
        loops.push(chain);
      }
    } else if (chain.length >= 2) {
      openChains.push(chain);
    }
  }

  // Fallback stitch for tiny float gaps (< 0.08 mm)
  if (openChains.length > 0) {
    const chainUsed = new Uint8Array(openChains.length);
    for (let i = 0; i < openChains.length; i++) {
      if (chainUsed[i]) continue;
      chainUsed[i] = 1;
      const merged = openChains[i].slice();
      let progress = true;
      while (progress) {
        progress = false;
        const tail = merged[merged.length - 1];
        const head = merged[0];
        if (merged.length >= 3 && Math.hypot(tail.x - head.x, tail.y - head.y) < 0.08) {
          if (Math.hypot(tail.x - head.x, tail.y - head.y) < 1e-4) merged.pop();
          if (merged.length >= 3 && Math.abs(computeSignedArea2D(merged)) > 1e-3) {
            loops.push(merged);
          }
          break;
        }
        let bestIdx = -1;
        let bestDist = 0.08;
        for (let j = 0; j < openChains.length; j++) {
          if (chainUsed[j]) continue;
          const d = Math.hypot(tail.x - openChains[j][0].x, tail.y - openChains[j][0].y);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx !== -1) {
          chainUsed[bestIdx] = 1;
          for (let k = 1; k < openChains[bestIdx].length; k++) {
            merged.push(openChains[bestIdx][k]);
          }
          progress = true;
        }
      }
    }
  }

  return loops;
}

/**
 * Classify loops into outer contours (CCW) and their attached holes (CW).
 */
function buildPolygonHierarchy(loops) {
  if (loops.length === 0) return [];

  const meta = loops.map((pts, idx) => {
    const area = computeSignedArea2D(pts);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    return { idx, pts, area, absArea: Math.abs(area), minX, maxX, minY, maxY };
  });

  const depths = new Int32Array(meta.length);
  const parentIdx = new Int32Array(meta.length);
  parentIdx.fill(-1);

  for (let i = 0; i < meta.length; i++) {
    const probe = meta[i].pts[0];
    let depth = 0;
    let bestParent = -1;
    let bestParentArea = Infinity;

    for (let j = 0; j < meta.length; j++) {
      if (i === j) continue;
      if (meta[j].absArea <= meta[i].absArea) continue;
      // Fast AABB reject before point-in-polygon
      if (probe.x < meta[j].minX || probe.x > meta[j].maxX || probe.y < meta[j].minY || probe.y > meta[j].maxY) continue;
      if (pointInLoop2D(probe.x, probe.y, meta[j].pts)) {
        depth++;
        if (meta[j].absArea < bestParentArea) {
          bestParentArea = meta[j].absArea;
          bestParent = j;
        }
      }
    }
    depths[i] = depth;
    parentIdx[i] = bestParent;
  }

  const outers = new Map();
  for (let i = 0; i < meta.length; i++) {
    if (depths[i] % 2 === 0) {
      let pts = meta[i].pts;
      if (meta[i].area < 0) pts = pts.slice().reverse();
      outers.set(i, { contour: pts, holes: [] });
    }
  }

  for (let i = 0; i < meta.length; i++) {
    if (depths[i] % 2 === 1) {
      let pts = meta[i].pts;
      if (meta[i].area > 0) pts = pts.slice().reverse();
      const p = parentIdx[i];
      const host = outers.get(p);
      if (host) {
        host.holes.push(pts);
      }
    }
  }

  return Array.from(outers.values());
}

/**
 * Simplify & resample a 2D loop:
 *  - Collapses dense micro-edges from high-poly STLs (minEdgeLen ~ 0.18-0.25 mm)
 *    while preserving sharp corners (collinearity check).
 *  - Subdivides long edges (> maxEdgeLen) for crisp texture/displacement detail.
 */
function simplifyAndResampleLoop(pts, maxEdgeLen = 0.55, minEdgeLen = 0.18) {
  const n = pts.length;
  if (n < 3) return pts;

  // Step 1: Collapse dense vertices while keeping sharp bends (deviation > 0.02 mm)
  const cleaned = [pts[0]];
  const minSq = minEdgeLen * minEdgeLen;
  for (let i = 1; i < n; i++) {
    const prev = cleaned[cleaned.length - 1];
    const cur = pts[i];
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    if (dx * dx + dy * dy >= minSq) {
      cleaned.push(cur);
    } else if (i + 1 < n) {
      // Preserve sharp corner even if edge is shorter than minEdgeLen
      const next = pts[i + 1];
      const ux = next.x - prev.x, uy = next.y - prev.y;
      const uLen = Math.hypot(ux, uy);
      if (uLen > 1e-6) {
        const perp = Math.abs((cur.x - prev.x) * uy - (cur.y - prev.y) * ux) / uLen;
        if (perp > 0.025) cleaned.push(cur);
      }
    }
  }
  if (cleaned.length > 3) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    const dx = last.x - first.x, dy = last.y - first.y;
    if (dx * dx + dy * dy < minSq * 0.25) {
      cleaned.pop();
    }
  }
  if (cleaned.length < 3) return pts;

  // Step 2: Subdivide edges longer than maxEdgeLen
  const out = [];
  const m = cleaned.length;
  for (let i = 0; i < m; i++) {
    const a = cleaned[i];
    const b = cleaned[(i + 1) % m];
    out.push(a);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > maxEdgeLen) {
      const steps = Math.ceil(len / maxEdgeLen);
      for (let s = 1; s < steps; s++) {
        const f = s / steps;
        let nx = a.nx + f * (b.nx - a.nx);
        let ny = a.ny + f * (b.ny - a.ny);
        let nz = a.nz + f * (b.nz - a.nz);
        const nl = Math.hypot(nx, ny, nz) || 1;
        out.push({
          x: a.x + f * (b.x - a.x),
          y: a.y + f * (b.y - a.y),
          nx: nx / nl,
          ny: ny / nl,
          nz: nz / nl,
          excl: (a.excl && b.excl) ? 1 : 0,
        });
      }
    }
  }
  return out;
}

/**
 * Compute per-vertex 2D outward normals for a loop (CCW outer or CW hole).
 */
function computeLoopNormals2D(pts) {
  const n = pts.length;
  const normals = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];

    const dx1 = cur.x - prev.x, dy1 = cur.y - prev.y;
    const l1 = Math.hypot(dx1, dy1) || 1;
    const n1x = dy1 / l1, n1y = -dx1 / l1;

    const dx2 = next.x - cur.x, dy2 = next.y - cur.y;
    const l2 = Math.hypot(dx2, dy2) || 1;
    const n2x = dy2 / l2, n2y = -dx2 / l2;

    let nx = n1x + n2x;
    let ny = n1y + n2y;
    const nl = Math.hypot(nx, ny);
    if (nl < 1e-6) {
      nx = n1x; ny = n1y;
    } else {
      nx /= nl; ny /= nl;
    }
    normals[i] = { x: nx, y: ny };
  }
  return normals;
}

/**
 * Generate watertight sublayer pancake geometry for arbitrary 3D meshes.
 *
 * @param {object} params
 * @returns {{ positions: Float32Array, normals: Float32Array, triTools: Int32Array }}
 */
export function generateSublayerStaircaseMesh({
  positions,
  normals = null,
  excludeWeights = null,
  minZ = 0.0,
  maxZ = 20.0,
  shapePitch = 0.20,
  toolIds = [1, 2],
  topToolId = null,
  convexVal = 0.35,
  concaveVal = 0.0,
  profileMode = 0,
  shadingMode = 1,
  sampleFn,
  untexturedTool = 1,
  exclusionMode = 0,
  weaveParams = null,
}) {
  const triCount = (positions.length / 9) | 0;
  const numTools = Math.max(1, toolIds.length);
  const safeShapePitch = Math.max(0.04, shapePitch);
  const subPitch = safeShapePitch / numTools;
  const numSteps = Math.max(1, Math.ceil((maxZ - minZ) / safeShapePitch));

  // Build physical bottom-to-top stacking order so `topToolId` is always printed
  // last (topmost sublayer = exposed on step terraces) without altering shading `toolIds`.
  const stackOrder = (topToolId != null && toolIds.includes(topToolId))
    ? [...toolIds.filter(id => id !== topToolId), topToolId]
    : toolIds.slice();

  // Adaptive 2D contour resolution based on model XY span (keeps output compact & fast)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const xySpan = Math.max(10, Math.hypot(maxX - minX, maxY - minY));
  const maxEdgeLen = Math.max(0.55, Math.min(1.20, xySpan / 85));
  const minEdgeLen = Math.max(0.25, Math.min(0.60, xySpan / 180));

  // Single-pass O(T * avgSpan) plane slicing across all modeling steps
  const segsByStep = extractAllPlaneSegments(
    positions,
    normals,
    excludeWeights,
    triCount,
    minZ,
    safeShapePitch,
    numSteps
  );

  // Chunked flat typed-array builder
  const CHUNK_TRIS = 65536;
  const posChunks = [];
  const nrmChunks = [];
  const toolChunks = [];
  let curPos = new Float32Array(CHUNK_TRIS * 9);
  let curNrm = new Float32Array(CHUNK_TRIS * 9);
  let curTool = new Int32Array(CHUNK_TRIS);
  let curCount = 0;
  let totalTris = 0;

  function pushTri(x0, y0, z0, x1, y1, z1, x2, y2, z2, nx, ny, nz, toolId) {
    if (curCount >= CHUNK_TRIS) {
      posChunks.push(curPos);
      nrmChunks.push(curNrm);
      toolChunks.push(curTool);
      curPos = new Float32Array(CHUNK_TRIS * 9);
      curNrm = new Float32Array(CHUNK_TRIS * 9);
      curTool = new Int32Array(CHUNK_TRIS);
      curCount = 0;
    }
    const b = curCount * 9;
    curPos[b]     = x0; curPos[b + 1] = y0; curPos[b + 2] = z0;
    curPos[b + 3] = x1; curPos[b + 4] = y1; curPos[b + 5] = z1;
    curPos[b + 6] = x2; curPos[b + 7] = y2; curPos[b + 8] = z2;

    curNrm[b]     = nx; curNrm[b + 1] = ny; curNrm[b + 2] = nz;
    curNrm[b + 3] = nx; curNrm[b + 4] = ny; curNrm[b + 5] = nz;
    curNrm[b + 6] = nx; curNrm[b + 7] = ny; curNrm[b + 8] = nz;

    curTool[curCount] = toolId;
    curCount++;
    totalTris++;
  }

  const _weaveOpts = weaveParams ? { ...weaveParams } : {};

  function computeDispForPoint(pt, n2d, zLayerMid, sampleRes, cx, cy) {
    if (pt.excl) {
      if (exclusionMode === 0 || exclusionMode === 3) {
        return 0.0;
      }
      if (exclusionMode === 1) {
        return computeLouverDisplacement(
          untexturedTool,
          zLayerMid,
          minZ,
          subPitch,
          toolIds,
          convexVal,
          concaveVal,
          profileMode,
          1.0,
          0,
          null,
          null
        );
      }
    }

    _weaveOpts.x = pt.x;
    _weaveOpts.y = pt.y;
    _weaveOpts.nx = n2d.x;
    _weaveOpts.ny = n2d.y;
    _weaveOpts.u = sampleRes.u ?? null;
    _weaveOpts.v = sampleRes.v ?? null;
    _weaveOpts.cx = cx;
    _weaveOpts.cy = cy;

    return computeLouverDisplacement(
      sampleRes.targetTool,
      zLayerMid,
      minZ,
      subPitch,
      toolIds,
      convexVal,
      concaveVal,
      profileMode,
      sampleRes.blendWeight ?? 1.0,
      shadingMode,
      sampleRes.multiColorInfo ?? null,
      _weaveOpts
    );
  }

  function emitSlab(contourPts, holeLists, zBot, zTop, toolId) {
    const cV2 = new Array(contourPts.length);
    for (let i = 0; i < contourPts.length; i++) {
      cV2[i] = new THREE.Vector2(contourPts[i].x, contourPts[i].y);
    }
    const hV2 = new Array(holeLists.length);
    for (let h = 0; h < holeLists.length; h++) {
      const hole = holeLists[h];
      const arr = new Array(hole.length);
      for (let i = 0; i < hole.length; i++) {
        arr[i] = new THREE.Vector2(hole[i].x, hole[i].y);
      }
      hV2[h] = arr;
    }

    let faces;
    try {
      faces = THREE.ShapeUtils.triangulateShape(cV2, hV2);
    } catch {
      return;
    }
    if (!faces || faces.length === 0) return;

    const allPts = contourPts.slice();
    for (let h = 0; h < holeLists.length; h++) {
      const hole = holeLists[h];
      for (let i = 0; i < hole.length; i++) {
        allPts.push(hole[i]);
      }
    }

    // 1. Top (+Z) and Bottom (-Z) caps
    for (let f = 0; f < faces.length; f++) {
      let i0 = faces[f][0], i1 = faces[f][1], i2 = faces[f][2];
      const p0 = allPts[i0], p1 = allPts[i1], p2 = allPts[i2];
      const cross = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      if (cross < 0) {
        const tmp = i1; i1 = i2; i2 = tmp;
      }
      const a = allPts[i0], b = allPts[i1], c = allPts[i2];
      pushTri(a.x, a.y, zTop, b.x, b.y, zTop, c.x, c.y, zTop, 0, 0, 1, toolId);
      pushTri(a.x, a.y, zBot, c.x, c.y, zBot, b.x, b.y, zBot, 0, 0, -1, toolId);
    }

    // 2. Vertical sidewalls
    const allLoops = [contourPts, ...holeLists];
    for (let li = 0; li < allLoops.length; li++) {
      const loop = allLoops[li];
      const n = loop.length;
      for (let i = 0; i < n; i++) {
        const p0 = loop[i];
        const p1 = loop[(i + 1) % n];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy);
        if (len < 1e-7) continue;
        const nx = dy / len;
        const ny = -dx / len;
        pushTri(p0.x, p0.y, zBot, p1.x, p1.y, zBot, p1.x, p1.y, zTop, nx, ny, 0, toolId);
        pushTri(p0.x, p0.y, zBot, p1.x, p1.y, zTop, p0.x, p0.y, zTop, nx, ny, 0, toolId);
      }
    }
  }

  const SLAB_Z_EPS = Math.min(0.0005, subPitch * 0.02);

  for (let k = 0; k < numSteps; k++) {
    const segs = segsByStep[k];
    segsByStep[k] = null; // free memory incrementally
    if (segs.length < 3) continue;

    const zStepBot = minZ + k * safeShapePitch;
    const zMid = zStepBot + 0.5 * safeShapePitch;
    if (zMid > maxZ) break;

    const rawLoops = chainSegmentsToLoops(segs);
    if (rawLoops.length === 0) continue;

    const polygons = buildPolygonHierarchy(rawLoops);
    if (polygons.length === 0) continue;

    const preparedPolys = [];
    for (let pi = 0; pi < polygons.length; pi++) {
      const poly = polygons[pi];
      const contour = simplifyAndResampleLoop(poly.contour, maxEdgeLen, minEdgeLen);
      if (contour.length < 3) continue;

      let cx = 0, cy = 0;
      for (let i = 0; i < contour.length; i++) { cx += contour[i].x; cy += contour[i].y; }
      cx /= contour.length; cy /= contour.length;

      const cNormals = computeLoopNormals2D(contour);
      const cSamples = new Array(contour.length);
      for (let i = 0; i < contour.length; i++) {
        const pt = contour[i];
        cSamples[i] = sampleFn(pt.x, pt.y, zMid, pt.nx, pt.ny, pt.nz);
      }

      const holesData = [];
      for (let hi = 0; hi < poly.holes.length; hi++) {
        const hole = simplifyAndResampleLoop(poly.holes[hi], maxEdgeLen, minEdgeLen);
        if (hole.length < 3) continue;
        const hNormals = computeLoopNormals2D(hole);
        const hSamples = new Array(hole.length);
        for (let i = 0; i < hole.length; i++) {
          const pt = hole[i];
          hSamples[i] = sampleFn(pt.x, pt.y, zMid, pt.nx, pt.ny, pt.nz);
        }
        holesData.push({ pts: hole, normals: hNormals, samples: hSamples });
      }

      preparedPolys.push({ contour, cNormals, cSamples, holesData, cx, cy });
    }

    for (let s = 0; s < numTools; s++) {
      const zBot = Math.fround(zStepBot + s * subPitch);
      const zTop = Math.fround(zStepBot + (s + 1) * subPitch - SLAB_Z_EPS);
      const activeTool = stackOrder[s];
      // Map physical sublayer tool to its logical index in `toolIds` so shading/blendWeight
      // remains strictly bound to palette order while stacking order puts `topToolId` on top.
      const logicalIdx = Math.max(0, toolIds.indexOf(activeTool));
      const zLayerMid = minZ + (k * numTools + logicalIdx + 0.5) * subPitch;

      for (let pi = 0; pi < preparedPolys.length; pi++) {
        const pp = preparedPolys[pi];

        const dispContour = new Array(pp.contour.length);
        for (let i = 0; i < pp.contour.length; i++) {
          const pt = pp.contour[i];
          const n2d = pp.cNormals[i];
          const d = computeDispForPoint(pt, n2d, zLayerMid, pp.cSamples[i], pp.cx, pp.cy);
          dispContour[i] = {
            x: Math.fround(pt.x + n2d.x * d),
            y: Math.fround(pt.y + n2d.y * d),
          };
        }

        const dispHoles = [];
        for (let hi = 0; hi < pp.holesData.length; hi++) {
          const hd = pp.holesData[hi];
          const dispH = new Array(hd.pts.length);
          for (let i = 0; i < hd.pts.length; i++) {
            const pt = hd.pts[i];
            const n2d = hd.normals[i];
            const d = computeDispForPoint(pt, n2d, zLayerMid, hd.samples[i], pp.cx, pp.cy);
            dispH[i] = {
              x: Math.fround(pt.x + n2d.x * d),
              y: Math.fround(pt.y + n2d.y * d),
            };
          }
          if (computeSignedArea2D(dispH) < -1e-3) {
            dispHoles.push(dispH);
          }
        }

        if (computeSignedArea2D(dispContour) > 1e-3) {
          emitSlab(dispContour, dispHoles, zBot, zTop, activeTool);
        }
      }
    }
  }

  if (curCount > 0) {
    posChunks.push(curPos.subarray(0, curCount * 9));
    nrmChunks.push(curNrm.subarray(0, curCount * 9));
    toolChunks.push(curTool.subarray(0, curCount));
  }

  const outPos = new Float32Array(totalTris * 9);
  const outNrm = new Float32Array(totalTris * 9);
  const outTools = new Int32Array(totalTris);
  let off = 0;
  for (let c = 0; c < posChunks.length; c++) {
    outPos.set(posChunks[c], off * 9);
    outNrm.set(nrmChunks[c], off * 9);
    outTools.set(toolChunks[c], off);
    off += toolChunks[c].length;
  }

  return {
    positions: outPos,
    normals: outNrm,
    triTools: outTools,
  };
}
