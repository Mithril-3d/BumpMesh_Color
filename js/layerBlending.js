/*
 * Copyright (c) 2026 CNCKitchen and contributors
 * Interleaved Layer Blending (交互積層マルチツール振り重ね)
 *
 * Each layer of thickness `t` alternates tools (e.g. Tool 1 -> Tool 2 -> Tool 1...).
 * On regions matching the layer's tool, the layer is convex (+amp).
 * On non-matching regions, the layer is concave (-amp or 0).
 */

/**
 * Get layer index from Z height
 * @param {number} z - current Z coordinate (mm)
 * @param {number} minZ - base/bottom Z of model (mm)
 * @param {number} thickness - layer thickness (e.g. 0.2 mm)
 * @returns {number} 0-based layer index
 */
export function getLayerIndex(z, minZ = 0, thickness = 0.2) {
  const t = Math.max(0.01, thickness);
  return Math.max(0, Math.floor((z - minZ) / t));
}

/**
 * Get active tool for a given layer index
 * @param {number} layerIndex - 0-based layer index
 * @param {Array<number>} toolIds - list of tool IDs (e.g. [1, 2])
 * @returns {number} active toolId
 */
export function getInterleavedToolAtLayer(layerIndex, toolIds = [1, 2]) {
  if (!toolIds || toolIds.length === 0) return 1;
  const idx = Math.abs(layerIndex) % toolIds.length;
  return toolIds[idx];
}

/**
 * Compute displacement for a point on an interleaved layer
 *
 * @param {number} targetToolId - the target tool desired by the texture at this point
 * @param {number} layerIndex - current slice layer
 * @param {Array<number>} toolIds - all participating tool IDs
 * @param {number} convexAmp - displacement when matching target (positive, e.g. 0.3)
 * @param {number} concaveAmp - displacement when non-matching (negative or 0, e.g. -0.1)
 * @returns {{ displacement: number, isConvex: boolean, activeTool: number }}
 */
export function computeInterleavedDisplacement(
  targetToolId,
  layerIndex,
  toolIds = [1, 2],
  convexAmp = 0.3,
  concaveAmp = 0.0
) {
  const activeTool = getInterleavedToolAtLayer(layerIndex, toolIds);
  const isMatch = (activeTool === targetToolId);
  return {
    displacement: isMatch ? convexAmp : -concaveAmp,
    isConvex: isMatch,
    activeTool: activeTool
  };
}

/**
 * Compute continuous blend weight (0.0 to 1.0) using full-range Rec.709 luminance with optional gamma.
 * 1.0 means pure white (Tool 1 dominant), 0.0 means pure black (Tool 2 dominant).
 *
 * @param {Array<number>} rgb - [r, g, b] (0..255)
 * @param {number} gamma - gamma exponent (default 1.0, <1 brightens darks, >1 deepens blacks)
 * @returns {number} blend weight (0.0..1.0)
 */
export function computeLuminanceBlendWeight(rgb, gamma = 1.0) {
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255.0;
  const clamped = Math.max(0.0, Math.min(1.0, lum));
  if (Math.abs(gamma - 1.0) < 1e-4) {
    return clamped;
  }
  return Math.pow(clamped, Math.max(0.1, gamma));
}

/**
 * Legacy Color Blend Weight along line between colorA and colorB in RGB space.
 */
export function computeColorBlendWeight(rgb, colorA = [255, 255, 255], colorB = [0, 0, 0]) {
  const dr = colorB[0] - colorA[0];
  const dg = colorB[1] - colorA[1];
  const db = colorB[2] - colorA[2];
  const lenSq = dr * dr + dg * dg + db * db;

  if (lenSq < 1e-4) {
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return Math.max(0, Math.min(1, lum));
  }

  const pr = rgb[0] - colorA[0];
  const pg = rgb[1] - colorA[1];
  const pb = rgb[2] - colorA[2];
  const t = (pr * dr + pg * dg + pb * db) / lenSq;

  return Math.max(0, Math.min(1, 1.0 - t));
}

/**
 * Compute multi-color blend affinity for palettes with 2, 3, or more colors.
 * Identifies the top 2 closest palette colors (toolA = closest, toolB = second closest)
 * and calculates continuous affinity `t` in [0.0, 1.0] where 1.0 = pure toolA, 0.0 = pure toolB.
 *
 * @param {Array<number>} rgb - [r, g, b] (0..255)
 * @param {Array<object>} palette - [{ toolId, color: [r, g, b] }, ...]
 * @returns {{ toolA: number, toolB: number, t: number }}
 */
export function computeMultiColorBlend(rgb, palette, gamma = 1.0, invert = false) {
  if (!palette || palette.length === 0) {
    return { toolA: 1, toolB: 1, t: 1.0 };
  }
  if (palette.length === 1) {
    return { toolA: palette[0].toolId, toolB: palette[0].toolId, t: 1.0 };
  }

  // 2-color palette: full-range continuous luminance projection in [0.0, 1.0]
  if (palette.length === 2) {
    const col0 = palette[0].color || [255, 255, 255];
    const col1 = palette[1].color || [0, 0, 0];
    const lum0 = 0.2126 * col0[0] + 0.7152 * col0[1] + 0.0722 * col0[2];
    const lum1 = 0.2126 * col1[0] + 0.7152 * col1[1] + 0.0722 * col1[2];

    // Compute pixel luminance (0.0 = pure black, 1.0 = pure white)
    const pixLum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255.0;

    // If Tool 1 is lighter than Tool 2, higher luminance maps to Tool 1 (w=1.0)
    // If Tool 1 is darker than Tool 2, lower luminance maps to Tool 1 (w=1.0)
    let w = (lum0 >= lum1) ? pixLum : (1.0 - pixLum);

    if (gamma !== 1.0 && gamma > 0.01) {
      w = Math.pow(w, gamma);
    }
    if (invert) {
      w = 1.0 - w;
    }
    w = Math.max(0.0, Math.min(1.0, w));

    return {
      toolA: palette[0].toolId,
      toolB: palette[1].toolId,
      t: w // True full-range continuous exposure for Tool 1 in [0.0, 1.0]
    };
  }

  let bestK = 0;
  let bestDistSq = Infinity;
  let secondK = 1;
  let secondDistSq = Infinity;

  for (let k = 0; k < palette.length; k++) {
    const col = palette[k].color || [0, 0, 0];
    const dr = rgb[0] - col[0];
    const dg = rgb[1] - col[1];
    const db = rgb[2] - col[2];
    const dSq = dr * dr + dg * dg + db * db;

    if (dSq < bestDistSq) {
      secondDistSq = bestDistSq;
      secondK = bestK;
      bestDistSq = dSq;
      bestK = k;
    } else if (dSq < secondDistSq) {
      secondDistSq = dSq;
      secondK = k;
    }
  }

  const colA = palette[bestK].color || [0, 0, 0];
  const colB = palette[secondK].color || [0, 0, 0];
  const abR = colB[0] - colA[0];
  const abG = colB[1] - colA[1];
  const abB = colB[2] - colA[2];
  const abLenSq = abR * abR + abG * abG + abB * abB;
  // Orthogonal projection onto segment colA -> colB:
  // By identity, proj = 0.5 + (dA^2 - dB^2) / (2 * ||colB - colA||^2) <= 0.5 whenever dA <= dB,
  // so t = 1 - clamp(proj, 0, 1) is guaranteed in [0.5, 1.0], equals 0.5 continuously at dA == dB,
  // and reaches 1.0 cleanly for pixels beyond colA (zero secondary color leakage).
  let proj = 0.0;
  if (abLenSq > 1e-6) {
    proj = ((rgb[0] - colA[0]) * abR + (rgb[1] - colA[1]) * abG + (rgb[2] - colA[2]) * abB) / abLenSq;
    proj = Math.max(0.0, Math.min(1.0, proj));
  }
  let t = 1.0 - proj;
  if (Math.abs(gamma - 1.0) > 0.01 && gamma > 0.01) {
    // Apply gamma symmetrically to the brighter color's weight so transitions stay continuous across dA == dB
    const lumA = 0.2126 * colA[0] + 0.7152 * colA[1] + 0.0722 * colA[2];
    const lumB = 0.2126 * colB[0] + 0.7152 * colB[1] + 0.0722 * colB[2];
    const gExp = Math.max(0.1, gamma);
    if (lumA > lumB + 0.01) {
      t = Math.pow(t, gExp);
    } else if (lumB > lumA + 0.01) {
      t = 1.0 - Math.pow(1.0 - t, gExp);
    }
  }

  return {
    toolA: palette[bestK].toolId,
    toolB: palette[secondK].toolId,
    t: t
  };
}

/**
 * Compute louver (shingle/eaves) displacement with 45-degree overhang shield
 *
 * @param {number} targetToolId - target tool from texture UV
 * @param {number} z - absolute Z height (mm)
 * @param {number} minZ - base Z (mm)
 * @param {number} thickness - layer thickness (mm, e.g. 0.2)
 * @param {Array<number>} toolIds - list of participating tool IDs
 * @param {number} convexAmp - maximum protrusion (mm, e.g. 0.35)
 * @param {number} concaveAmp - retraction for non-matching (mm, e.g. 0.0)
 * @param {number} profileMode - 0 = Flat, 1 = Louver 45°, 2 = Sinusoidal Weave (Halftone)
 * @param {number} blendWeight - 0.0..1.0 ratio (1.0 = 100% Tool 1, 0.0 = 100% Tool 2)
 * @param {number} shadingMode - 0 = Step (discrete), 1 = Gradient (continuous)
 * @param {object} [multiColorInfo] - optional { toolA, toolB, t } from computeMultiColorBlend
 * @param {object} [weaveOptions] - optional { x, y, cx, cy, pitch, amp, phaseOffset }
 * @returns {number} displacement (mm)
 */
export function computeLouverDisplacement(
  targetToolId,
  z,
  minZ = 0,
  thickness = 0.2,
  toolIds = [1, 2],
  convexAmp = 0.35,
  concaveAmp = 0.0,
  profileMode = 0,
  blendWeight = 1.0,
  shadingMode = 1,
  multiColorInfo = null,
  weaveOptions = null
) {
  const t = Math.max(0.01, thickness);
  const zRel = Math.max(0, z - minZ);
  const layerIdx = Math.floor(zRel / t);
  const activeTool = getInterleavedToolAtLayer(layerIdx, toolIds);

  // Determine continuous exposure ratio for activeTool in [0.0, 1.0]
  let exposure = 0.5;
  if (multiColorInfo) {
    const { toolA, toolB, t: tAffinity } = multiColorInfo;
    if (activeTool === toolA) {
      exposure = tAffinity;
    } else if (activeTool === toolB) {
      exposure = 1.0 - tAffinity;
    } else {
      exposure = 0.0;
    }
  } else if (toolIds.length >= 2) {
    const isTool0 = (activeTool === toolIds[0]);
    exposure = isTool0 ? blendWeight : (1.0 - blendWeight);
  } else {
    exposure = (activeTool === targetToolId) ? 1.0 : 0.0;
  }
  exposure = Math.max(0, Math.min(1, exposure));

  // Mode 0: Step (discrete 0 / 1)
  if (shadingMode === 0) {
    const isMatch = (activeTool === targetToolId);
    if ((profileMode !== 1 && profileMode !== 2 && profileMode !== 3 && profileMode !== 4 && profileMode !== 5) || !isMatch) {
      return isMatch ? convexAmp : -concaveAmp;
    }
    if ((profileMode === 2 || profileMode === 3 || profileMode === 4 || profileMode === 5) && weaveOptions) {
      const pitch = Math.max(0.2, weaveOptions.pitch ?? 1.5);
      const waveAmp = Math.max(0.0, weaveOptions.amp ?? 0.25);
      const px = weaveOptions.x ?? 0;
      const py = weaveOptions.y ?? 0;
      const nx = weaveOptions.nx ?? 0;
      const ny = weaveOptions.ny ?? 0;
      const absNx = Math.abs(nx);
      const absNy = Math.abs(ny);
      let sHoriz;
      if (absNx + absNy > 1e-4) {
        // Tangent perpendicular to horizontal surface normal in XY
        const len = Math.hypot(nx, ny);
        sHoriz = (-ny * px + nx * py) / len;
      } else {
        sHoriz = px * 0.7071 - py * 0.7071;
      }
      const k = (2.0 * Math.PI) / pitch;
      const toolCount = Math.max(1, toolIds?.length || 2);
      const colIdx = Math.abs(layerIdx) % toolCount;
      const cycle = Math.floor(Math.abs(layerIdx) / toolCount);
      const layerPhase = (colIdx * (2.0 * Math.PI / toolCount)) + (cycle % 2) * Math.PI;
      const phi = k * sHoriz + layerPhase;
      const u = ((phi / (2.0 * Math.PI)) % 1.0 + 1.0) % 1.0;
      let W;
      if (profileMode === 5) {
        W = 0.5 + 0.5 * Math.sin(phi);
        return isMatch ? (-concaveAmp + (convexAmp + concaveAmp) * W) : -concaveAmp;
      } else if (profileMode === 4) {
        // 🧱 Block Pulse (Trapezoidal Rectangular Wave)
        const edge = 0.05;
        if (u < edge) W = -1.0 + 2.0 * (u / edge);
        else if (u < 0.5 - edge) W = 1.0;
        else if (u < 0.5 + edge) W = 1.0 - 2.0 * ((u - (0.5 - edge)) / (2.0 * edge));
        else if (u < 1.0 - edge) W = -1.0;
        else W = -1.0 + 2.0 * ((u - (1.0 - edge)) / edge);
      } else if (profileMode === 3) {
        W = 1.0 - 4.0 * Math.abs(u - 0.5);
      } else {
        W = Math.sin(phi);
      }
      return isMatch ? (convexAmp + waveAmp * W) : -concaveAmp;
    }
    const zFrac = Math.max(0, Math.min(1, (zRel - layerIdx * t) / t));
    const slope = Math.min(convexAmp, t);
    const base = Math.max(0, convexAmp - slope);
    return base + zFrac * slope;
  }

  // ProfileMode 2 (Sinusoidal), Mode 3 (Zigzag), Mode 4 (Block Pulse), Mode 5 (Halftone Weave)
  if (profileMode === 2 || profileMode === 3 || profileMode === 4 || profileMode === 5) {
    const pitch = Math.max(0.2, weaveOptions?.pitch ?? 1.6);
    const waveAmp = Math.max(0.0, weaveOptions?.amp ?? 0.60);
    const px = weaveOptions?.x ?? 0;
    const py = weaveOptions?.y ?? 0;
    const nx = weaveOptions?.nx ?? 0;
    const ny = weaveOptions?.ny ?? 0;
    const absNx = Math.abs(nx);
    const absNy = Math.abs(ny);
    let sHoriz;
    if (absNx + absNy > 1e-4) {
      const len = Math.hypot(nx, ny);
      sHoriz = (-ny * px + nx * py) / len;
    } else {
      sHoriz = px * 0.7071 - py * 0.7071;
    }

    const k = (2.0 * Math.PI) / pitch;
    const toolCount = Math.max(1, toolIds?.length || 2);
    const colIdx = Math.abs(layerIdx) % toolCount;
    const cycle = Math.floor(Math.abs(layerIdx) / toolCount);
    const layerPhase = (colIdx * (2.0 * Math.PI / toolCount)) + (cycle % 2) * Math.PI;
    const phi = k * sHoriz + layerPhase;
    const u = ((phi / (2.0 * Math.PI)) % 1.0 + 1.0) % 1.0;

    let W;
    if (profileMode === 5) {
      // 🎭 ハーフトーン編み (Halftone Weave): 露出度 exposure に応じて高さと幅を同時変調
      if (exposure <= 0.001) return -concaveAmp;
      const s = Math.sin(phi);
      const thresh = 1.0 - 2.0 * Math.min(1.0, exposure);
      let W = 0.0;
      if (s > thresh) {
        const norm = (s - thresh) / (1.0 - thresh + 1e-5);
        W = exposure * Math.pow(norm, 1.2);
      }
      const stroke = Math.max(0.01, (convexAmp + concaveAmp) > 0 ? (convexAmp + concaveAmp) : waveAmp);
      return -concaveAmp + stroke * W;
    } else if (profileMode === 4) {
      // 🧱 Block Pulse (Trapezoidal Rectangular Wave)
      const edge = 0.05;
      if (u < edge) W = -1.0 + 2.0 * (u / edge);
      else if (u < 0.5 - edge) W = 1.0;
      else if (u < 0.5 + edge) W = 1.0 - 2.0 * ((u - (0.5 - edge)) / (2.0 * edge));
      else if (u < 1.0 - edge) W = -1.0;
      else W = -1.0 + 2.0 * ((u - (1.0 - edge)) / edge);
    } else if (profileMode === 3) {
      // Triangle wave (Zigzag) normalized in [-1, 1]
      W = 1.0 - 4.0 * Math.abs(u - 0.5);
    } else {
      // Sinusoidal wave
      W = Math.sin(phi);
    }

    const dcOffset = -concaveAmp + (convexAmp + concaveAmp) * exposure;
    // Keep healthy weave modulation across all exposure levels (never drop to 0)
    // so both alternating layers continuously weave together without creating vertical cliff-drops.
    const modFactor = 0.5 + 0.5 * (2.0 * Math.min(exposure, 1.0 - exposure));
    return dcOffset + waveAmp * W * modFactor;
  }

  // Mode 1: Gradient for Profile 0 (Flat Step) and Profile 1 (45° Louver)
  const disp = -concaveAmp + (convexAmp + concaveAmp) * exposure;

  if (profileMode === 0) {
    return disp;
  }

  // ProfileMode 1: 45° Louver (eaves shield with scaled protrusion)
  const effAmp = Math.max(0, disp);
  const zFrac = Math.max(0, Math.min(1, (zRel - layerIdx * t) / t));
  const slope = Math.min(effAmp, t);
  const base = Math.max(0, effAmp - slope);
  return base + zFrac * slope;
}

/**
 * Compute Co-extrusion / Multi-color Filament blend from surface normal azimuth (XY plane)
 * and optional Z-axis twist.
 *
 * Maps the horizontal normal direction atan2(ny, nx) evenly across all N tools in `toolIds`
 * (e.g. 2 tools = 180° apart, 3 tools = 120° apart, N tools = 360°/N apart) with adjustable
 * transition sharpness and Z-twist.
 *
 * @param {number} nx - surface normal X
 * @param {number} ny - surface normal Y
 * @param {number} zRel - height above model base in mm (>= 0)
 * @param {Array<number>} toolIds - active palette tool IDs
 * @param {object} [options]
 * @param {number} [options.angleDeg=0] - azimuth offset in degrees (0..360)
 * @param {number} [options.sharpness=0.3] - boundary sharpness (0 = smooth, 1 = crisp step)
 * @param {number} [options.twistDegPerMm=0] - Z-axis rotation rate in deg/mm
 * @param {boolean} [options.invert=false] - reverse tool order around the azimuth
 * @param {number} [options.shadingMode=1] - 0 = discrete step, 1 = continuous gradient
 * @returns {{ targetTool: number, blendWeight: number, multiColorInfo: { toolA: number, toolB: number, t: number } }}
 */
export function computeFilamentBlend(nx, ny, zRel = 0, toolIds = [1, 2], options = {}) {
  const n = (toolIds && toolIds.length > 0) ? toolIds.length : 1;
  if (n === 1) {
    const t0 = (toolIds && toolIds.length > 0) ? toolIds[0] : 1;
    return {
      targetTool: t0,
      blendWeight: 1.0,
      multiColorInfo: { toolA: t0, toolB: t0, t: 1.0 }
    };
  }

  const angleDeg = options.angleDeg ?? 0;
  const sharpness = Math.max(0, Math.min(1, options.sharpness ?? 0.3));
  const twistDegPerMm = options.twistDegPerMm ?? 0;
  const invert = !!options.invert;
  const shadingMode = options.shadingMode ?? 1;

  const hlen = Math.hypot(nx, ny);
  const theta = (hlen > 1e-5) ? Math.atan2(ny, nx) : 0.0;
  const offsetRad = (angleDeg + Math.max(0, zRel) * twistDegPerMm) * (Math.PI / 180.0);

  const TWO_PI = Math.PI * 2.0;
  let phi = (theta - offsetRad) % TWO_PI;
  if (phi < 0) phi += TWO_PI;

  const u = phi / TWO_PI; // [0, 1)
  const s = u * n;        // [0, n)
  let idxA = Math.floor(s) % n;
  let idxB = (idxA + 1) % n;
  const frac = s - Math.floor(s); // [0, 1)

  // Symmetric transition curve centered at frac = 0.5
  const band = Math.max(0.001, 1.0 - sharpness * 0.96);
  const x = Math.max(0.0, Math.min(1.0, (frac - 0.5) / band + 0.5));
  const blendB = x * x * (3.0 - 2.0 * x);
  let tA = 1.0 - blendB;

  if (shadingMode === 0) {
    tA = (tA >= 0.5) ? 1.0 : 0.0;
  }

  if (invert) {
    idxA = (n - 1) - idxA;
    idxB = (n - 1) - idxB;
  }

  const toolA = toolIds[idxA];
  const toolB = toolIds[idxB];
  const targetTool = (tA >= 0.5) ? toolA : toolB;
  const blendWeight = (idxA === 0) ? tA : ((idxB === 0) ? (1.0 - tA) : 0.0);

  return {
    targetTool,
    blendWeight,
    multiColorInfo: { toolA, toolB, t: tA }
  };
}

/**
 * Generate slicing layer table for display
 */
export function generateInterleavedTable(minZ, maxZ, thickness, toolIds, palette) {
  const t = Math.max(0.01, thickness);
  const totalLayers = Math.max(1, Math.ceil((maxZ - minZ) / t));
  const table = [];

  for (let i = 0; i < Math.min(totalLayers, 100); i++) {
    const activeTool = getInterleavedToolAtLayer(i, toolIds);
    const palItem = palette.find(p => p.toolId === activeTool);
    table.push({
      layerIndex: i + 1,
      heightMm: Math.round((minZ + (i + 1) * t) * 100) / 100,
      toolId: activeTool,
      hex: palItem ? palItem.hex : '#ffffff'
    });
  }
  return { table, totalLayers };
}
