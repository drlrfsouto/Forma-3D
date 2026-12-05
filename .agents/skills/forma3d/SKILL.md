---
name: forma3d
description: Create, inspect, repair, modify, boolean-cut, hollow, split, shorten, and export 3D printable STL/OBJ models and .forma3d.json projects using Forma3D (both live interactive Web UI and headless Node.js API), while persisting heavy 3D artifacts/projects cleanly in the drlrfsouto/Forma-3D repository without overloading context limits.
---

# Forma3D Skill & Repository Storage Guide

Forma3D (`lukethehawk/Forma3D`) is installed in `/home/user/Forma-3D` (backed by `drlrfsouto/Forma-3D`). It provides both:
1. **Interactive Web Editor** (`npm run dev` on `0.0.0.0`) for visual SketchUp-style mesh editing.
2. **Headless Node.js SDK** (`scripts/forma3d-headless.mjs`) for programmatic 3D modeling, STL/OBJ processing, mesh repair, CSG booleans, hollowing, plane cuts, and `.forma3d.json` project generation.

## Critical Architecture & Context-Limit Rules

1. **Never edit `src/main.js` directly**: It is auto-assembled from `src/main.parts/main.part01.js`..`main.part05.js` via `node scripts/assemble-main.cjs`.
2. **Protect Agent Context & Snapshot Limits**:
   - Never print raw STL/OBJ/JSON geometry arrays to stdout or read large `.stl` / `.obj` / `.forma3d.json` files into context with `read_file`.
   - Inspect models via summary metrics only (`triangleCount`, `modelComplexityInfo`, bounding box dimensions, connected components count).
   - Store user projects and exported 3D models under organized folders:
     - `projects/` — `.forma3d.json` project states and parametric generation scripts (`.mjs`).
     - `exports/` — Final `.stl` (prefer **binary STL**, which is ~5x smaller than ASCII) and `.obj` deliverables.
   - Keep cumulative repository/turn artifacts well below the 128 MB cap. If temporary heavy meshes are used during multi-step CSG pipelines, write intermediates to `/tmp` and only save final deliverables or compact generator scripts in `projects/` or `exports/`, then `git add`, `git commit`, and `git push origin <current-branch>` when requested or needed to offload state safely to GitHub.

## Programmatic / Headless Usage (`scripts/forma3d-headless.mjs`)

Use short Node ESM scripts (`node -e "..."` or `node projects/<name>/build.mjs`) importing `./scripts/forma3d-headless.mjs`:

```js
import {
  THREE,
  primitiveTools,
  geometryTools,
  booleanGeometry,
  loadStlFile,
  saveStlFile,
  saveObjFile,
  saveForma3DProject,
} from './scripts/forma3d-headless.mjs';

// 1. Create primitives (units in mm, Z-up)
const box = primitiveTools.createBoxGeometryFromBase(
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(40, 30, 15),
);
const hole = primitiveTools.createCylinderGeometryFromBase(
  new THREE.Vector3(0, 0, -1),
  5, // radius (10mm diameter)
  20, // height
  new THREE.Vector3(0, 0, 1),
);

// 2. CSG Boolean ('subtract' | 'union' | 'intersect')
const drilled = booleanGeometry(box, hole, 'subtract');

// 3. Repair & validate mesh
const { geometry: clean, report } = geometryTools.repairMeshGeometry(drilled);
console.log('Triangles:', geometryTools.triangleCount(clean), report);

// 4. Save binary STL + Forma3D web-compatible project
saveStlFile(clean, 'exports/drilled-block.stl', { binary: true });
saveForma3DProject(clean, 'projects/drilled-block.forma3d.json', { name: 'drilled-block' });
```

## Available Core Capabilities

- **Primitives (`src/primitives.js`)**:
  - `createBoxGeometryFromBase(center, sizeVec3)`
  - `createCylinderGeometryFromBase(center, radius, height, axisVec3, segments)`
  - `createConeGeometryFromBase(center, radius, height, axisVec3, segments)`
  - `createPyramidGeometryFromBase(center, sizeVec2, height, axisVec3)`
  - `createGearGeometryFromBase(center, { teeth, module, thickness, boreDiameter, pressureAngleDeg }, axisVec3)` (up to 80 teeth)
  - `createJointProfileGeometry(center, options)`
  - `createExtrudedPolygonGeometry(points2D, height, plane)`
  - `createTextGeometryFromBase(text, font, options)`
- **Mesh Operations (`src/geometry.js`)**:
  - `pushPullGeometry(geometry, regionTriangles, distance)`
  - `cutPlaneGeometry(geometry, { axis: 'z', position: 0, keepSide: 'positive', cap: true })` (returns `{ geometry, report }`)
  - `removeMiddleSectionGeometry(geometry, { axis: 'x', start, end, cap: true })` (Shorten & close gap, returns `{ geometry, report }`)
  - `hollowGeometry(geometry, wallThickness)` (Inward shell)
  - `repairMeshGeometry(geometry, options)` (Weld vertices, remove degenerate triangles, planarize, close small holes)
  - `collectConnectedComponents(geometry)` / `extractTrianglesFromGeometry(geometry, triangles)`
  - `detectCylindricalHole(geometry, seedTriangle)` (`src/hole-detection.js`)
  - `calculateMeasurement(pointA, pointB)` (`src/measurement.js`)

## Live Web Preview

Start the interactive editor with `start_process`:
- Command: `npm run dev` (bound to `0.0.0.0` with `allowedHosts: true` in `vite.config.js`).
- Run `npm test && npm run build` after any codebase change to verify all unit tests and production bundle compilation.
