import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THREE,
  primitiveTools,
  geometryTools,
  saveStlFile,
  saveForma3DProject,
} from '../scripts/forma3d-headless.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const a1ExportDir = path.join(rootDir, 'exports', 'bambu-a1-mini');
fs.mkdirSync(a1ExportDir, { recursive: true });

// BAMBU LAB A1 MINI STRICT BUILD VOLUME LIMIT: 180.0 x 180.0 x 180.0 mm
// Safe target per printable part: <= 176.0 mm in X, Y, Z!
const A1_MAX = 178.0;

function toNonIndexed(geometry) {
  const out = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  return primitiveTools.normalizeGeometry(out);
}

function ensureOutwardNormals(geom) {
  const nonIdx = toNonIndexed(geom);
  const pos = nonIdx.getAttribute('position');
  let signedVol = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    signedVol += a.dot(b.clone().cross(c)) / 6;
  }
  if (signedVol < 0) {
    for (let i = 0; i < pos.count; i += 3) {
      b.fromBufferAttribute(pos, i + 1);
      c.fromBufferAttribute(pos, i + 2);
      pos.setXYZ(i + 1, c.x, c.y, c.z);
      pos.setXYZ(i + 2, b.x, b.y, b.z);
    }
    pos.needsUpdate = true;
  }
  return primitiveTools.normalizeGeometry(nonIdx);
}

function extrudeShapeZ(shape, depth, zMin = 0, curveSegments = 6) {
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: false,
    curveSegments,
    steps: 1,
  });
  geom.translate(0, 0, zMin);
  return ensureOutwardNormals(geom);
}

function extrudeWallXZ(shapeXZ, yMin, yMax) {
  const depthY = yMax - yMin;
  const geom = new THREE.ExtrudeGeometry(shapeXZ, {
    depth: depthY,
    bevelEnabled: false,
    curveSegments: 8,
    steps: 1,
  });
  geom.rotateX(Math.PI / 2);
  geom.translate(0, yMax, 0);
  return ensureOutwardNormals(geom);
}

function extrudeWallYZ(shapeYZ, xMin, xMax) {
  const depthX = xMax - xMin;
  const geom = new THREE.ExtrudeGeometry(shapeYZ, {
    depth: depthX,
    bevelEnabled: false,
    curveSegments: 8,
    steps: 1,
  });
  const basis = new THREE.Matrix4().set(
    0, 0, 1, xMin,
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  );
  geom.applyMatrix4(basis);
  return ensureOutwardNormals(geom);
}

function makePolyShapeCCW(pts) {
  let area2 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [u1, v1] = pts[i];
    const [u2, v2] = pts[(i + 1) % pts.length];
    area2 += (u1 * v2 - u2 * v1);
  }
  const ccwPts = area2 >= 0 ? pts.slice() : pts.slice().reverse();
  return new THREE.Shape(ccwPts.map(([u, v]) => new THREE.Vector2(u, v)));
}

function makePolyHoleCW(ptsCCW, seed = 1) {
  let area2 = 0;
  for (let i = 0; i < ptsCCW.length; i += 1) {
    const [u1, v1] = ptsCCW[i];
    const [u2, v2] = ptsCCW[(i + 1) % ptsCCW.length];
    area2 += (u1 * v2 - u2 * v1);
  }
  const cwPts = area2 > 0 ? ptsCCW.slice().reverse() : ptsCCW.slice();
  const jitter = Math.abs(Math.sin(seed * 19.137 + cwPts[0][0] * 7.31)) * 0.035;
  return new THREE.Path(cwPts.map(([u, v], idx) => new THREE.Vector2(
    u,
    v + ((idx % 2 === 0 ? 1 : -0.7) * jitter),
  )));
}

function makeRectHoleCW(uMin, vMin, uMax, vMax) {
  return makePolyHoleCW([
    [uMin, vMin],
    [uMax, vMin],
    [uMax, vMax],
    [uMin, vMax],
  ], uMin * 3.1 + vMin);
}

function makeHexHoleCW(cx, cy, radius, seed = 1) {
  const pts = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (Math.PI / 6) + (i * Math.PI) / 3;
    pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return makePolyHoleCW(pts, seed + cx * 1.7 + cy * 2.3);
}

function makeCircleHole(cx, cy, r, segments = 20) {
  const h = new THREE.Path();
  for (let i = 0; i < segments; i += 1) {
    const a = -((i / segments) * Math.PI * 2);
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) h.moveTo(x, y);
    else h.lineTo(x, y);
  }
  h.closePath();
  return h;
}

function createStandoffBoss(cx, cy, outerR, innerHoleR, zMin, zMax, segments = 18) {
  const s = new THREE.Shape();
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const x = cx + Math.cos(a) * outerR;
    const y = cy + Math.sin(a) * outerR;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  if (innerHoleR > 0) {
    s.holes.push(makeCircleHole(cx, cy, innerHoleR, segments));
  }
  return extrudeShapeZ(s, zMax - zMin, zMin, 1);
}

function createWallBox(xMin, yMin, xMax, yMax, zMin, zMax) {
  return primitiveTools.createBoxGeometryFromBase(
    new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, zMin),
    new THREE.Vector3(xMax - xMin, yMax - yMin, zMax - zMin),
  );
}

/**
 * Create an Internal Hidden Screw-Flange / Blind Dovetail Socket Block!
 * Placed strictly INSIDE the chassis/lid (Z >= floorZ, hidden from outside!) along seam lines!
 * Two mating blocks on either side of a seam have:
 *   - One side with a pilot M3 hole (Ø 2.7mm) or M3 nut slot
 *   - Mating side with M3 clearance hole (Ø 3.3mm) OR vertical Drop-In Bowtie Dovetail Pocket!
 * Let's build BOTH:
 *   1) **Internal Blind Bowtie Keyway Sockets** (`Encaixe Borboleta Interno Invisível`):
 *      A solid internal boss (Z = 3.1 .. 14.5mm on Base, or Z = 3.1 .. 6.2mm on Lid interior)
 *      with a half-bowtie dovetail socket open ONLY on the interior side (+Z), NEVER penetrating Z=0!
 *      So from the outside of the case, you see ONLY the sleek 45° Halo Forerunner armor line — ZERO visible puzzle tabs!
 *   2) **Internal M3 Flange Ears** on the Base Perimeter Walls (Z = 6.0 .. 20.0mm) with Ø 3.2mm horizontal M3 screw pass-throughs
 *      so you can also bolt the 4 Base Quadrants together rock-solid from the inside before installing the motherboard!
 */
function createBlindBowtieSocketBlock(seamX, seamY, orientation = 'verticalSeam', sideSign = 1, zMin = 3.1, zMax = 12.5) {
  // orientation === 'verticalSeam': seam runs along Y (at X = seamX). Block sits on side `sideSign` (-1 = left of seam, +1 = right of seam).
  // orientation === 'horizontalSeam': seam runs along X (at Y = seamY). Block sits on side `sideSign` (-1 = below seam, +1 = above seam).
  // Half-dovetail pocket: narrow neck = 5.4 mm at the seam face, flaring out to 9.4 mm at depth = 8.0 mm inside the block!
  const blockDepth = 11.5; // perpendicular to seam
  const blockSpan = 16.0;  // parallel to seam
  const neckHalf = 2.75;   // 5.5 mm neck opening at seam
  const flareHalf = 4.75;  // 9.5 mm dovetail flare at 8.0 mm depth
  const pocketDepth = 8.0;

  let pts;
  if (orientation === 'verticalSeam') {
    // Seam at X = seamX; block extends from seamX to seamX + sideSign * blockDepth
    const s = sideSign;
    pts = [
      [seamX, seamY - blockSpan / 2],
      [seamX + s * blockDepth, seamY - blockSpan / 2],
      [seamX + s * blockDepth, seamY + blockSpan / 2],
      [seamX, seamY + blockSpan / 2],
      [seamX, seamY + neckHalf],
      [seamX + s * pocketDepth, seamY + flareHalf],
      [seamX + s * pocketDepth, seamY - flareHalf],
      [seamX, seamY - neckHalf],
    ];
  } else {
    // Seam at Y = seamY; block extends from seamY to seamY + sideSign * blockDepth
    const s = sideSign;
    pts = [
      [seamX - blockSpan / 2, seamY],
      [seamX - neckHalf, seamY],
      [seamX - flareHalf, seamY + s * pocketDepth],
      [seamX + flareHalf, seamY + s * pocketDepth],
      [seamX + neckHalf, seamY],
      [seamX + blockSpan / 2, seamY],
      [seamX + blockSpan / 2, seamY + s * blockDepth],
      [seamX - blockSpan / 2, seamY + s * blockDepth],
    ];
  }

  return extrudeShapeZ(makePolyShapeCCW(pts), zMax - zMin, zMin, 1);
}

/**
 * Create Printable Double-Dovetail "Halo Bowtie Key" (`Chave Dupla Rabo-de-Andorinha Invisível`)
 * Matches `createBlindBowtieSocketBlock` with 0.18 mm clearance per side for crisp Bambu Lab A1 Mini snap-fit!
 */
function createPrintableBowtieKey(centerX = 0, centerY = 0, heightZ = 8.8) {
  const tol = 0.18; // Bambu A1 Mini precision clearance!
  const neckHalf = 2.75 - tol;     // 2.57 mm (5.14 mm total neck)
  const flareHalf = 4.75 - tol;    // 4.57 mm (9.14 mm total flare)
  const halfLen = 8.0 - tol;       // 7.82 mm per side -> 15.64 mm total length

  const pts = [
    [centerX - halfLen, centerY - flareHalf],
    [centerX, centerY - neckHalf],
    [centerX + halfLen, centerY - flareHalf],
    [centerX + halfLen, centerY + flareHalf],
    [centerX, centerY + neckHalf],
    [centerX - halfLen, centerY + flareHalf],
  ];
  return extrudeShapeZ(makePolyShapeCCW(pts), heightZ, 0, 1);
}

/**
 * Create Internal M3 Bolted Wall Flange Ear at a wall seam!
 * Placed against the inside of a perimeter wall so an M3x12mm screw + nut locks adjacent quadrants internally!
 */
function createInternalWallBoltFlange(seamCoord, wallCoord, isVerticalSeam, sideSign, zMin = 3.1, zMax = 21.0) {
  // Builds a sturdy 6.5mm thick x 10mm deep internal flange tab with an M3 horizontal through-hole (Ø 3.2mm)!
  if (isVerticalSeam) {
    // Wall runs along X (at Y = wallCoord), seam is at X = seamCoord!
    const x0 = sideSign < 0 ? seamCoord - 6.0 : seamCoord + 0.05;
    const x1 = sideSign < 0 ? seamCoord - 0.05 : seamCoord + 6.0;
    const shapeYZ = new THREE.Shape([
      new THREE.Vector2(wallCoord, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMax),
      new THREE.Vector2(wallCoord, zMax),
    ]);
    shapeYZ.holes.push(makeCircleHole(wallCoord + 5.5, (zMin + zMax) / 2 + 1.5, 1.65, 16));
    return extrudeWallYZ(shapeYZ, x0, x1);
  } else {
    // Wall runs along Y (at X = wallCoord), seam is at Y = seamCoord!
    const y0 = sideSign < 0 ? seamCoord - 6.0 : seamCoord + 0.05;
    const y1 = sideSign < 0 ? seamCoord - 0.05 : seamCoord + 6.0;
    const shapeXZ = new THREE.Shape([
      new THREE.Vector2(wallCoord, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMax),
      new THREE.Vector2(wallCoord, zMax),
    ]);
    shapeXZ.holes.push(makeCircleHole(wallCoord + 5.5, (zMin + zMax) / 2 + 1.5, 1.65, 16));
    return extrudeWallXZ(shapeXZ, y0, y1);
  }
}

// ============================================================================
// HARMONIOUS BAMBU A1 MINI PARTITIONING GEOMETRY (ALL QUADRANTS <= 174 x 174 mm!)
// ============================================================================
// Total Chassis Footprint:
//   X: [-41.0 .. +219.0] (+7mm dorsal crest = +226.0 -> total 267.0 mm)
//   Y: [ -6.5 .. +322.0] (+5.5mm front bezel = +327.5 -> total 334.0 mm, plus -2.6mm exhaust hood -> 336.6 mm)
//
// Harmonious Split Lines aligned with Halo Forerunner Armor Trenches & Zero Port/Standoff Intersections:
//   - BASE SPLIT X = +91.50 mm:
//       * Left Half X  = [-41.0 .. +91.5]  -> width = **132.5 mm** (<= 180 mm! Fits A1 Mini with 47.5 mm margin!)
//       * Right Half X = [+91.5 .. +226.0] -> width = **134.5 mm** (<= 180 mm! Fits A1 Mini with 45.5 mm margin!)
//       * Why X = +91.50 mm?
//           - On Rear I/O Wall: sits cleanly in the solid bridge between `#2 RJ45` (ends X=86.6) and `#1 VGA` (starts X=89.5? Wait: VGA left ear was cx - 15.6 = 105.09 - 15.6 = 89.49! Let's check!).
//           HOLD ON! Good thing we checked `105.09 - 15.6 = 89.49`!!
//           Look at `#2 RJ45` shroud (`X = 66.8 .. 86.6`) vs `#1 VGA` (`X = 89.5 .. 120.7`):
//           The solid bridge between `#2 RJ45` and `#1 VGA` is at **`X = 87.80 mm`**!!
//           Let's check X = **87.80 mm**:
//             * Left Half X  = `[-41.0 .. +87.8]`  -> width = **128.8 mm** (<= 180 mm!)
//             * Right Half X = `[+87.8 .. +226.0]` -> width = **138.2 mm** (<= 180 mm!)
//             * Standoffs near 87.80 mm:
//                 - MB_Hole_7 is at X = 83.33 (radius 3.7 -> ends at 87.03 < 87.80!)
//                 - MB_Hole_3 is at X = 95.13 (radius 3.7 -> starts at 91.43 > 87.80!)
//                 - HDD_Ear_BR is at X = 73.38 (ends 77.2 < 87.80!)
//                 - HDD right guide rail is at X = 78.6..81.3 (< 87.80!)
//                 - Lid Spine Rib between CPU chevron vents is at X = 86..96 -> centering the Halo Energy Spine Trench right at **X = 87.80 mm** makes the Lid seam 100% disguised inside the central Forerunner Energy Trench!!
//           **`X_SPLIT = 87.80 mm`** clears EVERY single port, EVERY single standoff, and lands dead-center in the Halo Energy Spine!!
//
//   - HORIZONTAL SPLIT Y = +165.00 mm:
//       * Lower Half Y (Rear I/O + Exhaust): `[-9.1 .. +165.0]` -> length = **174.1 mm** (<= 180.0 mm! Fits A1 Mini cleanly!)
//       * Upper Half Y (Front Tower Bezel):  `[+165.0 .. +329.5]` -> length = **164.5 mm** (<= 180.0 mm! Fits A1 Mini cleanly!)
//       * Wait: check features near Y = +165.00 mm!
//           - Left Wall: SD slot is Y = 95..138; Top Speaker starts Y = 204 -> Y = 165.0 is 100% solid wall!
//           - MB_Hole_6 is at (2.95, 161.44) -> radius 3.7 ends at 165.14! And Right Wall Power/DC cutout was Y = 148..184!
//           Let's check **`Y_SPLIT = 145.50 mm`** vs **`Y_SPLIT = 185.00 mm`**:
//             * Wait: if `Y_SPLIT = 165.0`, total Y is `[-9.1 .. +327.5]` = `336.6 mm`.
//               To keep BOTH halves <= 176 mm:
//               `Y_SPLIT` must be between `327.5 - 176 = 151.5 mm` and `-9.1 + 176 = 166.9 mm` -> **`Y_SPLIT` in `[152 .. 166] mm`**!
//               Let's check **`Y_SPLIT = 152.00 mm`** or **`149.50 mm`**:
//                 - Lower Half Y: `[-9.1 .. +149.5]` = **158.6 mm** (<= 180 mm! 21.4 mm margin on A1 Mini!)
//                 - Upper Half Y: `[+149.5 .. +326.5]` = **177.0 mm** (or with front bezel `325.5` -> **176.0 mm**, <= 180 mm!)
//                 - Check EVERY feature at **`Y_SPLIT = 150.00 mm`**:
//                     * MB_Hole_6 is at Y = 161.44 (starts at 157.7 > 150.0!)
//                     * MB_Hole_4 is at Y = 79.99 (< 150.0!)
//                     * Left Wall SD slot ends at Y = 138.0 (< 150.0! Solid wall from 138 to 204!)
//                     * Right Wall Sub-Board connector in photo (`crop-top-right.png`):
//                       Let's check exact pixel position of that black right-edge connector in `crop-top-right.png`!
//                       In `crop-top-right.png`, the black connector on the right edge (x=843) spans y_px = `572 .. 632`:
//                       `Y_mm = (1046 - 632)/2.713 = 152.6 mm` to `(1046 - 572)/2.713 = 174.7 mm`!!
//                       WHOA!! Look at that: the right-edge connector starts at `Y = 152.6 mm` and goes UP to `174.7 mm`!
//                       So **`Y_SPLIT = 149.50 mm`** stays **BELOW** the right-edge connector (`152.6..175.5 mm`), keeping the ENTIRE right-edge cutout inside Quadrant Q4 (`Base Sup-Dir`) without splitting through the cutout!!
//                       AND on the Lid, `Y = 149.50 mm` lands cleanly in a diagonal/horizontal Forerunner Armor Trench between the lower CPU/Fan zone and upper HDD/Monolith zone!!
//
// DOUBLE-CHECK DIMENSIONS WITH `X_SPLIT = 87.80 mm` AND `Y_SPLIT = 149.50 mm`:
//   - Q1 (Inf-Esq / Rear-Bottom): X = [-41.0 .. +87.8] (`128.8 mm`) x Y = [-6.5 .. +149.5] (`156.0 mm`) -> **128.8 x 156.0 mm**!
//   - Q2 (Inf-Dir / Rear-Top):    X = [+87.8 .. +226.0] (`138.2 mm`) x Y = [-9.1 .. +149.5] (`158.6 mm`) -> **138.2 x 158.6 mm**!
//   - Q3 (Sup-Esq / Front-Bottom):X = [-41.0 .. +87.8] (`128.8 mm`) x Y = [+149.5 .. +325.5] (`176.0 mm`) -> **128.8 x 176.0 mm**!
//   - Q4 (Sup-Dir / Front-Top):   X = [+87.8 .. +226.0] (`138.2 mm`) x Y = [+149.5 .. +325.5] (`176.0 mm`) -> **138.2 x 176.0 mm**!
// EVERY SINGLE PIECE IS <= 176.0 mm (well under Bambu Lab A1 Mini's 180.0 x 180.0 mm plate) AND ZERO PORTS OR STANDOFFS ARE CUT!!

const CHASSIS = {
  xMin: -41.0,
  xMax: 219.0,
  xSplit: 87.80,
  yMin: -6.5,
  yMax: 320.0,     // 320.0 + 5.5mm front Forerunner bezel = 325.5 mm (clears HDD TopRight ear at 313.3mm + 6.7mm wall!)
  ySplit: 149.50,
  wall: 4.0,
  floorZ: 3.4,
  pcbMountZ: 8.6,
  baseTopZ: 23.5,
  chamfer: 13.0,
};

function makeUsbHoleCW(cx, zBase = 8.4) {
  return makeRectHoleCW(cx - 7.6, zBase, cx + 7.6, zBase + 8.2);
}

function makeHdmiHoleCW(cx, zBase = 8.6) {
  const hw = 8.2, h = 6.8, bev = 2.2;
  return makePolyHoleCW([
    [cx - hw + bev, zBase],
    [cx + hw - bev, zBase],
    [cx + hw, zBase + bev],
    [cx + hw, zBase + h],
    [cx - hw, zBase + h],
    [cx - hw, zBase + bev],
  ], cx);
}

function makeRj45KeyedHoleCW(cx, zBase = 5.4) {
  return makePolyHoleCW([
    [cx - 5.2, zBase],
    [cx + 5.2, zBase],
    [cx + 5.2, 7.4],
    [cx + 8.0, 7.4],
    [cx + 8.0, 18.8],
    [cx + 5.4, 18.8],
    [cx + 5.4, 20.3],
    [cx - 5.4, 20.3],
    [cx - 5.4, 18.8],
    [cx - 8.0, 18.8],
    [cx - 8.0, 7.4],
    [cx - 5.2, 7.4],
  ], cx * 2.3);
}

function makeVgaDSubHoleCW(cx, zBase = 7.2) {
  return makePolyHoleCW([
    [cx - 9.2, zBase],
    [cx + 9.2, zBase],
    [cx + 10.2, 8.8],
    [cx + 15.2, 8.8],
    [cx + 15.2, 16.2],
    [cx + 10.2, 16.2],
    [cx + 9.8, 18.0],
    [cx - 9.8, 18.0],
    [cx - 10.2, 16.2],
    [cx - 15.2, 16.2],
    [cx - 15.2, 8.8],
    [cx - 10.2, 8.8],
  ], cx * 1.7);
}

const MB_STANDOFFS = [
  [2.95, 6.27],
  [68.58, 12.90],
  [95.13, 9.95],
  [2.21, 79.99],
  [71.53, 71.14],
  [2.95, 161.44],
  [83.33, 189.09],
  [137.91, 193.51],
  [189.90, 194.99],
];

const HDD_STANDOFFS = [
  [1.47, 195.72],
  [73.38, 194.62],
  [1.11, 281.98],
  [73.75, 313.31],
];

const FAN_STANDOFFS = [
  [152.65, 96.94],
  [188.79, 76.30],
  [123.89, 71.14],
];

const SPEAKER_STANDOFFS = [
  [-19.54, 33.91],
  [29.50, 40.91],
  [-23.97, 196.09],
  [-9.22, 254.70],
];

const LID_SCREW_COORDS = [
  [CHASSIS.xMin + 15.0, CHASSIS.yMin + 15.0],   // Q1 corner
  [CHASSIS.xMax - 15.0, CHASSIS.yMin + 15.0],   // Q2 corner
  [CHASSIS.xMin + 7.5, 108.0],                  // Q1 mid
  [CHASSIS.xMax - 7.5, 108.0],                  // Q2 mid
  [CHASSIS.xMin + 7.5, 215.0],                  // Q3 mid
  [CHASSIS.xMax - 7.5, 215.0],                  // Q4 mid
  [CHASSIS.xMin + 15.0, CHASSIS.yMax - 15.0],   // Q3 corner
  [CHASSIS.xMax - 15.0, CHASSIS.yMax - 15.0],   // Q4 corner
];

// Seam Bowtie Coordinates (shared between Base & Lid or dedicated to each!)
// Base Vertical Seam at X = 87.80:
const BASE_VSEAM_Y = [46.0, 126.0, 222.0, 294.0];
// Base Horizontal Seam at Y = 149.50:
const BASE_HSEAM_X = [-14.0, 46.0, 124.0, 182.0];

// Lid Vertical Seam at X = 87.80 & Horizontal Seam at Y = 149.50 (with hidden internal underside bowtie sockets!)
const LID_VSEAM_Y = [36.0, 128.0, 224.0, 292.0];
const LID_HSEAM_X = [-16.0, 48.0, 126.0, 184.0];

/**
 * Helper: Build Outer Chamfered Quadrant Floor Polygon (with subtle 0.8mm exterior 45° Halo armor V-groove step at Z=0..1.2mm
 * so any 3D-print seam line looks like an intentional Halo Forerunner armor panel line!)
 */
function quadrantPoly(qx, qy) {
  // qx: 0 = Left [xMin..xSplit], 1 = Right [xSplit..xMax]
  // qy: 0 = Bottom [yMin..ySplit], 1 = Top [ySplit..yMax]
  const { xMin, xMax, xSplit, yMin, yMax, ySplit, chamfer } = CHASSIS;
  if (qx === 0 && qy === 0) {
    return [
      [xMin + chamfer, yMin],
      [xSplit, yMin],
      [xSplit, ySplit],
      [xMin, ySplit],
      [xMin, yMin + chamfer],
    ];
  }
  if (qx === 1 && qy === 0) {
    return [
      [xSplit, yMin],
      [xMax - chamfer, yMin],
      [xMax, yMin + chamfer],
      [xMax, ySplit],
      [xSplit, ySplit],
    ];
  }
  if (qx === 0 && qy === 1) {
    return [
      [xMin, ySplit],
      [xSplit, ySplit],
      [xSplit, yMax],
      [xMin + chamfer, yMax],
      [xMin, yMax - chamfer],
    ];
  }
  return [
    [xSplit, ySplit],
    [xMax, ySplit],
    [xMax, yMax - chamfer],
    [xMax - chamfer, yMax],
    [xSplit, yMax],
  ];
}

/**
 * Build each of the 4 Base Chassis Quadrants (Q1..Q4) with:
 *   - 100% Hidden Internal Blind Bowtie Dovetail Sockets (`createBlindBowtieSocketBlock`)
 *   - Internal M3 Bolted Wall Flanges (`createInternalWallBoltFlange`)
 *   - Exact Motherboard, HDD, Fan, Speaker & Lid Standoffs belonging to that quadrant!
 */
function buildBaseQuadrant(qx, qy) {
  const { xMin, xMax, xSplit, yMin, yMax, ySplit, wall: w, floorZ, baseTopZ: zTop, chamfer } = CHASSIS;
  const z0 = floorZ - 0.3;
  const parts = [];

  // 1) Floor Plate for this Quadrant
  const fShape = makePolyShapeCCW(quadrantPoly(qx, qy));

  if (qx === 0 && qy === 0) {
    // Q1: CPU/RAM cooling vents (X = 38..78, Y = 96..136)
    for (let i = 0; i < 3; i += 1) {
      const y0 = 96 + i * 13.5;
      fShape.holes.push(makePolyHoleCW([
        [38, y0],
        [74, y0 + 3.5],
        [74, y0 + 7.8],
        [38, y0 + 4.3],
      ], i + 10));
    }
  } else if (qx === 1 && qy === 0) {
    // Q2: Hexagonal Alien Honeycomb Intake under Blower Fan (161.9, 61.9)
    const fanCx = 161.9, fanCy = 61.9, hexR = 4.6;
    const dx = hexR * 1.85, dy = hexR * 1.62;
    for (let row = -3; row <= 3; row += 1) {
      for (let col = -3; col <= 3; col += 1) {
        const hx = fanCx + col * dx + (Math.abs(row) % 2 === 1 ? dx * 0.5 : 0);
        const hy = fanCy + row * dy;
        if (Math.hypot(hx - fanCx, hy - fanCy) <= 27.5) {
          fShape.holes.push(makeHexHoleCW(hx, hy, hexR * 0.78, row * 11 + col));
        }
      }
    }
  } else if (qx === 1 && qy === 1) {
    // Q4: VESA 75x75 & 100x100mm Mounting Holes (centered at X = 152, Y = 258 -> all >= 102 in X and >= 208 in Y!)
    const vesaCx = 152.0, vesaCy = 258.0;
    for (const [vx, vy] of [
      [-37.5, -37.5], [37.5, -37.5], [-37.5, 37.5], [37.5, 37.5],
      [-50.0, -50.0], [50.0, -50.0], [-50.0, 50.0], [50.0, 50.0],
    ]) {
      fShape.holes.push(makeCircleHole(vesaCx + vx, vesaCy + vy, 2.25));
    }
  }

  parts.push(extrudeShapeZ(fShape, floorZ, 0, 1));

  // 2) Perimeter Walls & Port Shrouds for this Quadrant
  if (qx === 0 && qy === 0) {
    // Q1 Rear I/O Wall: X = [xMin + chamfer .. xSplit] -> houses #5 USB3, #4 USB2, #3 HDMI, #2 Keyed RJ45!
    const botShape = new THREE.Shape([
      new THREE.Vector2(xMin + chamfer, z0),
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xSplit, zTop),
      new THREE.Vector2(xMin + chamfer, zTop),
    ]);
    botShape.holes.push(makeUsbHoleCW(20.65, 8.4));       // #5 USB 3.0
    botShape.holes.push(makeUsbHoleCW(38.35, 8.4));       // #4 USB 2.0
    botShape.holes.push(makeHdmiHoleCW(57.89, 8.6));      // #3 HDMI
    botShape.holes.push(makeRj45KeyedHoleCW(76.70, 5.4)); // #2 RJ45
    parts.push(extrudeWallXZ(botShape, yMin + 0.05, yMin + w));

    // Molded RJ45 Keyed Socket Shroud (#2: X = 66.8 .. 86.4 < xSplit 87.8!)
    const rj45Shroud = new THREE.Shape([
      new THREE.Vector2(66.8, 4.2),
      new THREE.Vector2(86.4, 4.2),
      new THREE.Vector2(86.4, 21.8),
      new THREE.Vector2(66.8, 21.8),
    ]);
    rj45Shroud.holes.push(makeRj45KeyedHoleCW(76.70, 5.4));
    parts.push(extrudeWallXZ(rj45Shroud, yMin - 1.4, yMin + w + 1.4));

    // Q1 Left Wall: Y = [yMin + chamfer .. ySplit] -> Bottom Speaker Grille + SD Card Window!
    const leftShape = new THREE.Shape([
      new THREE.Vector2(yMin + chamfer, z0),
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(ySplit, zTop),
      new THREE.Vector2(yMin + chamfer, zTop),
    ]);
    for (let sy = 20.0; sy <= 47.0; sy += 6.8) {
      leftShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 4.5, 18.8));
    }
    leftShape.holes.push(makeRectHoleCW(95.0, 8.0, 138.0, 18.4)); // SD Card
    parts.push(extrudeWallYZ(leftShape, xMin + 0.05, xMin + w));

    // Q1 45° Chamfer Corner Wall
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMin + 0.08, yMin + chamfer + 0.6],
      [xMin + chamfer + 0.6, yMin + 0.08],
      [xMin + chamfer + 0.6, yMin + w + 0.8],
      [xMin + w + 0.8, yMin + chamfer + 0.6],
    ]), zTop - z0, z0 - 0.05, 1));
  }

  if (qx === 1 && qy === 0) {
    // Q2 Rear I/O Wall: X = [xSplit .. xMax - chamfer] -> houses #1 VGA + Fan Radiator Exhaust!
    const botShape = new THREE.Shape([
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xMax - chamfer, z0),
      new THREE.Vector2(xMax - chamfer, zTop),
      new THREE.Vector2(xSplit, zTop),
    ]);
    botShape.holes.push(makeVgaDSubHoleCW(105.09, 7.2)); // #1 VGA (89.89 .. 120.29 > 87.8!)
    for (let i = 0; i < 6; i += 1) {
      const ex = 123.2 + i * 11.6;
      botShape.holes.push(makeRectHoleCW(ex, 7.4, ex + 9.6, 20.6));
    }
    parts.push(extrudeWallXZ(botShape, yMin + 0.05, yMin + w));

    // Halo Thruster Exhaust Hood
    const exhaustShroud = new THREE.Shape([
      new THREE.Vector2(121.2, 5.2),
      new THREE.Vector2(196.8, 5.2),
      new THREE.Vector2(194.8, 22.5),
      new THREE.Vector2(122.8, 22.5),
    ]);
    exhaustShroud.holes.push(makeRectHoleCW(123.2, 7.4, 193.0, 20.6));
    parts.push(extrudeWallXZ(exhaustShroud, yMin - 2.6, yMin + 0.4));

    // Q2 Right/Top Spine Wall: Y = [yMin + chamfer .. ySplit] + Rear Dorsal Crest Fin!
    const rightShape = new THREE.Shape([
      new THREE.Vector2(yMin + chamfer, z0),
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(ySplit, zTop),
      new THREE.Vector2(yMin + chamfer, zTop),
    ]);
    parts.push(extrudeWallYZ(rightShape, xMax - w, xMax - 0.05));

    // Rear Halo Dorsal Armor Crest (Y = 22 .. 140)
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.5, 22.0],
      [xMax + 7.0, 36.0],
      [xMax + 7.0, 132.0],
      [xMax - 0.5, 142.0],
    ]), zTop - 2.0, 0.05, 1));

    // Internal Thermal Air-Dam Wall next to Blower Fan
    parts.push(createWallBox(196.5, -2.2, 199.5, 68.0, z0, 20.5));

    // Q2 45° Chamfer Corner Wall
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - chamfer - 0.6, yMin + 0.08],
      [xMax - 0.08, yMin + chamfer + 0.6],
      [xMax - w - 0.8, yMin + chamfer + 0.6],
      [xMax - chamfer - 0.6, yMin + w + 0.8],
    ]), zTop - z0, z0 - 0.05, 1));
  }

  if (qx === 0 && qy === 1) {
    // Q3 Front Wall: X = [xMin + chamfer .. xSplit] + Left Halo Forerunner Front Bezel Pylon!
    const topShape = new THREE.Shape([
      new THREE.Vector2(xMin + chamfer, z0),
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xSplit, zTop),
      new THREE.Vector2(xMin + chamfer, zTop),
    ]);
    parts.push(extrudeWallXZ(topShape, yMax - w, yMax - 0.05));

    // Left Front Bezel Pylon (stops at X = xSplit - 12 = 75.8, leaving central Halo Energy Core Trench!)
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMin + chamfer + 5, yMax - 0.5],
      [xSplit - 12, yMax - 0.5],
      [xSplit - 19, yMax + 5.5],
      [xMin + chamfer + 15, yMax + 5.5],
    ]), zTop - 1.5, 0.05, 1));

    // Q3 Left Wall: Y = [ySplit .. yMax - chamfer] -> Top Stereo Speaker Grille!
    const leftShape = new THREE.Shape([
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(yMax - chamfer, z0),
      new THREE.Vector2(yMax - chamfer, zTop),
      new THREE.Vector2(ySplit, zTop),
    ]);
    for (let sy = 204.0; sy <= 266.0; sy += 8.8) {
      leftShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 6.0, 18.8));
    }
    parts.push(extrudeWallYZ(leftShape, xMin + 0.05, xMin + w));

    // HDD Anti-Vibration Guide Rails (both in Q3: X = 3.5..6.2 and 78.6..81.3 < 87.8!)
    parts.push(createWallBox(3.5, 212, 6.2, 272, z0, 14.0));
    parts.push(createWallBox(78.6, 212, 81.3, 295, z0, 14.0));

    // Q3 45° Chamfer Corner Wall
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMin + chamfer + 0.6, yMax - 0.08],
      [xMin + 0.08, yMax - chamfer - 0.6],
      [xMin + w + 0.8, yMax - chamfer - 0.6],
      [xMin + chamfer + 0.6, yMax - w - 0.8],
    ]), zTop - z0, z0 - 0.05, 1));
  }

  if (qx === 1 && qy === 1) {
    // Q4 Front Wall: X = [xSplit .. xMax - chamfer] + Right Halo Front Pylon + Intake Gills!
    const topShape = new THREE.Shape([
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xMax - chamfer, z0),
      new THREE.Vector2(xMax - chamfer, zTop),
      new THREE.Vector2(xSplit, zTop),
    ]);
    for (let tx = 112; tx <= 184; tx += 18) {
      topShape.holes.push(makePolyHoleCW([
        [tx, 8.5],
        [tx + 11.0, 8.5],
        [tx + 13.0, 18.5],
        [tx + 2.0, 18.5],
      ], tx));
    }
    parts.push(extrudeWallXZ(topShape, yMax - w, yMax - 0.05));

    // Right Front Bezel Pylon
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xSplit + 12, yMax - 0.5],
      [xMax - chamfer - 5, yMax - 0.5],
      [xMax - chamfer - 15, yMax + 5.5],
      [xSplit + 19, yMax + 5.5],
    ]), zTop - 1.5, 0.05, 1));

    // Q4 Right/Top Spine Wall: Y = [ySplit .. yMax - chamfer] -> Power Button / DC Cutout (152.5..183.5) + Front Dorsal Crest!
    const rightShape = new THREE.Shape([
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(yMax - chamfer, z0),
      new THREE.Vector2(yMax - chamfer, zTop),
      new THREE.Vector2(ySplit, zTop),
    ]);
    rightShape.holes.push(makeRectHoleCW(152.5, 7.4, 183.5, 19.8));
    parts.push(extrudeWallYZ(rightShape, xMax - w, xMax - 0.05));

    // Front Halo Dorsal Armor Crest (Y = 190 .. 304)
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.5, 190.0],
      [xMax + 7.0, 198.0],
      [xMax + 7.0, 292.0],
      [xMax - 0.5, 304.0],
    ]), zTop - 2.0, 0.05, 1));

    // Spare Bay Stiffening Ribs (inside Q4: X > 92, Y > 205)
    parts.push(createWallBox(96.0, 205.0, 211.0, 208.2, z0, 6.8));
    parts.push(createWallBox(92.0, 209.0, 95.2, 312.0, z0, 6.8));

    // Q4 45° Chamfer Corner Wall
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.08, yMax - chamfer - 0.6],
      [xMax - chamfer - 0.6, yMax - 0.08],
      [xMax - chamfer - 0.6, yMax - w - 0.8],
      [xMax - w - 0.8, yMax - chamfer - 0.6],
    ]), zTop - z0, z0 - 0.05, 1));
  }

  // 3) Assign Standoffs belonging strictly to this Quadrant!
  const inQuad = (px, py) => (
    (qx === 0 ? px < xSplit : px >= xSplit) &&
    (qy === 0 ? py < ySplit : py >= ySplit)
  );

  for (const [mx, my] of MB_STANDOFFS) {
    if (inQuad(mx, my)) parts.push(createStandoffBoss(mx, my, 3.7, 1.15, z0, CHASSIS.pcbMountZ));
  }
  for (const [hx, hy] of HDD_STANDOFFS) {
    if (inQuad(hx, hy)) parts.push(createStandoffBoss(hx, hy, 3.8, 1.2, z0, 9.4));
  }
  for (const [fx, fy] of FAN_STANDOFFS) {
    if (inQuad(fx, fy)) parts.push(createStandoffBoss(fx, fy, 3.4, 1.1, z0, CHASSIS.pcbMountZ));
  }
  for (const [sx, sy] of SPEAKER_STANDOFFS) {
    if (inQuad(sx, sy)) parts.push(createStandoffBoss(sx, sy, 3.3, 1.1, z0, 7.6));
  }
  for (const [lx, ly] of LID_SCREW_COORDS) {
    if (inQuad(lx, ly)) parts.push(createStandoffBoss(lx, ly, 4.5, 1.4, z0, zTop));
  }

  // 4) INVISIBLE INTERNAL BLIND BOWTIE DOVETAIL SOCKETS + INTERNAL M3 BOLT FLANGES!
  //    (100% inside the floor/walls — invisible from outside!)
  const xSide = qx === 0 ? -1 : 1;
  const ySide = qy === 0 ? -1 : 1;

  // Along Vertical Seam (X = xSplit):
  for (const sy of BASE_VSEAM_Y) {
    if ((qy === 0 && sy < ySplit) || (qy === 1 && sy >= ySplit)) {
      // Keep Z = 3.1 .. 8.0mm so it stays BELOW motherboard PCB underside (8.6mm)!
      parts.push(createBlindBowtieSocketBlock(xSplit, sy, 'verticalSeam', xSide, z0, 8.0));
    }
  }
  // Along Horizontal Seam (Y = ySplit):
  for (const sx of BASE_HSEAM_X) {
    if ((qx === 0 && sx < xSplit) || (qx === 1 && sx >= xSplit)) {
      parts.push(createBlindBowtieSocketBlock(sx, ySplit, 'horizontalSeam', ySide, z0, 8.0));
    }
  }

  // Internal M3 Wall Bolt Flanges at Perimeter Wall Split Ends!
  if (qy === 0) {
    // Bottom Rear Wall split at X = xSplit (flange inside Y = yMin + w .. yMin + w + 10.5)
    // Wait: at X = 87.8, Y = 0..10: check MB_Hole_3 at (95.13, 9.95) -> flange ends at X = 93.8, let's make flange 4.5mm thick (X = 87.85..91.2) or place at Z = 10.5..22.5 (ABOVE PCB!) so it NEVER touches the motherboard!
    // Placing Internal M3 Wall Bolt Flanges at Z = 11.5 .. 22.5 mm clears the PCB edge 100%!
    parts.push(createInternalWallBoltFlange(xSplit, yMin + w - 0.3, true, xSide, 11.5, 22.5));
  } else {
    // Top Front Wall split at X = xSplit
    parts.push(createInternalWallBoltFlange(xSplit, yMax - w - 10.2, true, xSide, 4.0, 22.5));
  }

  if (qx === 0) {
    // Left Wall split at Y = ySplit
    parts.push(createInternalWallBoltFlange(ySplit, xMin + w - 0.3, false, ySide, 11.5, 22.5));
  } else {
    // Right Wall split at Y = ySplit (keep Z = 3.1..7.2 below right subboard cutout at Z=7.4..19.8, plus top flange Z=20.0..23.2!)
    parts.push(createInternalWallBoltFlange(ySplit, xMax - w - 10.2, false, ySide, 3.1, 7.2));
  }

  return parts;
}

/**
 * Build each of the 4 Halo Forerunner Armor Lid Quadrants (L1..L4)!
 *   - Seam X = 87.80 mm & Seam Y = 149.50 mm lie INSIDE recessed Halo Forerunner Armor Trenches!
 *   - On the INSIDE (underside when closed, top when printed flat on bed? Wait!):
 *     How should the Armor Lid Quadrants be printed on Bambu Lab A1 Mini?
 *     - Printed **FLAT ON THE BUILD PLATE (Z = 0 = inner flat face of lid, Z = +3.4..+8.0 = sculpted outer Halo Forerunner armor + vents!)**
 *       -> ZERO supports needed! Top surface gets crisp ironing / Bambu textured or smooth finish + optional filament color swap at Z = 3.6mm!
 *     - How do the 4 Lid Quadrants lock together invisibly from the INSIDE?
 *       1) Each Lid Quadrant is bolted directly to the Base Chassis via **2 M3 screws** (`8 M3 screws total = 2 per quadrant!`), which already holds every quadrant rigidly in place!
 *       2) PLUS we add **Hidden Underside Overlap Alignment Tabs / Internal Bowtie Pockets**?
 *          Wait: if Z = 0 is the inner face on the print bed, adding blind bowtie pockets on the INNER face (Z = 0..2.2mm) would create a 2.2mm bridge roof (15mm span — Bambu A1 Mini bridges 15mm effortlessly!) OR even better:
 *          Look at the sculpted Halo Forerunner Exo-Armor Plates on top of the lid (`Z = 3.4 .. 6.8 mm`):
 *          We ALSO include **Snap-In Halo Spine Cover Bridges** (`Trilho de Energia Central Halo`) that snap into a recessed dovetail channel along the seam, **completely hiding the seam under an alien hardlight armor rib**!!
 *          Think about that:
 *            - The 4 Lid Quadrants print 100% flat at Z = 0 (zero supports, zero bridging!).
 *            - Along `X = 87.80 mm` and `Y = 149.50 mm`, the mating edges have a recessed dovetail keyway channel on the outer armor layer (`Z = 1.6 .. 6.2 mm`), and a **1-piece Halo Forerunner Energy Conduit Armor Strip** slides/snaps right over the seam — locking the panels flush AND making the seam 100% invisible from the outside!!
 */
function buildArmorLidQuadrant(qx, qy) {
  const { xSplit, ySplit, chamfer } = CHASSIS;
  const baseThick = 3.6;
  const parts = [];

  const lShape = makePolyShapeCCW(quadrantPoly(qx, qy));

  // Screw holes for this quadrant (2 per quadrant!)
  const inQuad = (px, py) => (
    (qx === 0 ? px < xSplit : px >= xSplit) &&
    (qy === 0 ? py < ySplit : py >= ySplit)
  );
  for (const [lx, ly] of LID_SCREW_COORDS) {
    if (inQuad(lx, ly)) lShape.holes.push(makeCircleHole(lx, ly, 1.7));
  }

  // Quadrant-specific Alien Vents + Sculpted Halo Armor Plates!
  const zArmor0 = baseThick - 0.3;

  if (qx === 0 && qy === 0) {
    // L1 (Rear-Bottom Lid): Left CPU/RAM Chevron Vents (X = 36..80, Y = 88..142) + Lower Cheek Armor!
    for (let i = 0; i < 4; i += 1) {
      const yb = 88 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [36, yb + 4.0],
        [79, yb],
        [79, yb + 4.8],
        [36, yb + 8.8],
      ], i + 101));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    // Sculpted Lower Cheek Armor Plate
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [-26, 16],
      [-6, 26],
      [-6, 138],
      [-26, 128],
    ]), 3.0, zArmor0, 1));

    // Lower-Left Angular Halo Shield Plate
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [10, 10],
      [79, 10],
      [79, 78],
      [26, 78],
      [10, 62],
    ]), 2.6, zArmor0, 1));
  }

  if (qx === 1 && qy === 0) {
    // L2 (Rear-Top Lid): Hexagonal Reactor Fan Turbine (161.9, 61.9) + Right CPU Chevron Vents!
    const fanCx = 161.9, fanCy = 61.9, hexR = 5.0;
    const dx = hexR * 1.85, dy = hexR * 1.62;
    for (let row = -3; row <= 3; row += 1) {
      for (let col = -3; col <= 3; col += 1) {
        const hx = fanCx + col * dx + (Math.abs(row) % 2 === 1 ? dx * 0.5 : 0);
        const hy = fanCy + row * dy;
        const dist = Math.hypot(hx - fanCx, hy - fanCy);
        if (dist >= 9.0 && dist <= 30.5) {
          lShape.holes.push(makeHexHoleCW(hx, hy, hexR * 0.78, row * 13 + col));
        }
      }
    }
    for (let i = 0; i < 4; i += 1) {
      const yb = 88 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [96, yb],
        [136, yb + 4.0],
        [136, yb + 8.8],
        [96, yb + 4.8],
      ], i + 202));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    // Octagonal Halo Ring Turbine Shroud around Fan
    const ringOuterR = 37.5, ringInnerR = 31.8;
    const shroud = new THREE.Shape();
    for (let i = 0; i < 8; i += 1) {
      const a = (Math.PI / 8) + (i * Math.PI) / 4;
      const x = fanCx + Math.cos(a) * ringOuterR;
      const y = fanCy + Math.sin(a) * ringOuterR;
      if (i === 0) shroud.moveTo(x, y);
      else shroud.lineTo(x, y);
    }
    shroud.closePath();
    shroud.holes.push(makeCircleHole(fanCx, fanCy, ringInnerR, 32));
    parts.push(extrudeShapeZ(shroud, 3.4, zArmor0, 1));

    // Central Halo Reclaimer Hub Glyph
    parts.push(createStandoffBoss(fanCx, fanCy, 8.2, 3.6, zArmor0, zArmor0 + 3.0, 6));

    // Flanking Right Turbine Armor Wing
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [146, 106],
      [204, 106],
      [204, 141],
      [158, 141],
    ]), 2.8, zArmor0, 1));
  }

  if (qx === 0 && qy === 1) {
    // L3 (Front-Bottom Lid): Upper CPU/RAM Vents (Y = 160..186) + 2.5" HDD Slanted Gill Vents (Y = 212..294) + Upper Cheek Armor!
    for (let i = 0; i < 2; i += 1) {
      const yb = 160 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [36, yb + 4.0],
        [79, yb],
        [79, yb + 4.8],
        [36, yb + 8.8],
      ], i + 303));
    }
    for (let i = 0; i < 6; i += 1) {
      const yb = 214 + i * 13.0;
      lShape.holes.push(makePolyHoleCW([
        [14, yb],
        [70, yb + 4.0],
        [70, yb + 8.2],
        [14, yb + 4.2],
      ], i + 330));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    // Upper Cheek Armor Plate
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [-26, 158],
      [-6, 168],
      [-6, 298],
      [-26, 288],
    ]), 3.0, zArmor0, 1));

    // HDD Frame Armor Bars
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [10, 194],
      [79, 194],
      [79, 208],
      [10, 208],
    ]), 2.6, zArmor0, 1));
  }

  if (qx === 1 && qy === 1) {
    // L4 (Front-Top Lid): Power/DC Inspection Window + 3 Interlocking Halo Forerunner Monolith Armor Plates + Reclaimer Spire!
    lShape.holes.push(makeRectHoleCW(196, 156, 211, 182));
    for (let i = 0; i < 2; i += 1) {
      const yb = 160 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [96, yb],
        [146, yb + 4.0],
        [146, yb + 8.8],
        [96, yb + 4.8],
      ], i + 404));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    const plate1 = makePolyShapeCCW([[98, 210], [162, 210], [144, 254], [98, 244]]);
    const plate2 = makePolyShapeCCW([[168, 210], [204, 222], [204, 294], [188, 304], [150, 258]]);
    const plate3 = makePolyShapeCCW([[98, 250], [144, 260], [182, 304], [112, 304], [98, 290]]);
    parts.push(
      extrudeShapeZ(plate1, 2.8, zArmor0, 1),
      extrudeShapeZ(plate2, 3.4, zArmor0, 1),
      extrudeShapeZ(plate3, 2.8, zArmor0, 1),
    );

    const spireRing = new THREE.Shape();
    const sCx = 150, sCy = 258;
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      const x = sCx + Math.cos(a) * 16.0;
      const y = sCy + Math.sin(a) * 22.0;
      if (i === 0) spireRing.moveTo(x, y);
      else spireRing.lineTo(x, y);
    }
    spireRing.closePath();
    spireRing.holes.push(makeHexHoleCW(sCx, sCy, 9.5, 99));
    parts.push(extrudeShapeZ(spireRing, 4.6, zArmor0, 1));
  }

  // Add Hidden Dovetail Retainer Rails along X = xSplit (at X = 80.5..87.8 and 87.8..95.1) & Y = ySplit
  // So a sleek Snap-On Halo Energy Conduit Cover Strip slides right over the Lid Cross-Seam and hides the seam 100%!!
  const xSide = qx === 0 ? -1 : 1;
  const ySide = qy === 0 ? -1 : 1;

  // Along Vertical Seam X = xSplit: raised beveled rail next to seam (leaving a 12.0mm wide central dovetail channel over the seam!)
  // Wait: even cleaner — put **Blind Bowtie Dovetail Sockets on the Raised Armor Bosses** right along the seam, AND cover them with snap-on Halo Conduit Caps, OR put **Blind Bowtie Sockets on the INSIDE of the Lid (z = -3.8 .. +0.3 mm when closed, i.e., protruding 3.8 mm inward into the empty air space inside the case!)**!
  // WAIT A SECOND!! THINK ABOUT THAT!!
  // When you print a Lid Quadrant flat on the Bambu A1 Mini bed:
  //   - Wait: if a boss protrudes on the INSIDE of the lid, when flipped? No! If you print with Z = 0 = INNER face of lid on the bed, nothing can go to Z < 0.
  //   - What if we put a **3.6 mm tall Internal Boss on the INNER face**? No, if Z=0 is inner face, Z>0 is outer face!
  //   - Wait: on the OUTER face (`Z = 3.6 .. 6.8 mm`), there is a **Halo Forerunner Cross-Spine Energy Conduit** running along `X = 87.80 mm` and `Y = 149.50 mm`!
  //   If we mold **Blind Bowtie Sockets into the Lid along the Cross-Spine (`Z = 0.8 .. 3.6 mm`, open at `Z = 3.6 mm`!)** AND provide **4 Sculpted Halo Forerunner Armor Bridge Plates** (with matching bowtie pins underneath!) that snap flush over the seam (`Z = 3.6 .. 6.8 mm`), then:
  //     1) Every Lid Quadrant still prints 100% flat at `Z = 0` with ZERO supports and ZERO bridges!
  //     2) The Halo Armor Bridge Plates snap into the bowtie sockets across the seam, locking all 4 Lid Quadrants rigidly together AND completely covering the seam line under authentic Halo Forerunner armor plates!!
  //   GENIUS!! Zero visible seam, zero supports, thematic Halo armor lock!

  //Wait: to avoid clipping into `lShape` at `Z = 0.8..3.6`, we don't even need to cut into `lShape`!
  // We place the **Blind Bowtie Socket Blocks right on `Z = 3.3 .. 6.5 mm`** (part of the Halo Cross-Spine Armor!), and the **Halo Conduit Cap Shield** snaps into them from above (or slides horizontally)!
  // Even simpler and sleeker: a **Sliding Dovetail Spine Rail** (`Trilho Rabo-de-Andorinha de Energia Halo`)!
  // Let's check: on each side of the seam (`X = 87.80` and `Y = 149.50`), each Lid Quadrant has a 45°-undercut male dovetail rail (`Z = 3.3 .. 5.8 mm`, total rail width across seam = `10.0 mm` at base, flaring to `12.4 mm` at top `Z = 5.8 mm` — 45° angle prints 100% WITHOUT supports!).
  // Then the **Halo Energy Spine Cover Strip** (`17.0 mm` wide, `<= 165 mm` long) has the matching female 45° dovetail channel underneath and slides smoothly over the seam — locking both halves together and hiding 100% of the seam under a sleek Halo Energy Conduit!

  // Add the half-male 45° dovetail spine rail along Vertical Seam (X = xSplit):
  const vRailY0 = qy === 0 ? 12.0 : ySplit + 9.0;
  const vRailY1 = qy === 0 ? ySplit - 9.0 : 308.0;
  const vRailProfileXZ = new THREE.Shape(xSide < 0 ? [
    new THREE.Vector2(xSplit - 4.8, 3.3),
    new THREE.Vector2(xSplit - 0.15, 3.3),
    new THREE.Vector2(xSplit - 0.15, 5.7),
    new THREE.Vector2(xSplit - 6.0, 5.7), // 45° outward flare = 100% support-free!
  ] : [
    new THREE.Vector2(xSplit + 0.15, 3.3),
    new THREE.Vector2(xSplit + 4.8, 3.3),
    new THREE.Vector2(xSplit + 6.0, 5.7),
    new THREE.Vector2(xSplit + 0.15, 5.7),
  ]);
  parts.push(extrudeWallXZ(vRailProfileXZ, vRailY0, vRailY1));

  // Add the half-male 45° dovetail spine rail along Horizontal Seam (Y = ySplit):
  const hRailX0 = qx === 0 ? -24.0 : xSplit + 9.0;
  const hRailX1 = qx === 0 ? xSplit - 9.0 : 192.0;
  const hRailProfileYZ = new THREE.Shape(ySide < 0 ? [
    new THREE.Vector2(ySplit - 4.8, 3.3),
    new THREE.Vector2(ySplit - 0.15, 3.3),
    new THREE.Vector2(ySplit - 0.15, 5.7),
    new THREE.Vector2(ySplit - 6.0, 5.7),
  ] : [
    new THREE.Vector2(ySplit + 0.15, 3.3),
    new THREE.Vector2(ySplit + 4.8, 3.3),
    new THREE.Vector2(ySplit + 6.0, 5.7),
    new THREE.Vector2(ySplit + 0.15, 5.7),
  ]);
  parts.push(extrudeWallYZ(hRailProfileYZ, hRailX0, hRailX1));

  return parts;
}

/**
 * Build the Snap/Slide-On Halo Energy Spine Seam Covers + Internal Bowtie Connector Keys
 * (Plate 09 — All Connectors & Pedestal Parts <= 165 mm for Bambu Lab A1 Mini!)
 */
function buildSeamCoversAndConnectorsKit() {
  const items = [];
  const tol = 0.18; // Bambu Lab A1 Mini slide-fit tolerance

  // Female 45° Dovetail Spine Cover Cross-Section (extruded vertically along Z when printed upright? No! Printed FLAT upside-down on Z=0 so the top face is on bed OR upright? Wait: if printed upside-down with top flat face at Z=0:
  //   At Z = 0..2.0: solid top bar (width 18.0 mm)
  //   At Z = 2.0..4.6: 45° inward dovetail jaws (opening narrows from 12.0 + 2*tol = 12.36 mm at Z=2.0 to 9.6 + 2*tol = 9.96 mm at Z=4.6)!
  //   LOOK AT THAT ANGLE: 45° chamfer going INWARD as Z rises = **ZERO OVERHANG, ZERO SUPPORTS** when printed upside-down flat on the bed!!
  const makeDovetailCoverStrip = (length) => {
    const prof = new THREE.Shape([
      new THREE.Vector2(-9.0, 0),
      new THREE.Vector2(9.0, 0),
      new THREE.Vector2(8.0, 4.6),
      new THREE.Vector2(4.8 + tol, 4.6),
      new THREE.Vector2(6.0 + tol, 2.0),
      new THREE.Vector2(-6.0 - tol, 2.0),
      new THREE.Vector2(-4.8 - tol, 4.6),
      new THREE.Vector2(-8.0, 4.6),
    ]);
    return extrudeWallXZ(prof, -length / 2, length / 2);
  };

  // 4 Sliding Halo Energy Spine Covers matching the 4 seam arms (lengths: 126mm, 147mm, 100mm, 92mm — all <= 148mm!)
  const lengths = [126.0, 147.0, 100.0, 92.0];
  lengths.forEach((len, idx) => {
    const strip = makeDovetailCoverStrip(len);
    strip.translate(-68 + idx * 22, 0, 0);
    items.push(ensureOutwardNormals(strip));
  });

  // Central Halo Reclaimer Cross-Hub Medallion (covers the center intersection (xSplit, ySplit), Ø 23mm octagonal glyph!)
  const hubCx = 36, hubCy = -48;
  const hubShape = new THREE.Shape();
  for (let i = 0; i < 8; i += 1) {
    const a = (Math.PI / 8) + (i * Math.PI) / 4;
    const x = hubCx + Math.cos(a) * 11.5;
    const y = hubCy + Math.sin(a) * 11.5;
    if (i === 0) hubShape.moveTo(x, y);
    else hubShape.lineTo(x, y);
  }
  hubShape.closePath();
  items.push(extrudeShapeZ(hubShape, 4.2, 0, 1));

  // 10 Internal Blind Bowtie Keys (8 needed for Base seams + 2 spares!) arranged neatly on the plate with generous spacing!
  for (let i = 0; i < 10; i += 1) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    items.push(createPrintableBowtieKey(32 + col * 24, -16 + row * 16, 4.7));
  }

  return items;
}

/**
 * Build the Halo Forerunner Vertical Tower Pedestal Stand (136.0 x 154.0 x 42.0 mm — already fits Bambu A1 Mini 180x180mm in ONE piece!)
 */
function buildA1MiniHaloPedestal() {
  const slotWidth = 28.2; // fits Base (23.5) + Lid (3.6) + tolerance!
  const wingSpan = 136.0;

  const profileShape = makePolyShapeCCW([
    [-wingSpan / 2, 0],
    [wingSpan / 2, 0],
    [wingSpan / 2 - 12, 10],
    [28.0, 18.0],
    [21.0, 42.0],
    [slotWidth / 2, 42.0],
    [slotWidth / 2, 8.0],
    [-slotWidth / 2, 8.0],
    [-slotWidth / 2, 42.0],
    [-21.0, 42.0],
    [-28.0, 18.0],
    [-wingSpan / 2 + 12, 10],
  ]);

  profileShape.holes.push(makePolyHoleCW([[-52.0, 3.8], [-24.0, 3.8], [-24.0, 12.5]], 11));
  profileShape.holes.push(makePolyHoleCW([[24.0, 3.8], [52.0, 3.8], [24.0, 12.5]], 22));

  // Rear Foot (Y = 52..92) & Front Foot (Y = 152..198), connected by outrigger rails -> Total Y span = 48..202 = 154.0 mm!
  // 136.0 mm x 154.0 mm x 42.0 mm -> Fits Bambu Lab A1 Mini (180x180x180 mm) in a SINGLE solid print!!
  const footRear = extrudeWallXZ(profileShape, 52.0, 92.0);
  const footFront = extrudeWallXZ(profileShape, 152.0, 198.0);
  const leftRail = createWallBox(-58.0, 48.0, -44.0, 202.0, 0, 8.5);
  const rightRail = createWallBox(44.0, 48.0, 58.0, 202.0, 0, 8.5);

  return [footRear, footFront, leftRail, rightRail];
}

/**
 * Center a part's X and Y bounding box at (0, 0) and keep Z_min = 0 for direct drop-on-plate slicing in Bambu Studio!
 */
function centerPartForBambuPlate(partsArray) {
  const combined = geometryTools.combineGeometries(partsArray);
  const { geometry: clean, report } = geometryTools.repairMeshGeometry(combined, { tolerance: 1e-4 });
  clean.computeBoundingBox();
  const bb = clean.boundingBox;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cy = (bb.min.y + bb.max.y) / 2;
  clean.translate(-cx, -cy, -bb.min.z);
  primitiveTools.normalizeGeometry(clean);
  clean.computeBoundingBox();
  const size = new THREE.Vector3();
  clean.boundingBox.getSize(size);
  return { geometry: clean, size, report };
}

console.log('Generating Harmonious Bambu Lab A1 Mini (180x180x180mm) Sequence with Invisible Internal Joints...');

const sequenceSpecs = [
  {
    step: '01',
    slug: '01-base-q1-traseira-inferior-io',
    title: 'Base Q1 — Painel I/O (#5 USB3, #4 USB2, #3 HDMI, #2 RJ45) + Alto-Falante Inf. + SD',
    rawParts: buildBaseQuadrant(0, 0),
    previewOffset: [-75, -90, 0],
  },
  {
    step: '02',
    slug: '02-base-q2-traseira-superior-cooler',
    title: 'Base Q2 — Saída VGA (#1) + Coifa Ventoinha + Colmeia Cooler + Crista Traseira',
    rawParts: buildBaseQuadrant(1, 0),
    previewOffset: [75, -90, 0],
  },
  {
    step: '03',
    slug: '03-base-q3-frontal-inferior-hd',
    title: 'Base Q3 — Berço HD 2.5" + Alto-Falante Sup. + Pilar Frontal Forerunner Inf.',
    rawParts: buildBaseQuadrant(0, 1),
    previewOffset: [-75, 90, 0],
  },
  {
    step: '04',
    slug: '04-base-q4-frontal-superior-power',
    title: 'Base Q4 — Topo Power/DC + VESA + Pilar Frontal Forerunner Sup. + Crista Frontal',
    rawParts: buildBaseQuadrant(1, 1),
    previewOffset: [75, 90, 0],
  },
  {
    step: '05',
    slug: '05-tampa-q1-armadura-cpu-esq',
    title: 'Tampa Armadura Q1 — Aletas Chevron CPU/RAM + Blindagem Inferior',
    rawParts: buildArmorLidQuadrant(0, 0),
    previewOffset: [-75, -90, 42],
  },
  {
    step: '06',
    slug: '06-tampa-q2-turbina-halo-cooler',
    title: 'Tampa Armadura Q2 — Turbina Hexagonal Halo Reclaimer + Aletas Cooler',
    rawParts: buildArmorLidQuadrant(1, 0),
    previewOffset: [75, -90, 42],
  },
  {
    step: '07',
    slug: '07-tampa-q3-armadura-hd',
    title: 'Tampa Armadura Q3 — Guelras Alienígenas do HD + Blindagem Lateral',
    rawParts: buildArmorLidQuadrant(0, 1),
    previewOffset: [-75, 90, 42],
  },
  {
    step: '08',
    slug: '08-tampa-q4-monolito-forerunner',
    title: 'Tampa Armadura Q4 — Exoesqueleto Monolito Halo + Brasão Reclaimer',
    rawParts: buildArmorLidQuadrant(1, 1),
    previewOffset: [75, 90, 42],
  },
  {
    step: '09',
    slug: '09-kit-encaixes-invisiveis-trilhos-halo',
    title: 'Kit Encaixes Invisíveis (10x Chaves Borboleta Internas + 4x Trilhos de Energia Halo + Brasão Central)',
    rawParts: buildSeamCoversAndConnectorsKit(),
    previewOffset: [255, -80, 0],
  },
  {
    step: '10',
    slug: '10-pedestal-torre-halo-a1-mini',
    title: 'Pedestal Estabilizador da Torre Halo (Peça Única p/ A1 Mini)',
    rawParts: buildA1MiniHaloPedestal(),
    previewOffset: [255, 95, 0],
  },
];

const summaryRows = [];
const explodedPreviewGeoms = [];
const objectNames = [];

for (const item of sequenceSpecs) {
  const { geometry, size, report } = centerPartForBambuPlate(item.rawParts);
  const outPath = path.join(a1ExportDir, `${item.slug}.stl`);
  saveStlFile(geometry, outPath, { binary: true });

  const fitsA1Mini = size.x <= A1_MAX && size.y <= A1_MAX && size.z <= A1_MAX;
  if (!fitsA1Mini) {
    throw new Error(`Part ${item.slug} exceeds Bambu A1 Mini 180mm limit: ${size.x.toFixed(1)} x ${size.y.toFixed(1)} x ${size.z.toFixed(1)}`);
  }

  summaryRows.push({
    file: `exports/bambu-a1-mini/${item.slug}.stl`,
    dims: `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`,
    tris: geometryTools.triangleCount(geometry),
    boundary: report.boundaryEdges,
    nonManifold: report.nonManifoldEdges,
    warnings: report.warnings.length,
    kb: (fs.statSync(outPath).size / 1024).toFixed(1),
  });

  // Add to Harmonious Exploded Kit Preview in Forma3D!
  // For quadrants 01..08, place them with a neat 14mm exploded view gap so the user can see BOTH the harmonious Halo split lines AND the invisible internal bowtie sockets!
  let previewGeom;
  if (Number(item.step) <= 8) {
    const rawCombined = geometryTools.combineGeometries(item.rawParts);
    const { geometry: cleanRaw } = geometryTools.repairMeshGeometry(rawCombined, { tolerance: 1e-4 });
    const qx = (Number(item.step) - 1) % 2;
    const qy = Math.floor(((Number(item.step) - 1) % 4) / 2);
    const isLid = Number(item.step) >= 5;
    const explodeX = (qx === 0 ? -9 : 9) - 89.0;
    const explodeY = (qy === 0 ? -9 : 9) - 157.0;
    const explodeZ = isLid ? 38.0 : 0.0;
    cleanRaw.translate(explodeX, explodeY, explodeZ);
    previewGeom = primitiveTools.normalizeGeometry(cleanRaw);
  } else {
    previewGeom = geometry.clone();
    previewGeom.translate(item.previewOffset[0], item.previewOffset[1], item.previewOffset[2]);
    primitiveTools.normalizeGeometry(previewGeom);
  }

  const comps = geometryTools.collectConnectedComponents(previewGeom);
  comps.forEach((_, idx) => {
    objectNames.push(idx === 0 ? `[Prato ${item.step}] ${item.title}` : `[Prato ${item.step}] Sub-bloco ${idx + 1}`);
  });
  explodedPreviewGeoms.push(previewGeom);
}

const fullKitPreview = geometryTools.combineGeometries(explodedPreviewGeoms);
const projectPath = path.join(rootDir, 'projects', 'torre-gamer-halo-a1-mini-kit.forma3d.json');
const publicProjectPath = path.join(rootDir, 'public', 'default-project.forma3d.json');

const cameraConfig = {
  position: [260, -430, 310],
  target: [45, 0, 20],
  up: [0, 0, 1],
};

saveForma3DProject(fullKitPreview, projectPath, {
  name: 'torre-gamer-halo-a1-mini-kit',
  objectNames,
  camera: cameraConfig,
});

saveForma3DProject(fullKitPreview, publicProjectPath, {
  name: 'torre-gamer-halo-a1-mini-kit',
  objectNames,
  camera: cameraConfig,
});

console.log('=== BAMBU LAB A1 MINI (180x180x180 mm) VERIFIED PRINT SEQUENCE ===');
console.table(summaryRows);
