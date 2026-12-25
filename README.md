# BumpMesh_Color

[![Latest Release](https://img.shields.io/badge/version-v2.4.0-blue.svg?style=flat-square)](CHANGELOG.md)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-green.svg?style=flat-square)](LICENSE)

> 🚀 **Live Web App:** [**https://mithril-3d.github.io/BumpMesh_Color/**](https://mithril-3d.github.io/BumpMesh_Color/)  
> *(No installation required — runs 100% locally in your browser)*  
> 📜 *See [CHANGELOG.md](./CHANGELOG.md) for full version history.*

**Author:** [@Mithril_MEX](https://x.com/Mithril_MEX)  
**Web App:** https://mithril-3d.github.io/BumpMesh_Color/  
**GitHub:** https://github.com/Mithril-3d/BumpMesh_Color  
**Forked from:** [BumpMesh (stlTexturizer)](https://github.com/CNCKitchen/stlTexturizer) by Stefan Hermann ([CNC Kitchen](https://bumpmesh.com))  

> [!IMPORTANT]
> **Disclaimer & Support Notice:**  
> **BumpMesh_Color** is an independent community fork and feature extension created by [@Mithril_MEX](https://x.com/Mithril_MEX).  
> **CNC Kitchen (Stefan Hermann) is NOT affiliated with, does NOT maintain, and does NOT provide support for this modified fork.**  
> Please do NOT contact CNC Kitchen regarding any bugs, print issues, or feature requests related to BumpMesh_Color. All issues, feedback, and inquiries should be directed to [@Mithril_MEX](https://x.com/Mithril_MEX) or submitted via [GitHub Issues](https://github.com/Mithril-3d/BumpMesh_Color/issues).

---

A browser-based tool for applying surface displacement textures and **multi-color / multi-tool 3D printing assignments** to meshes — running entirely client-side with no installation required.

Load an STL, OBJ, 3MF, or STEP file, choose a color or displacement texture, tune procedural parameters, slice into alternating tool layers, and export a slicer-ready multi-color 3MF compatible with **PrusaSlicer, OrcaSlicer, and Bambu Studio**.

![BumpMesh_Color Overview](docs/images/overview_hero.png)

---

## 🌟 Key Features Added in BumpMesh_Color

### 1. 🎨 Color Quantization & Multi-Tool Mapping
- **Automatic Dominant Color Extraction**: Uses K-means color quantization on texture images to extract representative palettes (2 to 8 extruders/tools).
- **Tool Assignment**: Flexibly assign each quantized color to specific physical extruders/tools (Tool 1 to Tool 8).
- **Untextured Area Tool**: Dedicate a specific extruder/tool for bottom surfaces, untextured sides, or masked areas.
- **3D Color Preview**: Real-time GPU viewport rendering of the quantized tool assignments across model surfaces.

### 2. 🔄 Interleaved Layer Slicing & Weave Deposition
- **Layer-by-Layer Tool Alternation**: Slices texture depth into alternating layers based on slicer layer height (0.08 mm – 1.00 mm).
- **Convex & Concave Displacement**:
  - Layers matching the target color extrude outward (Convex offset).
  - Layers of other colors recess inward (Concave offset).

#### 📐 Profile Modes & Weave Additions
In addition to conventional step offsets, BumpMesh_Color features procedural **Profile Modes** that define the cross-sectional geometry between alternating tool layers, including **newly added Weave modes**:

![Profile Modes and Weave Additions](docs/images/profile_weave_modes_en.svg)

- **Flat Step (Standard / Recommended)**: Crisp, perpendicular step edges between color bands for maximum graphic clarity.
- **45° Louver Overhang (Experimental)**: Angled overhangs that shield non-target layers from direct top-down view.
- **Sinusoidal Weave (Sinusoidal Wave Addition)**: Smooth, undulating harmonic wave profile creating fabric-like knitwear textures and soft color halftones.
- **Triangle Weave (Triangle Wave Addition)**: Sharp, diamond-faceted zig-zag relief with crisp geometric highlights.
- **Rectangular Block Weave (Checkerboard Blocks Addition)**: Interlocking alternating block structure for bold geometric patterns.
- **Universal Arbitrary Mesh Weave Engine**: Automatically extracts horizontal contour cross-sections for any 3D model (cylinders, organic sculptures, custom STLs) and synthesizes single-perimeter hollow bands (100% outer perimeter, 0% infill, 0 top/bottom layers) with zero sampling aliasing.

#### 💡 Dual Shading Sources (Texture Image vs. Geometric Curvature)
You can drive layer thickness modulation using either 2D texture graphics or the 3D model's own organic relief:

![Mesh Curvature Shading on Suzanne](docs/images/curvature_shading_suzanne.png)
*Curvature-based geometric shading demonstrated on Suzanne (Blender Monkey): High-convexity ridges (brows, nose, ears) and deep crevices automatically modulate extrusion thickness without requiring any 2D texture map.*

<table width="100%">
  <thead>
    <tr>
      <th width="50%" align="center">Standard Monolithic Slicing (Single Tool)</th>
      <th width="50%" align="center">Interleaved Geometric Curvature Slicing (Dual Tools)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><img src="docs/images/suzanne_sliced_standard.png" alt="Standard Sliced Suzanne" width="100%"></td>
      <td align="center"><img src="docs/images/suzanne_sliced_curvature_interleaved.png" alt="Interleaved Curvature Sliced Suzanne" width="100%"></td>
    </tr>
  </tbody>
</table>

*Slicer comparison: Left shows standard single-color slicing with uniform layer beads. Right demonstrates BumpMesh_Color curvature-driven interleaved slicing—ridges (brows, nose, ears) and deep valleys are automatically extruded and recessed as alternating white/black tool layers to form vivid physical self-shading.*


- **Texture Image**: Derives layer extrusion depth from 2D pixel colors or procedural graphics.
- **Surface Curvature (Geometric Curvature Shading)**: Computes local mean curvature directly from the 3D triangle mesh. Convex peaks (highlights) extrude while concave valleys (shadows) recess, turning 3D sculptures into tangible self-shading multi-color reliefs without any texture image.



#### 🎛️ Tonal Shading, Gamma & Base Displacement
- **Tonal Shading Options**: Choose between **Sharp** (binary solid color levels) and **Gradient** (continuous ITU-R BT.709 full-range luminance modulation without shadow clipping).
- **Tonal Gamma Control (`0.40`–`2.20`)**: Real-time slider to calibrate midtone contrast and shadow depth.
- **Base Mesh Displacement Bypass Option**: Optional checkbox to preserve underlying macro displacement (`amplitude`) while simultaneously modulating micro interleaved steps.
- **2D Modulation Map Inspector Modal**: Examine the exact grayscale modulation weight map in a full-screen inspector with live RGB and blend weight probes.

![BumpMesh_Color Interleaved Slicing Preview](docs/images/interleaved_app_screen.png)
*Fig. 1: Interleaved Layers configuration panel with Blue Porcelain gradient, Extruder Count, palette mapping, base displacement toggle, and real-time 3D preview.*

![BumpMesh_Color Interleaved Modulation Map Preview Modal](docs/images/interleaved_modulation_modal.png)
*Fig. 2: 2D Interleaved Modulation Map Inspector modal with Blue Porcelain luminance modulation map, live gamma tuning, and pixel inspection.*

| Actual Printed Result (White & Black Filament) | Sliced Preview (Infill 0%, Perimeters 2) |
| :---: | :---: |
| ![Actual Printed Result](docs/images/interleaved_print_sample.jpg) | ![Sliced Preview (Perimeters 2)](docs/images/interleaved_slicer_perimeter2.png) |

| Slicer Result (Infill 0%, Top 0, Perimeters 1) | Alternating Layer Detail (Close-up) |
| :---: | :---: |
| ![Slicer Sliced Result](docs/images/interleaved_slicer_sliced.jpg) | ![Interleaved Detail](docs/images/interleaved_slicer_detail.jpg) |

> [!TIP]
> **Recommended Slicer Print Settings for Interleaved Layers (振り重ね):**  
> - **Infill:** 0%  
> - **Top solid layers:** 0  
> - **Perimeters (Walls):** 1 or 2 *(depending on wall thickness; 2 perimeters works great for hollow cylinders and cups)*  
> - **Ensure vertical shell thickness:** Disabled (Off)
>
> 📖 **Deep Dive Article:** For a detailed breakdown of the background, theory, and printing mechanics behind the "振り重ね" (Interleaved Layer) technique, see the author's article:  
> [振り重ねプリント手法の解説 (note.com)](https://note.com/mithril_mex/n/nf6866893448c)

### 3. 📦 Seamless Multi-Tool 3MF Export
- **Full Slicer Compatibility**: Generates standard 3MF archives with multi-part objects directly recognized by **PrusaSlicer**, **OrcaSlicer**, and **Bambu Studio** without configuration hassles.
- **Rotation & Orientation Preservation**: User-rotated model orientations and Z-grounding are 100% preserved in the exported 3MF.
- **High-Performance Pipeline**: Zero-allocation typed-array spatial hashing and asynchronous chunking ensure export never freezes the browser.
- **Safari & macOS Ready**: Automatic MIME sanitization prevents download corruption across WebKit browsers.
- **Embedded PNG Thumbnails**: Embeds high-resolution, centered thumbnails for seamless display in Windows File Explorer and slicer plate previews.

### 4. 📐 Interactive Real-Time Model Scaling
- **Live Percent Scaling**: Resize X / Y / Z with instantaneous viewport rendering and bounding box millimeter updates.
- **Uniform Aspect Ratio Lock (🔒)**: Lock proportions or unlock for anisotropic scaling.
- **1-Click Reset & Fit**: One-click 100% restore and camera frame fitting (⛶).

### 5. 🎨 Curated Multi-Color Presets & Extended Color Persistence
- **12 Curated Multi-Color Patterns**: Added dedicated color texture patterns (Porcelain, Ichimatsu, Tartan, Stained Glass, Japanese Geometric patterns, etc.) designed specifically for multi-color 3D printing.
- **Color Settings Persistence**: Extended project files (`.bumpmesh`) and browser auto-save to retain color palettes, extruder counts, and physical tool mappings across sessions and texture replacements.

---

## 🛠️ Core BumpMesh Features (Inherited from Upstream)

BumpMesh_Color builds upon the rock-solid foundation of Stefan Hermann's [BumpMesh](https://github.com/CNCKitchen/stlTexturizer):

- **Texture Gallery & Rich Procedural Presets**:
  - Over 113 upstream displacement textures across 8 categories: `Geometric`, `Patterns`, `Organic`, `Fabric`, `Natural`, `Grip`, `Molded` (8 mold grains), and `Tires` (5 tire treads). Combined with BumpMesh_Color's 12 multi-color presets, a total of 125 presets are available.
  - Interactive gallery with category filtering, instant search, star pinning (★ favorites), 360° turntable review mode, and local custom texture management (IndexedDB).
- **Projection Modes**: Triplanar (default normal blending), Cubic (Box), Cylindrical, Spherical, Planar (XY, XZ, YZ).
- **UV Transform & Adjustments**: Logarithmic Scale U/V, Offset U/V, Rotation, and Seam Blending.
- **Masking Tools**:
  - Angle-based masking (suppress texture on top/bottom flat faces).
  - Interactive face painting (brush tool and dihedral angle bucket fill).
  - Smooth transition curves (linear, S-curve, ease-in).
- **Project Archives & Auto-Save (.bumpmesh)**:
  - Portable `.bumpmesh` ZIP project archives containing settings, model, and custom texture maps.
  - Instant toggle between **Session** (`sessionStorage`) and **Persistent** (`localStorage`) browser auto-save.
- **Comprehensive 16-Language Localization**:
  - Fully localized UI framework across 16 languages (English, Japanese, German, French, Spanish, Italian, Portuguese, Chinese, Korean, Russian, Ukrainian, Polish, Danish, Turkish, Finnish, Dutch) with instant language switching. BumpMesh_Color provides 100% translation synchronization for all new multi-color features.
- **File Format Support**:
  - Input: `.stl`, `.obj`, `.3mf`, `.step` / `.stp` (via client-side B-rep tessellation).
  - Output: Binary `.stl`, Standard single-color `.3mf`, and BumpMesh_Color's Multi-Tool `.3mf`.
- **Privacy First**: 100% client-side WebAssembly and WebGL execution. No 3D files or textures are ever uploaded to any server.

---

## 🚀 Getting Started

### Slicer Workflow (Multi-Color Printing)

1. Open **BumpMesh_Color** in your browser.
2. Drag and drop your 3D model (`.stl`, `.obj`, `.step`, or `.3mf`).
3. Select a color texture preset from the sidebar (or upload your own image).
4. Under **Color & Multi-Tool**, configure:
   - **Extruder Count**: Set the number of colors/tools to extract.
   - **Tool Assignments**: Assign Tool 1..N to your printer's toolheads or AMS/MMU slots.
   - **Mode**: Choose between *Color Quantization* or *Interleaved Layers*.
5. Click **🎨 Export Multi-Tool 3MF**.
6. Drag the downloaded `.3mf` file directly into **PrusaSlicer**, **OrcaSlicer**, or **Bambu Studio**. Select **"Load as a single object with multiple parts"** when prompted.
7. Slice and print!

---

## 💻 Running Locally

The easiest way to use BumpMesh_Color is via the **[Live Web App](https://mithril-3d.github.io/BumpMesh_Color/)** (100% client-side, no data uploaded).

If you prefer to run it locally, modern browsers require a local static HTTP server for ES modules and local texture access:

```bash
# 1. Clone the repository
git clone https://github.com/Mithril-3d/BumpMesh_Color.git
cd BumpMesh_Color

# 2. Start the local server
python -m http.server 8080
```

Then open `http://localhost:8080` in your browser. All processing still runs 100% locally and offline on your computer.

---

## 🌟 What's New in Recent Updates

- **v2.2.0 (Feature Release - 2026-12-05)**:
  - **Sublayer Staircase Option for Interleaved Layering (`sublayerSlicing.js`, `main.js`, `index.html`, `i18n/`)**:
    - Separates **modeling pitch** (e.g. `0.20 mm`) from **color sublayer pitch** (`modeling pitch / color count`, e.g. `0.10 mm` for 2 colors) so every modeling step shares the exact same base XY contour across its stacked color sublayers. Eliminates zebra striping on gentle slopes and curved surfaces while preserving full XY displacement ("振り重ね").
    - Uses a fast single-pass 2D contour slicer + hole-aware Earcut capping (`THREE.ShapeUtils.triangulateShape`) with adaptive contour simplification and 0.5 µm slab separation to guarantee 0 non-manifold edges on arbitrary high-poly STLs (holes, multiple islands, busts).
    - Adds an independent **Surface-Exposed Tool (Top)** selector (decoupled from palette shading order), automatic **Slicer Layer Height** calculation, a **≤ 0.04 mm printer-limit warning** with recommended minimum modeling pitch, and full localization across all 14 supported languages.

- **v2.1.1 (Patch Release - 2026-11-29)**:
  - **Automatic Inverted-Winding Mesh Repair (`stlLoader.js`)**: Automatically detects inside-out STL/3MF meshes via signed volume on import and flips triangle winding outward (~16 ms check on 1M-tri meshes, zero overhead on normal meshes), preventing thin-wall self-intersection during interleaved displacement. Also added PrusaSlicer `NegativeVolume` filtering.

- **v2.1.0 (Feature Release - 2026-11-28)**:
  - **Multi-color Filament Mode (Co-extrusion / Surface Normal Shading)**:
    - Added a third Shading Source in Interleaved Layer mode that assigns palette colors evenly across 360° based on each surface's horizontal normal direction (`atan2(ny, nx)`), reproducing dual-color / tri-color co-extrusion filament effects on arbitrarily complex 3D meshes without requiring any 2D texture map.
    - Includes **Azimuth Angle** (5° slider + direct numeric input), **Boundary Sharpness**, and **Z Twist** (`°/mm`) controls with real-time WebGL preview and watertight multi-tool 3MF export.
  - **Interactive Filament Color Picker & Clear Texture Tile**:
    - Click any palette color swatch to freely pick custom filament colors; added a top-left **Clear Texture** tile in the Displacement Map grid while keeping procedural color modes (Multi-color Filament & Mesh Curvature) fully previewable and exportable without a texture.
  - **3MF Non-Printable Volume Filtering & UI Polish**:
    - Excluded slicer helper volumes (negative volumes, modifiers, support blockers) when importing PrusaSlicer / Bambu Studio 3MF files, suppressed stray texture bump artifacts in non-texture interleaved modes, unified sidebar typography & monochrome SVG icons, and moved Color & Multi-Tool right below Displacement Map.

- **v2.4.0 (Minor Release - 2026-12-25)**:
  - **Faster 3MF Loading & Web Worker 3MF Export (`stlLoader.js`, `exporter.js`, `export3mfWorker.js`)**: Direct text-scan parser for 3MF `<vertex>`/`<triangle>` blocks (bypassing heavy `DOMParser` node trees), dedicated Web Worker for 3MF welding/XML/ZIP packaging with zero-copy `Transferable` return, streaming facet JSON generation, and uncompressed (`level: 0`) PNG thumbnail storage.
  - **Viewport Quick Toolbar & Streamlined Export UX (`index.html`, `style.css`, `main.js`)**: Added top-right floating icon toolbar for Rotate (`±90°` popover + gizmo), mouse-friendly Scale (`50%–200%` presets, sliders, `±5%` steppers, wheel scrub), Place on Face, and Fit Camera; consolidated export footer into 2 buttons (`1-Tool Export (STL/3MF)` + `Export Multi-Tool 3MF`); shortened export filenames with mode-aware tags (`_filament_2T.3mf`, `_curvature_2T.3mf`); added sidebar quick-jump bar, collapsed state persistence, inline footer resolution bar, and mobile-friendly mask paint floating toolbar.
  - **Comprehensive Bug Fixes**: Fixed single-color 3MF missing `</Relationships>` tag, end-to-end Curvature shading (WebGL preview, subdivided export interpolation, BFS queue, weave exposure), real-time halftone wave pitch/amplitude preview updates, STEP timeout hang, RGBA vertex-color OBJ/DAE crash, exclusion plane-normal check, and more (see [CHANGELOG.md](./CHANGELOG.md)).

- **v2.0.4 (Patch Release - 2026-11-22)**:
  - **Multi-Island & Concave Contour Support in Halftone Weave (`weaveTubeGenerator.js`)**:
    - Upgraded `generateWeaveRubberBandTube()` from single-ray polar sampling to closed contour-loop stitching + 2D Ear-Clipping bottom/top capping, allowing complex shapes with **multiple islands** (e.g. cat ears, animal legs) and **concave contours** (e.g. C-shaped coiled koi) to print cleanly without bridging ears or filling cavities with solid discs.
  - **Drag-and-Drop Palette Reordering & Tool-Number Layer Order (`main.js`, `style.css`)**:
    - Added drag-and-drop reordering handles (`⋮⋮`) to Color & Multi-Tool palette rows and aligned interleaved layer rotation (`toolIds`) with ascending physical tool numbers (`Tool 1 -> Tool 2 -> Tool 3`), ensuring Layer 1 always uses Tool 1 consistently across different models on the same build plate.

- **v2.0.3 (Patch Release - 2026-11-21)**:
  - **Zip Bundle Texture & Custom Map Swatch Re-Selection Fix (`main.js`, `zipModelLoader.js`)**:
    - Fixed a `TypeError` on the deprecated `#active-map-name` element inside `_activateCustomMap()` that prevented clicking the custom map thumbnail (`#custom-map-swatch`) from switching back to a `.zip` model's bundled texture (or uploaded custom texture) after selecting a preset.
    - Unified `_activateCustomMap()` with `_useCustomMap(_lastCustomMap, false)` so re-selecting the custom swatch properly updates the layer strip (`#layer-strip`), clears active preset highlights, recalculates color quantization, refreshes the 3D preview, and records Undo state.
    - Stored the extracted texture `File` object (rather than the parent `.zip` archive) in the local texture library (`rememberUpload`), allowing `.zip`-bundled textures to be re-selected from the Texture Gallery's *Your textures* section as well.

- **v2.0.2 (Patch Release - 2026-11-21)**:
  - **4.3x Faster Startup & WebGL Shader Compilation (`SINGLE_LAYER` / `USE_COLOR` / `USE_INTERLEAVED` / `USE_DISP`)**:
    - Split `previewMaterial.js` into lightweight `ShaderMaterial.defines` variants so ANGLE Direct3D 11 compiles only the active feature path instead of unrolling 4-layer color/weave loops at startup, cutting initial texture compilation freeze from `5.63 s` down to `1.30 s`.
  - **Full-Resolution Built-in Presets (4096px Cap) + 0ms Instant Thumbnail Preview**:
    - Raised `loadFullPreset()` resolution cap from `512 px` to `4096 px` (`CUSTOM_SIZE`) so high-resolution built-in presets (e.g. `2513×1000`, `1024×1024`) apply and export at native 1:1 fidelity.
    - Added instant 0ms thumbnail preview on preset click, background prefetching of the 12 panel favourites, `IntersectionObserver` lazy loading for the gallery panel, and unified ES module query strings to eliminate duplicate network fetches.

- **v2.0.1 (Patch Release - 2026-11-21)**:
  - **Cycle-Staggered Weave Phase Across All Tool Counts (2–8 Colors)**:
    - Unified the circumferential wave phase (`layerPhase = (colIdx * 2π / L) + (cycle % 2) * π`) across all tool counts (`L = 2..8`) and all weave profiles (Halftone Weave, Sinusoidal, Triangle, Rectangular Block, Modulated Step), eliminating vertical column alignment in 2-color and even-tool-count halftone weaves so every tool alternates in a true staggered knit pattern.
  - **Texture Loading & WebGL Shader Compilation Acceleration**:
    - Deferred gallery tile creation (`textureGallery.js`) until the gallery panel is opened, eliminating 133 concurrent detached thumbnail HTTP requests on startup.
    - Split vertex-only and fragment-only multi-layer color GLSL functions (`previewMaterial.js`) and deduplicated `compositeRawColor` evaluations to speed up ANGLE D3D11 shader compilation.
    - Optimized `quantizeImageGamut` cluster weighting using the 3D voxel histogram (`< 0.1 ms`), made full-image pixel quantization on-demand, and compressed oversized built-in JPEG presets.

- **v2.0.0 (Major Release - 2026-11-21)**:
  - **Multi-Texture Layer System (Up to 4 Layers) & Interactive Stamp Placement**:
    - Compose up to 4 independent displacement/color texture layers, each with its own projection mode, scale, rotation, amplitude, adaptive subdivision paint mask (`PaintTree`), blend mode (Cover / Add), and visibility toggle.
    - Added **Stamp Placement Mode** with dedicated **Surface Normal Projection (`MODE_SURFACE_NORMAL`)** and GPU-style depth occlusion (`buildStampDepth`) so decals can be clicked, dragged, and wheel-scaled directly on curved surfaces without bleeding through the back of the mesh.
    - Full `.bumpmesh` project archive round-trip and unified Undo/Redo snapshot history across all layers.
  - **Unified Multi-Layer Color Quantization & Interleaved Slicing**:
    - Proportional sampling across all visible layers extracts a unified global palette for both **Area Priority (k-means++)** and **Gamut Basis (Gradation)** modes.
    - Multi-layer interleaved 3MF export samples the active unmasked layer at each surface point and blends against the shared palette.
  - **3+ Color Clamped Segment-Projection Blending & Continuous Gamma**:
    - Replaced distance-ratio stretching in 3+ color interleaved/halftone weave blending with clamped orthogonal segment projection (`colA -> colB`) and brightness-consistent continuous gamma, eliminating midpoint color inversion and secondary color leakage in both 3D WebGL preview and 3MF export.

- **v1.7.2 (Patch Release - 2026-10-31)**:
  - **Native Mesh UV Scale Slider & Export Synchronization**:
    - Enabled real-time `Size U / Size V` scaling and aspect ratio correction for models with built-in UV maps (`.obj`, `.3mf`, `.zip`), synchronized across 3D preview and 3MF/STL export.

- **v1.7.1 (Patch Release - 2026-10-26)**:
  - **100% Watertight Manifold Shelf Generation & Zero Open Edges**:
    - Mathematically exact geometric outward normal calculation for sliced boundary edges, ensuring shelf polygons are never skipped on low horizontal-normal slopes.
    - Strict triangle winding inversion for downward shelves (`shelfNz < 0`), completely eliminating inverted faces and open-edge defects in PrusaSlicer and Bambu Studio.
  - **Gamut Basis Auto-Switch & Export Sub-Mode Preservation**:
    - Selecting `Gamut Basis (Gradation)` automatically activates Interleaved Layer mode and strictly preserves multi-tool gradient slicing during export without accidental reverts to flat quantization.
  - **Enhanced Zipped 3D Model Archive Import (.zip)**:
    - Smart model ranking preferring clean static meshes (`NoMorphs`) and primary character body textures (`cr_`, `body`, `diffuse`).
    - Added `.zip` to the dropzone hint text across all 14 languages.
  - **Spot Cow Model Preset**:
    - Configured git repository tracking for bundled test model assets (`models/spot.obj`, `models/spot_texture.png`) resolving preset 404 load errors.

- **v1.7.0 (Major Release - 2026-10-26)**:
  - **100% Watertight Manifold Slicing & Zero Open Edges**:
    - Eliminated duplicate cut-boundary edge registration across slice planes, resolving the root cause of overlapping shelf quads and non-manifold edges in slicers (PrusaSlicer, Bambu Studio).
    - Upgraded 3MF exporter face deduplication to directed cyclic matching, preventing accidental face dropping.
    - Achieved **0 open edges, 0 non-manifold edges, and 0 inverted edges** for flawless slicing.
  - **Direct Color 3D Model Zip Import (.zip)**:
    - Drag and drop or browse zipped 3D model packages containing OBJ, DAE, 3MF, or STL alongside PNG/JPG/WebP texture maps.
    - Automatic MTL parsing (`map_Kd`) and intelligent texture heuristics (`diffuse`, `_tex`, `_co`, `body`, etc.) to automatically bind the primary color map, activate `Mesh UV` mapping mode, and enable 3D color preview in one step.
    - Collada (`.dae`) meshes are automatically parsed and displayed via dynamic loader integration.
  - **Clean Off-Screen 3MF Thumbnail Generation**:
    - Moved 3MF preview thumbnail capture to an isolated GPU off-screen render target (`WebGLRenderTarget`).
    - The active viewport, main scene, camera, and materials are never hijacked, eliminating the brief flicker into flat vertex-color preview during export.
    - Guaranteed state preservation for active sub-modes (Interleaved Layers vs. Quantize).
  - **Flat Top Surface (Disable Top Texture) Toggle**:
    - Added a convenient toggle in the Color & Multi-Tool panel to suppress textures and relief on upward-facing horizontal surfaces, ensuring smooth, clean top infill printing on FDM printers.
    - Bidirectionally synchronized with the Masking section's `Top faces` angle slider.
  - **Gamut Basis Palette Extraction Mode**:
    - Introduced a Gamut Basis extraction option utilizing simplex orthogonal distance to prioritize shadow, highlight, and high-chroma corner colors. Small-area accent colors (eyes, markings) are preserved for vibrant multi-color gradient mixing.
  - **5° Snap Rotation Gizmo (PrusaSlicer Style)**:
    - Viewport rotation gizmo snaps to 5° increments when dragging inside the ring/protractor dial, and provides 0.1° fine precision when dragging outside.
  - **Full 14-Language Localization Synchronization**:
    - Synchronized all newly introduced UI labels and tooltips across all 14 supported languages with zero missing keys.
- **v1.6.0 (Major Release - 2026-10-18)**:
  - **Flat Amplitude Scale & Prominent Profile Mode Selection**:
    - Added independent amplitude scaling (0.00x - 2.00x) for tools configured in Flat (━) mode under Profile 5 (Halftone Weave).
    - Prevents flat-step tools (such as background white porcelain bodies) from over-protruding past oscillating weave beads, achieving beautifully balanced ceramic-like reliefs.
    - Upgraded **Cross-Section Profile (断面形状・遮蔽方式)** to a prominent featured card with dedicated highlighted borders for quick discovery and clean readability.
    - Fully integrated into WebGL real-time shaders, multi-material 3MF watertight slicing, and project state persistence.
  - **Full 14-Language Localization Synchronization**:
    - Synchronized all newly introduced features (Halftone Weave, Flat Amplitude Scale, Base Mesh Displacement) across all 14 supported languages (`da`, `de`, `en`, `es`, `fr`, `it`, `ja`, `ko`, `pl`, `pt`, `ru`, `tr`, `uk`, `zh`) with 0 missing keys.
  - **Preset Persistence Fix**:
    - Fixed an issue where enabling long-term storage could inadvertently show the default cube when cylinder preset was saved.
- **v1.5.22 (2026-10-09)**:
  - **Upstream Texture Catalog Synchronization (Molded & Tires Categories)**:
    - Integrated CNCKitchen upstream updates with **13 new high-quality procedural presets**:
      - **Molded (Mold Grains - 8 presets)**: `Brushed`, `Concrete` (MT-11120), `Fine Leather`, `Fine Stipple`, `Haircell`, `Hammered`, `Sand Matte` (MT-11010/20/30), `Spark Erosion` (VDI 3400).
      - **Tires (Tire Treads - 5 presets)**: `Loader Tire`, `Mud-Terrain Tire`, `Touring Tire`, `Tractor Tire`, `Truck Rib Tire`.

    - Total catalog expanded to **125 built-in presets** (12 multi-color + 113 grayscale/displacement).
    - Added category filters and localized names across all **16 languages**.

  ![Texture Gallery Tires & Molded](docs/images/gallery_tires_molded.png)
  *Upstream preset catalog synchronization: Tires and Molded categories integrated in v1.5.22.*

  - **Documentation & UI Asset Overhaul**:
    - Complete review and rewrite of feature documentation, synchronization of latest version tags, and fresh non-copyrighted original screenshots captured directly from the live engine.
- **v1.5.21 (2026-10-05)**:
  - **Preserve User Rotated Model Orientation in Interleaved 3MF Export**:
    - Fixed a bug where rotating a model in the viewport reverted to the original lying posture in slicers.
    - Slicing and sampling now strictly align with the user-defined build plate orientation and grounding.
- **v1.5.20 (2026-10-05)**:
  - **Safari 3MF Download Fix (WebKitBlobResource Error 1)**:
    - Sanitized 3MF MIME types from `+xml` to `application/octet-stream` so Safari reliably triggers binary file downloads instead of failing to navigate.
- **v1.5.19 (2026-10-05)**:
  - **Zero-Allocation TypedArray Spatial Grid (30–50x Faster 3MF Export)**:
    - Replaced GC-heavy string map lookups with contiguous typed arrays, eliminating the 78% progress freeze during surface curvature export.
- **v1.5.18 (2026-10-04)**:
  - **Base Mesh Displacement (Amplitude) Bypass Toggle**:
    - Added an optional toggle to combine macro surface displacement relief with micro interleaved layer alternating bands.
- **v1.5.17 (2026-10-04)**:
  - **3MF Thumbnail Centering & Clean Buffer Trim**:
    - Eliminated zero-padded trailing vertices in procedural weave generation to guarantee exact model bounding box centering.
    - Exported 3MF thumbnails in Windows File Explorer and slicers now render tightly centered at maximum frame resolution.
- **v1.5.15〜v1.5.16 (2026-10-04)**:
  - **Universal Arbitrary 3D Mesh Contour Weave Tube Engine**:
    - Extended the procedural "Rubber Band Weave Tube" engine from simple cylinders to **any arbitrary 3D geometry** (sculptures, custom STLs, organic forms).
    - Raycasts each layer's horizontal cross-section contour radius R(theta, z) mathematically, synthesizing watertight manifold rings at nozzle-diameter wall thickness (0.40 mm) and layer thickness (0.20 mm).
    - Guarantees 100% outer perimeter slicing with **zero infill and zero solid top/bottom layers**.
    - Fully eliminates aliasing, roughness, and mosaic noise artifacts by placing vertices precisely at wave transition angles.
- **v1.5.8〜v1.5.12 (2026-10-04)**:
  - **Weave Profile Modes (Sinusoidal, Triangle, Rectangular Block)**:
    - Introduced sinusoidal weaves, triangle waves, and checkerboard rectangular block profiles for fabric-like woven reliefs and interleaved multi-color halftone effects.
    - Configurable circumferential pitch (e.g. 1.6 mm) and convex/concave stroke amplitudes.
- **v1.5.13 (2026-10-04)**:
  - **Curvature-Based Geometric Shading & Scale Tracking**:
    - Optional shading source driven by the 3D model's own surface curvature (convex/concave relief) in addition to 2D texture images.
    - Synchronized 3D spatial hash grid dynamically adapts when scaling models (e.g. 200%) for seamless shading lookup.
- **v1.5.7 (2026-10-04)**:
  - **Extended Layer Thickness & Nozzle Support**:
    - Expanded layer thickness ceiling up to 1.0 mm to accommodate large-format nozzles up to 1.2 mm diameter.

---

## 📜 License & Credits

- **Original Project:** [BumpMesh (stlTexturizer)](https://github.com/CNCKitchen/stlTexturizer) by Stefan Hermann ([CNC Kitchen](https://bumpmesh.com)).
- **Fork Modifications:** [@Mithril_MEX](https://x.com/Mithril_MEX).
- **License:** Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).

---

# 日本語ドキュメント (Japanese)

[![最新安定版](https://img.shields.io/badge/バージョン-v2.4.0--最新安定版-blue.svg?style=flat-square)](CHANGELOG.md)
[![ライセンス: AGPL-3.0](https://img.shields.io/badge/ライセンス-AGPL--3.0-green.svg?style=flat-square)](LICENSE)

> 🚀 **ブラウザで今すぐ使う (Web App):** [**https://mithril-3d.github.io/BumpMesh_Color/**](https://mithril-3d.github.io/BumpMesh_Color/)  
> *(インストール不要・完全ローカル処理で安心)*  
> 📜 *詳細な更新履歴は [CHANGELOG.md](./CHANGELOG.md) をご覧ください。*

**作者:** [@Mithril_MEX](https://x.com/Mithril_MEX)  
**公開URL (Web App):** https://mithril-3d.github.io/BumpMesh_Color/  
**GitHub:** https://github.com/Mithril-3d/BumpMesh_Color  
**元プロジェクト:** Stefan Hermann 氏 ([CNC Kitchen](https://bumpmesh.com)) による [BumpMesh (stlTexturizer)](https://github.com/CNCKitchen/stlTexturizer)  

> [!IMPORTANT]
> **免責事項・サポートについて:**  
> **BumpMesh_Color** は、[@Mithril_MEX](https://x.com/Mithril_MEX) が開発した非公式の拡張フォークプロジェクトです。  
> **元作者の CNC Kitchen (Stefan Hermann 氏) は、本フォークの開発・保守・サポートには一切関与していません。**  
> 不具合の報告、質問、機能要望などを CNC Kitchen 側へ問い合わせることは絶対に避けてください。すべての問い合わせやフィードバックは、[@Mithril_MEX](https://x.com/Mithril_MEX) または本リポジトリの [GitHub Issues](https://github.com/Mithril-3d/BumpMesh_Color/issues) までお願いいたします。

---

**BumpMesh_Color** は、3Dメッシュの表面にテクスチャ画像を貼り付けて凹凸（ディスプレイスメント）を形成し、さらに <b>マルチカラー・マルチツール3Dプリント用のパーツ分割・スライス割り当て</b> をブラウザ上だけで完結できるWebツールです。インストール不要で、すべての処理はお使いのPCのブラウザ内（ローカル）で安全に動作します。

STL、OBJ、3MF、STEPファイルを読み込み、カラー画像テクスチャや和柄を選択し、各パラメータを調整するだけで、<b>PrusaSlicer、OrcaSlicer、Bambu Studio</b> に完全対応したマルチツール3MFファイルを直接出力できます。


![BumpMesh_Color 全体画面](docs/images/overview_hero.png)

---

## 🌟 BumpMesh_Color の主な新機能

### 1. 🎨 カラー量子化とマルチツール割り当て
- **代表色の自動抽出**: テクスチャ画像からK-meansアルゴリズムで主要色（2〜8色 / Extruder数）を自動抽出し、カラーパレットを生成します。
- **物理ツールへの柔軟なマッピング**: 抽出された各色を、3Dプリンターの各エクストルーダーやAMS/MMUのスロット（Tool 1〜8）に自由に割り当てられます。
- **非テクスチャ部ツール設定**: モデル底面やマスク指定した「テクスチャを適用しない領域」に割り当てる専用ツールを個別に指定可能です。
- **3Dカラーリアルタイムプレビュー**: 割り当てたツールごとの色分けをビューポート上で立体的に確認できます。

### 2. 🔄 交互積層・編み重ねマルチツール方式 (振り重ね ＆ Weave 積層)
- **レイヤー単位のツール交互積層**: テクスチャの深さ方向を、スライサーの積層ピッチ（0.08mm〜1.00mm）単位で各ツールの層として交互に積み重ねます。
- **凸量（突出）と凹量（引込）の個別制御**:
  - 目的色と一致する層は外側に突出（凸量オフセット）。
  - 目的色と一致しない他色の層は内側に引込（凹量オフセット）。

#### 📐 断面プロファイルに編み重ね（正弦波、三角波、矩形ブロック）を追加
従来のフラット段差や庇形状に加え、積層断面の境界形状を数学的に定義する <b>断面プロファイル（Profile Modes）</b> に、織物のような立体表現を可能にする <b>編み重ねモード（Weave Modes）</b> を追加しました：

![断面プロファイルと編み重ね立体構造](docs/images/profile_weave_modes_ja.svg)

- **フラット段差（標準ステップ・推奨）**: 色の境界が直角で美しい、くっきりとした標準仕上げ。
- **45° ルーバー庇（実験的）**: 上からの視線に対して他色層を隠す庇（ひさし）形状。
- **正弦波編み重ね（Sinusoidal Weave - 編み重ね追加）**: ニットや織物のような滑らかな波打ちテクスチャと柔らかいカラーハーフトーンを形成。
- **三角波編み重ね（Triangle Weave - 編み重ね追加）**: シャープなダイヤモンド調のジグザグ立体レリーフと陰影ハイライトを表現。
- **矩形ブロック編み重ね（Rectangular Block Weave - 編み重ね追加）**: 市松模様状に互い違いに噛み合うブロック構造で力強い幾何学パターンを実現。
- **任意3Dメッシュ対応 輪ゴム積層エンジン (Weave Tube Generator)**: 円柱だけでなく、彫刻・有機的形状・カスタムSTLなど任意の3Dモデルの外周輪郭をレイヤーごとに自動抽出し、中空の単一外周リングとしてプロシージャル生成。スライサー上でインフィル0・天井0の単一ペリメータビードとして100%外周スライスされ、波の角に頂点を打つことでサンプリング破綻（モザイク状の毛羽立ち）を完全に排除。

#### 💡 2系統の陰影ソース選択（テクスチャ画像 vs 表面曲率・幾何陰影）
層ごとの押し出し変調を駆動する陰影データソースとして、従来の2D画像に加えて <b>モデル自身の表面曲率（幾何陰影）</b> を選択可能です：


![スザンヌ（Suzanne）による表面曲率（幾何陰影）プレビュー](docs/images/curvature_shading_suzanne.png)
*スザンヌ（Suzanne / Blender Monkey）による表面曲率（幾何陰影）の適用例: 眉弓や鼻先、耳などの凸部（ハイライト）と、溝や窪みなどの凹部（シャドウ）から直接陰影を抽出し、2Dテクスチャ画像なしでモデル自身の立体形状から自然なマルチカラー・レリーフを自動生成。*

<table width="100%">
  <thead>
    <tr>
      <th width="50%" align="center">通常のスライサー結果 (単色・均一スライス)</th>
      <th width="50%" align="center">振り重ね 幾何曲率凹凸陰影スライス (白・黒 交互積層)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><img src="docs/images/suzanne_sliced_standard.png" alt="通常のスライスされたスザンヌ" width="100%"></td>
      <td align="center"><img src="docs/images/suzanne_sliced_curvature_interleaved.png" alt="幾何曲率凹凸陰影をつけてスライスしたスザンヌ" width="100%"></td>
    </tr>
  </tbody>
</table>

*スライサーでのスライス結果比較: 左は起伏に関わらず均一にペリメータが積層される通常スライス。右はBumpMesh_Colorで表面曲率（幾何陰影）を適用した振り重ねスライス（眉・鼻先・耳などの凸部が白、凹部が黒として交互に突出・引込制御され、物理的な陰影と明暗が鮮明に形成される）。*


- **テクスチャ画像**: 2D画像や幾何学パターンの明暗・色相から階調をマッピング。
- **表面曲率（幾何陰影）**: 3Dメッシュの平均曲率を数学的に計算。突出部をハイライト、窪みをシャドウとして抽出し、彫刻や有機モデルを画像不要で自己陰影付きマルチカラー立体へと変換。


#### 🎛️ 階調表現・ガンマ調整・ベース凹凸併用
- **階調表現の選択**: コントラストが明瞭な <b>シャープ（二値 / 0-1）</b> と、フルレンジ輝度（ITU-R BT.709）により暗部クリッピングなしで滑らかに変調する <b>グラデーション（連続階調）</b> を選択可能。
- **階調調整 (ガンマ) スライダー（`0.40`〜`2.20`）**: 暗部の引き締めや明暗バランスをリアルタイム調整。
- **ベース凹凸変位 (Amplitude) 併用オプション**: モデル表面本来のマクロな隆起・凹凸形状を残したまま、ミクロな層別段差（振り重ね）を同時に重ねがけ可能。
- **振り重ね変調画像（2Dマップ）確認プレビューモーダル**: 実際にスライス変調に用いられるモノクロ重みマップを全画面モーダルで検査・PNG保存可能。

![BumpMesh_Color 振り重ねプレビュー画面](docs/images/interleaved_app_screen.png)
*図1: 最新の振り重ね設定パネル（青白陶器「Blue Porcelain」の階調グラデーション、Extruder数、共通パレット、ベース変位併用トグル、3Dプレビュー連動）*

![BumpMesh_Color 振り重ね変調画像プレビューモーダル](docs/images/interleaved_modulation_modal.png)
*図2: 2D変調画像インスペクターモーダル（Blue Porcelainの階調変調マップ、表示モード切替・リアルタイムガンマ調整・ピクセル情報インスペクター）*

| 実際のプリント出力例 (白・黒 2色フィラメント) | スライサーでのスライス結果 (インフィル0%, ペリメータ2) |
| :---: | :---: |
| ![実際のプリント出力例](docs/images/interleaved_print_sample.jpg) | ![スライス結果 (ペリメータ2)](docs/images/interleaved_slicer_perimeter2.png) |

| スライサーでのスライス結果 (インフィル0%, トップ層0, ペリメータ1) | 振り重ね積層断面の拡大 (交互積層ディテール) |
| :---: | :---: |
| ![スライス結果全体](docs/images/interleaved_slicer_sliced.jpg) | ![積層ディテール拡大](docs/images/interleaved_slicer_detail.jpg) |

> [!TIP]
> **振り重ね（交互積層）出力時のスライサー推奨設定:**  
> - **インフィル (Infill):** 0%  
> - **トップ層 (Top solid layers):** 0  
> - **ペリメータ (Perimeters / 外周壁ループ数):** 1 または 2 *(肉厚やモデル形状に応じて調整。円筒やカップ等の薄肉モデルではペリメータ2でも美しく出力可能)*  
> - **垂直シェルの厚みを確保する (Ensure vertical shell thickness):** <b>無効 (Off)</b>

>
> 📖 **詳細解説記事 (note):** 振り重ねプリント手法の着想・原理・スライスノウハウについての詳しい解説は、以下のnote記事をご参照ください：  
> [振り重ねプリント手法の解説｜note (@Mithril_MEX)](https://note.com/mithril_mex/n/nf6866893448c)

### 3. 📦 スライサー完全互換のマルチツール 3MF エクスポート
- **ドラッグ＆ドロップで即座に認識**: 出力された3MFファイルを <b>PrusaSlicer、OrcaSlicer、Bambu Studio</b> にドラッグ＆ドロップするだけで、ツール番号ごとのマルチパーツ（オブジェクト）として自動認識されます。
- **モデル回転・接地姿勢の完全維持**: アプリ上で回転・配置した姿勢を作業空間座標としてそのまま保持してスライス出力。
- **超高速エクスポートパイプライン**: ゼロ・アロケーションTypedArray空間グリッドと非同期処理により、ブラウザをフリーズさせずに大容量メッシュを安定出力。
- **Safari＆macOS完全対応**: MIMEサニタイズにより、Safari環境でもエラーなく確実に3MFファイルを保存可能。
- **Windows エクスプローラーのサムネイル表示**: 標準的な3MFサムネイル仕様に準拠しており、Windowsのエクスプローラー上で高解像度プレビューアイコンが表示されます。

### 4. 📐 リアルタイムモデル拡大縮小（スケーリング）
- **パーセント即時入力**: X / Y / Z の%数値を入力すると即座に3Dビューポートと寸法線に反映。
- **縦横比固定ロック（🔒）**: ロック時はプロポーションを維持したまま一括スケーリング。解除で各軸個別変倍に対応。
- **1クリック復元＆カメラフィット**: 100%リセットや、モデル全体を収めるカメラフィット（⛶）に対応。

### 5. 🎨 マルチカラー専用プリセット ＆ カラー設定の永続化
- **12種類のマルチカラー専用プリセット**: 青白陶器、市松模様、タータンチェック、ステンドグラス、和風幾何学文様など、マルチマテリアル3Dプリントに特化した専用カラーテクスチャを追加。
- **カラー設定のプロジェクト永続化**: 本家のプロジェクト保存（`.bumpmesh`）およびブラウザ自動保存を拡張し、抽出色数、カラーパレット、物理ツール割り当て情報をセッションやファイル間で確実に保持。

---

## 🛠️ BumpMesh の基本機能（本家からの継承機能）

BumpMesh_Color は、Stefan Hermann 氏の開発した [BumpMesh (stlTexturizer)](https://github.com/CNCKitchen/stlTexturizer) の堅牢な基本設計を受け継いでいます：

- **テクスチャギャラリー ＆ 豊富なプロシージャルプリセット**:
  - 本家由来の8カテゴリ・計113種類の凹凸テクスチャ（幾何学、パターン、オーガニック、ファブリック、自然素材、グリップ、金型シボ8種、タイヤ5種）を搭載。BumpMesh_Colorのマルチカラー12種と合わせて計125種類が利用可能です。
  - カテゴリ別絞り込み、インクリメンタル検索、お気に入り（★）ピン留め、360°ターンテーブルプレビュー、IndexedDBによるマイテクスチャのローカル保存をサポート。
- **投影モード**: トライプラナー（法線ブレンド・標準）、キュービック（ボックス）、シリンドリカル（円筒）、スフェリカル（球状）、プラナー（XY/XZ/YZ平面）。
- **UV・変形調整**: スケールU/V（対数スライダー・縦横連動）、オフセットU/V、回転、シーム境界ブレンド。
- **マスキング機能**:
  - 角度マスク（底面や上面の平坦部へのテクスチャ除外）。
  - サーフェスペイント（ブラシツールおよび角度指定のバケツ塗りつぶし）。
  - 滑らかな境界フォールオフ（リニア、S字カーブ、イーズイン）。
- **プロジェクト保存・自動保存 (.bumpmesh)**:
  - 設定・モデル・テクスチャをまとめたZIP形式のプロジェクト保存・復元。
  - 短期（`sessionStorage`）／長期（`localStorage`）の自動保存切替。
- **16言語の多言語対応**:
  - 日本語・英語をはじめとする16言語のUI即時切り替えフレームワークを搭載。BumpMesh_Colorで追加された全機能も16言語で完全同期しています。
- **対応ファイル形式**:
  - 読み込み: `.stl`, `.obj`, `.3mf`, `.step` / `.stp` (ブラウザ内B-repメッシュ化)。
  - 書き出し: バイナリ `.stl`, 標準単色 `.3mf`, およびBumpMesh_Colorのマルチツール `.3mf`。
- **プライバシー保護**: 100% クライアント側（ブラウザ内）処理。3Dモデルや画像データが外部サーバーに送信されることは一切ありません。

---

## 🚀 使い方とスライサー連携の流れ

1. ブラウザで **BumpMesh_Color** を開きます。
2. 3Dモデルファイル（`.stl`, `.obj`, `.step`, `.3mf`）を画面にドラッグ＆ドロップします。
3. サイドバーからお好みのカラーテクスチャを選択します（または「Upload custom map」からお手持ちの画像をアップロード）。
4. **Color & Multi-Tool** セクションで設定を行います：
   - **Extruder数**: 抽出する色数（ツール数）を指定。
   - **ツール割り当て**: 各色を3Dプリンターの各ツールやAMS/MMUのスロット番号に割り当て。
   - **モード**: 「カラー量子化」または「交互積層 (振り重ね)」を選択。
5. 画面右下の **🎨 Export Multi-Tool 3MF** をクリックしてダウンロードします。
6. ダウンロードした `.3mf` ファイルを <b>PrusaSlicer、OrcaSlicer、または Bambu Studio</b> にドラッグ＆ドロップします（「複数パーツを持つ単一オブジェクトとしてロードしますか？」と表示されたら「はい」を選択）。

7. スライスして印刷します！

---

## 💻 ローカル環境での実行方法

最も手軽な方法は **[Web App 版](https://mithril-3d.github.io/BumpMesh_Color/)** をそのままブラウザで開くことです（完全ブラウザ内処理のため、外部へのデータ送信はありません）。

ローカルPC上で直接実行する場合は、モダンブラウザのセキュリティ制限（`file://` URL からのESモジュール読み込み制限）を避けるため、ローカルHTTPサーバーを起動します：

```bash
# 1. リポジトリをクローン
git clone https://github.com/Mithril-3d/BumpMesh_Color.git
cd BumpMesh_Color

# 2. ローカルサーバーを起動
python -m http.server 8080
```

ブラウザで `http://localhost:8080` を開きます。処理自体はすべてPC内で完結し、完全オフラインで動作します。

---

## 🌟 最近の主な更新ハイライト (Recent Updates)

- **v2.2.0 (機能追加リリース - 2026-12-05)**:
  - **交互積層（振り重ね）向け「サブレイヤー階段化（曲面・斜面の縞防止）」オプションを追加 (`sublayerSlicing.js`, `main.js`, `index.html`, `i18n/`)**:
    - **造形ピッチ**（例: `0.20mm`）ごとにモデルの XY 輪郭を階段状に揃え、その 1 段の内部を **色ピッチ（造形ピッチ ÷ 色数、例: 2色で `0.10mm`）** の薄いサブレイヤーで積み上げることで、曲面や緩やかな斜面でのゼブラ縞を解消しつつ振り重ね変位を適用可能に。
    - 1パス水平断面抽出＋穴あき対応 2D 三角化（Earcut）＋適応的輪郭間引きにより、高精細な彫刻・胸像や穴あき任意 STL でも高速・完全水密（非多様体エッジ 0）にマルチツール 3MF を出力。
    - 陰影の明暗順（パレット順）から独立した **「表面（上面）に露出するツール」プルダウン**、スライサー設定用レイヤー高さの自動計算表示、色ピッチが **0.04mm 以下（プリンタ限界）** になる場合の推奨造形ピッチ警告、および全 14 言語の多言語対応を実装。

- **v2.1.1 (パッチリリース - 2026-11-29)**:
  - **全面裏返し（法線が内側向き）メッシュの自動反転修復 (`stlLoader.js`)**: モデル読込時に符号付き体積で裏返しを自動検出し、負の場合のみ全三角形を外向き法線へ自動修復（通常モデルでは約16msの判定のみで負荷ほぼゼロ）。薄肉トレイ等の交互積層時の自己交差を解消。あわせて PrusaSlicer の `NegativeVolume` 除外も強化。

- **v2.1.0 (機能追加リリース - 2026-11-28)**:
  - **多色フィラメントモード（Co-extrusion / 法線方向）の追加**:
    - 交互積層の陰影ソースに「多色フィラメント」を追加。2Dテクスチャを使わず、表面法線の水平方位角 `atan2(ny, nx)` に応じてパレットの N 色を 360° 均等割り当てし、複雑な3D形状でも「右から見たら色A・左から見たら色B」の多色フィラメント風表現をリアルタイムプレビュー＆マルチカラー3MF出力可能に。
    - **方位角 / 回転**（5°刻みスライダー＋直接数値入力）、**境界シャープさ**、**Zツイスト**（`°/mm`）の3パラメータを搭載。
  - **フィラメント色の自由変更ピッカー ＆「テクスチャ削除」タイル追加**:
    - パレットの色チップをクリックしてフィラメント色を自由に変更可能に。ディスプレイスメントマップ一覧の左上に「テクスチャ削除」タイルを追加し、テクスチャなしでも多色フィラメント／モデルの凹凸モードをそのまま利用可能に。
  - **3MF非造形ボリューム除外・プレビューバンプ修正・UIブラッシュアップ**:
    - PrusaSlicer / Bambu Studio 3MF 読込時の負のボリューム・モディファイア等の混入を除外。非テクスチャ交互積層時の不要なテクスチャバンプ重畳を解消し、サイドバー見出しサイズ統一・モノクロSVGアイコン化・Color & Multi-Tool の配置最適化を実施。

- **v2.4.0 (マイナーリリース - 2026-12-25)**:
  - **3MF 読み込み・出力の大幅高速化＆Web Worker 化 (`stlLoader.js`, `exporter.js`, `export3mfWorker.js`)**: 3MF の `<vertex>` / `<triangle>` を DOM 非経由で高速抽出するテキスト走査パーサを導入。3MF 出力（ウェルド・XML生成・ZIP圧縮）を専用 Web Worker 化し、ストリーム JSON 出力・PNG 無圧縮格納（`level: 0`）でフリーズ解消＆高速化。
  - **ビューポート右上クイックツールバー＆エクスポート2ボタン統合 (`index.html`, `style.css`, `main.js`)**: プレビュー右上に回転（ギズモ＆`±90°`）・マウス完結スケール調整（プリセット／スライダー／`±5%`／ホイール）・面合わせ・カメラフィットのアイコンバーを追加。出力フッターを「1ツールで出力 (STL/3MF) ▾」＋「Export Multi-Tool 3MF」の2ボタンに統合し、PrusaSlicer 転送エラーを防ぐ短縮ファイル名（`_filament_2T.3mf` / `_curvature_2T.3mf` 等）へ刷新。サイドバーのクイックジャンプバー・開閉状態保存・スマホ対応マスクバーも追加。
  - **多数の重要バグ修正**: 単色3MFの `</Relationships>` 欠落、Curvature（自動陰影）のプレビュー〜エクスポート〜ウィーブ横断修正、ハーフトーン波ピッチ・振幅のリアルタイムプレビュー反映、STEP インポートの永久ハング、RGBA 頂点カラー読込クラッシュ、除外面法線判定ミス等を一括修正（詳細は [CHANGELOG.md](./CHANGELOG.md) 参照）。

- **v2.0.4 (パッチリリース - 2026-11-22)**:
  - **ハーフトーン編み（輪ゴム積層）の複数島・凹輪郭（C字形状）完全対応 (`weaveTubeGenerator.js`)**:
    - 従来の中心からの単一極座標レイ抽出を刷新し、水平断面の交線セグメントから閉ループ（島）ごとに独立した輪郭を自動構築＋2D Ear-Clippingキャップを生成する方式へアップデート。猫の両耳など1層に複数の島が分かれる箇所のブリッジ連結や、錦鯉などのC字凹形状が円盤・筒化する問題を根絶。
  - **カラーパレットのドラッグ＆ドロップ並び替え ＆ ツール番号順の1層目統一 (`main.js`, `style.css`)**:
    - パレット一覧の各色カードにドラッグ＆ドロップ（`⋮⋮`）での順番入れ替え機能を追加。あわせて交互積層・ハーフトーン編みの層ローテーションを物理ツール番号昇順（`Tool 1 → Tool 2 → Tool 3`）に統一し、複数モデルを並べても1層目の色が常に一致するように改善。

- **v2.0.3 (パッチリリース - 2026-11-21)**:
  - **Zip同梱テクスチャおよびカスタムマップサムネイルの再選択復帰バグ修正 (`main.js`, `zipModelLoader.js`)**:
    - Zipでカラーモデルを読み込んだ後にプリセットテクスチャへ切り替えると、カスタムマップサムネイル（`#custom-map-swatch`）をクリックしても元の同梱テクスチャへ戻せなかった不具合（マルチレイヤーUI導入時に廃止された旧 `#active-map-name` 要素への参照による `TypeError`）を解消。
    - `_activateCustomMap()` を `_useCustomMap(_lastCustomMap, false)` 呼び出しへ統一し、レイヤーストリップ表示更新・プリセット選択枠の解除・カラー量子化再計算・3Dプレビュー更新・Undo履歴保存が確実に動作するよう改善。
    - Zipモデル読み込み時に、Zipファイル本体ではなく展開後のテクスチャ画像ファイル（`File`）をローカルギャラリー（IndexedDB）へ保存するように修正し、テクスチャギャラリー内の「マイテクスチャ」からの再選択にも対応。

- **v2.0.2 (パッチリリース - 2026-11-21)**:
  - **WebGLシェーダーバリアント分割による初回テクスチャ表示の大幅高速化（5.63秒 → 1.30秒）**:
    - `previewMaterial.js` に `ShaderMaterial.defines` バリアント（`SINGLE_LAYER`, `USE_COLOR`, `USE_INTERLEAVED`, `USE_DISP`）を導入し、ANGLE D3D11 環境で未使用の4レイヤー／振り重ね／頂点変位パスをコンパイル対象から除外。初回テクスチャ表示時のコンパイル待ちフリーズを約4.3倍高速化。
  - **プリセット画像のフル解像度（4096px上限）維持 ＆ 0ms即時プレビュー**:
    - `loadFullPreset()` の解像度上限を `512px` から `4096px`（`CUSTOM_SIZE`）へ引き上げ、`2513×1000` や `1024×1024` 等の高解像度プリセットも元の解像度のままモデルへ貼り付け・3MF出力できるよう統一。
    - クリック直後の0msサムネイル即時プレビュー、お気に入り12種のアイドル時バックグラウンド先読み、ギャラリー展開時の `IntersectionObserver` 遅延読込、およびESモジュールの重複リクエスト解消を実施。

- **v2.0.1 (パッチリリース - 2026-11-21)**:
  - **2色および全ツール数（2〜8色）における千鳥編み位相シフトの統一**:
    - ハーフトーン編み・正弦波・三角波・矩形ブロック・Modulated Step の全編みモードおよび2〜8色すべてのツール数において、サイクルごとの半周期（`π`）千鳥位相シフト式（`layerPhase = (colIdx * 2π / L) + (cycle % 2) * π`）に統一。2色や偶数ツール数で同じ色の編み目が縦一列に揃ってしまう問題を解消し、全ツール数で互い違いの美しい千鳥編みを実現。
  - **テクスチャ読み込み＆WebGLシェーダーコンパイルの大幅高速化**:
    - ギャラリーパネルを開くまで全133個のサムネイルタイル生成を遅延させ、起動時の大量同時HTTPリクエストによる通信詰まり（特にGitHub Pages上）を解消。
    - 頂点・フラグメント専用GLSL関数の分離と `compositeRawColor` の重複呼び出し削減により、初回テクスチャ適用時のANGLE D3D11シェーダーコンパイル時間を短縮。
    - `quantizeImageGamut` の面積比集計を3Dボクセルヒストグラムから直接算出（`0.1 ms` 以下）し、不要な全ピクセル走査の省略と大容量プリセットJPEG画像の軽量化を実施。

- **v2.0.0 (メジャーリリース - 2026-11-21)**:
  - **マルチテクスチャレイヤー機能（最大4レイヤー合成）＆スタンプ配置モード**:
    - 最大4つのテクスチャレイヤーを重ねて合成可能に。各レイヤーが独立したテクスチャ・投影モード・スケール・回転・振幅・ペイントマスク（`PaintTree` 適応型分割）・ブレンド方式（上書き Cover / 加算 Add）を保持し、`.bumpmesh` 保存や Undo/Redo に完全対応。
    - モデル表面の任意の位置にクリック＆ドラッグ・ホイール拡縮で1枚だけ貼れる **スタンプ配置モード** と、曲面に沿って裏面貫通を防ぐ遮蔽デプス判定付き **表面法線投影 (`Surface Normal`)** を追加。
  - **マルチレイヤー対応カラー量子化＆交互積層（振り重ね）統合**:
    - 複数の可視レイヤー全体から共通カラーパレット（「面積優先」および「混色基底」）を自動抽出し、レイヤー別のマスクやスタンプ領域を考慮したマルチツール3MF出力・交互積層スライスに対応。
  - **3色以上の振り重ね・ハーフトーン編みにおける線分射影ブレンド＆連続ガンマ補正**:
    - 3色以上のグラデーション混色時に中間境界付近で露出比率が反転する問題を解消し、最近接2色間のクランプ付き直交線分射影と明度基準の連続ガンマ補正へ刷新。3Dプレビューと3MF出力の階調推移を完全一致。

- **v1.7.2 (パッチリリース - 2026-10-31)**:
  - **ネイティブ Mesh UV モードでのサイズ U/V スライダー対応**:
    - UV付きモデル（OBJ / 3MF / Zipカラーモデル等）読み込み時に「サイズ U / サイズ V」による拡大・縮小・タイリングが3Dプレビューとエクスポートの双方で正確に反映されるよう修正。

- **v1.7.1 (パッチリリース - 2026-10-26)**:
  - **交互積層シェルフ生成のオープンエッジ完全根絶・混色基底連動・Zipカラーモデル自動抽出強化**。

- **v1.7.0 (メジャーリリース - 2026-10-26)**:
  - **水密スライス完全閉鎖＆オープンエッジの完全根絶**:
    - 層の切断境界エッジが二重登録されていた問題を解消し、水平棚面（Quad）の重複生成による非多様体（Non-manifold）・オープンエッジバグを根本解決。
    - 3MFエクスポーターの重複判定を有向サイクル判定へ改修し、裏表の面の欠落を防止。Bambu Studio や PrusaSlicer でのオープンエッジ 0 を達成。
  - **カラー3Dモデル入りZipアーカイブ（.zip）直接インポート機能**:
    - OBJ / DAE / 3MF / STL とテクスチャ画像（PNG / JPG / WebP 等）を含む Zip ファイルを画面に直接ドラッグ＆ドロップまたはファイル選択で読み込み可能に。
    - MTLファイル（`map_Kd`）の自動解析、またはファイル名ヒューリスティクス（`diffuse`, `_tex`, `_co`, `body` 等）によりメインテクスチャを自動検出し、自動で `Mesh UV` マッピングとカラープレビューを有効化。
    - Collada（`.dae`）形式のモデルも動的ローダーによりそのまま読み込み可能。
  - **オフスクリーン3MFサムネイル生成（画面ハイジャックの解消）**:
    - 3MFエクスポート中のサムネイル生成を GPU オフスクリーンレンダーターゲット（`WebGLRenderTarget`）で独立処理するように改修。
    - エクスポート中にメイン画面のモデルが一瞬カラー量子化のベタ塗りに化ける現象を根絶し、カメラやビューポートを乱さず高速・高品質にサムネイルを生成。
  - **天井面フラット化（テクスチャ無効・推奨）トグルの新設**:
    - FDM 3Dプリンターで綺麗なトップソリッドインフィルで印刷できるよう、上向き水平面（天井）へのテクスチャ適用および凹凸段差をワンクリックで抑制する設定を追加。
  - **混色基底パレット抽出モード（Gamut Basis）の実装**:
    - 減色抽出方式に「✨ 混色基底 (グラデーション)」を追加。凸包直交基底選択により、アクセント色や鮮やかな差し色を埋もれさせず確実に抽出し、交互積層による美しい混色表現が可能に。
  - **5°スナップ付き回転ギズモ（PrusaSlicerスタイル）の実装**:
    - ビューポートの回転リングにおいて、リング内側（分度器上）をドラッグした際に5°刻みでスナップし、外側ドラッグで0.1°精密微調整に切り替わるプロトラクター式ギズモを実装。
  - **全14言語の完全同期ローカライズ**:
    - 新設UIキーをサポートする全14言語で100%同期（未翻訳キー 0件）。
- **v1.6.0 (メジャーリリース - 2026-10-18)**:
  - **ハーフトーン編み（Profile 5）におけるフラットツールの振幅倍率調整機能（フラット振幅倍率）**:
    - 断面プロファイル「🎭 ハーフトーン編み」において、フラット（━）に設定したツールの突出量倍率を自由に調整できるスライダー（0.00〜2.00倍）を追加。
    - 地色となる白などフラット設定ツールが波打ちツール（青など）のピークよりも外側へ庇（ひさし）のように突出しすぎる問題を解消し、陶磁器の染付のような均一で自然なレリーフ表現を実現。
    - リアルタイムWebGLプレビュー、3MFメッシュ生成エンジン、プロジェクト長期保存に完全連動。
  - **断面形状（遮蔽・造形方式）UIの視認性大幅強化**:
    - 振り重ねの核となる最重要設定「断面形状」セレクターを専用のカードデザインへ刷新し、直感的に見つけやすく改善。
  - **全14言語の完全同期ローカライズ**:
    - 今回追加された新機能（ハーフトーン編み、フラット振幅倍率、ベース変位併用）の辞書キーを、サポートする全14言語（日本語、英語、ドイツ語、フランス語、スペイン語、イタリア語、ポルトガル語、ロシア語、ウクライナ語、ポーランド語、トルコ語、デンマーク語、中国語、韓国語）で100%同期（未翻訳キー 0）。
  - **長期保存リロード時のプリセット形状復元修正**:
    - 長期保存が有効な状態でリロードした際、円柱モデルが選択されているにもかかわらず立方体が表示される不具合を修正。
- **v1.5.22 (2026-10-09)**:
  - **本家 CNC Kitchen 最新テクスチャカタログの完全同期（金型シボ＆タイヤカテゴリ）**:
    - 本家 stlTexturizer で追加されたプロシージャル・テクスチャ **計13種類** を完全取り込み：
      - **金型シボ (Molded - 8種)**: `Brushed`（ヘアライン）、`Concrete`（コンクリート MT-11120）、`Fine Leather`（微細革シボ）、`Fine Stipple`（梨地）、`Haircell`（ヘアセル）、`Hammered`（槌目）、`Sand Matte`（サンドブラスト MT-11010/20/30）、`Spark Erosion`（放電加工 VDI 3400）。
      - **タイヤ (Tires - 5種)**: `Loader Tire`（ホイールローダー）、`Mud-Terrain Tire`（マッドテレーン）、`Touring Tire`（乗用車ツーリング）、`Tractor Tire`（トラクター）、`Truck Rib Tire`（トラックリブ）。
    - プリセット総数は **計125種**（マルチカラー12種＋モノクロ・変位113種）へと大幅拡充。
    - カテゴリフィルター「金型シボ」「タイヤ」を新設し、**全16言語** で翻訳同期。

  ![Texture Gallery Tires & Molded](docs/images/gallery_tires_molded.png)
  *本家プリセットカタログの同期: v1.5.22 で取り込まれたタイヤおよび金型シボカテゴリ*

  - **ドキュメント・UIアセットの全面刷新**:
    - 機能説明の精査、王道構成への再編、断面プロファイル編み重ね図およびスザンヌ曲率陰影図の追加。
- **v1.5.21 (2026-10-05)**:
  - **モデル回転後の振り重ね3MFエクスポートにおける姿勢反転＆座標ズレの完全修正**:
    - ビューポート上でユーザーが回転させたモデルが、3MF出力時に元の横倒し姿勢に戻ってしまう不具合を解消。作業空間の向き・接地高さを100%保持してスライス。
- **v1.5.20 (2026-10-05)**:
  - **Safariにおける3MFダウンロード保存エラー「WebKitBlobResourceエラー1」の解消**:
    - MIMEタイプのサニタイズ（`application/octet-stream` 強制）により、SafariがZIPをXMLページと誤認して画面遷移・エラー終了する現象を根絶。
- **v1.5.19 (2026-10-05)**:
  - **ゼロ・アロケーション TypedArray 空間グリッド刷新（3MF出力 30〜50倍高速化）**:
    - 陰影ソース「モデルの凹凸」使用時に発生していた進捗78%でのフリーズを解消。大量の文字列生成によるGC負荷をゼロに。
- **v1.5.18 (2026-10-04)**:
  - **ベースの凹凸変位 (Amplitude) 併用切り替えオプション**:
    - 振り重ねモード時に、ベースモデル本来のマクロな凹凸変形（Amplitude）とミクロな層別段差（振り重ね）を同時に重ねがけできるトグルを追加。
- **v1.5.17 (2026-10-04)**:
  - **3MFサムネイル生成の自動センタリング＆ゼロ頂点完全トリミング**:
    - 輪ゴム積層エンジンのバッファ末尾に残存していた未使用ゼロ頂点 `(0, 0, 0)` を厳密にトリミングし、バウンディングボックスの歪みを根本解消。
    - Windowsエクスプローラーやスライサーのサムネイル枠の中央いっぱいにモデルが大きく鮮明にプレビュー表示されるよう修正。
- **v1.5.15〜v1.5.16 (2026-10-04)**:
  - **全3Dモデル対応・任意メッシュ外周輪郭追従の輪ゴム積層（Weave Tube）エンジン**:
    - 円柱プリセット限定だった輪ゴム積層エンジンを、彫刻・有機的形状・カスタムSTLなど「任意の3Dメッシュ」へ完全拡張。
    - 各レイヤーの水平断面から外周輪郭半径を数学的に自動抽出し、ノズル径相当（幅 0.40mm）の連続した帯状リングとしてプロシージャル生成。
    - スライサー上でインフィルゼロ・天井ゼロの単一ペリメータビードとして100%外周スライス。
    - 波の角（立ち上がり・立ち下がり）の正確な角度に頂点を打つことで、サンプリング破綻（モザイク砂嵐・毛羽立ち・ガタガタ）を100%物理的に根絶。
- **v1.5.8〜v1.5.12 (2026-10-04)**:
  - **編み重ね（Weave: 矩形ブロック・三角波・正弦波）プロファイル＆ハーフトーン表現**:
    - 従来の「フラット段差」「45°ルーバー」に加え、正弦波（Sinusoidal）、三角波（Triangle）、矩形ブロック（Rectangular Block / 市松模様）の編み重ねモードを新設。
    - 周方向ピッチ（1.6mm等）と振幅で、織物やニットのような立体うねりと交互積層カラーハーフトーンを実現。
- **v1.5.13 (2026-10-04)**:
  - **モデル表面曲率（幾何陰影）シェーディング＆スケール自動追従**:
    - 2D画像テクスチャだけでなく、モデル自身の表面凹凸（曲率）から陰影を自動計算して編み重ねや交互積層に反映可能。
    - モデル拡大縮小（200%等）時にも対角長連動の3D空間ハッシュ検索により探索漏れを根絶。
- **v1.5.7 (2026-10-04)**:
  - **ノズル径・積層厚みの設定上限拡張**:
    - ノズル径1.2mmに対応し、最大積層厚みを余裕をもった1.0mmまで拡張。

---

## 📜 ライセンスと謝辞 (License & Credits)

- **元プロジェクト:** Stefan Hermann 氏 ([CNC Kitchen](https://bumpmesh.com)) による [BumpMesh (stlTexturizer)](https://github.com/CNCKitchen/stlTexturizer)
- **フォーク拡張開発:** [@Mithril_MEX](https://x.com/Mithril_MEX)
- **ライセンス:** [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)

