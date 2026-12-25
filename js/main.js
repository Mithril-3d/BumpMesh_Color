/*
 * Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as THREE from 'three';
import { initViewer, loadGeometry, setMeshMaterial, setMeshGeometry, setWireframe,
         getControls, getCamera, getCurrentMesh,
         setExclusionOverlay, setHoverPreview, setViewerTheme,
         setProjection, requestRender,
         clearDiagOverlays, setDiagEdges, addDiagFaces,
         setRotationGizmo, isGizmoDragging, getViewerThumbnail,
         generateColorThumbnail,
         updateSceneBounds, fitCameraToMesh, setTurntable } from './viewer.js?v=20261225_01';
import { loadModelFile, computeBounds, getTriangleCount, loadSTLFromUrl, loadOBJFromUrl }  from './stlLoader.js?v=20261225_01';
import { estimateStep } from './stepLoader.js?v=20261225_01';
import { resolveStepSettings } from './stepConvert.js?v=20260908d';
import { computeSmartResolution } from './smartResolution.js?v=20261225_01';
import { loadFullPreset, buildThumbPreviewPreset, prefetchDefaultFavourites, loadCustomTexture, IMAGE_PRESETS }  from './presetTextures.js?v=20261121_07';
import { getCustomTextureFile } from './customTextures.js?v=20260929_130';
import { initTextureGallery } from './textureGallery.js?v=20261128_05';
import { initSidebarToggle } from './sidebarToggle.js?v=20260929_130';
import { initTuringController } from './turingController.js?v=20261225_01';
import { computeMeshCurvatureShading } from './meshCurvature.js?v=20261225_01';
import {
  computeAutoFitDimensions,
  createCylinderGeometry,
  createNgonPrismGeometry,
  createBowlGeometry,
  createCubeGeometry,
} from './proceduralModels.js';
import {
  renderProceduralPattern,
  PRESET_PALETTES,
  DEFAULT_TEXTURE_GENERATOR_PARAMS,
  hexToRgb,
  rgbToHex,
  schlickBias,
  applyProfile,
  lerpColor,
} from './textureGenerator.js?v=20261225_01';
import { createPreviewMaterial, updateMaterial, MAX_LAYERS } from './previewMaterial.js?v=20261225_01';
import { PaintTree } from './paintTree.js';
import { subdivide }          from './subdivision.js?v=20260908d';
import { regularizeMesh }     from './regularize.js?v=20260908d';
import { exportSTL, export3MF, exportMultiColor3MF } from './exporter.js?v=20261225_01';
import { runExportPipeline } from './exportPipeline.js?v=20261225_01';
import { quantizeImage, quantizeImageWithPalette, getToolAtUV } from './colorQuantization.js?v=20261121_04';
import { assignToolsToTriangles, isPointInTri } from './meshPartition.js?v=20261225_01';
import {
  getLayerIndex,
  getInterleavedToolAtLayer,
  computeInterleavedDisplacement,
  computeColorBlendWeight,
  computeLuminanceBlendWeight,
  computeMultiColorBlend,
  computeFilamentBlend,
  generateInterleavedTable
} from './layerBlending.js?v=20261225_01';
import { sliceMeshWatertight, applyLayerAlignedDisplacement } from './layerSlicing.js?v=20261225_01';
import { generateSublayerStaircaseMesh } from './sublayerSlicing.js?v=20261205_03';
import { generateWeaveRubberBandTube } from './weaveTubeGenerator.js?v=20261225_01';
import { sampleRGBBilinear } from './displacement.js?v=20261225_02';
import { buildAdjacency, bucketFill,
         buildExclusionOverlayGeo, buildFaceWeights } from './exclusion.js?v=20260908d';
import { buildSoftExclusion, softPaintedFaces } from './softMask.js';
import { runFastDiagnostics, runExpensiveDiagnostics,
         getEdgePositions, getShellAssignments } from './meshValidation.js?v=20261225_01';
import { t, tHtml, initLang, setLang, getLang, applyTranslations, TRANSLATIONS } from './i18n.js?v=20261225_03';
import { getScaleReferenceLengths, computeUV, MODE_CYLINDRICAL, MODE_MESH_UV, MODE_SURFACE_NORMAL,
         isStampActive, stampFrame, stampUV, stampUntouchedFaces, buildStampDepth,
         STAMP_DEPTH_RES, stampAxes, stampSurfaceAt } from './mapping.js?v=20261031_2115';
import { QuantizedPointMap } from './meshIndex.js';
import { APP_VERSION } from './version.js?v=20261225_01';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

// ── State ─────────────────────────────────────────────────────────────────────

let currentGeometry   = null;   // original loaded geometry
let currentBounds     = null;   // bounds of the original geometry
// Forward rigid transform from the file's original coordinates to the in-app
// (centered, possibly rotated) working space: mem = poseRot·orig + poseTrans.
// Import centering, in-app rotation, and place-on-face all fold into it; the
// full INVERSE is applied on export so files leave BumpMesh in their original
// position AND orientation (issue #82) — in-app rotation is a texturing aid,
// not part of the output.
let currentPoseRot    = new THREE.Quaternion();
let currentPoseTrans  = new THREE.Vector3();
let _rotatePoseSnapshot = null; // { rot, trans } captured on rotate-mode entry, restored by the reset button alongside _rotateOriginalPositions
let currentStlName    = 'model'; // base filename of the loaded STL (no extension)
let currentStlExt     = '.stl';  // source file extension (.stl/.obj/.3mf/.step/.stp), for the stats line
let activeMapEntry    = null;   // { name, texture, imageData, width, height, isCustom? }
let _lastCustomMap    = null;   // most recent uploaded/imported custom-map entry, kept across preset switches so the thumbnail can re-activate it
let previewMaterial   = null;
let isExporting       = false;
let isBaking          = false;
let previewDebounce   = null;

// ── Preset & Auto-fit Model State ─────────────────────────────────────────────
let autoFitUnlocked   = false;   // secret mode unlocked
let currentModelMode  = 'preset'; // 'preset' | 'autofit'
let currentPresetKey  = 'cube';
let autoFitShape      = 'ngon';   // 'ngon' | 'cylinder' | 'bowl'
let autoFitHeight     = 100;      // mm
let autoFitRepeat     = 1;        // panels per circumference
let autoFitNgon       = 6;        // sides for n-gon (>= 3)

// ── Storage Keys and Mode ───────────────────────────────────────────────────
const PROJECT_STORAGE_KEY = 'bumpmesh-settings';
const STORAGE_MODE_KEY    = 'bumpmesh-storage-mode';

let currentStorageMode = 'session';
try {
  const savedMode = localStorage.getItem(STORAGE_MODE_KEY);
  if (savedMode === 'local' || savedMode === 'session') {
    currentStorageMode = savedMode;
  }
} catch { /* quota / private mode */ }

function getActiveStorage() {
  return currentStorageMode === 'local' ? localStorage : sessionStorage;
}

// Boundary edge data texture for per-fragment falloff in bump-only preview
let _boundaryEdgeTex   = null;
let _boundaryEdgeCount = 0;
let _falloffDirty      = true;   // recompute falloff on next updateFaceMask
let _falloffGeometry   = null;   // geometry the falloff was last computed for

// ── Surface paint state ───────────────────────────────────────────────────────
// All layers' surface masks live in one PaintTree over currentGeometry
// (js/paintTree.js): triangles split adaptively under the brush, paint per
// layer. The viewer shows the flattened tree (paintGeometry) whenever a face
// is split, the base mesh otherwise.
let paintTree          = null;
let paintGeometry      = null;        // flattened tree mesh, or null when no face is split
let paintFlat          = null;        // paintTree.flatten() result behind paintGeometry
let _paintStructureVersion = -1;
let _paintCoverCache   = new Map();   // per (slot, geometry): paint arrays for the current paintVersion
let excludedFaces      = new Set();   // triangle indices in currentGeometry
let triangleAdjacency  = null;        // Array from buildAdjacency
let triangleCentroids  = null;        // Float32Array from buildAdjacency
let triangleFaceNormals = null;       // Float32Array — local-space unit face normal per tri
let exclusionTool      = null;        // 'brush' | 'bucket' | null
let eraseMode          = false;
let brushIsRadius      = true;
let brushRadius        = 5.0;
let brushHardness      = 0.5;         // circle brush: 1 = hard, leaf-exact; < 1 = soft, coverage per tree vertex
let brushPrecision     = true;        // circle brush: true = Precision (refines under the stroke), false = Standard (whole triangles)
let bucketThreshold    = 20;
let isPainting         = false;
let selectionMode      = false;       // false = exclude painted faces; true = include only painted faces
let maskModeChosen     = false;       // false until the user (or a loaded/seeded mask) engages surface masking — neither mode button is highlighted
let _lastHoverTriIdx   = -1;          // last triangle index used for hover preview
let _lastHoverKey      = '';          // Standard circle brush: erase flag + faces of the last hover preview
let placeOnFaceActive  = false;       // true while "Place on Face" mode is active
let stampPlaceActive   = false;       // true while the next click on the model places the stamp
let _stampDragging     = false;       // true from a stamp press until release (the stamp follows the cursor)
let _stampGrab         = null;        // grab offset while dragging the patch itself (null = centre follows the cursor)
let _stampLastSurface  = null;        // Surface normal: the surface point under the cursor on the previous drag frame
let _stampWheelArmed   = false;       // after a stamp press: the wheel resizes the stamp until the next press elsewhere
let _stampHoverCursor  = false;       // the 'move' cursor is showing over the stamp's patch
let rotateActive       = false;       // true while rotate mode is active
let rotateAngles       = { x: 0, y: 0, z: 0 };  // accumulated rotation in degrees
let _rotateOriginalPositions = null;  // Float32Array snapshot before any rotation
const _raycaster       = new THREE.Raycaster();
let _lastPaintHitPoint = null;        // THREE.Vector3 — last brush paint position for shift-line
let _shiftLineMesh     = null;        // THREE.Line — preview line from last paint to cursor
let _lastEffectiveTexture = null;
let _effectiveMapCache    = null;
let _effectiveMapCacheKey = null;

const settings = {
  mappingMode:   5,     // Triplanar default
  // Texture tile size in ABSOLUTE millimetres (one full repeat along U/V).
  // Initialized per model on load: DEFAULT_TILE_FRACTION × largest bbox edge
  // (the default 50 mm cube → 25 mm). Consumers convert to relative factors
  // via mapping.js scaleMmToRelative.
  scaleU:        25,
  scaleV:        25,
  amplitude:     0.5,
  textureHeight: 0.5,
  invertDisplacement: false,
  invertTexture: false,
  offsetU:       0.0,
  offsetV:       0.0,
  rotation:      0,
  refineLength:  1.0,
  maxTriangles:  750_000,
  lockScale:     true,
  untexturedToolId: 4,
  bottomAngleLimit: 5,
  topAngleLimit:    20,
  mappingBlend:     1,
  seamBandWidth:    0.5,
  textureSmoothing: 0,
  // Laplacian smoothing iterations applied to the per-vertex blend normal
  // (only the normal that drives projection-direction blend weights — not
  // the displacement direction). 0 = off, 4–8 = noticeable seam smoothing,
  // higher = diminishing returns and risk of losing macro orientation.
  blendNormalSmoothing: 32,
  capAngle:         20,
  boundaryFalloff:  0,
  // Shape of the 0→1 displacement ramp inside the boundary-falloff band:
  // 'linear' (constant slope), 'scurve' (smoothstep, eased at both ends),
  // 'ease' (quadratic ease-in, gentlest at the mask edge). Old snapshots
  // without the key fall back to 'linear' — the only ramp they had.
  boundaryFalloffCurve: 'ease',
  symmetricDisplacement: false,
  noDownwardZ: false,
  smoothBottom: true,
  harvestFlatFaces: true,
  harvestTol: 0.005,
  // Preserve Untextured Surfaces (beta): regularize + decimation leave faces
  // excluded from texturing (painted mask, selection mode, top/bottom angle
  // masks) completely untouched, so original fillets and fine CAD detail
  // survive. Subdivision already skips their interior edges regardless.
  preserveUntextured: true,
  useDisplacement: false,
  // Cylindrical-mode controls.
  // null/undefined → derive from bounds (preserves legacy / non-cylindrical behavior).
  snapSeamlessWrap: true,
  cylinderCenterX:  null,
  cylinderCenterY:  null,
  cylinderRadius:   null,
  cylinderPanelMinimized: false,
  stampOnce:    false,
  stampCenterX: null,
  stampCenterY: null,
  stampCenterZ: null,
  stampSide:    null,
  stampNormalX: null,
  stampNormalY: null,
  stampNormalZ: null,
  // Regularize Mesh.  Two-step pipeline applied after the initial subdivide:
  // collapse sliver chains, then re-subdivide stretched edges back to a
  // multiple of refineLength.  Always on with these standard values — the
  // knobs here mirror regularize.js opts; second-pass cap is for the
  // post-regularize subdivide step in main.js.
  regularizeEnabled:        true,
  regularizeAspectThreshold: 5,
  regularizeSlack:           3.0,
  regularizeAggressiveSlack: 8.0,
  regularizeExtremeAspect:   8,
  regularizeNormalDeg:       15,
  regularizeAggressiveNormalDeg: 25,
  regularizeSecondPassMul:   1.1,
};

// ── Texture layers ────────────────────────────────────────────────────────────
// A layer is a texture plus its own projection/displacement settings
// (LAYER_KEYS) and its own surface mask. The ACTIVE layer lives in the
// existing globals — settings.*, activeMapEntry, excludedFaces, softPaint,
// selectionMode, maskModeChosen and the precision state — so the sidebar
// edits it exactly as it always did; the other layers are kept as plain data
// in `layers` and only feed the preview shader and the export pipeline.
// Switching layers stores the live state into layers[activeLayer] and
// materialises the new one through the same code path a project load uses.
// Everything else in `settings` (resolution, triangle limit, angle masks,
// bottom handling, regularize knobs) stays global.
const LAYER_KEYS = [
  'mappingMode', 'scaleU', 'scaleV', 'lockScale',
  'offsetU', 'offsetV', 'rotation',
  'amplitude', 'textureHeight', 'invertDisplacement', 'invertTexture', 'textureSmoothing',
  'symmetricDisplacement', 'mappingBlend', 'seamBandWidth', 'capAngle',
  'boundaryFalloff', 'boundaryFalloffCurve',
  'snapSeamlessWrap', 'cylinderCenterX', 'cylinderCenterY', 'cylinderRadius',
  'stampOnce', 'stampCenterX', 'stampCenterY', 'stampCenterZ', 'stampSide',
  'stampNormalX', 'stampNormalY', 'stampNormalZ',
];
let layers = [];        // layer records, composition order (first = bottom); see _newLayer
let activeLayer = 0;    // index into `layers` of the layer the sidebar edits
let _layerSeq = 0;

// ── Texture layers: data model & helpers ──────────────────────────────────────

function _ensureAttr(geometry, name, count, itemSize, fillVal = 0.0) {
  let attr = geometry.getAttribute(name);
  if (!attr || attr.count !== count || attr.itemSize !== itemSize) {
    const arr = new Float32Array(count * itemSize);
    if (fillVal !== 0.0) arr.fill(fillVal);
    attr = new THREE.BufferAttribute(arr, itemSize);
    geometry.setAttribute(name, attr);
  }
  return attr;
}

function _createPaintTree(adjData) {
  if (!adjData || !currentGeometry) return;
  paintTree = new PaintTree({
    positions: currentGeometry.attributes.position.array,
    vertId: adjData.vertId, vertCount: adjData.vertCount,
    adjacency: adjData.adjacency, faceNormals: adjData.faceNormals,
  });
  for (const L of layers) paintTree.addLayer(L.id);
  _dropPaintGeometry();
}

function _rebuildPaintTreeKeepingPaint(adjData) {
  const data = paintTree ? paintTree.serialize({ leafCov: true }) : null;
  _createPaintTree(adjData);
  if (data && !paintTree.deserialize(data)) console.warn('[stlTexturizer] surface paint could not follow the re-welded mesh');
}

function _importLegacyMask(slot, mask) {
  if (!paintTree || slot < 0 || !mask) return;
  const triCount = paintTree.baseTriCount;
  const faces = (Array.isArray(mask.excluded) ? mask.excluded : []).filter(i => Number.isInteger(i) && i >= 0 && i < triCount);
  if (faces.length) paintTree.paintFaces(slot, faces, false);
  const soft = mask.soft;
  if (soft && Array.isArray(soft.corners) && Array.isArray(soft.values)) {
    const n = Math.min(soft.corners.length, soft.values.length);
    const corners = [], values = [];
    for (let j = 0; j < n; j++) {
      const c = soft.corners[j], v = soft.values[j];
      if (Number.isInteger(c) && c >= 0 && c < triCount * 3 && v > 0) { corners.push(c); values.push(Math.min(1, v)); }
    }
    if (corners.length) paintTree.setBaseCoverage(slot, corners, values);
  }
}

function _syncTreeLayers() {
  if (!paintTree) return;
  const ids = new Set(layers.map(L => L.id));
  for (const tl of [...paintTree.layers]) if (!ids.has(tl.id)) paintTree.removeLayer(tl.id);
  for (const L of layers) paintTree.addLayer(L.id);
}

function _activeSlot() { return paintTree && layers[activeLayer] ? paintTree.layerSlot(layers[activeLayer].id) : -1; }
function _slotOf(i)    { return paintTree && layers[i] ? paintTree.layerSlot(layers[i].id) : -1; }

function _dropPaintGeometry() {
  if (paintGeometry) paintGeometry.dispose();
  paintGeometry = null;
  paintFlat = null;
  _paintStructureVersion = -1;
  _paintCoverCache = new Map();
}

function _paintDisplayGeometry() { return paintGeometry || currentGeometry; }

function _displayGeometry() {
  return (settings.useDisplacement && dispPreviewGeometry) ? dispPreviewGeometry : _paintDisplayGeometry();
}

function _refreshPaintGeometry() {
  if (!paintTree || !currentGeometry) return false;
  if (paintTree.structureVersion === _paintStructureVersion) return false;
  _paintStructureVersion = paintTree.structureVersion;
  _paintCoverCache = new Map();
  if (paintTree.isFlat) {
    if (paintGeometry) paintGeometry.dispose();
    paintGeometry = null;
    paintFlat = null;
  } else {
    const flat = paintTree.flatten(currentGeometry.attributes.normal ? currentGeometry.attributes.normal.array : null);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(flat.positions, 3));
    if (flat.normals) geo.setAttribute('normal', new THREE.BufferAttribute(flat.normals, 3));
    if (triangleFaceNormals) {
      const fn = new Float32Array(flat.triCount * 9);
      for (let t = 0; t < flat.triCount; t++) {
        const f = flat.faceParentId[t] * 3;
        const x = triangleFaceNormals[f], y = triangleFaceNormals[f + 1], z = triangleFaceNormals[f + 2];
        const o = t * 9;
        fn[o] = x; fn[o + 1] = y; fn[o + 2] = z; fn[o + 3] = x; fn[o + 4] = y; fn[o + 5] = z; fn[o + 6] = x; fn[o + 7] = y; fn[o + 8] = z;
      }
      geo.setAttribute('faceNormal', new THREE.Float32BufferAttribute(fn, 3));
    }
    if (paintGeometry) paintGeometry.dispose();
    paintGeometry = geo;
    paintFlat = flat;
  }
  _falloffDirty = true;
  if (!(settings.useDisplacement && dispPreviewGeometry)) setMeshGeometry(_paintDisplayGeometry());
  return true;
}

function _layerPaintOn(slot, geometry) {
  if (!paintTree || slot < 0 || !geometry) return { paint: null, hard: null };
  const key = slot + ':' + (geometry === currentGeometry ? 'base' : geometry === paintGeometry ? 'paint' : geometry === dispPreviewGeometry ? 'disp' : 'x');
  const hit = _paintCoverCache.get(key);
  const version = slot === _activeSlot() ? paintTree.paintVersion : -1 - paintTree.structureVersion;
  if (hit && hit.version === version && hit.geometry === geometry) return hit;
  let r;
  if (geometry === paintGeometry && paintFlat) r = paintTree.flatPaint(slot, paintFlat);
  else if (geometry === currentGeometry) r = paintTree.basePaint(slot);
  else if (geometry === dispPreviewGeometry && dispPreviewParentMap) r = _sampledPaint(slot, geometry, dispPreviewParentMap);
  else r = { paint: null, hard: null };
  r.version = version;
  r.geometry = geometry;
  _paintCoverCache.set(key, r);
  return r;
}

function _sampledPaint(slot, geometry, parentMap) {
  const pos = geometry.attributes.position.array;
  const triCount = parentMap.length;
  const paint = new Float32Array(triCount * 3);
  const hard = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const f = parentMap[t];
    let allHard = true;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      const v = paintTree.samplePaint(slot, f, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      paint[i] = v;
      if (v < 1) allHard = false;
    }
    hard[t] = allHard ? 1 : 0;
  }
  return { paint, hard };
}

function _layerCoverOn(i, geometry) {
  const includeOnly = i === activeLayer ? selectionMode : !!layers[i]?.includeOnly;
  const src = _layerPaintOn(_slotOf(i), geometry);
  if (src.coverFor === includeOnly && src.cover !== undefined) return { cover: src.cover, hardMasked: src.hardMasked };
  const { paint, hard } = src;
  const triCount = geometry.attributes.position.count / 3;
  if (!paint) {
    src.coverFor = includeOnly;
    src.cover = includeOnly ? new Float32Array(triCount * 3) : null;
    src.hardMasked = includeOnly ? new Uint8Array(triCount).fill(1) : null;
    return { cover: src.cover, hardMasked: src.hardMasked };
  }
  const cover = new Float32Array(paint.length);
  const hardMasked = new Uint8Array(triCount);
  if (includeOnly) {
    for (let k = 0; k < paint.length; k++) cover[k] = paint[k];
    for (let t = 0; t < triCount; t++) {
      hardMasked[t] = (!hard[t] && paint[t * 3] === 0 && paint[t * 3 + 1] === 0 && paint[t * 3 + 2] === 0) ? 1 : 0;
    }
  } else {
    for (let k = 0; k < paint.length; k++) cover[k] = 1 - paint[k];
    hardMasked.set(hard);
  }
  src.coverFor = includeOnly; src.cover = cover; src.hardMasked = hardMasked;
  return { cover, hardMasked };
}

function _layerSettingsSnapshot() {
  const o = {};
  for (const k of LAYER_KEYS) o[k] = settings[k];
  o.scaleUnit = 'mm';
  return o;
}

function _newLayer(opts = {}) {
  return {
    id: ++_layerSeq,
    settings: _layerSettingsSnapshot(),
    mapName:  activeMapEntry?.name ?? null,
    customId: activeMapEntry?.customId ?? null,
    mapEntry: activeMapEntry,
    includeOnly: false,
    maskModeChosen: false,
    visible: true,
    blendAdd: false,
    ...opts,
  };
}

function _storeActiveLayer() {
  const L = layers[activeLayer];
  if (!L) return;
  L.settings = _layerSettingsSnapshot();
  L.mapEntry = activeMapEntry;
  L.mapName  = activeMapEntry?.name ?? null;
  L.customId = activeMapEntry?.customId ?? null;
  L.includeOnly = selectionMode;
  L.maskModeChosen = maskModeChosen;
}

function _mapEntryInUse(entry) {
  if (!entry) return false;
  return layers.some((L, i) => i !== activeLayer && L.mapEntry === entry);
}

function _activateLayer(idx, { commitUndo = true } = {}) {
  if (idx === activeLayer || idx < 0 || idx >= layers.length) return;
  _flushUndoCapture();
  if (exclusionTool) setExclusionTool(null);
  _storeActiveLayer();
  activeLayer = idx;
  _undoApplyDepth++;
  try { _materialiseActiveLayer(); } finally { _undoApplyDepth--; }
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
  _autoSaveSettings();
  if (commitUndo) _commitUndoCapture();
}

function _materialiseActiveLayer() {
  const L = layers[activeLayer];
  if (!L) return;
  const pausedBefore = _autoSavePaused;
  _autoSavePaused = true;
  try {
    applySettingsSnapshot(L.settings);
    _applyLayerMap(L);
    setSelectionMode(!!L.includeOnly, { clear: false });
    maskModeChosen = !!L.maskModeChosen || selectionMode;
    updateMaskModeButtons();
    _falloffDirty = true;
    refreshExclusionOverlay();
  } finally {
    _autoSavePaused = pausedBefore;
  }
}

function _applyLayerMap(L) {
  if (L.mapEntry && L.mapEntry.texture) {
    if (L.mapEntry.isCustom) { _useCustomMap(L.mapEntry, false); return; }
    if (_selectPresetByName(L.mapEntry.name)) return;
  }
  if (L.customId) { selectCustomTexture(L.customId, false); return; }
  if (L.mapName && _selectPresetByName(L.mapName)) return;
  activeMapEntry = null;
  updatePreview();
}

function _addLayer() {
  if (layers.length >= MAX_LAYERS) return;
  _flushUndoCapture();
  if (exclusionTool) setExclusionTool(null);
  _storeActiveLayer();
  layers.push(_newLayer({ includeOnly: true, maskModeChosen: true }));
  activeLayer = layers.length - 1;
  _syncTreeLayers();
  _undoApplyDepth++;
  try { _materialiseActiveLayer(); } finally { _undoApplyDepth--; }
  maskModeChosen = true;
  updateMaskModeButtons();
  if (!exclusionTool) setExclusionTool('bucket');
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
  _autoSaveSettings();
  _commitUndoCapture();
}

function _removeLayer(idx) {
  if (layers.length <= 1 || idx < 0 || idx >= layers.length) return;
  _flushUndoCapture();
  if (idx === activeLayer) {
    if (exclusionTool) setExclusionTool(null);
    layers.splice(idx, 1);
    activeLayer = Math.min(idx, layers.length - 1);
    _syncTreeLayers();
    _undoApplyDepth++;
    try { _materialiseActiveLayer(); } finally { _undoApplyDepth--; }
  } else {
    layers.splice(idx, 1);
    if (idx < activeLayer) activeLayer--;
    _syncTreeLayers();
  }
  _refreshPaintGeometry();
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
  _autoSaveSettings();
  _commitUndoCapture();
}

function _setLayerVisible(idx, visible) {
  const L = layers[idx];
  if (!L || L.visible === visible) return;
  _flushUndoCapture();
  L.visible = visible;
  _falloffDirty = true;
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
  _autoSaveSettings();
  _commitUndoCapture();
}

function _setLayerBlendAdd(idx, blendAdd) {
  const L = layers[idx];
  if (!L || L.blendAdd === blendAdd) return;
  _flushUndoCapture();
  L.blendAdd = blendAdd;
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
  _autoSaveSettings();
  _commitUndoCapture();
}

function _isProceduralColorActive() {
  return Boolean(
    colorModeToggle?.checked &&
    currentColorSubMode === 1 &&
    (interleavedSettings.shadingSource === 'filament' || interleavedSettings.shadingSource === 'curvature')
  );
}

function _hasTexturedLayer() {
  if (_isProceduralColorActive()) return true;
  if (activeMapEntry) return true;
  return layers.some((L, i) => i !== activeLayer && L.visible && L.mapEntry);
}

function _layerSlots() {
  const slots = [];
  for (let i = 0; i < layers.length && slots.length < MAX_LAYERS; i++) {
    const isActive = i === activeLayer;
    if (!layers[i].visible && !isActive) continue;
    slots.push({ index: i, isActive });
  }
  return slots;
}

function _effectiveMapFor(entry, smoothing, invert) {
  if (!entry) return null;
  if (!entry.texture) return null;
  if (entry === activeMapEntry && smoothing === settings.textureSmoothing && !!invert === !!settings.invertTexture) {
    return getEffectiveMapEntry();
  }
  const sm = smoothing ?? 0;
  const inv = !!invert;
  if (sm === 0 && !inv) return entry;
  const key = `${sm}_${inv}`;
  if (entry._procCache && entry._procCache.key === key && entry._procCache.fullCanvas === entry.fullCanvas) {
    return entry._procCache.entry;
  }
  const { fullCanvas, width, height } = entry;
  if (!fullCanvas) return entry;
  const offscreen = document.createElement('canvas');
  offscreen.width  = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d');
  if (sm > 0) {
    const padX = Math.min(width,  Math.ceil(4 * sm) + 2);
    const padY = Math.min(height, Math.ceil(4 * sm) + 2);
    const tiled = document.createElement('canvas');
    tiled.width  = width  + 2 * padX;
    tiled.height = height + 2 * padY;
    const tc = tiled.getContext('2d');
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col++) {
        tc.drawImage(fullCanvas, padX + col * width, padY + row * height);
      }
    }
    blurCanvas(tiled, sm);
    ctx.drawImage(tiled, padX, padY, width, height, 0, 0, width, height);
  } else {
    ctx.drawImage(fullCanvas, 0, 0);
  }
  const imageData = ctx.getImageData(0, 0, width, height);
  if (inv) {
    const pixels = imageData.data;
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i]     = 255 - pixels[i];
      pixels[i + 1] = 255 - pixels[i + 1];
      pixels[i + 2] = 255 - pixels[i + 2];
      pixels[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  }
  const texture = new THREE.CanvasTexture(offscreen);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  if (entry._procCache && entry._procCache.entry?.texture) {
    entry._procCache.entry.texture.dispose();
  }
  const procEntry = { ...entry, imageData, texture };
  entry._procCache = { key, fullCanvas, entry: procEntry };
  return procEntry;
}

function _previewLayers() {
  const slots = _layerSlots();
  const list = [];
  let activeIdx = -1;
  for (const { index, isActive } of slots) {
    const L = layers[index];
    const s = isActive ? settings : L.settings;
    const rawEntry = isActive ? activeMapEntry : (L.mapEntry || null);
    const entry = isActive ? getEffectiveMapEntry() : _effectiveMapFor(L.mapEntry, s.textureSmoothing, s.invertTexture);
    const tw = entry?.width ?? 1, th = entry?.height ?? 1;
    const tmax = Math.max(tw, th, 1);
    if (isActive) activeIdx = list.length;
    list.push({
      texture: entry?.texture ?? null,
      colorTexture: getLayerColorTexture(entry, rawEntry),
      mappingMode: s.mappingMode, scaleU: s.scaleU, scaleV: s.scaleV,
      offsetU: s.offsetU, offsetV: s.offsetV, rotation: s.rotation,
      amplitude: (L.visible && entry) ? s.amplitude : 0,
      symmetricDisplacement: s.symmetricDisplacement,
      mappingBlend: s.mappingBlend, seamBandWidth: s.seamBandWidth, capAngle: s.capAngle,
      cylinderCenterX: s.cylinderCenterX, cylinderCenterY: s.cylinderCenterY, cylinderRadius: s.cylinderRadius,
      textureAspectU: tmax / Math.max(tw, 1), textureAspectV: tmax / Math.max(th, 1),
      blendAdd: index > 0 && L.blendAdd,
      stampOnce: s.stampOnce, stampSide: s.stampSide,
      stampCenterX: s.stampCenterX, stampCenterY: s.stampCenterY, stampCenterZ: s.stampCenterZ,
      stampNormalX: s.stampNormalX, stampNormalY: s.stampNormalY, stampNormalZ: s.stampNormalZ,
      mapWidth: tw, mapHeight: th,
      boundaryFalloff: s.boundaryFalloff, boundaryFalloffCurve: s.boundaryFalloffCurve,
      stampDepth: _stampDepthFor(index, _stampFrameFor(index)),
    });
  }
  return { list, activeIdx, count: slots.length };
}


function _unionFaceWeights(hardFlags, geometry, withAngle) {
  const triCount = geometry.attributes.position.count / 3;
  const excluded = new Set();
  if (hardFlags.length && hardFlags.every(h => h)) {
    for (let t = 0; t < triCount; t++) {
      let all = true;
      for (const h of hardFlags) { if (!h[t]) { all = false; break; } }
      if (all) excluded.add(t);
    }
  }
  if (!withAngle) return excluded;
  const isCylindrical = settings.mappingMode === 3;
  const hasAngleMask = settings.bottomAngleLimit > 0 || settings.topAngleLimit > 0 || isCylindrical;
  if (excluded.size === 0 && !hasAngleMask) return null;
  return buildCombinedFaceWeights(geometry, excluded, false, settings, null);
}

function _mapLabel(entry) {
  if (!entry) return 'texture';
  return entry.isCustom ? 'custom' : String(entry.name).replace(/\s+/g, '-');
}

function _pipelineInputs() {
  const parts = [];
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    if (!L.visible) continue;
    const isActive = i === activeLayer;
    const s = isActive ? settings : L.settings;
    const entry = isActive ? getEffectiveMapEntry()
                           : _effectiveMapFor(L.mapEntry, s.textureSmoothing, s.invertTexture);
    if (!entry || !entry.imageData) continue;
    parts.push({ L, i, isActive, s, entry });
  }
  _refreshPaintGeometry();
  const split = !!(paintTree && !paintTree.isFlat && paintFlat);
  const positions = split ? paintFlat.positions : currentGeometry.attributes.position.array;
  const geometry = split ? paintGeometry : currentGeometry;

  if (!split && parts.length === 1 && parts[0].isActive && !isStampActive(parts[0].s)) {
    const tl = paintTree ? paintTree.layers[_activeSlot()] : null;
    const excluded = new Set(excludedFaces);
    let softValues = null;
    if (tl) {
      for (let f = 0; f < paintTree.baseTriCount; f++) if (tl.state[f]) excluded.add(f);
      if (tl.cov) {
        const sv = tl.cov.subarray(0, paintTree.baseVertCount);
        for (let v = 0; v < sv.length; v++) if (sv[v] > 0) { softValues = sv; break; }
      }
    }
    const vertId = paintTree ? paintTree.vertId : null;
    const softFaces = (softValues && selectionMode) ? softPaintedFaces(vertId, softValues) : null;
    const isCylindrical = settings.mappingMode === 3;
    const hasAngleMask = settings.bottomAngleLimit > 0 || settings.topAngleLimit > 0 || isCylindrical;
    const faceWeights = (excluded.size > 0 || selectionMode || hasAngleMask)
      ? buildCombinedFaceWeights(currentGeometry, excluded, selectionMode, settings, softFaces)
      : null;
    const softExclude = softValues ? buildSoftExclusion(vertId, softValues, excluded, selectionMode) : null;
    const e = parts[0].entry;
    return {
      positions,
      faceWeights,
      softExclude,
      imageData: e.imageData,
      imgWidth: e.width,
      imgHeight: e.height,
      layers: null,
      label: _mapLabel(activeMapEntry),
    };
  }

  const hardFlags = [];
  const out = [];
  for (const { L, i, s, entry } of parts) {
    const coverOn = _layerCoverOn(i, geometry);
    const cover = coverOn.cover;
    let hardMasked = coverOn.hardMasked;
    const frame = _stampFrameFor(i);
    if (frame) {
      frame.depth = buildStampDepth(positions, frame);
      const untouched = stampUntouchedFaces(positions, frame);
      if (hardMasked) for (let t = 0; t < untouched.length; t++) untouched[t] |= hardMasked[t];
      hardMasked = untouched;
    }
    hardFlags.push(hardMasked);
    let exclude = null;
    if (cover) {
      exclude = new Float32Array(cover.length);
      for (let k = 0; k < cover.length; k++) exclude[k] = 1 - cover[k];
    }
    out.push({
      imageData: entry.imageData, imgWidth: entry.width, imgHeight: entry.height,
      settings: { ...settings, ...s },
      exclude, hardFaces: hardMasked,
      blendAdd: L !== layers[0] && L.blendAdd,
      stampDepth: frame ? frame.depth : null,
    });
  }
  const faceWeights = _unionFaceWeights(hardFlags, geometry, true);
  return {
    positions, faceWeights, softExclude: null,
    imageData: null, imgWidth: 0, imgHeight: 0,
    layers: out,
    label: parts.length ? (parts.length === 1 ? _mapLabel(parts[0].entry) : `${parts.length}layers`) : 'layers',
  };
}

function _renderLayerStrip() {
  if (!layerList) return;
  const sig = layers.map((L, i) => {
    const entry = i === activeLayer ? activeMapEntry : L.mapEntry;
    return `${L.id}:${entry?.name ?? ''}:${entry?.customId ?? ''}:${L.visible ? 1 : 0}:${L.blendAdd ? 1 : 0}`;
  }).join('|') + `#${activeLayer}#${getLang()}`;
  if (sig === _layerStripSig) return;
  _layerStripSig = sig;

  layerList.innerHTML = '';
  layers.forEach((L, i) => {
    const isActive = i === activeLayer;
    const entry = isActive ? activeMapEntry : L.mapEntry;
    const row = document.createElement('div');
    row.className = 'layer-row' + (isActive ? ' active' : '') + (L.visible ? '' : ' hidden-layer');
    row.dataset.idx = String(i);
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.title = t('layers.rowTitle', { n: i + 1 });

    const thumb = document.createElement('canvas');
    thumb.className = 'layer-thumb';
    thumb.width = thumb.height = 28;
    if (entry?.fullCanvas) {
      const ctx = thumb.getContext('2d');
      const sw = entry.fullCanvas.width, sh = entry.fullCanvas.height;
      const sc = Math.max(28 / sw, 28 / sh);
      const dw = sw * sc, dh = sh * sc;
      ctx.drawImage(entry.fullCanvas, (28 - dw) / 2, (28 - dh) / 2, dw, dh);
    }
    row.appendChild(thumb);

    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = entry?.name ? `${i + 1} · ${entry.name}` : t('layers.name', { n: i + 1 });
    row.appendChild(name);

    if (i > 0) {
      const blend = document.createElement('button');
      blend.type = 'button';
      blend.className = 'layer-btn layer-blend' + (L.blendAdd ? ' add' : '');
      blend.textContent = L.blendAdd ? t('layers.blendAdd') : t('layers.blendCover');
      blend.title = L.blendAdd ? t('layers.blendAddTitle') : t('layers.blendCoverTitle');
      blend.addEventListener('click', (e) => { e.stopPropagation(); _setLayerBlendAdd(i, !L.blendAdd); });
      row.appendChild(blend);
    }

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'layer-btn layer-eye';
    eye.setAttribute('aria-pressed', String(L.visible));
    eye.title = L.visible ? t('layers.hide') : t('layers.show');
    eye.innerHTML = L.visible
      ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a20 20 0 0 1 5.1-5.9M9.9 4.2A10 10 0 0 1 12 4c7 0 11 7 11 7a20 20 0 0 1-3.2 4.2"/><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
    eye.addEventListener('click', (e) => { e.stopPropagation(); _setLayerVisible(i, !L.visible); });
    row.appendChild(eye);

    if (layers.length > 1) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'layer-btn layer-del';
      del.title = t('layers.remove');
      del.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      del.addEventListener('click', (e) => { e.stopPropagation(); _removeLayer(i); });
      row.appendChild(del);
    }

    row.addEventListener('click', () => _activateLayer(i));
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); _activateLayer(i); }
    });
    layerList.appendChild(row);
  });
  if (layerAddBtn) {
    const full = layers.length >= MAX_LAYERS;
    layerAddBtn.disabled = full;
    layerAddBtn.title = full ? t('layers.max', { n: MAX_LAYERS }) : t('layers.addTitle');
  }
}


// ── Canvas filter support (Safari / iOS WebView don't support ctx.filter) ────
const CANVAS_FILTER_SUPPORTED = 'filter' in CanvasRenderingContext2D.prototype;

/**
 * Box-blur one row of RGBA pixels (horizontal pass).
 * Operates in-place reading from `src` and writing to `dst`.
 */
function _boxBlurH(src, dst, w, h, r) {
  const iarr = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let ch = 0; ch < 4; ch++) {
      let val = 0;
      // Seed with left-edge pixel repeated r+1 times plus the first r pixels
      for (let x = -r; x <= r; x++) val += src[(row + Math.max(0, Math.min(x, w - 1))) * 4 + ch];
      for (let x = 0; x < w; x++) {
        val += src[(row + Math.min(x + r, w - 1)) * 4 + ch]
             - src[(row + Math.max(x - r - 1, 0)) * 4 + ch];
        dst[(row + x) * 4 + ch] = Math.round(val * iarr);
      }
    }
  }
}

/** Box-blur one column of RGBA pixels (vertical pass). */
function _boxBlurV(src, dst, w, h, r) {
  const iarr = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    for (let ch = 0; ch < 4; ch++) {
      let val = 0;
      for (let y = -r; y <= r; y++) val += src[(Math.max(0, Math.min(y, h - 1)) * w + x) * 4 + ch];
      for (let y = 0; y < h; y++) {
        val += src[(Math.min(y + r, h - 1) * w + x) * 4 + ch]
             - src[(Math.max(y - r - 1, 0) * w + x) * 4 + ch];
        dst[(y * w + x) * 4 + ch] = Math.round(val * iarr);
      }
    }
  }
}

/**
 * Apply an approximate Gaussian blur (sigma px) to `canvas` in-place.
 * Uses the native CSS filter on Chrome/Firefox; falls back to a 3-pass
 * separable box blur for Safari / iOS WebKit.
 */
function blurCanvas(canvas, sigma) {
  if (sigma <= 0) return;
  if (CANVAS_FILTER_SUPPORTED) {
    const tmp = document.createElement('canvas');
    tmp.width = canvas.width; tmp.height = canvas.height;
    const tc = tmp.getContext('2d');
    tc.filter = `blur(${sigma}px)`;
    tc.drawImage(canvas, 0, 0);
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    canvas.getContext('2d').drawImage(tmp, 0, 0);
  } else {
    // 3 passes of box blur ≈ Gaussian; radius r where r(r+1) ≈ sigma²
    const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
    const ctx = canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const a = imgData.data;
    const b = new Uint8ClampedArray(a.length);
    const w = canvas.width, h = canvas.height;
    for (let pass = 0; pass < 3; pass++) {
      _boxBlurH(a, b, w, h, r);
      _boxBlurV(b, a, w, h, r);
    }
    ctx.putImageData(imgData, 0, 0);
  }
}

// ── Precision masking state ────────────────────────────────────────────────────
let precisionMaskingEnabled = false;
let precisionGeometry       = null;   // subdivided geometry for finer masking
let precisionParentMap      = null;   // Int32Array: refined face → original face index
let precisionEdgeLength     = null;   // edge length used for current refinement
let precisionBusy           = false;  // true while async subdivision is running
let precisionCentroids      = null;   // Float32Array from buildAdjacency on refined mesh
let precisionFaceNormals    = null;   // Float32Array — local-space unit face normal per refined tri
let precisionAdjacency      = null;   // Array from buildAdjacency on refined mesh
let precisionExcludedFaces  = new Set(); // precision face indices excluded while precision is active

// ── Displacement preview state ────────────────────────────────────────────────
let dispPreviewGeometry  = null;   // subdivided geometry with smoothNormal attribute
let dispPreviewBusy      = false;  // true while async subdivision is running
let dispPreviewParentMap = null;   // Int32Array: subdivided face → original face index

// ── Operation tokens (stale-result guards) ────────────────────────────────────
// Each async operation captures the current token at start and checks it after
// every await. When a new model loads all tokens are incremented, causing any
// in-flight operation to silently abort rather than apply results to new state.
let precisionToken   = 0;
let dispPreviewToken = 0;
let exportToken      = 0;
let diagToken        = 0;
let lastFastDiag     = null;   // cached fast diagnostics result for language refresh
let lastAdvancedDiag = null;   // cached advanced diagnostics result for language refresh
let activeDiagHighlight = null; // which highlight is showing: 'openEdges'|'nonManifold'|'shells'|'overlaps'|null

// ── DOM refs ──────────────────────────────────────────────────────────────────

const canvas         = document.getElementById('viewport');
const brushCursorEl  = document.getElementById('brush-cursor');
const dropZone       = document.getElementById('drop-zone');
const dropHint       = document.getElementById('drop-hint');
const stlFileInput   = document.getElementById('stl-file-input');
const modelPresetsTitle  = document.getElementById('model-presets-title');
const secretModeTrigger  = document.getElementById('secret-mode-trigger');
const modelModeTabs      = document.getElementById('model-mode-tabs');
const standardPresetBtns = document.getElementById('standard-preset-btns');
const autofitControls    = document.getElementById('autofit-controls');
const autofitHeightInput = document.getElementById('autofit-height-input');
const autofitRepeatInput = document.getElementById('autofit-repeat-input');
const autofitNgonInput   = document.getElementById('autofit-ngon-input');
const autofitNgonField   = document.getElementById('autofit-ngon-field');
const autofitInfoBox     = document.getElementById('autofit-info-box');
const textureInput   = document.getElementById('texture-file-input');
// ── Texture layer strip DOM refs ──────────────────────────────────────────────
const layerList   = document.getElementById('layer-list');
const layerAddBtn = document.getElementById('layer-add-btn');
let _layerStripSig = '';
const presetGrid     = document.getElementById('preset-grid');
const activeMapName  = document.getElementById('active-map-name');
const customMapRow      = document.getElementById('custom-map-row');
const customMapSwatch   = document.getElementById('custom-map-swatch');
const customMapRemoveBtn = document.getElementById('custom-map-remove');
const meshInfo       = document.getElementById('mesh-info');
const modelScaleControls = document.getElementById('model-scale-controls');
const modelScaleLockBtn  = document.getElementById('model-scale-lock-btn');
const modelScaleXInput   = document.getElementById('model-scale-x');
const modelScaleYInput   = document.getElementById('model-scale-y');
const modelScaleZInput   = document.getElementById('model-scale-z');
const modelScaleFitBtn   = document.getElementById('model-scale-fit-btn');
const modelScaleResetBtn = document.getElementById('model-scale-reset-btn');

let _baseGeometryPositions = null;
let _basePoseTrans = null;
let _modelScale = { x: 100, y: 100, z: 100 };
let _scaleUniform = true;

function initModelScale(geometry) {
  if (!geometry || !geometry.attributes || !geometry.attributes.position) {
    _baseGeometryPositions = null;
    _basePoseTrans = null;
    return;
  }
  _baseGeometryPositions = new Float32Array(geometry.attributes.position.array);
  _basePoseTrans = currentPoseTrans ? currentPoseTrans.clone() : new THREE.Vector3();
  _modelScale = { x: 100, y: 100, z: 100 };
  if (modelScaleXInput) modelScaleXInput.value = '100';
  if (modelScaleYInput) modelScaleYInput.value = '100';
  if (modelScaleZInput) modelScaleZInput.value = '100';
}

function applyModelScale(scaleXPct, scaleYPct, scaleZPct, refitCamera = false) {
  if (!currentGeometry || !_baseGeometryPositions) return;

  const sx = scaleXPct / 100;
  const sy = scaleYPct / 100;
  const sz = scaleZPct / 100;

  const pos = currentGeometry.attributes.position.array;
  const base = _baseGeometryPositions;

  for (let i = 0; i < pos.length; i += 3) {
    pos[i]     = base[i]     * sx;
    pos[i + 1] = base[i + 1] * sy;
    pos[i + 2] = base[i + 2] * sz;
  }
  currentGeometry.attributes.position.needsUpdate = true;

  // Recompute normals
  currentGeometry.computeVertexNormals();
  if (currentGeometry.attributes.normal) {
    currentGeometry.attributes.normal.needsUpdate = true;
  }
  if (currentGeometry.attributes.faceNormal) {
    currentGeometry.deleteAttribute('faceNormal');
  }

  // Scale origin offset pose translation
  if (_basePoseTrans) {
    currentPoseTrans.set(_basePoseTrans.x * sx, _basePoseTrans.y * sy, _basePoseTrans.z * sz);
  }

  // Update bounds
  currentBounds = computeBounds(currentGeometry);

  // Update viewer scene bounds (grid, axes, dimension lines)
  updateSceneBounds(currentGeometry, refitCamera);

  // Update mesh-info display (sx, sy, sz)
  const triCount = getTriangleCount(currentGeometry);
  const mb = ((pos.byteLength) / 1024 / 1024).toFixed(2);
  const bx = currentBounds.size.x.toFixed(2);
  const by = currentBounds.size.y.toFixed(2);
  const bz = currentBounds.size.z.toFixed(2);
  _setMeshInfo(triCount, mb, bx, by, bz);

  // Auto-tune refineLength to new dimensions
  const diag = Math.sqrt(currentBounds.size.x ** 2 + currentBounds.size.y ** 2 + currentBounds.size.z ** 2);
  const defaultEdge = Math.max(0.05, Math.min(5.0, +(diag / 250).toFixed(2)));
  settings.refineLength = defaultEdge;
  refineLenSlider.value = defaultEdge;
  refineLenVal.value = defaultEdge;
  checkResolutionWarning();

  // Update mask overlay if active
  if (excludedFaces && excludedFaces.size > 0) {
    refreshExclusionOverlay();
  }

  // Reset displacement preview if active
  if (dispPreviewToggle && dispPreviewToggle.checked) {
    if (dispPreviewGeometry) { dispPreviewGeometry.dispose(); dispPreviewGeometry = null; }
    settings.useDisplacement = false;
    dispPreviewToggle.checked = false;
  }

  // Update curvature shading if active
  if (interleavedSettings && interleavedSettings.shadingSource === 'curvature') {
    triggerCurvatureUpdate();
  }

  updatePreview();
}

function onModelScaleInput(changedAxis, refitCamera = false) {
  if (!currentGeometry || !_baseGeometryPositions) return;

  let valX = parseFloat(modelScaleXInput.value);
  let valY = parseFloat(modelScaleYInput.value);
  let valZ = parseFloat(modelScaleZInput.value);

  if (_scaleUniform) {
    let sourceVal = 100;
    if (changedAxis === 'x') sourceVal = valX;
    else if (changedAxis === 'y') sourceVal = valY;
    else if (changedAxis === 'z') sourceVal = valZ;

    if (!isNaN(sourceVal) && sourceVal > 0) {
      valX = sourceVal;
      valY = sourceVal;
      valZ = sourceVal;
      if (changedAxis !== 'x') modelScaleXInput.value = sourceVal;
      if (changedAxis !== 'y') modelScaleYInput.value = sourceVal;
      if (changedAxis !== 'z') modelScaleZInput.value = sourceVal;
    }
  }

  if (isNaN(valX) || valX <= 0 || isNaN(valY) || valY <= 0 || isNaN(valZ) || valZ <= 0) {
    return;
  }

  valX = Math.min(100000, Math.max(0.001, valX));
  valY = Math.min(100000, Math.max(0.001, valY));
  valZ = Math.min(100000, Math.max(0.001, valZ));

  _modelScale.x = valX;
  _modelScale.y = valY;
  _modelScale.z = valZ;

  applyModelScale(valX, valY, valZ, refitCamera);
}
const importProgress    = document.getElementById('import-progress');
const importProgBar     = document.getElementById('import-progress-bar');
const importProgPct     = document.getElementById('import-progress-pct');
const importProgLbl     = document.getElementById('import-progress-label');
const stepOverlay       = document.getElementById('step-overlay');
const stepDialogClose   = document.getElementById('step-dialog-close');
const stepModelSize     = document.getElementById('step-model-size');
const stepSurfaceDev    = document.getElementById('step-surface-dev');
const stepNormalDev     = document.getElementById('step-normal-dev');
const stepMaxEdge       = document.getElementById('step-max-edge');
const stepImportGo      = document.getElementById('step-import-go');
const stepImportCancel  = document.getElementById('step-import-cancel');

// Render the bottom-left mesh stats line, prefixed with the loaded model's
// name (currentStlName, extension-stripped) so the user can see which file
// the stats belong to.
function _setMeshInfo(triCount, mb, sx, sy, sz) {
  const stats = t('ui.meshInfo', { n: triCount.toLocaleString(), mb, sx, sy, sz });
  const fileName = currentStlName ? `${currentStlName}${currentStlExt}` : '';
  meshInfo.textContent = fileName ? `${fileName} · ${stats}` : stats;
}
const exportBtn        = document.getElementById('export-btn');
const export3mfBtn     = document.getElementById('export-3mf-btn');
const exportMultiColor3mfBtn = document.getElementById('export-multicolor-3mf-btn');
const colorMultitoolSection  = document.getElementById('color-multitool-section');
const colorModeToggle        = document.getElementById('color-mode-toggle');
const colorCountSlider       = document.getElementById('color-count-slider');
const colorCountVal          = document.getElementById('color-count-val');
const quantizeModeSelect     = document.getElementById('quantize-mode-select');
const colorPreviewToggle     = document.getElementById('color-preview-toggle');
const colorFlatTopToggle     = document.getElementById('color-flat-top-toggle');
const maskingTopAngleToggle  = document.getElementById('masking-top-angle-toggle');
let lastNonZeroTopAngle      = 20;
const untexturedToolSelect   = document.getElementById('untextured-tool-select');
const paletteList            = document.getElementById('palette-list');

const tabColorQuantize           = document.getElementById('tab-color-quantize');
const tabColorLayerBlend          = document.getElementById('tab-color-layerblend');
const quantizeControlsContainer   = document.getElementById('quantize-controls-container');
const layerblendControlsContainer = document.getElementById('layerblend-controls-container');

// Phase 2 Interleaved Layer Blending DOM elements
const interleavedColorCountSlider     = document.getElementById('interleaved-color-count-slider');
const interleavedColorCountVal        = document.getElementById('interleaved-color-count-val');
const interleavedLayerThicknessSlider = document.getElementById('interleaved-layer-thickness');
const interleavedLayerThicknessVal    = document.getElementById('interleaved-layer-thickness-val');
const interleavedSublayerStaircaseRow = document.getElementById('interleaved-sublayer-staircase-row');
const interleavedSublayerStaircaseChk = document.getElementById('interleaved-sublayer-staircase');
const interleavedSublayerInfoBox      = document.getElementById('interleaved-sublayer-info');
const interleavedSublayerSlicerVal    = document.getElementById('interleaved-sublayer-slicer-val');
const interleavedSublayerTopSwatch    = document.getElementById('interleaved-sublayer-top-swatch');
const interleavedSublayerTopToolSel   = document.getElementById('interleaved-sublayer-top-tool');
const interleavedSublayerWarn         = document.getElementById('interleaved-sublayer-warn');
const interleavedConvexAmpSlider      = document.getElementById('interleaved-convex-amp');
const interleavedConvexAmpVal         = document.getElementById('interleaved-convex-amp-val');
const interleavedConcaveAmpSlider     = document.getElementById('interleaved-concave-amp');
const interleavedConcaveAmpVal        = document.getElementById('interleaved-concave-amp-val');
const interleavedEnableBaseDispChk    = document.getElementById('interleaved-enable-base-displacement');
const interleavedProfileModeSelect    = document.getElementById('interleaved-profile-mode');
const interleavedWeaveContainer       = document.getElementById('interleaved-weave-container');
const interleavedNozzlePresetSelect   = document.getElementById('interleaved-nozzle-preset');
const interleavedNozzleCustomInput    = document.getElementById('interleaved-nozzle-custom');
const weavePitchRecBadge              = document.getElementById('weave-pitch-rec');
const weaveAmpRecBadge                = document.getElementById('weave-amp-rec');
const weaveAmpWarning                 = document.getElementById('weave-amp-warning');
const interleavedWeavePitchSlider     = document.getElementById('interleaved-weave-pitch');
const interleavedWeavePitchVal        = document.getElementById('interleaved-weave-pitch-val');
const interleavedWeaveAmpSlider       = document.getElementById('interleaved-weave-amp');
const interleavedWeaveAmpVal          = document.getElementById('interleaved-weave-amp-val');
const interleavedFlatScaleRow         = document.getElementById('interleaved-flat-scale-row');
const interleavedFlatScaleSlider      = document.getElementById('interleaved-flat-scale');
const interleavedFlatScaleVal         = document.getElementById('interleaved-flat-scale-val');
const flatScaleReset                  = document.getElementById('flat-scale-reset');
const interleavedWeaveSolidToggle     = document.getElementById('interleaved-weave-solid-toggle');
const shadingSourceSelect             = document.getElementById('shading-source-select');
const curvatureOptionsContainer       = document.getElementById('curvature-options-container');
const curvatureRadiusSlider           = document.getElementById('curvature-radius');
const curvatureRadiusVal              = document.getElementById('curvature-radius-val');
const curvatureScaleSlider            = document.getElementById('curvature-scale');
const curvatureScaleVal               = document.getElementById('curvature-scale-val');
const curvatureBiasSlider             = document.getElementById('curvature-bias');
const curvatureBiasVal                = document.getElementById('curvature-bias-val');
const curvatureSmoothSlider           = document.getElementById('curvature-smooth');
const curvatureSmoothVal              = document.getElementById('curvature-smooth-val');
const curvatureInvertChk              = document.getElementById('curvature-invert');
const filamentOptionsContainer        = document.getElementById('filament-options-container');
const filamentAngleSlider             = document.getElementById('filament-angle');
const filamentAngleInput              = document.getElementById('filament-angle-input');
const filamentSharpnessSlider         = document.getElementById('filament-sharpness');
const filamentSharpnessVal            = document.getElementById('filament-sharpness-val');
const filamentTwistSlider             = document.getElementById('filament-twist');
const filamentTwistVal                = document.getElementById('filament-twist-val');
const paletteCustomColorHint          = document.getElementById('palette-custom-color-hint');
const interleavedShadingModeSelect    = document.getElementById('interleaved-shading-mode');
const interleavedGammaRow             = document.getElementById('interleaved-gamma-row');
const interleavedGammaSlider          = document.getElementById('interleaved-gamma');
const interleavedGammaVal             = document.getElementById('interleaved-gamma-val');
const interleavedInvertToolsChk       = document.getElementById('interleaved-invert-tools');
const interleavedExclusionModeSelect  = document.getElementById('interleaved-exclusion-mode');
const interleavedToolList             = document.getElementById('interleaved-tool-list');
const interleavedInfoText             = document.getElementById('interleaved-info-text');
const weaveToolModesContainer         = document.getElementById('weave-tool-modes-container');

let currentColorPalette          = [];
let _userAssignedToolIds         = [1, 2, 3, 4, 5, 6, 7, 8];
let currentQuantizedResult       = null;
let _quantizedTextureCache       = null;
let currentCurvatureResult       = null;
let currentColorSubMode          = 0; // 0 = Quantize, 1 = Interleaved Layer Blending
let interleavedSettings          = {
  layerThickness: 0.20,
  convexAmp: 0.80,
  concaveAmp: 0.00,
  enableBaseDisplacement: false, // false = flat base mesh with step relief; true = apply original BumpMesh Amplitude displacement first
  profileMode: 0, // 0 = Flat step, 1 = 45° Louver, 2 = Sinusoidal Weave, 3 = Zigzag Weave, 4 = Block Pulse
  nozzleDiameter: 0.40, // mm
  weavePitch: 1.60, // mm (rec: nozzle * 4)
  weaveAmp: 0.60,   // mm (rec: nozzle * 1.5 for distinct beads)
  shadingMode: 1, // 0 = Step (discrete), 1 = Gradient (continuous)
  gamma: 1.00,    // 1.0 = standard linear, <1 brightens darks, >1 deepens blacks
  invertTools: false, // Invert Tool 1 <-> Tool 2 exposure mapping
  exclusionMode: 0, // 0: OFF/OFF, 1: OFF/ON, 2: ON/OFF, 3: ON/ON
  shadingSource: 'texture', // 'texture' | 'curvature' | 'filament'
  curvatureRadius: 3.5, // mm
  curvatureScale: 1.0,
  curvatureBias: 0.50,
  curvatureSmooth: 2,
  curvatureInvert: false,
  filamentAngle: 0,       // degrees (0..360)
  filamentSharpness: 0.30, // 0..1
  filamentTwist: 0.0,     // deg/mm (-10..10)
  toolWeaveModes: {}, // { [toolId]: boolean } - true (default) = Weave wave, false = Flat circle
  flatAmpScale: 1.0,  // Protrusion amplitude multiplier for tools set to Flat in Profile 5
  weaveSolidFill: false, // false = hollow rubber band shell, true = full solid fill per layer
};
const exportProgress   = document.getElementById('export-progress');
const exportProgBar    = document.getElementById('export-progress-bar');
const exportProgPct    = document.getElementById('export-progress-pct');
const exportProgLbl    = document.getElementById('export-progress-label');
const triLimitWarning  = document.getElementById('tri-limit-warning');
const bakeBtn          = document.getElementById('bake-btn');
const bakeMaskChk      = document.getElementById('bake-mask-chk');
const bakeProgress     = document.getElementById('bake-progress');
const bakeProgBar      = document.getElementById('bake-progress-bar');
const bakeProgPct      = document.getElementById('bake-progress-pct');
const bakeProgLbl      = document.getElementById('bake-progress-label');
const advancedSection  = document.getElementById('advanced-section');
const advancedToggle   = document.getElementById('advanced-toggle');
const wireframeToggle  = document.getElementById('wireframe-toggle');
const projectionToggle = document.getElementById('projection-toggle');
const placeOnFaceBtn   = document.getElementById('place-on-face-btn');
const rotateBtn        = document.getElementById('rotate-btn');
const rotateControls   = document.getElementById('rotate-controls');
const rotateXInput     = document.getElementById('rotate-x');
const rotateYInput     = document.getElementById('rotate-y');
const rotateZInput     = document.getElementById('rotate-z');
const rotateApplyBtn   = document.getElementById('rotate-apply-btn');
const rotateResetBtn   = document.getElementById('rotate-reset-btn');

const mappingSelect   = document.getElementById('mapping-mode');
const scaleUSlider    = document.getElementById('scale-u');
const scaleVSlider    = document.getElementById('scale-v');
const lockScaleBtn    = document.getElementById('lock-scale');
const offsetUSlider   = document.getElementById('offset-u');
const offsetVSlider   = document.getElementById('offset-v');
const amplitudeSlider = document.getElementById('amplitude');
const refineLenSlider = document.getElementById('refine-length');
const maxTriSlider    = document.getElementById('max-triangles');

const scaleUVal    = document.getElementById('scale-u-val');
const scaleVVal    = document.getElementById('scale-v-val');
const offsetUVal   = document.getElementById('offset-u-val');
const offsetVVal   = document.getElementById('offset-v-val');
const rotationSlider = document.getElementById('rotation');
const rotationVal    = document.getElementById('rotation-val');
const amplitudeVal      = document.getElementById('amplitude-val');
const amplitudeWarning  = document.getElementById('amplitude-warning');
const invertDisplacementCheckbox = document.getElementById('invert-displacement');
const refineLenVal = document.getElementById('refine-length-val');
const resolutionWarning = document.getElementById('resolution-warning');
const smartResBtn  = document.getElementById('smart-res-btn');
const smartResInfo = document.getElementById('smart-res-info');
const maxTriVal    = document.getElementById('max-triangles-val');

const bottomAngleLimitSlider = document.getElementById('bottom-angle-limit');
const topAngleLimitSlider    = document.getElementById('top-angle-limit');
const bottomAngleLimitVal    = document.getElementById('bottom-angle-limit-val');
const topAngleLimitVal       = document.getElementById('top-angle-limit-val');
const seamBlendSlider        = document.getElementById('seam-blend');
const seamBlendVal           = document.getElementById('seam-blend-val');
const seamBandWidthSlider    = document.getElementById('seam-band-width');
const seamBandWidthVal       = document.getElementById('seam-band-width-val');
const textureSmoothingSlider = document.getElementById('texture-smoothing');
const textureSmoothingVal    = document.getElementById('texture-smoothing-val');
const invertTextureCheckbox  = document.getElementById('invert-texture');
const capAngleSlider         = document.getElementById('cap-angle');
const capAngleVal            = document.getElementById('cap-angle-val');
const capAngleRow            = document.getElementById('cap-angle-row');
const cylinderSnapRow        = document.getElementById('cylinder-snap-row');
const cylinderSnapToggle     = document.getElementById('cylinder-snap-toggle');
const cylinderAxisRow        = document.getElementById('cylinder-axis-row');
const cylinderAutofitBtn     = document.getElementById('cylinder-autofit-btn');
const cylinderResetBtn       = document.getElementById('cylinder-reset-btn');
const cylinderPanel          = document.getElementById('cylinder-panel');
const cylinderCanvas         = document.getElementById('cylinder-canvas');
const cylinderPanelMinimize  = document.getElementById('cylinder-panel-minimize');
const stampModeBtn           = document.getElementById('stamp-mode-btn');
const stampPlaceRow          = document.getElementById('stamp-place-row');
const stampPlaceBtn          = document.getElementById('stamp-place-btn');
const stampHint              = document.getElementById('stamp-hint');
const boundaryFalloffSlider    = document.getElementById('boundary-falloff');
const boundaryFalloffVal       = document.getElementById('boundary-falloff-val');
const falloffCurveButtons      = {
  linear: document.getElementById('falloff-curve-linear'),
  scurve: document.getElementById('falloff-curve-scurve'),
  ease:   document.getElementById('falloff-curve-ease'),
};
const symmetricDispToggle    = document.getElementById('symmetric-displacement');
const dispPreviewToggle      = document.getElementById('displacement-preview');
const noDownwardZChk         = document.getElementById('no-downward-z-chk');
const smoothBottomChk        = document.getElementById('smooth-bottom-chk');
const harvestFlatChk         = document.getElementById('harvest-flat-chk');
const harvestTolInput        = document.getElementById('harvest-tol');
const harvestTolRow          = document.getElementById('harvest-tol-row');
const preserveUntexturedChk  = document.getElementById('preserve-untextured-chk');

// ── Exclusion panel DOM refs ──────────────────────────────────────────────────
const exclBrushBtn        = document.getElementById('excl-brush-btn');
const exclBucketBtn       = document.getElementById('excl-bucket-btn');
const exclBrushTypeRow    = document.getElementById('excl-brush-type-row');
const exclBrushSingleBtn  = document.getElementById('excl-brush-single');
const exclBrushRadiusBtn  = document.getElementById('excl-brush-radius-btn');
const exclBrushModeRow    = document.getElementById('excl-brush-mode-row');
const exclBrushStandardBtn  = document.getElementById('excl-brush-standard');
const exclBrushPrecisionBtn = document.getElementById('excl-brush-precision');
const exclRadiusRow       = document.getElementById('excl-radius-row');
const exclBrushRadiusSlider = document.getElementById('excl-brush-radius-slider');
const exclBrushRadiusVal    = document.getElementById('excl-brush-radius-val');
const exclHardnessRow       = document.getElementById('excl-hardness-row');
const exclBrushHardnessSlider = document.getElementById('excl-brush-hardness-slider');
const exclBrushHardnessVal    = document.getElementById('excl-brush-hardness-val');
const exclThresholdRow    = document.getElementById('excl-threshold-row');
const exclThresholdSlider = document.getElementById('excl-threshold-slider');
const exclThresholdVal    = document.getElementById('excl-threshold-val');
const exclCount           = document.getElementById('excl-count');
const exclClearBtn        = document.getElementById('excl-clear-btn');
const exclModeExcludeBtn  = document.getElementById('excl-mode-exclude');
const exclModeIncludeBtn  = document.getElementById('excl-mode-include');
const exclSectionHeading  = document.getElementById('excl-section-heading');
const exclHint            = document.getElementById('excl-hint');

// ── Precision masking DOM refs ────────────────────────────────────────────────
const precisionMaskingRow     = document.getElementById('precision-masking-row');
const precisionMaskingToggle  = document.getElementById('precision-masking-toggle');
const precisionStatus         = document.getElementById('precision-status');
const precisionOutdated       = document.getElementById('precision-outdated');
const precisionRefreshBtn     = document.getElementById('precision-refresh-btn');
const precisionWarning        = document.getElementById('precision-warning');

// ── Mesh diagnostics DOM refs ────────────────────────────────────────────────
const meshDiagnostics    = document.getElementById('mesh-diagnostics');
const meshDiagDismiss    = document.getElementById('mesh-diag-dismiss');
const meshDiagFast       = document.getElementById('mesh-diag-fast');
const meshDiagRunBtn     = document.getElementById('mesh-diag-run-btn');
const meshDiagSpinner    = document.getElementById('mesh-diag-spinner');
const meshDiagAdvanced   = document.getElementById('mesh-diag-advanced');

// ── License panel DOM refs ────────────────────────────────────────────────────
const licenseLink    = document.getElementById('license-link');
const licenseOverlay = document.getElementById('license-overlay');
const licenseClose   = document.getElementById('license-close');
const imprintLink    = document.getElementById('imprint-link');
const imprintOverlay = document.getElementById('imprint-overlay');
const imprintClose   = document.getElementById('imprint-close');

// ── Welcome / What's New popup ───────────────────────────────────────────────
// Bump this date whenever the "What's New" bullets in index.html change to
// re-show the popup to all returning visitors who previously dismissed it.
const WELCOME_LAST_UPDATED = '2026-07-23';
const WELCOME_STORAGE_KEY  = 'stlt-welcome-seen';
const welcomeLink     = document.getElementById('welcome-link');
const welcomeOverlay  = document.getElementById('welcome-overlay');
const welcomeClose    = document.getElementById('welcome-close');
const welcomeGotIt    = document.getElementById('welcome-got-it');
const welcomeDontShow = document.getElementById('welcome-dont-show');

// ── Language selector DOM refs ────────────────────────────────────────────────────
const languageSelector = document.querySelector('.lang-seg');

// ── Scale slider log helpers ──────────────────────────────────────────────────
// The slider stores 0–1000 and sweeps 0.05×–10× of the current model's
// largest bbox edge on a log axis — the exact travel and default position of
// the legacy relative slider — but the value it reads/writes is the absolute
// tile size in mm. The numeric input accepts values beyond the slider range
// (clamped in _applyScaleU/V); the slider just pins to its end.
const SCALE_REL_SLIDER_MIN = 0.05;
const SCALE_REL_SLIDER_MAX = 10;
const SCALE_MM_INPUT_MIN   = 0.01;
const SCALE_MM_INPUT_MAX   = 10000;
// Fraction of the model's largest bbox edge used to pre-calculate a
// nice-looking initial tile size when a model loads (legacy relative 0.5 —
// lands at slider position 435, same as always).
const DEFAULT_TILE_FRACTION = 0.5;
const _LOG_MIN = Math.log(SCALE_REL_SLIDER_MIN);
const _LOG_MAX = Math.log(SCALE_REL_SLIDER_MAX);

/** Largest bbox edge of the loaded model — the slider's per-model anchor. */
function _scaleAnchorMm() {
  return currentBounds
    ? Math.max(currentBounds.size.x, currentBounds.size.y, currentBounds.size.z)
    : 50;
}

const scaleToPos = mm => {
  const rel = Math.max(SCALE_REL_SLIDER_MIN, Math.min(SCALE_REL_SLIDER_MAX, mm / _scaleAnchorMm()));
  return Math.round((Math.log(rel) - _LOG_MIN) / (_LOG_MAX - _LOG_MIN) * 1000);
};
const posToScale = p => parseFloat(
  (_scaleAnchorMm() * Math.exp(_LOG_MIN + (p / 1000) * (_LOG_MAX - _LOG_MIN))).toPrecision(3));

/** Tile size (mm) that visually matches the legacy relative default on this model. */
function _defaultTileMm(relFraction = DEFAULT_TILE_FRACTION) {
  return parseFloat((relFraction * _scaleAnchorMm()).toPrecision(3));
}

// Compute the active U texture-aspect factor (mirrors updatePreview's logic so
// the snap math agrees with what computeUV actually does).
function _currentTextureAspectU() {
  const tw = activeMapEntry?.width ?? 1, th = activeMapEntry?.height ?? 1;
  const tmax = Math.max(tw, th, 1);
  return tmax / Math.max(tw, 1);
}

// True when the active mapping mode wraps U around the model, so snapping the
// U scale to integer tile counts can make the wrap seam disappear. A stamp
// never wraps — its size is the footprint the user typed.
function _isSeamlessWrapMode() {
  if (isStampActive(settings)) return false;
  return settings.mappingMode === 3 /* MODE_CYLINDRICAL */ ||
         settings.mappingMode === 4 /* MODE_SPHERICAL */;
}

// Round a U texture size (mm) to the nearest seamless-wrap value:
//   tiles around circumference = aspectU × C / scaleU_mm  →  must be a
//   positive integer, where C is the mode's wrap circumference (projection
//   cylinder circumference, or the sphere's equator).
function _snapScaleUForSeamlessWrap(scaleUMm) {
  const aU = _currentTextureAspectU();
  const size = currentBounds ? currentBounds.size : { x: 50, y: 50, z: 50 };
  const { refU: C } = getScaleReferenceLengths(settings.mappingMode, settings, { size });
  const MAX_TILES = 200;
  let n = Math.round((aU * C) / Math.max(scaleUMm, 1e-6));
  if (!Number.isFinite(n) || n < 1) n = 1;
  if (n > MAX_TILES) n = MAX_TILES;
  return parseFloat(((aU * C) / n).toFixed(4));
}

// The Size U/V number boxes show at most 2 decimals; the precise value
// (needed for exact seamless-wrap snapping) stays in settings.scaleU/scaleV.
const fmtScaleVal = v => +(+v).toFixed(2);

function _applyScaleU(v) {
  v = Math.max(SCALE_MM_INPUT_MIN, Math.min(SCALE_MM_INPUT_MAX, v));
  if (settings.snapSeamlessWrap && _isSeamlessWrapMode()) {
    v = _snapScaleUForSeamlessWrap(v);
  }
  settings.scaleU = v;
  scaleUSlider.value = scaleToPos(v);
  scaleUVal.value = fmtScaleVal(v);
  if (settings.lockScale) { settings.scaleV = v; scaleVSlider.value = scaleToPos(v); scaleVVal.value = fmtScaleVal(v); }
  _reorientNormalStamp();
  clearTimeout(previewDebounce); previewDebounce = setTimeout(updatePreview, 80);
}

// ── Cylindrical projection: inset panel + axis helpers ────────────────────────
// The inset 2D panel shows a top-down (X-Y) silhouette of the part with two
// draggable handles: a center dot and a radius ring. Both drive
// settings.cylinderCenterX/Y and settings.cylinderRadius respectively. When any
// of those settings is null/undefined, the rendering and the projection both
// fall back to AABB-derived defaults — which preserves the pre-feature behavior
// for old projects and non-cylindrical modes.

let _cylSilhouetteCanvas     = null; // off-screen canvas of the X-Y silhouette
let _cylSilhouetteGeometry   = null; // identity check so we re-rasterize on swap
let _cylSilhouetteAnchor     = null; // { cxw, cyw, scale } — world XY at silhouette pixel-center, frozen at build time
let _cylPanelTransform       = null; // { scale, cxw, cyw, W, H } — current view; cxw/cyw are mutated by panning
let _cylDragMode             = null; // null | 'center' | 'radius' | 'pan'
let _cylHoverMode            = null; // null | 'center' | 'radius' (for cursor + redraw)
let _cylPanLastPx            = 0;    // last pointer X during pan, in panel pixels
let _cylPanLastPy            = 0;    // last pointer Y during pan, in panel pixels
let _cylRedrawScheduled      = false;
let _cylPreviewThrottle      = null;

// Hit-detection radii in panel pixels — kept in one place so pointer handlers
// and the redraw both treat the same area as the handle.
const _CYL_CENTER_HIT_PX = 10;
const _CYL_RING_HIT_PX   = 8;

function getEffectiveCylinderCenter() {
  const cx = settings.cylinderCenterX ?? (currentBounds?.center.x ?? 0);
  const cy = settings.cylinderCenterY ?? (currentBounds?.center.y ?? 0);
  return { cx, cy };
}

function getEffectiveCylinderRadius() {
  if (settings.cylinderRadius != null) return settings.cylinderRadius;
  if (!currentBounds) return 1;
  return Math.max(currentBounds.size.x, currentBounds.size.y) * 0.5;
}

function _buildCylinderSilhouette() {
  if (!currentGeometry || !currentBounds) {
    _cylSilhouetteCanvas = null;
    _cylSilhouetteGeometry = null;
    _cylSilhouetteAnchor = null;
    _cylPanelTransform = null;
    return;
  }
  if (_cylSilhouetteGeometry === currentGeometry && _cylSilhouetteCanvas) return;

  const W = cylinderCanvas.width, H = cylinderCanvas.height;
  const padPx = 18;
  const sx = currentBounds.size.x, sy = currentBounds.size.y;
  // Fit the silhouette into the panel with 50% room around the AABB so a
  // slightly off-center axis is still visible without panning. Panning lets
  // the user reach further when needed.
  const halfX = Math.max(sx, 1e-6) * 0.75;
  const halfY = Math.max(sy, 1e-6) * 0.75;
  const cxw = (currentBounds.min.x + currentBounds.max.x) * 0.5;
  const cyw = (currentBounds.min.y + currentBounds.max.y) * 0.5;
  const drawW = W - padPx * 2;
  const drawH = H - padPx * 2;
  const scale = Math.min(drawW / (halfX * 2), drawH / (halfY * 2));
  // The silhouette anchor is frozen at build time; the *view* transform
  // (_cylPanelTransform) starts equal to the anchor and is mutated by panning.
  _cylSilhouetteAnchor = { cxw, cyw, scale };
  _cylPanelTransform   = { scale, cxw, cyw, W, H };

  // Rasterize each triangle's X-Y projection into an offscreen canvas so we
  // can later drawImage it at a panning offset (putImageData ignores transforms).
  const pos = currentGeometry.attributes.position.array;
  const idx = currentGeometry.index ? currentGeometry.index.array : null;
  const triCount = idx ? (idx.length / 3) : (pos.length / 9);
  const buf = new Uint8Array(W * H);
  const wx2px = (wx) => (wx - cxw) * scale + W / 2;
  const wy2py = (wy) => H / 2 - (wy - cyw) * scale;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx[t * 3]     : t * 3;
    const i1 = idx ? idx[t * 3 + 1] : t * 3 + 1;
    const i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const x0 = wx2px(pos[i0 * 3]),     y0 = wy2py(pos[i0 * 3 + 1]);
    const x1 = wx2px(pos[i1 * 3]),     y1 = wy2py(pos[i1 * 3 + 1]);
    const x2 = wx2px(pos[i2 * 3]),     y2 = wy2py(pos[i2 * 3 + 1]);
    const minX = Math.max(0,     Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0,     Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) continue;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const fx = px + 0.5, fy = py + 0.5;
        const w0 = (fx - x1) * (y2 - y1) - (fy - y1) * (x2 - x1);
        const w1 = (fx - x2) * (y0 - y2) - (fy - y2) * (x0 - x2);
        const w2 = (fx - x0) * (y1 - y0) - (fy - y0) * (x1 - x0);
        if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
          buf[py * W + px] = 1;
        }
      }
    }
  }

  const off = document.createElement('canvas');
  off.width = W; off.height = H;
  const offCtx = off.getContext('2d');
  const img = offCtx.createImageData(W, H);
  const d = img.data;
  for (let i = 0; i < W * H; i++) {
    if (buf[i]) {
      d[i * 4]     = 110;
      d[i * 4 + 1] = 130;
      d[i * 4 + 2] = 145;
      d[i * 4 + 3] = 220;
    } else {
      d[i * 4 + 3] = 0;
    }
  }
  offCtx.putImageData(img, 0, 0);
  _cylSilhouetteCanvas = off;
  _cylSilhouetteGeometry = currentGeometry;
}

function _redrawCylinderPanel() {
  if (!cylinderCanvas) return;
  if (cylinderPanel.classList.contains('hidden')) return;
  const ctx = cylinderCanvas.getContext('2d');
  const W = cylinderCanvas.width, H = cylinderCanvas.height;
  // Background — a cooler dark to read against the surface tone.
  ctx.fillStyle = '#0e1418';
  ctx.fillRect(0, 0, W, H);

  if (_cylPanelTransform && _cylSilhouetteCanvas && _cylSilhouetteAnchor) {
    // Translate the silhouette by the difference between its build-time anchor
    // and the current view center, so panning shifts it visually without a
    // re-rasterization.
    const a = _cylSilhouetteAnchor, t0 = _cylPanelTransform;
    const dxPx =  (a.cxw - t0.cxw) * t0.scale;
    const dyPx = -(a.cyw - t0.cyw) * t0.scale;
    ctx.drawImage(_cylSilhouetteCanvas, dxPx, dyPx);
  }
  if (!_cylPanelTransform) {
    // No model loaded yet — show a hint instead of an empty black square.
    ctx.fillStyle = 'rgba(180, 200, 220, 0.55)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t('ui.cylinderNoModel1'), W / 2, H / 2 - 6);
    ctx.fillText(t('ui.cylinderNoModel2'), W / 2, H / 2 + 8);
    return;
  }

  const t = _cylPanelTransform;
  const { cx, cy } = getEffectiveCylinderCenter();
  const r = getEffectiveCylinderRadius();
  const px = (cx - t.cxw) * t.scale + W / 2;
  const py = H / 2 - (cy - t.cyw) * t.scale;
  const pr = Math.max(2, r * t.scale);

  const activeHandle = _cylDragMode || _cylHoverMode;
  const ringActive   = activeHandle === 'radius';
  const centerActive = activeHandle === 'center';

  // Radius ring — thicker + brighter while hovered/dragged so it reads as a
  // grabbable handle. A faint dashed inner halo on hover hints at "draggable".
  ctx.lineWidth = ringActive ? 3.5 : 2;
  ctx.strokeStyle = ringActive ? '#7be0e0' : '#22a3a3';
  ctx.beginPath();
  ctx.arc(px, py, pr, 0, Math.PI * 2);
  ctx.stroke();

  if (ringActive) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(123, 224, 224, 0.6)';
    ctx.beginPath(); ctx.arc(px, py, pr - 5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, pr + 5, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  // Center dot — grows a bit on hover/drag to mirror the ring's affordance.
  const dotR = centerActive ? 8 : 6;
  ctx.fillStyle = centerActive ? '#7be0e0' : '#22a3a3';
  ctx.beginPath();
  ctx.arc(px, py, dotR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Axis crosshair to make the placement obvious.
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px - 12, py); ctx.lineTo(px - 8,  py);
  ctx.moveTo(px + 8,  py); ctx.lineTo(px + 12, py);
  ctx.moveTo(px, py - 12); ctx.lineTo(px, py - 8);
  ctx.moveTo(px, py + 8);  ctx.lineTo(px, py + 12);
  ctx.stroke();
}

// Returns 'center' | 'radius' | null for a panel-pixel coordinate.
function _cylHandleAt(px, py) {
  if (!_cylPanelTransform) return null;
  const t = _cylPanelTransform;
  const { cx, cy } = getEffectiveCylinderCenter();
  const r = getEffectiveCylinderRadius();
  const cpx = (cx - t.cxw) * t.scale + cylinderCanvas.width / 2;
  const cpy = cylinderCanvas.height / 2 - (cy - t.cyw) * t.scale;
  const dx = px - cpx, dy = py - cpy;
  const distFromCenter = Math.sqrt(dx * dx + dy * dy);
  const ringPx = r * t.scale;
  if (distFromCenter <= _CYL_CENTER_HIT_PX) return 'center';
  if (Math.abs(distFromCenter - ringPx) <= _CYL_RING_HIT_PX) return 'radius';
  return null;
}

function _scheduleCylinderPanelRedraw() {
  if (_cylRedrawScheduled) return;
  _cylRedrawScheduled = true;
  requestAnimationFrame(() => {
    _cylRedrawScheduled = false;
    _redrawCylinderPanel();
  });
}

function _cylinderPanelToWorld(e) {
  if (!_cylPanelTransform) return null;
  const rect = cylinderCanvas.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / rect.width)  * cylinderCanvas.width;
  const py = ((e.clientY - rect.top)  / rect.height) * cylinderCanvas.height;
  const t = _cylPanelTransform;
  const wx = (px - cylinderCanvas.width  / 2) / t.scale + t.cxw;
  const wy = (cylinderCanvas.height / 2 - py) / t.scale + t.cyw;
  return { px, py, wx, wy };
}

function _cylinderUpdateCursor() {
  if (!cylinderCanvas) return;
  const mode = _cylDragMode || _cylHoverMode;
  if (mode === 'center')      cylinderCanvas.style.cursor = 'move';
  else if (mode === 'radius') cylinderCanvas.style.cursor = 'ew-resize';
  else if (_cylDragMode === 'pan') cylinderCanvas.style.cursor = 'grabbing';
  else                        cylinderCanvas.style.cursor = 'grab';
}

function _cylinderPointerDown(e) {
  if (!currentBounds) return;
  const m = _cylinderPanelToWorld(e);
  if (!m) return;
  // Right-click and middle-click always pan (matching 3D-app conventions),
  // even if they happen on a handle. Left-click prefers handle pick — center
  // has higher priority than the ring when the ring is small enough that
  // they overlap; the user can always grow the ring to pick it specifically.
  const isPanButton = e.button === 1 || e.button === 2;
  const handle = isPanButton ? null : _cylHandleAt(m.px, m.py);
  if (handle) {
    _cylDragMode = handle;
  } else {
    // Empty area (or pan-button) — pan the view so the user can place the
    // cylinder axis outside the silhouette's default window (e.g. for a small
    // fragment of a much larger cylinder).
    _cylDragMode = 'pan';
    _cylPanLastPx = m.px;
    _cylPanLastPy = m.py;
  }
  _cylinderUpdateCursor();
  _scheduleCylinderPanelRedraw();
  try { cylinderCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  e.preventDefault();
}

function _cylinderPointerMove(e) {
  const m = _cylinderPanelToWorld(e);
  if (!m) return;

  if (_cylDragMode) {
    if (_cylDragMode === 'center') {
      settings.cylinderCenterX = m.wx;
      settings.cylinderCenterY = m.wy;
      _scheduleCylinderPanelRedraw();
      _scheduleCylinderPreviewUpdate();
    } else if (_cylDragMode === 'radius') {
      const { cx, cy } = getEffectiveCylinderCenter();
      const dx = m.wx - cx, dy = m.wy - cy;
      settings.cylinderRadius = Math.max(0.1, Math.sqrt(dx * dx + dy * dy));
      _scheduleCylinderPanelRedraw();
      _scheduleCylinderPreviewUpdate();
    } else if (_cylDragMode === 'pan' && _cylPanelTransform) {
      // Pan in panel pixels → translate the view's world center by the inverse
      // of the pixel delta (drag right = view moves right = cxw decreases).
      const dPx = m.px - _cylPanLastPx;
      const dPy = m.py - _cylPanLastPy;
      _cylPanelTransform.cxw -= dPx / _cylPanelTransform.scale;
      _cylPanelTransform.cyw += dPy / _cylPanelTransform.scale; // y is flipped
      _cylPanLastPx = m.px;
      _cylPanLastPy = m.py;
      _scheduleCylinderPanelRedraw();
      // Pan doesn't change projection state — no preview update needed.
    }
    return;
  }

  // Not dragging — update hover state for cursor + visual affordance.
  const handle = _cylHandleAt(m.px, m.py);
  if (handle !== _cylHoverMode) {
    _cylHoverMode = handle;
    _cylinderUpdateCursor();
    _scheduleCylinderPanelRedraw();
  }
}

function _scheduleCylinderPreviewUpdate() {
  if (_cylPreviewThrottle) return;
  _cylPreviewThrottle = setTimeout(() => {
    _cylPreviewThrottle = null;
    // Texture size is absolute mm, so a radius change alters the tile count
    // around the circumference — re-snap to keep the wrap seamless.
    if (settings.snapSeamlessWrap && settings.mappingMode === 3 /* MODE_CYLINDRICAL */) {
      _applyScaleU(settings.scaleU);
    }
    updatePreview();
    // updatePreview() mutates uniforms in place; the 3D viewport's render
    // loop only re-draws when _needsRender flips, so push it explicitly.
    requestRender();
  }, 30);
}

// Mouse wheel inside the cylinder ring adjusts the radius. Multiplicative
// scaling gives a smooth log feel — each wheel notch (~100 deltaY) changes
// the radius by ~5%.
function _cylinderWheel(e) {
  if (!currentBounds || !_cylPanelTransform) return;
  const m = _cylinderPanelToWorld(e);
  if (!m) return;
  // Only intercept wheel events that are actually on the cylinder gizmo, so
  // wheel scrolling outside the ring still bubbles to whatever the user
  // expects (page scroll, etc.).
  const t = _cylPanelTransform;
  const { cx, cy } = getEffectiveCylinderCenter();
  const cpx = (cx - t.cxw) * t.scale + cylinderCanvas.width / 2;
  const cpy = cylinderCanvas.height / 2 - (cy - t.cyw) * t.scale;
  const dx = m.px - cpx, dy = m.py - cpy;
  const distFromCenter = Math.sqrt(dx * dx + dy * dy);
  const ringPx = getEffectiveCylinderRadius() * t.scale;
  // Active wheel zone = inside the ring + a small ring-grace band.
  if (distFromCenter > ringPx + _CYL_RING_HIT_PX) return;
  e.preventDefault();
  const factor = Math.pow(0.95, e.deltaY / 100);
  settings.cylinderRadius = Math.max(0.1, getEffectiveCylinderRadius() * factor);
  _scheduleCylinderPanelRedraw();
  _scheduleCylinderPreviewUpdate();
  // Wheel is a discrete gesture — persist the new value without waiting for
  // a drag-end equivalent.
  if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
}

function _cylinderPointerLeave() {
  if (_cylHoverMode) {
    _cylHoverMode = null;
    _cylinderUpdateCursor();
    _scheduleCylinderPanelRedraw();
  }
}

function _cylinderPointerUp(e) {
  if (!_cylDragMode) return;
  const wasPan = _cylDragMode === 'pan';
  _cylDragMode = null;
  try { cylinderCanvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  _cylinderUpdateCursor();
  _scheduleCylinderPanelRedraw();
  if (wasPan) return; // pan doesn't change projection state
  if (_cylPreviewThrottle) { clearTimeout(_cylPreviewThrottle); _cylPreviewThrottle = null; }
  updatePreview();
  requestRender();
  // Persist the new center/radius — cylinderCanvas is outside #settings-panel,
  // so the panel's input/change listener won't autosave for us.
  if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
}

cylinderCanvas.addEventListener('pointerdown',   _cylinderPointerDown);
cylinderCanvas.addEventListener('pointermove',   _cylinderPointerMove);
cylinderCanvas.addEventListener('pointerup',     _cylinderPointerUp);
cylinderCanvas.addEventListener('pointercancel', _cylinderPointerUp);
cylinderCanvas.addEventListener('pointerleave',  _cylinderPointerLeave);
cylinderCanvas.addEventListener('wheel', _cylinderWheel, { passive: false });
// Right-click is reserved for panning, so swallow the browser context menu
// before it interrupts the drag.
cylinderCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

function updateCylinderUIVisibility() {
  const isCyl = settings.mappingMode === 3 /* MODE_CYLINDRICAL */;
  // The seamless-wrap snap applies to both wrap-around modes (cylindrical
  // and spherical); the rest of this panel is cylinder-only.
  cylinderSnapRow.style.display = _isSeamlessWrapMode() ? '' : 'none';
  cylinderAxisRow.style.display = isCyl ? '' : 'none';
  // Show the panel whenever the user is in cylindrical mode, even without a
  // model loaded — they get the empty placeholder until they load one, which
  // makes it clear that the gizmo will appear there.
  cylinderPanel.classList.toggle('hidden', !isCyl);
  if (isCyl) {
    if (currentGeometry) _buildCylinderSilhouette();
    _scheduleCylinderPanelRedraw();
  }
}

// Least-squares circle fit (Kasa method). Fits to vertices of triangles whose
// face normal is roughly perpendicular to the cylinder axis (|n.z| < 0.5), so
// inner bores are excluded and end-caps don't pull the fit. Returns true and
// updates settings.cylinderCenterX/Y/cylinderRadius on success.
function autoFitCylinderAxis() {
  if (!currentGeometry || !currentBounds) return false;
  const pos = currentGeometry.attributes.position.array;
  const idx = currentGeometry.index ? currentGeometry.index.array : null;
  const fn  = triangleFaceNormals;
  const triCount = idx ? (idx.length / 3) : (pos.length / 9);

  let n = 0;
  let Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
  let Sxz = 0, Syz = 0, Sz = 0;
  for (let t = 0; t < triCount; t++) {
    const nz = fn ? fn[t * 3 + 2] : 0;
    if (Math.abs(nz) >= 0.5) continue; // skip cap-like triangles
    for (let v = 0; v < 3; v++) {
      const i = idx ? idx[t * 3 + v] : (t * 3 + v);
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = x * x + y * y;
      Sx += x; Sy += y; Sxx += x * x; Syy += y * y; Sxy += x * y;
      Sxz += x * z; Syz += y * z; Sz += z;
      n++;
    }
  }
  if (n < 10) return false;

  // Solve the 3x3 normal equations for [A, B, C] where (cx, cy) = (A/2, B/2)
  // and r = sqrt(C + cx^2 + cy^2).
  const M = [
    [Sxx, Sxy, Sx],
    [Sxy, Syy, Sy],
    [Sx,  Sy,  n ],
  ];
  const b = [Sxz, Syz, Sz];
  const det = (m) =>
      m[0][0]*(m[1][1]*m[2][2] - m[1][2]*m[2][1])
    - m[0][1]*(m[1][0]*m[2][2] - m[1][2]*m[2][0])
    + m[0][2]*(m[1][0]*m[2][1] - m[1][1]*m[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-12) return false;
  const colReplace = (col) => M.map((row, i) => row.map((v, j) => j === col ? b[i] : v));
  const A = det(colReplace(0)) / D;
  const B = det(colReplace(1)) / D;
  const C = det(colReplace(2)) / D;
  const cx = A / 2, cy = B / 2;
  const r2 = C + cx * cx + cy * cy;
  if (!Number.isFinite(r2) || r2 <= 0) return false;
  const r = Math.sqrt(r2);
  // Reject obviously bogus fits (e.g. degenerate symmetric input where the
  // fit collapses to a huge or tiny radius).
  const maxReasonable = Math.max(currentBounds.size.x, currentBounds.size.y) * 5;
  if (r > maxReasonable || r < 1e-3) return false;

  settings.cylinderCenterX = cx;
  settings.cylinderCenterY = cy;
  settings.cylinderRadius  = r;
  return true;
}

// ── Init ──────────────────────────────────────────────────────────────────────

let PRESETS = [];

document.getElementById('app-version').textContent = `v${APP_VERSION}`;
console.info(`BumpMesh v${APP_VERSION}`);

initViewer(canvas);

// Apply saved theme to 3D viewport on startup
setViewerTheme(document.documentElement.getAttribute('data-theme') === 'light');

// Populate the language selector
function populateLanguageSelector() {
  if (!languageSelector) return;
  languageSelector.innerHTML = '';

  const select = document.createElement('select');
  select.className = 'lang-dropdown';
  select.id = 'lang-select';
  select.name = 'lang-select';
  select.setAttribute('aria-label', 'Select language');

  for (const langKey in TRANSLATIONS) {
    const opt = document.createElement('option');
    opt.value = langKey;
    opt.className = 'lang-option';
    opt.textContent = TRANSLATIONS[langKey]['lang.name'] || langKey.toUpperCase();
    select.appendChild(opt);
  }

  select.addEventListener('change', async (e) => {
    const ok = await setLang(e.target.value);
    if (!ok) {
      // Revert the dropdown to the language that is actually active
      select.value = getLang();
      alert('Could not load the selected language. Please check your connection and try again.');
      return;
    }

    // Re-translate <option> elements (innerHTML won't reach these)
    document.querySelectorAll('option[data-i18n-opt]').forEach(opt => {
      opt.textContent = t(opt.dataset.i18nOpt);
    });

    // Refresh dynamic count text to current language
    if (currentGeometry) {
      const triCount = getTriangleCount(currentGeometry);
      const mb = ((currentGeometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
      const sx = currentBounds.size.x.toFixed(2);
      const sy = currentBounds.size.y.toFixed(2);
      const sz = currentBounds.size.z.toFixed(2);
      _setMeshInfo(triCount, mb, sx, sy, sz);
      refreshExclusionOverlay();
      if (lastFastDiag) renderFastDiag(lastFastDiag);
      if (lastAdvancedDiag) renderAdvancedDiag(lastAdvancedDiag);
    }
    // The cylinder panel paints its placeholder text via Canvas2D, which
    // applyTranslations() doesn't reach — re-render so the new locale lands.
    _scheduleCylinderPanelRedraw();

    // Re-render dynamic color controls with the new language
    if (typeof renderPaletteUI === 'function') renderPaletteUI();
    if (typeof renderInterleavedUI === 'function') renderInterleavedUI();
    gallery?.refreshText();
    _renderLayerStrip();
  });

  languageSelector.appendChild(select);
}
populateLanguageSelector();

// Initialise language (reads localStorage / browser preference, applies translations)
{
  const { enFailed } = await initLang();
  if (enFailed) {
    // English base strings failed — the UI will show raw keys. Surface a plain
    // English message since t() won't work reliably at this point.
    console.error('[i18n] English language file failed to load — UI text will be missing');
    const banner = document.createElement('div');
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#c0392b;color:#fff;padding:10px 16px;font-family:sans-serif;font-size:14px;text-align:center';
    banner.textContent = 'Warning: language files could not be loaded. The interface may show missing text. Check your network connection and reload the page.';
    document.body.prepend(banner);
  }
}

// Sync lang dropdown to current language
(function() {
  const lang = getLang();
  const select = languageSelector.querySelector('select');
  if (select) {
    select.value = lang;
  }
  if (typeof renderPaletteUI === 'function') renderPaletteUI();
  if (typeof renderInterleavedUI === 'function') renderInterleavedUI();
})();

// Theme toggle
document.getElementById('theme-toggle').addEventListener('click', () => {
  const isLight = document.documentElement.getAttribute('data-theme') !== 'light';
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
  localStorage.setItem('stlt-theme', isLight ? 'light' : 'dark');
  setViewerTheme(isLight);
});

wireEvents();
showWelcomeIfNeeded();
// Sync scale number inputs with the slider's initial position
scaleUVal.value = fmtScaleVal(posToScale(parseFloat(scaleUSlider.value)));
scaleVVal.value = fmtScaleVal(posToScale(parseFloat(scaleVSlider.value)));

// Favourites grid + texture gallery. Every preset is selectable right away (the full texture
// loads on demand), so PRESETS is filled synchronously instead of waiting for thumbnails.
const DEFAULT_PRESET_NAME = 'Blue Porcelain';
let _activePresetIdx = -1;   // preset picked most recently (set before its texture finishes loading)
PRESETS = IMAGE_PRESETS.map(p => ({ name: p.name, defaultScale: p.defaultScale }));

function clearActiveTexture() {
  activeMapEntry = null;
  _effectiveMapCache = null;
  _effectiveMapCacheKey = null;
  _quantizedTextureCache = null;
  if (layers[activeLayer]) layers[activeLayer].mapEntry = null;
  gallery.markActive(-1);
  if (customMapSwatch) customMapSwatch.classList.remove('active');
  updatePreview();
  _autoSaveSettings();
  _scheduleUndoCapture();
}

const gallery = initTextureGallery({
  onSelect: (idx) => selectPreset(idx).then(_scheduleUndoCapture),
  onSelectCustom: (id) => selectCustomTexture(id).then(_scheduleUndoCapture),
  onClear: clearActiveTexture,
  setTurntable,
});
gallery.refreshText();
layers = [_newLayer()];
_renderLayerStrip();
initSidebarToggle();

let _initialModelPromise = null;

function _loadInitialGeometry() {
  let persisted = null;
  try {
    const raw = getActiveStorage().getItem(PROJECT_STORAGE_KEY);
    if (raw) persisted = JSON.parse(raw);
  } catch { /* ignore */ }

  if (persisted) {
    if (persisted.autoFitUnlocked) {
      unlockAutoFitMode();
    }
    if (persisted.currentModelMode === 'autofit') {
      if (persisted.autoFitShape) autoFitShape = persisted.autoFitShape;
      if (persisted.autoFitHeight != null) autoFitHeight = persisted.autoFitHeight;
      if (persisted.autoFitRepeat != null) autoFitRepeat = persisted.autoFitRepeat;
      if (persisted.autoFitNgon != null) autoFitNgon = persisted.autoFitNgon;
      loadAutoFitModel();
      return;
    } else if (persisted.currentPresetKey) {
      _initialModelPromise = loadPresetModel(persisted.currentPresetKey);
      return;
    }
  }
  _initialModelPromise = loadDefaultCube();
}

// Load geometry immediately based on saved session/local state — don't wait for textures
_loadInitialGeometry();

initTuringController({
  getGeometry: () => currentGeometry,
  setGeometry: (geo) => {
    currentGeometry = geo;
    updateSceneBounds(geo);
    const triCount = getTriangleCount(geo);
    const mb = (geo.attributes.position.array.byteLength / 1024 / 1024).toFixed(2);
    const bounds = computeBounds(geo);
    _setMeshInfo(triCount, mb, bounds.size.x.toFixed(2), bounds.size.y.toFixed(2), bounds.size.z.toFixed(2));
  },
  getMesh: () => getCurrentMesh(),
  getCamera: () => getCamera(),
  getRendererCanvas: () => canvas,
  requestRender: () => requestRender(),
  subdivide: (geo, len, uvs, norm, opts) => subdivide(geo, len, uvs, norm, opts),
  regularizeMesh: (geo, p, len, opts) => regularizeMesh(geo, p, len, opts),
  getRegularizeOpts: () => _regularizeOpts(),
  getExcludedFaces: () => excludedFaces,
  getInvertMask: () => selectionMode,
  buildFaceWeights: (geo, faces, inv) => buildCombinedFaceWeights(geo, faces, inv, settings),
  hasExclusionOrAngleMask: () => (excludedFaces && excludedFaces.size > 0) || (settings.bottomAngleLimit > 0) || (settings.topAngleLimit > 0) || (settings.mappingMode === 3),
});

// Restore the map from the last session
queueMicrotask(async () => {
  let persisted = null;
  try {
    persisted = JSON.parse(getActiveStorage().getItem(PROJECT_STORAGE_KEY));
  } catch { /* ignore */ }
  const persistedName = persisted?.activeMapName || null;

  if (persisted?.activeCustomId && await selectCustomTexture(persisted.activeCustomId, false)) return;
  if (activeMapEntry || _activePresetIdx >= 0) return;

  const applyDefaults = !persistedName;
  let targetIdx = persistedName ? IMAGE_PRESETS.findIndex(p => p.name === persistedName) : -1;
  if (targetIdx < 0) targetIdx = IMAGE_PRESETS.findIndex(p => p.name === DEFAULT_PRESET_NAME);
  if (targetIdx >= 0) selectPreset(targetIdx, applyDefaults);
});

// ── Preset grid ───────────────────────────────────────────────────────────────

function _onTextureChanged() {
  if (currentModelMode === 'autofit') {
    loadAutoFitModel();
  }
}

function resetTextureSmoothing() {
  settings.textureSmoothing = 0;
  textureSmoothingSlider.value = 0;
  textureSmoothingVal.value    = 0;
}

let _selectGeneration = 0;   // debounce rapid preset clicks

/** Un-highlight every preset (a custom map became the active map). */
function _clearPresetActive() {
  _activePresetIdx = -1;
  gallery.markActive(-1);
}

async function selectPreset(idx, applyDefaults = true) {
  const gen = ++_selectGeneration;
  _activePresetIdx = idx;
  customMapSwatch?.classList.remove('active');
  gallery.markActive(idx);

  const entry = PRESETS[idx];
  if (!entry) return;
  if (applyDefaults) {
    resetTextureSmoothing();
    if (entry.defaultScale != null) _applyScaleU(_defaultTileMm(entry.defaultScale));
  }

  // If full texture is already loaded, use it directly
  if (entry.texture && !entry.isThumbPreview) {
    activeMapEntry = entry;
    if (colorModeToggle?.checked) runColorQuantization();
    _onTextureChanged();
    updatePreview();
    _autoSaveSettings();
    return;
  }

  // Instant 0ms preview using the already-loaded swatch thumbnail while the full 512px preset downloads
  try {
    const swImg = document.querySelector(`.preset-swatch[data-key="${CSS.escape(entry.name)}"] img`);
    const quick = buildThumbPreviewPreset(idx, swImg);
    if (quick) {
      activeMapEntry = quick;
      _onTextureChanged();
      updatePreview();
    }
  } catch { /* ignore CSS.escape or thumb preview errors */ }

  // Load full-resolution texture on demand
  gallery.setLoading(idx, true);
  try {
    const full = await loadFullPreset(idx);
    PRESETS[idx] = { ...entry, ...full, isThumbPreview: false };
    if (gen !== _selectGeneration) return;
    if (activeMapEntry?.isThumbPreview && activeMapEntry.texture) {
      activeMapEntry.texture.dispose();
    }
    activeMapEntry = PRESETS[idx];
    if (colorModeToggle?.checked) runColorQuantization();
    _onTextureChanged();
    updatePreview();
    _autoSaveSettings();
    prefetchDefaultFavourites();
  } catch (err) {
    console.error('Failed to load full texture:', err);
  } finally {
    gallery.setLoading(idx, false);
  }
}

/**
 * Make one of the user's stored textures (js/customTextures.js) the active map.
 */
async function selectCustomTexture(id, applyDefaults = true) {
  const gen = ++_selectGeneration;
  let entry = _lastCustomMap?.customId === id ? _lastCustomMap : null;
  if (!entry) {
    let file = null;
    gallery.setCustomLoading(id, true);
    try {
      file = await getCustomTextureFile(id);
      if (file) {
        entry = await loadCustomTexture(file);
        entry.isCustom = true;
        entry.customId = id;
      }
    } catch (err) {
      console.error('Failed to load stored texture:', err);
    } finally {
      gallery.setCustomLoading(id, false);
    }
    if (!entry) {
      if (applyDefaults && gen === _selectGeneration) {
        alert(file ? t('alerts.textureLoadFailed', { name: file.name }) : t('alerts.customTextureMissing'));
      }
      gallery.refreshCustoms();
      return false;
    }
  }
  if (gen !== _selectGeneration) {
    if (entry !== _lastCustomMap) entry.texture.dispose();
    return false;
  }
  _useCustomMap(entry, applyDefaults);
  return true;
}

/** Make a decoded custom map the active map (fresh upload, library pick or project import). */
function _useCustomMap(entry, resetSmoothing) {
  _selectGeneration++;
  if (_lastCustomMap && _lastCustomMap !== entry && !_mapEntryInUse(_lastCustomMap)) _lastCustomMap.texture.dispose();
  activeMapEntry = entry;
  _lastCustomMap = entry;
  _clearPresetActive();
  gallery.markActiveCustom(entry.customId);
  _showCustomMapThumb(entry);
  customMapSwatch.classList.add('active');
  if (resetSmoothing) resetTextureSmoothing();
  runColorQuantization();
  _onTextureChanged();
  updatePreview();
  _autoSaveSettings();
}

// ── Custom-map thumbnail (below the upload button) ───────────────────────────

/** Paint a small preview canvas of the custom map and reveal the thumbnail row. */
function _showCustomMapThumb(entry) {
  if (!entry || !entry.fullCanvas || !customMapSwatch) return;
  customMapSwatch.innerHTML = '';
  const THUMB_SIZE = 80;
  const thumb = document.createElement('canvas');
  thumb.width = THUMB_SIZE; thumb.height = THUMB_SIZE;
  const ctx = thumb.getContext('2d');
  // Aspect-fit the source canvas inside the square thumbnail.
  const sw = entry.fullCanvas.width, sh = entry.fullCanvas.height;
  const scale = Math.min(THUMB_SIZE / sw, THUMB_SIZE / sh);
  const dw = sw * scale, dh = sh * scale;
  ctx.drawImage(entry.fullCanvas, (THUMB_SIZE - dw) / 2, (THUMB_SIZE - dh) / 2, dw, dh);
  customMapSwatch.appendChild(thumb);

  const label = document.createElement('span');
  label.className = 'preset-label';
  label.textContent = entry.name;
  customMapSwatch.appendChild(label);

  customMapSwatch.title = entry.name;
  customMapRow.classList.remove('hidden');
}

function _hideCustomMapThumb() {
  if (!customMapRow) return;
  customMapRow.classList.add('hidden');
  if (customMapSwatch) customMapSwatch.innerHTML = '';
}

/** Promote the kept-aside custom map back to the active map. No defaults reset. */
function _activateCustomMap() {
  if (!_lastCustomMap) return;
  if (activeMapName) activeMapName.textContent = _lastCustomMap.name;
  _useCustomMap(_lastCustomMap, false);
  _scheduleUndoCapture();
}

if (customMapSwatch) {
  customMapSwatch.addEventListener('click', _activateCustomMap);
  customMapSwatch.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); _activateCustomMap(); }
  });
}

if (customMapRemoveBtn) {
  customMapRemoveBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasActive = activeMapEntry === _lastCustomMap;
    _lastCustomMap = null;
    _hideCustomMapThumb();
    gallery.markActiveCustom(null);
    if (wasActive) {
      // Fall back to the default preset so the viewer keeps a usable texture.
      const idx = IMAGE_PRESETS.findIndex(p => p.name === DEFAULT_PRESET_NAME);
      if (idx >= 0) {
        selectPreset(idx, /*applyDefaults=*/false);
      } else {
        activeMapEntry = null;
        updatePreview();
      }
    }
  });
}

// ── Color Quantization & Multi-Tool UI ───────────────────────────────────────

function _getVisibleLayerImages() {
  const images = [];
  if (typeof layers !== 'undefined' && layers && layers.length > 0) {
    for (let i = 0; i < layers.length; i++) {
      const L = layers[i];
      if (!L.visible) continue;
      const isActive = i === activeLayer;
      const s = isActive ? settings : L.settings;
      const entry = isActive ? getEffectiveMapEntry()
                             : _effectiveMapFor(L.mapEntry, s.textureSmoothing, s.invertTexture);
      if (entry && entry.imageData) {
        images.push({ entry, s, layerIndex: i, imageData: entry.imageData });
      }
    }
  }
  if (images.length === 0 && activeMapEntry && activeMapEntry.imageData) {
    images.push({ entry: activeMapEntry, s: settings, layerIndex: 0, imageData: activeMapEntry.imageData });
  }
  return images;
}

function runColorQuantization() {
  const visibleImages = _getVisibleLayerImages();
  if (visibleImages.length === 0) {
    if (paletteList) paletteList.innerHTML = '<div style="font-size:11px;color:var(--text-muted);padding:4px;">テクスチャ未選択</div>';
    if (exportMultiColor3mfBtn) exportMultiColor3mfBtn.disabled = true;
    currentColorPalette = [];
    currentQuantizedResult = null;
    return;
  }

  const k = parseInt(colorCountSlider ? colorCountSlider.value : (interleavedColorCountSlider ? interleavedColorCountSlider.value : 4), 10) || 4;
  if (colorCountVal) colorCountVal.textContent = k;
  if (interleavedColorCountVal) interleavedColorCountVal.textContent = k;
  if (colorCountSlider && colorCountSlider.value != k) colorCountSlider.value = k;
  if (interleavedColorCountSlider && interleavedColorCountSlider.value != k) interleavedColorCountSlider.value = k;

  // Approach A: Perform k-means++ or Gamut clustering across ALL visible layers proportionally
  const quantMode = quantizeModeSelect ? quantizeModeSelect.value : (settings.quantizeMode || 'area');
  const imageDatas = visibleImages.map(v => v.imageData);
  currentQuantizedResult = quantizeImage(imageDatas, k, 20000, quantMode);
  currentColorPalette = currentQuantizedResult.palette;

  // Restore remembered user tool assignments across texture loads
  currentColorPalette.forEach((item, idx) => {
    if (_userAssignedToolIds[idx] != null) {
      item.toolId = _userAssignedToolIds[idx];
    }
  });

  renderPaletteUI();
  updateUntexturedToolOptions();
  renderInterleavedUI();
  _refreshQuantizedTexture();

  if (exportMultiColor3mfBtn) {
    exportMultiColor3mfBtn.disabled = (currentGeometry === null);
  }
}

function _refreshQuantizedTexture() {
  if (!currentQuantizedResult || !currentColorPalette || currentColorPalette.length === 0) return;
  // Skip expensive full-image pixel quantization unless Color Mode + Color Preview + Quantize sub-mode are active.
  // If the user enables them later, getLayerColorTexture() lazily builds and caches _quantizedTex on demand.
  const isInterleaved = (currentColorSubMode === 1 || settings.colorSubMode === 1);
  if (!colorModeToggle?.checked || !colorPreviewToggle?.checked || isInterleaved) return;
  const k = parseInt(colorCountSlider ? colorCountSlider.value : (interleavedColorCountSlider ? interleavedColorCountSlider.value : 4), 10) || 4;
  const quantMode = quantizeModeSelect ? quantizeModeSelect.value : (settings.quantizeMode || 'area');
  const key = `${k}_${quantMode}_${currentColorPalette.map(p => p.hex).join('')}`;

  const visibleImages = _getVisibleLayerImages();
  for (const { entry } of visibleImages) {
    if (!entry || !entry.imageData) continue;
    if (entry._quantizedKey === key && entry._quantizedTex) continue;

    const res = quantizeImageWithPalette(entry.imageData, currentColorPalette);
    const canvas = document.createElement('canvas');
    canvas.width = entry.width;
    canvas.height = entry.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(res.quantizedImageData, 0, 0);

    if (entry._quantizedTex && entry._quantizedTex !== _quantizedTextureCache) {
      entry._quantizedTex.dispose();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.name = `quantized_preview_${entry.name || 'layer'}`;
    entry._quantizedTex = tex;
    entry._quantizedKey = key;
    if (entry === activeMapEntry) {
      _quantizedTextureCache = tex;
    }
  }
}

function getLayerColorTexture(effectiveEntry, rawEntry) {
  if (!colorModeToggle?.checked || !colorPreviewToggle?.checked) {
    return null;
  }
  const isInterleaved = (currentColorSubMode === 1 || settings.colorSubMode === 1);
  if (isInterleaved) {
    return effectiveEntry?.texture || rawEntry?.texture || null;
  }
  const target = rawEntry || effectiveEntry;
  if (!target) return null;

  const k = parseInt(colorCountSlider ? colorCountSlider.value : (interleavedColorCountSlider ? interleavedColorCountSlider.value : 4), 10) || 4;
  const quantMode = quantizeModeSelect ? quantizeModeSelect.value : (settings.quantizeMode || 'area');
  const palKey = currentColorPalette ? currentColorPalette.map(p => p.hex).join('') : '';
  const key = `${k}_${quantMode}_${palKey}`;

  if (target._quantizedTex && target._quantizedKey === key) {
    return target._quantizedTex;
  }
  if (target.imageData && currentColorPalette && currentColorPalette.length > 0) {
    const res = quantizeImageWithPalette(target.imageData, currentColorPalette);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    canvas.getContext('2d').putImageData(res.quantizedImageData, 0, 0);
    if (target._quantizedTex && target._quantizedTex !== _quantizedTextureCache) {
      target._quantizedTex.dispose();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    target._quantizedTex = tex;
    target._quantizedKey = key;
    if (target === activeMapEntry) {
      _quantizedTextureCache = tex;
    }
    return tex;
  }
  return effectiveEntry?.texture || target.texture || null;
}

function renderPaletteUI() {
  if (!paletteList) return;
  paletteList.innerHTML = '';
  if (!currentColorPalette || currentColorPalette.length === 0) return;

  let _dragFromIdx = -1;

  currentColorPalette.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'palette-item';
    row.draggable = true;
    row.dataset.paletteIdx = String(idx);

    row.addEventListener('dragstart', (e) => {
      _dragFromIdx = idx;
      row.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(idx));
      }
    });
    row.addEventListener('dragend', () => {
      _dragFromIdx = -1;
      paletteList.querySelectorAll('.palette-item').forEach(el => {
        el.classList.remove('dragging', 'drag-over');
      });
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      if (_dragFromIdx !== -1 && _dragFromIdx !== idx) {
        row.classList.add('drag-over');
      }
    });
    row.addEventListener('dragleave', () => {
      row.classList.remove('drag-over');
    });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      const fromIdx = _dragFromIdx >= 0 ? _dragFromIdx : parseInt(e.dataTransfer?.getData('text/plain') ?? '-1', 10);
      const toIdx = idx;
      if (fromIdx < 0 || fromIdx === toIdx || fromIdx >= currentColorPalette.length) return;

      // Reorder palette rows and reassign toolIds in ascending order (Tool 1, Tool 2, ...)
      // so row 0 is always Tool 1 (Layer 1), row 1 is Tool 2 (Layer 2), etc.
      const prevSortedTools = currentColorPalette.map(p => p.toolId).sort((a, b) => a - b);
      const prevModesByRow = currentColorPalette.map(p =>
        interleavedSettings.toolWeaveModes ? interleavedSettings.toolWeaveModes[p.toolId] : undefined
      );
      const [moved] = currentColorPalette.splice(fromIdx, 1);
      currentColorPalette.splice(toIdx, 0, moved);
      const [movedMode] = prevModesByRow.splice(fromIdx, 1);
      prevModesByRow.splice(toIdx, 0, movedMode);
      if (!interleavedSettings.toolWeaveModes) interleavedSettings.toolWeaveModes = {};
      currentColorPalette.forEach((p, i) => {
        const assigned = prevSortedTools[i] ?? (i + 1);
        p.toolId = assigned;
        _userAssignedToolIds[i] = assigned;
        if (prevModesByRow[i] !== undefined) {
          interleavedSettings.toolWeaveModes[assigned] = prevModesByRow[i];
        } else {
          delete interleavedSettings.toolWeaveModes[assigned];
        }
      });
      renderPaletteUI();
      updateUntexturedToolOptions();
      renderInterleavedUI();
      updatePreview();
      _autoSaveSettings();
    });

    const left = document.createElement('div');
    left.className = 'palette-color-group';

    const handle = document.createElement('span');
    handle.className = 'palette-drag-handle';
    handle.textContent = '⋮⋮';
    handle.title = 'ドラッグして順番（1層目からのツール順）を入れ替え';
    left.appendChild(handle);

    const chip = document.createElement('div');
    chip.className = 'palette-color-chip';
    chip.style.backgroundColor = item.hex;
    chip.title = 'クリックしてフィラメントの色を変更';

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'palette-color-picker';
    colorInput.value = /^#[0-9a-fA-F]{6}$/.test(item.hex) ? item.hex : '#ffffff';
    colorInput.setAttribute('aria-label', `Tool ${item.toolId} の色を変更`);
    colorInput.addEventListener('click', (e) => e.stopPropagation());
    colorInput.addEventListener('input', (e) => {
      const newHex = e.target.value.toLowerCase();
      const { r, g, b } = hexToRgb(newHex);
      item.hex = newHex;
      item.color = [r, g, b];
      chip.style.backgroundColor = newHex;
      hex.textContent = newHex;
      updatePreview();
    });
    colorInput.addEventListener('change', () => {
      renderInterleavedUI();
      updatePreview();
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
    chip.appendChild(colorInput);

    const info = document.createElement('div');
    info.className = 'palette-color-info';

    const hex = document.createElement('span');
    hex.className = 'palette-color-hex';
    hex.textContent = item.hex;

    const ratio = document.createElement('span');
    ratio.className = 'palette-color-ratio';
    ratio.textContent = `${(item.ratio * 100).toFixed(1)}%`;

    info.appendChild(hex);
    info.appendChild(ratio);
    left.appendChild(chip);
    left.appendChild(info);

    const right = document.createElement('div');
    right.className = 'palette-tool-assign';

    const label = document.createElement('label');
    const assignText = t('color.assignLabel');
    label.textContent = (assignText && assignText !== 'color.assignLabel') ? assignText : 'Tool:';

    const select = document.createElement('select');
    select.className = 'palette-tool-select';
    for (let t = 1; t <= 8; t++) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = `Tool ${t}`;
      if (item.toolId === t) opt.selected = true;
      select.appendChild(opt);
    }

    select.addEventListener('change', (e) => {
      const oldTool = item.toolId;
      const newTool = parseInt(e.target.value, 10);
      item.toolId = newTool;
      _userAssignedToolIds[idx] = newTool;
      // Migrate weave/flat mode from oldTool to newTool so UI and export stay in sync
      if (oldTool !== newTool && interleavedSettings.toolWeaveModes) {
        const prevMode = interleavedSettings.toolWeaveModes[oldTool];
        if (prevMode !== undefined) {
          interleavedSettings.toolWeaveModes[newTool] = prevMode;
          const stillUsed = currentColorPalette.some(p => p.toolId === oldTool);
          if (!stillUsed) {
            delete interleavedSettings.toolWeaveModes[oldTool];
          }
        }
      }
      renderPaletteUI();
      updateUntexturedToolOptions();
      renderInterleavedUI();
      updatePreview();
      _autoSaveSettings();
    });

    right.appendChild(label);
    right.appendChild(select);

    // Weave / PWM / Flat 3-state toggle button directly in the main palette row
    const isWeaveMode = [2, 3, 4, 5, 6].includes(interleavedSettings.profileMode);
    if (isWeaveMode) {
      if (!interleavedSettings.toolWeaveModes) interleavedSettings.toolWeaveModes = {};
      let m = interleavedSettings.toolWeaveModes[item.toolId];
      if (m === true || m === undefined) m = 'weave';
      else if (m === false) m = 'flat';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      const clsName = (m === 'flat') ? 'is-flat' : (m === 'pwm' ? 'is-pwm' : 'is-weave');
      toggleBtn.className = `palette-weave-toggle ${clsName}`;
      toggleBtn.style.marginLeft = '4px';

      if (m === 'weave') {
        toggleBtn.textContent = '常時編み';
        toggleBtn.title = `Tool ${item.toolId}: 常時編み（露出100%でも波打つ）。クリックで露出比例(PWM)に切替`;
      } else if (m === 'pwm') {
        toggleBtn.textContent = '露出比例';
        toggleBtn.title = `Tool ${item.toolId}: 露出比例(PWM)。クリックで完全フラットに切替`;
      } else {
        toggleBtn.textContent = 'フラット';
        toggleBtn.title = `Tool ${item.toolId}: 完全フラット（波打たず直線）。クリックで常時編みに切替`;
      }

      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextM = (m === 'weave') ? 'pwm' : (m === 'pwm' ? 'flat' : 'weave');
        interleavedSettings.toolWeaveModes[item.toolId] = nextM;
        renderPaletteUI();
        renderInterleavedUI();
        updatePreview();
        _autoSaveSettings();
      });
      right.appendChild(toggleBtn);
    }

    row.appendChild(left);
    row.appendChild(right);
    paletteList.appendChild(row);
  });
}

function getOptimalUntexturedTool(availableTools) {
  if (!availableTools || availableTools.length === 0) return 1;
  let bestTool = availableTools[0];
  let bestDist = Math.abs(bestTool - 4);
  for (let i = 1; i < availableTools.length; i++) {
    const t = availableTools[i];
    const dist = Math.abs(t - 4);
    if (dist < bestDist || (dist === bestDist && t < bestTool)) {
      bestTool = t;
      bestDist = dist;
    }
  }
  return bestTool;
}

function updateUntexturedToolOptions() {
  if (!untexturedToolSelect) return;
  const availableTools = (currentColorPalette && currentColorPalette.length > 0)
    ? Array.from(new Set(currentColorPalette.map(p => p.toolId))).sort((a, b) => a - b)
    : [1];

  const currentVal = parseInt(untexturedToolSelect.value, 10) || settings.untexturedToolId;
  untexturedToolSelect.innerHTML = '';
  for (const t of availableTools) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = `Tool ${t}`;
    untexturedToolSelect.appendChild(opt);
  }
  const chosen = availableTools.includes(currentVal) ? currentVal : getOptimalUntexturedTool(availableTools);
  untexturedToolSelect.value = chosen;
  settings.untexturedToolId = chosen;
}

// ── Phase 2: Interleaved Layer Blending (交互積層マルチツール振り重ね) ──────────

function renderInterleavedUI() {
  const palette = (currentColorPalette && currentColorPalette.length > 0)
    ? currentColorPalette
    : [
        { toolId: 1, hex: '#f0f0f0', color: [240, 240, 240] },
        { toolId: 2, hex: '#d32f2f', color: [211, 47, 47] }
      ];

  // Tool chips preview if element exists
  if (interleavedToolList) {
    interleavedToolList.innerHTML = '';
    const isWeaveMode = (interleavedSettings.profileMode === 2 || interleavedSettings.profileMode === 3 || interleavedSettings.profileMode === 4 || interleavedSettings.profileMode === 5);
    if (!interleavedSettings.toolWeaveModes) interleavedSettings.toolWeaveModes = {};

    palette.forEach((item) => {
      const chip = document.createElement('div');
      chip.style.cssText = 'display:flex;align-items:center;gap:5px;padding:3px 7px;border-radius:4px;background:rgba(255,255,255,0.06);border:1px solid var(--border,#444);font-size:11px;';
      
      const colorDot = document.createElement('span');
      colorDot.style.cssText = `width:12px;height:12px;border-radius:2px;background:${item.hex};display:inline-block;border:1px solid rgba(0,0,0,0.4);flex-shrink:0;`;

      const label = document.createElement('span');
      label.style.cssText = 'font-weight:600;color:var(--text,#fff);';
      label.textContent = `Tool ${item.toolId}`;

      chip.appendChild(colorDot);
      chip.appendChild(label);

      // Weave / Flat toggle button (especially useful for Profile 5 Halftone and other weave modes)
      if (isWeaveMode) {
        let m = interleavedSettings.toolWeaveModes[item.toolId];
        if (m === true || m === undefined) m = 'weave';
        else if (m === false) m = 'flat';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'tool-weave-toggle';
        if (m === 'weave') {
          toggleBtn.style.cssText = 'margin-left:4px;padding:1px 6px;font-size:10px;font-weight:600;border-radius:3px;cursor:pointer;border:1px solid #7c3aed;background:rgba(124,58,237,0.22);color:#c084fc;';
          toggleBtn.textContent = '常時編み';
          toggleBtn.title = '現在: 常時編み。クリックで露出比例(PWM)に切替';
        } else if (m === 'pwm') {
          toggleBtn.style.cssText = 'margin-left:4px;padding:1px 6px;font-size:10px;font-weight:600;border-radius:3px;cursor:pointer;border:1px solid #0284c7;background:rgba(2,132,199,0.22);color:#38bdf8;';
          toggleBtn.textContent = '露出比例';
          toggleBtn.title = '現在: 露出比例PWM。クリックで完全フラットに切替';
        } else {
          toggleBtn.style.cssText = 'margin-left:4px;padding:1px 6px;font-size:10px;font-weight:600;border-radius:3px;cursor:pointer;border:1px solid #777;background:rgba(255,255,255,0.08);color:#aaa;';
          toggleBtn.textContent = 'フラット';
          toggleBtn.title = '現在: 完全フラット。クリックで常時編みに切替';
        }

        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          let nextM = 'weave';
          if (m === 'weave') nextM = 'pwm';
          else if (m === 'pwm') nextM = 'flat';
          else nextM = 'weave';
          interleavedSettings.toolWeaveModes[item.toolId] = nextM;
          renderPaletteUI();
          renderInterleavedUI();
          updatePreview();
          _autoSaveSettings();
        });
        chip.appendChild(toggleBtn);
      }

      interleavedToolList.appendChild(chip);
    });
  }

  // Layer slice info
  const thickness = interleavedSettings.layerThickness || 0.20;
  const toolIds = palette.map(p => p.toolId);

  if (interleavedInfoText) {
    const minZ = currentBounds ? currentBounds.min.z : 0;
    const maxZ = currentBounds ? currentBounds.max.z : 20;
    const { totalLayers } = generateInterleavedTable(minZ, maxZ, thickness, toolIds, palette);
    const isLouver = (interleavedSettings.profileMode === 1);
    const isWeave = (interleavedSettings.profileMode === 2);
    const isZigzag = (interleavedSettings.profileMode === 3);
    const isBlock = (interleavedSettings.profileMode === 4);
    const isHalftone = (interleavedSettings.profileMode === 5);
    const isGradient = (interleavedSettings.shadingMode === 1);
    const profileStr = isHalftone ? (t('color.profileHalftone') || 'ハーフトーン編み') : (isBlock ? (t('color.profileBlock') || '矩形ブロック編み重ね') : (isZigzag ? (t('color.profileZigzag') || '三角波編み重ね') : (isWeave ? (t('color.profileWeave') || '正弦波編み重ね') : (isLouver ? t('color.profileLouver') : t('color.profileStep')))));
    const shadingStr = isGradient ? t('color.shadingGradient') : t('color.shadingSharp');
    interleavedInfoText.textContent = `• ピッチ: ${thickness.toFixed(2)}mm (${totalLayers}層) • 断面: ${profileStr} • 階調: ${shadingStr}`;
  }

  // Pass parameters to settings for preview and export
  settings.interleavedThickness   = thickness;
  settings.interleavedSublayerStaircase = !!interleavedSettings.sublayerStaircase;
  settings.interleavedSublayerTopTool = interleavedSettings.sublayerTopTool ?? null;
  settings.interleavedConvex      = interleavedSettings.convexAmp;
  settings.interleavedConcave     = interleavedSettings.concaveAmp;
  settings.interleavedEnableBaseDisplacement = !!interleavedSettings.enableBaseDisplacement;
  settings.interleavedProfileMode = interleavedSettings.profileMode;
  settings.interleavedWeavePitch  = interleavedSettings.weavePitch ?? 1.50;
  settings.interleavedWeaveAmp    = interleavedSettings.weaveAmp ?? 0.60;
  {
    const sx = currentBounds ? (currentBounds.max.x - currentBounds.min.x) : 40;
    const sy = currentBounds ? (currentBounds.max.y - currentBounds.min.y) : 40;
    const rAvg = Math.max(1.0, (sx + sy) * 0.25);
    const pitch = Math.max(0.2, settings.interleavedWeavePitch);
    settings.interleavedWaveCount = Math.max(6, Math.round((2.0 * Math.PI * rAvg) / pitch));
  }
  settings.interleavedShadingMode = interleavedSettings.shadingMode;
  settings.interleavedGamma       = interleavedSettings.gamma ?? 1.0;
  settings.interleavedInvertTools = !!interleavedSettings.invertTools;
  settings.interleavedExclusionMode = interleavedSettings.exclusionMode ?? 0;
  settings.interleavedToolIds     = toolIds;
  settings.interleavedToolWeaveModes = interleavedSettings.toolWeaveModes;

  let weaveMask = 0;
  palette.forEach((item, idx) => {
    const modeVal = interleavedSettings.toolWeaveModes ? interleavedSettings.toolWeaveModes[item.toolId] : undefined;
    const isW = (modeVal !== false && modeVal !== 'flat');
    if (isW) weaveMask |= (1 << idx);
  });
  settings.interleavedToolWeaveMask = weaveMask;
  settings.interleavedFlatAmpScale  = interleavedSettings.flatAmpScale ?? 1.0;
  settings.interleavedWeaveSolidFill = !!interleavedSettings.weaveSolidFill;

  settings.colorSubMode           = currentColorSubMode;
  settings.shadingSource          = interleavedSettings.shadingSource ?? 'texture';
  settings.curvatureScale         = interleavedSettings.curvatureScale ?? 1.0;
  settings.curvatureBias          = interleavedSettings.curvatureBias ?? 0.50;
  settings.curvatureSmooth        = interleavedSettings.curvatureSmooth ?? 2;
  settings.curvatureInvert        = !!interleavedSettings.curvatureInvert;
  settings.filamentAngle          = interleavedSettings.filamentAngle ?? 0;
  settings.filamentSharpness      = interleavedSettings.filamentSharpness ?? 0.30;
  settings.filamentTwist          = interleavedSettings.filamentTwist ?? 0.0;
  if (currentCurvatureResult && interleavedSettings.shadingSource === 'curvature') {
    settings.curvatureLuminance   = currentCurvatureResult.uniqueLuminance;
  } else {
    settings.curvatureLuminance   = null;
  }

  if (interleavedExclusionModeSelect) {
    interleavedExclusionModeSelect.value = String(interleavedSettings.exclusionMode ?? 0);
  }

  if (interleavedProfileModeSelect) {
    interleavedProfileModeSelect.value = String(interleavedSettings.profileMode ?? 0);
  }

  // Sublayer staircase UI visibility, slicer layer height guide, top tool display, and <=0.04mm warning
  {
    const isWeaveTubeProfile = (interleavedSettings.profileMode === 2 || interleavedSettings.profileMode === 3 || interleavedSettings.profileMode === 4 || interleavedSettings.profileMode === 5);
    const sublayerAllowed = !isWeaveTubeProfile;
    const sublayerOn = sublayerAllowed && !!interleavedSettings.sublayerStaircase;
    if (interleavedSublayerStaircaseRow) {
      interleavedSublayerStaircaseRow.classList.toggle('hidden', !sublayerAllowed);
    }
    if (interleavedSublayerStaircaseChk) {
      interleavedSublayerStaircaseChk.checked = !!interleavedSettings.sublayerStaircase;
    }
    if (interleavedSublayerInfoBox) {
      interleavedSublayerInfoBox.classList.toggle('hidden', !sublayerOn);
      if (sublayerOn) {
        const colorCount = Math.max(1, toolIds.length);
        const subPitch = thickness / colorCount;
        const subPitchStr = (Math.abs(subPitch * 100 - Math.round(subPitch * 100)) < 1e-4)
          ? subPitch.toFixed(2)
          : subPitch.toFixed(3);
        if (interleavedSublayerSlicerVal) {
          interleavedSublayerSlicerVal.textContent = `${subPitchStr} mm`;
        }
        const uniqueToolIds = [...new Set(toolIds)];
        if (interleavedSettings.sublayerTopTool == null || !uniqueToolIds.includes(interleavedSettings.sublayerTopTool)) {
          interleavedSettings.sublayerTopTool = uniqueToolIds[0] ?? 1;
        }
        const topToolId = interleavedSettings.sublayerTopTool;
        settings.interleavedSublayerTopTool = topToolId;
        const topEntry = palette.find(p => p.toolId === topToolId);
        const topHex = topEntry ? (topEntry.hex || `rgb(${(topEntry.color || [128,128,128]).join(',')})`) : '#888888';
        if (interleavedSublayerTopSwatch) {
          interleavedSublayerTopSwatch.style.background = topHex;
        }
        if (interleavedSublayerTopToolSel) {
          const desiredKeys = uniqueToolIds.join(',');
          if (interleavedSublayerTopToolSel.dataset.toolKeys !== desiredKeys) {
            interleavedSublayerTopToolSel.innerHTML = '';
            uniqueToolIds.forEach((tid) => {
              const opt = document.createElement('option');
              opt.value = String(tid);
              opt.textContent = `Tool ${tid}`;
              interleavedSublayerTopToolSel.appendChild(opt);
            });
            interleavedSublayerTopToolSel.dataset.toolKeys = desiredKeys;
          }
          interleavedSublayerTopToolSel.value = String(topToolId);
        }
        if (interleavedSublayerWarn) {
          const isTooThin = (subPitch <= 0.04 + 1e-6);
          interleavedSublayerWarn.classList.toggle('hidden', !isTooThin);
          if (isTooThin) {
            const minShapePitch = Math.floor((0.04 * colorCount) / 0.02 + 1 + 1e-6) * 0.02;
            const warnTemplate = t('color.sublayerLimitWarn', { sub: subPitchStr, min: minShapePitch.toFixed(2) });
            interleavedSublayerWarn.textContent = (warnTemplate && warnTemplate !== 'color.sublayerLimitWarn')
              ? warnTemplate
              : `⚠ 色ピッチが ${subPitchStr}mm（0.04mm以下・プリンタ限界）になります。造形ピッチを ${minShapePitch.toFixed(2)}mm 以上にしてください。`;
          }
        }
      }
    }
  }

  if (interleavedWeaveContainer) {
    const isWeaveMode = (interleavedSettings.profileMode === 2 || interleavedSettings.profileMode === 3 || interleavedSettings.profileMode === 4 || interleavedSettings.profileMode === 5 || interleavedSettings.profileMode === 6);
    interleavedWeaveContainer.classList.toggle('hidden', !isWeaveMode);
    const nDia = interleavedSettings.nozzleDiameter || 0.40;
    const standardPresets = ['0.1', '0.2', '0.25', '0.4', '0.6', '0.8', '1.0', '1.2', '2.0'];
    const diaStr = String(nDia);
    const isPreset = standardPresets.includes(diaStr);
    if (interleavedNozzlePresetSelect) {
      interleavedNozzlePresetSelect.value = isPreset ? diaStr : 'custom';
    }
    if (interleavedNozzleCustomInput) {
      interleavedNozzleCustomInput.style.display = isPreset ? 'none' : 'inline-block';
      interleavedNozzleCustomInput.value = nDia.toFixed(2);
    }
    const recPitch = nDia * 4.0;
    const recAmp = nDia * 1.50; // 0.4mm nozzle -> 0.60mm amplitude for distinct bead formation
    if (weavePitchRecBadge) weavePitchRecBadge.textContent = t('color.weaveRecBadge', { val: recPitch.toFixed(2) }) || `Rec: ${recPitch.toFixed(2)}mm`;
    if (weaveAmpRecBadge) weaveAmpRecBadge.textContent = t('color.weaveRecBadge', { val: recAmp.toFixed(2) }) || `Rec: ${recAmp.toFixed(2)}mm`;
    if (weaveAmpWarning) {
      const isOver = ((interleavedSettings.weaveAmp ?? 0.60) > nDia * 3.0 + 1e-4);
      weaveAmpWarning.classList.toggle('hidden', !isOver);
    }

    if (weaveToolModesContainer) {
      weaveToolModesContainer.innerHTML = '';
      if (!interleavedSettings.toolWeaveModes) interleavedSettings.toolWeaveModes = {};
      palette.forEach((item) => {
        let m = interleavedSettings.toolWeaveModes[item.toolId];
        if (m === true || m === undefined) m = 'weave';
        else if (m === false) m = 'flat';

        const btn = document.createElement('button');
        btn.type = 'button';
        const clsName = (m === 'flat') ? 'is-flat' : (m === 'pwm' ? 'is-pwm' : 'is-weave');
        btn.className = `weave-box-tool-toggle ${clsName}`;

        const dot = document.createElement('span');
        dot.style.cssText = `width:10px;height:10px;border-radius:2px;background:${item.hex};display:inline-block;border:1px solid rgba(0,0,0,0.4);flex-shrink:0;`;

        const txt = document.createElement('span');
        let labelText = '常時編み';
        let titleText = '現在: 常時編み（露出100%でも必ず波打つ）。クリックで露出比例(PWM)に切替';
        if (m === 'pwm') {
          labelText = '露出比例';
          titleText = '現在: 露出比例PWM（露出100%はフラット・中間露出で編み）。クリックで完全フラットに切替';
        } else if (m === 'flat') {
          labelText = 'フラット';
          titleText = '現在: 完全フラット（波打たず直線）。クリックで常時編みに切替';
        }
        txt.textContent = `Tool ${item.toolId}: ` + labelText;

        btn.appendChild(dot);
        btn.appendChild(txt);
        btn.title = `Tool ${item.toolId}: ` + titleText;

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          let nextM = 'weave';
          if (m === 'weave') nextM = 'pwm';
          else if (m === 'pwm') nextM = 'flat';
          else nextM = 'weave';
          interleavedSettings.toolWeaveModes[item.toolId] = nextM;
          renderPaletteUI();
          renderInterleavedUI();
          updatePreview();
          _autoSaveSettings();
        });
        weaveToolModesContainer.appendChild(btn);
      });
    }

    if (interleavedFlatScaleRow) {
      const isHalftone = (interleavedSettings.profileMode === 5);
      interleavedFlatScaleRow.classList.toggle('hidden', !isHalftone);
      if (interleavedFlatScaleSlider) {
        interleavedFlatScaleSlider.value = (interleavedSettings.flatAmpScale ?? 1.0).toFixed(2);
      }
      if (interleavedFlatScaleVal) {
        interleavedFlatScaleVal.textContent = (interleavedSettings.flatAmpScale ?? 1.0).toFixed(2);
      }
    }
  }

  if (shadingSourceSelect) {
    shadingSourceSelect.value = interleavedSettings.shadingSource ?? 'texture';
  }

  if (curvatureOptionsContainer) {
    curvatureOptionsContainer.classList.toggle('hidden', interleavedSettings.shadingSource !== 'curvature');
  }

  if (paletteCustomColorHint) {
    const isNonTextureSource = (interleavedSettings.shadingSource === 'filament' || interleavedSettings.shadingSource === 'curvature');
    paletteCustomColorHint.classList.toggle('hidden', !isNonTextureSource);
  }

  if (filamentOptionsContainer) {
    filamentOptionsContainer.classList.toggle('hidden', interleavedSettings.shadingSource !== 'filament');
    const ang = interleavedSettings.filamentAngle ?? 0;
    const shp = interleavedSettings.filamentSharpness ?? 0.30;
    const tw  = interleavedSettings.filamentTwist ?? 0.0;
    if (filamentAngleSlider) filamentAngleSlider.value = String(Math.round(ang));
    if (filamentAngleInput) filamentAngleInput.value = String(Math.round(ang));
    if (filamentSharpnessSlider) filamentSharpnessSlider.value = shp.toFixed(2);
    if (filamentSharpnessVal) filamentSharpnessVal.textContent = shp.toFixed(2);
    if (filamentTwistSlider) filamentTwistSlider.value = tw.toFixed(1);
    if (filamentTwistVal) filamentTwistVal.textContent = tw.toFixed(1);
  }

  if (interleavedGammaRow) {
    interleavedGammaRow.style.display = (interleavedSettings.shadingMode === 1) ? 'flex' : 'none';
  }

  if (interleavedInvertToolsChk) {
    interleavedInvertToolsChk.checked = !!interleavedSettings.invertTools;
  }

  if (interleavedEnableBaseDispChk) {
    interleavedEnableBaseDispChk.checked = !!interleavedSettings.enableBaseDisplacement;
  }

  // Make sure shared palette UI is rendered
  renderPaletteUI();
}

function switchColorSubMode(subMode, triggerUpdate = true) {
  currentColorSubMode = (subMode === 1) ? 1 : 0;
  settings.colorSubMode = currentColorSubMode;
  if (tabColorQuantize && tabColorLayerBlend) {
    tabColorQuantize.classList.toggle('active', currentColorSubMode === 0);
    tabColorLayerBlend.classList.toggle('active', currentColorSubMode === 1);
  }
  if (quantizeControlsContainer) {
    quantizeControlsContainer.classList.toggle('hidden', currentColorSubMode !== 0);
  }
  if (layerblendControlsContainer) {
    layerblendControlsContainer.classList.toggle('hidden', currentColorSubMode !== 1);
  }
  if (currentColorSubMode === 1) {
    renderInterleavedUI();
  }
  if (triggerUpdate) {
    updatePreview();
  }
}

function triggerCurvatureUpdate() {
  if (interleavedSettings.shadingSource !== 'curvature') return;
  const mesh = getCurrentMesh();
  const geom = mesh?.geometry;
  if (!geom) return;

  try {
    currentCurvatureResult = computeMeshCurvatureShading(geom, {
      radius: interleavedSettings.curvatureRadius ?? 3.5,
      scale: interleavedSettings.curvatureScale,
      bias: interleavedSettings.curvatureBias,
      smoothSteps: interleavedSettings.curvatureSmooth,
      invert: interleavedSettings.curvatureInvert,
    });
    if (currentCurvatureResult) {
      settings.curvatureLuminance = currentCurvatureResult.uniqueLuminance;
      if (geom.attributes && currentCurvatureResult.vertexLuminance) {
        geom.setAttribute('curvatureAttr', new THREE.BufferAttribute(currentCurvatureResult.vertexLuminance, 1));
        geom.attributes.curvatureAttr.needsUpdate = true;
      }
    }
  } catch (err) {
    console.warn('[Curvature] Failed to compute mesh curvature shading:', err);
  }
}

function initInterleavedEvents() {
  if (tabColorQuantize && tabColorLayerBlend) {
    tabColorQuantize.addEventListener('click', () => switchColorSubMode(0));
    tabColorLayerBlend.addEventListener('click', () => switchColorSubMode(1));
  }

  if (interleavedLayerThicknessSlider) {
    interleavedLayerThicknessSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value) || 0.20;
      interleavedSettings.layerThickness = v;
      if (interleavedLayerThicknessVal) interleavedLayerThicknessVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedConvexAmpSlider) {
    interleavedConvexAmpSlider.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = isNaN(parsed) ? 0.30 : parsed;
      interleavedSettings.convexAmp = v;
      if (interleavedConvexAmpVal) interleavedConvexAmpVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedConcaveAmpSlider) {
    interleavedConcaveAmpSlider.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = isNaN(parsed) ? 0.00 : parsed;
      interleavedSettings.concaveAmp = v;
      if (interleavedConcaveAmpVal) interleavedConcaveAmpVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedEnableBaseDispChk) {
    interleavedEnableBaseDispChk.addEventListener('change', (e) => {
      interleavedSettings.enableBaseDisplacement = !!e.target.checked;
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedSublayerStaircaseChk) {
    interleavedSublayerStaircaseChk.addEventListener('change', (e) => {
      interleavedSettings.sublayerStaircase = !!e.target.checked;
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedSublayerTopToolSel) {
    interleavedSublayerTopToolSel.addEventListener('change', (e) => {
      const parsed = parseInt(e.target.value, 10);
      if (!isNaN(parsed)) {
        interleavedSettings.sublayerTopTool = parsed;
        renderInterleavedUI();
      }
    });
  }

  if (interleavedProfileModeSelect) {
    interleavedProfileModeSelect.addEventListener('change', (e) => {
      const parsed = parseInt(e.target.value, 10);
      interleavedSettings.profileMode = isNaN(parsed) ? 0 : parsed;
      renderPaletteUI();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedShadingModeSelect) {
    interleavedShadingModeSelect.addEventListener('change', (e) => {
      const parsed = parseInt(e.target.value, 10);
      interleavedSettings.shadingMode = isNaN(parsed) ? 0 : parsed;
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedNozzlePresetSelect) {
    interleavedNozzlePresetSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'custom') {
        if (interleavedNozzleCustomInput) {
          interleavedNozzleCustomInput.style.display = 'inline-block';
          interleavedNozzleCustomInput.focus();
        }
      } else {
        if (interleavedNozzleCustomInput) interleavedNozzleCustomInput.style.display = 'none';
        const dia = parseFloat(val) || 0.40;
        interleavedSettings.nozzleDiameter = dia;
        // Auto-update to recommended pitch & amplitude on preset change
        const recPitch = Math.round(dia * 4.0 * 20) / 20; // 0.05 step
        const recAmp = Math.round(dia * 1.50 * 20) / 20;  // 0.05 step (matches weaveAmpRecBadge)
        interleavedSettings.weavePitch = recPitch;
        interleavedSettings.weaveAmp = recAmp;
        if (interleavedWeavePitchSlider) interleavedWeavePitchSlider.value = recPitch;
        if (interleavedWeavePitchVal) interleavedWeavePitchVal.textContent = recPitch.toFixed(2);
        if (interleavedWeaveAmpSlider) interleavedWeaveAmpSlider.value = recAmp;
        if (interleavedWeaveAmpVal) interleavedWeaveAmpVal.textContent = recAmp.toFixed(2);
        renderInterleavedUI();
        updatePreview();
      }
    });
  }

  if (interleavedNozzleCustomInput) {
    interleavedNozzleCustomInput.addEventListener('input', (e) => {
      const dia = parseFloat(e.target.value);
      if (!isNaN(dia) && dia > 0.02) {
        interleavedSettings.nozzleDiameter = dia;
        renderInterleavedUI();
        updatePreview();
      }
    });
  }

  if (weavePitchRecBadge) {
    weavePitchRecBadge.addEventListener('click', () => {
      const dia = interleavedSettings.nozzleDiameter || 0.40;
      const recPitch = Math.round(dia * 4.0 * 20) / 20;
      interleavedSettings.weavePitch = recPitch;
      if (interleavedWeavePitchSlider) interleavedWeavePitchSlider.value = recPitch;
      if (interleavedWeavePitchVal) interleavedWeavePitchVal.textContent = recPitch.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (weaveAmpRecBadge) {
    weaveAmpRecBadge.addEventListener('click', () => {
      const dia = interleavedSettings.nozzleDiameter || 0.40;
      const recAmp = Math.round(dia * 1.50 * 20) / 20;
      interleavedSettings.weaveAmp = recAmp;
      if (interleavedWeaveAmpSlider) interleavedWeaveAmpSlider.value = recAmp;
      if (interleavedWeaveAmpVal) interleavedWeaveAmpVal.textContent = recAmp.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedWeavePitchSlider) {
    interleavedWeavePitchSlider.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = isNaN(parsed) ? 1.60 : parsed;
      interleavedSettings.weavePitch = v;
      if (interleavedWeavePitchVal) interleavedWeavePitchVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedWeaveAmpSlider) {
    interleavedWeaveAmpSlider.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = isNaN(parsed) ? 0.20 : parsed;
      interleavedSettings.weaveAmp = v;
      if (interleavedWeaveAmpVal) interleavedWeaveAmpVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedFlatScaleSlider) {
    interleavedFlatScaleSlider.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = isNaN(parsed) ? 1.0 : parsed;
      interleavedSettings.flatAmpScale = v;
      if (interleavedFlatScaleVal) interleavedFlatScaleVal.textContent = v.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (flatScaleReset) {
    flatScaleReset.addEventListener('click', () => {
      interleavedSettings.flatAmpScale = 1.0;
      if (interleavedFlatScaleSlider) interleavedFlatScaleSlider.value = '1.0';
      if (interleavedFlatScaleVal) interleavedFlatScaleVal.textContent = '1.00';
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedWeaveSolidToggle) {
    interleavedWeaveSolidToggle.addEventListener('change', (e) => {
      interleavedSettings.weaveSolidFill = !!e.target.checked;
      renderInterleavedUI();
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
  }

  if (shadingSourceSelect) {
    shadingSourceSelect.addEventListener('change', (e) => {
      interleavedSettings.shadingSource = e.target.value;
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (curvatureRadiusSlider) {
    curvatureRadiusSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value) || 3.5;
      interleavedSettings.curvatureRadius = v;
      if (curvatureRadiusVal) curvatureRadiusVal.textContent = v.toFixed(1);
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (curvatureScaleSlider) {
    curvatureScaleSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value) || 1.0;
      interleavedSettings.curvatureScale = v;
      if (curvatureScaleVal) curvatureScaleVal.textContent = v.toFixed(1);
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (curvatureBiasSlider) {
    curvatureBiasSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value) || 0.5;
      interleavedSettings.curvatureBias = v;
      if (curvatureBiasVal) curvatureBiasVal.textContent = v.toFixed(2);
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (curvatureSmoothSlider) {
    curvatureSmoothSlider.addEventListener('input', (e) => {
      const v = parseInt(e.target.value, 10) || 0;
      interleavedSettings.curvatureSmooth = v;
      if (curvatureSmoothVal) curvatureSmoothVal.textContent = String(v);
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (curvatureInvertChk) {
    curvatureInvertChk.addEventListener('change', (e) => {
      interleavedSettings.curvatureInvert = !!e.target.checked;
      triggerCurvatureUpdate();
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (filamentAngleSlider) {
    filamentAngleSlider.addEventListener('input', (e) => {
      const v = Math.max(0, Math.min(360, parseFloat(e.target.value) || 0));
      interleavedSettings.filamentAngle = v;
      if (filamentAngleInput) filamentAngleInput.value = String(Math.round(v));
      settings.filamentAngle = v;
      updatePreview();
    });
    filamentAngleSlider.addEventListener('change', () => {
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
  }

  if (filamentAngleInput) {
    filamentAngleInput.addEventListener('input', (e) => {
      const parsed = parseFloat(e.target.value);
      if (!Number.isFinite(parsed)) return;
      const v = Math.max(0, Math.min(360, parsed));
      interleavedSettings.filamentAngle = v;
      if (filamentAngleSlider) filamentAngleSlider.value = String(Math.round(v));
      settings.filamentAngle = v;
      updatePreview();
    });
    filamentAngleInput.addEventListener('change', (e) => {
      const parsed = parseFloat(e.target.value);
      const v = Number.isFinite(parsed) ? Math.max(0, Math.min(360, parsed)) : 0;
      interleavedSettings.filamentAngle = v;
      filamentAngleInput.value = String(Math.round(v));
      if (filamentAngleSlider) filamentAngleSlider.value = String(Math.round(v));
      settings.filamentAngle = v;
      updatePreview();
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
  }

  if (filamentSharpnessSlider) {
    filamentSharpnessSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      const val = Number.isFinite(v) ? v : 0.30;
      interleavedSettings.filamentSharpness = val;
      if (filamentSharpnessVal) filamentSharpnessVal.textContent = val.toFixed(2);
      settings.filamentSharpness = val;
      updatePreview();
    });
    filamentSharpnessSlider.addEventListener('change', () => {
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
  }

  if (filamentTwistSlider) {
    filamentTwistSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value) || 0.0;
      interleavedSettings.filamentTwist = v;
      if (filamentTwistVal) filamentTwistVal.textContent = v.toFixed(1);
      settings.filamentTwist = v;
      updatePreview();
    });
    filamentTwistSlider.addEventListener('change', () => {
      _autoSaveSettings();
      _scheduleUndoCapture();
    });
  }

  if (interleavedGammaSlider) {
    interleavedGammaSlider.addEventListener('input', (e) => {
      const g = parseFloat(e.target.value) || 1.0;
      interleavedSettings.gamma = g;
      if (interleavedGammaVal) interleavedGammaVal.textContent = g.toFixed(2);
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedInvertToolsChk) {
    interleavedInvertToolsChk.addEventListener('change', () => {
      interleavedSettings.invertTools = !!interleavedInvertToolsChk.checked;
      renderInterleavedUI();
      updatePreview();
    });
  }

  if (interleavedExclusionModeSelect) {
    interleavedExclusionModeSelect.addEventListener('change', (e) => {
      const parsed = parseInt(e.target.value, 10);
      interleavedSettings.exclusionMode = isNaN(parsed) ? 0 : parsed;
      renderInterleavedUI();
      updatePreview();
    });
  }
}

// ── Welcome popup: open / dismiss ─────────────────────────────────────────────
function openWelcome({ allowDismissPersist }) {
  if (!welcomeOverlay) return;
  if (welcomeDontShow) welcomeDontShow.checked = false;
  welcomeOverlay.classList.remove('hidden');
  trapFocus(welcomeOverlay);

  const close = () => {
    if (allowDismissPersist && welcomeDontShow?.checked) {
      try { localStorage.setItem(WELCOME_STORAGE_KEY, WELCOME_LAST_UPDATED); } catch { /* quota / private mode */ }
    }
    welcomeOverlay.classList.add('hidden');
  };
  if (welcomeClose) welcomeClose.onclick   = close;
  if (welcomeGotIt) welcomeGotIt.onclick   = close;
  welcomeOverlay.onclick = (e) => { if (e.target === welcomeOverlay) close(); };
}

function showWelcomeIfNeeded() {
  // Disabled: do not show welcome popup
  return;
}

// ── Accessibility: Modal focus trap ───────────────────────────────────────────
function trapFocus(overlay) {
  const focusable = overlay.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  );
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  first.focus();

  function handler(e) {
    if (e.key === 'Escape') {
      overlay.classList.add('hidden');
      overlay.removeEventListener('keydown', handler);
      return;
    }
    if (e.key !== 'Tab') return;
    if (e.shiftKey) {
      if (document.activeElement === first) { e.preventDefault(); last.focus(); }
    } else {
      if (document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  overlay.addEventListener('keydown', handler);
}

// ── Event wiring ──────────────────────────────────────────────────────────────

function wireEvents() {
  // ── Preset Model buttons (Standard mode) ──
  document.querySelectorAll('#standard-preset-btns .model-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const presetKey = btn.dataset.preset;
      if (presetKey) {
        Promise.resolve(loadPresetModel(presetKey)).then(() => {
          _scheduleUndoCapture();
          if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
        });
      }
    });
  });

  // ── Secret mode trigger (Auto-fit mode) ──
  if (secretModeTrigger) {
    secretModeTrigger.addEventListener('click', () => {
      toggleSecretMode();
      _scheduleUndoCapture();
      if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
    });
  }
  if (modelPresetsTitle) {
    modelPresetsTitle.addEventListener('dblclick', () => {
      toggleSecretMode();
      _scheduleUndoCapture();
      if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
    });
  }

  // ── Model mode switcher tabs ──
  if (modelModeTabs) {
    modelModeTabs.querySelectorAll('.model-mode-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        switchModelMode(tab.dataset.mode);
        _scheduleUndoCapture();
        if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
      });
    });
  }

  // ── Auto-fit Shape buttons ──
  document.querySelectorAll('.autofit-shape-btns .model-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const shape = btn.dataset.autofitShape;
      if (shape) {
        autoFitShape = shape;
        updateModelModeUI();
        loadAutoFitModel();
        _scheduleUndoCapture();
        if (typeof _autoSaveSettings === 'function') _autoSaveSettings();
      }
    });
  });

  // ── Auto-fit Parameter inputs ──
  if (autofitHeightInput) {
    autofitHeightInput.addEventListener('input', () => {
      const val = parseFloat(autofitHeightInput.value);
      if (!isNaN(val) && val > 0) {
        autoFitHeight = val;
        loadAutoFitModel();
      }
    });
  }
  if (autofitRepeatInput) {
    autofitRepeatInput.addEventListener('input', () => {
      const val = parseInt(autofitRepeatInput.value, 10);
      if (!isNaN(val) && val >= 1) {
        autoFitRepeat = val;
        loadAutoFitModel();
      }
    });
  }
  if (autofitNgonInput) {
    autofitNgonInput.addEventListener('input', () => {
      const val = parseInt(autofitNgonInput.value, 10);
      if (!isNaN(val) && val >= 3) {
        autoFitNgon = val;
        loadAutoFitModel();
      }
    });
  }

  // URL parameter check for auto-fit secret mode
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('mode') === 'auto' || urlParams.get('mode') === 'autofit' || urlParams.get('dev') === '1') {
    unlockAutoFitMode();
    switchModelMode('autofit');
  }

  // ── Model loading ──
  stlFileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    handleModelFile(file);
  });

  // Drag & drop on the viewport section
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const files = [...e.dataTransfer.files];
    const bmFile = files.find(f => /\.bumpmesh$/i.test(f.name));
    if (bmFile) { importProject(bmFile).catch(err => alert(t('alerts.importFailed', { msg: err.message }))); return; }
    const file = files.find(f => /\.(stl|obj|3mf|step|stp|zip)$/i.test(f.name));
    const imgFile = files.find(f => /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name));
    if (file) {
      await handleModelFile(file);
    }
    if (imgFile) {
      try {
        const entry = await loadCustomTexture(imgFile);
        entry.isCustom = true;
        if (currentGeometry?.attributes?.uv) {
          settings.mappingMode = MODE_MESH_UV;
          mappingSelect.value = String(MODE_MESH_UV);
          const tileMm = _scaleAnchorMm();
          settings.scaleU  = tileMm; scaleUSlider.value = scaleToPos(tileMm); scaleUVal.value = fmtScaleVal(tileMm);
          settings.scaleV  = tileMm; scaleVSlider.value = scaleToPos(tileMm); scaleVVal.value = fmtScaleVal(tileMm);
          settings.offsetU = 0; offsetUSlider.value = 0; offsetUVal.value = 0;
          settings.offsetV = 0; offsetVSlider.value = 0; offsetVVal.value = 0;
          settings.rotation = 0; rotationSlider.value = 0; rotationVal.value = 0;
          if (colorModeToggle && !colorModeToggle.checked) {
            colorModeToggle.checked = true;
            colorModeToggle.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        _useCustomMap(entry, true);
        gallery.rememberUpload(imgFile, entry.fullCanvas).then((id) => {
          if (id && activeMapEntry === entry) {
            entry.customId = id;
            gallery.markActiveCustom(id);
          }
        });
      } catch (err) {
        console.error('Failed to load dropped texture:', err);
        alert(t('alerts.textureLoadFailed', { name: imgFile.name }));
      }
    }
  });

  // STEP import dialog: preset radios drive the tolerance fields; Import
  // kicks off (re-)tessellation, Cancel/backdrop/× just closes.
  for (const radio of document.querySelectorAll('input[name="step-preset"]')) {
    radio.addEventListener('change', () => _stepUpdateFields());
  }
  stepImportGo.addEventListener('click', () => {
    const file = _stepDialogFile;
    if (!file) { closeStepDialog(); return; }
    const preset = _stepSelectedPreset();
    const settings = preset === 'custom'
      ? { surfaceDeviation: +stepSurfaceDev.value, normalDeviation: +stepNormalDev.value, maxEdge: +stepMaxEdge.value }
      : { preset };
    closeStepDialog();
    handleModelFile(file, settings);
  });
  stepImportCancel.addEventListener('click', closeStepDialog);
  stepDialogClose.addEventListener('click', closeStepDialog);
  stepOverlay.addEventListener('click', (e) => {
    if (e.target === stepOverlay) closeStepDialog();
  });

  // Allow clicking the drop zone to open the file picker (except on canvas)
  dropZone.addEventListener('click', (e) => {
    if (e.target === dropZone) stlFileInput.click();
  });

  // ── Mesh diagnostics: advanced checks ──
  meshDiagRunBtn.addEventListener('click', async () => {
    if (!currentGeometry || !triangleAdjacency) return;
    const myToken = diagToken;
    meshDiagRunBtn.disabled = true;
    meshDiagSpinner.classList.remove('hidden');
    meshDiagAdvanced.classList.add('hidden');

    try {
      const token = { get() { return diagToken; } };
      const results = await runExpensiveDiagnostics(currentGeometry, token);

      if (diagToken !== myToken) return; // model changed, discard

      if (!results) return; // aborted

      lastAdvancedDiag = results;
      renderAdvancedDiag(results);
      meshDiagAdvanced.classList.remove('hidden');
    } catch (err) {
      console.error('Advanced diagnostics failed:', err);
    } finally {
      if (diagToken === myToken) {
        meshDiagSpinner.classList.add('hidden');
        meshDiagRunBtn.disabled = false;
      }
    }
  });

  // ── Custom texture upload ──
  textureInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const entry = await loadCustomTexture(file);
      entry.isCustom = true;
      _useCustomMap(entry, true);
      gallery.rememberUpload(file, entry.fullCanvas).then((id) => {
        if (id && activeMapEntry === entry) {
          entry.customId = id;
          gallery.markActiveCustom(id);
        }
      });
    } catch (err) {
      console.error('Failed to load texture:', err);
      alert(t('alerts.textureLoadFailed', { name: file.name }));
    }
    // Reset the file input so re-uploading the same filename still triggers 'change'.
    textureInput.value = '';
  });

  // ── Settings ──
  mappingSelect.addEventListener('change', () => {
    const prevMode = settings.mappingMode;
    settings.mappingMode = parseInt(mappingSelect.value, 10);
    capAngleRow.style.display = settings.mappingMode === 3 ? '' : 'none';
    updateCylinderUIVisibility();
    if (settings.mappingMode === MODE_SURFACE_NORMAL && prevMode !== MODE_SURFACE_NORMAL) _faceStampSurface(prevMode);
    if (stampPlaceActive && !isStampActive(settings)) toggleStampPlace(false);
    updateStampUIVisibility();
    // The wrap circumference is mode-specific (cylinder vs sphere equator),
    // so entering a wrap mode with snapping on re-snaps the U scale.
    if (settings.snapSeamlessWrap && _isSeamlessWrapMode()) {
      _applyScaleU(settings.scaleU);
    }
    updatePreview();
  });

  stampModeBtn?.addEventListener('click', () => _setStampMode(!settings.stampOnce));
  stampPlaceBtn?.addEventListener('click', () => toggleStampPlace(!stampPlaceActive));

  cylinderSnapToggle.addEventListener('change', () => {
    settings.snapSeamlessWrap = cylinderSnapToggle.checked;
    if (settings.snapSeamlessWrap && _isSeamlessWrapMode()) {
      // Snap immediately so the user sees the seam fix without dragging first.
      _applyScaleU(settings.scaleU);
    }
  });

  cylinderAutofitBtn.addEventListener('click', () => {
    if (autoFitCylinderAxis()) {
      _scheduleCylinderPanelRedraw();
      updatePreview();
      requestRender();
      _autoSaveSettings();
    }
  });

  cylinderPanelMinimize.addEventListener('click', () => {
    settings.cylinderPanelMinimized = !settings.cylinderPanelMinimized;
    cylinderPanel.classList.toggle('minimized', settings.cylinderPanelMinimized);
    if (!settings.cylinderPanelMinimized) _scheduleCylinderPanelRedraw();
    _autoSaveSettings();
  });

  cylinderResetBtn.addEventListener('click', () => {
    settings.cylinderCenterX = null;
    settings.cylinderCenterY = null;
    settings.cylinderRadius  = null;
    // Also undo any panning so the silhouette returns to its default framing.
    if (_cylSilhouetteAnchor && _cylPanelTransform) {
      _cylPanelTransform.cxw = _cylSilhouetteAnchor.cxw;
      _cylPanelTransform.cyw = _cylSilhouetteAnchor.cyw;
    }
    _scheduleCylinderPanelRedraw();
    updatePreview();
    requestRender();
    _autoSaveSettings();
  });

  // Scale U — when lock is on, mirror to V
  const applyScaleU = (v) => _applyScaleU(v);
  scaleUSlider.addEventListener('input', () => applyScaleU(posToScale(parseFloat(scaleUSlider.value))));
  scaleUSlider.addEventListener('dblclick', () => applyScaleU(_defaultTileMm()));
  scaleUVal.addEventListener('change', () => applyScaleU(parseFloat(scaleUVal.value)));
  addFineWheelSupport(scaleUVal, applyScaleU);

  // Scale V — when lock is on, mirror to U
  const applyScaleV = (v) => {
    v = Math.max(SCALE_MM_INPUT_MIN, Math.min(SCALE_MM_INPUT_MAX, v));
    settings.scaleV = v;
    scaleVSlider.value = scaleToPos(v);
    scaleVVal.value = fmtScaleVal(v);
    if (settings.lockScale) { settings.scaleU = v; scaleUSlider.value = scaleToPos(v); scaleUVal.value = fmtScaleVal(v); }
    _reorientNormalStamp();
    clearTimeout(previewDebounce); previewDebounce = setTimeout(updatePreview, 80);
  };
  scaleVSlider.addEventListener('input', () => applyScaleV(posToScale(parseFloat(scaleVSlider.value))));
  scaleVSlider.addEventListener('dblclick', () => applyScaleV(_defaultTileMm()));
  scaleVVal.addEventListener('change', () => applyScaleV(parseFloat(scaleVVal.value)));
  addFineWheelSupport(scaleVVal, applyScaleV);

  // Lock toggle
  lockScaleBtn.addEventListener('click', () => {
    settings.lockScale = !settings.lockScale;
    lockScaleBtn.classList.toggle('active', settings.lockScale);
    lockScaleBtn.setAttribute('aria-pressed', String(settings.lockScale));
    if (settings.lockScale) {
      settings.scaleV = settings.scaleU;
      scaleVSlider.value = scaleToPos(settings.scaleU);
      scaleVVal.value = fmtScaleVal(settings.scaleU);
      updatePreview();
    }
  });

  linkSlider(offsetUSlider,   offsetUVal,   v => { settings.offsetU   = v; return v.toFixed(2); });
  linkSlider(offsetVSlider,   offsetVVal,   v => { settings.offsetV   = v; return v.toFixed(2); });
  linkSlider(rotationSlider,  rotationVal,  v => { settings.rotation  = v; return Math.round(v); });
  linkSlider(amplitudeSlider, amplitudeVal, v => {
    settings.textureHeight = v;
    settings.amplitude = (settings.invertDisplacement ? -1 : 1) * v;
    checkAmplitudeWarning();
    if (currentColorSubMode === 1) {
      renderInterleavedUI();
    }
    return v.toFixed(2);
  });
  amplitudeVal.addEventListener('change', checkAmplitudeWarning);
  invertDisplacementCheckbox.addEventListener('change', () => {
    settings.invertDisplacement = invertDisplacementCheckbox.checked;
    settings.amplitude = (settings.invertDisplacement ? -1 : 1) * settings.textureHeight;
    updatePreview();
  });
  linkSlider(boundaryFalloffSlider, boundaryFalloffVal, v => { settings.boundaryFalloff = v; _falloffDirty = true; return v.toFixed(1); });
  for (const [mode, btn] of Object.entries(falloffCurveButtons)) {
    btn.addEventListener('click', () => setFalloffCurve(mode));
  }
  linkSlider(refineLenSlider, refineLenVal, v => {
    settings.refineLength = v;
    checkResolutionWarning();
    // Diagnostic from a previous Smart click no longer matches the new value.
    // (applySmartResolution sets values without dispatching `input`, so this
    // only fires when the user drags or types — exactly what we want.)
    if (smartResInfo) smartResInfo.classList.add('hidden');
    return v.toFixed(2);
  }, false);
  refineLenVal.addEventListener('change', checkResolutionWarning);
  linkSlider(maxTriSlider, maxTriVal, v => { settings.maxTriangles = v; return formatM(v); }, false);
  linkSlider(bottomAngleLimitSlider, bottomAngleLimitVal, v => { settings.bottomAngleLimit = v; _falloffDirty = true; return v; });
  linkSlider(topAngleLimitSlider,    topAngleLimitVal,    v => {
    settings.topAngleLimit = v;
    if (v > 0) lastNonZeroTopAngle = v;
    if (colorFlatTopToggle) colorFlatTopToggle.checked = (v > 0);
    if (maskingTopAngleToggle) maskingTopAngleToggle.checked = (v > 0);
    _falloffDirty = true;
    return v;
  });
  linkSlider(seamBlendSlider,        seamBlendVal,        v => { settings.mappingBlend     = v; return v.toFixed(2); });
  linkSlider(seamBandWidthSlider,    seamBandWidthVal,    v => { settings.seamBandWidth    = v; return v.toFixed(2); });
  linkSlider(textureSmoothingSlider, textureSmoothingVal, v => { settings.textureSmoothing = v; return v.toFixed(1); });
  if (invertTextureCheckbox) {
    invertTextureCheckbox.checked = settings.invertTexture;
    invertTextureCheckbox.addEventListener('change', () => {
      settings.invertTexture = invertTextureCheckbox.checked;
      updatePreview();
    });
  }
  linkSlider(capAngleSlider,          capAngleVal,          v => { settings.capAngle         = v; return Math.round(v); });
  symmetricDispToggle.addEventListener('change', () => {
    settings.symmetricDisplacement = symmetricDispToggle.checked;
    updatePreview();
  });
  noDownwardZChk.addEventListener('change', () => {
    settings.noDownwardZ = noDownwardZChk.checked;
    updatePreview();
  });
  smoothBottomChk.checked = settings.smoothBottom;
  smoothBottomChk.addEventListener('change', () => {
    settings.smoothBottom = smoothBottomChk.checked;
    // No preview rebuild needed — the snap is a final-export step only.
  });
  harvestFlatChk.checked = settings.harvestFlatFaces;
  harvestTolRow.classList.toggle('disabled', !settings.harvestFlatFaces);
  harvestFlatChk.addEventListener('change', () => {
    settings.harvestFlatFaces = harvestFlatChk.checked;
    harvestTolRow.classList.toggle('disabled', !settings.harvestFlatFaces);
    // No preview rebuild needed — harvesting only affects the final decimation.
  });
  harvestTolInput.value = settings.harvestTol;
  harvestTolInput.addEventListener('input', () => {
    const v = parseFloat(harvestTolInput.value);
    if (Number.isFinite(v) && v >= 0) settings.harvestTol = v;
    // No preview rebuild needed — harvesting only affects the final decimation.
  });
  preserveUntexturedChk.checked = settings.preserveUntextured;
  preserveUntexturedChk.addEventListener('change', () => {
    settings.preserveUntextured = preserveUntexturedChk.checked;
    // Export/bake-time flag only — no preview rebuild needed.
  });

  dispPreviewToggle.addEventListener('change', () => {
    toggleDisplacementPreview(dispPreviewToggle.checked);
  });

  // ── Model Scale Controls ──
  const vpScaleBtn = document.getElementById('vp-scale-btn');
  const vpScalePopover = document.getElementById('vp-scale-popover');
  const vpScaleLockBtn = document.getElementById('vp-scale-lock-btn');
  const vpScaleResetBtn = document.getElementById('vp-scale-reset-btn');
  const vpScaleSliders = {
    x: document.getElementById('vp-scale-slider-x'),
    y: document.getElementById('vp-scale-slider-y'),
    z: document.getElementById('vp-scale-slider-z'),
  };
  const vpScaleVals = {
    x: document.getElementById('vp-scale-val-x'),
    y: document.getElementById('vp-scale-val-y'),
    z: document.getElementById('vp-scale-val-z'),
  };
  const syncVpScaleUI = () => {
    const vals = {
      x: Math.max(1, parseFloat(modelScaleXInput?.value) || 100),
      y: Math.max(1, parseFloat(modelScaleYInput?.value) || 100),
      z: Math.max(1, parseFloat(modelScaleZInput?.value) || 100),
    };
    for (const ax of ['x', 'y', 'z']) {
      if (vpScaleSliders[ax]) vpScaleSliders[ax].value = String(Math.min(300, Math.max(10, Math.round(vals[ax]))));
      if (vpScaleVals[ax]) vpScaleVals[ax].textContent = `${Math.round(vals[ax])}%`;
    }
    if (vpScaleLockBtn) {
      vpScaleLockBtn.classList.toggle('active', _scaleUniform);
      vpScaleLockBtn.textContent = _scaleUniform ? '🔒' : '🔓';
    }
  };
  const applyVpScaleAxis = (axis, newVal) => {
    const clamped = Math.max(1, Math.min(1000, Math.round(newVal)));
    const map = { x: modelScaleXInput, y: modelScaleYInput, z: modelScaleZInput };
    if (map[axis]) map[axis].value = String(clamped);
    onModelScaleInput(axis, false);
    syncVpScaleUI();
  };

  if (vpScaleBtn && vpScalePopover) {
    vpScaleBtn.addEventListener('click', () => {
      const willOpen = vpScalePopover.classList.contains('hidden');
      if (willOpen && rotateActive) toggleRotateMode(false);
      vpScalePopover.classList.toggle('hidden', !willOpen);
      vpScaleBtn.classList.toggle('active', willOpen);
      if (willOpen) syncVpScaleUI();
    });
  }
  if (vpScaleLockBtn) {
    vpScaleLockBtn.addEventListener('click', () => {
      modelScaleLockBtn?.click();
      syncVpScaleUI();
    });
  }
  if (vpScaleResetBtn) {
    vpScaleResetBtn.addEventListener('click', () => {
      modelScaleResetBtn?.click();
      syncVpScaleUI();
    });
  }
  document.querySelectorAll('.vp-scale-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = parseFloat(btn.dataset.scale) || 100;
      modelScaleXInput.value = String(v);
      modelScaleYInput.value = String(v);
      modelScaleZInput.value = String(v);
      onModelScaleInput('x', false);
      syncVpScaleUI();
    });
  });
  document.querySelectorAll('.vp-scale-step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const axis = btn.dataset.axis;
      const delta = parseFloat(btn.dataset.delta) || 0;
      const map = { x: modelScaleXInput, y: modelScaleYInput, z: modelScaleZInput };
      const cur = parseFloat(map[axis]?.value) || 100;
      applyVpScaleAxis(axis, cur + delta);
    });
  });
  for (const ax of ['x', 'y', 'z']) {
    const sl = vpScaleSliders[ax];
    if (!sl) continue;
    sl.addEventListener('input', () => applyVpScaleAxis(ax, parseFloat(sl.value)));
    sl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.shiftKey ? 1 : 5;
      const dir = e.deltaY < 0 ? 1 : -1;
      const map = { x: modelScaleXInput, y: modelScaleYInput, z: modelScaleZInput };
      const cur = parseFloat(map[ax]?.value) || 100;
      applyVpScaleAxis(ax, cur + dir * step);
    }, { passive: false });
  }

  if (modelScaleControls) {
    modelScaleLockBtn.addEventListener('click', () => {
      _scaleUniform = !_scaleUniform;
      modelScaleLockBtn.classList.toggle('active', _scaleUniform);
      modelScaleLockBtn.title = _scaleUniform ? t('ui.uniformScaleOn') : t('ui.uniformScaleOff');
      if (_scaleUniform) {
        const valX = parseFloat(modelScaleXInput.value) || 100;
        modelScaleYInput.value = valX;
        modelScaleZInput.value = valX;
        onModelScaleInput('x', false);
      }
      syncVpScaleUI();
    });

    modelScaleResetBtn.addEventListener('click', () => {
      if (!currentGeometry || !_baseGeometryPositions) return;
      modelScaleXInput.value = '100';
      modelScaleYInput.value = '100';
      modelScaleZInput.value = '100';
      onModelScaleInput('x', false);
      syncVpScaleUI();
      fitCameraToMesh();
    });

    modelScaleFitBtn.addEventListener('click', () => {
      fitCameraToMesh();
    });

    [modelScaleXInput, modelScaleYInput, modelScaleZInput].forEach((inp, idx) => {
      const axis = ['x', 'y', 'z'][idx];
      inp.addEventListener('input', () => {
        onModelScaleInput(axis, false);
        syncVpScaleUI();
      });
      inp.addEventListener('change', () => {
        onModelScaleInput(axis, false);
        syncVpScaleUI();
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          inp.blur();
          fitCameraToMesh();
        }
      });
    });
  }

  // ── Place on Face ──
  placeOnFaceBtn.addEventListener('click', () => {
    togglePlaceOnFace(!placeOnFaceActive);
  });

  // ── Rotate ──
  rotateBtn.addEventListener('click', () => {
    toggleRotateMode(!rotateActive);
  });
  const vpRotateBtn = document.getElementById('vp-rotate-btn');
  const vpPlaceFaceBtn = document.getElementById('vp-place-face-btn');
  const vpFitCameraBtn = document.getElementById('vp-fit-camera-btn');
  const vpRotateResetBtn = document.getElementById('vp-rotate-reset-btn');
  const vpRotateDoneBtn = document.getElementById('vp-rotate-done-btn');
  if (vpRotateBtn) {
    vpRotateBtn.addEventListener('click', () => toggleRotateMode(!rotateActive));
  }
  if (vpPlaceFaceBtn) {
    vpPlaceFaceBtn.addEventListener('click', () => togglePlaceOnFace(!placeOnFaceActive));
  }
  if (vpFitCameraBtn) {
    vpFitCameraBtn.addEventListener('click', () => {
      const fitBtn = document.getElementById('model-scale-fit-btn');
      if (fitBtn) fitBtn.click();
    });
  }
  if (vpRotateResetBtn) {
    vpRotateResetBtn.addEventListener('click', () => rotateResetBtn.click());
  }
  if (vpRotateDoneBtn) {
    vpRotateDoneBtn.addEventListener('click', () => rotateApplyBtn.click());
  }
  rotateApplyBtn.addEventListener('click', () => {
    applyRotationFromInputs();
    toggleRotateMode(false);
  });
  document.querySelectorAll('.rotate-quick-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!currentGeometry) return;
      if (!rotateActive) toggleRotateMode(true);
      const axis = btn.dataset.axis;
      const deg = parseFloat(btn.dataset.deg) || 0;
      const inputMap = { x: rotateXInput, y: rotateYInput, z: rotateZInput };
      const inp = inputMap[axis];
      if (!inp) return;
      inp.value = String((parseFloat(inp.value) || 0) + deg);
      applyRotationFromInputs();
    });
  });
  rotateResetBtn.addEventListener('click', () => {
    if (!currentGeometry || !_rotateOriginalPositions) return;

    // Restore original vertex positions and the matching pose transform
    currentGeometry.attributes.position.array.set(_rotateOriginalPositions);
    currentGeometry.attributes.position.needsUpdate = true;
    if (_rotatePoseSnapshot) {
      currentPoseRot.copy(_rotatePoseSnapshot.rot);
      currentPoseTrans.copy(_rotatePoseSnapshot.trans);
    }
    currentGeometry.computeVertexNormals();
    if (currentGeometry.attributes.faceNormal) {
      currentGeometry.deleteAttribute('faceNormal');
    }

    rotateAngles = { x: 0, y: 0, z: 0 };
    rotateXInput.value = '0';
    rotateYInput.value = '0';
    rotateZInput.value = '0';

    // Light update only — still in rotate mode
    setMeshGeometry(currentGeometry);
    requestRender();
  });
  // Allow Enter key in inputs to apply
  [rotateXInput, rotateYInput, rotateZInput].forEach(inp => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyRotationFromInputs();
    });
  });

  // ── License ──
  licenseLink.addEventListener('click', () => { licenseOverlay.classList.remove('hidden'); trapFocus(licenseOverlay); });
  licenseClose.addEventListener('click', () => licenseOverlay.classList.add('hidden'));
  licenseOverlay.addEventListener('click', (e) => {
    if (e.target === licenseOverlay) licenseOverlay.classList.add('hidden');
  });

  // ── Imprint & Privacy ──
  imprintLink.addEventListener('click', () => { imprintOverlay.classList.remove('hidden'); trapFocus(imprintOverlay); });
  imprintClose.addEventListener('click', () => imprintOverlay.classList.add('hidden'));
  imprintOverlay.addEventListener('click', (e) => {
    if (e.target === imprintOverlay) imprintOverlay.classList.add('hidden');
  });



  // ── Mesh diagnostics dismiss ──
  meshDiagDismiss?.addEventListener('click', () => {
    meshDiagnostics?.classList.add('hidden');
    clearDiagHighlight();
  });

  // ── Support banner dismiss ──
  const storeCtaDismiss = document.getElementById('store-cta-dismiss');
  storeCtaDismiss?.addEventListener('click', () => {
    document.getElementById('store-cta-wrapper')?.classList.add('store-cta-hidden');
  });

  // ── Export ──
  const startExport = (format) => {
    handleExport(format);
  };
  const exportSingleTrigger = document.getElementById('export-single-trigger');
  const exportSingleMenu    = document.getElementById('export-single-menu');
  const closeExportSingleMenu = () => {
    if (exportSingleMenu) exportSingleMenu.classList.add('hidden');
    if (exportSingleTrigger) exportSingleTrigger.setAttribute('aria-expanded', 'false');
  };
  if (exportSingleTrigger && exportSingleMenu) {
    exportSingleTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = exportSingleMenu.classList.contains('hidden');
      exportSingleMenu.classList.toggle('hidden', !willOpen);
      exportSingleTrigger.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!exportSingleMenu.classList.contains('hidden') && !exportSingleTrigger.contains(e.target) && !exportSingleMenu.contains(e.target)) {
        closeExportSingleMenu();
      }
    });
  }
  exportBtn.addEventListener('click', () => { closeExportSingleMenu(); startExport('stl'); });
  export3mfBtn.addEventListener('click', () => { closeExportSingleMenu(); startExport('3mf'); });
  if (exportMultiColor3mfBtn) {
    exportMultiColor3mfBtn.addEventListener('click', () => { closeExportSingleMenu(); startExport('multicolor-3mf'); });
  }

  // ── Color & Multi-Tool listeners ──
  const syncExtruderCount = (val) => {
    const k = Math.max(2, Math.min(8, parseInt(val, 10) || 4));
    if (colorCountSlider) colorCountSlider.value = k;
    if (colorCountVal) colorCountVal.textContent = k;
    if (interleavedColorCountSlider) interleavedColorCountSlider.value = k;
    if (interleavedColorCountVal) interleavedColorCountVal.textContent = k;
    runColorQuantization();
    updatePreview();
  };

  if (colorCountSlider) {
    colorCountSlider.addEventListener('input', (e) => {
      syncExtruderCount(e.target.value);
    });
  }
  if (interleavedColorCountSlider) {
    interleavedColorCountSlider.addEventListener('input', (e) => {
      syncExtruderCount(e.target.value);
    });
  }

  if (quantizeModeSelect) {
    quantizeModeSelect.addEventListener('change', () => {
      settings.quantizeMode = quantizeModeSelect.value;
      // If user chooses gamut basis (gradation mixing), switch to Interleaved Layer mode
      if (quantizeModeSelect.value === 'gamut') {
        switchColorSubMode(1, false);
      }
      runColorQuantization();
      updatePreview();
    });
  }

  if (colorModeToggle) {
    colorModeToggle.addEventListener('change', () => {
      const isEnabled = colorModeToggle.checked;
      const ctrl = document.getElementById('color-multitool-controls');
      if (ctrl) {
        ctrl.style.opacity = isEnabled ? '1' : '0.4';
        ctrl.style.pointerEvents = isEnabled ? 'auto' : 'none';
      }
      if (isEnabled && activeMapEntry) {
        runColorQuantization();
      }
      if (exportMultiColor3mfBtn) {
        exportMultiColor3mfBtn.disabled = !isEnabled || currentGeometry === null || (activeMapEntry === null && !_isProceduralColorActive());
      }
      updatePreview();
    });
  }

  if (colorPreviewToggle) {
    colorPreviewToggle.addEventListener('change', () => {
      updatePreview();
    });
  }

  const syncTopAngleToggles = (isChecked) => {
    if (colorFlatTopToggle) colorFlatTopToggle.checked = isChecked;
    if (maskingTopAngleToggle) maskingTopAngleToggle.checked = isChecked;
    if (isChecked) {
      settings.topAngleLimit = lastNonZeroTopAngle > 0 ? lastNonZeroTopAngle : 20;
    } else {
      if (settings.topAngleLimit > 0) lastNonZeroTopAngle = settings.topAngleLimit;
      settings.topAngleLimit = 0;
    }
    if (topAngleLimitSlider) topAngleLimitSlider.value = settings.topAngleLimit;
    if (topAngleLimitVal) topAngleLimitVal.value = settings.topAngleLimit;
    _falloffDirty = true;
    updatePreview();
  };

  if (colorFlatTopToggle) {
    colorFlatTopToggle.checked = settings.topAngleLimit > 0;
    colorFlatTopToggle.addEventListener('change', () => syncTopAngleToggles(colorFlatTopToggle.checked));
  }
  if (maskingTopAngleToggle) {
    maskingTopAngleToggle.checked = settings.topAngleLimit > 0;
    maskingTopAngleToggle.addEventListener('change', () => syncTopAngleToggles(maskingTopAngleToggle.checked));
  }

  if (untexturedToolSelect) {
    untexturedToolSelect.addEventListener('change', () => {
      settings.untexturedToolId = parseInt(untexturedToolSelect.value, 10) || 4;
      updatePreview();
    });
  }

  // Phase 2 Interleaved Layer Blending initialization
  initInterleavedEvents();
  renderInterleavedUI();

  // ── Collapsible Sidebar Sections (Accordion UX + Persistence + Summary Badges) ──
  const COLLAPSED_STORAGE_KEY = 'bumpmesh-collapsed-sections';
  let savedCollapsed = {};
  try {
    savedCollapsed = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) || '{}') || {};
  } catch { savedCollapsed = {}; }

  const saveCollapsedState = () => {
    try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(savedCollapsed)); } catch {}
  };

  document.querySelectorAll('#settings-panel .panel-section:not(#advanced-section)').forEach((sec) => {
    const h2 = sec.querySelector(':scope > h2, :scope > .model-presets-header > h2, :scope > .section-header-row > h2');
    if (!h2) return;
    sec.classList.add('section-collapsible');
    h2.classList.add('section-collapse-trigger');
    h2.setAttribute('role', 'button');
    h2.setAttribute('tabindex', '0');

    // Add summary badge for collapsed visibility
    if (sec.id && !h2.querySelector('.section-summary-badge')) {
      const badge = document.createElement('span');
      badge.className = 'section-summary-badge';
      badge.dataset.summaryFor = sec.id;
      h2.appendChild(badge);
    }

    const initiallyCollapsed = !!(sec.id && savedCollapsed[sec.id]);
    if (initiallyCollapsed) sec.classList.add('is-collapsed');
    h2.setAttribute('aria-expanded', String(!initiallyCollapsed));

    const toggleSection = () => {
      const collapsed = sec.classList.toggle('is-collapsed');
      h2.setAttribute('aria-expanded', String(!collapsed));
      if (sec.id) {
        savedCollapsed[sec.id] = collapsed;
        saveCollapsedState();
      }
    };
    h2.addEventListener('click', toggleSection);
    h2.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleSection();
      }
    });
  });

  // ── Quick Jump Bar ──
  document.querySelectorAll('#sidebar-jump-bar .jump-bar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.jump;
      const target = targetId ? document.getElementById(targetId) : null;
      if (!target) return;
      if (target.classList.contains('is-collapsed')) {
        target.classList.remove('is-collapsed');
        const h2 = target.querySelector('.section-collapse-trigger');
        if (h2) h2.setAttribute('aria-expanded', 'true');
        savedCollapsed[targetId] = false;
        saveCollapsedState();
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.classList.add('jump-flash');
      setTimeout(() => target.classList.remove('jump-flash'), 600);
    });
  });

  const footerSmartResBtn = document.getElementById('footer-smart-res-btn');
  if (footerSmartResBtn) {
    footerSmartResBtn.addEventListener('click', () => {
      if (smartResBtn && !smartResBtn.disabled) applySmartResolution();
    });
  }

  const flatTopAngleBadge = document.getElementById('color-flat-top-angle-badge');
  if (flatTopAngleBadge) {
    flatTopAngleBadge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = document.getElementById('section-masking');
      if (!target) return;
      target.classList.remove('is-collapsed');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.classList.add('jump-flash');
      setTimeout(() => target.classList.remove('jump-flash'), 600);
    });
  }

  const maskFloatingEraseBtn = document.getElementById('mask-floating-erase-btn');
  const maskFloatingUndoBtn  = document.getElementById('mask-floating-undo-btn');
  const maskFloatingDoneBtn  = document.getElementById('mask-floating-done-btn');
  if (maskFloatingEraseBtn) {
    maskFloatingEraseBtn.addEventListener('click', () => {
      eraseMode = !eraseMode;
      maskFloatingEraseBtn.classList.toggle('is-eraser', eraseMode);
      maskFloatingEraseBtn.textContent = eraseMode ? 'Eraser' : 'Paint';
    });
  }
  if (maskFloatingUndoBtn) {
    maskFloatingUndoBtn.addEventListener('click', () => {
      if (typeof performUndo === 'function') performUndo();
    });
  }
  if (maskFloatingDoneBtn) {
    maskFloatingDoneBtn.addEventListener('click', () => {
      if (exclusionTool) setExclusionTool(null);
    });
  }

  // ── Advanced / Beta Features panel: collapse toggle + bake action ──
  advancedToggle.addEventListener('click', () => {
    advancedSection.classList.toggle('collapsed');
  });
  bakeBtn.addEventListener('click', bakeTextures);

  // ── Texture layers ──
  if (layerAddBtn) layerAddBtn.addEventListener('click', _addLayer);

  // ── Wireframe ──
  wireframeToggle.addEventListener('change', () => setWireframe(wireframeToggle.checked));

  // ── Projection toggle ──
  projectionToggle.addEventListener('change', () => setProjection(projectionToggle.checked));

  // ── Exclusion tool wiring ─────────────────────────────────────────────────

  exclBrushBtn.addEventListener('click', () => setExclusionTool('brush'));
  exclBucketBtn.addEventListener('click', () => setExclusionTool('bucket'));

  // Shift key toggles erase mode
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && exclusionTool) eraseMode = true;
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') eraseMode = false;
  });

  exclBrushSingleBtn.addEventListener('click', () => {
    brushIsRadius = false;
    exclBrushSingleBtn.classList.add('active');
    exclBrushRadiusBtn.classList.remove('active');
    exclBrushModeRow.classList.add('hidden');
    exclRadiusRow.classList.add('hidden');
    exclHardnessRow.classList.add('hidden');
    precisionMaskingRow.classList.add('hidden');
    if (precisionMaskingEnabled) deactivatePrecisionMasking();
    canvas.style.cursor = exclusionTool ? 'crosshair' : '';
    brushCursorEl.style.display = 'none';
  });

  exclBrushRadiusBtn.addEventListener('click', () => {
    brushIsRadius = true;
    exclBrushRadiusBtn.classList.add('active');
    exclBrushSingleBtn.classList.remove('active');
    if (exclusionTool === 'brush') exclBrushModeRow.classList.remove('hidden');
    if (exclusionTool === 'brush') exclRadiusRow.classList.remove('hidden');
    if (exclusionTool === 'brush' && brushPrecision) exclHardnessRow.classList.remove('hidden');
    if (exclusionTool === 'brush') canvas.style.cursor = 'none';
  });

  // Standard marks whole triangles (hard only); Precision refines under the
  // stroke and is the only mode with a soft edge.
  const setBrushPrecision = (on) => {
    brushPrecision = on;
    exclBrushStandardBtn.classList.toggle('active', !on);
    exclBrushPrecisionBtn.classList.toggle('active', on);
    exclHardnessRow.classList.toggle('hidden', !(exclusionTool === 'brush' && brushIsRadius && on));
    updateBrushCursorHardness();
    _lastHoverTriIdx = -1;
    setHoverPreview(null);
  };
  exclBrushStandardBtn.addEventListener('click', () => setBrushPrecision(false));
  exclBrushPrecisionBtn.addEventListener('click', () => setBrushPrecision(true));

  exclBrushRadiusSlider.addEventListener('input', () => {
    brushRadius = parseFloat(exclBrushRadiusSlider.value) / 2;
    exclBrushRadiusVal.value = parseFloat(exclBrushRadiusSlider.value);
    checkPrecisionOutdated();
  });
  exclBrushRadiusSlider.addEventListener('dblclick', () => {
    exclBrushRadiusSlider.value = exclBrushRadiusSlider.defaultValue;
    brushRadius = parseFloat(exclBrushRadiusSlider.value) / 2;
    exclBrushRadiusVal.value = parseFloat(exclBrushRadiusSlider.value);
    checkPrecisionOutdated();
  });
  exclBrushRadiusVal.addEventListener('change', () => {
    let diam = Math.max(0.2, Math.min(100, parseFloat(exclBrushRadiusVal.value) || 10));
    brushRadius = diam / 2;
    exclBrushRadiusSlider.value = diam;
    exclBrushRadiusVal.value = diam;
    checkPrecisionOutdated();
  });
  addFineWheelSupport(exclBrushRadiusVal, (v) => {
    const diam = Math.max(0.2, Math.min(100, v));
    brushRadius = diam / 2;
    exclBrushRadiusSlider.value = diam;
    exclBrushRadiusVal.value = diam;
    checkPrecisionOutdated();
  });

  // Hardness (percent in the UI, 0–1 internally). The brush refines the mesh
  // under the stroke itself, so a soft fade works on any triangle size.
  const setHardness = (pct) => {
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    brushHardness = pct / 100;
    exclBrushHardnessSlider.value = pct;
    exclBrushHardnessVal.value = pct;
    updateBrushCursorHardness();
  };
  exclBrushHardnessSlider.addEventListener('input', () => setHardness(parseFloat(exclBrushHardnessSlider.value)));
  exclBrushHardnessSlider.addEventListener('dblclick', () => setHardness(parseFloat(exclBrushHardnessSlider.defaultValue)));
  exclBrushHardnessVal.addEventListener('change', () => {
    const v = parseFloat(exclBrushHardnessVal.value);
    setHardness(Number.isFinite(v) ? v : parseFloat(exclBrushHardnessSlider.defaultValue));
  });
  addFineWheelSupport(exclBrushHardnessVal, (v) => setHardness(v));
  updateBrushCursorHardness();

  exclThresholdSlider.addEventListener('input', () => {
    bucketThreshold = parseFloat(exclThresholdSlider.value);
    exclThresholdVal.value = bucketThreshold;
    _lastHoverTriIdx = -1; // invalidate hover so next mousemove re-computes
  });
  exclThresholdSlider.addEventListener('dblclick', () => {
    exclThresholdSlider.value = exclThresholdSlider.defaultValue;
    bucketThreshold = parseFloat(exclThresholdSlider.value);
    exclThresholdVal.value = bucketThreshold;
    _lastHoverTriIdx = -1;
  });
  exclThresholdVal.addEventListener('change', () => {
    bucketThreshold = Math.max(0, Math.min(180, parseFloat(exclThresholdVal.value) || 20));
    exclThresholdSlider.value = bucketThreshold;
    exclThresholdVal.value = bucketThreshold;
    _lastHoverTriIdx = -1;
  });
  addFineWheelSupport(exclThresholdVal, (v) => {
    bucketThreshold = Math.max(0, Math.min(180, v));
    exclThresholdSlider.value = bucketThreshold;
    exclThresholdVal.value = bucketThreshold;
    _lastHoverTriIdx = -1;
  });

  exclClearBtn.addEventListener('click', () => {
    if (paintTree) paintTree.clearLayer(_activeSlot());
    excludedFaces = new Set();
    precisionExcludedFaces = new Set();
    refreshExclusionOverlay();
    _autoSaveSettings();
  });

  // Clicking a mask-mode button pre-selects the fill tool so painting can
  // start without an extra click (an already-active brush is kept). Only the
  // buttons do this — programmatic setSelectionMode() calls (project load,
  // session restore) must not activate a paint tool.
  exclModeExcludeBtn.addEventListener('click', () => {
    const tool = exclusionTool; // changing the mode drops the active tool
    maskModeChosen = true;
    setSelectionMode(false);   // early-returns if already exclude…
    updateMaskModeButtons();   // …so refresh the highlight explicitly
    if (!exclusionTool) setExclusionTool(tool || 'bucket');
  });
  exclModeIncludeBtn.addEventListener('click', () => {
    const tool = exclusionTool;
    maskModeChosen = true;
    setSelectionMode(true);
    updateMaskModeButtons();
    if (!exclusionTool) setExclusionTool(tool || 'bucket');
  });

  // ── Precision masking wiring ──────────────────────────────────────────────
  precisionMaskingToggle.addEventListener('change', () => {
    togglePrecisionMasking(precisionMaskingToggle.checked);
  });
  precisionRefreshBtn.addEventListener('click', () => {
    refreshPrecisionMesh();
  });

  // ── Canvas pointer events for exclusion painting (mouse & touch) ──────────
  const _finishPointerStroke = (e) => {
    if (e && e.pointerType === 'touch') {
      _lastHoverTriIdx = -1;
      setHoverPreview(null);
      brushCursorEl.style.display = 'none';
    }
    if (_stampDragging) { _endStampDrag(); return; }
    if (!isPainting) return;
    isPainting = false;
    getControls().enabled = true;
    // Capture the completed stroke synchronously so quick consecutive strokes
    // each get their own undo entry — the debounced window-pointerup capture
    // would otherwise collapse strokes that finish within UNDO_DEBOUNCE_MS.
    _flushUndoCapture();
    _commitUndoCapture();
    _autoSaveSettings();
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) {
      // Second finger landed (e.g. pinch-zoom): abort any active stroke
      if (_stampDragging || isPainting) _finishPointerStroke(e);
      return;
    }
    if (!currentGeometry || e.button !== 0) return;

    // Rotation gizmo takes priority
    if (isGizmoDragging()) return;

    // Place on Face mode
    if (placeOnFaceActive) {
      e.preventDefault();
      handlePlaceOnFaceClick(e);
      return;
    }

    // Stamp placement ("Position on model" / turning the stamp on): press and
    // drag anywhere on the model, centering the stamp on the cursor.
    if (stampPlaceActive) {
      _stampGrab = null;
      _stampLastSurface = null;
      if (!_placeStampAt(e, true)) return;   // miss → let OrbitControls handle the drag
      e.preventDefault();
      _startStampDrag();
      return;
    }

    // Stamp patch: pressing on the stamp itself grabs it at that offset so a
    // drag slides it along the surface without pressing "Position on model" first.
    if (!exclusionTool && isStampActive(settings)) {
      const hit = _stampPatchHit(e);
      if (hit) {
        e.preventDefault();
        _grabStamp(hit);
        _startStampDrag();
        return;
      }
    }

    // Pressing anywhere else (orbit, pan, paint) hands the wheel back to zooming.
    if (_stampWheelArmed) _setStampWheelArmed(false);

    if (!exclusionTool) return;

    // Block painting while precision mesh is being built
    if (precisionBusy) return;

    if (exclusionTool === 'bucket') {
      e.preventDefault();
      _lastHoverTriIdx = -1;
      setHoverPreview(null);
      updateMaskingTriDebug(e);
      const triIdx = pickTriangle(e);
      if (triIdx >= 0) {
        const filled = bucketFill(triIdx, triangleAdjacency, bucketThreshold);
        if (paintTree) {
          paintTree.paintFaces(_activeSlot(), filled, eraseMode);
        }
        // Bucket fill always uses original face indices
        for (const t of filled) {
          if (eraseMode) excludedFaces.delete(t); else excludedFaces.add(t);
        }
        // If precision is active, also sync to precisionExcludedFaces
        if (precisionMaskingEnabled && precisionParentMap) {
          const len = precisionParentMap.length;
          for (let i = 0; i < len; i++) {
            if (filled.has(precisionParentMap[i])) {
              if (eraseMode) precisionExcludedFaces.delete(i); else precisionExcludedFaces.add(i);
            }
          }
        }
        refreshExclusionOverlay();
        _autoSaveSettings();
        _lastHoverTriIdx = -1;
        setHoverPreview(null);
      }
    } else {
      // Brush mode: only start painting if we actually hit the mesh
      const triIdx = pickTriangle(e);
      if (triIdx < 0) return;          // miss → let OrbitControls handle the drag
      e.preventDefault();
      updateMaskingTriDebug(e);
      getControls().enabled = false;
      isPainting = true;
      _strokeLastPoint = null;
      _lastHoverTriIdx = -1;
      setHoverPreview(null);
      paintAt(e);
    }
  });

  // RAF-Batching: paint events fire immediately, hover/cursor batched per frame
  let _pendingHoverEvent = null;
  let _hoverRafId = 0;

  canvas.addEventListener('pointermove', (e) => {
    if (!e.isPrimary) return;
    if (_stampDragging) {
      _placeStampAt(e, false);
      _syncPreviewMaterial();
      requestRender();
      return;
    }
    // Paint-Events sofort verarbeiten (jeder Event zaehlt fuer lueckenloses Malen)
    if (isPainting && exclusionTool === 'brush') {
      paintAt(e);
      // Cursor-Update kann warten
      _pendingHoverEvent = e;
      if (!_hoverRafId) {
        _hoverRafId = requestAnimationFrame(() => {
          _hoverRafId = 0;
          if (_pendingHoverEvent) updateBrushCursor(_pendingHoverEvent);
          _pendingHoverEvent = null;
        });
      }
      return;
    }
    // Touch screens have no hover state when not actively dragging
    if (e.pointerType === 'touch') return;
    // Alle anderen Hover-Pfade: RAF-Batching OK
    _pendingHoverEvent = e;
    if (!_hoverRafId) {
      _hoverRafId = requestAnimationFrame(() => {
        _hoverRafId = 0;
        const ev = _pendingHoverEvent;
        if (!ev) return;
        _pendingHoverEvent = null;
        if (placeOnFaceActive && currentGeometry) { updatePlaceOnFaceHover(ev); return; }
        if (exclusionTool === 'brush') {
          updateBrushCursor(ev);
          if (!isPainting && currentGeometry) updateBrushHover(ev);
          _updateShiftLinePreview(ev);
        } else if (exclusionTool === 'bucket' && !isPainting && currentGeometry) {
          updateBucketHover(ev);
        }
        _updateStampHoverCursor(ev);
      });
    }
  });

  // After a stamp press, the wheel resizes the stamp; capture-phase so
  // OrbitControls doesn't zoom at the same time.
  canvas.parentElement.addEventListener('wheel', (e) => {
    if (!_stampWheelArmed || !isStampActive(settings)) return;
    e.preventDefault();
    e.stopPropagation();
    _scaleStampBy(Math.pow(0.95, e.deltaY / 100));
  }, { capture: true, passive: false });

  canvas.addEventListener('pointerleave', () => {
    _lastHoverTriIdx = -1;
    setHoverPreview(null);
    brushCursorEl.style.display = 'none';
  });

  document.addEventListener('pointerup', _finishPointerStroke);
  document.addEventListener('pointercancel', _finishPointerStroke);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (rotateActive) toggleRotateMode(false);
      if (placeOnFaceActive) togglePlaceOnFace(false);
      if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
      if (exclusionTool) setExclusionTool(null);
      licenseOverlay.classList.add('hidden');
      imprintOverlay.classList.add('hidden');
      const interleavedOverlay = document.getElementById('interleaved-map-overlay');
      if (interleavedOverlay) interleavedOverlay.classList.add('hidden');
      const texgenOverlay = document.getElementById('texgen-overlay');
      if (texgenOverlay) texgenOverlay.classList.add('hidden');
      const exportSingleMenu = document.getElementById('export-single-menu');
      if (exportSingleMenu) exportSingleMenu.classList.add('hidden');
      const exportSingleTrigger = document.getElementById('export-single-trigger');
      if (exportSingleTrigger) exportSingleTrigger.setAttribute('aria-expanded', 'false');
      const vpScalePopover = document.getElementById('vp-scale-popover');
      const vpScaleBtn = document.getElementById('vp-scale-btn');
      if (vpScalePopover) vpScalePopover.classList.add('hidden');
      if (vpScaleBtn) vpScaleBtn.classList.remove('active');
      const turingCloseBtn = document.getElementById('turing-close-btn');
      const turingPanel = document.getElementById('turing-panel');
      if (turingPanel && !turingPanel.classList.contains('hidden') && turingCloseBtn) {
        turingCloseBtn.click();
      }
      closeStepDialog();
      _clearShiftLinePreview();
    }
  });

  document.addEventListener('keyup', (e) => {
    if (e.key === 'Control') _clearShiftLinePreview();
  });
}

// ── Exclusion helpers ─────────────────────────────────────────────────────────

function setSelectionMode(include, { clear = true } = {}) {
  if (selectionMode === include) return;
  selectionMode = include;
  // Include-only is never the implicit default, so entering it always counts
  // as engaging the masking UI. Exclude can be entered programmatically as a
  // reset-to-default; those call sites manage maskModeChosen themselves.
  if (include) maskModeChosen = true;
  updateMaskModeButtons();
  if (exclusionTool) setExclusionTool(null);
  exclSectionHeading.textContent = selectionMode ? t('sections.surfaceSelection') : t('sections.surfaceMasking');
  exclHint.textContent = selectionMode
    ? t('excl.hintInclude')
    : t('excl.hintExclude');
  if (clear) {
    if (paintTree) paintTree.clearLayer(_activeSlot());
    excludedFaces = new Set();
    precisionExcludedFaces = new Set();
  }
  refreshExclusionOverlay();
}

// Neither mode button is highlighted until masking is engaged (maskModeChosen)
// — Exclude is still the effective default internally, but the user should
// deliberately pick a mode (or a tool) before it lights up.
function updateMaskModeButtons() {
  const excludeOn = maskModeChosen && !selectionMode;
  const includeOn = maskModeChosen && selectionMode;
  exclModeExcludeBtn.classList.toggle('active', excludeOn);
  exclModeIncludeBtn.classList.toggle('active', includeOn);
  exclModeExcludeBtn.setAttribute('aria-pressed', String(excludeOn));
  exclModeIncludeBtn.setAttribute('aria-pressed', String(includeOn));
}

function setExclusionTool(tool) {
  // Clicking the active tool toggles it off; passing null always deactivates
  exclusionTool = (exclusionTool === tool) ? null : tool;

  // Deactivate place-on-face and rotate if an exclusion tool is being activated
  if (exclusionTool && placeOnFaceActive) togglePlaceOnFace(false);
  if (exclusionTool && rotateActive) toggleRotateMode(false);
  if (exclusionTool && (stampPlaceActive || _stampWheelArmed)) toggleStampPlace(false);

  // Activating any masking tool engages the masking UI — highlight the mode
  // the paint will apply under (exclude unless include-only was chosen).
  if (exclusionTool && !maskModeChosen) {
    maskModeChosen = true;
    updateMaskModeButtons();
  }

  // Exit 3D displacement preview when a masking tool is activated
  if (exclusionTool && settings.useDisplacement) {
    settings.useDisplacement = false;
    dispPreviewToggle.checked = false;
    toggleDisplacementPreview(false);
  }
  exclBrushBtn.classList.toggle('active', exclusionTool === 'brush');
  exclBucketBtn.classList.toggle('active', exclusionTool === 'bucket');
  const maskFloatingBar = document.getElementById('mask-floating-bar');
  if (maskFloatingBar) {
    maskFloatingBar.classList.toggle('hidden', !exclusionTool);
    const lbl = document.getElementById('mask-floating-label');
    if (lbl && exclusionTool) {
      lbl.textContent = exclusionTool === 'brush' ? 'Mask: Brush' : 'Mask: Fill';
    }
    const eraseBtn = document.getElementById('mask-floating-erase-btn');
    if (eraseBtn) {
      if (!exclusionTool) eraseMode = false;
      eraseBtn.classList.toggle('is-eraser', eraseMode);
      eraseBtn.textContent = eraseMode ? 'Eraser' : 'Paint';
    }
  }
  // Show brush-type row only while brush is active
  exclBrushTypeRow.classList.toggle('hidden', exclusionTool !== 'brush');
  // Show radius row only while brush + radius mode is active
  exclBrushModeRow.classList.toggle('hidden', !(exclusionTool === 'brush' && brushIsRadius));
  exclRadiusRow.classList.toggle('hidden', !(exclusionTool === 'brush' && brushIsRadius));
  exclHardnessRow.classList.toggle('hidden', !(exclusionTool === 'brush' && brushIsRadius && brushPrecision));
  // Show threshold row only while bucket is active
  exclThresholdRow.classList.toggle('hidden', exclusionTool !== 'bucket');
  canvas.style.cursor = (exclusionTool === 'brush' && brushIsRadius) ? 'none' : exclusionTool ? 'crosshair' : '';
  // Clear hover preview whenever the tool changes or is deactivated
  _lastHoverTriIdx = -1;
  setHoverPreview(null);
  // Hide brush cursor if tool deactivated or switched away from radius brush
  if (!(exclusionTool === 'brush' && brushIsRadius)) {
    brushCursorEl.style.display = 'none';
  }
  // Re-enable controls if tool was deactivated mid-paint
  if (!exclusionTool) {
    isPainting = false;
    getControls().enabled = true;
    const dbg = document.getElementById('masking-tri-debug');
    if (dbg) { dbg.hidden = true; dbg.textContent = ''; }
    // Recompute boundary falloff now that masking is done
    if (_falloffDirty && currentGeometry) {
      updateFaceMask(_displayGeometry());
    }
    if (paintTree) paintTree.compactIfNeeded();
  }
}

const _ndcResult = new THREE.Vector2();
function _canvasNDC(e) {
  const rect = canvas.getBoundingClientRect();
  _ndcResult.set(
    ((e.clientX - rect.left) / rect.width)  *  2 - 1,
    ((e.clientY - rect.top)  / rect.height) * -2 + 1,
  );
  return _ndcResult;
}

// The preview material uses THREE.DoubleSide, so the raycaster can return
// back-face hits of adjacent triangles that are marginally closer than the
// intended front-facing triangle.  This helper returns the first hit whose
// face normal (in world space) points toward the camera ray origin.
const _normalMatrix = new THREE.Matrix3();
function getFrontFaceHit(hits, mesh) {
  if (!hits.length) return null;
  _normalMatrix.getNormalMatrix(mesh.matrixWorld);
  for (const hit of hits) {
    const wn = hit.face.normal.clone().applyMatrix3(_normalMatrix).normalize();
    if (wn.dot(_raycaster.ray.direction) < 0) return hit;
  }
  return hits[0]; // fallback — should not happen with a closed mesh
}

function pickTriangle(e) {
  const mesh = getCurrentMesh();
  if (!mesh) return -1;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) return -1;
  return _baseFaceOf(hit.faceIndex, mesh.geometry);
}

// Debug panel: dump vertex coords + edge stats for the *visually picked*
// triangle on the currently rendered mesh.  Used to investigate sliver chains:
// pickTriangle() collapses to the original-mesh ancestor (needed by
// excludedFaces), but for sliver debugging we want the actual subdivided /
// regularized / preview face that the user clicked on.
function updateMaskingTriDebug(e) {
  const el = document.getElementById('masking-tri-debug');
  if (!el) return;
  const mesh = getCurrentMesh();
  if (!mesh) return;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) return;
  const fi  = hit.faceIndex;
  const geo = hit.object.geometry;
  const pos = geo.attributes.position;
  // Non-indexed geometry — three corners are at fi*3, fi*3+1, fi*3+2.
  const ax = pos.getX(fi*3),     ay = pos.getY(fi*3),     az = pos.getZ(fi*3);
  const bx = pos.getX(fi*3 + 1), by = pos.getY(fi*3 + 1), bz = pos.getZ(fi*3 + 1);
  const cx = pos.getX(fi*3 + 2), cy = pos.getY(fi*3 + 2), cz = pos.getZ(fi*3 + 2);
  const lAB = Math.hypot(bx-ax, by-ay, bz-az);
  const lBC = Math.hypot(cx-bx, cy-by, cz-bz);
  const lCA = Math.hypot(ax-cx, ay-cy, az-cz);
  const lmin = Math.min(lAB, lBC, lCA);
  const lmax = Math.max(lAB, lBC, lCA);
  const aspect = lmin > 0 ? lmax / lmin : Infinity;
  const tag = geo === currentGeometry        ? 'orig'
            : geo === precisionGeometry      ? 'precision'
            : geo === dispPreviewGeometry    ? 'preview'
            : 'mesh';
  el.textContent =
    `tri #${fi}  (${tag})\n` +
    `A:  (${ax.toFixed(4)}, ${ay.toFixed(4)}, ${az.toFixed(4)})\n` +
    `B:  (${bx.toFixed(4)}, ${by.toFixed(4)}, ${bz.toFixed(4)})\n` +
    `C:  (${cx.toFixed(4)}, ${cy.toFixed(4)}, ${cz.toFixed(4)})\n` +
    `AB=${lAB.toFixed(4)}  BC=${lBC.toFixed(4)}  CA=${lCA.toFixed(4)}  mm\n` +
    `min=${lmin.toFixed(4)}  max=${lmax.toFixed(4)}  aspect=${aspect.toFixed(2)}`;
  el.hidden = false;
}

/**
 * Squared distance from point P to the closest point on triangle ABC.
 * Uses the Voronoi-region method (no allocations, pure arithmetic).
 */
function distSqPointToTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx-ax, aby = by-ay, abz = bz-az;
  const acx = cx-ax, acy = cy-ay, acz = cz-az;
  const apx = px-ax, apy = py-ay, apz = pz-az;

  const d1 = abx*apx + aby*apy + abz*apz;
  const d2 = acx*apx + acy*apy + acz*apz;
  if (d1 <= 0 && d2 <= 0) return apx*apx + apy*apy + apz*apz; // vertex A

  const bpx = px-bx, bpy = py-by, bpz = pz-bz;
  const d3 = abx*bpx + aby*bpy + abz*bpz;
  const d4 = acx*bpx + acy*bpy + acz*bpz;
  if (d3 >= 0 && d4 <= d3) return bpx*bpx + bpy*bpy + bpz*bpz; // vertex B

  const cpx = px-cx, cpy = py-cy, cpz = pz-cz;
  const d5 = abx*cpx + aby*cpy + abz*cpz;
  const d6 = acx*cpx + acy*cpy + acz*cpz;
  if (d6 >= 0 && d5 <= d6) return cpx*cpx + cpy*cpy + cpz*cpz; // vertex C

  const vc = d1*d4 - d3*d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { // edge AB
    const v = d1 / (d1 - d3);
    const qx = ax+v*abx-px, qy = ay+v*aby-py, qz = az+v*abz-pz;
    return qx*qx + qy*qy + qz*qz;
  }

  const vb = d5*d2 - d1*d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { // edge AC
    const w = d2 / (d2 - d6);
    const qx = ax+w*acx-px, qy = ay+w*acy-py, qz = az+w*acz-pz;
    return qx*qx + qy*qy + qz*qz;
  }

  const va = d3*d6 - d5*d4;
  if (va <= 0 && (d4-d3) >= 0 && (d5-d6) >= 0) { // edge BC
    const w = (d4-d3) / ((d4-d3) + (d5-d6));
    const qx = bx+w*(cx-bx)-px, qy = by+w*(cy-by)-py, qz = bz+w*(cz-bz)-pz;
    return qx*qx + qy*qy + qz*qz;
  }

  // Inside triangle
  const den = 1 / (va + vb + vc);
  const v = vb*den, w = vc*den;
  const qx = ax+abx*v+acx*w-px, qy = ay+aby*v+acy*w-py, qz = az+abz*v+acz*w-pz;
  return qx*qx + qy*qy + qz*qz;
}

/**
 * BFS-along-adjacency circle brush (after PrusaSlicer's TriangleSelector).
 *
 * Starts at `seedTriIdx`, walks the mesh's neighbor graph, and invokes
 * cb(triIdx) for every triangle that:
 *   1. has at least one part inside the brush "cylinder" (the projection of
 *      a 3D distance-to-triangle test onto the plane perpendicular to
 *      `viewDir`), AND
 *   2. is reachable without crossing any back-facing triangle.
 *
 * Back-face culling at the BFS expansion step is what makes this both fast
 * and correct: the walk can't tunnel through a thin shell to its hidden
 * other side because the connecting wall faces away from the camera. Work
 * is bounded by the painted area, not the mesh size — no spatial index
 * required.
 */
function bfsBrushSelect(seedTriIdx, hitPt, r2, viewDir, cb) {
  const usePrecision = precisionMaskingEnabled && precisionGeometry;
  const adjacency  = usePrecision ? precisionAdjacency  : triangleAdjacency;
  const faceNormals = usePrecision ? precisionFaceNormals : triangleFaceNormals;
  const geo        = usePrecision ? precisionGeometry   : currentGeometry;
  if (!adjacency || !faceNormals || !geo || seedTriIdx < 0 || seedTriIdx >= adjacency.length) return;
  const pos = geo.attributes.position;

  const vdx = viewDir.x, vdy = viewDir.y, vdz = viewDir.z;
  const hx  = hitPt.x,   hy  = hitPt.y,   hz  = hitPt.z;

  const visited = new Uint8Array(adjacency.length);
  visited[seedTriIdx] = 1;
  const queue = [seedTriIdx];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const i3 = cur * 3;

    // Inside-test: project each vertex onto the plane through hitPt
    // perpendicular to viewDir, then take 3D point-to-triangle distance to
    // the projected triangle (equivalent to 2D screen-space disk in world
    // units). Any triangle with at least partial overlap → cb + expand.
    const ax = pos.getX(i3),     ay = pos.getY(i3),     az = pos.getZ(i3);
    const bx = pos.getX(i3 + 1), by = pos.getY(i3 + 1), bz = pos.getZ(i3 + 1);
    const cx = pos.getX(i3 + 2), cy = pos.getY(i3 + 2), cz = pos.getZ(i3 + 2);

    const da = (ax - hx) * vdx + (ay - hy) * vdy + (az - hz) * vdz;
    const db = (bx - hx) * vdx + (by - hy) * vdy + (bz - hz) * vdz;
    const dc = (cx - hx) * vdx + (cy - hy) * vdy + (cz - hz) * vdz;

    const d2 = distSqPointToTri(
      hx, hy, hz,
      ax - da * vdx, ay - da * vdy, az - da * vdz,
      bx - db * vdx, by - db * vdy, bz - db * vdz,
      cx - dc * vdx, cy - dc * vdy, cz - dc * vdz
    );
    if (d2 > r2) continue; // outside cylinder — don't paint, don't expand

    cb(cur);

    const nbrs = adjacency[cur];
    if (!nbrs) continue;
    for (let k = 0; k < nbrs.length; k++) {
      const nb = nbrs[k].neighbor;
      if (visited[nb]) continue;
      visited[nb] = 1;
      // Cull back-facing neighbors: front-facing means normal opposes view dir
      // (their dot with viewDir is negative). Eq-zero (perpendicular) also
      // culled — that's the seam at the silhouette where BFS should stop.
      const nbi = nb * 3;
      const dotN = faceNormals[nbi]   * vdx
                 + faceNormals[nbi+1] * vdy
                 + faceNormals[nbi+2] * vdz;
      if (dotN >= 0) continue;
      queue.push(nb);
    }
  }
}

const _viewDirScratch = new THREE.Vector3();
function _viewDirFor(hitPt) {
  const cam = getCamera();
  if (cam.isOrthographicCamera) return cam.getWorldDirection(_viewDirScratch);
  return _viewDirScratch.subVectors(hitPt, cam.position).normalize();
}

function _brushEdgeLimit() {
  let edge = brushRadius / 5;
  if (brushHardness < 1) {
    const band = (1 - brushHardness) * brushRadius;
    edge = Math.min(edge, Math.max(band / 3, brushRadius / 10));
  }
  return Math.max(0.02, edge);
}

/** Map a face of whatever mesh the viewer shows back to its base face. */
function _baseFaceOf(faceIndex, geometry) {
  if (geometry === dispPreviewGeometry && dispPreviewParentMap) return dispPreviewParentMap[faceIndex];
  if (geometry === paintGeometry && paintFlat) return paintFlat.faceParentId[faceIndex];
  if (geometry === precisionGeometry && precisionParentMap) return precisionParentMap[faceIndex];
  return faceIndex;
}

/** Show the hardness core as a dashed inner ring on the brush cursor. */
function updateBrushCursorHardness() {
  const hardness = brushPrecision ? brushHardness : 1;
  brushCursorEl.classList.toggle('soft', hardness < 1 && hardness > 0);
  brushCursorEl.style.setProperty('--brush-hardness', String(hardness));
}

function _paintSingleHit(hit, mesh, strokeFrom = null) {
  if (paintTree) {
    const slot = _activeSlot();
    const seedFace = _baseFaceOf(hit.faceIndex, mesh.geometry);
    if (brushIsRadius) {
      paintTree.paintStroke({
        slot, seedFace,
        from: strokeFrom || hit.point, to: hit.point,
        radius: brushRadius, view: _viewDirFor(hit.point),
        hardness: brushHardness, erase: eraseMode,
        edgeLimit: _brushEdgeLimit(), whole: !brushPrecision,
      });
    } else {
      paintTree.paintFaces(slot, [seedFace], eraseMode);
    }
  }

  const usePrecision = precisionMaskingEnabled && precisionGeometry && precisionParentMap;
  if (usePrecision) {
    if (brushIsRadius) {
      const r2 = brushRadius * brushRadius;
      bfsBrushSelect(hit.faceIndex, hit.point, r2, _viewDirFor(hit.point), t => {
        if (eraseMode) precisionExcludedFaces.delete(t); else precisionExcludedFaces.add(t);
      });
    } else {
      const precIdx = hit.faceIndex;
      if (eraseMode) precisionExcludedFaces.delete(precIdx); else precisionExcludedFaces.add(precIdx);
    }
  } else {
    let triIdx = hit.faceIndex;
    if (dispPreviewGeometry && mesh.geometry === dispPreviewGeometry && dispPreviewParentMap) {
      triIdx = dispPreviewParentMap[triIdx];
    }
    if (brushIsRadius) {
      const r2 = brushRadius * brushRadius;
      bfsBrushSelect(triIdx, hit.point, r2, _viewDirFor(hit.point), t => {
        if (eraseMode) excludedFaces.delete(t); else excludedFaces.add(t);
      });
    } else {
      if (eraseMode) excludedFaces.delete(triIdx); else excludedFaces.add(triIdx);
    }
  }
}

function _paintLineBetween(from, to, mesh) {
  // Sample points along the line and paint at each
  const dist = from.distanceTo(to);
  const step = brushIsRadius ? Math.max(brushRadius * 0.5, 0.1) : 0.5;
  const steps = Math.max(Math.ceil(dist / step), 1);
  const dir = new THREE.Vector3().subVectors(to, from);
  const cam = getCamera();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const pt = new THREE.Vector3().lerpVectors(from, to, t);
    // Project 3D point to screen, then raycast back to find mesh hit
    const ndc = pt.clone().project(cam);
    _raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), cam);
    const hits = _raycaster.intersectObject(mesh);
    const hit = getFrontFaceHit(hits, mesh);
    if (hit) _paintSingleHit(hit, mesh);
  }
}

let _strokeLastPoint = null;

function paintAt(e) {
  const mesh = getCurrentMesh();
  if (!mesh) return;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) { _strokeLastPoint = null; return; }

  // Shift+click: draw line from last paint point to current
  if (e.ctrlKey && _lastPaintHitPoint) {
    _paintLineBetween(_lastPaintHitPoint, hit.point, mesh);
    _clearShiftLinePreview();
  } else {
    _paintSingleHit(hit, mesh, _strokeLastPoint);
  }

  _lastPaintHitPoint = hit.point.clone();
  _strokeLastPoint = _lastPaintHitPoint;
  refreshExclusionOverlay();
}

// ── Place on Face ─────────────────────────────────────────────────────────────

// ── Shift-line preview for brush painting ─────────────────────────────────

function _updateShiftLinePreview(e) {
  if (!e.ctrlKey || !_lastPaintHitPoint || !exclusionTool || exclusionTool !== 'brush') {
    _clearShiftLinePreview();
    return;
  }
  const mesh = getCurrentMesh();
  if (!mesh) return;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) { _clearShiftLinePreview(); return; }

  const points = [_lastPaintHitPoint, hit.point];
  if (_shiftLineMesh) {
    _shiftLineMesh.geometry.setFromPoints(points);
    _shiftLineMesh.geometry.attributes.position.needsUpdate = true;
  } else {
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: 0x00ffaa, linewidth: 2, depthTest: false });
    _shiftLineMesh = new THREE.Line(geo, mat);
    _shiftLineMesh.renderOrder = 999;
    const scene = mesh.parent.parent; // meshGroup → scene
    if (scene) scene.add(_shiftLineMesh);
  }
  requestRender();
}

function _clearShiftLinePreview() {
  if (_shiftLineMesh) {
    if (_shiftLineMesh.parent) _shiftLineMesh.parent.remove(_shiftLineMesh);
    _shiftLineMesh.geometry.dispose();
    _shiftLineMesh.material.dispose();
    _shiftLineMesh = null;
    requestRender();
  }
}

// ── Stamp placement ──────────────────────────────────────────────────────────
// A stamp layer (settings.stampOnce; surface normal, planar or cylindrical
// mode) shows its image once. Pressing on its patch grabs it: drag to slide
// it along the surface. "Position on model" (or turning the stamp on)
// instead centres it on the next press anywhere on the model — Surface
// normal then faces the surface there, planar modes take the axis and side
// of the clicked face. After either press the mouse wheel resizes the
// stamp, until the next press that isn't on the stamp (orbit, pan) hands the
// wheel back to zooming.

// Stamps work with these projections only (mapping.js isStampActive).
const STAMP_MODES = new Set([MODE_SURFACE_NORMAL, 0, 1, 2, 3]);   // Surface normal, Planar XY / XZ / YZ, Cylindrical
let _modeBeforeStamp = null;   // the tiling projection Stamp mode switched away from, restored when it ends

// A Surface-normal stamp faces the dominant orientation of the surface
// within this fraction of its shorter side — its inscribed circle — so small
// features and facets under it don't tip it (mapping.js stampSurfaceAt).
const STAMP_NORMAL_RADIUS = 0.5;

function _syncPreviewMaterial() {
  if (!previewMaterial) return;
  const preview = _previewLayers();
  updateMaterial(previewMaterial, preview.list, getFullPreviewSettings(preview));
}

/**
 * Stamp mode on/off. Turning it on from a projection that can't stamp
 * (Triplanar, Cubic, Spherical, Mesh UV) switches to Surface normal and goes
 * straight to placing; turning it off brings that projection back (or
 * Triplanar, since Surface normal only exists for stamps).
 */
function _setStampMode(on) {
  if (on) {
    if (!STAMP_MODES.has(settings.mappingMode)) {
      _modeBeforeStamp = settings.mappingMode;
      mappingSelect.value = String(MODE_SURFACE_NORMAL);
      mappingSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    settings.stampOnce = true;
  } else {
    settings.stampOnce = false;
    updateStampUIVisibility();   // re-enables every projection before restoring one
    if (_modeBeforeStamp == null && settings.mappingMode === MODE_SURFACE_NORMAL) _modeBeforeStamp = 5;
    if (_modeBeforeStamp != null) {
      mappingSelect.value = String(_modeBeforeStamp);
      _modeBeforeStamp = null;
      mappingSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  updateStampUIVisibility();
  toggleStampPlace(isStampActive(settings) && !!currentGeometry);
  // Back to tiling around a cylinder: re-snap to a seamless wrap.
  if (settings.snapSeamlessWrap && _isSeamlessWrapMode()) _applyScaleU(settings.scaleU);
  updatePreview();
  _autoSaveSettings();   // a button click isn't an input/change event
}

/** Stamp UI follows the mode: button state, projections it can use, placement and no offsets or seam smoothing while on. */
function updateStampUIVisibility() {
  if (!stampModeBtn) return;
  const on = isStampActive(settings);
  stampModeBtn.classList.toggle('active', !!settings.stampOnce);
  stampModeBtn.setAttribute('aria-pressed', String(!!settings.stampOnce));
  for (const opt of mappingSelect.options) {
    const v = parseInt(opt.value, 10);
    opt.disabled = settings.stampOnce ? !STAMP_MODES.has(v) : v === MODE_SURFACE_NORMAL;   // Surface normal: stamps only
    if (v === MODE_SURFACE_NORMAL) opt.hidden = !settings.stampOnce;
  }
  if (stampPlaceRow) stampPlaceRow.style.display = on ? '' : 'none';
  if (stampHint) stampHint.style.display = on ? '' : 'none';
  if (offsetUSlider?.closest('.form-row')) offsetUSlider.closest('.form-row').style.display = on ? 'none' : '';
  if (offsetVSlider?.closest('.form-row')) offsetVSlider.closest('.form-row').style.display = on ? 'none' : '';
  if (seamBandWidthSlider?.closest('.form-row')) seamBandWidthSlider.closest('.form-row').style.display = on ? 'none' : '';   // no projection seams on a stamp
  if (cylinderSnapRow) cylinderSnapRow.style.display = _isSeamlessWrapMode() ? '' : 'none';
  if (!on) _setStampWheelArmed(false);
}

/** While armed the hint lights up, so it's clear why the wheel resizes instead of zooming. */
function _setStampWheelArmed(armed) {
  _stampWheelArmed = armed;
  if (stampHint) stampHint.classList.toggle('armed', armed);
}

/** Leaving placement (Escape, another tool, a new model) also gives the wheel back to zooming. */
function toggleStampPlace(active) {
  stampPlaceActive = active;
  if (stampPlaceBtn) stampPlaceBtn.classList.toggle('active', active);
  if (active) {
    if (exclusionTool) setExclusionTool(null);
    if (placeOnFaceActive) togglePlaceOnFace(false);
    if (rotateActive) toggleRotateMode(false);
    canvas.style.cursor = 'crosshair';
  } else {
    if (_stampDragging) {
      _stampDragging = false; _stampGrab = null; _stampFastDepth = false;
      getControls().enabled = true;
      _syncPreviewMaterial();
      _autoSaveSettings();
    }
    _setStampWheelArmed(false);
    if (!exclusionTool && !placeOnFaceActive) canvas.style.cursor = '';
  }
}

/**
 * The model point under the cursor (model space), its base face's normal and
 * that point dropped onto the base face's plane (the preview may be
 * displaced), or null on a miss.
 */
function _stampRaycast(e) {
  const mesh = getCurrentMesh();
  if (!mesh) return null;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hit = getFrontFaceHit(_raycaster.intersectObject(mesh), mesh);
  if (!hit) return null;
  // The base face's normal, not the (possibly displaced) preview face's.
  const base = _baseFaceOf(hit.faceIndex, mesh.geometry);
  const fn = triangleFaceNormals;
  const n = (fn && base >= 0 && base * 3 + 2 < fn.length)
    ? new THREE.Vector3(fn[base * 3], fn[base * 3 + 1], fn[base * 3 + 2])
    : hit.face.normal.clone();
  const p = mesh.worldToLocal(hit.point.clone());
  const pos = currentGeometry.attributes.position.array;
  const onBase = p.clone();
  if (base >= 0 && base * 9 + 8 < pos.length) {
    const o = base * 9;
    onBase.addScaledVector(n, -((p.x - pos[o]) * n.x + (p.y - pos[o + 1]) * n.y + (p.z - pos[o + 2]) * n.z));
  }
  return { p, n, onBase };
}

/** Layer i's stamp placement as the preview and export resolve it, or null when it isn't a stamp. */
function _stampFrameFor(i) {
  const L = layers[i];
  if (!currentBounds || !L) return null;
  const isActive = i === activeLayer;
  const s = isActive ? settings : L.settings;
  if (!isStampActive(s)) return null;
  const entry = isActive ? getEffectiveMapEntry() : _effectiveMapFor(L.mapEntry, s.textureSmoothing, s.invertTexture);
  const tw = entry?.width ?? 1, th = entry?.height ?? 1;
  const tmax = Math.max(tw, th, 1);
  return stampFrame({ ...s, textureAspectU: tmax / Math.max(tw, 1), textureAspectV: tmax / Math.max(th, 1) }, currentBounds);
}

/**
 * The active layer's stamp placement with its depth map, so a hidden part
 * of the footprint doesn't count as the patch — or null when it isn't a
 * visible stamp.
 */
function _activeStampFrame() {
  if (!layers[activeLayer]?.visible) return null;
  const frame = _stampFrameFor(activeLayer);
  if (frame) frame.depth = _stampDepthFor(activeLayer, frame)?.depth ?? null;
  return frame;
}

// Preview depth maps per layer id: { key, depth, texture }. Rebuilt when the
// placement or the base mesh changes — per frame while dragging or wheel-
// resizing, so those use a coarser map (_stampFastDepth) and the full one is
// rebuilt when the gesture ends.
const _stampDepthCache = new Map();
const STAMP_DEPTH_RES_FAST = 192;
let _stampFastDepth = false;
let _stampFastTimer = null;

/** Layer i's stamp depth map on the base mesh, as data and as a float texture for the preview shader. */
function _stampDepthFor(i, frame) {
  if (!frame || !currentGeometry) return null;
  const L = layers[i];
  const pa = currentGeometry.attributes.position;
  const res = _stampFastDepth ? STAMP_DEPTH_RES_FAST : STAMP_DEPTH_RES;
  const key = [currentGeometry.uuid, pa.version, pa.count, res, frame.mode, frame.side, frame.cx, frame.cy, frame.cz,
    frame.nx, frame.ny, frame.nz, frame.sizeU, frame.sizeV, frame.cosR, frame.sinR, frame.ccx, frame.ccy, frame.r].join(',');
  const cached = _stampDepthCache.get(L.id);
  if (cached && cached.key === key) return cached;
  const depth = buildStampDepth(pa.array, frame, res);
  const texture = new THREE.DataTexture(depth.data, depth.nu, depth.nv, THREE.RedFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  if (cached) cached.texture.dispose();
  const entry = { key, depth, texture };
  _stampDepthCache.set(L.id, entry);
  return entry;
}

/** The raycast hit when the cursor is over the active stamp's patch, else null. */
function _stampPatchHit(e) {
  const frame = _activeStampFrame();
  if (!frame) return null;
  const hit = _stampRaycast(e);
  if (!hit || stampUV(hit.p, hit.n, frame).cover <= 0) return null;
  return { ...hit, frame };
}

/**
 * Remember where on the patch it was grabbed, so dragging keeps that point
 * under the cursor instead of snapping the centre to it. Cylindrical stamps
 * keep the angle and height offset around the axis.
 */
function _grabStamp(hit) {
  const f = hit.frame;
  if (f.mode === 3 /* MODE_CYLINDRICAL */) {
    _stampGrab = {
      cyl: true, ccx: f.ccx, ccy: f.ccy,
      rc: Math.hypot(f.cx - f.ccx, f.cy - f.ccy),
      dth: Math.atan2(f.cy - f.ccy, f.cx - f.ccx) - Math.atan2(hit.p.y - f.ccy, hit.p.x - f.ccx),
      dz: f.cz - hit.p.z,
    };
  } else if (f.mode === MODE_SURFACE_NORMAL) {
    // The offset in the surface's own frame where it was grabbed, so it bends with the surface.
    const s = _stampLastSurface = _stampSurfaceUnder(hit);
    const ax = stampAxes(s.nx, s.ny, s.nz);
    const dx = f.cx - s.x, dy = f.cy - s.y, dz = f.cz - s.z;
    _stampGrab = {
      normal: true,
      du: dx * ax.ux + dy * ax.uy + dz * ax.uz,
      dv: dx * ax.vx + dy * ax.vy + dz * ax.vz,
      dn: dx * s.nx + dy * s.ny + dz * s.nz,
    };
  } else {
    _stampGrab = { dx: f.cx - hit.p.x, dy: f.cy - hit.p.y, dz: f.cz - hit.p.z };
  }
}

/** The active stamp's orientation-fit radius (mm): STAMP_NORMAL_RADIUS of its shorter side. */
function _stampNormalRadius() {
  const f = _stampFrameFor(activeLayer);
  return STAMP_NORMAL_RADIUS * (f ? Math.min(f.sizeU, f.sizeV) : Math.min(settings.scaleU, settings.scaleV));
}

/** mapping.js stampSurfaceAt on the base mesh, over the active stamp's fit radius; `reach` (mm) bounds the snap. */
function _stampSurfaceAt(q, hint, reach = _stampNormalRadius()) {
  return stampSurfaceAt(currentGeometry.attributes.position.array, q, hint, _stampNormalRadius(), reach);
}

/** Surface normal: re-fit the orientation at the (unchanged) centre after a resize, since the fit spans the footprint. */
function _reorientNormalStamp() {
  if (!currentGeometry || !isStampActive(settings) || settings.mappingMode !== MODE_SURFACE_NORMAL) return;
  if (settings.stampCenterX == null || settings.stampNormalX == null) return;
  const s = _stampSurfaceAt({ x: settings.stampCenterX, y: settings.stampCenterY, z: settings.stampCenterZ },
    { x: settings.stampNormalX, y: settings.stampNormalY, z: settings.stampNormalZ });
  if (s) { settings.stampNormalX = s.nx; settings.stampNormalY = s.ny; settings.stampNormalZ = s.nz; }
}

/**
 * Entering Surface normal with a stamp placed by another projection: keep
 * its centre and face the surface there, starting from the side that
 * projection stamped.
 */
function _faceStampSurface(prevMode) {
  if (!currentGeometry || !currentBounds || !settings.stampOnce || settings.stampCenterX == null) return;
  const f = stampFrame({ ...settings, mappingMode: prevMode }, currentBounds);
  let hint;
  if (prevMode === 0) hint = { x: 0, y: 0, z: f.side };
  else if (prevMode === 1) hint = { x: 0, y: f.side, z: 0 };
  else if (prevMode === 2) hint = { x: f.side, y: 0, z: 0 };
  else if (prevMode === 3) hint = { x: (f.cx - f.ccx) * f.side, y: (f.cy - f.ccy) * f.side, z: 0 };
  else return;
  const s = _stampSurfaceAt({ x: f.cx, y: f.cy, z: f.cz }, hint);
  if (s) { settings.stampNormalX = s.nx; settings.stampNormalY = s.ny; settings.stampNormalZ = s.nz; }
}

/** The surface point and fitted normal under a _stampRaycast hit (already on the surface: a short snap). */
function _stampSurfaceUnder(hit) {
  const q = hit.onBase;
  return _stampSurfaceAt(q, hit.n, 0.1 * _stampNormalRadius() + 0.5)
    ?? { x: q.x, y: q.y, z: q.z, nx: hit.n.x, ny: hit.n.y, nz: hit.n.z };
}

/** The cursor ray in model space: { o, d }. */
function _stampCursorRay(e) {
  const mesh = getCurrentMesh();
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const inv = mesh ? mesh.matrixWorld.clone().invert() : new THREE.Matrix4();
  return { o: _raycaster.ray.origin.clone().applyMatrix4(inv), d: _raycaster.ray.direction.clone().transformDirection(inv) };
}

/**
 * The surface point under the cursor for a Surface-normal stamp. While
 * dragging it sticks to the surface it was on: when the cursor's hit turns
 * away from it or jumps in depth (an edge — the deck past the gunwale, a wall
 * behind it) or misses the model, the cursor ray is followed on that
 * surface's tangent plane instead and dropped back onto the surface, so the
 * stamp stops at the edge until the cursor is clearly past it (a quarter of
 * the stamp's size) and only then moves over. Null when there is none.
 */
function _stampCursorSurface(hit, ray) {
  let s = hit ? _stampSurfaceUnder(hit) : null;
  const L = _stampDragging ? _stampLastSurface : null;
  if (L) {
    const R = _stampNormalRadius();
    const left = !s || s.nx * L.nx + s.ny * L.ny + s.nz * L.nz < 0.5
      || Math.abs((s.x - L.x) * L.nx + (s.y - L.y) * L.ny + (s.z - L.z) * L.nz) > 0.2 * R;
    const den = ray.d.x * L.nx + ray.d.y * L.ny + ray.d.z * L.nz;
    if (left && den < -1e-3) {
      const t = ((L.x - ray.o.x) * L.nx + (L.y - ray.o.y) * L.ny + (L.z - ray.o.z) * L.nz) / den;
      const q = { x: ray.o.x + t * ray.d.x, y: ray.o.y + t * ray.d.y, z: ray.o.z + t * ray.d.z };
      const on = _stampSurfaceAt(q, { x: L.nx, y: L.ny, z: L.nz });
      if (on && Math.hypot(on.x - q.x, on.y - q.y, on.z - q.z) < 0.5 * R) s = on;
    }
  }
  if (s) _stampLastSurface = s;
  return s;
}

/**
 * Surface normal: centre on the surface under the cursor — or at the grab
 * offset in the surface's frame there, dropped back onto the surface —
 * facing its normal. Returns false when there is no surface to go to.
 */
function _moveNormalStamp(hit, ray) {
  let s = _stampCursorSurface(hit, ray);
  if (!s) return false;
  const g = _stampGrab;
  if (g && g.normal) {
    const ax = stampAxes(s.nx, s.ny, s.nz);
    const q = {
      x: s.x + g.du * ax.ux + g.dv * ax.vx + g.dn * s.nx,
      y: s.y + g.du * ax.uy + g.dv * ax.vy + g.dn * s.ny,
      z: s.z + g.du * ax.uz + g.dv * ax.vz + g.dn * s.nz,
    };
    s = _stampSurfaceAt(q, { x: s.nx, y: s.ny, z: s.nz }, Math.max(_stampNormalRadius(), Math.hypot(g.du, g.dv)))
      ?? { ...q, nx: s.nx, ny: s.ny, nz: s.nz };
  }
  settings.stampCenterX = s.x; settings.stampCenterY = s.y; settings.stampCenterZ = s.z;
  settings.stampNormalX = s.nx; settings.stampNormalY = s.ny; settings.stampNormalZ = s.nz;
  return true;
}

function _moveStampTo(hit) {
  const g = _stampGrab;
  const p = hit.p;
  let x = p.x, y = p.y, z = p.z;
  if (g && g.cyl) {
    const th = Math.atan2(p.y - g.ccy, p.x - g.ccx) + g.dth;
    x = g.ccx + g.rc * Math.cos(th);
    y = g.ccy + g.rc * Math.sin(th);
    z = p.z + g.dz;
  } else if (g) {
    x += g.dx; y += g.dy; z += g.dz;
  }
  settings.stampCenterX = x;
  settings.stampCenterY = y;
  settings.stampCenterZ = z;
}

function _startStampDrag() {
  getControls().enabled = false;
  _stampDragging = true;
  _stampFastDepth = true;
  _setStampWheelArmed(true);
  _syncPreviewMaterial();
  requestRender();
}

/** Resize the stamp by `factor`, keeping its proportions (wheel while armed). */
function _scaleStampBy(factor) {
  const clampMm = (v) => Math.max(SCALE_MM_INPUT_MIN, Math.min(SCALE_MM_INPUT_MAX, v));
  const u = clampMm(settings.scaleU * factor);
  const v = settings.lockScale ? u : clampMm(settings.scaleV * factor);
  settings.scaleU = u; scaleUSlider.value = scaleToPos(u); scaleUVal.value = fmtScaleVal(u);
  settings.scaleV = v; scaleVSlider.value = scaleToPos(v); scaleVVal.value = fmtScaleVal(v);
  _reorientNormalStamp();
  // Coarse occlusion while the wheel turns; full resolution once it stops.
  _stampFastDepth = true;
  clearTimeout(_stampFastTimer);
  _stampFastTimer = setTimeout(() => {
    _stampFastDepth = _stampDragging;
    _syncPreviewMaterial();
    requestRender();
  }, 200);
  _syncPreviewMaterial();
  requestRender();
  clearTimeout(previewDebounce); previewDebounce = setTimeout(updatePreview, 80);
  _autoSaveSettings();
  _scheduleUndoCapture();
}

/** 'move' cursor over the stamp's patch while no tool owns the cursor. */
function _updateStampHoverCursor(e) {
  const free = !placeOnFaceActive && !exclusionTool && !stampPlaceActive && !rotateActive && e.buttons === 0;
  const over = free && !!_stampPatchHit(e);
  if (over === _stampHoverCursor) return;
  _stampHoverCursor = over;
  if (over) canvas.style.cursor = 'move';
  else if (free) canvas.style.cursor = '';
}

/**
 * Centre the stamp on the model point under the cursor. With pickAxis, the
 * clicked face also chooses the projection: for planar modes the axis its
 * normal is closest to (switching between XY / XZ / YZ) and the side it
 * faces; for cylindrical, outside or inside. (Surface normal always faces
 * the surface under the centre.) Returns false on a miss.
 */
function _placeStampAt(e, pickAxis) {
  const hit = _stampRaycast(e);
  // Surface normal: a drag can carry on past an edge (the stamp stays on its surface).
  if (settings.mappingMode === MODE_SURFACE_NORMAL) return _moveNormalStamp(hit, _stampCursorRay(e));
  if (!hit) return false;
  const { p, n } = hit;
  if (pickAxis) {
    if (settings.mappingMode === 3 /* MODE_CYLINDRICAL */) {
      const { cx, cy } = getEffectiveCylinderCenter();
      const rx = p.x - cx, ry = p.y - cy;
      const len = Math.hypot(rx, ry);
      const radial = len > 1e-6 ? (n.x * rx + n.y * ry) / len : 0;
      // A cap face (no radial component) keeps the current side.
      if (Math.abs(radial) > 0.2) settings.stampSide = radial > 0 ? 1 : -1;
    } else {
      const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
      const mode = (az >= ax && az >= ay) ? 0 : (ay >= ax ? 1 : 2);
      const along = mode === 0 ? n.z : mode === 1 ? n.y : n.x;
      settings.stampSide = along >= 0 ? 1 : -1;
      if (mode !== settings.mappingMode) {
        mappingSelect.value = String(mode);
        mappingSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }
  _moveStampTo(hit);
  return true;
}

/** Release: placement mode (if any) ends, but the wheel stays on the stamp until the next press. */
function _endStampDrag() {
  if (!_stampDragging) return;
  _stampDragging = false;
  _stampGrab = null;
  _stampLastSurface = null;
  _stampFastDepth = false;   // full-resolution occlusion again
  getControls().enabled = true;
  if (stampPlaceActive) toggleStampPlace(false);
  _setStampWheelArmed(true);
  updatePreview();
  _autoSaveSettings();
}

// ── Place on Face ─────────────────────────────────────────────────────────────

function togglePlaceOnFace(active) {
  placeOnFaceActive = active;
  placeOnFaceBtn.classList.toggle('active', active);
  const vpPlaceFaceBtn = document.getElementById('vp-place-face-btn');
  if (vpPlaceFaceBtn) vpPlaceFaceBtn.classList.toggle('active', active);

  if (active) {
    // Deactivate exclusion tool
    if (exclusionTool) setExclusionTool(null);
    // Deactivate rotate mode
    if (rotateActive) toggleRotateMode(false);
    // Deactivate stamp placement
    if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
    // Deactivate precision masking (geometry will be rotated/replaced)
    if (precisionMaskingEnabled) deactivatePrecisionMasking();
    canvas.style.cursor = 'crosshair';
  } else {
    if (!exclusionTool) canvas.style.cursor = '';
    _lastHoverTriIdx = -1;
    setHoverPreview(null);
  }
}

function updatePlaceOnFaceHover(e) {
  const mesh = getCurrentMesh();
  if (!mesh) { setHoverPreview(null); return; }
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) { _lastHoverTriIdx = -1; setHoverPreview(null); return; }

  let triIdx = hit.faceIndex;
  if (dispPreviewGeometry && mesh.geometry === dispPreviewGeometry && dispPreviewParentMap) {
    triIdx = dispPreviewParentMap[triIdx];
  }
  if (triIdx === _lastHoverTriIdx) return;
  _lastHoverTriIdx = triIdx;
  setHoverPreview(buildExclusionOverlayGeo(currentGeometry, new Set([triIdx])));
}

function handlePlaceOnFaceClick(e) {
  const mesh = getCurrentMesh();
  if (!mesh) return;
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) return;

  // Get the face normal (mesh has identity transform)
  const faceNormal = hit.face.normal.clone().normalize();

  // Compute quaternion that rotates faceNormal to -Z (face down on print bed)
  const targetDir = new THREE.Vector3(0, 0, -1);
  const quat = new THREE.Quaternion().setFromUnitVectors(faceNormal, targetDir);

  // Apply rotation to all vertex positions
  const pos = currentGeometry.attributes.position.array;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i], pos[i + 1], pos[i + 2]);
    v.applyQuaternion(quat);
    pos[i]     = v.x;
    pos[i + 1] = v.y;
    pos[i + 2] = v.z;
  }

  // Fold the rotation into the pose transform (undone again on export).
  currentPoseRot.premultiply(quat).normalize();
  currentPoseTrans.applyQuaternion(quat);

  // Re-center geometry
  currentGeometry.computeBoundingBox();
  const center = new THREE.Vector3();
  currentGeometry.boundingBox.getCenter(center);
  currentGeometry.translate(-center.x, -center.y, -center.z);
  currentPoseTrans.sub(center);

  // Recompute normals from scratch (fixes lighting + angle masking)
  currentGeometry.computeVertexNormals();
  // Delete stale faceNormal attribute so updateFaceMask() recomputes it
  // from the new rotated positions (needed for correct angle masking in 2D preview)
  if (currentGeometry.attributes.faceNormal) {
    currentGeometry.deleteAttribute('faceNormal');
  }

  // Now reload as if this were a freshly loaded STL
  currentBounds = computeBounds(currentGeometry);
  // Geometry rotated — cylinder axis settings tied to old XY are stale.
  settings.cylinderCenterX = null;
  settings.cylinderCenterY = null;
  settings.cylinderRadius  = null;
  settings.stampCenterX = settings.stampCenterY = settings.stampCenterZ = null;
  settings.stampNormalX = settings.stampNormalY = settings.stampNormalZ = null;
  _cylSilhouetteCanvas = null;
  _cylSilhouetteGeometry = null;
  _cylSilhouetteAnchor = null;
  updateCylinderUIVisibility();
  updateStampUIVisibility();
  checkAmplitudeWarning();
  checkResolutionWarning();

  // Dispose old preview material so it gets fully recreated
  if (previewMaterial) {
    previewMaterial.dispose();
    previewMaterial = null;
  }

  loadGeometry(currentGeometry);

  // Reset displacement preview
  if (dispPreviewGeometry) { dispPreviewGeometry.dispose(); dispPreviewGeometry = null; }
  settings.useDisplacement = false;
  dispPreviewToggle.checked = false;

  // Reset precision masking (geometry was rotated)
  if (precisionGeometry) { precisionGeometry.dispose(); precisionGeometry = null; }
  precisionParentMap = null; precisionEdgeLength = null;
  precisionCentroids = null; precisionFaceNormals = null; precisionAdjacency = null;
  precisionMaskingEnabled = false; precisionMaskingToggle.checked = false;
  precisionStatus.textContent = '';
  precisionOutdated.classList.add('hidden'); precisionRefreshBtn.classList.add('hidden');
  precisionWarning.classList.add('hidden'); precisionMaskingRow.classList.add('hidden');
  precisionExcludedFaces = new Set();

  // Deactivate tools but keep excludedFaces (face indices are stable after rotation)
  exclusionTool     = null;
  eraseMode         = false;
  isPainting        = false;
  exclBrushBtn.classList.remove('active');
  exclBucketBtn.classList.remove('active');
  exclBrushTypeRow.classList.add('hidden');
  exclBrushModeRow.classList.add('hidden');
  exclRadiusRow.classList.add('hidden');
  exclHardnessRow.classList.add('hidden');
  exclThresholdRow.classList.add('hidden');
  canvas.style.cursor = '';
  setHoverPreview(null);
  _lastHoverTriIdx = -1;

  // Rebuild adjacency
  const adjData = buildAdjacency(currentGeometry);
  triangleAdjacency = adjData.adjacency;
  triangleCentroids = adjData.centroids;
  triangleFaceNormals = adjData.faceNormals;
  _rebuildPaintTreeKeepingPaint(adjData);

  // Update edge length for new bounds
  const diag = Math.sqrt(currentBounds.size.x ** 2 + currentBounds.size.y ** 2 + currentBounds.size.z ** 2);
  const defaultEdge = Math.max(0.05, Math.min(5.0, +(diag / 300).toFixed(2)));
  settings.refineLength = defaultEdge;
  refineLenSlider.value = defaultEdge;
  refineLenVal.value = defaultEdge;
  checkResolutionWarning();

  // Update mesh info
  const triCount = getTriangleCount(currentGeometry);
  const mb = ((currentGeometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
  const sx = currentBounds.size.x.toFixed(2);
  const sy = currentBounds.size.y.toFixed(2);
  const sz = currentBounds.size.z.toFixed(2);
  _setMeshInfo(triCount, mb, sx, sy, sz);

  exportBtn.disabled = !_hasTexturedLayer();
  export3mfBtn.disabled = !_hasTexturedLayer();
  bakeBtn.disabled = !_hasTexturedLayer();
  updateSmartResBtnState();
  updatePreview();
  initModelScale(currentGeometry);

  // Rebuild exclusion overlay with new vertex positions (face indices unchanged)
  refreshExclusionOverlay();

  // Exit place-on-face mode
  togglePlaceOnFace(false);
}

// ── Rotate Mode ──────────────────────────────────────────────────────────────

function toggleRotateMode(active) {
  rotateActive = active;
  rotateBtn.classList.toggle('active', active);
  rotateControls.classList.toggle('hidden', !active);
  const vpRotateBtn = document.getElementById('vp-rotate-btn');
  const vpRotatePopover = document.getElementById('vp-rotate-popover');
  if (vpRotateBtn) vpRotateBtn.classList.toggle('active', active);
  if (vpRotatePopover) vpRotatePopover.classList.toggle('hidden', !active);
  if (active) {
    const vpScalePopover = document.getElementById('vp-scale-popover');
    const vpScaleBtn = document.getElementById('vp-scale-btn');
    if (vpScalePopover) vpScalePopover.classList.add('hidden');
    if (vpScaleBtn) vpScaleBtn.classList.remove('active');
  }

  if (active) {
    // Deactivate conflicting modes
    if (placeOnFaceActive) togglePlaceOnFace(false);
    if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
    if (exclusionTool) setExclusionTool(null);

    // Snapshot original positions (and the matching pose transform) for reset
    if (currentGeometry) {
      _rotateOriginalPositions = new Float32Array(currentGeometry.attributes.position.array);
      _rotatePoseSnapshot = { rot: currentPoseRot.clone(), trans: currentPoseTrans.clone() };
    }
    rotateAngles = { x: 0, y: 0, z: 0 };
    rotateXInput.value = '0'; rotateYInput.value = '0'; rotateZInput.value = '0';

    // Show gizmo
    setRotationGizmo(true, handleGizmoDrag);
  } else {
    setRotationGizmo(false);
    _rotateOriginalPositions = null;
    _rotatePoseSnapshot = null;

    // Full rebuild now that rotation is done
    _rotateFinalize();
  }
}

function handleGizmoDrag(axis, deltaDegrees) {
  if (!currentGeometry) return;

  // Accumulate the angle
  rotateAngles[axis] = ((rotateAngles[axis] || 0) + deltaDegrees) % 360;

  // Update input fields
  rotateXInput.value = Math.round(rotateAngles.x * 100) / 100;
  rotateYInput.value = Math.round(rotateAngles.y * 100) / 100;
  rotateZInput.value = Math.round(rotateAngles.z * 100) / 100;

  // Apply incremental rotation to geometry
  applyIncrementalRotation(axis, THREE.MathUtils.degToRad(deltaDegrees));
}

function applyIncrementalRotation(axis, radians) {
  const quat = new THREE.Quaternion();
  if (axis === 'x') quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), radians);
  else if (axis === 'y') quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), radians);
  else quat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), radians);

  _rotateGeometry(quat);
}

function applyRotationFromInputs() {
  if (!currentGeometry) return;

  const targetX = parseFloat(rotateXInput.value) || 0;
  const targetY = parseFloat(rotateYInput.value) || 0;
  const targetZ = parseFloat(rotateZInput.value) || 0;

  // Compute delta from current accumulated angles
  const dx = targetX - rotateAngles.x;
  const dy = targetY - rotateAngles.y;
  const dz = targetZ - rotateAngles.z;

  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001 && Math.abs(dz) < 0.001) return;

  // Apply as Euler XYZ rotation delta
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(dx),
    THREE.MathUtils.degToRad(dy),
    THREE.MathUtils.degToRad(dz),
    'XYZ',
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);

  rotateAngles.x = targetX;
  rotateAngles.y = targetY;
  rotateAngles.z = targetZ;

  _rotateGeometry(quat);
}

function _rotateGeometry(quat) {
  const pos = currentGeometry.attributes.position.array;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i], pos[i + 1], pos[i + 2]);
    v.applyQuaternion(quat);
    pos[i]     = v.x;
    pos[i + 1] = v.y;
    pos[i + 2] = v.z;
  }

  // Fold the rotation into the pose transform (undone again on export).
  currentPoseRot.premultiply(quat).normalize();
  currentPoseTrans.applyQuaternion(quat);

  // Recompute normals
  currentGeometry.computeVertexNormals();
  if (currentGeometry.attributes.faceNormal) {
    currentGeometry.deleteAttribute('faceNormal');
  }

  currentGeometry.attributes.position.needsUpdate = true;
  if (currentGeometry.attributes.normal) {
    currentGeometry.attributes.normal.needsUpdate = true;
  }

  // Light update only: swap geometry on mesh, no camera/grid/dimension rebuild
  setMeshGeometry(currentGeometry);
  requestRender();
}

function _rotateFinalize() {
  if (!currentGeometry) return;

  // Re-center, folding the shift into the pose transform (undone on export).
  currentGeometry.computeBoundingBox();
  const center = new THREE.Vector3();
  currentGeometry.boundingBox.getCenter(center);
  currentGeometry.translate(-center.x, -center.y, -center.z);
  currentGeometry.attributes.position.needsUpdate = true;
  currentPoseTrans.sub(center);

  // Full refresh
  currentBounds = computeBounds(currentGeometry);
  loadGeometry(currentGeometry);

  // Geometry was reauthored (displacement baked in); cylinder silhouette
  // bitmap is stale. Settings are kept so the user's axis placement still
  // applies — the part shape didn't change in plan view, only Z displacement.
  _cylSilhouetteCanvas = null;
  _cylSilhouetteGeometry = null;
  _cylSilhouetteAnchor = null;
  updateCylinderUIVisibility();

  // Rebuild adjacency for exclusion tools
  const adjData = buildAdjacency(currentGeometry);
  triangleAdjacency = adjData.adjacency;
  triangleCentroids = adjData.centroids;
  triangleFaceNormals = adjData.faceNormals;
  _rebuildPaintTreeKeepingPaint(adjData);

  // Rebuild exclusion overlay
  refreshExclusionOverlay();

  // Dispose old preview material so it gets recreated
  if (previewMaterial) {
    previewMaterial.dispose();
    previewMaterial = null;
  }

  checkAmplitudeWarning();
  checkResolutionWarning();
  updatePreview();
  initModelScale(currentGeometry);
}

function refreshExclusionOverlay() {
  if (!currentGeometry) return;

  _falloffDirty = true;
  setExclusionOverlay(null);

  if (paintTree) {
    const { faces: n, softVertices } = paintTree.countPainted(_activeSlot());
    let countText = selectionMode
      ? t(n === 1 ? 'excl.faceSelected' : 'excl.facesSelected', { n: n.toLocaleString() })
      : t(n === 1 ? 'excl.faceExcluded' : 'excl.facesExcluded', { n: n.toLocaleString() });
    if (softVertices > 0) countText += ' · ' + t('excl.softVertices', { n: softVertices.toLocaleString() });
    exclCount.textContent = countText;
    _refreshPaintGeometry();
  } else {
    const usePrecision = precisionMaskingEnabled && precisionGeometry;
    const n = usePrecision ? precisionExcludedFaces.size : excludedFaces.size;
    exclCount.textContent = selectionMode
      ? t(n === 1 ? 'excl.faceSelected' : 'excl.facesSelected', { n: n.toLocaleString() })
      : t(n === 1 ? 'excl.faceExcluded' : 'excl.facesExcluded', { n: n.toLocaleString() });
  }

  const activeGeo = _displayGeometry();
  updateFaceMask(activeGeo);
  requestRender();
}

function autoMaskTopSurface() {
  excludedFaces = new Set();
  refreshExclusionOverlay();
}

function updateBrushCursor(e) {
  if (!brushIsRadius || !currentGeometry) {
    brushCursorEl.style.display = 'none';
    return;
  }
  // Hide the OS cursor only while the circle overlay is drawn on the model;
  // off-model the default cursor returns, so the pointer never vanishes and
  // painting vs. orbiting stays visually distinct (#52).
  const mesh = getCurrentMesh();
  if (!mesh) { brushCursorEl.style.display = 'none'; canvas.style.cursor = ''; return; }
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const frontHit = getFrontFaceHit(hits, mesh);
  if (!frontHit) { brushCursorEl.style.display = 'none'; canvas.style.cursor = ''; return; }
  canvas.style.cursor = 'none';

  const hitPt = frontHit.point;
  const cam   = getCamera();

  // Offset the hit point by brushRadius along the camera's right axis
  // then project both to screen space to get pixel-accurate circle size
  const camRight = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
  const edgePt   = hitPt.clone().addScaledVector(camRight, brushRadius);

  const rect  = canvas.getBoundingClientRect();
  const toScreen = (v) => {
    const c = v.clone().project(cam);
    return {
      x: (c.x * 0.5 + 0.5) * rect.width,
      y: (1 - (c.y * 0.5 + 0.5)) * rect.height,
    };
  };

  const sc = toScreen(hitPt);
  const se = toScreen(edgePt);
  const screenRadius = Math.sqrt((se.x - sc.x) ** 2 + (se.y - sc.y) ** 2);
  const diam = screenRadius * 2;

  brushCursorEl.style.display = 'block';
  brushCursorEl.style.left    = `${rect.left + sc.x - screenRadius}px`;
  brushCursorEl.style.top     = `${rect.top  + sc.y - screenRadius}px`;
  brushCursorEl.style.width   = `${diam}px`;
  brushCursorEl.style.height  = `${diam}px`;
}

function updateBrushHover(e) {
  const mesh = getCurrentMesh();
  if (!mesh) { setHoverPreview(null); return; }
  _raycaster.setFromCamera(_canvasNDC(e), getCamera());
  const hits = _raycaster.intersectObject(mesh);
  const hit = getFrontFaceHit(hits, mesh);
  if (!hit) { _lastHoverTriIdx = -1; setHoverPreview(null); return; }

  // The Precision brush shows its footprint as the cursor ring. Standard
  // marks whole triangles, so it highlights the ones a click would mark.
  if (brushIsRadius) {
    if (brushPrecision || !paintTree) { _lastHoverTriIdx = -1; setHoverPreview(null); return; }
    const seed = _baseFaceOf(hit.faceIndex, mesh.geometry);
    const faces = paintTree.facesUnderBrush(seed, hit.point, brushRadius, _viewDirFor(hit.point)).sort((a, b) => a - b);
    const key = (eraseMode ? 'e' : 'p') + faces.join(',');
    if (_lastHoverTriIdx !== -1 && key === _lastHoverKey) return;
    _lastHoverTriIdx = seed;
    _lastHoverKey = key;
    setHoverPreview(buildExclusionOverlayGeo(currentGeometry, new Set(faces)), eraseMode ? 0x999999 : 0xffee00);
    return;
  }
  const triIdx = _baseFaceOf(hit.faceIndex, mesh.geometry);
  if (triIdx === _lastHoverTriIdx) return;
  _lastHoverTriIdx = triIdx;
  setHoverPreview(buildExclusionOverlayGeo(currentGeometry, new Set([triIdx])), eraseMode ? 0x999999 : 0xffee00);
}

function updateBucketHover(e) {
  const triIdx = pickTriangle(e);
  if (triIdx === _lastHoverTriIdx) return; // unchanged — skip expensive BFS
  _lastHoverTriIdx = triIdx;
  if (triIdx < 0 || !triangleAdjacency) {
    setHoverPreview(null);
    return;
  }
  const hovered = bucketFill(triIdx, triangleAdjacency, bucketThreshold);
  setHoverPreview(buildExclusionOverlayGeo(currentGeometry, hovered), eraseMode ? 0x999999 : 0xffee00);
}

// ── Slider helper ─────────────────────────────────────────────────────────────

const INPUT_WHEEL_DECIMALS = 3;

function getInputPrecision(input) {
  const configured = parseInt(input.dataset.wheelDecimals, 10);
  if (!isNaN(configured) && configured >= 0) return configured;
  const step = input.step;
  if (step === 'any') return INPUT_WHEEL_DECIMALS;
  const stepNum = parseFloat(step);
  if (isNaN(stepNum)) return INPUT_WHEEL_DECIMALS;
  if (Number.isInteger(stepNum)) return 0;
  const frac = step.includes('.') ? step.split('.')[1].replace(/0+$/, '').length : 0;
  return Math.max(INPUT_WHEEL_DECIMALS, frac);
}

function roundToPrecision(value, precision) {
  if (precision <= 0) return Math.round(value);
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function clampToInputBounds(input, value) {
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  let clamped = value;
  if (!isNaN(min)) clamped = Math.max(min, clamped);
  if (!isNaN(max)) clamped = Math.min(max, clamped);
  return clamped;
}

function formatInputValue(input, value) {
  const precision = getInputPrecision(input);
  if (precision <= 0) return String(Math.round(value));
  return value.toFixed(precision).replace(/\.?0+$/, '');
}

function addFineWheelSupport(input, applyFn) {
  input.addEventListener('wheel', (e) => {
    if (input.disabled || input.readOnly) return;
    e.preventDefault();
    input.focus({ preventScroll: true });

    const precision = getInputPrecision(input);

    let step = precision <= 0 ? 1 : 1 / (10 ** precision);

   
    if (e.shiftKey) {
      step *= 10;        // faster
    } else if (e.ctrlKey || e.metaKey) {
      step *= 0.1;       // ultra fine 
    }

    const current = parseFloat(input.value);
    const fallback = parseFloat(input.defaultValue || input.min || '0');
    const base = isNaN(current) ? (isNaN(fallback) ? 0 : fallback) : current;

    const direction = e.deltaY < 0 ? 1 : -1;
    const next = clampToInputBounds(
      input,
      roundToPrecision(base + direction * step, precision + 2) 
    );

    applyFn(next);
  }, { passive: false });
}

function linkSlider(slider, valInput, onChangeFn, livePreview = true) {
  const isSpan = valInput.tagName === 'SPAN';
  const applyLinkedValue = (raw) => {
    const clamped = clampToInputBounds(valInput, raw);
    slider.value = Math.max(parseFloat(slider.min), Math.min(parseFloat(slider.max), clamped));
    onChangeFn(clamped);
    valInput.value = formatInputValue(valInput, clamped);
    if (livePreview) {
      clearTimeout(previewDebounce);
      previewDebounce = setTimeout(updatePreview, 80);
    }
  };
  slider.addEventListener('input', () => {
    const v = parseFloat(slider.value);
    const display = onChangeFn(v);
    if (isSpan) valInput.textContent = display; else valInput.value = display;
    if (livePreview) {
      clearTimeout(previewDebounce);
      previewDebounce = setTimeout(updatePreview, 80);
    }
  });
  // Double-click resets to default value
  slider.addEventListener('dblclick', () => {
    slider.value = slider.defaultValue;
    const v = parseFloat(slider.value);
    const display = onChangeFn(v);
    if (isSpan) valInput.textContent = display; else valInput.value = display;
    if (livePreview) {
      clearTimeout(previewDebounce);
      previewDebounce = setTimeout(updatePreview, 80);
    }
  });
  if (!isSpan) {
    valInput.addEventListener('change', () => {
      const raw = parseFloat(valInput.value);
      if (isNaN(raw)) { valInput.value = formatInputValue(valInput, parseFloat(slider.value)); return; }
      applyLinkedValue(raw);
    });
    addFineWheelSupport(valInput, applyLinkedValue);
  }
}

function formatM(n) {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} M`
       : n >= 1_000    ? `${(n / 1_000).toFixed(0)} k`
       : String(n);
}

// ── STL loading & Presets ─────────────────────────────────────────────────────

function createPresetGeometry(type) {
  // 適正な円周解像度: 波長ピッチ（約1.6mm）に対してナイキスト限界を十分に上回り、
  // 三角波・正弦波の山谷を忠実に捉える 384 分割（1波あたり約 2.5〜3 頂点、頂点間隔 約 0.65mm）
  const radSegs = 384;
  if (type === 'cylinder') {
    return createCylinderGeometry({ radius: 40, height: 100, radialSegments: radSegs, heightSegments: 100 });
  } else if (type === 'bowl') {
    return createBowlGeometry({ outerRadius: 40, height: 45, radialSegments: radSegs, heightSteps: 45 });
  } else {
    // デフォルト: 立方体 (50×50×50 mm, 50分割)
    return createCubeGeometry(50, 50);
  }
}

function updateAutoFitInfo(dim) {
  if (!autofitInfoBox) return;
  const c = dim.circumference.toFixed(1);
  const d = (dim.radius * 2).toFixed(1);
  const w = (dim.shape === 'ngon' ? dim.sideLength : dim.widthSingle).toFixed(1);
  autofitInfoBox.textContent = t('ui.autofitStats', { c, d, w });
}

function _applyLoadedPresetGeometry(geo, modelName, cylinderOptions = null) {
  geo.computeBoundingBox();
  geo.computeVertexNormals();

  // Invalidate any in-flight async operations tied to the previous model
  precisionToken++;
  dispPreviewToken++;
  exportToken++;
  diagToken++;

  currentGeometry = geo;
  currentBounds   = computeBounds(geo);
  currentPoseRot   = new THREE.Quaternion(); // authored at the origin — nothing to restore
  currentPoseTrans = new THREE.Vector3();
  currentStlName   = modelName;
  currentStlExt    = geo.attributes.uv ? '.obj' : '.stl';

  if (cylinderOptions) {
    settings.cylinderCenterX = cylinderOptions.centerX ?? 0;
    settings.cylinderCenterY = cylinderOptions.centerY ?? 0;
    settings.cylinderRadius  = cylinderOptions.radius ?? 40;
  } else {
    settings.cylinderCenterX = null;
    settings.cylinderCenterY = null;
    settings.cylinderRadius  = null;
  }
  settings.stampCenterX = settings.stampCenterY = settings.stampCenterZ = null;
  settings.stampNormalX = settings.stampNormalY = settings.stampNormalZ = null;
  checkAmplitudeWarning();

  // Dispose old preview material if needed
  if (previewMaterial) {
    previewMaterial.dispose();
    previewMaterial = null;
  }

  loadGeometry(geo);
  dropHint.classList.add('hidden');

  // Reset displacement preview
  if (dispPreviewGeometry) { dispPreviewGeometry.dispose(); dispPreviewGeometry = null; }
  settings.useDisplacement = false;
  dispPreviewToggle.checked = false;

  // Reset exclusion state
  _dropPaintGeometry();
  paintTree         = null;
  excludedFaces     = new Set();
  exclusionTool     = null;
  eraseMode         = false;
  isPainting        = false;
  maskModeChosen    = selectionMode;
  updateMaskModeButtons();
  if (placeOnFaceActive) togglePlaceOnFace(false);
  if (rotateActive) toggleRotateMode(false);
  if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
  rotateAngles = { x: 0, y: 0, z: 0 };
  rotateXInput.value = '0'; rotateYInput.value = '0'; rotateZInput.value = '0';
  exclBrushBtn.classList.remove('active');
  exclBucketBtn.classList.remove('active');
  exclBrushTypeRow.classList.add('hidden');
  exclBrushModeRow.classList.add('hidden');
  exclRadiusRow.classList.add('hidden');
  exclHardnessRow.classList.add('hidden');
  exclThresholdRow.classList.add('hidden');
  canvas.style.cursor = '';
  setExclusionOverlay(null);
  setHoverPreview(null);
  _lastHoverTriIdx = -1;
  exclCount.textContent = t('excl.initExcluded');
  _clearUndoStacks();
  if (precisionMaskingEnabled) deactivatePrecisionMasking();
  meshDiagnostics?.classList.add('hidden');
  lastFastDiag = null;
  clearDiagHighlight();
  _cylSilhouetteCanvas = null;
  _cylSilhouetteGeometry = null;
  _cylSilhouetteAnchor = null;

  const adjData = buildAdjacency(geo);
  triangleAdjacency = adjData.adjacency;
  triangleCentroids = adjData.centroids;
  triangleFaceNormals = adjData.faceNormals;
  _createPaintTree(adjData);
  autoMaskTopSurface();

  // Initial tile size / mapping configuration
  if (cylinderOptions && cylinderOptions.autoFitDim) {
    const dim = cylinderOptions.autoFitDim;
    // Set cylindrical mapping mode automatically for auto-fit
    settings.mappingMode = MODE_CYLINDRICAL;
    mappingSelect.value = String(MODE_CYLINDRICAL);
    // Align tile scale to exactly 1 panel width x height
    const tileW = Math.max(0.1, dim.widthSingle);
    const tileH = Math.max(0.1, dim.height);
    settings.scaleU = tileW; scaleUSlider.value = scaleToPos(tileW); scaleUVal.value = fmtScaleVal(tileW);
    settings.scaleV = tileH; scaleVSlider.value = scaleToPos(tileH); scaleVVal.value = fmtScaleVal(tileH);
  } else if (geo.attributes.uv) {
    settings.mappingMode = MODE_MESH_UV;
    mappingSelect.value = String(MODE_MESH_UV);
    const tileMm = _scaleAnchorMm();
    settings.scaleU  = tileMm; scaleUSlider.value = scaleToPos(tileMm); scaleUVal.value = fmtScaleVal(tileMm);
    settings.scaleV  = tileMm; scaleVSlider.value = scaleToPos(tileMm); scaleVVal.value = fmtScaleVal(tileMm);
  } else {
    if (settings.mappingMode === MODE_MESH_UV) {
      settings.mappingMode = 5; // Reset to Triplanar when switching to a non-UV preset
      mappingSelect.value = '5';
    }
    const tileMm = _defaultTileMm();
    settings.scaleU  = tileMm; scaleUSlider.value = scaleToPos(tileMm); scaleUVal.value = fmtScaleVal(tileMm);
    settings.scaleV  = tileMm; scaleVSlider.value = scaleToPos(tileMm); scaleVVal.value = fmtScaleVal(tileMm);
  }
  settings.offsetU = 0; offsetUSlider.value = 0; offsetUVal.value = 0;
  settings.offsetV = 0; offsetVSlider.value = 0; offsetVVal.value = 0;
  settings.rotation = 0; rotationSlider.value = 0; rotationVal.value = 0;
  triLimitWarning.classList.add('hidden');

  const diag = Math.sqrt(currentBounds.size.x ** 2 + currentBounds.size.y ** 2 + currentBounds.size.z ** 2);
  const defaultEdge = Math.max(0.05, Math.min(5.0, +(diag / 250).toFixed(2)));
  settings.refineLength = defaultEdge;
  refineLenSlider.value = defaultEdge;
  refineLenVal.value = defaultEdge;
  checkResolutionWarning();

  const triCount = getTriangleCount(geo);
  const mb = ((geo.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
  const sx = currentBounds.size.x.toFixed(2);
  const sy = currentBounds.size.y.toFixed(2);
  const sz = currentBounds.size.z.toFixed(2);
  _setMeshInfo(triCount, mb, sx, sy, sz);

  exportBtn.disabled = !_hasTexturedLayer();
  export3mfBtn.disabled = !_hasTexturedLayer();
  bakeBtn.disabled = !_hasTexturedLayer();
  updateSmartResBtnState();
  updateCylinderUIVisibility();
  updateStampUIVisibility();
  updatePreview();
  initModelScale(geo);
}

async function loadPresetModel(presetKey = 'cube') {
  currentModelMode = 'preset';
  currentPresetKey = presetKey;
  updateModelModeUI();

  // Update active state on preset buttons
  document.querySelectorAll('#standard-preset-btns .model-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.preset === presetKey);
  });

  if (presetKey === 'spot') {
    const objUrl = 'models/spot.obj';
    const texUrl = 'models/spot_texture.png';
    const modelName = 'spot_cow_60mm';
    const texName = 'spot_texture.png';
    try {
      const [{ geometry }, texResp] = await Promise.all([
        loadOBJFromUrl(objUrl),
        fetch(texUrl),
      ]);
      _applyLoadedPresetGeometry(geometry, modelName, null);
      if (texResp.ok) {
        const blob = await texResp.blob();
        const texFile = new File([blob], texName, { type: 'image/png' });
        const entry = await loadCustomTexture(texFile);
        entry.isCustom = true;
        entry.name = texName;
        if (colorModeToggle && !colorModeToggle.checked) {
          colorModeToggle.checked = true;
          colorModeToggle.dispatchEvent(new Event('change', { bubbles: true }));
        }
        _useCustomMap(entry, true);
      }
      if (interleavedSettings.shadingSource === 'curvature') {
        triggerCurvatureUpdate();
        updatePreview();
      }
    } catch (err) {
      console.error(`Failed to load ${presetKey} preset:`, err);
    }
    return;
  }

  if (presetKey === 'suzanne') {
    try {
      const { geometry } = await loadSTLFromUrl('models/suzanne.stl');
      _applyLoadedPresetGeometry(geometry, 'suzanne_monkey_60mm', null);
      if (interleavedSettings.shadingSource === 'curvature') {
        triggerCurvatureUpdate();
        updatePreview();
      }
    } catch (err) {
      console.error('Failed to load Suzanne preset:', err);
    }
    return;
  }

  const geo = createPresetGeometry(presetKey);
  let modelName = 'cube_50x50x50';
  let cylOptions = null;

  if (presetKey === 'cylinder') {
    modelName = 'cylinder_d80_h100';
    cylOptions = { centerX: 0, centerY: 0, radius: 40 };
  } else if (presetKey === 'bowl') {
    modelName = 'bowl_d80_h45';
    cylOptions = { centerX: 0, centerY: 0, radius: 40 };
  }

  _applyLoadedPresetGeometry(geo, modelName, cylOptions);
  if (interleavedSettings.shadingSource === 'curvature') {
    triggerCurvatureUpdate();
    updatePreview();
  }
}

function loadAutoFitModel() {
  currentModelMode = 'autofit';
  updateModelModeUI();

  const imgW = activeMapEntry ? (activeMapEntry.width || 1000) : 1000;
  const imgH = activeMapEntry ? (activeMapEntry.height || 1000) : 1000;

  const dim = computeAutoFitDimensions({
    imageWidth: imgW,
    imageHeight: imgH,
    targetHeight: autoFitHeight,
    repeatCount: autoFitRepeat,
    shape: autoFitShape,
    n: autoFitNgon,
  });

  updateAutoFitInfo(dim);

  let geo = null;
  let modelName = 'autofit';

  if (autoFitShape === 'cylinder') {
    geo = createCylinderGeometry({ radius: dim.radius, height: dim.height });
    modelName = `cylinder_autofit_h${dim.height}_r${Math.round(dim.radius)}`;
  } else if (autoFitShape === 'bowl') {
    geo = createBowlGeometry({ outerRadius: dim.radius, height: dim.height });
    modelName = `bowl_autofit_h${dim.height}_r${Math.round(dim.radius)}`;
  } else if (autoFitShape === 'ngon') {
    geo = createNgonPrismGeometry({ n: dim.n, radius: dim.radius, height: dim.height });
    modelName = `ngon_${dim.n}_autofit_h${dim.height}`;
  }

  if (!geo) return;

  _applyLoadedPresetGeometry(geo, modelName, {
    centerX: 0,
    centerY: 0,
    radius: dim.radius,
    autoFitDim: dim,
  });
}

function switchModelMode(mode) {
  currentModelMode = mode;
  updateModelModeUI();
  if (mode === 'autofit') {
    loadAutoFitModel();
  } else {
    loadPresetModel(currentPresetKey);
  }
}

function updateModelModeUI() {
  if (modelModeTabs) {
    modelModeTabs.querySelectorAll('.model-mode-tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.mode === currentModelMode);
    });
  }

  if (currentModelMode === 'autofit') {
    if (standardPresetBtns) standardPresetBtns.classList.add('hidden');
    if (autofitControls) autofitControls.classList.remove('hidden');
  } else {
    if (standardPresetBtns) standardPresetBtns.classList.remove('hidden');
    if (autofitControls) autofitControls.classList.add('hidden');
  }

  // Update auto-fit shape buttons
  document.querySelectorAll('.autofit-shape-btns .model-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.autofitShape === autoFitShape);
  });

  // Toggle n-gon sides field
  if (autofitNgonField) {
    autofitNgonField.style.display = (autoFitShape === 'ngon') ? '' : 'none';
  }
}

function unlockAutoFitMode() {
  autoFitUnlocked = true;
  if (secretModeTrigger) secretModeTrigger.classList.add('active');
  if (modelModeTabs) modelModeTabs.classList.remove('hidden');
  document.querySelectorAll('.secret-preset-btn').forEach(btn => btn.classList.remove('hidden'));
}

function toggleSecretMode() {
  autoFitUnlocked = !autoFitUnlocked;
  if (secretModeTrigger) secretModeTrigger.classList.toggle('active', autoFitUnlocked);
  if (modelModeTabs) modelModeTabs.classList.toggle('hidden', !autoFitUnlocked);
  document.querySelectorAll('.secret-preset-btn').forEach(btn => btn.classList.toggle('hidden', !autoFitUnlocked));
  if (!autoFitUnlocked && currentModelMode === 'autofit') {
    switchModelMode('preset');
  }
}

function loadDefaultCube() {
  loadPresetModel('cube');
}

// Import-progress bar (STEP tessellation runs in a worker and can take a
// while on real CAD parts; every other format parses too fast to need this).
function _setImportProgress(stage, fraction) {
  const pct = Math.round(fraction * 100);
  importProgBar.style.width = `${pct}%`;
  importProgPct.textContent = `${pct}%`;
  importProgLbl.textContent = t(stage === 'parse' ? 'progress.stepParse' : 'progress.stepTessellate');
}

// ── STEP import dialog ──────────────────────────────────────────────────────
// Dropping a .step file opens a settings popup first: quality presets that
// scale meshStep's size-adaptive auto tolerances, or Custom with the three
// main tolerances exposed (Fusion-style naming). To change the settings
// later, reload the file — the dialog opens on every STEP import.

let _stepDialogFile = null; // File pending import while the dialog is open
let _stepAutoTol    = null; // { surfaceDeviation, maxEdge } from the worker's size estimate
let _stepEstimateSeq = 0;   // ignores stale estimate responses after reopen/close

function _stepSelectedPreset() {
  return document.querySelector('input[name="step-preset"]:checked').value;
}

// Reflect the effective tolerances into the fields; editable only for Custom.
function _stepUpdateFields() {
  const preset = _stepSelectedPreset();
  const custom = preset === 'custom';
  stepSurfaceDev.disabled = stepNormalDev.disabled = stepMaxEdge.disabled = !custom;
  if (!custom) {
    const tol = resolveStepSettings(_stepAutoTol, { preset });
    stepSurfaceDev.value = +tol.surfaceDeviation.toPrecision(3);
    stepNormalDev.value  = +tol.normalDeviation.toPrecision(3);
    stepMaxEdge.value    = +tol.maxEdge.toPrecision(3);
  }
}

function openStepDialog(file) {
  _stepDialogFile = file;
  _stepAutoTol = null;
  stepModelSize.textContent = '';
  document.querySelector('input[name="step-preset"][value="standard"]').checked = true;
  _stepUpdateFields();
  stepOverlay.classList.remove('hidden');
  trapFocus(stepOverlay);

  // Probe the model size in the worker (also warms it up for the import) and
  // fill in the real auto tolerances once known.
  const mySeq = ++_stepEstimateSeq;
  file.text()
    .then((text) => estimateStep(text))
    .then((r) => {
      if (mySeq !== _stepEstimateSeq || !r) return;
      _stepAutoTol = r.auto;
      if (r.est) stepModelSize.textContent = t('step.modelSize', { d: r.est.diag.toFixed(1) });
      if (_stepSelectedPreset() !== 'custom') _stepUpdateFields();
    })
    .catch(() => {});
}

function closeStepDialog() {
  _stepEstimateSeq++;
  _stepDialogFile = null;
  stepOverlay.classList.add('hidden');
}

let _importSeq = 0; // guards the shared progress bar against superseded imports

async function handleModelFile(file, stepSettings = null) {
  const isStep = /\.(step|stp)$/i.test(file.name);
  // A STEP file without chosen settings goes through the import dialog first;
  // the dialog's Import button re-enters here with settings resolved.
  if (isStep && !stepSettings) {
    openStepDialog(file);
    return;
  }
  _undoApplyDepth++;
  const mySeq = ++_importSeq;
  if (isStep) {
    _setImportProgress('parse', 0);
    importProgress.classList.remove('hidden');
  }
  try {
    const { geometry, bounds, nanCount, degenerateCount, originOffset, step, textureEntry, modelName } = await loadModelFile(file, { settings: stepSettings, onProgress: _setImportProgress });
    if (mySeq !== _importSeq) {
      geometry.dispose();
      return;
    }

    // Invalidate any in-flight async operations tied to the previous model
    precisionToken++;
    dispPreviewToken++;
    exportToken++;
    diagToken++;

    const prevGeo = currentGeometry;
    const shownGeo = getCurrentMesh()?.geometry;
    currentGeometry = geometry;
    if (prevGeo && prevGeo !== shownGeo && prevGeo !== geometry) {
      prevGeo.dispose();
    }
    document.querySelectorAll('.model-preset-btn').forEach(btn => btn.classList.remove('active'));
    currentPresetKey = null;
    currentBounds   = bounds;
    currentPoseRot   = new THREE.Quaternion();
    currentPoseTrans = originOffset ? originOffset.clone().negate() : new THREE.Vector3(); // mem = orig − centre
    currentStlName = modelName || file.name.replace(/\.(stl|obj|3mf|step|stp|zip)$/i, '');
    const _extMatch = file.name.match(/\.(stl|obj|3mf|step|stp|zip)$/i);
    currentStlExt   = _extMatch ? _extMatch[0].toLowerCase() : '';
    checkAmplitudeWarning();

    // Surface the STEP conversion verdict without blocking the user.
    if (step && step.diagnostics && !step.diagnostics.ok) {
      const d = step.diagnostics;
      console.warn(
        `STEP conversion imperfect: ${d.openEdges} open edges, ${d.nonManifoldEdges} non-manifold edges, ` +
        `${d.facesDropped} faces dropped, ${d.facesSkipped} faces skipped`, d.warnings);
    }

    // Log (but don't block the user with an alert) if bad triangles were
    // silently removed during load — this is non-critical; the all-invalid
    // case is already thrown as an error by validateAndCleanGeometry.
    const removedCount = (nanCount ?? 0) + (degenerateCount ?? 0);
    if (removedCount > 0) {
      console.warn(`Removed ${nanCount} NaN and ${degenerateCount} degenerate triangles at load time`);
    }

    // Dispose old preview material and reset state for the new mesh
    if (previewMaterial) {
      previewMaterial.dispose();
      previewMaterial = null;
    }

    if (currentGeometry.attributes.uv) {
      settings.mappingMode = MODE_MESH_UV;
      const tileMm = _scaleAnchorMm();
      settings.scaleU  = tileMm; scaleUSlider.value = scaleToPos(tileMm); scaleUVal.value = fmtScaleVal(tileMm);
      settings.scaleV  = tileMm; scaleVSlider.value = scaleToPos(tileMm); scaleVVal.value = fmtScaleVal(tileMm);
      settings.offsetU = 0; offsetUSlider.value = 0; offsetUVal.value = 0;
      settings.offsetV = 0; offsetVSlider.value = 0; offsetVVal.value = 0;
      settings.rotation = 0; rotationSlider.value = 0; rotationVal.value = 0;
    } else if (settings.mappingMode === MODE_MESH_UV) {
      settings.mappingMode = 5;
    }
    mappingSelect.value = String(settings.mappingMode);
    capAngleRow.style.display = settings.mappingMode === 3 ? '' : 'none';

    // Fresh model → reset cylinder axis to AABB defaults so the gizmo lands on
    // a sensible starting point. (Project snapshot restore overrides this
    // afterwards if it has explicit cylinderCenterX/Y/radius values.)
    settings.cylinderCenterX = null;
    settings.cylinderCenterY = null;
    settings.cylinderRadius  = null;
    settings.stampCenterX = settings.stampCenterY = settings.stampCenterZ = null;
    settings.stampNormalX = settings.stampNormalY = settings.stampNormalZ = null;
    _cylSilhouetteCanvas = null;
    _cylSilhouetteGeometry = null;
    _cylSilhouetteAnchor = null;
    updateCylinderUIVisibility();
    updateStampUIVisibility();

    // Show mesh with a default material until a map is activated below. Use
    // currentGeometry (not the destructured `geometry`) since the input-clean
    // pass above may have replaced it with a regularized copy.
    loadGeometry(currentGeometry);
    dropHint.classList.add('hidden');

    // Reset displacement preview for the new mesh
    if (dispPreviewGeometry) { dispPreviewGeometry.dispose(); dispPreviewGeometry = null; }
    settings.useDisplacement = false;
    dispPreviewToggle.checked = false;

    // Reset precision masking for the new mesh
    if (precisionGeometry) { precisionGeometry.dispose(); precisionGeometry = null; }
    precisionParentMap  = null;
    precisionEdgeLength = null;
    precisionCentroids  = null;
    precisionFaceNormals = null;
    precisionAdjacency  = null;
    precisionMaskingEnabled = false;
    precisionMaskingToggle.checked = false;
    precisionStatus.textContent = '';
    precisionOutdated.classList.add('hidden');
    precisionRefreshBtn.classList.add('hidden');
    precisionWarning.classList.add('hidden');
    precisionMaskingRow.classList.add('hidden');

    // Reset mesh diagnostics for the new mesh
    meshDiagnostics.classList.add('hidden');
    meshDiagAdvanced.classList.add('hidden');
    lastFastDiag = null;
    lastAdvancedDiag = null;
    clearDiagHighlight();

    // Reset exclusion state for the new mesh
    _dropPaintGeometry();
    paintTree         = null;
    excludedFaces     = new Set();
    precisionExcludedFaces = new Set();
    exclusionTool     = null;
    eraseMode         = false;
    isPainting        = false;
    // Exclude reverts to the neutral (unhighlighted) default; include-only
    // persists across loads and stays highlighted.
    maskModeChosen    = selectionMode;
    updateMaskModeButtons();
    if (placeOnFaceActive) togglePlaceOnFace(false);
    if (rotateActive) toggleRotateMode(false);
    if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
    rotateAngles = { x: 0, y: 0, z: 0 };
    rotateXInput.value = '0'; rotateYInput.value = '0'; rotateZInput.value = '0';
    exclBrushBtn.classList.remove('active');
    exclBucketBtn.classList.remove('active');
    exclBrushTypeRow.classList.add('hidden');
    exclBrushModeRow.classList.add('hidden');
    exclRadiusRow.classList.add('hidden');
    exclHardnessRow.classList.add('hidden');
    exclThresholdRow.classList.add('hidden');
    canvas.style.cursor = '';
    setExclusionOverlay(null);
    setHoverPreview(null);
    _lastHoverTriIdx = -1;
    exclCount.textContent = t('excl.initExcluded');
    // Build adjacency data for brush/bucket tools (synchronous; fast enough for
    // typical STL sizes processed by this tool)
    const adjData = buildAdjacency(currentGeometry);
    triangleAdjacency = adjData.adjacency;
    triangleCentroids = adjData.centroids;
    triangleFaceNormals = adjData.faceNormals;
    _createPaintTree(adjData);
    updateMeshDiagnostics(adjData, currentGeometry.attributes.position.count / 3);
    autoMaskTopSurface();

    // Carry scale, offset, rotation, and all other tuning across model swaps —
    // they're normalized to the bounding box so they apply meaningfully to the
    // new mesh. Output resolution is the one exception: it's recomputed below
    // from the new model's diagonal so a default-sized edge length still makes
    // sense whether the user just loaded a thumb-sized part or a 1m piece.
    triLimitWarning.classList.add('hidden');

    // Default edge length = 1/250 of the bounding box diagonal
    const diag = Math.sqrt(bounds.size.x ** 2 + bounds.size.y ** 2 + bounds.size.z ** 2);
    const defaultEdge = Math.max(0.05, Math.min(5.0, +(diag / 250).toFixed(2)));
    settings.refineLength = defaultEdge;
    refineLenSlider.value = defaultEdge;
    refineLenVal.value = defaultEdge;
    checkResolutionWarning();

    const triCount = getTriangleCount(currentGeometry);
    const mb = ((currentGeometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
    const sx = bounds.size.x.toFixed(2);
    const sy = bounds.size.y.toFixed(2);
    const sz = bounds.size.z.toFixed(2);
    _setMeshInfo(triCount, mb, sx, sy, sz);

    // Activate bundled zip texture or default preset AFTER loadGeometry & mask setup
    // so previewMaterial is created and bound onto the final mesh without being overwritten.
    if (textureEntry) {
      _useCustomMap(textureEntry, true);
      const texFile = textureEntry.file || file;
      gallery.rememberUpload(texFile, textureEntry.fullCanvas).then((id) => {
        if (id) {
          textureEntry.customId = id;
          if (activeMapEntry === textureEntry) gallery.markActiveCustom(id);
        }
      }).catch(() => {});
      if (colorModeToggle && !colorModeToggle.checked) {
        colorModeToggle.checked = true;
        colorModeToggle.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (colorPreviewToggle && !colorPreviewToggle.checked) {
        colorPreviewToggle.checked = true;
        colorPreviewToggle.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (!activeMapEntry && !_isProceduralColorActive() && PRESETS.length > 0) {
      const idx = PRESETS.findIndex(p => p != null);
      if (idx >= 0) {
        selectPreset(idx, true);
      }
    }

    exportBtn.disabled = !_hasTexturedLayer();
    export3mfBtn.disabled = !_hasTexturedLayer();
    bakeBtn.disabled = !_hasTexturedLayer();
    updateSmartResBtnState();
    updatePreview();
    initModelScale(currentGeometry);
  } catch (err) {
    // A superseded STEP import (user dropped another file mid-tessellation)
    // is not a failure — the newer load owns the UI now.
    if (!err || !err.stepCancelled) {
      console.error('Failed to load model:', err);
      alert(t('alerts.loadFailed', { msg: err.message }));
    }
  } finally {
    if (isStep && mySeq === _importSeq) importProgress.classList.add('hidden');
    _undoApplyDepth--;
    // Mask indices reference the freshly-loaded triangle set, so any prior
    // history is meaningless for the new geometry.
    _clearUndoStacks();
  }
}

// ── Live preview ──────────────────────────────────────────────────────────────

function checkAmplitudeWarning() {
  if (!currentBounds) return;
  const minDim = Math.min(currentBounds.size.x, currentBounds.size.y, currentBounds.size.z);
  const danger = settings.textureHeight > minDim * 0.1;
  amplitudeWarning.classList.toggle('hidden', !danger);
  amplitudeSlider.classList.toggle('amp-danger', danger);
  amplitudeVal.classList.toggle('amp-danger', danger);
}

// Shell colours — evenly spaced hues, high saturation
const SHELL_COLORS = [0xe6194b, 0x3cb44b, 0x4363d8, 0xf58231, 0x911eb4, 0x42d4f4, 0xf032e6, 0xbfef45, 0xfabed4, 0xdcbeff, 0x9a6324, 0x800000, 0xaaffc3, 0x808000, 0x000075, 0xa9a9a9];

/**
 * Determine the worst severity across fast + advanced diagnostics and apply it
 * to the popup container.  'error' > 'warn' > 'ok'.
 */
function applyDiagSeverity() {
  let severity = 'ok';
  if (lastFastDiag) {
    if (lastFastDiag.openEdges > 0 || lastFastDiag.nonManifoldEdges > 0) severity = 'error';
    else if (lastFastDiag.shellCount > 1 && severity !== 'error') severity = 'warn';
  }
  if (lastAdvancedDiag) {
    if (lastAdvancedDiag.intersectingPairs > 0) severity = 'error';
    else if (lastAdvancedDiag.overlappingPairs > 0 && severity !== 'error') severity = 'warn';
  }
  meshDiagnostics.classList.remove('diag-ok', 'diag-warn', 'diag-error');
  meshDiagnostics.classList.add('diag-' + severity);
  meshDiagnostics.classList.toggle('diag-corner-tr', severity !== 'ok');
}

function clearDiagHighlight() {
  clearDiagOverlays();
  activeDiagHighlight = null;
  // Reset all toggle buttons in the popup
  meshDiagnostics.querySelectorAll('.diag-show-btn').forEach(btn => {
    btn.textContent = t('diag.show');
  });
}

function toggleDiagHighlight(kind) {
  if (activeDiagHighlight === kind) {
    clearDiagHighlight();
    return;
  }
  clearDiagOverlays();
  activeDiagHighlight = kind;

  // Reset all buttons then mark the active one
  meshDiagnostics.querySelectorAll('.diag-show-btn').forEach(btn => {
    btn.textContent = (btn.dataset.kind === kind) ? t('diag.hide') : t('diag.show');
  });

  if (!currentGeometry) return;

  if (kind === 'openEdges' || kind === 'nonManifold') {
    const edgeData = getEdgePositions(currentGeometry);
    const positions = kind === 'openEdges' ? edgeData.open : edgeData.nonManifold;
    setDiagEdges(positions, 0xff0000);
  } else if (kind === 'shells') {
    const shellIds = getShellAssignments(triangleAdjacency, currentGeometry.attributes.position.count / 3);
    const shellCount = lastFastDiag ? lastFastDiag.shellCount : 0;
    const srcPos = currentGeometry.attributes.position.array;
    const srcNrm = currentGeometry.attributes.normal ? currentGeometry.attributes.normal.array : null;
    const triCount = srcPos.length / 9;

    for (let s = 0; s < shellCount; s++) {
      // Count triangles in this shell
      let count = 0;
      for (let tt = 0; tt < triCount; tt++) if (shellIds[tt] === s) count++;
      const outPos = new Float32Array(count * 9);
      const outNrm = srcNrm ? new Float32Array(count * 9) : null;
      let dst = 0;
      for (let tt = 0; tt < triCount; tt++) {
        if (shellIds[tt] !== s) continue;
        const src = tt * 9;
        outPos.set(srcPos.subarray(src, src + 9), dst);
        if (outNrm) outNrm.set(srcNrm.subarray(src, src + 9), dst);
        dst += 9;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
      if (outNrm) geo.setAttribute('normal', new THREE.BufferAttribute(outNrm, 3));
      addDiagFaces(geo, SHELL_COLORS[s % SHELL_COLORS.length], 0.55);
    }
  } else if (kind === 'intersects' && lastAdvancedDiag && lastAdvancedDiag.intersectFaces) {
    const geo = buildExclusionOverlayGeo(currentGeometry, lastAdvancedDiag.intersectFaces);
    addDiagFaces(geo, 0xff0000, 0.7, true);
  } else if (kind === 'overlaps' && lastAdvancedDiag && lastAdvancedDiag.overlapFaces) {
    const geo = buildExclusionOverlayGeo(currentGeometry, lastAdvancedDiag.overlapFaces);
    addDiagFaces(geo, 0xf59e0b, 0.7);
  }
}

/**
 * Build a single issue line element with a "Show" toggle button.
 * @param {string} text  – the issue description
 * @param {string} kind  – highlight kind key
 * @returns {HTMLElement}
 */
function makeDiagLine(text, kind) {
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;gap:8px';
  const span = document.createElement('span');
  span.textContent = '\u26a0 ' + text;
  const btn = document.createElement('button');
  btn.className = 'diag-show-btn';
  btn.dataset.kind = kind;
  btn.textContent = activeDiagHighlight === kind ? t('diag.hide') : t('diag.show');
  btn.addEventListener('click', () => toggleDiagHighlight(kind));
  row.appendChild(span);
  row.appendChild(btn);
  return row;
}

function renderFastDiag(diag) {
  meshDiagFast.innerHTML = '';

  if (diag.openEdges === 0 && diag.nonManifoldEdges === 0 && diag.shellCount <= 1) {
    meshDiagFast.textContent = t('diag.meshOk');
  } else {
    if (diag.openEdges > 0)
      meshDiagFast.appendChild(makeDiagLine(t('diag.openEdges', { n: diag.openEdges }), 'openEdges'));
    if (diag.nonManifoldEdges > 0)
      meshDiagFast.appendChild(makeDiagLine(t('diag.nonManifoldEdges', { n: diag.nonManifoldEdges }), 'nonManifold'));
    if (diag.shellCount > 1)
      meshDiagFast.appendChild(makeDiagLine(t('diag.multipleShells', { n: diag.shellCount }), 'shells'));
    const tip = document.createElement('div');
    tip.style.cssText = 'margin-top:4px;opacity:0.8;font-size:10px';
    tip.innerHTML = tHtml('diag.recommendFix');
    meshDiagFast.appendChild(tip);
  }
  applyDiagSeverity();
}

function renderAdvancedDiag(results) {
  meshDiagAdvanced.innerHTML = '';

  if (results.intersectingPairs === 0 && results.overlappingPairs === 0) {
    meshDiagAdvanced.textContent = t('diag.advancedOk');
  } else {
    if (results.intersectingPairs > 0)
      meshDiagAdvanced.appendChild(makeDiagLine(t('diag.intersectingTris', { n: results.intersectingPairs }), 'intersects'));
    if (results.overlappingPairs > 0)
      meshDiagAdvanced.appendChild(makeDiagLine(t('diag.overlappingTris', { n: results.overlappingPairs }), 'overlaps'));
    const tip = document.createElement('div');
    tip.style.cssText = 'margin-top:4px;opacity:0.8;font-size:10px';
    tip.innerHTML = tHtml('diag.recommendFix');
    meshDiagAdvanced.appendChild(tip);
  }
  applyDiagSeverity();
}

function updateMeshDiagnostics(adjData, triCount) {
  lastFastDiag = runFastDiagnostics(adjData, triCount);
  lastAdvancedDiag = null;
  clearDiagHighlight();
  renderFastDiag(lastFastDiag);

  meshDiagnostics.classList.remove('hidden');
  meshDiagAdvanced.classList.add('hidden');
  meshDiagRunBtn.disabled = false;
}

function checkResolutionWarning() {
  if (!currentBounds) return;
  const diag = Math.sqrt(
    currentBounds.size.x ** 2 +
    currentBounds.size.y ** 2 +
    currentBounds.size.z ** 2
  );
  const tooCoarse = settings.refineLength > diag / 100;
  resolutionWarning.classList.toggle('hidden', !tooCoarse);
  refineLenSlider.classList.toggle('res-warn', tooCoarse);
  refineLenVal.classList.toggle('res-warn', tooCoarse);
}

/**
 * Smart resolution: pick a refineLength based on the active texture's detail
 * and the model's surface area, capped to fit the triangle budget.  Run on
 * demand (button) so the result reflects the most up-to-date texture, mapping,
 * and geometry — i.e. the state the export pipeline will actually consume.
 */
function applySmartResolution() {
  if (!currentGeometry || !currentBounds || !activeMapEntry) return;
  // Use the smoothing-blurred ImageData when textureSmoothing > 0 — that's
  // the data the export pipeline actually samples, and a heavily blurred
  // texture has lower gradients → lower PPE → coarser recommended edge.
  const effective = getEffectiveMapEntry() || activeMapEntry;
  const result = computeSmartResolution({
    geometry: currentGeometry,
    bounds:   currentBounds,
    settings,
    texture:  effective,
  });
  if (!result) return;

  // Apply both values together.  Resolution and max-tri are a matched pair —
  // both are derived from the texture / amplitude / surface area, and the
  // chosen edge assumes decimation will land near `recommendedMaxTri`.
  // Setting them in lockstep means clicking Smart twice is idempotent.
  const d = result.diagnostics;
  settings.refineLength = result.edge;
  refineLenSlider.value = result.edge;
  refineLenVal.value    = result.edge;
  checkResolutionWarning();

  // Set max-tri via the slider's existing input event so settings.maxTriangles
  // and the displayed label stay consistent with all other slider drag paths.
  maxTriSlider.value = d.recommendedMaxTri;
  maxTriSlider.dispatchEvent(new Event('input', { bubbles: true }));

  const maxLabel = formatM(d.recommendedMaxTri);
  const clampedNote = d.budgetClamped
    ? ` <span class="clamped">[${t('ui.smartResBudgetCapped')}]</span>`
    : '';
  smartResInfo.innerHTML = tHtml('ui.smartResInfo', {
    edge: result.edge.toFixed(2),
    ppe:  d.pixelsPerEdge.toFixed(1),
    pix:  d.pixMm.toFixed(3),
    area: (d.surfaceArea / 100).toFixed(0),  // cm²
    tris: maxLabel,
  }) + clampedNote;
  smartResInfo.classList.remove('hidden');
}

function updateFooterAndSectionSummaries() {
  const resText = `${Number(settings.refineLength || 1).toFixed(2)}mm · ${(Number(settings.maxTriangles || 750000) / 1e6).toFixed(2)}M`;
  const footerSummary = document.getElementById('footer-res-summary');
  if (footerSummary) footerSummary.textContent = resText;

  // Dynamic primary emphasis & disabled sync on export buttons based on Color Mode ON/OFF
  const colorOn = !!(colorModeToggle && colorModeToggle.checked);
  const singleTrigger = document.getElementById('export-single-trigger');
  if (singleTrigger) {
    singleTrigger.disabled = !!(exportBtn.disabled && export3mfBtn.disabled);
    singleTrigger.classList.toggle('export-btn-primary', !colorOn);
  }
  if (exportMultiColor3mfBtn) {
    exportMultiColor3mfBtn.classList.toggle('export-btn-primary', colorOn);
  }

  // Section summary badges
  const setBadge = (id, text) => {
    const el = document.querySelector(`.section-summary-badge[data-summary-for="${id}"]`);
    if (el) el.textContent = text;
  };
  if (mappingSelect && mappingSelect.selectedOptions[0]) {
    setBadge('section-projection', mappingSelect.selectedOptions[0].textContent.trim());
  }
  setBadge('section-displacement', `${Number(settings.amplitude ?? 0.5).toFixed(2)}mm`);
  setBadge('section-transform', `${Math.round(settings.scaleU ?? 25)}×${Math.round(settings.scaleV ?? 25)}mm`);
  const maskParts = [];
  if (settings.topAngleLimit > 0) maskParts.push(`Top ${settings.topAngleLimit}°`);
  if (excludedFaces && excludedFaces.size > 0) maskParts.push(`${excludedFaces.size}f`);
  setBadge('section-masking', maskParts.length ? maskParts.join(' · ') : 'None');
  setBadge('section-export', resText);
  const flatTopAngleBadge = document.getElementById('color-flat-top-angle-badge');
  if (flatTopAngleBadge) {
    flatTopAngleBadge.textContent = `${settings.topAngleLimit ?? 0}°`;
  }
}

function updateSmartResBtnState() {
  const isDisabled = !(currentGeometry && activeMapEntry);
  if (smartResBtn) smartResBtn.disabled = isDisabled;
  const footerBtn = document.getElementById('footer-smart-res-btn');
  if (footerBtn) footerBtn.disabled = isDisabled;
  updateFooterAndSectionSummaries();
}

if (smartResBtn) smartResBtn.addEventListener('click', applySmartResolution);

/**
 * Set (or update) the `faceMask` vertex attribute on a geometry.
 * 1.0 = textured, 0.0 = user-excluded.  Angle masking stays in the shader.
 *
 * Always creates a fresh Float32BufferAttribute so that Three.js allocates a
 * new WebGL buffer and uploads the current data.  This avoids subtle buffer-
 * caching issues where in-place array edits + needsUpdate could keep stale
 * GPU data on some drivers.
 */
function updateFaceMask(geometry, { forceFalloff = false } = {}) {
  if (!geometry) return;
  const posCount = geometry.attributes.position.count;
  const slots = _layerSlots();

  // Per-slot coverage on this geometry's corners (null = fully textured) and
  // per-face user-mask flags (null = none) for the falloff passes.
  const covers = [], hards = [];
  let activeSlot = -1;
  for (const { index, isActive } of slots) {
    if (isActive) activeSlot = covers.length;
    const r = _layerCoverOn(index, geometry);
    covers.push(r.cover);
    hards.push(r.hardMasked);
  }

  const maskAttr = _ensureAttr(geometry, 'layerMask', posCount, 4, 0.0);
  const maskSig = `${slots.map(s => `${s.index}:${s.isActive ? 1 : 0}:${selectionMode ? 1 : 0}:${layers[s.index]?.includeOnly ? 1 : 0}`).join('|')}|${paintTree ? paintTree.paintVersion : 0}|${paintTree ? paintTree.structureVersion : 0}|${excludedFaces.size}`;
  if (geometry._lastLayerMaskSig !== maskSig) {
    geometry._lastLayerMaskSig = maskSig;
    const m = maskAttr.array;
    const nSlots = covers.length;
    for (let i = 0; i < posCount; i++) {
      const o = i * 4;
      for (let k = 0; k < 4; k++) {
        const c = covers[k];
        m[o + k] = k < nSlots ? (c ? c[i] : 1) : 0;
      }
    }
    maskAttr.needsUpdate = true;
  }

  // Ensure faceNormal attribute exists (needed by shader for angle masking).
  // For the original geometry normal == faceNormal; for subdivided geometry
  // addFaceNormals() is called after subdivision, but guard here in case the
  // attribute is still missing.
  if (!geometry.attributes.faceNormal) {
    addFaceNormals(geometry);
  }

  // Ensure falloff attributes exist so the shader doesn't read 0.0 for missing
  // attributes (which would make every weight 0 → entire model appears masked).
  // This matters when a fresh geometry is displayed while the masking tool is
  // active (e.g. a freshly flattened paint mesh) because the expensive recomputation
  // below is intentionally skipped during active masking.
  const falloffAttr = _ensureAttr(geometry, 'layerFalloff', posCount, 4, 1.0);
  const typeAttr    = _ensureAttr(geometry, 'boundaryMaskTypeAttr', posCount, 1, 1.0);

  // Skip expensive per-vertex falloff and boundary edge recomputation while
  // actively masking; both will be recalculated when the masking tool is
  // deactivated (in setExclusionTool → updateFaceMask with exclusionTool=null).
  if (forceFalloff || (!exclusionTool && (_falloffDirty || geometry !== _falloffGeometry))) {
    const f = falloffAttr.array;
    f.fill(1.0);
    typeAttr.array.fill(1.0);
    for (let k = 0; k < slots.length; k++) {
      const { index, isActive } = slots[k];
      const ls = isActive ? settings : layers[index].settings;
      const dist = ls.boundaryFalloff ?? 0;
      if (dist <= 0) continue;
      const r = computeBoundaryFalloff(geometry, hards[k], dist, ls.boundaryFalloffCurve);
      if (!r) continue;
      for (let i = 0; i < posCount; i++) f[i * 4 + k] = r.falloff[i];
      if (isActive) typeAttr.array.set(r.maskType);
    }
    falloffAttr.needsUpdate = true;
    typeAttr.needsUpdate = true;
    if (!exclusionTool) computeBoundaryEdges(geometry, activeSlot >= 0 ? hards[activeSlot] : null, settings.boundaryFalloff ?? 0);
    _falloffDirty = false;
    _falloffGeometry = geometry;
  }
  syncBoundaryEdgeUniforms();
  requestRender();
}

/**
 * Set the boundary-falloff transition curve, sync the segmented buttons, and
 * refresh the preview. Mirrors displacement.js and the fragment shader in
 * previewMaterial.js — all three must use the same curve definitions.
 */
function setFalloffCurve(mode) {
  if (!(mode in falloffCurveButtons)) mode = 'linear';
  settings.boundaryFalloffCurve = mode;
  for (const [m, btn] of Object.entries(falloffCurveButtons)) {
    btn.classList.toggle('active', m === mode);
    btn.setAttribute('aria-pressed', String(m === mode));
  }
  _falloffDirty = true;
  updatePreview();
}

/** Shape the linear 0→1 falloff ramp per the given curve (default: the active layer's). */
function applyFalloffCurve(t, mode = settings.boundaryFalloffCurve) {
  if (mode === 'scurve') return t * t * (3 - 2 * t);
  if (mode === 'ease')   return t * t;
  return t;
}

/**
 * Per-vertex boundary falloff for one layer on `geometry`. Vertices near the
 * boundary between masked and non-masked regions get values ramping from 0
 * (at boundary) to 1 (at or beyond `falloff` distance).
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {Uint8Array|null}      userMaskedFaces – 1 per user-masked triangle on `geometry`
 * @param {number}               falloff         – distance in mm
 * @param {string}               curve           – 'linear' | 'scurve' | 'ease'
 * @returns {{ falloff: Float32Array, maskType: Float32Array } | null}
 */
function computeBoundaryFalloff(geometry, userMaskedFaces, falloff, curve) {
  const posAttr = geometry.attributes.position;
  const posCount = posAttr.count;
  const triCount = posCount / 3;
  if (!(falloff > 0)) return null;

  // Compute per-face combined mask (angle masking + user exclusion).
  // Mirrors the vertex shader logic so the preview boundary matches export.
  const faceNrmAttr = geometry.attributes.faceNormal;
  const faceMask = new Float32Array(triCount); // 0 = masked, 1 = textured
  const isUserMasked = new Uint8Array(triCount); // 1 if user-excluded
  for (let t = 0; t < triCount; t++) {
    if (userMaskedFaces && userMaskedFaces[t]) { faceMask[t] = 0; isUserMasked[t] = 1; continue; }

    let angleMask = 1.0;
    if (faceNrmAttr) {
      const fnz = faceNrmAttr.getZ(t * 3);
      const fnx = faceNrmAttr.getX(t * 3);
      const fny = faceNrmAttr.getY(t * 3);
      const len = Math.sqrt(fnx * fnx + fny * fny + fnz * fnz);
      const nz = len > 1e-6 ? fnz / len : 0;
      const surfaceAngle = Math.acos(Math.min(1, Math.abs(nz))) * (180 / Math.PI);
      if (nz < 0 && settings.bottomAngleLimit >= 1)
        angleMask = surfaceAngle > settings.bottomAngleLimit ? 1.0 : 0.0;
      if (nz >= 0 && settings.topAngleLimit >= 1)
        angleMask = Math.min(angleMask, surfaceAngle > settings.topAngleLimit ? 1.0 : 0.0);
    }
    faceMask[t] = angleMask;
  }

  // Weld vertices to unique-position ids and accumulate per-id areas.
  // Arrays are pre-sized to posCount (upper bound on unique count); extra
  // tail slots stay unused — same pattern as displacement.js.
  const QUANT = 1e4;
  const weldMap = new QuantizedPointMap(QUANT, Math.min(posCount, 1 << 22));
  let nUnique = 0;
  const vertId = new Uint32Array(posCount);
  const idPosX = new Float64Array(posCount);  // first-occurrence position per id
  const idPosY = new Float64Array(posCount);
  const idPosZ = new Float64Array(posCount);
  const maskedArea   = new Float64Array(posCount);
  const totalArea    = new Float64Array(posCount);
  const userMaskArea = new Float64Array(posCount);
  const tmpV = new THREE.Vector3();
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    vA.fromBufferAttribute(posAttr, t * 3);
    vB.fromBufferAttribute(posAttr, t * 3 + 1);
    vC.fromBufferAttribute(posAttr, t * 3 + 2);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fn.crossVectors(e1, e2);
    const area = fn.length();
    const masked = faceMask[t] < 0.5;

    for (let v = 0; v < 3; v++) {
      tmpV.fromBufferAttribute(posAttr, t * 3 + v);
      const id = weldMap.getOrSet(tmpV.x, tmpV.y, tmpV.z, nUnique);
      if (weldMap.inserted) {
        nUnique++;
        idPosX[id] = tmpV.x; idPosY[id] = tmpV.y; idPosZ[id] = tmpV.z;
      }
      vertId[t * 3 + v] = id;
      if (masked) maskedArea[id] += area;
      totalArea[id] += area;
      // Track user-mask area per position to classify boundary type
      if (isUserMasked[t]) userMaskArea[id] += area;
    }
  }

  // Boundary positions: shared between masked and non-masked faces.
  // Each entry: [x, y, z, maskType] where maskType 0 = user, 1 = angle.
  const boundaryPositions = [];
  for (let id = 0; id < nUnique; id++) {
    const frac = totalArea[id] > 0 ? maskedArea[id] / totalArea[id] : 0;
    if (frac > 0 && frac < 1) {
      boundaryPositions.push([idPosX[id], idPosY[id], idPosZ[id], userMaskArea[id] > 0 ? 0 : 1]);
    }
  }

  if (boundaryPositions.length === 0) return null;

  // Spatial grid of boundary positions for fast nearest-neighbor search
  let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
  let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
  for (const bp of boundaryPositions) {
    if (bp[0] < gMinX) gMinX = bp[0]; if (bp[0] > gMaxX) gMaxX = bp[0];
    if (bp[1] < gMinY) gMinY = bp[1]; if (bp[1] > gMaxY) gMaxY = bp[1];
    if (bp[2] < gMinZ) gMinZ = bp[2]; if (bp[2] > gMaxZ) gMaxZ = bp[2];
  }
  const gPad = falloff + 1e-3;
  gMinX -= gPad; gMinY -= gPad; gMinZ -= gPad;
  gMaxX += gPad; gMaxY += gPad; gMaxZ += gPad;

  const gRes = Math.max(4, Math.min(128, Math.ceil(Math.cbrt(boundaryPositions.length) * 2)));
  const gDx = (gMaxX - gMinX) / gRes || 1;
  const gDy = (gMaxY - gMinY) / gRes || 1;
  const gDz = (gMaxZ - gMinZ) / gRes || 1;
  const bGrid = new Map();
  const bCellKey = (ix, iy, iz) => (ix * gRes + iy) * gRes + iz;

  for (const bp of boundaryPositions) {
    const ix = Math.max(0, Math.min(gRes - 1, Math.floor((bp[0] - gMinX) / gDx)));
    const iy = Math.max(0, Math.min(gRes - 1, Math.floor((bp[1] - gMinY) / gDy)));
    const iz = Math.max(0, Math.min(gRes - 1, Math.floor((bp[2] - gMinZ) / gDz)));
    const ck = bCellKey(ix, iy, iz);
    const cell = bGrid.get(ck);
    if (cell) cell.push(bp); else bGrid.set(ck, [bp]);
  }

  const searchX = Math.ceil(falloff / gDx);
  const searchY = Math.ceil(falloff / gDy);
  const searchZ = Math.ceil(falloff / gDz);

  // Compute per-unique-position falloff factor and mask type.
  // -1 = unset (keep the 1.0 default written into the attribute arrays).
  const falloffById  = new Float32Array(nUnique).fill(-1);
  const maskTypeById = new Float32Array(nUnique).fill(-1);
  for (let id = 0; id < nUnique; id++) {
    const frac = totalArea[id] > 0 ? maskedArea[id] / totalArea[id] : 0;
    if (frac >= 1) continue; // fully masked vertex — keep 1.0 (mask zeroes it anyway)
    // Boundary vertices (shared between masked and unmasked faces) are AT
    // the boundary → distance 0 → falloff factor 0.
    if (frac > 0) {
      falloffById[id] = 0;
      maskTypeById[id] = userMaskArea[id] > 0 ? 0 : 1;
      continue;
    }

    const px = idPosX[id], py = idPosY[id], pz = idPosZ[id];
    const cix = Math.max(0, Math.min(gRes - 1, Math.floor((px - gMinX) / gDx)));
    const ciy = Math.max(0, Math.min(gRes - 1, Math.floor((py - gMinY) / gDy)));
    const ciz = Math.max(0, Math.min(gRes - 1, Math.floor((pz - gMinZ) / gDz)));

    let minDist2 = falloff * falloff;
    let nearestType = 1; // default: angle mask
    for (let dix = -searchX; dix <= searchX; dix++) {
      const nix = cix + dix;
      if (nix < 0 || nix >= gRes) continue;
      for (let diy = -searchY; diy <= searchY; diy++) {
        const niy = ciy + diy;
        if (niy < 0 || niy >= gRes) continue;
        for (let diz = -searchZ; diz <= searchZ; diz++) {
          const niz = ciz + diz;
          if (niz < 0 || niz >= gRes) continue;
          const cell = bGrid.get(bCellKey(nix, niy, niz));
          if (!cell) continue;
          for (const bp of cell) {
            const dx = px - bp[0], dy = py - bp[1], dz = pz - bp[2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < minDist2) { minDist2 = d2; nearestType = bp[3]; }
          }
        }
      }
    }
    const dist = Math.sqrt(minDist2);
    const factor = Math.min(1, dist / falloff);
    if (factor < 1) {
      falloffById[id] = applyFalloffCurve(factor, curve);
      maskTypeById[id] = nearestType;
    }
  }

  // Write per-corner results via the welded id (no re-keying pass)
  const falloffArr  = new Float32Array(posCount).fill(1.0);
  const maskTypeArr = new Float32Array(posCount).fill(1.0);
  for (let i = 0; i < posCount; i++) {
    const id = vertId[i];
    if (falloffById[id] >= 0) falloffArr[i] = falloffById[id];
    if (maskTypeById[id] >= 0) maskTypeArr[i] = maskTypeById[id];
  }
  return { falloff: falloffArr, maskType: maskTypeArr };
}

/**
 * Compute boundary edge segments between masked and non-masked faces (active
 * layer) and pack them into a DataTexture for per-fragment distance queries
 * in the bump-only preview shader.  Each edge is stored as two RGBA texels
 * (endpoint A xyz, endpoint B xyz).
 */
function computeBoundaryEdges(geometry, userMaskedFaces, falloff) {
  const posAttr = geometry.attributes.position;
  const posCount = posAttr.count;
  const triCount = posCount / 3;

  if (_boundaryEdgeTex) { _boundaryEdgeTex.dispose(); _boundaryEdgeTex = null; }
  _boundaryEdgeCount = 0;
  if (!(falloff > 0)) return;

  const faceNrmAttr = geometry.attributes.faceNormal;
  const faceMaskBool = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    if (userMaskedFaces && userMaskedFaces[t]) { faceMaskBool[t] = 0; continue; }
    let angleMask = 1.0;
    if (faceNrmAttr) {
      const fnx = faceNrmAttr.getX(t * 3);
      const fny = faceNrmAttr.getY(t * 3);
      const fnz = faceNrmAttr.getZ(t * 3);
      const len = Math.sqrt(fnx * fnx + fny * fny + fnz * fnz);
      const nz = len > 1e-6 ? fnz / len : 0;
      const surfAngle = Math.acos(Math.min(1, Math.abs(nz))) * (180 / Math.PI);
      if (nz < 0 && settings.bottomAngleLimit >= 1)
        angleMask = surfAngle > settings.bottomAngleLimit ? 1.0 : 0.0;
      if (nz >= 0 && settings.topAngleLimit >= 1)
        angleMask = Math.min(angleMask, surfAngle > settings.topAngleLimit ? 1.0 : 0.0);
    }
    faceMaskBool[t] = angleMask > 0.5 ? 1 : 0;
  }

  const QUANT = 1e4;
  const weldMap = new QuantizedPointMap(QUANT, Math.min(posCount, 1 << 22));
  let nUnique = 0;
  const tmpV = new THREE.Vector3();

  const edgeFaces = new Map();   // numeric edge key → [face, ...]
  const edgePos   = new Map();   // numeric edge key → [[x,y,z], [x,y,z]]
  // ids < posCount, so a*posCount+b is collision-free below ~94M vertices
  // (same bound as exclusion.js numEdgeKey).
  const EKM = posCount;
  const ids = new Uint32Array(3);
  const ptx = new Float64Array(3), pty = new Float64Array(3), ptz = new Float64Array(3);

  for (let t = 0; t < triCount; t++) {
    for (let v = 0; v < 3; v++) {
      tmpV.fromBufferAttribute(posAttr, t * 3 + v);
      const id = weldMap.getOrSet(tmpV.x, tmpV.y, tmpV.z, nUnique);
      if (weldMap.inserted) nUnique++;
      ids[v] = id; ptx[v] = tmpV.x; pty[v] = tmpV.y; ptz[v] = tmpV.z;
    }
    for (let e = 0; e < 3; e++) {
      const e2 = (e + 1) % 3;
      const a = ids[e], b = ids[e2];
      const edgeKey = a < b ? a * EKM + b : b * EKM + a;
      const list = edgeFaces.get(edgeKey);
      if (list) list.push(t);
      else {
        edgeFaces.set(edgeKey, [t]);
        edgePos.set(edgeKey, [[ptx[e], pty[e], ptz[e]], [ptx[e2], pty[e2], ptz[e2]]]);
      }
    }
  }

  const MAX_EDGES = 64;
  const edges = [];
  for (const [key, faces] of edgeFaces) {
    if (edges.length >= MAX_EDGES) break;
    let hasMasked = false, hasTextured = false;
    for (const f of faces) {
      if (faceMaskBool[f] === 0) hasMasked = true;
      else hasTextured = true;
      if (hasMasked && hasTextured) break;
    }
    if (hasMasked && hasTextured) edges.push(edgePos.get(key));
  }

  if (edges.length === 0) return;

  const texWidth = edges.length * 2;
  const data = new Float32Array(texWidth * 4);
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = edges[i];
    const off = i * 8;
    data[off] = a[0]; data[off + 1] = a[1]; data[off + 2] = a[2]; data[off + 3] = 0;
    data[off + 4] = b[0]; data[off + 5] = b[1]; data[off + 6] = b[2]; data[off + 7] = 0;
  }

  _boundaryEdgeTex = new THREE.DataTexture(data, texWidth, 1, THREE.RGBAFormat, THREE.FloatType);
  _boundaryEdgeTex.minFilter = THREE.NearestFilter;
  _boundaryEdgeTex.magFilter = THREE.NearestFilter;
  _boundaryEdgeTex.needsUpdate = true;
  _boundaryEdgeCount = edges.length;
}

function syncBoundaryEdgeUniforms() {
  if (!previewMaterial || !previewMaterial.uniforms.boundaryEdgeTex) return;
  const u = previewMaterial.uniforms;
  if (_boundaryEdgeTex) {
    u.boundaryEdgeTex.value = _boundaryEdgeTex;
    u.boundaryEdgeTexWidth.value = _boundaryEdgeTex.image.width;
  }
  u.boundaryEdgeCount.value = _boundaryEdgeCount;
  u.boundaryFalloffDist.value = settings.boundaryFalloff ?? 0;
}

/**
 * Build a mapping from each subdivided face to its nearest original face
 * using a grid-accelerated nearest-centroid lookup, with face normal
 * tiebreaking to prevent boundary faces from being mapped to the wrong
 * original face (e.g. a subdivided face on a cube edge mapped to the
 * adjacent face instead of the correct one).
 */
function buildParentFaceMap(subdivGeo) {
  if (!triangleCentroids || !currentGeometry) return null;

  const origPos = currentGeometry.attributes.position.array;
  const origTriCount = currentGeometry.attributes.position.count / 3;
  const subPos = subdivGeo.attributes.position.array;
  const subTriCount = subdivGeo.attributes.position.count / 3;

  // Precompute original face normals
  const origNormals = new Float32Array(origTriCount * 3);
  const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _fn = new THREE.Vector3();
  for (let t = 0; t < origTriCount; t++) {
    const b = t * 9;
    _e1.set(origPos[b + 3] - origPos[b], origPos[b + 4] - origPos[b + 1], origPos[b + 5] - origPos[b + 2]);
    _e2.set(origPos[b + 6] - origPos[b], origPos[b + 7] - origPos[b + 1], origPos[b + 8] - origPos[b + 2]);
    _fn.crossVectors(_e1, _e2).normalize();
    origNormals[t * 3] = _fn.x; origNormals[t * 3 + 1] = _fn.y; origNormals[t * 3 + 2] = _fn.z;
  }

  // Bounding box of original centroids
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < origTriCount; i++) {
    const cx = triangleCentroids[i * 3], cy = triangleCentroids[i * 3 + 1], cz = triangleCentroids[i * 3 + 2];
    if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
    if (cz < minZ) minZ = cz; if (cz > maxZ) maxZ = cz;
  }
  const pad = 1e-3;
  minX -= pad; minY -= pad; minZ -= pad;
  maxX += pad; maxY += pad; maxZ += pad;

  const res = Math.max(4, Math.min(128, Math.ceil(Math.cbrt(origTriCount) * 2)));
  const dx = (maxX - minX) / res || 1;
  const dy = (maxY - minY) / res || 1;
  const dz = (maxZ - minZ) / res || 1;

  // Build spatial grid of original centroids
  const grid = new Map();
  const cellKey = (ix, iy, iz) => (ix * res + iy) * res + iz;
  for (let i = 0; i < origTriCount; i++) {
    const cx = triangleCentroids[i * 3], cy = triangleCentroids[i * 3 + 1], cz = triangleCentroids[i * 3 + 2];
    const ix = Math.max(0, Math.min(res - 1, Math.floor((cx - minX) / dx)));
    const iy = Math.max(0, Math.min(res - 1, Math.floor((cy - minY) / dy)));
    const iz = Math.max(0, Math.min(res - 1, Math.floor((cz - minZ) / dz)));
    const k = cellKey(ix, iy, iz);
    const cell = grid.get(k);
    if (cell) cell.push(i); else grid.set(k, [i]);
  }

  // For each subdivided face, find nearest original face by centroid distance
  // with face-normal tiebreaking to resolve boundary ambiguity.
  const parentMap = new Int32Array(subTriCount);
  for (let st = 0; st < subTriCount; st++) {
    const base = st * 9;
    const sx = (subPos[base] + subPos[base + 3] + subPos[base + 6]) / 3;
    const sy = (subPos[base + 1] + subPos[base + 4] + subPos[base + 7]) / 3;
    const sz = (subPos[base + 2] + subPos[base + 5] + subPos[base + 8]) / 3;

    // Subdivided face normal
    _e1.set(subPos[base + 3] - subPos[base], subPos[base + 4] - subPos[base + 1], subPos[base + 5] - subPos[base + 2]);
    _e2.set(subPos[base + 6] - subPos[base], subPos[base + 7] - subPos[base + 1], subPos[base + 8] - subPos[base + 2]);
    _fn.crossVectors(_e1, _e2).normalize();
    const snx = _fn.x, sny = _fn.y, snz = _fn.z;

    const ix = Math.max(0, Math.min(res - 1, Math.floor((sx - minX) / dx)));
    const iy = Math.max(0, Math.min(res - 1, Math.floor((sy - minY) / dy)));
    const iz = Math.max(0, Math.min(res - 1, Math.floor((sz - minZ) / dz)));

    let bestDist = Infinity, bestIdx = 0;
    // Two-pass: prefer original faces whose normal aligns with the subdivided
    // face (dot > 0.4 ≈ within ~66°), then among those pick the nearest
    // centroid.  This prevents boundary faces at sharp seams (cube edges etc.)
    // from being mapped to the adjacent face even when that face's centroid
    // happens to be closer.  Falls back to pure nearest-centroid if no
    // normal-matching candidate is found.
    let bestDistAligned = Infinity, bestIdxAligned = -1;
    for (let dix = -1; dix <= 1; dix++) {
      for (let diy = -1; diy <= 1; diy++) {
        for (let diz = -1; diz <= 1; diz++) {
          const nix = ix + dix, niy = iy + diy, niz = iz + diz;
          if (nix < 0 || nix >= res || niy < 0 || niy >= res || niz < 0 || niz >= res) continue;
          const cell = grid.get(cellKey(nix, niy, niz));
          if (!cell) continue;
          for (const oi of cell) {
            const cdx = sx - triangleCentroids[oi * 3];
            const cdy = sy - triangleCentroids[oi * 3 + 1];
            const cdz = sz - triangleCentroids[oi * 3 + 2];
            const centroidDist = cdx * cdx + cdy * cdy + cdz * cdz;
            if (centroidDist < bestDist) { bestDist = centroidDist; bestIdx = oi; }
            const dot = snx * origNormals[oi * 3] + sny * origNormals[oi * 3 + 1] + snz * origNormals[oi * 3 + 2];
            if (dot > 0.4 && centroidDist < bestDistAligned) {
              bestDistAligned = centroidDist; bestIdxAligned = oi;
            }
          }
        }
      }
    }

    // If the local grid search didn't find a normal-aligned original face
    // (common for sparse original meshes like cubes where face centroids
    // are far from the grid cell of a corner-adjacent subdivided face),
    // fall back to a brute-force scan over ALL original faces.
    if (bestIdxAligned < 0) {
      for (let oi = 0; oi < origTriCount; oi++) {
        const cdx = sx - triangleCentroids[oi * 3];
        const cdy = sy - triangleCentroids[oi * 3 + 1];
        const cdz = sz - triangleCentroids[oi * 3 + 2];
        const centroidDist = cdx * cdx + cdy * cdy + cdz * cdz;
        if (centroidDist < bestDist) { bestDist = centroidDist; bestIdx = oi; }
        const dot = snx * origNormals[oi * 3] + sny * origNormals[oi * 3 + 1] + snz * origNormals[oi * 3 + 2];
        if (dot > 0.4 && centroidDist < bestDistAligned) {
          bestDistAligned = centroidDist; bestIdxAligned = oi;
        }
      }
    }
    parentMap[st] = bestIdxAligned >= 0 ? bestIdxAligned : bestIdx;
  }

  return parentMap;
}

function getEffectiveMapEntry() {
  if (!activeMapEntry) return null;

  if (settings.textureSmoothing === 0 && !settings.invertTexture) {
    _effectiveMapCache    = null;
    _effectiveMapCacheKey = null;
    return activeMapEntry;
  }

  const { fullCanvas, width, height, name } = activeMapEntry;
  const cacheKey = `${name}_${width}_${height}_${settings.textureSmoothing}_${settings.invertTexture}`;
  if (_effectiveMapCacheKey === cacheKey && _effectiveMapCache) {
    return _effectiveMapCache;
  }

  const MAX_BLUR_DIM = 2048;
  const blurScale = Math.min(MAX_BLUR_DIM / width, MAX_BLUR_DIM / height, 1);
  const blurW = Math.round(width * blurScale);
  const blurH = Math.round(height * blurScale);

  const offscreen = document.createElement('canvas');
  offscreen.width  = blurW;
  offscreen.height = blurH;
  const ctx = offscreen.getContext('2d');

  if (settings.textureSmoothing !== 0) {
    const tiled = document.createElement('canvas');
    tiled.width  = blurW * 3;
    tiled.height = blurH * 3;
    const tc = tiled.getContext('2d');
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        tc.drawImage(fullCanvas, col * blurW, row * blurH, blurW, blurH);
      }
    }
    const blurred = document.createElement('canvas');
    blurred.width  = blurW * 3;
    blurred.height = blurH * 3;
    blurred.getContext('2d').drawImage(tiled, 0, 0);
    blurCanvas(blurred, settings.textureSmoothing * blurScale);
    ctx.drawImage(blurred, blurW, blurH, blurW, blurH, 0, 0, blurW, blurH);
  } else {
    ctx.drawImage(fullCanvas, 0, 0, blurW, blurH);
  }

  const imageData = ctx.getImageData(0, 0, blurW, blurH);
  if (settings.invertTexture) {
    const pixels = imageData.data;
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i]     = 255 - pixels[i];
      pixels[i + 1] = 255 - pixels[i + 1];
      pixels[i + 2] = 255 - pixels[i + 2];
      pixels[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(offscreen);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  if (_lastEffectiveTexture) _lastEffectiveTexture.dispose();
  _lastEffectiveTexture = texture;
  _effectiveMapCache    = { ...activeMapEntry, imageData, texture, width: blurW, height: blurH };
  _effectiveMapCacheKey = cacheKey;
  return _effectiveMapCache;
}

function getPreviewColorTexture() {
  if (!colorModeToggle?.checked || !colorPreviewToggle?.checked) {
    return null;
  }

  // Interleaved (振り重ね) mode:
  // Bypass quantized color display so shader can render palette-based gradients/steps
  // on the 3D model surface while keeping tool count minimal.
  const isInterleaved = (currentColorSubMode === 1 || settings.colorSubMode === 1);
  if (isInterleaved) {
    const effective = getEffectiveMapEntry();
    if (effective?.texture) {
      return effective.texture;
    }
  }

  return _quantizedTextureCache || null;
}

// Build the regularize.js opts object from current settings.  Centralised so
// preview / export / bake stay in sync with the Advanced-panel debug knobs.
function _regularizeOpts() {
  return {
    aspectThreshold:           settings.regularizeAspectThreshold,
    slack:                     settings.regularizeSlack,
    aggressiveSlack:           settings.regularizeAggressiveSlack,
    extremeSliverAspect:       settings.regularizeExtremeAspect,
    maxNormalDeltaCos:         Math.cos(settings.regularizeNormalDeg          * Math.PI / 180),
    aggressiveNormalDeltaCos:  Math.cos(settings.regularizeAggressiveNormalDeg * Math.PI / 180),
    // Preserve-untextured beta: freezes excludeWeight-marked faces. Inert on
    // geometry without the attribute (e.g. the displacement-preview path).
    preserveExcluded:          settings.preserveUntextured,
  };
}

function getUntexturedColorVector(untexturedToolId) {
  const DEFAULT_TOOL_COLORS = {
    1: [0.04, 0.50, 0.71], // Tool 1: Blue
    2: [0.93, 0.72, 0.03], // Tool 2: Yellow / Gold
    3: [0.15, 0.68, 0.38], // Tool 3: Green
    4: [0.85, 0.16, 0.16], // Tool 4: Red
    5: [0.60, 0.20, 0.70], // Tool 5: Purple
    6: [0.95, 0.45, 0.05], // Tool 6: Orange
    7: [0.10, 0.80, 0.80], // Tool 7: Turquoise
    8: [0.95, 0.95, 0.95], // Tool 8: White
  };
  const def = DEFAULT_TOOL_COLORS[untexturedToolId] || [0.85, 0.16, 0.16];
  const vec = new THREE.Vector3(def[0], def[1], def[2]);

  if (currentColorPalette && currentColorPalette.length > 0) {
    const item = currentColorPalette.find(p => p.toolId === untexturedToolId);
    if (item) {
      const c = item.color || item.rgb;
      if (c) {
        vec.set(c[0] / 255, c[1] / 255, c[2] / 255);
      }
    }
  }
  return vec;
}

function getFullPreviewSettings(preview = null) {
  const tw = activeMapEntry?.width ?? 1, th = activeMapEntry?.height ?? 1;
  const tmax = Math.max(tw, th, 1);
  const untexturedTool = settings.untexturedToolId || 4;
  const untexturedColorVec = getUntexturedColorVector(untexturedTool);

  const interleavedPaletteVecs = [];
  const paletteSource = (currentColorPalette && currentColorPalette.length > 0)
    ? currentColorPalette
    : [
        { toolId: 1, color: [240, 240, 240] },
        { toolId: 2, color: [211, 47, 47] }
      ];
  for (let k = 0; k < 8; k++) {
    if (k < paletteSource.length) {
      const c = paletteSource[k].color || [255, 255, 255];
      const cr = Array.isArray(c) ? c[0] : (c.r ?? 255);
      const cg = Array.isArray(c) ? c[1] : (c.g ?? 255);
      const cb = Array.isArray(c) ? c[2] : (c.b ?? 255);
      interleavedPaletteVecs.push(new THREE.Vector3(cr / 255, cg / 255, cb / 255));
    } else {
      interleavedPaletteVecs.push(new THREE.Vector3(1, 1, 1));
    }
  }

  let weaveMask = 0;
  for (let k = 0; k < paletteSource.length; k++) {
    const tId = paletteSource[k].toolId;
    const modeVal = interleavedSettings.toolWeaveModes ? interleavedSettings.toolWeaveModes[tId] : undefined;
    const isW = (modeVal !== false && modeVal !== 'flat');
    if (isW) weaveMask |= (1 << k);
  }

  return {
    ...settings,
    bounds: currentBounds,
    activeLayer: preview ? (preview.activeIdx >= 0 ? preview.activeIdx : 0) : 0,
    layeredTint: preview ? (preview.count > 1) : false,
    hasMeshUV: Boolean(currentGeometry?.attributes?.uv),
    textureAspectU: tmax / Math.max(tw, 1),
    textureAspectV: tmax / Math.max(th, 1),
    colorTexture: getPreviewColorTexture(),
    useColorTexture: Boolean(colorModeToggle?.checked && colorPreviewToggle?.checked),
    colorSubMode: currentColorSubMode,
    interleavedThickness: interleavedSettings.layerThickness || 0.20,
    interleavedConvex: interleavedSettings.convexAmp ?? 0.35,
    interleavedConcave: interleavedSettings.concaveAmp ?? 0.00,
    interleavedProfileMode: interleavedSettings.profileMode ?? 0,
    interleavedWeavePitch: interleavedSettings.weavePitch ?? 1.50,
    interleavedWeaveAmp: interleavedSettings.weaveAmp ?? 0.25,
    interleavedShadingMode: interleavedSettings.shadingMode ?? 1,
    interleavedGamma: interleavedSettings.gamma ?? 1.0,
    interleavedExclusionMode: interleavedSettings.exclusionMode ?? 0,
    interleavedEnableBaseDisplacement: !!interleavedSettings.enableBaseDisplacement,
    interleavedToolWeaveMask: weaveMask,
    interleavedToolCount: paletteSource.length,
    interleavedPalette: interleavedPaletteVecs,
    shadingSource: interleavedSettings.shadingSource ?? 'texture',
    filamentAngle: interleavedSettings.filamentAngle ?? 0,
    filamentSharpness: interleavedSettings.filamentSharpness ?? 0.30,
    filamentTwist: interleavedSettings.filamentTwist ?? 0.0,
    untexturedColor: untexturedColorVec,
  };
}

function updatePreview() {
  if (!currentGeometry || !currentBounds) return;

  if (!_hasTexturedLayer()) {
    // No map yet — plain material
    if (previewMaterial) {
      setMeshMaterial(null);
      previewMaterial.dispose();
      previewMaterial = null;
    }
    exportBtn.disabled = true;
    export3mfBtn.disabled = true;
    if (exportMultiColor3mfBtn) exportMultiColor3mfBtn.disabled = true;
    bakeBtn.disabled = true;
    updateSmartResBtnState();
    _renderLayerStrip();
    return;
  }

  // Choose geometry: precision mode → subdivided preview → painted / original
  _refreshPaintGeometry();
  const activeGeo = (precisionMaskingEnabled && precisionGeometry)
    ? precisionGeometry
    : _displayGeometry();

  // Ensure faceMask attribute is current before rendering
  updateFaceMask(activeGeo);

  const effectiveEntry = getEffectiveMapEntry();
  const preview = _previewLayers();
  const fullSettings = getFullPreviewSettings(preview);
  const curMesh = getCurrentMesh();
  if (!previewMaterial) {
    previewMaterial = createPreviewMaterial(preview.list, fullSettings);
    loadGeometry(activeGeo, previewMaterial);
  } else {
    updateMaterial(previewMaterial, preview.list, fullSettings);
    if (curMesh && curMesh.material !== previewMaterial) {
      setMeshMaterial(previewMaterial);
    }
  }
  _renderLayerStrip();
  window.__previewMaterial = previewMaterial;
  window.__effectiveEntry = effectiveEntry;
  window.__fullSettings = fullSettings;

  syncBoundaryEdgeUniforms();
  exportBtn.disabled = false;
  export3mfBtn.disabled = false;
  if (exportMultiColor3mfBtn) {
    exportMultiColor3mfBtn.disabled = (!colorModeToggle?.checked || !currentGeometry);
  }
  bakeBtn.disabled = isBaking;
  updateSmartResBtnState();
  requestRender();
}

// ── Displacement preview ──────────────────────────────────────────────────────

/**
 * Compute and set flat geometric face normals as a `faceNormal` attribute.
 * Unlike the `normal` attribute (which may be smooth/interpolated after
 * subdivision), `faceNormal` is always the true per-triangle normal computed
 * from the cross product of the triangle's edges.  The shader uses this for
 * angle-based masking so that smooth normals at edges don't cause mask bleeding.
 */
function addFaceNormals(geometry) {
  const pos   = geometry.attributes.position.array;
  const count = geometry.attributes.position.count;
  const fn    = new Float32Array(count * 3);
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n  = new THREE.Vector3();
  for (let i = 0; i < count; i += 3) {
    vA.set(pos[i * 3],       pos[i * 3 + 1],       pos[i * 3 + 2]);
    vB.set(pos[(i+1) * 3],   pos[(i+1) * 3 + 1],   pos[(i+1) * 3 + 2]);
    vC.set(pos[(i+2) * 3],   pos[(i+2) * 3 + 1],   pos[(i+2) * 3 + 2]);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    n.crossVectors(e1, e2).normalize();
    for (let v = 0; v < 3; v++) {
      fn[(i + v) * 3]     = n.x;
      fn[(i + v) * 3 + 1] = n.y;
      fn[(i + v) * 3 + 2] = n.z;
    }
  }
  geometry.setAttribute('faceNormal', new THREE.Float32BufferAttribute(fn, 3));
}

/**
 * Compute area-weighted smooth normals for a non-indexed geometry and store
 * them as a `smoothNormal` vec3 attribute.  Every copy of the same position
 * gets the same averaged normal so vertex-shader displacement is watertight.
 */
function addSmoothNormals(geometry) {
  const pos   = geometry.attributes.position.array;
  const count = geometry.attributes.position.count;
  const nrm   = geometry.attributes.normal.array;

  // Vertex-dedup pass: assign a numeric ID to each unique quantised position.
  const QUANT = 1e4;
  const dedupMap = new QuantizedPointMap(QUANT, Math.min(count, 1 << 22));
  let nextId = 0;
  const vertId = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const id = dedupMap.getOrSet(pos[i*3], pos[i*3+1], pos[i*3+2], nextId);
    if (dedupMap.inserted) nextId++;
    vertId[i] = id;
  }

  // Accumulate area-weighted buffer normals per unique position into flat arrays.
  // The subdivision pipeline splits indexed vertices at sharp dihedral edges
  // (>30 deg) so the interpolated buffer normals are smooth across soft edges
  // (cylinder, sphere) but sharp across hard edges (cube).  Using these buffer
  // normals instead of geometric face normals eliminates visible faceting steps
  // on round surfaces while still preserving hard edges.
  const uc = nextId;
  const snx = new Float64Array(uc), sny = new Float64Array(uc), snz = new Float64Array(uc);
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();

  for (let i = 0; i < count; i += 3) {
    vA.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    vB.set(pos[(i + 1) * 3], pos[(i + 1) * 3 + 1], pos[(i + 1) * 3 + 2]);
    vC.set(pos[(i + 2) * 3], pos[(i + 2) * 3 + 1], pos[(i + 2) * 3 + 2]);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fn.crossVectors(e1, e2);
    const area = fn.length();
    if (area < 1e-12) continue;
    for (let v = 0; v < 3; v++) {
      const vi = i + v;
      const id = vertId[vi];
      snx[id] += nrm[vi * 3]     * area;
      sny[id] += nrm[vi * 3 + 1] * area;
      snz[id] += nrm[vi * 3 + 2] * area;
    }
  }

  // Normalize accumulated normals
  for (let id = 0; id < uc; id++) {
    const len = Math.sqrt(snx[id] * snx[id] + sny[id] * sny[id] + snz[id] * snz[id]) || 1;
    snx[id] /= len; sny[id] /= len; snz[id] /= len;
  }

  // Write smoothNormal attribute via vertId lookup
  const sn = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const id = vertId[i];
    sn[i * 3] = snx[id]; sn[i * 3 + 1] = sny[id]; sn[i * 3 + 2] = snz[id];
  }
  geometry.setAttribute('smoothNormal', new THREE.Float32BufferAttribute(sn, 3));
}

// ── Precision masking ─────────────────────────────────────────────────────────

/** Compute the target max edge length from the brush diameter. */
function computePrecisionEdgeLength(brushDiameter) {
  // ~20 edge segments around the brush circumference, clamped to a sane floor
  return Math.max(0.05, Math.PI * brushDiameter / 20);
}

/**
 * Estimate how many triangles subdivision will produce for a given edge length.
 * Uses a sample of existing edges to compute average edge length, then
 * assumes area-proportional subdivision: triCount × (avgEdge / target)².
 */
function estimateSubdivisionTriCount(geometry, targetEdge) {
  const pos = geometry.attributes.position;
  const triCount = pos.count / 3;
  // Sample up to 3000 edges (1000 triangles × 3 edges)
  const sampleTris = Math.min(triCount, 1000);
  let totalEdgeLen = 0;
  let edgeCount = 0;
  for (let t = 0; t < sampleTris; t++) {
    const i = t * 3;
    for (let e = 0; e < 3; e++) {
      const a = i + e, b = i + (e + 1) % 3;
      const dx = pos.getX(a) - pos.getX(b);
      const dy = pos.getY(a) - pos.getY(b);
      const dz = pos.getZ(a) - pos.getZ(b);
      totalEdgeLen += Math.sqrt(dx * dx + dy * dy + dz * dz);
      edgeCount++;
    }
  }
  if (edgeCount === 0) return triCount;
  const avgEdge = totalEdgeLen / edgeCount;
  const ratio = avgEdge / targetEdge;
  return Math.max(triCount, Math.round(triCount * ratio * ratio));
}

/** Deactivate precision masking and bake the refined mesh as the new base geometry. */
function deactivatePrecisionMasking() {
  const promoted = !!precisionGeometry;
  if (precisionGeometry) {
    // Bake: the precision geometry becomes the new currentGeometry
    if (currentGeometry && currentGeometry !== precisionGeometry) {
      currentGeometry.dispose();
    }
    currentGeometry = precisionGeometry;

    // Promote precision adjacency data to the base adjacency
    triangleAdjacency   = precisionAdjacency;
    triangleCentroids   = precisionCentroids;
    triangleFaceNormals = precisionFaceNormals;

    // Promote precision excluded faces to the base set
    excludedFaces = precisionExcludedFaces;

    // Update mesh info display
    const triCount = getTriangleCount(currentGeometry);
    const mb = ((currentGeometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
    const sx = currentBounds.size.x.toFixed(2);
    const sy = currentBounds.size.y.toFixed(2);
    const sz = currentBounds.size.z.toFixed(2);
    _setMeshInfo(triCount, mb, sx, sy, sz);
  } else if (precisionExcludedFaces.size > 0 && precisionParentMap) {
    // No precision geometry but have selections — map back to original
    excludedFaces = new Set();
    for (const pf of precisionExcludedFaces) {
      excludedFaces.add(precisionParentMap[pf]);
    }
  }

  // Clear all precision state
  precisionExcludedFaces = new Set();
  precisionGeometry   = null;
  precisionParentMap  = null;
  precisionEdgeLength = null;
  precisionCentroids  = null;
  precisionFaceNormals = null;
  precisionAdjacency  = null;
  precisionMaskingEnabled = false;
  precisionMaskingToggle.checked = false;
  precisionStatus.textContent = '';
  precisionOutdated.classList.add('hidden');
  precisionRefreshBtn.classList.add('hidden');
  precisionWarning.classList.add('hidden');
  if (currentGeometry) {
    setMeshGeometry(currentGeometry);
    updateFaceMask(currentGeometry);
    if (excludedFaces.size > 0) refreshExclusionOverlay();
    else setExclusionOverlay(null);
  }

  // Promoting the precision mesh re-tessellates currentGeometry, so undo
  // snapshots reference the pre-promotion triangle set. Applying one of them
  // afterwards scatters the mask across the new tessellation (issue #61) —
  // clear the history, same as bake does.
  if (promoted) _clearUndoStacks();
}

/** Refresh (or initially build) the precision mesh from current brush size. */
async function refreshPrecisionMesh() {
  if (!currentGeometry || precisionBusy) return;

  const brushDiameter = parseFloat(exclBrushRadiusSlider.value);
  const targetEdge = computePrecisionEdgeLength(brushDiameter);

  // Estimate triangle count and warn if > 8M (threshold raised June 2026 —
  // the typed-array subdivision is ~2× faster with far less GC churn, so the
  // point where a confirm is warranted moved up accordingly)
  const estimated = estimateSubdivisionTriCount(currentGeometry, targetEdge);
  if (estimated > 8_000_000) {
    const estLabel = (estimated / 1_000_000).toFixed(1) + 'M';
    const msg = t('precision.warningBody', { n: estLabel });
    if (!confirm(msg)) return;
  }

  const myToken = ++precisionToken;
  precisionBusy = true;
  precisionStatus.textContent = t('precision.refining');
  precisionOutdated.classList.add('hidden');
  precisionRefreshBtn.classList.add('hidden');
  precisionWarning.classList.add('hidden');

  try {
    await yieldFrame();
    if (precisionToken !== myToken) return;

    const { geometry: subdivided, safetyCapHit, faceParentId } = await subdivide(
      currentGeometry, targetEdge, null, null, { fast: true }
    );
    if (precisionToken !== myToken) { subdivided.dispose(); return; }

    // Dispose previous precision geometry if any
    if (precisionGeometry) precisionGeometry.dispose();
    precisionGeometry  = subdivided;
    precisionParentMap = faceParentId;
    precisionEdgeLength = targetEdge;

    // Build adjacency data for the refined mesh
    const adjData = buildAdjacency(precisionGeometry);
    precisionAdjacency   = adjData.adjacency;
    precisionCentroids   = adjData.centroids;
    precisionFaceNormals = adjData.faceNormals;

    // Seed precisionExcludedFaces from existing excludedFaces
    precisionExcludedFaces = new Set();
    if (excludedFaces.size > 0) {
      const len = precisionParentMap.length;
      for (let i = 0; i < len; i++) {
        if (excludedFaces.has(precisionParentMap[i])) precisionExcludedFaces.add(i);
      }
    }

    // Swap display mesh to refined geometry
    setMeshGeometry(precisionGeometry);
    updateFaceMask(precisionGeometry, { forceFalloff: true });
    if (precisionExcludedFaces.size > 0) refreshExclusionOverlay();
    else setExclusionOverlay(null);

    // Update status label
    const triCount = precisionGeometry.attributes.position.count / 3;
    const triLabel = triCount >= 1_000_000
      ? (triCount / 1_000_000).toFixed(1) + 'M'
      : triCount >= 1_000
        ? (triCount / 1_000).toFixed(0) + 'k'
        : String(triCount);
    precisionStatus.textContent = t('precision.triCount', { n: triLabel });

    // Update mesh info in the lower-left corner
    const mb = ((precisionGeometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
    const sx = currentBounds.size.x.toFixed(2);
    const sy = currentBounds.size.y.toFixed(2);
    const sz = currentBounds.size.z.toFixed(2);
    _setMeshInfo(triCount, mb, sx, sy, sz);

    if (safetyCapHit) {
      triLimitWarning.classList.remove('hidden');
    }
  } catch (err) {
    console.error('Precision masking subdivision failed:', err);
    deactivatePrecisionMasking();
  } finally {
    precisionBusy = false;
  }
}

/** Toggle precision masking on/off. */
async function togglePrecisionMasking(enable) {
  if (enable) {
    // Mutually exclusive with displacement preview
    if (settings.useDisplacement) {
      settings.useDisplacement = false;
      dispPreviewToggle.checked = false;
      await toggleDisplacementPreview(false);
    }
    precisionMaskingEnabled = true;
    await refreshPrecisionMesh();
    // If refresh was cancelled (e.g. user declined warning), revert
    if (!precisionGeometry) {
      precisionMaskingEnabled = false;
      precisionMaskingToggle.checked = false;
    }
  } else {
    deactivatePrecisionMasking();
  }
}

/** Show/hide the "outdated" badge when brush size changes while precision is active. */
function checkPrecisionOutdated() {
  if (!precisionMaskingEnabled || !precisionEdgeLength) return;
  const neededEdge = computePrecisionEdgeLength(parseFloat(exclBrushRadiusSlider.value));
  // Show outdated if the needed edge is significantly smaller than current
  // (brush shrank → mesh too coarse for the new brush size)
  if (neededEdge < precisionEdgeLength * 0.8) {
    precisionOutdated.classList.remove('hidden');
    precisionRefreshBtn.classList.remove('hidden');
  } else {
    precisionOutdated.classList.add('hidden');
    precisionRefreshBtn.classList.add('hidden');
  }
}

/**
 * Toggle displacement preview on/off.
 * When enabled: subdivides the current geometry to a moderate resolution,
 * computes smooth normals, and switches the viewer to the subdivided
 * geometry with vertex-shader displacement.
 * When disabled: reverts to the original geometry with bump-only preview.
 */
async function toggleDisplacementPreview(enable) {
  settings.useDisplacement = enable;

  // Exit surface masking mode when the 3D preview is activated
  if (enable && exclusionTool) {
    setExclusionTool(null);
  }

  // Deactivate precision masking when displacement preview is activated
  if (enable && precisionMaskingEnabled) {
    deactivatePrecisionMasking();
  }

  if (!enable) {
    // Revert to original / painted geometry with bump-only shading.
    if (dispPreviewGeometry) {
      dispPreviewGeometry.dispose();
      dispPreviewGeometry = null;
    }
    dispPreviewParentMap = null;
    if (currentGeometry) {
      _refreshPaintGeometry();
      const activeGeo = _paintDisplayGeometry();
      setMeshGeometry(activeGeo);
      updateFaceMask(activeGeo);
      updatePreview();
      requestRender();
    }
    return;
  }

  // Need a model and texture to subdivide
  if (!currentGeometry || !currentBounds || !_hasTexturedLayer()) {
    dispPreviewToggle.checked = false;
    settings.useDisplacement = false;
    return;
  }

  if (dispPreviewBusy) return;
  const myToken = ++dispPreviewToken;
  dispPreviewBusy = true;

  try {
    // Choose a preview edge length: coarser than export for performance.
    // Target ~maxDim/80 so a 50 mm cube gets ~0.6 mm edges → ~100 k triangles.
    const maxDim = Math.max(currentBounds.size.x, currentBounds.size.y, currentBounds.size.z);
    const previewEdge = Math.max(0.1, maxDim / 80);

    await yieldFrame();
    if (dispPreviewToken !== myToken) return;

    const { geometry: subdivided, faceParentId } = await subdivide(
      currentGeometry, previewEdge, null, null, { fast: true }
    );
    if (dispPreviewToken !== myToken) { subdivided.dispose(); return; }

    // Pipeline: subdivide → regularize → subdivide.  The first subdivide
    // brings edges down to previewEdge but creates sliver chains from any
    // CAD-tessellation needles in the input (laserPlate-style fans).  The
    // regularize collapses those slivers, possibly stretching a few edges
    // along the way.  The second subdivide brings those stretched edges
    // back to ≤ previewEdge × secondPassMul for clean displacement sampling.
    // The whole regularize+resub block can be disabled from the Advanced panel.
    let activeGeo, activeParents;
    if (settings.regularizeEnabled) {
      const regPrev = regularizeMesh(subdivided, faceParentId, previewEdge, _regularizeOpts());
      subdivided.dispose();
      if (dispPreviewToken !== myToken) { regPrev.geometry.dispose(); return; }

      // Build per-face exclusion weights for the second subdivide so masked
      // surfaces don't get refined (they won't be displaced anyway).  Preview's
      // first subdivide doesn't bake mask into geometry (shader handles it),
      // so we derive it here from app state mapped through regPrev.faceParentId.
      let secondPassWeightsPrev = null;
      if (excludedFaces.size > 0 || selectionMode) {
        const triCount = regPrev.geometry.attributes.position.count / 3;
        secondPassWeightsPrev = new Float32Array(triCount * 3);
        for (let i = 0; i < triCount; i++) {
          const origFace = regPrev.faceParentId[i];
          let isExcluded = excludedFaces.has(origFace);
          if (selectionMode) isExcluded = !isExcluded;
          if (isExcluded) {
            secondPassWeightsPrev[i*3]     = 1.0;
            secondPassWeightsPrev[i*3 + 1] = 1.0;
            secondPassWeightsPrev[i*3 + 2] = 1.0;
          }
        }
      }
      const { geometry: resubPrev, faceParentId: resubParentsPrev } = await subdivide(
        regPrev.geometry, previewEdge * settings.regularizeSecondPassMul, null, secondPassWeightsPrev, { fast: true }
      );
      regPrev.geometry.dispose();
      if (dispPreviewToken !== myToken) { resubPrev.dispose(); return; }

      // Compose parent maps: resubParents → regularize-faces → original-mesh faces.
      const composedParentsPrev = new Int32Array(resubParentsPrev.length);
      for (let i = 0; i < resubParentsPrev.length; i++) {
        composedParentsPrev[i] = regPrev.faceParentId[resubParentsPrev[i]];
      }
      activeGeo = resubPrev;
      activeParents = composedParentsPrev;
    } else {
      activeGeo = subdivided;
      activeParents = faceParentId;
    }

    addSmoothNormals(activeGeo);
    addFaceNormals(activeGeo);

    // Dispose previous preview geometry if any
    if (dispPreviewGeometry) dispPreviewGeometry.dispose();
    dispPreviewGeometry = activeGeo;

    // Use the face parent IDs tracked through subdivision (O(n) instead of spatial search)
    dispPreviewParentMap = activeParents;
    updateFaceMask(activeGeo);

    // Force material recreation so it binds the new geometry with smoothNormal
    if (previewMaterial) {
      previewMaterial.dispose();
      previewMaterial = null;
    }
    const preview = _previewLayers();
    const fullSettings = getFullPreviewSettings(preview);
    previewMaterial = createPreviewMaterial(preview.list, fullSettings);
    setMeshGeometry(dispPreviewGeometry);
    setMeshMaterial(previewMaterial);
    requestRender();


  } catch (err) {
    console.error('Displacement preview failed:', err);
    dispPreviewToggle.checked = false;
    settings.useDisplacement = false;
  } finally {
    dispPreviewBusy = false;
  }
}

// ── Export pipeline ───────────────────────────────────────────────────────────

/**
 * Builds per-non-indexed-vertex weights (1.0 = excluded from subdivision/displacement)
 * that combine the user-painted exclusion set AND the top/bottom angle mask.
 */
function buildCombinedFaceWeights(geometry, excludedFaces, invert, settings, softFaces = null) {
  const weights = buildFaceWeights(geometry, excludedFaces, invert, softFaces);

  const hasAngleMask = settings.bottomAngleLimit > 0 || settings.topAngleLimit > 0;
  const isCylindrical = settings.mappingMode === 3;
  if (!hasAngleMask && !isCylindrical) return weights;

  const posAttr = geometry.attributes.position;
  const triCount = posAttr.count / 3;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const edge1 = new THREE.Vector3();
  const edge2 = new THREE.Vector3();
  const faceNrm = new THREE.Vector3();
  const capThresholdDeg = settings.capAngle ?? 20;

  for (let t = 0; t < triCount; t++) {
    if (weights[t * 3] > 0.99) continue; // already excluded
    vA.fromBufferAttribute(posAttr, t * 3);
    vB.fromBufferAttribute(posAttr, t * 3 + 1);
    vC.fromBufferAttribute(posAttr, t * 3 + 2);
    edge1.subVectors(vB, vA);
    edge2.subVectors(vC, vA);
    faceNrm.crossVectors(edge1, edge2);
    const faceArea  = faceNrm.length();
    const faceNzNorm = faceArea > 1e-12 ? Math.min(1, Math.max(-1, faceNrm.z / faceArea)) : 0;
    const faceAngle  = Math.acos(Math.abs(faceNzNorm)) * (180 / Math.PI);

    let angleMasked = false;
    if (hasAngleMask) {
      angleMasked = faceNzNorm < 0
        ? (settings.bottomAngleLimit > 0 && faceAngle <= settings.bottomAngleLimit)
        : (settings.topAngleLimit    > 0 && faceAngle <= settings.topAngleLimit);
    }
    // Cylindrical mode: top/bottom cap surfaces are untextured flat areas;
    // skip subdividing them to save hundreds of thousands of triangles and prevent OOM
    if (!angleMasked && isCylindrical && faceAngle <= capThresholdDeg) {
      angleMasked = true;
    }

    if (angleMasked) {
      weights[t * 3]     = 1.0;
      weights[t * 3 + 1] = 1.0;
      weights[t * 3 + 2] = 1.0;
    }
  }
  return weights;
}

/**
 * Map flat position/normal arrays from the in-app working space back to the
 * model's original file pose: orig = poseRot⁻¹ · (mem − poseTrans). Undoes
 * both the import centering and any in-app rotation, so exports align with
 * the untouched source file (issue #82). Normals get the rotation only.
 */
function _restoreOriginalPose(positions, normals = null) {
  const t = currentPoseTrans;
  // Unit quaternion with |w| ≈ 1 is the identity rotation (either cover) —
  // pure-translation fast path, and normals stay untouched.
  if (Math.abs(currentPoseRot.w) > 1 - 1e-12) {
    if (t.x === 0 && t.y === 0 && t.z === 0) return;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i]     -= t.x;
      positions[i + 1] -= t.y;
      positions[i + 2] -= t.z;
    }
    return;
  }
  const rotInv = currentPoseRot.clone().invert();
  const v = new THREE.Vector3();
  for (let i = 0; i < positions.length; i += 3) {
    v.set(positions[i] - t.x, positions[i + 1] - t.y, positions[i + 2] - t.z).applyQuaternion(rotInv);
    positions[i]     = v.x;
    positions[i + 1] = v.y;
    positions[i + 2] = v.z;
  }
  if (normals) {
    for (let i = 0; i < normals.length; i += 3) {
      v.set(normals[i], normals[i + 1], normals[i + 2]).applyQuaternion(rotInv);
      normals[i]     = v.x;
      normals[i + 1] = v.y;
      normals[i + 2] = v.z;
    }
  }
}

function extractExcludedTriangles(geometry, excludedFaces, selectionMode, settings) {
  const weights = buildCombinedFaceWeights(geometry, excludedFaces, selectionMode, settings);
  if (!weights) return [];
  const pos = geometry.attributes.position.array;
  const count = (pos.length / 9) | 0;
  const list = [];
  const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    if (weights[i * 3] > 0.99) {
      const b = i * 9;
      pA.set(pos[b],   pos[b+1], pos[b+2]);
      pB.set(pos[b+3], pos[b+4], pos[b+5]);
      pC.set(pos[b+6], pos[b+7], pos[b+8]);
      ab.subVectors(pB, pA);
      ac.subVectors(pC, pA);
      n.crossVectors(ab, ac).normalize();
      const planeD = n.dot(pA);
      list.push({
        a: pA.clone(),
        b: pB.clone(),
        c: pC.clone(),
        n: n.clone(),
        planeD,
        minX: Math.min(pA.x, pB.x, pC.x) - 0.3,
        maxX: Math.max(pA.x, pB.x, pC.x) + 0.3,
        minY: Math.min(pA.y, pB.y, pC.y) - 0.3,
        maxY: Math.max(pA.y, pB.y, pC.y) + 0.3,
        minZ: Math.min(pA.z, pB.z, pC.z) - 0.3,
        maxZ: Math.max(pA.z, pB.z, pC.z) + 0.3,
      });
    }
  }
  return list;
}

async function handleExport(format = 'stl') {
  if (!currentGeometry || !_hasTexturedLayer() || isExporting || isBaking) return;
  const myToken = ++exportToken;
  const isStale = () => exportToken !== myToken;
  isExporting = true;
  exportBtn.classList.add('busy');
  export3mfBtn.classList.add('busy');
  if (exportMultiColor3mfBtn) exportMultiColor3mfBtn.classList.add('busy');
  exportProgress.classList.remove('hidden');

  let finalGeometry   = null;
  let exportSucceeded = false; // set true only after exportSTL so finally can clean up on abort/error

  try {
    let exportEntry = getEffectiveMapEntry();

    // If precision masking is active, bake the refined mesh before exporting.
    // Inside the try so a failure here still releases the busy state in finally.
    if (precisionMaskingEnabled) {
      deactivatePrecisionMasking();
    }

    setProgress(0.02, t('progress.subdividing'));
    await yieldFrame();
    if (exportToken !== myToken) return;

    // Build per-vertex exclusion weights combining user-painted exclusion + angle masking.
    // Faces masked by top/bottom angle limits (or cylindrical flat caps) are treated the same
    // as user-excluded faces so subdivision skips their interior edges too, saving triangles where
    // no displacement will be applied and preventing Out of Memory browser crashes.
    const isCylindrical = settings.mappingMode === 3;
    const hasAngleMask = settings.bottomAngleLimit > 0 || settings.topAngleLimit > 0 || isCylindrical;
    const faceWeights = (excludedFaces.size > 0 || selectionMode || hasAngleMask)
      ? buildCombinedFaceWeights(currentGeometry, excludedFaces, selectionMode, settings)
      : null;

    // Run the heavy pipeline (subdivide → regularize → displace → decimate →
    // bottom snaps → repair), preferably in the export worker so the UI stays
    // responsive and background-tab throttling can't stall it. Falls back to
    // running inline if the worker can't initialise. See exportPipeline.js.
    const isLayerBlendMode = (format === 'multicolor-3mf' && (currentColorSubMode === 1 || settings.colorSubMode === 1 || settings.quantizeMode === 'gamut'));
    // In interleaved layer mode, Z resolution is directly determined by the slicer
    // (e.g. 0.20mm cut planes). Base mesh subdivision only needs to provide horizontal
    // (circumference / XY) detail. Enforce a safe refineLength lower bound (>= 1.0mm)
    // to prevent multi-million triangle explosions and Out of Memory crashes while
    // maintaining sub-layer printer nozzle precision (>170 radial facets on cylinders).
    const isWeaveMode = isLayerBlendMode && (interleavedSettings.profileMode === 2 || interleavedSettings.profileMode === 3 || interleavedSettings.profileMode === 4 || interleavedSettings.profileMode === 5);
    const isModulatedMode = isLayerBlendMode && (interleavedSettings.profileMode === 6);
    const isSublayerBypassRefine = isLayerBlendMode && !isWeaveMode && !!interleavedSettings.sublayerStaircase && !interleavedSettings.enableBaseDisplacement;
    const effectiveRefineLength = isSublayerBypassRefine
      ? 999.0
      : ((isWeaveMode || isModulatedMode)
        ? Math.max(0.18, Math.min(settings.refineLength, (interleavedSettings.weavePitch || 1.6) / 4.0))
        : (isLayerBlendMode ? Math.max(settings.refineLength, 0.6) : settings.refineLength));

    const effectiveSettings = {
      ...settings,
      refineLength: effectiveRefineLength,
      colorSubMode: currentColorSubMode,
      lockExcludedForColor: format === 'multicolor-3mf',
      palette: currentColorPalette,
      interleavedThickness: interleavedSettings.layerThickness || 0.20,
      interleavedSublayerStaircase: !!interleavedSettings.sublayerStaircase,
      interleavedSublayerTopTool: interleavedSettings.sublayerTopTool ?? null,
      interleavedConvex: isLayerBlendMode ? 0.0 : (interleavedSettings.convexAmp ?? 0.35),
      interleavedConcave: isLayerBlendMode ? 0.0 : (interleavedSettings.concaveAmp ?? 0.00),
      interleavedProfileMode: interleavedSettings.profileMode ?? 0,
      interleavedNozzleDiameter: interleavedSettings.nozzleDiameter ?? 0.40,
      interleavedWeavePitch: interleavedSettings.weavePitch ?? 1.60,
      interleavedWeaveAmp: interleavedSettings.weaveAmp ?? 0.60,
      interleavedFlatAmpScale: interleavedSettings.flatAmpScale ?? 1.0,
      interleavedWeaveSolidFill: !!interleavedSettings.weaveSolidFill,
      interleavedShadingMode: interleavedSettings.shadingMode ?? 1,
      interleavedGamma: interleavedSettings.gamma ?? 1.0,
      interleavedInvertTools: !!interleavedSettings.invertTools,
      interleavedExclusionMode: interleavedSettings.exclusionMode ?? 0,
      shadingSource: interleavedSettings.shadingSource ?? 'texture',
      curvatureScale: interleavedSettings.curvatureScale ?? 1.0,
      curvatureBias: interleavedSettings.curvatureBias ?? 0.50,
      curvatureSmooth: interleavedSettings.curvatureSmooth ?? 2,
      curvatureInvert: !!interleavedSettings.curvatureInvert,
      filamentAngle: interleavedSettings.filamentAngle ?? 0,
      filamentSharpness: interleavedSettings.filamentSharpness ?? 0.30,
      filamentTwist: interleavedSettings.filamentTwist ?? 0.0,
      curvatureLuminance: (currentCurvatureResult && interleavedSettings.shadingSource === 'curvature') ? currentCurvatureResult.uniqueLuminance : null,
      interleavedToolIds: currentColorPalette && currentColorPalette.length > 0 ? currentColorPalette.map(p => p.toolId) : [1, 2],
      // For interleaved multi-tool mode, bypass pre-displacement & decimation during pipeline
      // only when enableBaseDisplacement is false (default) so we receive a pristine flat subdivided base mesh.
      // If enableBaseDisplacement is true, keep original BumpMesh amplitude displacement on the base mesh.
      ...(isLayerBlendMode && !interleavedSettings.enableBaseDisplacement ? {
        amplitude: 0,
        harvestFlatFaces: false,
        regularizeEnabled: false,
        maxTriangles: 1000000
      } : {})
    };
    const pipeInputs = _pipelineInputs ? _pipelineInputs() : null;
    if (!exportEntry) {
      const firstLayerWithMap = layers.find(l => l.visible && l.mapEntry);
      if (firstLayerWithMap) {
        exportEntry = firstLayerWithMap.mapEntry;
      } else if (_isProceduralColorActive()) {
        exportEntry = { name: interleavedSettings.shadingSource, imageData: { data: new Uint8ClampedArray([255, 255, 255, 255]) }, width: 1, height: 1 };
      } else if (!pipeInputs) {
        throw new Error('No active texture entry found');
      }
    }
    const result = await runPipeline({
      positions: pipeInputs ? pipeInputs.positions : currentGeometry.attributes.position.array,
      uvs: currentGeometry.attributes.uv ? currentGeometry.attributes.uv.array : null,
      faceWeights: pipeInputs ? (pipeInputs.faceWeights || faceWeights) : faceWeights,
      softExclude: pipeInputs ? pipeInputs.softExclude : null,
      curvaturePerVertex: (currentCurvatureResult && interleavedSettings.shadingSource === 'curvature')
        ? currentCurvatureResult.vertexLuminance
        : null,
      imageData: (pipeInputs && pipeInputs.imageData) ? pipeInputs.imageData : exportEntry.imageData,
      imgWidth: (pipeInputs && pipeInputs.imageData) ? pipeInputs.imgWidth : exportEntry.width,
      imgHeight: (pipeInputs && pipeInputs.imageData) ? pipeInputs.imgHeight : exportEntry.height,
      layers: pipeInputs?.layers || null,
      settings: effectiveSettings,
      bounds: currentBounds,
      regularizeOpts: _regularizeOpts(),
      mode: 'export',
    }, _onExportPipelineEvent, isStale);
    if (!result || isStale()) return;

    const exportWarnings = [];
    if (result.safetyCapHit) exportWarnings.push(t('warnings.safetyCapHit'));
    if (result.lockedOverBudget) exportWarnings.push(t('warnings.preserveOverBudget'));
    triLimitWarning.classList.toggle('hidden', exportWarnings.length === 0);
    triLimitWarning.textContent = exportWarnings.join(' ');

    if (result.repairStats) {
      const rs = result.repairStats;
      console.log(
        `%c[stlTexturizer] mesh repair (build 2026-06-10w): ` +
        `removed ${rs.beforeSlivers.toLocaleString()} zero-area slivers; ` +
        `final open=${rs.open}, non-manifold=${rs.nonManifold}, slivers=${rs.slivers} ` +
        `(${rs.tris.toLocaleString()} tris)`,
        'color:#0a0;font-weight:bold'
      );
    }

    const _shortSlug = (s, maxLen) => {
      const cleaned = String(s || '')
        .replace(/[^\w\-\u3040-\u30ff\u4e00-\u9faf]+/g, '-')
        .replace(/^-+|-+$/g, '');
      return cleaned.length > maxLen ? cleaned.slice(0, maxLen).replace(/-+$/, '') : (cleaned || 'model');
    };
    const modelSlug = _shortSlug(currentStlName || 'model', 18);
    const rawTexLabel = pipeInputs?.label || (activeMapEntry ? (activeMapEntry.isCustom ? 'custom' : activeMapEntry.name) : 'tex');
    const shadingSrc = (format === 'multicolor-3mf' && isLayerBlendMode) ? (interleavedSettings.shadingSource || 'texture') : 'texture';
    const sourceLabel = shadingSrc === 'filament'
      ? 'filament'
      : (shadingSrc === 'curvature' ? 'curvature' : _shortSlug(rawTexLabel, 14));
    const baseName = `${modelSlug}_${sourceLabel}`;

    if (format === 'multicolor-3mf') {
        const availableExportTools = (currentColorPalette && currentColorPalette.length > 0)
          ? currentColorPalette.map(p => p.toolId)
          : [1];
        const untexturedTool = settings.untexturedToolId || getOptimalUntexturedTool(availableExportTools);
        const quantLayers = pipeInputs?.layers
          ? pipeInputs.layers.map((l) => {
              let excludedTriangles = null;
              if (l.hardFaces && pipeInputs.positions) {
                const pos = pipeInputs.positions;
                const count = l.hardFaces.length;
                excludedTriangles = [];
                const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
                const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
                for (let i = 0; i < count; i++) {
                  if (l.hardFaces[i]) {
                    const b = i * 9;
                    pA.set(pos[b],   pos[b+1], pos[b+2]);
                    pB.set(pos[b+3], pos[b+4], pos[b+5]);
                    pC.set(pos[b+6], pos[b+7], pos[b+8]);
                    ab.subVectors(pB, pA);
                    ac.subVectors(pC, pA);
                    n.crossVectors(ab, ac).normalize();
                    const planeD = n.dot(pA);
                    excludedTriangles.push({
                      a: pA.clone(), b: pB.clone(), c: pC.clone(), n: n.clone(), planeD,
                      minX: Math.min(pA.x, pB.x, pC.x) - 0.3, maxX: Math.max(pA.x, pB.x, pC.x) + 0.3,
                      minY: Math.min(pA.y, pB.y, pC.y) - 0.3, maxY: Math.max(pA.y, pB.y, pC.y) + 0.3,
                      minZ: Math.min(pA.z, pB.z, pC.z) - 0.3, maxZ: Math.max(pA.z, pB.z, pC.z) + 0.3,
                    });
                  }
                }
              }
              const tmax = Math.max(l.imgWidth, l.imgHeight, 1);
              const aspectU = tmax / Math.max(l.imgWidth, 1);
              const aspectV = tmax / Math.max(l.imgHeight, 1);
              const settingsWithAspect = { ...settings, ...(l.settings || {}), textureAspectU: aspectU, textureAspectV: aspectV };
              return { ...l, excludedTriangles, settingsWithAspect };
            })
          : null;
      if (isLayerBlendMode) {
        setProgress(0.70, t('progress.slicingMesh'));
        await yieldFrame();
        if (exportToken !== myToken) return;

        // 1. Keep working space orientation so Z cuts strictly match the print build plate orientation the user sees.
        // Do NOT restore original file pose: in interleaved layer mode, the user's rotated/leveled orientation IS the print orientation!
        let workingMinZ = Infinity;
        let workingMaxZ = -Infinity;
        const pos = result.positions;
        for (let i = 2; i < pos.length; i += 3) {
          const z = pos[i];
          if (z < workingMinZ) workingMinZ = z;
          if (z > workingMaxZ) workingMaxZ = z;
        }
        if (!isFinite(workingMinZ)) { workingMinZ = 0; workingMaxZ = 50; }

        for (let i = 2; i < pos.length; i += 3) {
          pos[i] -= workingMinZ;
        }

        const groundedMinZ = 0.0;
        const groundedMaxZ = workingMaxZ - workingMinZ;

        const thickness = effectiveSettings.interleavedThickness || settings.interleavedThickness || 0.20;
        const totalLayers = Math.max(1, Math.ceil(groundedMaxZ / thickness) + 1);

        const isWeaveMode = (effectiveSettings.interleavedProfileMode === 2 || effectiveSettings.interleavedProfileMode === 3 || effectiveSettings.interleavedProfileMode === 4 || effectiveSettings.interleavedProfileMode === 5);
        const isSublayerStaircase = !isWeaveMode && !!effectiveSettings.interleavedSublayerStaircase;

        // 3. Slice all triangles at exact layer boundaries for non-weave, non-sublayer modes (flat step, louver, modulated)
        const cutOffset = 0.005;
        let sliced = null;
        if (!isWeaveMode && !isSublayerStaircase) {
          sliced = sliceMeshWatertight(pos, result.normals, groundedMinZ + cutOffset, thickness, totalLayers, result.excludeWeights || null);
        }

        setProgress(0.78, t('progress.applyingLayerDisplacement'));
        await yieldFrame();
        if (exportToken !== myToken) return;

        // 4. Sample texture and apply layer-aligned displacement:
        // Build 3D spatial grid (Forward-Star / Flat TypedArray) for instantaneous, zero-allocation, 100% exact curvature lookup
        let curvatureGrid = null;
        if (effectiveSettings.shadingSource === 'curvature') {
          triggerCurvatureUpdate();
        }
        if (effectiveSettings.shadingSource === 'curvature' && currentCurvatureResult) {
          const uPos = currentCurvatureResult.uniquePositions;
          const uLum = currentCurvatureResult.uniqueLuminance;
          const uCount = currentCurvatureResult.uniqueCount;

          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (let i = 0; i < uCount; i++) {
            const px = uPos[i * 3], py = uPos[i * 3 + 1], pz = uPos[i * 3 + 2];
            if (px < minX) minX = px; if (px > maxX) maxX = px;
            if (py < minY) minY = py; if (py > maxY) maxY = py;
            if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
          }
          const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
          const diag = Math.hypot(spanX, spanY, spanZ) || (currentBounds ? currentBounds.size.length() : 100);
          const CELL = Math.max(1.5, diag / 60);
          const invCell = 1.0 / CELL;

          const gMinX = Math.floor(minX * invCell) - 1;
          const gMinY = Math.floor(minY * invCell) - 1;
          const gMinZ = Math.floor(minZ * invCell) - 1;
          const gMaxX = Math.floor(maxX * invCell) + 1;
          const gMaxY = Math.floor(maxY * invCell) + 1;
          const gMaxZ = Math.floor(maxZ * invCell) + 1;
          const numX = gMaxX - gMinX + 1;
          const numY = gMaxY - gMinY + 1;
          const numZ = gMaxZ - gMinZ + 1;
          const numXY = numX * numY;
          const totalCells = numX * numY * numZ;

          const head = new Int32Array(totalCells);
          head.fill(-1);
          const next = new Int32Array(uCount);

          for (let i = 0; i < uCount; i++) {
            const gx = Math.floor(uPos[i * 3] * invCell) - gMinX;
            const gy = Math.floor(uPos[i * 3 + 1] * invCell) - gMinY;
            const gz = Math.floor(uPos[i * 3 + 2] * invCell) - gMinZ;
            if (gx >= 0 && gx < numX && gy >= 0 && gy < numY && gz >= 0 && gz < numZ) {
              const cIdx = gx + gy * numX + gz * numXY;
              next[i] = head[cIdx];
              head[cIdx] = i;
            } else {
              next[i] = -1;
            }
          }

          curvatureGrid = {
            uPos,
            uLum,
            head,
            next,
            invCell,
            gMinX,
            gMinY,
            gMinZ,
            numX,
            numY,
            numZ,
            numXY
          };
        }

        const exportPalette = currentColorPalette || [];
        const toolIds = exportPalette && exportPalette.length > 0
          ? [...new Set(exportPalette.map(p => p.toolId))]
          : [1, 2];

        const tmax = Math.max(exportEntry.width, exportEntry.height, 1);
        const aspectU = tmax / Math.max(exportEntry.width, 1);
        const aspectV = tmax / Math.max(exportEntry.height, 1);
        const settingsWithAspect = { ...settings, textureAspectU: aspectU, textureAspectV: aspectV };

        // Build 3D spatial grid for fast nearest-vertex UV lookup when Mesh UV mode is active
        let uvGrid = null;
        if (settingsWithAspect.mappingMode === MODE_MESH_UV && result.uvs) {
          const uPos = pos; // grounded positions (z = workingZ - workingMinZ)
          const uUV  = result.uvs;
          const uCount = Math.min((uPos.length / 3) | 0, (uUV.length / 2) | 0);
          if (uCount > 0) {
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            for (let i = 0; i < uCount; i++) {
              const px = uPos[i * 3], py = uPos[i * 3 + 1], pz = uPos[i * 3 + 2];
              if (px < minX) minX = px; if (px > maxX) maxX = px;
              if (py < minY) minY = py; if (py > maxY) maxY = py;
              if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
            }
            const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 100;
            const CELL = Math.max(1.0, diag / 64);
            const invCell = 1.0 / CELL;
            const gMinX = Math.floor(minX * invCell) - 1;
            const gMinY = Math.floor(minY * invCell) - 1;
            const gMinZ = Math.floor(minZ * invCell) - 1;
            const gMaxX = Math.floor(maxX * invCell) + 1;
            const gMaxY = Math.floor(maxY * invCell) + 1;
            const gMaxZ = Math.floor(maxZ * invCell) + 1;
            const numX = gMaxX - gMinX + 1;
            const numY = gMaxY - gMinY + 1;
            const numZ = gMaxZ - gMinZ + 1;
            const numXY = numX * numY;
            const totalCells = numX * numY * numZ;
            const head = new Int32Array(totalCells);
            head.fill(-1);
            const next = new Int32Array(uCount);
            for (let i = 0; i < uCount; i++) {
              const gx = Math.floor(uPos[i * 3] * invCell) - gMinX;
              const gy = Math.floor(uPos[i * 3 + 1] * invCell) - gMinY;
              const gz = Math.floor(uPos[i * 3 + 2] * invCell) - gMinZ;
              if (gx >= 0 && gx < numX && gy >= 0 && gy < numY && gz >= 0 && gz < numZ) {
                const cIdx = gx + gy * numX + gz * numXY;
                next[i] = head[cIdx];
                head[cIdx] = i;
              } else {
                next[i] = -1;
              }
            }
            uvGrid = { uPos, uUV, head, next, invCell, gMinX, gMinY, gMinZ, numX, numY, numZ, numXY };
          }
        }

        const _sampleTmpP = new THREE.Vector3();
        const _sampleTmpN = new THREE.Vector3();
        const sampleFn = (x, y, z, nx, ny, nz) => {
          if (effectiveSettings.shadingSource === 'filament') {
            return computeFilamentBlend(nx, ny, Math.max(0, z), toolIds, {
              angleDeg: effectiveSettings.filamentAngle ?? 0,
              sharpness: effectiveSettings.filamentSharpness ?? 0.30,
              twistDegPerMm: effectiveSettings.filamentTwist ?? 0.0,
              invert: !!effectiveSettings.interleavedInvertTools,
              shadingMode: effectiveSettings.interleavedShadingMode ?? 1,
            });
          }

          if (curvatureGrid) {
            const { uPos, uLum, head, next, invCell, gMinX, gMinY, gMinZ, numX, numY, numZ, numXY } = curvatureGrid;
            // Map sliced vertex coordinates back to working space where curvature was computed
            const wx = x;
            const wy = y;
            const wz = z + workingMinZ;
            const cx = Math.floor(wx * invCell) - gMinX;
            const cy = Math.floor(wy * invCell) - gMinY;
            const cz = Math.floor(wz * invCell) - gMinZ;

            let bestDistSq = 1e9;
            let bestIdx = -1;

            // Step 1: Immediate 27-cell neighborhood (fast path, zero allocation, hits >99.9% of vertices)
            const minDX = Math.max(0, cx - 1), maxDX = Math.min(numX - 1, cx + 1);
            const minDY = Math.max(0, cy - 1), maxDY = Math.min(numY - 1, cy + 1);
            const minDZ = Math.max(0, cz - 1), maxDZ = Math.min(numZ - 1, cz + 1);

            for (let gz = minDZ; gz <= maxDZ; gz++) {
              const offsetZ = gz * numXY;
              for (let gy = minDY; gy <= maxDY; gy++) {
                const cellBase = gy * numX + offsetZ;
                for (let gx = minDX; gx <= maxDX; gx++) {
                  let idx = head[gx + cellBase];
                  while (idx !== -1) {
                    const ex = uPos[idx * 3] - wx;
                    const ey = uPos[idx * 3 + 1] - wy;
                    const ez = uPos[idx * 3 + 2] - wz;
                    const dSq = ex * ex + ey * ey + ez * ez;
                    if (dSq < bestDistSq) {
                      bestDistSq = dSq;
                      bestIdx = idx;
                    }
                    idx = next[idx];
                  }
                }
              }
            }

            // Step 2: Fallback 125-cell neighborhood if vertex is outside immediate bounding cell (isolated/displaced)
            if (bestIdx === -1) {
              const sMinDX = Math.max(0, cx - 2), sMaxDX = Math.min(numX - 1, cx + 2);
              const sMinDY = Math.max(0, cy - 2), sMaxDY = Math.min(numY - 1, cy + 2);
              const sMinDZ = Math.max(0, cz - 2), sMaxDZ = Math.min(numZ - 1, cz + 2);
              for (let gz = sMinDZ; gz <= sMaxDZ; gz++) {
                const offsetZ = gz * numXY;
                for (let gy = sMinDY; gy <= sMaxDY; gy++) {
                  const cellBase = gy * numX + offsetZ;
                  for (let gx = sMinDX; gx <= sMaxDX; gx++) {
                    let idx = head[gx + cellBase];
                    while (idx !== -1) {
                      const ex = uPos[idx * 3] - wx;
                      const ey = uPos[idx * 3 + 1] - wy;
                      const ez = uPos[idx * 3 + 2] - wz;
                      const dSq = ex * ex + ey * ey + ez * ez;
                      if (dSq < bestDistSq) {
                        bestDistSq = dSq;
                        bestIdx = idx;
                      }
                      idx = next[idx];
                    }
                  }
                }
              }
            }

            let lum = (bestIdx >= 0 && uLum[bestIdx] !== undefined) ? uLum[bestIdx] : (interleavedSettings.curvatureBias ?? 0.5);
            if (interleavedSettings.gamma && Math.abs(interleavedSettings.gamma - 1.0) > 0.01) {
              lum = Math.pow(Math.max(0.0, Math.min(1.0, lum)), Math.max(0.01, interleavedSettings.gamma));
            }
            if (interleavedSettings.invertTools) {
              lum = 1.0 - lum;
            }
            const targetTool = (lum >= 0.5) ? toolIds[0] : (toolIds[1] ?? toolIds[0]);
            return { targetTool, blendWeight: lum, multiColorInfo: null };
          }

          let meshUV = null;
          if (uvGrid) {
            const { uPos, uUV, head, next, invCell, gMinX, gMinY, gMinZ, numX, numY, numZ, numXY } = uvGrid;
            const cx = Math.floor(x * invCell) - gMinX;
            const cy = Math.floor(y * invCell) - gMinY;
            const cz = Math.floor(z * invCell) - gMinZ;
            let bestDistSq = 1e9;
            let bestIdx = -1;
            for (let rad = 1; rad <= 3 && bestIdx === -1; rad++) {
              const minDX = Math.max(0, cx - rad), maxDX = Math.min(numX - 1, cx + rad);
              const minDY = Math.max(0, cy - rad), maxDY = Math.min(numY - 1, cy + rad);
              const minDZ = Math.max(0, cz - rad), maxDZ = Math.min(numZ - 1, cz + rad);
              for (let gz = minDZ; gz <= maxDZ; gz++) {
                const offsetZ = gz * numXY;
                for (let gy = minDY; gy <= maxDY; gy++) {
                  const cellBase = gy * numX + offsetZ;
                  for (let gx = minDX; gx <= maxDX; gx++) {
                    let idx = head[gx + cellBase];
                    while (idx !== -1) {
                      const ex = uPos[idx * 3] - x;
                      const ey = uPos[idx * 3 + 1] - y;
                      const ez = uPos[idx * 3 + 2] - z;
                      const dSq = ex * ex + ey * ey + ez * ez;
                      if (dSq < bestDistSq) {
                        bestDistSq = dSq;
                        bestIdx = idx;
                      }
                      idx = next[idx];
                    }
                  }
                }
              }
            }
            if (bestIdx >= 0) {
              meshUV = { u: uUV[bestIdx * 2], v: uUV[bestIdx * 2 + 1] };
            }
          }

          _sampleTmpP.set(x, y, z + workingMinZ);
          _sampleTmpN.set(nx, ny, nz);
          const uvResult = computeUV(_sampleTmpP, _sampleTmpN, settingsWithAspect.mappingMode, settingsWithAspect, currentBounds, meshUV);
          let u = 0, v = 0;
          if (uvResult && uvResult.triplanar) {
            let maxW = -1;
            for (const s of uvResult.samples) {
              if (s.w > maxW) { maxW = s.w; u = s.u; v = s.v; }
            }
          } else if (uvResult) {
            u = uvResult.u;
            v = uvResult.v;
          }

          let targetTool = (exportPalette.length > 0)
            ? getToolAtUV(exportEntry.imageData.data, exportEntry.width, exportEntry.height, u, v, exportPalette)
            : 1;

          let blendWeight = 1.0;
          let multiColorInfo = null;

          if (quantLayers && quantLayers.length > 0) {
            let activeLayerFound = false;
            for (let li = 0; li < quantLayers.length; li++) {
              const ql = quantLayers[li];
              if (ql.excludedTriangles && ql.excludedTriangles.length > 0) {
                let layerMasked = false;
                const px = _sampleTmpP.x, py = _sampleTmpP.y, pz = _sampleTmpP.z;
                for (let k = 0; k < ql.excludedTriangles.length; k++) {
                  const t = ql.excludedTriangles[k];
                  if (px < t.minX || px > t.maxX || py < t.minY || py > t.maxY || pz < t.minZ || pz > t.maxZ) continue;
                  if (_sampleTmpN.dot(t.n) < 0.85) continue;
                  if (Math.abs(t.n.dot(_sampleTmpP) - t.planeD) > 0.4) continue;
                  if (isPointInTri(_sampleTmpP, t.a, t.b, t.c, t.n)) {
                    layerMasked = true;
                    break;
                  }
                }
                if (layerMasked) continue;
              }

              let lu = 0, lv = 0;
              if (ql.stamp) {
                const st = stampUV(_sampleTmpP, _sampleTmpN, ql.stamp);
                if (st.cover < 0.5) continue;
                lu = st.u; lv = st.v;
              } else {
                const lmode = ql.settingsWithAspect.mappingMode ?? 5;
                const uvRes = computeUV(_sampleTmpP, _sampleTmpN, lmode, ql.settingsWithAspect, currentBounds, meshUV);
                if (uvRes && uvRes.triplanar) {
                  let maxW = -1;
                  for (const s of uvRes.samples) {
                    if (s.w > maxW) { maxW = s.w; lu = s.u; lv = s.v; }
                  }
                } else if (uvRes) {
                  lu = uvRes.u;
                  lv = uvRes.v;
                }
              }

              u = lu;
              v = lv;
              activeLayerFound = true;

              if (exportPalette.length > 0) {
                targetTool = getToolAtUV(ql.imageData.data, ql.imgWidth, ql.imgHeight, u, v, exportPalette);
              }
              if (exportPalette.length > 0 && effectiveSettings.interleavedShadingMode === 1) {
                const rgb = sampleRGBBilinear(ql.imageData.data, ql.imgWidth, ql.imgHeight, u, v);
                const gamma = effectiveSettings.interleavedGamma ?? 1.0;
                const invert = !!effectiveSettings.interleavedInvertTools;
                multiColorInfo = computeMultiColorBlend(rgb, exportPalette, gamma, invert);
                targetTool = (multiColorInfo.t >= 0.5) ? multiColorInfo.toolA : multiColorInfo.toolB;
                blendWeight = multiColorInfo.t;
              }
            }

            if (!activeLayerFound) {
              targetTool = untexturedTool || 4;
              blendWeight = 1.0;
              multiColorInfo = null;
            }
          } else {
            if (exportPalette.length > 0 && effectiveSettings.interleavedShadingMode === 1) {
              const rgb = sampleRGBBilinear(exportEntry.imageData.data, exportEntry.width, exportEntry.height, u, v);
              const gamma = effectiveSettings.interleavedGamma ?? 1.0;
              const invert = !!effectiveSettings.interleavedInvertTools;
              multiColorInfo = computeMultiColorBlend(rgb, exportPalette, gamma, invert);
              targetTool = (multiColorInfo.t >= 0.5) ? multiColorInfo.toolA : multiColorInfo.toolB;
              blendWeight = multiColorInfo.t;
            }
          }

          return { targetTool, blendWeight, multiColorInfo, u, v };
        };

        const convexAmp = interleavedSettings.convexAmp ?? 0.35;
        const concaveAmp = interleavedSettings.concaveAmp ?? 0.00;
        const untexturedTool = settings.untexturedToolId || getOptimalUntexturedTool(toolIds);

        const exclusionMode = effectiveSettings.interleavedExclusionMode ?? interleavedSettings.exclusionMode ?? 0;

        let finalPositions, finalNormals, triTools;

        if (isWeaveMode) {
          // 🧶 断面四角の輪ゴム積層 / 中充填レーザーカット生成エンジン（全モデル・任意STL対応！）
          // 円柱プリセットは幾何学的真円、頭部モデル等の任意STLは各層の水平断面輪郭 R(theta, z) を自動追従！
          const cx = currentBounds ? currentBounds.center.x : 0;
          const cy = currentBounds ? currentBounds.center.y : 0;
          const sx = currentBounds ? (currentBounds.max.x - currentBounds.min.x) : 40;
          const sy = currentBounds ? (currentBounds.max.y - currentBounds.min.y) : 40;
          const rAvg = Math.max(1.0, (sx + sy) * 0.25);
          const pitch = Math.max(0.2, effectiveSettings.interleavedWeavePitch ?? 1.60);
          const wallThickness = Math.max(0.10, effectiveSettings.interleavedNozzleDiameter ?? 0.40);

          const tube = generateWeaveRubberBandTube({
            meshPositions: (currentPresetKey === 'cylinder') ? null : pos,
            radius: rAvg,
            cx,
            cy,
            minZ: groundedMinZ,
            thickness,
            wallThickness,
            totalLayers,
            toolIds,
            profileMode: effectiveSettings.interleavedProfileMode,
            pitch,
            convexVal: convexAmp,
            concaveVal: concaveAmp,
            sampleFn,
            toolWeaveModes: interleavedSettings.toolWeaveModes,
            flatAmpScale: effectiveSettings.interleavedFlatAmpScale ?? interleavedSettings.flatAmpScale ?? 1.0,
            solidFill: !!(effectiveSettings.interleavedWeaveSolidFill ?? interleavedSettings.weaveSolidFill),
          });

          const triCount = tube.triCount || Math.floor(tube.positions.length / 9);
          finalPositions = (tube.positions.length > triCount * 9)
            ? tube.positions.subarray(0, triCount * 9)
            : tube.positions;
          finalNormals = (tube.normals && tube.normals.length > triCount * 9)
            ? tube.normals.subarray(0, triCount * 9)
            : tube.normals;
          triTools = (tube.tools && tube.tools.length > triCount)
            ? tube.tools.subarray(0, triCount)
            : tube.tools;
        } else if (isSublayerStaircase) {
          // 🪜 サブレイヤー階段化（造形ピッチ = thickness、色ピッチ = thickness / 色数）
          const subMesh = generateSublayerStaircaseMesh({
            positions: pos,
            normals: result.normals,
            excludeWeights: result.excludeWeights || null,
            minZ: groundedMinZ,
            maxZ: groundedMaxZ,
            shapePitch: thickness,
            toolIds,
            topToolId: effectiveSettings.interleavedSublayerTopTool ?? null,
            convexVal: convexAmp,
            concaveVal: concaveAmp,
            profileMode: effectiveSettings.interleavedProfileMode,
            shadingMode: effectiveSettings.interleavedShadingMode,
            sampleFn,
            untexturedTool,
            exclusionMode,
            weaveParams: {
              pitch: Math.max(0.2, effectiveSettings.interleavedWeavePitch ?? 1.60),
              amp: Math.max(0.01, effectiveSettings.interleavedWeaveAmp ?? 0.60),
              profileMode: effectiveSettings.interleavedProfileMode,
              bounds: currentBounds,
              toolWeaveModes: interleavedSettings.toolWeaveModes,
              flatAmpScale: effectiveSettings.interleavedFlatAmpScale ?? interleavedSettings.flatAmpScale ?? 1.0,
            },
          });
          finalPositions = subMesh.positions;
          finalNormals = subMesh.normals;
          triTools = subMesh.triTools;
        } else {
          // 通常のフラット段差 (Profile 0) / 45°ルーバー (Profile 1)
          const aligned = applyLayerAlignedDisplacement(
            sliced,
            groundedMinZ + cutOffset,
            thickness,
            toolIds,
            convexAmp,
            concaveAmp,
            effectiveSettings.interleavedProfileMode,
            effectiveSettings.interleavedShadingMode,
            sampleFn,
            untexturedTool,
            exclusionMode,
            {
              pitch: Math.max(0.2, effectiveSettings.interleavedWeavePitch ?? 1.60),
              amp: Math.max(0.01, effectiveSettings.interleavedWeaveAmp ?? 0.60),
              profileMode: effectiveSettings.interleavedProfileMode,
              bounds: currentBounds,
              toolWeaveModes: interleavedSettings.toolWeaveModes,
              flatAmpScale: effectiveSettings.interleavedFlatAmpScale ?? interleavedSettings.flatAmpScale ?? 1.0,
            }
          );

          finalPositions = aligned.positions;
          finalNormals = aligned.normals;
          triTools = aligned.triTools;
        }

        finalGeometry = new THREE.BufferGeometry();
        finalGeometry.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
        if (finalNormals) finalGeometry.setAttribute('normal', new THREE.BufferAttribute(finalNormals, 3));
        finalGeometry.computeBoundingBox();
        finalGeometry.computeBoundingSphere();

        const thumbUrl = generateColorThumbnail(finalGeometry, triTools, exportPalette, 256);
        await exportMultiColor3MF(
          finalGeometry,
          triTools,
          exportPalette,
          `${baseName}_${exportPalette.length}T.3mf`,
          thumbUrl,
          (frac, key) => setProgress(frac, t(key)),
          { multiVolume: isWeaveMode }
        );
      } else {
        setProgress(0.75, t('progress.assigningTools'));
        await yieldFrame();
        if (exportToken !== myToken) return;

        // 1. Build geometry in working space for UV & angle alignment
        finalGeometry = new THREE.BufferGeometry();
        finalGeometry.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
        if (result.normals) finalGeometry.setAttribute('normal', new THREE.BufferAttribute(result.normals, 3));
        if (result.uvs) finalGeometry.setAttribute('uv', new THREE.BufferAttribute(result.uvs, 2));
        if (result.excludeWeights) {
          finalGeometry.setAttribute('excludeWeight', new THREE.BufferAttribute(result.excludeWeights, 1));
        }

        const excludedTris = quantLayers
          ? null
          : extractExcludedTriangles(currentGeometry, excludedFaces, selectionMode, settings);
        const triTools = assignToolsToTriangles(
          finalGeometry,
          exportEntry ? exportEntry.imageData : (pipeInputs?.imageData || null),
          exportEntry ? exportEntry.width : (pipeInputs?.imgWidth || 1),
          exportEntry ? exportEntry.height : (pipeInputs?.imgHeight || 1),
          effectiveSettings,
          currentBounds,
          currentColorPalette,
          untexturedTool,
          excludedTris,
          quantLayers
        );

        const exportPalette = currentColorPalette;
        const thumbUrl = generateColorThumbnail(finalGeometry, triTools, exportPalette, 256);

        // 2. Restore original model pose on the solid geometry
        _restoreOriginalPose(result.positions, result.normals);
        await exportMultiColor3MF(
          finalGeometry,
          triTools,
          exportPalette,
          `${baseName}_q${exportPalette.length}T.3mf`,
          thumbUrl,
          (frac, key) => setProgress(frac, t(key))
        );
      }
    } else {
      _restoreOriginalPose(result.positions, result.normals);

      finalGeometry = new THREE.BufferGeometry();
      finalGeometry.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
      if (result.normals) finalGeometry.setAttribute('normal', new THREE.BufferAttribute(result.normals, 3));

      if (format === '3mf') {
        const thumbUrl = getViewerThumbnail(256);
        await export3MF(
          finalGeometry,
          `${baseName}.3mf`,
          thumbUrl,
          (frac, key) => setProgress(frac, t(key))
        );
      } else {
        setProgress(0.95, t('progress.writingStl'));
        await yieldFrame();
        if (exportToken !== myToken) return;
        exportSTL(finalGeometry, `${baseName}.stl`);
      }
    }
    exportSucceeded = true;

    setProgress(1.0, t('progress.done'));
    setTimeout(() => {
      exportProgress.classList.add('hidden');
      setProgress(0, '');
    }, 1500);
  } catch (err) {
    console.error('Export failed:', err);
    if (/maximum size|out of memory|alloc/i.test(err.message)) {
      alert(t('alerts.exportOOM'));
    } else {
      alert(t('alerts.exportFailed', { msg: err.message }));
    }
  } finally {
    // Intermediate geometries live inside the pipeline (worker or inline) and
    // are disposed there; only the reconstructed output remains on this side.
    if (finalGeometry) finalGeometry.dispose();
    // Hide progress immediately on error or stale abort; success hides it after 1500 ms.
    if (!exportSucceeded) exportProgress.classList.add('hidden');
    isExporting = false;
    // Strictly preserve user's chosen sub-mode (Interleaved vs Quantize)
    const targetSubMode = (settings.quantizeMode === 'gamut') ? 1 : currentColorSubMode;
    switchColorSubMode(targetSubMode, false);
    exportBtn.classList.remove('busy');
    export3mfBtn.classList.remove('busy');
    if (exportMultiColor3mfBtn) exportMultiColor3mfBtn.classList.remove('busy');
  }
}

// ── Pipeline progress mapping (worker events → progress bar) ────────────────
// Same fractions and labels as the old inline pipeline.

function _onExportPipelineEvent(stage, p, info) {
  switch (stage) {
    case 'subdivide1': {
      const label = info && info.triCount != null
        ? t('progress.refining', { cur: info.triCount.toLocaleString(), edge: info.longestEdge.toFixed(2) })
        : t('progress.subdividing');
      setProgress(0.02 + p * 0.28, label);
      break;
    }
    case 'regularize':
      setProgress(0.30, t('progress.regularizing'));
      break;
    case 'subdivide2': {
      const label = info && info.triCount != null
        ? t('progress.refining', { cur: info.triCount.toLocaleString(), edge: info.longestEdge.toFixed(2) })
        : t('progress.subdividing');
      setProgress(0.32 + p * 0.06, label);
      break;
    }
    case 'displace':
      if (p === 0) setProgress(0.38, t('progress.applyingDisplacement', { n: info.triCount.toLocaleString() }));
      else setProgress(0.38 + p * 0.32, t('progress.displacingVertices'));
      break;
    case 'decimate':
      if (info.needsDecimation) {
        if (p === 0) {
          setProgress(0.71, t('progress.decimatingTo', { from: info.from.toLocaleString(), to: settings.maxTriangles.toLocaleString() }));
        } else {
          const cur = Math.round(info.from - (info.from - settings.maxTriangles) * p);
          setProgress(0.71 + p * 0.25, t('progress.decimating', { cur: cur.toLocaleString(), to: settings.maxTriangles.toLocaleString() }));
        }
      } else {
        setProgress(0.71 + p * 0.25, t('progress.harvestingFlat'));
      }
      break;
    case 'repair':
      setProgress(0.96, t('progress.repairingMesh'));
      break;
  }
}

function _onBakePipelineEvent(stage, p, info) {
  switch (stage) {
    case 'subdivide1': {
      const label = info && info.triCount != null
        ? t('progress.refining', { cur: info.triCount.toLocaleString(), edge: info.longestEdge.toFixed(2) })
        : t('progress.subdividing');
      setBakeProgress(0.02 + p * 0.34, label);
      break;
    }
    case 'regularize':
      setBakeProgress(0.36, t('progress.regularizing'));
      break;
    case 'subdivide2': {
      const label = info && info.triCount != null
        ? t('progress.refining', { cur: info.triCount.toLocaleString(), edge: info.longestEdge.toFixed(2) })
        : t('progress.subdividing');
      setBakeProgress(0.38 + p * 0.09, label);
      break;
    }
    case 'displace':
      if (p === 0) setBakeProgress(0.47, t('progress.applyingDisplacement', { n: info.triCount.toLocaleString() }));
      else setBakeProgress(0.47 + p * 0.40, t('progress.displacingVertices'));
      break;
  }
}

// ── Export worker management ─────────────────────────────────────────────────
// One persistent module worker runs the export/bake pipeline off the main
// thread. If it can't initialise (very old browser, CDN unreachable from the
// worker) the pipeline runs inline exactly as before — same module, same code.

let _pipelineWorker = null;
let _pipelineWorkerFailed = false; // hard init failure → stop retrying
let _pipelineWorkerInit = null;    // in-flight init promise (warmup + export may race)

// Resolve the cached worker, initialising it at most once. Returns null when
// the worker can't run here (the caller then uses the inline pipeline).
function ensurePipelineWorker() {
  if (_pipelineWorkerFailed) return Promise.resolve(null);
  if (_pipelineWorker) return Promise.resolve(_pipelineWorker);
  if (!_pipelineWorkerInit) {
    _pipelineWorkerInit = _initPipelineWorker().then(
      (w) => { _pipelineWorker = w; _pipelineWorkerInit = null; return w; },
      (err) => {
        _pipelineWorkerFailed = true;
        _pipelineWorkerInit = null;
        console.warn('[stlTexturizer] export worker unavailable — running pipeline on the main thread:', err.message);
        return null;
      }
    );
  }
  return _pipelineWorkerInit;
}

// Warm the worker up during idle time after load: the worker boot includes
// fetching three.js (workers ignore the page import map), and doing that now
// keeps it off the first export's critical path.
{
  const warm = () => { ensurePipelineWorker(); };
  const schedule = () => {
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 8000 });
    else setTimeout(warm, 3000);
  };
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
}

function _initPipelineWorker() {
  return new Promise((resolve, reject) => {
    let w;
    try {
      w = new Worker(new URL('./exportWorker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err);
      return;
    }
    const fail = (msg) => { try { w.terminate(); } catch {} reject(new Error(msg)); };
    const timer = setTimeout(() => fail('worker init timeout'), 20000);
    w.onmessage = (e) => {
      if (e.data && e.data.type === 'ready') {
        clearTimeout(timer);
        w.onmessage = null;
        w.onerror = null;
        resolve(w);
      }
    };
    w.onerror = (e) => { clearTimeout(timer); fail((e && e.message) || 'worker failed to load'); };
  });
}

async function runPipeline(input, onEvent, isStale) {
  // Prefer the worker. Fall back to inline ONLY on init failure — a pipeline
  // error inside the worker (e.g. OOM) must propagate to the caller's alert,
  // not silently re-run the same doomed job on the main thread.
  const w = await ensurePipelineWorker();
  if (isStale()) return null;
  if (!w) {
    return runExportPipeline(input, onEvent, isStale);
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => { w.onmessage = null; w.onerror = null; w.onmessageerror = null; };
    const kill = () => { cleanup(); try { w.terminate(); } catch {} _pipelineWorker = null; };
    w.onmessage = (e) => {
      const m = e.data;
      if (isStale()) { kill(); resolve(null); return; } // aborted → stop the worker's CPU burn
      if (m.type === 'progress') onEvent(m.stage, m.p, m.info);
      else if (m.type === 'done') { cleanup(); resolve(m.result); }
      else if (m.type === 'error') { cleanup(); reject(new Error(m.message)); }
    };
    w.onerror = (e) => { kill(); reject(new Error((e && e.message) || 'export worker crashed')); };
    w.onmessageerror = () => { kill(); reject(new Error('export worker message deserialization failed')); };
    w.postMessage({ cmd: 'run', input });
  });
}

function setProgress(fraction, label) {
  const pct = Math.round(fraction * 100);
  exportProgBar.style.width = `${pct}%`;
  exportProgPct.textContent = `${pct}%`;
  exportProgLbl.textContent = label;
}

// ── Smooth Bottom (advanced feature) ────────────────────────────────────────
// Snaps every vertex within `tol` of the bottom plane onto it, so the bed-
// contact surface comes out perfectly flat — implementation lives in
// exportPipeline.js (snapBottomToFlat) so it runs inside the worker.

function setBakeProgress(fraction, label) {
  const pct = Math.round(fraction * 100);
  bakeProgBar.style.width = `${pct}%`;
  bakeProgPct.textContent = `${pct}%`;
  bakeProgLbl.textContent = label;
}

// ── Bake Textures (beta) ─────────────────────────────────────────────────────
// Apply the current displacement texture to currentGeometry and adopt the
// result as the working model so the user can keep editing on the textured
// mesh. By default, masks the just-baked faces in the new exclusion set.
//
// Pipeline: subdivide → applyDisplacement → (optional) flat-bottom clamp.
// Decimation is intentionally skipped — decimate() drops the per-face parent
// mapping needed to translate "which input faces were textured" into the new
// mesh's triangle indices. Final decimation still happens on Export.
async function bakeTextures() {
  if (!currentGeometry || !_hasTexturedLayer() || isBaking || isExporting) return;
  isBaking = true;
  bakeBtn.classList.add('busy');
  bakeBtn.disabled = true;
  bakeProgress.classList.remove('hidden');

  if (precisionMaskingEnabled) deactivatePrecisionMasking();

  let displaced  = null;
  let succeeded  = false;

  try {
    setBakeProgress(0.02, t('progress.subdividing'));
    await yieldFrame();

    // Mirror handleExport's pre-flight: combine user mask + angle masking
    // into per-vertex weights for subdivision, plus soft-brush paint (or the
    // per-layer masks when several layers are visible).
    const inputs = _pipelineInputs();
    const faceWeights = inputs.faceWeights;

    const effectiveSettings = {
      ...settings,
      colorSubMode: currentColorSubMode,
      palette: currentColorPalette,
      interleavedThickness: interleavedSettings.layerThickness || 0.20,
      interleavedConvex: interleavedSettings.convexAmp ?? 0.35,
      interleavedConcave: interleavedSettings.concaveAmp ?? 0.00,
      interleavedProfileMode: interleavedSettings.profileMode ?? 0,
      interleavedShadingMode: interleavedSettings.shadingMode ?? 1,
      interleavedExclusionMode: interleavedSettings.exclusionMode ?? 0,
      interleavedToolIds: currentColorPalette && currentColorPalette.length > 0 ? currentColorPalette.map(p => p.toolId) : [1, 2],
    };
    const result = await runPipeline({
      positions: inputs.positions,
      uvs: currentGeometry.attributes.uv ? currentGeometry.attributes.uv.array : null,
      faceWeights,
      softExclude: inputs.softExclude,
      imageData: inputs.imageData,
      imgWidth: inputs.imgWidth,
      imgHeight: inputs.imgHeight,
      layers: inputs.layers,
      settings: effectiveSettings,
      bounds: currentBounds,
      regularizeOpts: _regularizeOpts(),
      mode: 'bake',
    }, _onBakePipelineEvent, () => false);
    if (!result) throw new Error('bake pipeline aborted');

    const faceParentId = result.faceParentId;
    displaced = new THREE.BufferGeometry();
    displaced.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
    if (result.normals) displaced.setAttribute('normal', new THREE.BufferAttribute(result.normals, 3));
    if (result.uvs) displaced.setAttribute('uv', new THREE.BufferAttribute(result.uvs, 2));

    setBakeProgress(0.90, t('progress.finalizing'));
    await yieldFrame();

    let preExcluded = null;
    if (bakeMaskChk.checked) {
      preExcluded = [];
      const wasParentExcluded = faceWeights
        ? (parentIdx) => faceWeights[parentIdx * 3] > 0.99
        : () => false; // no exclusions at all → every face was textured
      for (let i = 0; i < faceParentId.length; i++) {
        if (!wasParentExcluded(faceParentId[i])) preExcluded.push(i);
      }
    }

    displaced.computeBoundingBox();
    const bb = displaced.boundingBox;
    const newBounds = {
      min:    bb.min.clone(),
      max:    bb.max.clone(),
      size:   new THREE.Vector3().subVectors(bb.max, bb.min),
      center: new THREE.Vector3().addVectors(bb.min, bb.max).multiplyScalar(0.5),
    };

    adoptBakedGeometry(displaced, newBounds, { preExcludedFaces: preExcluded });
    displaced = null; // ownership transferred to currentGeometry

    succeeded = true;
    setBakeProgress(1.0, t('progress.done'));
    setTimeout(() => { bakeProgress.classList.add('hidden'); setBakeProgress(0, ''); }, 1200);
  } catch (err) {
    console.error('Bake failed:', err);
    if (/maximum size|out of memory|alloc/i.test(err.message)) {
      alert(t('alerts.exportOOM'));
    } else {
      alert(t('alerts.bakeFailed', { msg: err.message }));
    }
  } finally {
    if (displaced) displaced.dispose();
    if (!succeeded) bakeProgress.classList.add('hidden');
    isBaking = false;
    bakeBtn.classList.remove('busy');
    bakeBtn.disabled = !_hasTexturedLayer();
  }
}

// Replace currentGeometry with `geometry` and reset per-model state without
// touching the user's texture/settings. Mirrors the relevant subset of
// handleModelFile but keeps activeMapEntry, settings, and refineLength as-is,
// and seeds excludedFaces from opts.preExcludedFaces.
function adoptBakedGeometry(geometry, bounds, opts = {}) {
  // Invalidate any in-flight async operations tied to the previous mesh.
  precisionToken++;
  dispPreviewToken++;
  exportToken++;
  diagToken++;

  if (currentGeometry && currentGeometry !== geometry) currentGeometry.dispose();

  currentGeometry = geometry;
  currentBounds   = bounds;
  currentStlName  = `${currentStlName}_baked`;
  checkAmplitudeWarning();

  geometry = currentGeometry;

  // Dispose preview material so updatePreview rebuilds it on the new mesh.
  if (previewMaterial) {
    previewMaterial.dispose();
    previewMaterial = null;
  }

  // Replace the visible mesh in the viewer.
  loadGeometry(geometry);

  // Reset displacement preview — its geometry referenced the pre-bake mesh.
  if (dispPreviewGeometry) { dispPreviewGeometry.dispose(); dispPreviewGeometry = null; }
  settings.useDisplacement = false;
  dispPreviewToggle.checked = false;

  // Reset precision masking — its mesh referenced the pre-bake mesh.
  if (precisionGeometry) { precisionGeometry.dispose(); precisionGeometry = null; }
  precisionParentMap  = null;
  precisionEdgeLength = null;
  precisionCentroids  = null;
  precisionFaceNormals = null;
  precisionAdjacency  = null;
  precisionMaskingEnabled = false;
  precisionMaskingToggle.checked = false;
  precisionStatus.textContent = '';
  precisionOutdated.classList.add('hidden');
  precisionRefreshBtn.classList.add('hidden');
  precisionWarning.classList.add('hidden');
  precisionMaskingRow.classList.add('hidden');

  // Reset mesh diagnostics — they referenced the pre-bake mesh.
  meshDiagnostics.classList.add('hidden');
  meshDiagAdvanced.classList.add('hidden');
  lastFastDiag = null;
  lastAdvancedDiag = null;
  clearDiagHighlight();

  _dropPaintGeometry();
  paintTree = null;
  if (selectionMode) setSelectionMode(false, { clear: false });

  // The bake flattened every layer into the geometry: continue with a single
  // fresh layer that keeps the active layer's texture and settings.
  layers = [_newLayer()];
  activeLayer = 0;
  _renderLayerStrip();

  // Seed exclusion mask, exit any active painting/place/rotate modes.
  excludedFaces = new Set(opts.preExcludedFaces || []);
  precisionExcludedFaces = new Set();
  exclusionTool = null;
  eraseMode     = false;
  isPainting    = false;
  if (placeOnFaceActive) togglePlaceOnFace(false);
  if (rotateActive) toggleRotateMode(false);
  if (stampPlaceActive || _stampWheelArmed) toggleStampPlace(false);
  rotateAngles = { x: 0, y: 0, z: 0 };
  rotateXInput.value = '0'; rotateYInput.value = '0'; rotateZInput.value = '0';
  exclBrushBtn.classList.remove('active');
  exclBucketBtn.classList.remove('active');
  exclBrushTypeRow.classList.add('hidden');
  exclBrushModeRow.classList.add('hidden');
  exclRadiusRow.classList.add('hidden');
  exclHardnessRow.classList.add('hidden');
  exclThresholdRow.classList.add('hidden');
  canvas.style.cursor = '';
  setHoverPreview(null);
  _lastHoverTriIdx = -1;

  // Build adjacency for the new geometry (needed by brush/bucket tools and
  // by the exclusion overlay).
  const adjData = buildAdjacency(geometry);
  triangleAdjacency = adjData.adjacency;
  triangleCentroids = adjData.centroids;
  triangleFaceNormals = adjData.faceNormals;
  _createPaintTree(adjData);
  updateMeshDiagnostics(adjData, geometry.attributes.position.count / 3);

  const seed = opts.preExcludedFaces || [];
  if (seed.length && paintTree) paintTree.paintFaces(_activeSlot(), seed, false);
  maskModeChosen = seed.length > 0;
  updateMaskModeButtons();
  refreshExclusionOverlay();

  // Update mesh info display.
  triLimitWarning.classList.add('hidden');
  const triCount = getTriangleCount(geometry);
  const mb = ((geometry.attributes.position.array.byteLength) / 1024 / 1024).toFixed(2);
  const sx = bounds.size.x.toFixed(2);
  const sy = bounds.size.y.toFixed(2);
  const sz = bounds.size.z.toFixed(2);
  _setMeshInfo(triCount, mb, sx, sy, sz);

  exportBtn.disabled = !_hasTexturedLayer();
  export3mfBtn.disabled = !_hasTexturedLayer();
  bakeBtn.disabled = !_hasTexturedLayer();
  updateSmartResBtnState();

  updatePreview();
  initModelScale(currentGeometry);

  // Bake is a destructive transform — undo history references the pre-bake
  // triangle set, so it's no longer meaningful.
  _clearUndoStacks();
}

/** Yield to the browser event loop (for progress bar paints etc.). */
function yieldFrame() {
  return new Promise(r => setTimeout(r, 0));
}

// ── Project save/load (.bumpmesh) + storage auto-save (session/local) ─────────
// .bumpmesh is a ZIP containing: settings.json (required), model.stl (optional),
// texture.png (optional custom displacement map). Settings alone are also
// auto-persisted to sessionStorage (short-term) or localStorage (long-term),
// configurable by the user.

const PROJECT_VERSION     = 1;
const PROJECT_MAX_IMPORT  = 500 * 1024 * 1024; // 500 MB cap on imports

const storageModeSessionBtn = document.getElementById('storage-mode-session');
const storageModeLocalBtn   = document.getElementById('storage-mode-local');

function setStorageMode(mode, saveCurrent = true) {
  if (mode !== 'session' && mode !== 'local') return;
  const oldMode = currentStorageMode;
  currentStorageMode = mode;
  try { localStorage.setItem(STORAGE_MODE_KEY, mode); } catch { /* quota / private mode */ }

  if (storageModeSessionBtn) storageModeSessionBtn.classList.toggle('active', mode === 'session');
  if (storageModeLocalBtn)   storageModeLocalBtn.classList.toggle('active', mode === 'local');

  if (oldMode !== mode && saveCurrent) {
    try {
      // Remove from old inactive storage to prevent stale data conflicts
      const inactive = (mode === 'local') ? sessionStorage : localStorage;
      inactive.removeItem(PROJECT_STORAGE_KEY);
      // Immediately save current snapshot to the new active storage
      const active = (mode === 'local') ? localStorage : sessionStorage;
      const payload = { version: PROJECT_VERSION, ...getSettingsSnapshot() };
      active.setItem(PROJECT_STORAGE_KEY, JSON.stringify(payload));
    } catch { /* quota exceeded or disabled — ignore */ }
  }
}

// Initialise storage mode UI buttons
if (storageModeSessionBtn) {
  storageModeSessionBtn.addEventListener('click', () => setStorageMode('session'));
}
if (storageModeLocalBtn) {
  storageModeLocalBtn.addEventListener('click', () => setStorageMode('local'));
}
// Sync initial active button styling without triggering redundant resave
setStorageMode(currentStorageMode, false);

// Persisted setting keys — excludes `useDisplacement` (transient UI state).
const PERSISTED_KEYS = [
  'mappingMode', 'scaleU', 'scaleV', 'lockScale',
  'offsetU', 'offsetV', 'rotation',
  'amplitude', 'textureHeight', 'invertDisplacement',
  'invertTexture',
  'symmetricDisplacement', 'noDownwardZ', 'smoothBottom', 'harvestFlatFaces', 'harvestTol', 'preserveUntextured', 'textureSmoothing',
  'mappingBlend', 'seamBandWidth', 'capAngle', 'boundaryFalloff', 'boundaryFalloffCurve',
  'bottomAngleLimit', 'topAngleLimit',
  'refineLength', 'maxTriangles',
  // Cylindrical-mode controls. cylinderCenterX/Y/radius are nullable —
  // null means "fall back to AABB defaults", which is what fresh loads get.
  'snapSeamlessWrap', 'cylinderCenterX', 'cylinderCenterY', 'cylinderRadius',
  'cylinderPanelMinimized',
  // Stamp placement; the centre, side and normal are nullable like the cylinder axis.
  'stampOnce', 'stampCenterX', 'stampCenterY', 'stampCenterZ', 'stampSide',
  'stampNormalX', 'stampNormalY', 'stampNormalZ',
];

// Settings that are NOT per layer (see LAYER_KEYS): resolution, triangle
// limit, angle masks, bottom handling, and the panel state.
const GLOBAL_KEYS = PERSISTED_KEYS.filter(k => !LAYER_KEYS.includes(k));

function _globalSettingsSnapshot() {
  const snap = {};
  for (const k of GLOBAL_KEYS) snap[k] = settings[k];
  return snap;
}

/**
 * Session / project snapshot: the global settings, the ACTIVE layer flattened
 * to the top level (what every older reader expects), plus `layers` — each
 * layer's settings, map reference, mode, visibility and blend — and the
 * active index. The paint is not part of it (see paint.json in the project export).
 */
function getSettingsSnapshot() {
  const snap = {};
  for (const k of PERSISTED_KEYS) snap[k] = settings[k];
  // scaleU/scaleV are absolute mm since July 2026; older snapshots without
  // this marker carry legacy relative fractions and are converted on apply.
  snap.scaleUnit = 'mm';
  if (activeMapEntry) {
    snap.activeMapName = activeMapEntry.name;
    // Library id of a custom map (js/customTextures.js) — only meaningful in this browser.
    snap.activeCustomId = activeMapEntry.customId || null;
  } else {
    // Thumbnails may not have finished loading yet; preserve any previously
    // persisted preset name so a mid-load autosave doesn't wipe it.
    try {
      const prev = JSON.parse(getActiveStorage().getItem(PROJECT_STORAGE_KEY) || 'null');
      snap.activeMapName = (prev && prev.activeMapName) || null;
      snap.activeCustomId = (prev && prev.activeCustomId) || null;
    } catch { snap.activeMapName = snap.activeCustomId = null; }
  }
  snap.layers = layers.map((L, i) => {
    const isActive = i === activeLayer;
    const entry = isActive ? activeMapEntry : L.mapEntry;
    return {
      id: L.id,
      settings: isActive ? _layerSettingsSnapshot() : { ...L.settings },
      activeMapName:  isActive ? snap.activeMapName  : (entry?.name ?? L.mapName ?? null),
      activeCustomId: isActive ? snap.activeCustomId : (entry?.customId ?? L.customId ?? null),
      includeOnly: isActive ? selectionMode : !!L.includeOnly,
      visible: L.visible,
      blendAdd: L.blendAdd,
    };
  });
  snap.activeLayer = activeLayer;
  snap.userAssignedToolIds = [..._userAssignedToolIds];

  // Color / Multi-Tool state
  snap.colorModeEnabled    = Boolean(colorModeToggle?.checked);
  snap.colorPreviewEnabled = Boolean(colorPreviewToggle?.checked);
  snap.colorCount          = colorCountSlider ? parseInt(colorCountSlider.value, 10) : 4;
  snap.quantizeMode        = quantizeModeSelect ? quantizeModeSelect.value : 'area';
  snap.colorSubMode        = currentColorSubMode;
  snap.untexturedToolId    = settings.untexturedToolId ?? 1;
  snap.palette             = currentColorPalette ? currentColorPalette.map(p => ({ ...p })) : [];

  // Interleaved Layer Blending state
  snap.interleavedThickness   = interleavedSettings.layerThickness;
  snap.interleavedSublayerStaircase = !!interleavedSettings.sublayerStaircase;
  snap.interleavedSublayerTopTool = interleavedSettings.sublayerTopTool ?? null;
  snap.interleavedConvex      = interleavedSettings.convexAmp;
  snap.interleavedConcave     = interleavedSettings.concaveAmp;
  snap.interleavedProfileMode = interleavedSettings.profileMode;
  snap.interleavedNozzleDiameter = interleavedSettings.nozzleDiameter ?? 0.40;
  snap.interleavedWeavePitch  = interleavedSettings.weavePitch;
  snap.interleavedWeaveAmp    = interleavedSettings.weaveAmp;
  snap.interleavedShadingMode = interleavedSettings.shadingMode;
  snap.interleavedExclusionMode = interleavedSettings.exclusionMode ?? 0;
  snap.shadingSource          = interleavedSettings.shadingSource;
  snap.curvatureRadius        = interleavedSettings.curvatureRadius;
  snap.curvatureScale         = interleavedSettings.curvatureScale;
  snap.curvatureBias          = interleavedSettings.curvatureBias;
  snap.curvatureSmooth        = interleavedSettings.curvatureSmooth;
  snap.curvatureInvert        = interleavedSettings.curvatureInvert;
  snap.filamentAngle          = interleavedSettings.filamentAngle ?? 0;
  snap.filamentSharpness      = interleavedSettings.filamentSharpness ?? 0.30;
  snap.filamentTwist          = interleavedSettings.filamentTwist ?? 0.0;
  snap.interleavedToolWeaveModes = interleavedSettings.toolWeaveModes ? { ...interleavedSettings.toolWeaveModes } : {};
  snap.interleavedFlatAmpScale   = interleavedSettings.flatAmpScale ?? 1.0;
  snap.interleavedWeaveSolidFill = !!interleavedSettings.weaveSolidFill;

  // Model Scale state
  snap.modelScale   = { x: _modelScale.x, y: _modelScale.y, z: _modelScale.z };
  snap.scaleUniform = _scaleUniform;

  // Auto-fit & Preset Model state
  snap.autoFitUnlocked  = autoFitUnlocked;
  snap.currentModelMode = currentModelMode;
  snap.currentPresetKey = currentPresetKey;
  snap.autoFitShape     = autoFitShape;
  snap.autoFitHeight    = autoFitHeight;
  snap.autoFitRepeat    = autoFitRepeat;
  snap.autoFitNgon      = autoFitNgon;

  // Session paint (matches the current preset model in this browser tab)
  if (paintTree) {
    try {
      snap.paint = PaintTree.toJSON(paintTree.serialize({ leafCov: true }));
    } catch { /* ignore */ }
  }

  return snap;
}

/** Per-layer settings from a saved layer record, on top of the live layer's values. */
function _layerSettingsFrom(saved) {
  const out = _layerSettingsSnapshot();
  if (saved && typeof saved === 'object') {
    for (const k of LAYER_KEYS) if (k in saved) out[k] = saved[k];
    // Layers saved before stamps existed tile — never inherit the live layer's stamp.
    if (!('stampOnce' in saved)) {
      out.stampOnce = false;
      out.stampCenterX = out.stampCenterY = out.stampCenterZ = out.stampSide = null;
      out.stampNormalX = out.stampNormalY = out.stampNormalZ = null;
    }
    if (out.mappingMode === MODE_SURFACE_NORMAL && !out.stampOnce) out.mappingMode = 5;   // stamps only
    if (saved.scaleUnit !== 'mm') {
      // Legacy relative scale fractions — convert like applySettingsSnapshot would.
      const m = _migrateSnapshotScaleToMm({ ...out, scaleUnit: saved.scaleUnit });
      out.scaleU = m.scaleU; out.scaleV = m.scaleV;
    }
  }
  out.scaleUnit = 'mm';
  return out;
}

/**
 * Rebuild `layers` from a snapshot's layer list (session restore or project
 * import). Maps are resolved afterwards by _loadLayerMaps; masks are the
 * caller's business. Returns false when the snapshot has no layer list.
 */
function _layersFromSnapshot(data) {
  if (!data || !Array.isArray(data.layers) || data.layers.length === 0) return false;
  const list = data.layers.slice(0, MAX_LAYERS).map((d) => _newLayer({
    settings: _layerSettingsFrom(d.settings),
    mapName:  d.activeMapName || null,
    customId: d.activeCustomId || null,
    mapEntry: null,
    includeOnly: !!d.includeOnly,
    maskModeChosen: !!d.includeOnly,
    visible: d.visible !== false,
    blendAdd: !!d.blendAdd,
  }));
  layers = list;
  activeLayer = Math.max(0, Math.min(list.length - 1, Number(data.activeLayer) || 0));
  return true;
}

/** Resolve a map reference (preset name or library id) to a loaded entry, or null. */
async function _loadMapEntry(name, customId) {
  if (customId) {
    try {
      const file = await getCustomTextureFile(customId);
      if (file) {
        const entry = await loadCustomTexture(file);
        entry.isCustom = true;
        entry.customId = customId;
        return entry;
      }
    } catch (err) {
      console.warn('Layer texture unavailable:', err);
    }
  }
  if (name) {
    const idx = IMAGE_PRESETS.findIndex(p => p.name === name);
    if (idx >= 0) {
      if (!PRESETS[idx].texture) {
        try {
          const full = await loadFullPreset(idx);
          if (!PRESETS[idx].texture) PRESETS[idx] = { ...PRESETS[idx], ...full };
        } catch (err) {
          console.warn('Layer preset failed to load:', err);
          return null;
        }
      }
      return PRESETS[idx];
    }
  }
  return null;
}

/** Load the maps of every inactive layer that doesn't have one yet, then refresh the preview. */
async function _loadLayerMaps() {
  const gen = ++_layerLoadGeneration;
  const pending = layers.filter((L, i) => i !== activeLayer && !(L.mapEntry && L.mapEntry.texture));
  for (const L of pending) {
    const entry = await _loadMapEntry(L.mapName, L.customId);
    if (gen !== _layerLoadGeneration) return;      // layers were replaced meanwhile
    if (layers.includes(L) && entry) L.mapEntry = entry;
  }
  if (pending.length) updatePreview();
}
let _layerLoadGeneration = 0;

/**
 * Convert a legacy snapshot (scaleU/scaleV as fractions of the mode's
 * reference length) to absolute mm. New snapshots carry scaleUnit:'mm' and
 * pass through untouched. Uses the currently-loaded model's bounds — for
 * project files the bundled model is loaded before settings are applied, so
 * the conversion reproduces the file's original appearance exactly.
 */
function _migrateSnapshotScaleToMm(snap) {
  if (!snap || snap.scaleUnit === 'mm') return snap;
  if (snap.scaleU == null && snap.scaleV == null) return snap;
  const out = { ...snap, scaleUnit: 'mm' };
  const b = currentBounds || { size: { x: 50, y: 50, z: 50 } };
  const mode = out.mappingMode ?? settings.mappingMode;
  const { refU, refV } = getScaleReferenceLengths(mode, { cylinderRadius: out.cylinderRadius ?? null }, b);
  // Short-lived fixed-reference feature (July 2026): its reference overrode
  // the bbox extent for planar/triplanar/cubic modes.
  const isAngular = mode === 3 /* CYLINDRICAL */ || mode === 4 /* SPHERICAL */;
  const legacyRef = !isAngular && out.fixedWorldTextureScale && Number(out.referenceExtentMm) > 0
    ? Number(out.referenceExtentMm) : null;
  const rU = legacyRef ?? refU;
  const rV = legacyRef ?? refV;
  if (out.scaleU != null) out.scaleU = parseFloat((out.scaleU * rU).toPrecision(4));
  if (out.scaleV != null) out.scaleV = parseFloat((out.scaleV * rV).toPrecision(4));
  delete out.fixedWorldTextureScale;
  delete out.referenceExtentMm;
  return out;
}

/**
 * Apply a settings snapshot to the live UI. Drives each control through the
 * same event it fires on user input (via dispatchEvent), so linkSlider's
 * clamp/display/preview flow runs unchanged.
 */
function applySettingsSnapshot(snap) {
  if (!snap) return;
  snap = _migrateSnapshotScaleToMm(snap);

  // Mapping mode first — changes cap-angle row visibility and triggers preview.
  // Stamp mode's option limits are re-applied at the end, for this snapshot.
  for (const opt of mappingSelect.options) opt.disabled = false;
  if (snap.mappingMode != null) {
    // Surface normal only exists for stamps.
    mappingSelect.value = String(snap.mappingMode === MODE_SURFACE_NORMAL && !snap.stampOnce ? 5 : snap.mappingMode);
    mappingSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Older projects were created with the original texture polarity.
  if (invertTextureCheckbox) {
    invertTextureCheckbox.checked = snap.invertTexture ?? false;
    invertTextureCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // invertDisplacement BEFORE amplitude — the amplitude setter reads the flag.
  if (snap.invertDisplacement != null) {
    invertDisplacementCheckbox.checked = snap.invertDisplacement;
    invertDisplacementCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Temporarily disable lockScale so U and V can be set independently without
  // one mirroring the other; restore the saved lock state afterwards.
  const wantLock = snap.lockScale != null ? snap.lockScale : settings.lockScale;
  settings.lockScale = false;

  const setLinkedVal = (inputEl, value) => {
    if (inputEl && value != null) {
      inputEl.value = value;
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  setLinkedVal(scaleUVal,           snap.scaleU);
  setLinkedVal(scaleVVal,           snap.scaleV);
  setLinkedVal(offsetUVal,          snap.offsetU);
  setLinkedVal(offsetVVal,          snap.offsetV);
  setLinkedVal(rotationVal,         snap.rotation);
  setLinkedVal(amplitudeVal,        snap.textureHeight);
  setLinkedVal(textureSmoothingVal, snap.textureSmoothing);
  setLinkedVal(seamBlendVal,        snap.mappingBlend);
  setLinkedVal(seamBandWidthVal,    snap.seamBandWidth);
  setLinkedVal(capAngleVal,         snap.capAngle);
  setLinkedVal(boundaryFalloffVal,  snap.boundaryFalloff);
  // Older snapshots predate the curve setting and were authored with the
  // then-only linear ramp — fall back to 'linear' rather than keeping the
  // current UI choice, so loaded projects reproduce their original look.
  setFalloffCurve(snap.boundaryFalloffCurve ?? 'linear');
  setLinkedVal(bottomAngleLimitVal, snap.bottomAngleLimit);
  setLinkedVal(topAngleLimitVal,    snap.topAngleLimit);
  setLinkedVal(refineLenVal,        snap.refineLength);

  // maxTriangles uses a <span> for its display, so linkSlider wires it via
  // the slider's 'input' event, not a val-input 'change'.
  if (snap.maxTriangles != null) {
    maxTriSlider.value = snap.maxTriangles;
    maxTriSlider.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Restore saved lock state without invoking the button's click handler
  // (which would mirror scaleU→scaleV and clobber what we just set).
  settings.lockScale = wantLock;
  lockScaleBtn.classList.toggle('active', wantLock);
  lockScaleBtn.setAttribute('aria-pressed', String(wantLock));

  // Checkboxes
  if (snap.symmetricDisplacement != null) {
    symmetricDispToggle.checked = snap.symmetricDisplacement;
    symmetricDispToggle.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.noDownwardZ != null) {
    noDownwardZChk.checked = snap.noDownwardZ;
    noDownwardZChk.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.smoothBottom != null) {
    smoothBottomChk.checked = snap.smoothBottom;
    smoothBottomChk.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.harvestFlatFaces != null) {
    harvestFlatChk.checked = snap.harvestFlatFaces;
    harvestFlatChk.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.harvestTol != null) {
    harvestTolInput.value = snap.harvestTol;
    harvestTolInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (snap.preserveUntextured != null) {
    preserveUntexturedChk.checked = snap.preserveUntextured;
    preserveUntexturedChk.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Cylindrical-mode state. cylinderCenterX/Y/radius pass through unchanged
  // (null is meaningful — falls back to AABB defaults during projection).
  if (snap.snapSeamlessWrap != null) {
    settings.snapSeamlessWrap = !!snap.snapSeamlessWrap;
    if (cylinderSnapToggle) cylinderSnapToggle.checked = settings.snapSeamlessWrap;
  }
  if ('cylinderCenterX' in snap) settings.cylinderCenterX = snap.cylinderCenterX;
  if ('cylinderCenterY' in snap) settings.cylinderCenterY = snap.cylinderCenterY;
  if ('cylinderRadius'  in snap) settings.cylinderRadius  = snap.cylinderRadius;
  if ('cylinderPanelMinimized' in snap) {
    settings.cylinderPanelMinimized = !!snap.cylinderPanelMinimized;
    cylinderPanel.classList.toggle('minimized', settings.cylinderPanelMinimized);
  }
  if (Array.isArray(snap.userAssignedToolIds)) {
    _userAssignedToolIds = [...snap.userAssignedToolIds];
  }

  // ── Color / Multi-Tool state restoration ──
  if (snap.colorModeEnabled != null && colorModeToggle) {
    colorModeToggle.checked = !!snap.colorModeEnabled;
    colorModeToggle.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.colorPreviewEnabled != null && colorPreviewToggle) {
    colorPreviewToggle.checked = !!snap.colorPreviewEnabled;
    colorPreviewToggle.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.topAngleLimit != null) {
    if (colorFlatTopToggle) colorFlatTopToggle.checked = snap.topAngleLimit > 0;
    if (maskingTopAngleToggle) maskingTopAngleToggle.checked = snap.topAngleLimit > 0;
    if (snap.topAngleLimit > 0) lastNonZeroTopAngle = snap.topAngleLimit;
  }
  if (snap.colorCount != null && colorCountSlider) {
    colorCountSlider.value = snap.colorCount;
    colorCountSlider.dispatchEvent(new Event('input', { bubbles: true }));
    colorCountSlider.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (snap.quantizeMode != null && quantizeModeSelect) {
    quantizeModeSelect.value = snap.quantizeMode;
    settings.quantizeMode = snap.quantizeMode;
  }
  if (snap.colorSubMode != null) {
    switchColorSubMode(snap.colorSubMode, false);
  }
  if (snap.untexturedToolId != null && untexturedToolSelect) {
    settings.untexturedToolId = snap.untexturedToolId;
    untexturedToolSelect.value = String(snap.untexturedToolId);
    untexturedToolSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (Array.isArray(snap.palette) && snap.palette.length > 0) {
    currentColorPalette = snap.palette.map(p => ({ ...p }));
    if (typeof renderPaletteUI === 'function') renderPaletteUI();
    if (typeof renderInterleavedUI === 'function') renderInterleavedUI();
  }

  // ── Interleaved Layer Blending state restoration ──
  if (snap.interleavedThickness != null) {
    interleavedSettings.layerThickness = snap.interleavedThickness;
    if (interleavedLayerThicknessSlider) {
      interleavedLayerThicknessSlider.value = snap.interleavedThickness;
      if (interleavedLayerThicknessVal) interleavedLayerThicknessVal.textContent = snap.interleavedThickness.toFixed(2);
    }
  }
  if (snap.interleavedSublayerStaircase != null) {
    interleavedSettings.sublayerStaircase = !!snap.interleavedSublayerStaircase;
    if (interleavedSublayerStaircaseChk) interleavedSublayerStaircaseChk.checked = !!snap.interleavedSublayerStaircase;
  }
  if (snap.interleavedSublayerTopTool != null) {
    interleavedSettings.sublayerTopTool = snap.interleavedSublayerTopTool;
  }
  if (snap.interleavedConvex != null) {
    interleavedSettings.convexAmp = snap.interleavedConvex;
    if (interleavedConvexAmpSlider) {
      interleavedConvexAmpSlider.value = snap.interleavedConvex;
      if (interleavedConvexAmpVal) interleavedConvexAmpVal.textContent = snap.interleavedConvex.toFixed(2);
    }
  }
  if (snap.interleavedConcave != null) {
    interleavedSettings.concaveAmp = snap.interleavedConcave;
    if (interleavedConcaveAmpSlider) {
      interleavedConcaveAmpSlider.value = snap.interleavedConcave;
      if (interleavedConcaveAmpVal) interleavedConcaveAmpVal.textContent = snap.interleavedConcave.toFixed(2);
    }
  }
  if (snap.interleavedProfileMode != null) {
    interleavedSettings.profileMode = snap.interleavedProfileMode;
    if (interleavedProfileModeSelect) interleavedProfileModeSelect.value = String(snap.interleavedProfileMode);
  }
  if (snap.interleavedShadingMode != null) {
    interleavedSettings.shadingMode = snap.interleavedShadingMode;
    if (interleavedShadingModeSelect) interleavedShadingModeSelect.value = String(snap.interleavedShadingMode);
  }
  if (snap.interleavedExclusionMode != null) {
    interleavedSettings.exclusionMode = snap.interleavedExclusionMode;
    if (interleavedExclusionModeSelect) interleavedExclusionModeSelect.value = String(snap.interleavedExclusionMode);
  }
  if (snap.interleavedNozzleDiameter != null) {
    interleavedSettings.nozzleDiameter = snap.interleavedNozzleDiameter;
  }
  if (snap.interleavedWeavePitch != null) {
    interleavedSettings.weavePitch = snap.interleavedWeavePitch;
    if (interleavedWeavePitchSlider) {
      interleavedWeavePitchSlider.value = snap.interleavedWeavePitch;
      if (interleavedWeavePitchVal) interleavedWeavePitchVal.textContent = snap.interleavedWeavePitch.toFixed(2);
    }
  }
  if (snap.interleavedWeaveAmp != null) {
    interleavedSettings.weaveAmp = snap.interleavedWeaveAmp;
    if (interleavedWeaveAmpSlider) {
      interleavedWeaveAmpSlider.value = snap.interleavedWeaveAmp;
      if (interleavedWeaveAmpVal) interleavedWeaveAmpVal.textContent = snap.interleavedWeaveAmp.toFixed(2);
    }
  }
  if (snap.interleavedToolWeaveModes != null) {
    interleavedSettings.toolWeaveModes = { ...snap.interleavedToolWeaveModes };
  }
  if (snap.interleavedFlatAmpScale != null) {
    interleavedSettings.flatAmpScale = snap.interleavedFlatAmpScale;
    if (interleavedFlatScaleSlider) {
      interleavedFlatScaleSlider.value = snap.interleavedFlatAmpScale;
      if (interleavedFlatScaleVal) interleavedFlatScaleVal.textContent = snap.interleavedFlatAmpScale.toFixed(2);
    }
  }
  if (snap.interleavedWeaveSolidFill != null) {
    interleavedSettings.weaveSolidFill = !!snap.interleavedWeaveSolidFill;
    if (interleavedWeaveSolidToggle) interleavedWeaveSolidToggle.checked = !!snap.interleavedWeaveSolidFill;
  }
  if (snap.shadingSource != null) {
    interleavedSettings.shadingSource = snap.shadingSource;
    if (shadingSourceSelect) shadingSourceSelect.value = snap.shadingSource;
  }
  if (snap.curvatureRadius != null) {
    interleavedSettings.curvatureRadius = snap.curvatureRadius;
    if (curvatureRadiusSlider) {
      curvatureRadiusSlider.value = snap.curvatureRadius;
      if (curvatureRadiusVal) curvatureRadiusVal.textContent = snap.curvatureRadius.toFixed(1);
    }
  }
  if (snap.curvatureScale != null) {
    interleavedSettings.curvatureScale = snap.curvatureScale;
    if (curvatureScaleSlider) {
      curvatureScaleSlider.value = snap.curvatureScale;
      if (curvatureScaleVal) curvatureScaleVal.textContent = snap.curvatureScale.toFixed(1);
    }
  }
  if (snap.curvatureBias != null) {
    interleavedSettings.curvatureBias = snap.curvatureBias;
    if (curvatureBiasSlider) {
      curvatureBiasSlider.value = snap.curvatureBias;
      if (curvatureBiasVal) curvatureBiasVal.textContent = snap.curvatureBias.toFixed(2);
    }
  }
  if (snap.curvatureSmooth != null) {
    interleavedSettings.curvatureSmooth = snap.curvatureSmooth;
    if (curvatureSmoothSlider) {
      curvatureSmoothSlider.value = snap.curvatureSmooth;
      if (curvatureSmoothVal) curvatureSmoothVal.textContent = String(snap.curvatureSmooth);
    }
  }
  if (snap.curvatureInvert != null) {
    interleavedSettings.curvatureInvert = Boolean(snap.curvatureInvert);
    if (curvatureInvertChk) curvatureInvertChk.checked = interleavedSettings.curvatureInvert;
  }
  if (snap.filamentAngle != null) {
    interleavedSettings.filamentAngle = snap.filamentAngle;
    if (filamentAngleSlider) filamentAngleSlider.value = String(Math.round(snap.filamentAngle));
    if (filamentAngleInput) filamentAngleInput.value = String(Math.round(snap.filamentAngle));
  }
  if (snap.filamentSharpness != null) {
    interleavedSettings.filamentSharpness = snap.filamentSharpness;
    if (filamentSharpnessSlider) {
      filamentSharpnessSlider.value = snap.filamentSharpness.toFixed(2);
      if (filamentSharpnessVal) filamentSharpnessVal.textContent = snap.filamentSharpness.toFixed(2);
    }
  }
  if (snap.filamentTwist != null) {
    interleavedSettings.filamentTwist = snap.filamentTwist;
    if (filamentTwistSlider) {
      filamentTwistSlider.value = snap.filamentTwist.toFixed(1);
      if (filamentTwistVal) filamentTwistVal.textContent = snap.filamentTwist.toFixed(1);
    }
  }
  if (interleavedSettings.shadingSource === 'curvature') {
    triggerCurvatureUpdate();
  }
  if (typeof renderPaletteUI === 'function') renderPaletteUI();
  if (typeof renderInterleavedUI === 'function') renderInterleavedUI();

  // ── Model Scale state restoration ──
  if (snap.scaleUniform != null) {
    _scaleUniform = Boolean(snap.scaleUniform);
    if (modelScaleLockBtn) {
      modelScaleLockBtn.classList.toggle('active', _scaleUniform);
      modelScaleLockBtn.setAttribute('title', _scaleUniform ? t('ui.uniformScaleOn') : t('ui.uniformScaleOff'));
    }
  }
  if (snap.modelScale && typeof snap.modelScale === 'object') {
    const sx = Number(snap.modelScale.x) || 100;
    const sy = Number(snap.modelScale.y) || 100;
    const sz = Number(snap.modelScale.z) || 100;
    _modelScale = { x: sx, y: sy, z: sz };
    if (modelScaleXInput) modelScaleXInput.value = String(sx);
    if (modelScaleYInput) modelScaleYInput.value = String(sy);
    if (modelScaleZInput) modelScaleZInput.value = String(sz);
    if (currentGeometry && _baseGeometryPositions) {
      applyModelScale(sx, sy, sz, false);
    }
  }

  // ── Auto-fit & Preset Model state restoration ──
  if (snap.autoFitUnlocked) {
    unlockAutoFitMode();
  }
  if (snap.autoFitShape) {
    autoFitShape = snap.autoFitShape;
    document.querySelectorAll('.autofit-shape-btns .model-preset-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.autofitShape === autoFitShape);
    });
    const ngonField = document.getElementById('autofit-ngon-field');
    if (ngonField) ngonField.classList.toggle('hidden', autoFitShape !== 'ngon');
  }
  if (snap.autoFitHeight != null) {
    autoFitHeight = snap.autoFitHeight;
    const hInput = document.getElementById('autofit-height-input');
    if (hInput) hInput.value = String(autoFitHeight);
  }
  if (snap.autoFitRepeat != null) {
    autoFitRepeat = snap.autoFitRepeat;
    const rInput = document.getElementById('autofit-repeat-input');
    if (rInput) rInput.value = String(autoFitRepeat);
  }
  if (snap.autoFitNgon != null) {
    autoFitNgon = snap.autoFitNgon;
    const nInput = document.getElementById('autofit-ngon-input');
    if (nInput) nInput.value = String(autoFitNgon);
  }
  if (snap.currentPresetKey) {
    currentPresetKey = snap.currentPresetKey;
    document.querySelectorAll('#standard-preset-btns .model-preset-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.preset === currentPresetKey);
    });
  }
  if (snap.currentModelMode) {
    currentModelMode = snap.currentModelMode;
    updateModelModeUI();
  }

  updateCylinderUIVisibility();

  // Stamp: snapshots from before the feature tile, like they always did.
  if ('stampOnce' in snap || 'stampCenterX' in snap || 'stampNormalX' in snap) {
    settings.stampOnce    = !!snap.stampOnce;
    settings.stampCenterX = snap.stampCenterX ?? null;
    settings.stampCenterY = snap.stampCenterY ?? null;
    settings.stampCenterZ = snap.stampCenterZ ?? null;
    settings.stampSide    = snap.stampSide ?? null;
    settings.stampNormalX = snap.stampNormalX ?? null;
    settings.stampNormalY = snap.stampNormalY ?? null;
    settings.stampNormalZ = snap.stampNormalZ ?? null;
    _modeBeforeStamp = null;   // that projection belonged to the previous layer / session
    if (stampPlaceActive && !isStampActive(settings)) toggleStampPlace(false);
    _setStampWheelArmed(false);   // e.g. another layer: the wheel zooms again
    updateStampUIVisibility();
  }
}

/**
 * Find a preset by name and activate it. By default, suppresses preset defaults
 * (resetTextureSmoothing + defaultScale override) so a just-restored snapshot
 * isn't clobbered. Pass applyDefaults=true for fresh user-initiated picks.
 */
function _selectPresetByName(name, applyDefaults = false) {
  if (!name) return false;
  const idx = IMAGE_PRESETS.findIndex(p => p.name === name);
  if (idx < 0) return false;
  selectPreset(idx, applyDefaults);
  return true;
}

// ── Storage auto-save (sessionStorage or localStorage) ─────────────────────────

let _autoSaveTimer = null;
let _autoSavePaused = false;
function _autoSaveSettings() {
  if (_autoSavePaused) return;
  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(() => {
    try {
      const payload = { version: PROJECT_VERSION, ...getSettingsSnapshot() };
      getActiveStorage().setItem(PROJECT_STORAGE_KEY, JSON.stringify(payload));
    } catch { /* quota exceeded or disabled — ignore */ }
  }, 300);
}

async function _restoreSessionSettings() {
  let raw;
  try { raw = getActiveStorage().getItem(PROJECT_STORAGE_KEY); }
  catch { return; }
  if (!raw) return;
  let data;
  try { data = JSON.parse(raw); } catch { return; }
  if (!data || typeof data !== 'object') return;

  if (_initialModelPromise) {
    try { await _initialModelPromise; } catch (err) { console.warn('Initial model load failed:', err); }
  }

  applySettingsSnapshot(data);
  if (_layersFromSnapshot(data)) {
    _syncTreeLayers();
    if (data.paint && paintTree) {
      try {
        const restored = PaintTree.fromJSON(data.paint);
        if (restored) {
          const idMap = new Map();
          data.layers.forEach((d2, k) => { if (d2 && d2.id != null && layers[k]) idMap.set(d2.id, layers[k].id); });
          restored.layerIds = restored.layerIds.map(id => idMap.has(id) ? idMap.get(id) : id);
          paintTree.deserialize(restored);
        }
        _syncTreeLayers();
      } catch { /* ignore */ }
    }
    const L = layers[activeLayer];
    if (L.includeOnly && !selectionMode) setSelectionMode(true, { clear: false });
    refreshExclusionOverlay();
    _renderLayerStrip();
    _loadLayerMaps();
  }
  updatePreview();
  // Preset activation is handled by the thumbnail-load auto-select path —
  // it reads activeMapName from active storage and suppresses defaults so
  // the user's saved scaleU / textureSmoothing survive.
}

// Delegate auto-save to input/change bubbling in the settings panel —
// covers every slider, number input, select, and checkbox in one shot.
const _settingsPanel = document.getElementById('settings-panel');
if (_settingsPanel) {
  _settingsPanel.addEventListener('input', _autoSaveSettings);
  _settingsPanel.addEventListener('change', _autoSaveSettings);
}
// The lock-scale button doesn't emit input/change — catch it separately.
lockScaleBtn.addEventListener('click', _autoSaveSettings);
// Same for the falloff-curve segmented buttons.
for (const btn of Object.values(falloffCurveButtons)) {
  btn.addEventListener('click', _autoSaveSettings);
}

// ── Reset to defaults ───────────────────────────────────────────────────────
// Frozen snapshot of the initial `settings` object plus the default preset
// name, so the reset button restores exactly what a fresh session starts with.

// NOTE: no scaleUnit marker — scaleU/scaleV are deliberately legacy fractions
// so applySettingsSnapshot's migration turns them into "0.5 × largest bbox
// edge" mm for whatever model is currently loaded (the per-model default).
const DEFAULT_SETTINGS_SNAPSHOT = Object.freeze({
  mappingMode: 5, scaleU: 0.5, scaleV: 0.5, lockScale: true,
  offsetU: 0, offsetV: 0, rotation: 0,
  amplitude: 0.5, textureHeight: 0.5, invertDisplacement: false,
  invertTexture: false,
  symmetricDisplacement: false, noDownwardZ: false, smoothBottom: true, harvestFlatFaces: true, harvestTol: 0.005, preserveUntextured: true, textureSmoothing: 0,
  mappingBlend: 1, seamBandWidth: 0.5, capAngle: 20, boundaryFalloff: 0,
  boundaryFalloffCurve: 'ease',
  bottomAngleLimit: 5, topAngleLimit: 20,
  refineLength: 1, maxTriangles: 750000,
  snapSeamlessWrap: true,
  cylinderCenterX: null, cylinderCenterY: null, cylinderRadius: null,
  cylinderPanelMinimized: false,
  stampOnce: false, stampCenterX: null, stampCenterY: null, stampCenterZ: null, stampSide: null,
  stampNormalX: null, stampNormalY: null, stampNormalZ: null,
  activeMapName: DEFAULT_PRESET_NAME,
  colorModeEnabled: true,
  colorPreviewEnabled: true,
  colorCount: 4,
  colorSubMode: 0,
  untexturedToolId: 4,
  interleavedThickness: 0.20,
  interleavedConvex: 0.80,
  interleavedConcave: 0.00,
  interleavedProfileMode: 0,
  interleavedShadingMode: 1,
  interleavedExclusionMode: 0,
  modelScale: { x: 100, y: 100, z: 100 },
  scaleUniform: true,
  currentModelMode: 'preset',
  currentPresetKey: 'cube',
  autoFitShape: 'ngon',
  autoFitHeight: 100,
  autoFitRepeat: 1,
  autoFitNgon: 6,
});

function resetSettingsToDefaults() {
  // Capture any pending edit, then push the pre-reset state so Ctrl+Z
  // restores all parameters AND the painted mask.
  _flushUndoCapture();
  if (_baselineSnapshot) {
    _undoStack.push(_baselineSnapshot);
    if (_undoStack.length > UNDO_LIMIT) _undoStack.shift();
    _redoStack.length = 0;
  }
  _undoApplyDepth++;
  // Pause autosave so each intermediate change event doesn't queue a save;
  // we clear storage explicitly below.
  _autoSavePaused = true;
  try {
    // Match handleModelFile: refineLength defaults to ~1/250 of the loaded
    // model's bounding-box diagonal, clamped to [0.05, 5.0]. Without this the
    // reset would clobber a sensibly-tuned resolution back to the literal 1.0.
    const snapshot = { ...DEFAULT_SETTINGS_SNAPSHOT };
    if (currentBounds && currentBounds.size) {
      const sz = currentBounds.size;
      const diag = Math.sqrt(sz.x * sz.x + sz.y * sz.y + sz.z * sz.z);
      snapshot.refineLength = Math.max(0.05, Math.min(5.0, +(diag / 250).toFixed(2)));
    }
    applySettingsSnapshot(snapshot);

    // Back to a single layer with no paint, in Exclude mode.
    layers = [_newLayer({ includeOnly: false, maskModeChosen: false })];
    activeLayer = 0;
    _syncTreeLayers();
    if (paintTree) paintTree.clearLayer(_activeSlot());
    if (selectionMode) setSelectionMode(false, { clear: false });
    excludedFaces          = new Set();
    precisionExcludedFaces = new Set();
    maskModeChosen         = false;
    updateMaskModeButtons();
    _renderLayerStrip();
    if (currentGeometry) refreshExclusionOverlay();

    const defaultIdx = IMAGE_PRESETS.findIndex(p => p.name === DEFAULT_PRESET_NAME);
    if (defaultIdx >= 0) {
      // applyDefaults=true so the preset's defaultScale overrides whatever
      // scale the user had — matches the "fresh session" intent.
      selectPreset(defaultIdx, true);
    }
    try { sessionStorage.removeItem(PROJECT_STORAGE_KEY); } catch { /* ignore */ }
    try { localStorage.removeItem(PROJECT_STORAGE_KEY); } catch { /* ignore */ }
  } finally {
    _autoSavePaused = false;
    _undoApplyDepth--;
    _baselineSnapshot = _captureUndoSnapshot();
    _updateUndoButtons();
  }
}

const resetSettingsBtn = document.getElementById('reset-settings-btn');
if (resetSettingsBtn) {
  resetSettingsBtn.addEventListener('click', () => {
    if (confirm(t('alerts.resetConfirm'))) resetSettingsToDefaults();
  });
}

// ── Export: build .bumpmesh ZIP and trigger download ─────────────────────────

const exportProjectBtn  = document.getElementById('export-project-btn');
const exportDialog      = document.getElementById('export-dialog');
const exportGoBtn       = document.getElementById('export-go-btn');
const exportModelChk    = document.getElementById('export-model-chk');
const exportTextureChk  = document.getElementById('export-texture-chk');
const exportTextureRow  = document.getElementById('export-texture-row');
const importProjectInput = document.getElementById('import-project-input');
const loadDialog        = document.getElementById('load-dialog');
const loadModeAllRadio  = document.getElementById('load-mode-all');
const loadModeSettingsRadio = document.getElementById('load-mode-settings');
const loadGoBtn         = document.getElementById('load-go-btn');

/** Map entry of layer i as it currently stands (live for the active layer). */
function _layerMapEntry(i) {
  return i === activeLayer ? activeMapEntry : layers[i].mapEntry;
}

exportProjectBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  // Offer custom-texture export whenever a layer uses one, or one has been
  // uploaded this session even if a preset is currently active —
  // _lastCustomMap survives preset switches.
  const hasCustom = !!(_lastCustomMap && _lastCustomMap.fullCanvas)
    || layers.some((L, i) => _layerMapEntry(i)?.isCustom && _layerMapEntry(i)?.fullCanvas);
  exportModelChk.disabled = !currentGeometry;
  if (!currentGeometry) exportModelChk.checked = false;
  exportTextureRow.classList.toggle('hidden', !hasCustom);
  if (!hasCustom) exportTextureChk.checked = false;
  exportDialog.classList.toggle('hidden');
});

// Close dialog on outside click.
document.addEventListener('click', (e) => {
  if (exportDialog.classList.contains('hidden')) return;
  if (!exportDialog.contains(e.target) && e.target !== exportProjectBtn && !exportProjectBtn.contains(e.target)) {
    exportDialog.classList.add('hidden');
  }
});

exportGoBtn.addEventListener('click', async () => {
  exportDialog.classList.add('hidden');
  try {
    const includeModel   = exportModelChk.checked && !!currentGeometry;
    const activeCustom   = (activeMapEntry?.isCustom && activeMapEntry.fullCanvas) ? activeMapEntry : null;
    // Legacy single-texture slot: the active layer's custom map, else the last
    // upload (older readers activate it through activeMapName).
    const customSource   = activeCustom || ((_lastCustomMap && _lastCustomMap.fullCanvas) ? _lastCustomMap : null);
    const includeTexture = exportTextureChk.checked && !!customSource;

    const payload = { version: PROJECT_VERSION, ...getSettingsSnapshot() };
    delete payload.activeCustomId;   // a browser-local library id means nothing in another browser
    if (Array.isArray(payload.layers)) {
      for (const d of payload.layers) delete d.activeCustomId;
    }
    // Mark the custom map as the active reference so the importer restores it
    // even if the user has a preset selected at export time.
    if (includeTexture) payload.activeMapName = customSource.name;
    // The bundled model is written in its ORIGINAL pose (issue #82), so the
    // in-app rotation must ride along in the settings for the importer to
    // replay — otherwise a saved session would lose its orientation.
    if (includeModel && Math.abs(currentPoseRot.w) < 1 - 1e-12) {
      payload.poseRotation = currentPoseRot.toArray();
    }
    const zipFiles = {};

    if (includeModel) {
      // Written in the original pose (issue #82); re-importing re-centers and
      // replays poseRotation, so project round-trips stay stable.
      zipFiles['model.stl'] = _geometryToBinarySTL(currentGeometry, true);
      // The paint tree indexes the base geometry's triangles, so it only makes
      // sense alongside the model that produced it. paint.json holds every
      // layer's strokes; mask.json is the active layer's hard paint as a face
      // list, what older readers expect.
      if (paintTree) {
        const data = paintTree.serialize({ leafCov: true });
        zipFiles['paint.json'] = strToU8(JSON.stringify(PaintTree.toJSON(data)));
        payload.paint = 'paint.json';
        const legacy = _legacyMaskOf(_activeSlot());
        if (legacy) zipFiles['mask.json'] = strToU8(JSON.stringify(legacy));
      } else {
        const mask = _collectCurrentMask();
        if (mask) zipFiles['mask.json'] = strToU8(JSON.stringify(mask));
      }
    }
    if (includeTexture) {
      const blob = await new Promise(r => customSource.fullCanvas.toBlob(r, 'image/png'));
      zipFiles['texture.png'] = new Uint8Array(await blob.arrayBuffer());
      // Per-layer custom maps (the active layer's is the same bytes as texture.png).
      for (let i = 0; i < layers.length; i++) {
        const entry = _layerMapEntry(i);
        if (!(entry?.isCustom && entry.fullCanvas)) continue;
        const fname = `texture-${i}.png`;
        if (entry === customSource) zipFiles[fname] = zipFiles['texture.png'];
        else {
          const b2 = await new Promise(r => entry.fullCanvas.toBlob(r, 'image/png'));
          zipFiles[fname] = new Uint8Array(await b2.arrayBuffer());
        }
        payload.layers[i].texture = fname;
        payload.layers[i].activeMapName = entry.name;
      }
    }
    zipFiles['settings.json'] = strToU8(JSON.stringify(payload, null, 2));

    const zipped = zipSync(zipFiles);
    _downloadBlob(new Blob([zipped], { type: 'application/octet-stream' }),
                  (currentStlName || 'bumpmesh') + '.bumpmesh');
  } catch (err) {
    alert(t('alerts.exportFailed', { msg: err.message }));
  }
});

/** Pack a BufferGeometry into binary-STL bytes (80-byte header, uint32 count, 50 bytes per triangle). With restorePose, vertices/normals are mapped back to the model's original file pose (see _restoreOriginalPose) without mutating the geometry. */
function _geometryToBinarySTL(geo, restorePose = false) {
  // If model was scaled, use base geometry positions (100% scale) so that re-applying
  // the saved modelScale ratio on re-import does not compound into a double-scaling.
  const useBase = _baseGeometryPositions && (_baseGeometryPositions.length === geo.attributes.position.array.length);
  const pos = useBase ? _baseGeometryPositions : geo.attributes.position.array;
  const t = (useBase && _basePoseTrans) ? _basePoseTrans : currentPoseTrans;
  const rotInv = (restorePose && Math.abs(currentPoseRot.w) < 1 - 1e-12)
    ? currentPoseRot.clone().invert()
    : null;
  const ox = restorePose ? t.x : 0, oy = restorePose ? t.y : 0, oz = restorePose ? t.z : 0;
  const _v = new THREE.Vector3();
  const nor = geo.attributes.normal ? geo.attributes.normal.array : null;
  const triCount = (pos.length / 9) | 0;
  const buf = new ArrayBuffer(84 + 50 * triCount);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  view.setUint32(80, triCount, true);
  // Copy per-triangle normal + 3 vertex positions. If no normal attribute,
  // leave the normal slot as zeros — slicers compute per-face normals anyway.
  for (let i = 0; i < triCount; i++) {
    const dst = 84 + i * 50;
    const srcPos = i * 9;
    if (nor) {
      const srcNor = i * 9;
      _v.set(nor[srcNor], nor[srcNor + 1], nor[srcNor + 2]);
      if (rotInv) _v.applyQuaternion(rotInv);
      view.setFloat32(dst,     _v.x, true);
      view.setFloat32(dst + 4, _v.y, true);
      view.setFloat32(dst + 8, _v.z, true);
    }
    for (let v = 0; v < 3; v++) {
      const d = dst + 12 + v * 12;
      _v.set(pos[srcPos + v * 3] - ox, pos[srcPos + v * 3 + 1] - oy, pos[srcPos + v * 3 + 2] - oz);
      if (rotInv) _v.applyQuaternion(rotInv);
      view.setFloat32(d,     _v.x, true);
      view.setFloat32(d + 4, _v.y, true);
      view.setFloat32(d + 8, _v.z, true);
    }
  }
  return bytes;
}

/**
 * The active layer's hard paint as the pre-tree project mask (base faces
 * whose root is painted whole), or null when there is none. Older versions
 * read this; strokes finer than a base face are only in paint.json.
 */
function _legacyMaskOf(slot) {
  if (!paintTree || slot < 0) return null;
  const tl = paintTree.layers[slot];
  const excluded = [];
  for (let f = 0; f < paintTree.baseTriCount; f++) if (tl.state[f]) excluded.push(f);
  if (excluded.length === 0 && !selectionMode) return null;
  return { selectionMode, excluded };
}

/**
 * Snapshot the current paint mask (selection mode + excluded face indices into
 * the *base* geometry). Returns null when there's nothing meaningful to save —
 * i.e. exclude-mode with no painted faces.
 */
function _collectCurrentMask() {
  if (paintTree) return _legacyMaskOf(_activeSlot());
  let liveExcluded;
  if (precisionMaskingEnabled && precisionParentMap && precisionExcludedFaces.size > 0) {
    liveExcluded = new Set();
    for (const pf of precisionExcludedFaces) liveExcluded.add(precisionParentMap[pf]);
  } else {
    liveExcluded = excludedFaces;
  }
  // Include-mode with zero painted = "mask everything" — also worth preserving.
  if (liveExcluded.size === 0 && !selectionMode) return null;
  return { selectionMode, excluded: [...liveExcluded] };
}

/**
 * Apply a saved mask to the currently-loaded geometry. Filters out indices
 * that would be out-of-range for the loaded mesh (defensive — the .bumpmesh
 * file always ships its own model, but we still validate).
 */
function _restoreMask(mask) {
  if (!currentGeometry) return;
  if (!mask) {
    if (selectionMode) setSelectionMode(false);
    excludedFaces = new Set();
    precisionExcludedFaces = new Set();
    if (paintTree) paintTree.clearLayer(_activeSlot());
    maskModeChosen = false;
    updateMaskModeButtons();
    refreshExclusionOverlay();
    return;
  }
  if (paintTree) {
    if (!!mask.selectionMode !== selectionMode) setSelectionMode(!!mask.selectionMode, { clear: false });
    paintTree.clearLayer(_activeSlot());
    _importLegacyMask(_activeSlot(), mask);
    maskModeChosen = true;
    updateMaskModeButtons();
    refreshExclusionOverlay();
    return;
  }
  const triCount = (currentGeometry.attributes.position.count / 3) | 0;
  if (mask.selectionMode === true)  setSelectionMode(true);
  else if (mask.selectionMode === false && selectionMode) setSelectionMode(false);

  const valid = (Array.isArray(mask.excluded) ? mask.excluded : [])
    .filter(i => Number.isInteger(i) && i >= 0 && i < triCount);
  excludedFaces = new Set(valid);
  precisionExcludedFaces = new Set();
  maskModeChosen = true;
  updateMaskModeButtons();
  refreshExclusionOverlay();
}

function _downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ── Import ───────────────────────────────────────────────────────────────────

importProjectInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  importProjectInput.value = ''; // reset so the same file can be re-imported
  try { await importProject(file); }
  catch (err) { alert(t('alerts.importFailed', { msg: err.message })); }
});

async function importProject(file) {
  if (file.size > PROJECT_MAX_IMPORT) {
    throw new Error(`File too large (${(file.size / 1024 / 1024).toFixed(1)} MB, max 500 MB)`);
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // A .bumpmesh project is a ZIP (PK\x03\x04). If the user picked a bare model
  // file here instead — common on macOS Chrome, where the accept=".bumpmesh"
  // filter doesn't reliably hide .stl/.obj files — route it to the model loader
  // rather than failing with a cryptic "invalid zip data". A 3MF is also a ZIP,
  // so trust the extension first and fall back to the magic-byte sniff for
  // extension-less STLs.
  const isModelExt = /\.(stl|obj|3mf)$/i.test(file.name);
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4B &&
                bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isModelExt || !isZip) {
    await handleModelFile(file);
    return;
  }

  const unzipped = unzipSync(bytes);

  const settingsBytes = unzipped['settings.json'];
  const data = settingsBytes ? JSON.parse(strFromU8(settingsBytes)) : null;
  const hasModel = !!unzipped['model.stl'];

  // Decide what to load. When the file carries a model the user chooses whether
  // to replace their current model ('all') or keep it and apply settings only
  // ('settings'). A file without a model is always settings-only — nothing to
  // ask. The prompt runs BEFORE we touch any state, so dismissing it is a no-op.
  let loadMode = 'settings';
  if (hasModel) {
    const choice = await promptLoadMode();
    if (choice === null) return; // dialog dismissed → load nothing
    loadMode = choice;
  }

  // Flush any pending settings change so it lands as its own undo step, keeping
  // the pre-load baseline accurate for the settings-only commit below.
  _flushUndoCapture();

  _undoApplyDepth++;
  try {
    if (loadMode === 'all') {
      // Load model first — handleModelFile resets scaleU/scaleV/offsets/refineLength
      // AND clears any existing paint mask, so applied settings + restored mask
      // below will correctly override those resets.
      const stlFile = new File([unzipped['model.stl']], 'model.stl', { type: 'application/octet-stream' });
      await handleModelFile(stlFile);

      // The bundled model is stored in its original pose; replay the saved
      // in-app rotation so the session resumes exactly as it was exported.
      // Runs before applySettingsSnapshot so the finalize's cylinder-axis
      // reset is overridden by the saved settings, not the other way around.
      if (data && Array.isArray(data.poseRotation) && data.poseRotation.length === 4) {
        const q = new THREE.Quaternion().fromArray(data.poseRotation).normalize();
        if (Math.abs(q.w) < 1 - 1e-12) {
          _rotateGeometry(q);
          _rotateFinalize();
        }
      }

      // Apply settings after the model reset. The mask is restored below,
      // once the layer it belongs to exists: by _importLayers for a layered
      // project, by _restoreLegacyProjectMask for a pre-layer one.
      if (data) applySettingsSnapshot(data);
    } else {
      // Settings only: keep the current model and its mask untouched. We skip
      // model.stl (and never call handleModelFile, so the scale/offset/refine
      // resets don't fire) and mask.json (its indices belong to the saved
      // model, not the live one).
      if (data) {
        applySettingsSnapshot(data);
        if (!currentGeometry) {
          if (data.currentModelMode === 'autofit') {
            loadAutoFitModel();
          } else if (data.currentPresetKey) {
            loadPresetModel(data.currentPresetKey);
          }
          if (data.modelScale) {
            applyModelScale(data.modelScale.x, data.modelScale.y, data.modelScale.z, false);
          }
        }
      }
    }

    if (data && Array.isArray(data.layers) && data.layers.length) {
      await _importLayers(unzipped, data, loadMode === 'all');
    } else {
      // Pre-layer project: a single layer, described by the top-level fields.
      const activeId = layers[activeLayer]?.id;
      layers = [_newLayer(loadMode === 'settings' && activeId != null ? { id: activeId } : {})];
      activeLayer = 0;
      _syncTreeLayers();
      if (loadMode === 'all') _restoreLegacyProjectMask(unzipped);
      else if (paintTree) refreshExclusionOverlay();
      await _applyImportedTexture(unzipped, data);
      _renderLayerStrip();
    }

    _autoSaveSettings();
  } finally {
    _undoApplyDepth--;
    if (loadMode === 'all') {
      // Full import = fresh start; mask indices belong to the imported model.
      _clearUndoStacks();
    } else {
      // Settings-only is an undoable settings change on the unchanged model.
      _commitUndoCapture();
    }
  }
}

/**
 * Pre-layer project mask (mask.json: base-face list + soft corners) → the
 * active layer's paint. Only meaningful right after the bundled model was
 * loaded, since the indices reference its triangles.
 */
function _restoreLegacyProjectMask(unzipped) {
  if (!unzipped['mask.json'] || !paintTree) return;
  try {
    const mask = JSON.parse(strFromU8(unzipped['mask.json']));
    if (!mask || typeof mask !== 'object') return;
    if (!!mask.selectionMode !== selectionMode) setSelectionMode(!!mask.selectionMode, { clear: false });
    _importLegacyMask(_activeSlot(), mask);
    maskModeChosen = true;
    updateMaskModeButtons();
    refreshExclusionOverlay();
  } catch (err) { console.warn('Could not restore paint mask:', err); }
}

/**
 * Rebuild the layers of a layered project: settings, maps (bundled PNGs win
 * over preset names), modes and — with the bundled model loaded — masks.
 */
async function _importLayers(unzipped, data, withMasks) {
  _layersFromSnapshot(data);
  _syncTreeLayers();
  const files = data.layers.slice(0, layers.length);
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i], d = files[i] || {};
    if (d.texture && unzipped[d.texture]) {
      try {
        const texName = d.activeMapName || d.texture;
        const entry = await loadCustomTexture(new File([unzipped[d.texture]], texName, { type: 'image/png' }));
        entry.isCustom = true;
        entry.name = texName;
        L.mapEntry = entry;
        L.mapName = texName;
      } catch (err) { console.warn('Layer texture failed to load:', err); }
    }
    if (!L.mapEntry) L.mapEntry = await _loadMapEntry(L.mapName, null);
    // Pre-paint-tree layered projects: one face-list mask per layer.
    if (withMasks && paintTree && d.mask && unzipped[d.mask]) {
      try {
        const m = JSON.parse(strFromU8(unzipped[d.mask]));
        if (m && typeof m === 'object') {
          L.includeOnly = !!m.selectionMode;
          L.maskModeChosen = true;
          _importLegacyMask(_slotOf(i), m);
        }
      } catch (err) { console.warn('Could not restore a layer mask:', err); }
    }
  }
  if (withMasks && paintTree && data.paint && unzipped[data.paint]) {
    try {
      const j = JSON.parse(strFromU8(unzipped[data.paint]));
      const restored = PaintTree.fromJSON(j);
      if (restored) {
        const idMap = new Map();
        files.forEach((d2, k) => { if (d2 && d2.id != null && layers[k]) idMap.set(d2.id, layers[k].id); });
        restored.layerIds = restored.layerIds.map(id => idMap.has(id) ? idMap.get(id) : id);
        if (!paintTree.deserialize(restored)) {
          console.warn('Saved paint does not match the loaded model');
          alert(t('alerts.paintNotRestored'));
        }
      }
      _syncTreeLayers();
    } catch (err) { console.warn('Could not restore the paint:', err); }
  }
  _materialiseActiveLayer();
  _renderLayerStrip();
  if (colorModeToggle?.checked) runColorQuantization();
  updatePreview();
}

/**
 * Apply a project's texture: custom PNG wins over a named preset. Shared by
 * both load modes — the displacement map is part of the saved settings.
 */
async function _applyImportedTexture(unzipped, data) {
  if (unzipped['texture.png']) {
    const texName = (data && data.activeMapName) || 'imported-texture.png';
    const texFile = new File([unzipped['texture.png']], texName, { type: 'image/png' });
    const entry = await loadCustomTexture(texFile);
    entry.isCustom = true;
    entry.name = texName;
    _useCustomMap(entry, false);
  } else if (data && data.activeMapName) {
    _selectPresetByName(data.activeMapName);
  }
}

/**
 * Show the load-mode dialog and resolve to 'all' (model + settings),
 * 'settings' (settings only), or null if the user dismisses it. Defaults to
 * 'settings' when a model is already loaded (protect what you're working on),
 * otherwise 'all' (you need the file's model to see anything).
 */
function promptLoadMode() {
  return new Promise((resolve) => {
    const keepCurrent = !!currentGeometry;
    loadModeSettingsRadio.checked = keepCurrent;
    loadModeAllRadio.checked = !keepCurrent;
    loadDialog.classList.remove('hidden');

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      loadDialog.classList.add('hidden');
      loadGoBtn.removeEventListener('click', onGo);
      document.removeEventListener('click', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const onGo = () => finish(loadModeSettingsRadio.checked ? 'settings' : 'all');
    const onOutside = (e) => { if (!loadDialog.contains(e.target)) finish(null); };
    const onKey = (e) => { if (e.key === 'Escape') finish(null); };

    loadGoBtn.addEventListener('click', onGo);
    // Defer the dismiss listeners so the click/change that opened the picker
    // doesn't immediately close the dialog.
    setTimeout(() => {
      document.addEventListener('click', onOutside, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
  });
}

// ── Undo / Redo ──────────────────────────────────────────────────────────────
// Snapshot stack over the same state the project save/load helpers handle:
// the global settings, the layer list (settings, map, mode, visibility per
// layer) and the serialized paint tree. Operations are debounced so a slider
// drag collapses to one undo step.

const UNDO_LIMIT = 50;
const UNDO_DEBOUNCE_MS = 400;

let _undoStack = [];
let _redoStack = [];
let _baselineSnapshot = null;     // last committed state — the "before" of the next push
let _undoApplyDepth = 0;          // > 0 while applying — suppresses re-capture
let _undoCaptureTimer = null;

const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');

function _captureUndoSnapshot() {
  return {
    active: activeLayer,
    global: _globalSettingsSnapshot(),
    layers: layers.map((L, i) => (i === activeLayer
      ? { id: L.id, settings: _layerSettingsSnapshot(), mapName: activeMapEntry?.name ?? null,
          customId: activeMapEntry?.customId ?? null, mapEntry: activeMapEntry,
          includeOnly: selectionMode, maskModeChosen, visible: L.visible, blendAdd: L.blendAdd }
      : { id: L.id, settings: { ...L.settings }, mapName: L.mapName, customId: L.customId,
          mapEntry: L.mapEntry, includeOnly: !!L.includeOnly, maskModeChosen: !!L.maskModeChosen,
          visible: L.visible, blendAdd: L.blendAdd })),
    paint: paintTree ? paintTree.serialize() : null,
  };
}

function _undoSnapshotsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.active !== b.active || a.layers.length !== b.layers.length) return false;
  for (const k of GLOBAL_KEYS) {
    if (a.global[k] !== b.global[k]) return false;
  }
  for (let i = 0; i < a.layers.length; i++) {
    const la = a.layers[i], lb = b.layers[i];
    if (la.id !== lb.id || la.visible !== lb.visible || la.blendAdd !== lb.blendAdd) return false;
    if (la.includeOnly !== lb.includeOnly || la.maskModeChosen !== lb.maskModeChosen) return false;
    if ((la.mapName || null) !== (lb.mapName || null)) return false;
    if ((la.customId || null) !== (lb.customId || null)) return false;
    for (const k of LAYER_KEYS) {
      if (la.settings[k] !== lb.settings[k]) return false;
    }
  }
  return PaintTree.serializedEqual(a.paint, b.paint);
}

function _commitUndoCapture() {
  _undoCaptureTimer = null;
  if (_undoApplyDepth > 0) return;
  // A stroke in progress commits on its own mouseup; a debounced capture from
  // just before it must not cut the stroke into two steps.
  if (isPainting) { _scheduleUndoCapture(); return; }
  const next = _captureUndoSnapshot();
  if (_baselineSnapshot && _undoSnapshotsEqual(_baselineSnapshot, next)) return;
  if (_baselineSnapshot) {
    _undoStack.push(_baselineSnapshot);
    if (_undoStack.length > UNDO_LIMIT) _undoStack.shift();
  }
  _redoStack.length = 0;
  _baselineSnapshot = next;
  _updateUndoButtons();
}

function _scheduleUndoCapture() {
  if (_undoApplyDepth > 0) return;
  clearTimeout(_undoCaptureTimer);
  _undoCaptureTimer = setTimeout(_commitUndoCapture, UNDO_DEBOUNCE_MS);
}

function _flushUndoCapture() {
  if (_undoCaptureTimer) {
    clearTimeout(_undoCaptureTimer);
    _undoCaptureTimer = null;
    _commitUndoCapture();
  }
}

function _clearUndoStacks() {
  _undoStack.length = 0;
  _redoStack.length = 0;
  if (_undoCaptureTimer) { clearTimeout(_undoCaptureTimer); _undoCaptureTimer = null; }
  _baselineSnapshot = _captureUndoSnapshot();
  _updateUndoButtons();
}

function _applyUndoSnapshot(snap) {
  _undoApplyDepth++;
  try {
    layers = snap.layers.map(l => ({
      id: l.id, settings: { ...l.settings }, mapName: l.mapName, customId: l.customId,
      mapEntry: l.mapEntry, includeOnly: !!l.includeOnly, maskModeChosen: !!l.maskModeChosen,
      visible: l.visible, blendAdd: l.blendAdd,
    }));
    activeLayer = Math.max(0, Math.min(layers.length - 1, snap.active));
    if (paintTree) {
      _syncTreeLayers();
      if (snap.paint) paintTree.deserialize(snap.paint);
      _syncTreeLayers();
    }
    // Global settings first: applySettingsSnapshot resets a few per-layer
    // controls it doesn't find (invert, falloff curve), which the layer
    // materialisation then sets properly.
    applySettingsSnapshot(snap.global);
    _materialiseActiveLayer();
    _renderLayerStrip();
    updatePreview();
    _autoSaveSettings();
  } finally {
    _undoApplyDepth--;
  }
}

function _undo() {
  _flushUndoCapture();
  if (!_undoStack.length) return;
  const prev = _undoStack.pop();
  if (_baselineSnapshot) _redoStack.push(_baselineSnapshot);
  _applyUndoSnapshot(prev);
  _baselineSnapshot = prev;
  _updateUndoButtons();
}

function _redo() {
  _flushUndoCapture();
  if (!_redoStack.length) return;
  const next = _redoStack.pop();
  if (_baselineSnapshot) _undoStack.push(_baselineSnapshot);
  _applyUndoSnapshot(next);
  _baselineSnapshot = next;
  _updateUndoButtons();
}

function _updateUndoButtons() {
  if (undoBtn) undoBtn.disabled = _undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = _redoStack.length === 0;
}

// Capture hooks — piggyback on the same input/change bubbling that drives
// autosave (line 3834), plus a global pointerup so mask paint strokes (which
// don't go through #settings-panel events) terminate into a snapshot.
if (_settingsPanel) {
  _settingsPanel.addEventListener('input',  _scheduleUndoCapture);
  _settingsPanel.addEventListener('change', _scheduleUndoCapture);
}
lockScaleBtn.addEventListener('click', _scheduleUndoCapture);
window.addEventListener('pointerup', _scheduleUndoCapture);

// Buttons
if (undoBtn) undoBtn.addEventListener('click', _undo);
if (redoBtn) redoBtn.addEventListener('click', _redo);

// Keyboard: Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z (or Ctrl/Cmd+Y) = redo.
// Skip when focus is in a text-entry control so the browser's native field
// undo works there.
window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = (e.key || '').toLowerCase();
  if (k !== 'z' && k !== 'y') return;
  const tgt = e.target;
  if (tgt) {
    if (tgt.isContentEditable) return;
    if (tgt.tagName === 'TEXTAREA') return;
    if (tgt.tagName === 'INPUT') {
      const tt = (tgt.type || '').toLowerCase();
      if (tt === 'text' || tt === 'number' || tt === 'search' ||
          tt === 'tel'  || tt === 'email'  || tt === 'url'    ||
          tt === 'password') return;
    }
  }
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); _undo(); }
  else                          { e.preventDefault(); _redo(); }
});

// Restore last session's settings on startup, then take an initial baseline.
_restoreSessionSettings().finally(() => {
  _baselineSnapshot = _captureUndoSnapshot();
  _updateUndoButtons();
});

// ── Interleaved Modulation Map (2D Blend Weight) Preview ─────────────────────
(function initInterleavedMapPreview() {
  const previewBtn    = document.getElementById('interleaved-preview-map-btn');
  const overlay       = document.getElementById('interleaved-map-overlay');
  const closeBtn      = document.getElementById('interleaved-map-close');
  const closeBottomBtn= document.getElementById('interleaved-map-close-btn');
  const downloadBtn   = document.getElementById('interleaved-map-download-btn');
  const canvas        = document.getElementById('interleaved-map-canvas');
  const statText      = document.getElementById('interleaved-map-stat-text');
  const hoverText     = document.getElementById('interleaved-map-hover-text');
  const modeRadios    = document.querySelectorAll('input[name="interleaved-map-mode"]');

  if (!previewBtn || !overlay || !canvas) return;

  let currentCache = null; // { width, height, rawData, currentWeights, fullrangeWeights, colorA, colorB }

  function buildMapData() {
    if (!activeMapEntry || !activeMapEntry.imageData) return null;
    const w = activeMapEntry.width;
    const h = activeMapEntry.height;
    const rawData = activeMapEntry.imageData.data;
    const totalPixels = w * h;

    const exportPalette = currentColorPalette || [];
    let colorA = [255, 255, 255];
    let colorB = [0, 0, 0];
    if (exportPalette.length >= 2) {
      colorA = exportPalette[0].color ? [...exportPalette[0].color] : [255, 255, 255];
      colorB = exportPalette[1].color ? [...exportPalette[1].color] : [0, 0, 0];
    }

    const currentWeights   = new Float32Array(totalPixels);
    const fullrangeWeights = new Float32Array(totalPixels);

    const dr = colorB[0] - colorA[0];
    const dg = colorB[1] - colorA[1];
    const db = colorB[2] - colorA[2];
    const lenSq = dr * dr + dg * dg + db * db;

    for (let i = 0; i < totalPixels; i++) {
      const idx = i * 4;
      const r = rawData[idx];
      const g = rawData[idx + 1];
      const b = rawData[idx + 2];

      // 1. Current K-means projection logic
      if (lenSq < 1e-4) {
        currentWeights[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      } else {
        const pr = r - colorA[0];
        const pg = g - colorA[1];
        const pb = b - colorA[2];
        const t = (pr * dr + pg * dg + pb * db) / lenSq;
        currentWeights[i] = Math.max(0, Math.min(1, 1.0 - t));
      }

      // 2. Full-range Rec.709 Luminance
      fullrangeWeights[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
    }

    return { w, h, rawData, currentWeights, fullrangeWeights, colorA, colorB };
  }

  const modalGammaSlider = document.getElementById('modal-interleaved-gamma');
  const modalGammaVal    = document.getElementById('modal-interleaved-gamma-val');

  function renderMap() {
    if (!currentCache) {
      currentCache = buildMapData();
    }
    if (!currentCache) {
      if (statText) statText.textContent = 'テクスチャ画像が読み込まれていません。';
      return;
    }

    const { w, h, rawData, currentWeights, fullrangeWeights, colorA, colorB } = currentCache;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const outImgData = ctx.createImageData(w, h);
    const outData = outImgData.data;

    let selectedMode = 'fullrange';
    modeRadios.forEach(r => { if (r.checked) selectedMode = r.value; });

    const gamma = interleavedSettings.gamma ?? 1.0;
    if (modalGammaSlider && modalGammaSlider.value != gamma) modalGammaSlider.value = gamma.toFixed(2);
    if (modalGammaVal)    modalGammaVal.textContent = gamma.toFixed(2);

    if (statText) {
      const hexA = '#' + colorA.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
      const hexB = '#' + colorB.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
      statText.innerHTML = `Tool 1: <span style="color:#fff;background:#334155;padding:1px 4px;border-radius:3px;">RGB(${colorA.join(',')}) ${hexA}</span> &nbsp;|&nbsp; Tool 2: <span style="color:#f87171;background:#334155;padding:1px 4px;border-radius:3px;">RGB(${colorB.join(',')}) ${hexB}</span> &nbsp;|&nbsp; Gamma: <span style="color:#38bdf8;font-weight:bold;">${gamma.toFixed(2)}</span>`;
    }

    const total = w * h;
    if (selectedMode === 'original') {
      outData.set(rawData);
    } else if (selectedMode === 'current') {
      for (let i = 0; i < total; i++) {
        const val = Math.round(currentWeights[i] * 255);
        const idx = i * 4;
        outData[idx]     = val;
        outData[idx + 1] = val;
        outData[idx + 2] = val;
        outData[idx + 3] = 255;
      }
    } else if (selectedMode === 'fullrange') {
      for (let i = 0; i < total; i++) {
        const rawLum = fullrangeWeights[i];
        const val = Math.round(Math.pow(rawLum, Math.max(0.1, gamma)) * 255);
        const idx = i * 4;
        outData[idx]     = val;
        outData[idx + 1] = val;
        outData[idx + 2] = val;
        outData[idx + 3] = 255;
      }
    }

    ctx.putImageData(outImgData, 0, 0);
  }

  function openModal() {
    if (!activeMapEntry || !activeMapEntry.imageData) {
      alert(t('color.mapModalNoTexture', '先にテクスチャ画像を読み込んでください。'));
      return;
    }
    currentCache = null; // Rebuild with current texture and palette
    overlay.classList.remove('hidden');
    applyTranslations();
    // Default to fullrange mode
    modeRadios.forEach(r => { r.checked = (r.value === 'fullrange'); });
    renderMap();
  }

  function closeModal() {
    overlay.classList.add('hidden');
  }

  previewBtn.addEventListener('click', openModal);
  if (closeBtn)       closeBtn.addEventListener('click', closeModal);
  if (closeBottomBtn) closeBottomBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  modeRadios.forEach(r => {
    r.addEventListener('change', () => {
      renderMap();
    });
  });

  if (modalGammaSlider) {
    modalGammaSlider.addEventListener('input', (e) => {
      const g = parseFloat(e.target.value) || 1.0;
      interleavedSettings.gamma = g;
      if (modalGammaVal) modalGammaVal.textContent = g.toFixed(2);
      if (interleavedGammaSlider) interleavedGammaSlider.value = g.toFixed(2);
      if (interleavedGammaVal) interleavedGammaVal.textContent = g.toFixed(2);
      renderInterleavedUI();
      updatePreview();
      renderMap();
    });
  }

  // Canvas Hover / Touch inspection
  const _inspectMapAt = (e) => {
    if (!currentCache || !hoverText) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.min(canvas.width - 1, Math.max(0, Math.floor((e.clientX - rect.left) * scaleX)));
    const y = Math.min(canvas.height - 1, Math.max(0, Math.floor((e.clientY - rect.top) * scaleY)));
    const idx = y * canvas.width + x;
    const pIdx = idx * 4;

    const r = currentCache.rawData[pIdx];
    const g = currentCache.rawData[pIdx + 1];
    const b = currentCache.rawData[pIdx + 2];
    const curW = currentCache.currentWeights[idx];
    const rawLum = currentCache.fullrangeWeights[idx];
    const gamma = interleavedSettings.gamma ?? 1.0;
    const adjW = Math.pow(rawLum, Math.max(0.1, gamma));

    const lblRgb = t('color.mapModalHoverRgb', 'Raw RGB');
    const lblAdjW = t('color.mapModalHoverAdjWeight', 'Weight(Gamma)');
    const lblRawLum = t('color.mapModalHoverRawLum', 'Luminance');
    const lblLegacy = t('color.mapModalHoverLegacy', 'Legacy');
    let statusHtml = `X:${x}, Y:${y} | ${lblRgb}:(${r},${g},${b}) | ${lblAdjW}: <span style="color:#34d399;font-weight:bold;">${adjW.toFixed(2)}</span> (${lblRawLum}:${rawLum.toFixed(2)}) | ${lblLegacy}:${curW.toFixed(2)}`;
    hoverText.innerHTML = statusHtml;
  };
  canvas.addEventListener('pointermove', _inspectMapAt);
  canvas.addEventListener('pointerdown', _inspectMapAt);

  // Download PNG
  if (downloadBtn) {
    downloadBtn.addEventListener('click', () => {
      if (!canvas) return;
      let selectedMode = 'fullrange';
      modeRadios.forEach(r => { if (r.checked) selectedMode = r.value; });
      const link = document.createElement('a');
      link.download = `interleaved_map_${selectedMode}_gamma${(interleavedSettings.gamma ?? 1.0).toFixed(2)}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    });
  }
})();

// ── Procedural 3-Color Pattern & Texture Generator (Secret Mode) ───────────
(function initProceduralTextureGenerator() {
  const secretTrigger = document.getElementById('secret-texgen-trigger');
  const openBtn       = document.getElementById('open-texgen-btn');
  const titleHeader   = document.getElementById('displacement-map-title');
  const overlay       = document.getElementById('texgen-overlay');
  const closeBtn      = document.getElementById('texgen-close');
  const closeBottomBtn= document.getElementById('texgen-close-bottom-btn');
  const previewCanvas = document.getElementById('texgen-preview-canvas');
  const applyBtn      = document.getElementById('texgen-apply-btn');
  const downloadBtn   = document.getElementById('texgen-download-btn');
  const randomBtn     = document.getElementById('texgen-btn-random');

  const widthInp      = document.getElementById('texgen-width');
  const heightInp     = document.getElementById('texgen-height');
  const paletteSelect = document.getElementById('texgen-palette-select');
  const dimBadge      = document.getElementById('texgen-dim-badge');
  const wrapBadge     = document.getElementById('texgen-wrap-badge');

  if (!overlay || !previewCanvas) return;

  // Colors
  const colorCards = [
    document.getElementById('texgen-card-0'),
    document.getElementById('texgen-card-1'),
    document.getElementById('texgen-card-2'),
  ];
  const colorInps = [
    document.getElementById('texgen-color-0'),
    document.getElementById('texgen-color-1'),
    document.getElementById('texgen-color-2'),
  ];
  const hexInps = [
    document.getElementById('texgen-hex-0'),
    document.getElementById('texgen-hex-1'),
    document.getElementById('texgen-hex-2'),
  ];
  const bgRadios = document.querySelectorAll('input[name="texgen-bg-choice"]');

  // Sliders & Controls
  const columnsSlider = document.getElementById('texgen-columns');
  const columnsVal    = document.getElementById('texgen-columns-val');
  const minSizeSlider = document.getElementById('texgen-min-size');
  const minSizeVal    = document.getElementById('texgen-min-size-val');
  const maxSizeSlider = document.getElementById('texgen-max-size');
  const maxSizeVal    = document.getElementById('texgen-max-size-val');
  const curveSlider   = document.getElementById('texgen-curve');
  const curveVal      = document.getElementById('texgen-curve-val');
  const spreadSlider  = document.getElementById('texgen-spread');
  const spreadVal     = document.getElementById('texgen-spread-val');
  const offsetSlider  = document.getElementById('texgen-offset');
  const offsetVal     = document.getElementById('texgen-offset-val');
  const rotSlider     = document.getElementById('texgen-rotation');
  const rotVal        = document.getElementById('texgen-rotation-val');
  const seedSlider    = document.getElementById('texgen-seed');
  const shuffleSeedBtn = document.getElementById('texgen-shuffle-seed-btn');
  const invertCheck   = document.getElementById('texgen-invert');
  const seamlessCheck = document.getElementById('texgen-seamless-wrap');
  const gridRadios    = document.querySelectorAll('input[name="texgen-grid-type"]');

  // Gradient Bias & Profile Controls
  const biasSlider    = document.getElementById('texgen-bias');
  const biasVal       = document.getElementById('texgen-bias-val');
  const biasLeftBtn   = document.getElementById('texgen-bias-left-btn');
  const biasCenterBtn = document.getElementById('texgen-bias-center-btn');
  const biasRightBtn  = document.getElementById('texgen-bias-right-btn');
  const profileSelect = document.getElementById('texgen-profile-select');
  const gradBarCanvas = document.getElementById('texgen-gradient-bar');

  const shapeBtns     = document.querySelectorAll('.texgen-shape-btn');
  const layoutBtns    = document.querySelectorAll('.texgen-layout-btn');
  const resChips      = document.querySelectorAll('.texgen-chip-btn[data-res-w]');

  // Current Parameters
  let params = { ...DEFAULT_TEXTURE_GENERATOR_PARAMS };

  // 1. Populate Palette Preset Dropdown
  if (paletteSelect) {
    paletteSelect.innerHTML = '';
    PRESET_PALETTES.forEach((p, idx) => {
      const opt = document.createElement('option');
      opt.value = idx;
      opt.textContent = p.name;
      paletteSelect.appendChild(opt);
    });

    paletteSelect.addEventListener('change', (e) => {
      const pal = PRESET_PALETTES[parseInt(e.target.value, 10)];
      if (!pal) return;
      params.colors = [...pal.colors];
      params.bgIndex = pal.bgIndex;
      syncColorUIFromParams();
      requestRenderPreview();
    });
  }

  function syncColorUIFromParams() {
    for (let i = 0; i < 3; i++) {
      const col = params.colors[i] || '#000000';
      if (colorInps[i]) colorInps[i].value = col;
      if (hexInps[i]) hexInps[i].value = col;
      if (colorCards[i]) {
        colorCards[i].classList.toggle('is-bg', i === params.bgIndex);
      }
    }
    bgRadios.forEach(r => {
      r.checked = (parseInt(r.value, 10) === params.bgIndex);
    });
    renderGradientBar();
  }

  // 2. Secret Unlock Logic
  let isUnlocked = false;

  function unlockSecretMode() {
    if (isUnlocked) return;
    isUnlocked = true;
    if (openBtn) openBtn.classList.remove('hidden');
    if (secretTrigger) secretTrigger.classList.add('active');
  }

  // Check URL parameters on startup
  try {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('shape')) {
      params.shape = urlParams.get('shape');
    }
    if (urlParams.get('layout')) {
      params.layout = urlParams.get('layout');
    }
    if (urlParams.get('columns')) {
      params.columns = parseInt(urlParams.get('columns'), 10) || 60;
      if (columnsSlider) columnsSlider.value = params.columns;
      if (columnsVal) columnsVal.textContent = `${params.columns}`;
    }
    if (urlParams.get('texgen') === '1' || urlParams.get('mode') === 'auto' || urlParams.get('dev') === '1') {
      unlockSecretMode();
      openModal();
    }
  } catch (_) {}

  // Double click Displacement Map title
  if (titleHeader) {
    titleHeader.addEventListener('dblclick', () => {
      unlockSecretMode();
      openModal();
    });
  }

  // Click secret trigger button
  if (secretTrigger) {
    secretTrigger.addEventListener('click', () => {
      unlockSecretMode();
      openModal();
    });
  }

  // Click panel launch button
  if (openBtn) {
    openBtn.addEventListener('click', openModal);
  }

  // 3. Modal Open / Close
  function openModal() {
    overlay.classList.remove('hidden');
    applyTranslations();
    readUIIntoParams();
    shapeBtns.forEach(b => {
      b.classList.toggle('active', b.dataset.shape === params.shape);
    });
    layoutBtns.forEach(b => {
      b.classList.toggle('active', b.dataset.layout === params.layout);
    });
    renderGradientBar();
    requestRenderPreview();
  }

  function closeModal() {
    overlay.classList.add('hidden');
  }

  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (closeBottomBtn) closeBottomBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  // Gradient Color Bar renderer
  function renderGradientBar() {
    if (!gradBarCanvas) return;
    const ctx = gradBarCanvas.getContext('2d');
    const w = gradBarCanvas.width;
    const h = gradBarCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const bgIdx = (params.bgIndex >= 0 && params.bgIndex <= 2) ? params.bgIndex : 2;
    const gradIndices = [0, 1, 2].filter(idx => idx !== bgIdx);
    const colB_hex = params.colors[gradIndices[0]] || '#ffffff';
    const colA_hex = params.colors[gradIndices[1]] || '#ff6600';
    const rgbA = hexToRgb(colA_hex);
    const rgbB = hexToRgb(colB_hex);

    const b = (params.bias !== undefined) ? params.bias : 0.5;
    const prof = params.profile || 'linear';

    for (let x = 0; x < w; x++) {
      const t = x / (w - 1);
      const profiledT = applyProfile(t, prof);
      const biasedT = schlickBias(profiledT, b);
      ctx.fillStyle = lerpColor(rgbA, rgbB, biasedT);
      ctx.fillRect(x, 0, 1, h);
    }

    // Draw midpoint indicator marker
    const midX = Math.round(b * (w - 1));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(midX - 1, 0, 2, h);
    ctx.fillStyle = '#000000';
    ctx.fillRect(midX, 0, 1, h);
  }

  // 4. Input Sync & Event Handlers
  function readUIIntoParams() {
    params.width = Math.max(32, parseInt(widthInp.value, 10) || 2513);
    params.height = Math.max(32, parseInt(heightInp.value, 10) || 1000);
    params.colors = [
      colorInps[0].value,
      colorInps[1].value,
      colorInps[2].value,
    ];
    let selectedBg = 2;
    bgRadios.forEach(r => { if (r.checked) selectedBg = parseInt(r.value, 10); });
    params.bgIndex = selectedBg;

    params.columns = parseInt(columnsSlider.value, 10) || 60;
    params.minSize = parseFloat(minSizeSlider.value) || 0.05;
    params.maxSize = parseFloat(maxSizeSlider.value) || 0.95;
    params.curve = parseFloat(curveSlider.value) || 1.00;
    params.spread = parseFloat(spreadSlider.value) || 1.00;
    params.offset = parseFloat(offsetSlider.value) || 0.00;
    params.rotation = parseInt(rotSlider.value, 10) || 0;
    params.seed = parseInt(seedSlider?.value, 10) || 42;
    params.invert = !!invertCheck.checked;
    params.seamlessWrap = !!seamlessCheck.checked;

    params.bias = parseFloat(biasSlider?.value ?? 0.5);
    params.profile = profileSelect?.value || 'linear';

    let selectedGrid = 'staggered';
    gridRadios.forEach(r => { if (r.checked) selectedGrid = r.value; });
    params.gridType = selectedGrid;

    // Badges
    if (dimBadge) dimBadge.textContent = `${params.width} × ${params.height} px`;
    if (wrapBadge) {
      wrapBadge.textContent = params.seamlessWrap ? '✓ 360° Seamless Wrap' : '✕ Seam Unaligned';
      wrapBadge.style.color = params.seamlessWrap ? '#10b981' : '#94a3b8';
    }
  }

  // Color inputs & Hex inputs
  colorInps.forEach((inp, idx) => {
    inp.addEventListener('input', () => {
      hexInps[idx].value = inp.value;
      params.colors[idx] = inp.value;
      renderGradientBar();
      requestRenderPreview();
    });
  });

  hexInps.forEach((inp, idx) => {
    inp.addEventListener('change', () => {
      let v = inp.value.trim();
      if (!v.startsWith('#')) v = '#' + v;
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        inp.value = v;
        colorInps[idx].value = v;
        params.colors[idx] = v;
        renderGradientBar();
        requestRenderPreview();
      }
    });
  });

  bgRadios.forEach(r => {
    r.addEventListener('change', () => {
      params.bgIndex = parseInt(r.value, 10);
      colorCards.forEach((c, i) => {
        c.classList.toggle('is-bg', i === params.bgIndex);
      });
      renderGradientBar();
      requestRenderPreview();
    });
  });

  // Bias & Profile Controls
  function updateBiasLabel(val) {
    if (!biasVal) return;
    const pct = Math.round(val * 100);
    if (pct === 50) {
      biasVal.textContent = '50% (均等)';
    } else if (pct < 50) {
      biasVal.textContent = `${pct}% (◀ 色Aに寄せる)`;
    } else {
      biasVal.textContent = `${pct}% (色Bに寄せる ▶)`;
    }
  }

  if (biasSlider) {
    biasSlider.addEventListener('input', () => {
      const b = parseFloat(biasSlider.value);
      params.bias = b;
      updateBiasLabel(b);
      renderGradientBar();
      requestRenderPreview();

      // Update chip active states
      if (biasLeftBtn) biasLeftBtn.classList.toggle('active', Math.abs(b - 0.25) < 0.05);
      if (biasCenterBtn) biasCenterBtn.classList.toggle('active', Math.abs(b - 0.50) < 0.05);
      if (biasRightBtn) biasRightBtn.classList.toggle('active', Math.abs(b - 0.75) < 0.05);
    });
  }

  if (biasLeftBtn) {
    biasLeftBtn.addEventListener('click', () => {
      params.bias = 0.25;
      if (biasSlider) biasSlider.value = '0.25';
      updateBiasLabel(0.25);
      biasLeftBtn.classList.add('active');
      biasCenterBtn?.classList.remove('active');
      biasRightBtn?.classList.remove('active');
      renderGradientBar();
      requestRenderPreview();
    });
  }

  if (biasCenterBtn) {
    biasCenterBtn.addEventListener('click', () => {
      params.bias = 0.50;
      if (biasSlider) biasSlider.value = '0.50';
      updateBiasLabel(0.50);
      biasCenterBtn.classList.add('active');
      biasLeftBtn?.classList.remove('active');
      biasRightBtn?.classList.remove('active');
      renderGradientBar();
      requestRenderPreview();
    });
  }

  if (biasRightBtn) {
    biasRightBtn.addEventListener('click', () => {
      params.bias = 0.75;
      if (biasSlider) biasSlider.value = '0.75';
      updateBiasLabel(0.75);
      biasRightBtn.classList.add('active');
      biasLeftBtn?.classList.remove('active');
      biasCenterBtn?.classList.remove('active');
      renderGradientBar();
      requestRenderPreview();
    });
  }

  if (profileSelect) {
    profileSelect.addEventListener('change', () => {
      params.profile = profileSelect.value;
      renderGradientBar();
      requestRenderPreview();
    });
  }

  // Sliders
  function setupSlider(slider, labelEl, formatFn, propName) {
    if (!slider) return;
    slider.addEventListener('input', () => {
      const val = slider.value;
      if (labelEl) labelEl.textContent = formatFn(val);
      params[propName] = parseFloat(val);
      requestRenderPreview();
    });
  }

  setupSlider(columnsSlider, columnsVal, v => `${v}`, 'columns');
  setupSlider(minSizeSlider, minSizeVal, v => `${Math.round(v * 100)}%`, 'minSize');
  setupSlider(maxSizeSlider, maxSizeVal, v => `${Math.round(v * 100)}%`, 'maxSize');
  setupSlider(curveSlider, curveVal, v => parseFloat(v).toFixed(2), 'curve');
  setupSlider(spreadSlider, spreadVal, v => parseFloat(v).toFixed(2), 'spread');
  setupSlider(offsetSlider, offsetVal, v => parseFloat(v).toFixed(2), 'offset');
  setupSlider(rotSlider, rotVal, v => `${v}°`, 'rotation');

  if (invertCheck) {
    invertCheck.addEventListener('change', () => {
      params.invert = invertCheck.checked;
      requestRenderPreview();
    });
  }

  if (seamlessCheck) {
    seamlessCheck.addEventListener('change', () => {
      params.seamlessWrap = seamlessCheck.checked;
      if (wrapBadge) {
        wrapBadge.textContent = params.seamlessWrap ? '✓ 360° Seamless Wrap' : '✕ Seam Unaligned';
        wrapBadge.style.color = params.seamlessWrap ? '#10b981' : '#94a3b8';
      }
      requestRenderPreview();
    });
  }

  if (seedSlider) {
    seedSlider.addEventListener('input', () => {
      params.seed = parseInt(seedSlider.value, 10) || 42;
      requestRenderPreview();
    });
  }

  if (shuffleSeedBtn) {
    shuffleSeedBtn.addEventListener('click', () => {
      const newSeed = Math.floor(Math.random() * 999) + 1;
      params.seed = newSeed;
      if (seedSlider) seedSlider.value = newSeed;
      requestRenderPreview();
    });
  }

  gridRadios.forEach(r => {
    r.addEventListener('change', () => {
      params.gridType = r.value;
      requestRenderPreview();
    });
  });

  // Shapes
  shapeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      shapeBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      params.shape = btn.dataset.shape || 'circle';
      requestRenderPreview();
    });
  });

  // Layouts
  layoutBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      layoutBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      params.layout = btn.dataset.layout || 'vertical';
      requestRenderPreview();
    });
  });

  // Resolution inputs & presets
  function updateResolution(w, h) {
    widthInp.value = w;
    heightInp.value = h;
    params.width = w;
    params.height = h;
    if (dimBadge) dimBadge.textContent = `${w} × ${h} px`;
    requestRenderPreview();
  }

  widthInp.addEventListener('change', () => {
    updateResolution(Math.max(32, parseInt(widthInp.value, 10) || 2513), params.height);
  });
  heightInp.addEventListener('change', () => {
    updateResolution(params.width, Math.max(32, parseInt(heightInp.value, 10) || 1000));
  });

  resChips.forEach(chip => {
    chip.addEventListener('click', () => {
      resChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      const w = parseInt(chip.dataset.resW, 10);
      const h = parseInt(chip.dataset.resH, 10);
      if (w && h) updateResolution(w, h);
    });
  });

  // 5. Randomize (🎲)
  if (randomBtn) {
    randomBtn.addEventListener('click', () => {
      // Pick random palette
      const palIdx = Math.floor(Math.random() * PRESET_PALETTES.length);
      const pal = PRESET_PALETTES[palIdx];
      params.colors = [...pal.colors];
      params.bgIndex = pal.bgIndex;
      if (paletteSelect) paletteSelect.value = palIdx;
      syncColorUIFromParams();

      // Pick random shape (including truchet and rounded_square)
      const shapes = ['circle', 'triangle', 'square', 'rounded_square', 'diamond', 'pentagon', 'hexagon', 'octagon', 'star', 'ring', 'cross', 'truchet'];
      const shape = shapes[Math.floor(Math.random() * shapes.length)];
      params.shape = shape;
      shapeBtns.forEach(b => b.classList.toggle('active', b.dataset.shape === shape));

      // Pick random layout (including inversion)
      const layouts = ['vertical', 'horizontal_blend', 'wave', 'radial', 'diagonal', 'double_edge', 'noise', 'inversion'];
      const layout = layouts[Math.floor(Math.random() * layouts.length)];
      params.layout = layout;
      layoutBtns.forEach(b => b.classList.toggle('active', b.dataset.layout === layout));

      // Random columns
      const cols = 20 + Math.floor(Math.random() * 60);
      params.columns = cols;
      if (columnsSlider) { columnsSlider.value = cols; columnsVal.textContent = `${cols}`; }

      // Random seed
      const newSeed = Math.floor(Math.random() * 999) + 1;
      params.seed = newSeed;
      if (seedSlider) seedSlider.value = newSeed;

      // Random curve
      const c = +(0.5 + Math.random() * 1.5).toFixed(2);
      params.curve = c;
      if (curveSlider) { curveSlider.value = c; curveVal.textContent = c.toFixed(2); }

      requestRenderPreview();
    });
  }

  // 6. Preview Rendering (with smooth RAF debouncing and headless fallback)
  let renderRaf = null;

  function requestRenderPreview() {
    if (renderRaf) cancelAnimationFrame(renderRaf);
    renderRaf = requestAnimationFrame(() => {
      renderPreview();
      renderRaf = null;
    });
    // Ensure render completes even if RAF is throttled/paused (e.g. background tab or headless)
    setTimeout(() => {
      if (renderRaf) {
        cancelAnimationFrame(renderRaf);
        renderRaf = null;
        renderPreview();
      }
    }, 40);
  }

  function renderPreview() {
    if (!previewCanvas) return;

    // Scale canvas to a reasonable preview resolution maintaining aspect ratio (e.g. max width 900)
    const aspect = params.width / params.height;
    const maxPreviewW = 860;
    const prevW = Math.min(params.width, maxPreviewW);
    const prevH = Math.round(prevW / aspect);

    // Pass preview dimensions to render function
    const previewParams = {
      ...params,
      width: prevW,
      height: prevH,
    };

    renderProceduralPattern(previewCanvas, previewParams);
  }

  // 7. Apply to Model
  if (applyBtn) {
    applyBtn.addEventListener('click', async () => {
      try {
        readUIIntoParams();
        // Render full resolution
        const fullCanvas = document.createElement('canvas');
        fullCanvas.width = params.width;
        fullCanvas.height = params.height;
        renderProceduralPattern(fullCanvas, params);

        const ctx = fullCanvas.getContext('2d');
        const imgData = ctx.getImageData(0, 0, fullCanvas.width, fullCanvas.height);
        const texture = new THREE.CanvasTexture(fullCanvas);
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        const texName = `Procedural_${params.shape}_${params.layout}_${params.width}x${params.height}.png`;
        texture.name = texName;

        activeMapEntry = {
          name: texName,
          fullCanvas: fullCanvas,
          texture: texture,
          imageData: imgData,
          width: fullCanvas.width,
          height: fullCanvas.height,
          isCustom: true,
        };

        _lastCustomMap = activeMapEntry;
        if (activeMapName) activeMapName.textContent = texName;
        document.querySelectorAll('.preset-swatch').forEach(s => s.classList.remove('active'));
        _showCustomMapThumb(activeMapEntry);
        if (customMapSwatch) customMapSwatch.classList.add('active');

        resetTextureSmoothing();
        runColorQuantization();
        _onTextureChanged();
        updatePreview();

        closeModal();
      } catch (err) {
        console.error('Failed to apply procedural pattern:', err);
      }
    });
  }

  // 8. Download PNG
  if (downloadBtn) {
    downloadBtn.addEventListener('click', () => {
      readUIIntoParams();
      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = params.width;
      fullCanvas.height = params.height;
      renderProceduralPattern(fullCanvas, params);

      fullCanvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `procedural_pattern_${params.shape}_${params.width}x${params.height}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 'image/png');
    });
  }

  // Initial sync
  syncColorUIFromParams();
})();


