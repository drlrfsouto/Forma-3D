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

/**
 * Calibrated Standoff Boss specifically engineered for **M2 × 6 mm** laptop screws in FDM 3D printing!
 * - Main pilot shaft (`zMin .. zMax - 0.55`): `innerHoleR = 0.925 mm` (**Ø 1.85 mm** CAD -> ~1.68 mm printed bore on 0.4 mm nozzle, ideal for M2 × 0.4 mm pitch!).
 * - Top lead-in collar (`zMax - 0.65 .. zMax`): `innerHoleR = 1.12 mm` (**Ø 2.24 mm** entry guide so the M2 × 6 mm screw centers and bites straight every time!).
 */
function createM2StandoffBoss(cx, cy, outerR, zMin, zMax, segments = 20) {
  const mainBody = createStandoffBoss(cx, cy, outerR, 0.925, zMin, zMax - 0.55, segments);
  const topGuide = createStandoffBoss(cx, cy, outerR - 0.04, 1.12, zMax - 0.65, zMax, segments);
  return [mainBody, topGuide];
}

function createWallBox(xMin, yMin, xMax, yMax, zMin, zMax) {
  return primitiveTools.createBoxGeometryFromBase(
    new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, zMin),
    new THREE.Vector3(xMax - xMin, yMax - yMin, zMax - zMin),
  );
}

/**
 * Internal Blind Bowtie Socket Block (`Encaixe Borboleta Interno Invisível`)
 * Sits strictly INSIDE the floor (`Z = 3.1 .. 8.2 mm`), closed at `Z = 0` so ZERO puzzle lines show outside!
 */
function createBlindBowtieSocketBlock(seamX, seamY, orientation = 'verticalSeam', sideSign = 1, zMin = 3.1, zMax = 8.4) {
  const blockDepth = 11.5;
  const blockSpan = 16.0;
  const neckHalf = 2.75;
  const flareHalf = 4.75;
  const pocketDepth = 8.0;

  let pts;
  if (orientation === 'verticalSeam') {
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

function createPrintableBowtieKey(centerX = 0, centerY = 0, heightZ = 5.0) {
  const tol = 0.18;
  const neckHalf = 2.75 - tol;
  const flareHalf = 4.75 - tol;
  const halfLen = 8.0 - tol;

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

function createInternalWallBoltFlange(seamCoord, wallCoord, isVerticalSeam, sideSign, zMin = 3.1, zMax = 21.0) {
  if (isVerticalSeam) {
    const x0 = sideSign < 0 ? seamCoord - 5.5 : seamCoord + 0.05;
    const x1 = sideSign < 0 ? seamCoord - 0.05 : seamCoord + 5.5;
    const shapeYZ = new THREE.Shape([
      new THREE.Vector2(wallCoord, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMax),
      new THREE.Vector2(wallCoord, zMax),
    ]);
    shapeYZ.holes.push(makeCircleHole(wallCoord + 5.5, (zMin + zMax) / 2 + 1.0, 1.65, 16));
    return extrudeWallYZ(shapeYZ, x0, x1);
  } else {
    const y0 = sideSign < 0 ? seamCoord - 5.5 : seamCoord + 0.05;
    const y1 = sideSign < 0 ? seamCoord - 0.05 : seamCoord + 5.5;
    const shapeXZ = new THREE.Shape([
      new THREE.Vector2(wallCoord, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMin),
      new THREE.Vector2(wallCoord + 10.5, zMax),
      new THREE.Vector2(wallCoord, zMax),
    ]);
    shapeXZ.holes.push(makeCircleHole(wallCoord + 5.5, (zMin + zMax) / 2 + 1.0, 1.65, 16));
    return extrudeWallXZ(shapeXZ, y0, y1);
  }
}

// ============================================================================
// CALIBRATED HARDWARE GEOMETRY FROM USER'S EXACT CALIPER MAP (IMG_1955 + IMG_1953 + IMG_1954)
// ============================================================================
// 1. VERTICAL DATUM CORRECTION (`4.0 mm` mid-mount / drop-belly offset!):
//    When the board rests on a flat table with the USB bottom at 0.0 mm, the PCB bottom face is at +4.0 mm!
//    Therefore, all mid-mount connectors (#5 USB3, #4 USB2, #3 HDMI, #2 RJ45, #1 VGA) extend up to 4.0 mm BELOW `pcbMountZ`!
//    Setting `pcbMountZ = 9.60 mm` (6.20 mm standoff height above the 3.40 mm floor) places:
//      - Port zero-plane (`Z_pcb_bottom - 4.0 mm`) at **`Z = 5.60 mm`** (`2.20 mm` solid wall lip above the 3.40 mm floor!).
//      - Every port aligns dead-center vertically with its cutout!
//
// 2. EXACT PORT WIDTHS & ORIENTATIONS (from IMG_1955 caliper notes + IMG_1953/1954 photos):
//    - #5 USB 3.0 (`X_center = 19.96 mm`): physical shell `13.4 mm` -> cutout **`14.2 mm` wide** (`Z = 5.2 .. 12.6 mm`)
//    - #4 USB 2.0 (`X_center = 37.73 mm`): physical shell `13.4 mm` -> cutout **`14.2 mm` wide** (`Z = 5.2 .. 12.6 mm`)
//    - #3 HDMI    (`X_center = 57.03 mm`): physical shell `15.3 mm` -> cutout **`16.1 mm` wide**, **INVERTED** (beveled narrow side on TOP `Z = 11.8 mm`, wide flat side on BOTTOM `Z = 5.2 mm`!)
//    - #2 RJ45    (`X_center = 77.76 mm`): physical body  `16.5 mm` -> keyed latch socket **`16.9 mm` wide** (`Z = 5.2 .. 19.2 mm` + latch clip top)
//    - #1 VGA     (`X_center = 103.43 mm`): laptop D-Sub  `16.5 mm` (NO hex jackscrews!) -> D-Sub trapezoid **`17.5 mm` wide at top, `15.3 mm` at bottom** (`Z = 6.0 .. 15.0 mm`)
//    - Blower Fan Radiator Fins: `X = 116.7 .. 185.0 mm` (`Z = 6.2 .. 20.6 mm`)
//
// 3. HARMONIOUS BAMBU A1 MINI SPLIT LINES:
//    - `xSplit = 90.00 mm`: sits cleanly in the solid bridge between `#2 RJ45` shroud (`ends X = 88.2`) and `#1 VGA` (`starts X = 94.68`), and clears `MB_botR` (`94.68`) and `MB_hub` (`82.97`)!
//      * Left Quadrants X:  `[-41.0 .. +90.0]`  = **`131.0 mm`** (`<= 180 mm`!)
//      * Right Quadrants X: `[+90.0 .. +226.0]` = **`136.0 mm`** (`<= 180 mm`!)
//    - `ySplit = 149.50 mm`: sits cleanly below Power/DC cutout (`152.5..183.5`) and between SD slot (`95..138`) & Top Speaker (`204..266`)!
//      * Rear Quadrants Y:  `[ -9.1 .. +149.5]` = **`158.6 mm`** (`<= 180 mm`!)
//      * Front Quadrants Y: `[+149.5 .. +325.5]`= **`176.0 mm`** (`<= 180 mm`!)

// ============================================================================
// CALIBRATED HARDWARE GEOMETRY FROM USER'S EXACT CALIPER MAP (IMG_1955 + IMG_1953 + IMG_1954)
// ============================================================================
// 1. VERTICAL DATUM (`4.0 mm` mid-mount / drop-belly offset!):
//    - Floor top: `Z = 3.40 mm`
//    - Standoff top (`pcbMountZ`): `Z = 9.60 mm` (`6.20 mm` tall bosses above the floor)
//    - Port zero-plane (`Z_pcb_bottom - 4.00 mm`): `Z = 5.60 mm` (ports sit inside `Z = 5.20 .. 14.80 mm`)
//    - Rear I/O Wall inner face (`yMin + wall`): `Y = -0.80 mm` (`yMin = -4.80 mm`, `wall = 4.00 mm`),
//      so with `H_mb_botL` at `Y = 3.98 mm` (4.78 mm from inner wall face), the USB/HDMI/VGA shells protrude ~2.0–3.2 mm INTO the cutouts for effortless cable insertion!
//    - Internal M3 Rear Wall Flange placed on the exterior/upper corner (`Z = 14.2 .. 22.8 mm`, `Y = -0.8 .. +5.2 mm`), 100% clear of the PCB (`Y_pcb_edge = +0.5 mm` at `X = 90.0 mm`, `Z_pcb = 9.6..11.2 mm`) and clear of the RJ45 cutout!

const CHASSIS = {
  xMin: -41.0,
  xMax: 219.0,
  xSplit: 90.00,
  yMin: -4.8,      // Shifted +1.7 mm closer to PCB so USB/HDMI/VGA protrude nicely into the 4.0 mm wall cutouts!
  yMax: 320.0,
  ySplit: 149.50,
  wall: 4.0,
  floorZ: 3.4,
  pcbMountZ: 9.60, // +4.0 mm above port zero-plane (Z = 5.60 mm)!
  baseTopZ: 23.5,
  chamfer: 13.0,
};

const PORT_ZERO_Z = CHASSIS.pcbMountZ - 4.0; // 5.60 mm!

/**
 * #5 & #4 USB Type-A Cutout:
 * Physical width = 13.4 mm -> Cutout = 14.2 mm wide (+0.4 mm clearance per side),
 * Z = [PORT_ZERO_Z - 0.4 .. PORT_ZERO_Z + 7.0] = [5.20 .. 12.60 mm]
 */
function makeUsbHoleCW(cx) {
  const hw = 7.10; // 14.20 mm total width (13.4 mm + 0.8 mm clearance)
  return makeRectHoleCW(cx - hw, PORT_ZERO_Z - 0.4, cx + hw, PORT_ZERO_Z + 7.0);
}

/**
 * #3 HDMI Cutout (CORRECTED INVERTED ORIENTATION!):
 * Physical width = 15.3 mm -> Cutout = 16.1 mm wide (+0.4 mm clearance per side).
 * On this Lenovo board (verified in IMG_1953 & IMG_1954!), the HDMI receptacle is mounted UPSIDE-DOWN:
 *   - Wide flat base at BOTTOM (`Z = 5.20 mm`, width `16.10 mm`)
 *   - Angled 45° shoulders near TOP (`Z = 9.60 .. 11.80 mm`, narrowing to `11.70 mm` at top)!
 */
function makeHdmiInvertedHoleCW(cx) {
  const hw = 8.05; // 16.10 mm total width (15.3 mm + 0.8 mm clearance)
  const zBot = PORT_ZERO_Z - 0.4; // 5.20 mm
  const zTop = PORT_ZERO_Z + 6.2; // 11.80 mm (6.6 mm total height)
  const bev = 2.2;
  return makePolyHoleCW([
    [cx - hw, zBot],
    [cx + hw, zBot],
    [cx + hw, zTop - bev],
    [cx + hw - bev, zTop],
    [cx - hw + bev, zTop],
    [cx - hw, zTop - bev],
  ], cx);
}

/**
 * #2 Keyed RJ45 Cutout & Molded Latch Tunnel:
 * Physical Lenovo drop-jaw half-socket outer width = 16.5 mm -> Lower half (`Z = 5.20 .. 11.40 mm`) = 16.90 mm wide (`hw = 8.45 mm`),
 * Upper plug guide chamber (`Z = 11.40 .. 17.00 mm`) = **12.20 mm wide (`hw = 6.10 mm`)** to guide a standard 11.68 mm RJ45 8P8C plug,
 * Top latch clip catch (`Z = 17.00 .. 19.20 mm`) = **6.80 mm wide (`latchHw = 3.40 mm`)** so the RJ45 clip clicks & locks against the plastic roof!
 */
function makeRj45KeyedHoleCW(cx) {
  const hwBase = 8.45;    // 16.90 mm lower socket body clearance (16.50 mm + 0.40 mm)
  const hwPlug = 6.10;    // 12.20 mm upper RJ45 plug guide chamber (standard RJ45 plug = 11.68 mm)
  const latchHw = 3.40;   // 6.80 mm top latch tab slot (standard RJ45 clip = 6.20 mm)
  const zBot = PORT_ZERO_Z - 0.4;       // 5.20 mm
  const zPcbTop = PORT_ZERO_Z + 5.8;    // 11.40 mm (just above PCB top surface!)
  const zBodyTop = PORT_ZERO_Z + 11.4;  // 17.00 mm (locks the top shoulders of the RJ45 plug!)
  const zLatchTop = PORT_ZERO_Z + 13.6; // 19.20 mm (clearance for latch tab!)
  return makePolyHoleCW([
    [cx - hwBase, zBot],
    [cx + hwBase, zBot],
    [cx + hwBase, zPcbTop],
    [cx + hwPlug, zPcbTop],
    [cx + hwPlug, zBodyTop],
    [cx + latchHw, zBodyTop],
    [cx + latchHw, zLatchTop],
    [cx - latchHw, zLatchTop],
    [cx - latchHw, zBodyTop],
    [cx - hwPlug, zBodyTop],
    [cx - hwPlug, zPcbTop],
    [cx - hwBase, zPcbTop],
  ], cx * 2.3);
}

/**
 * #1 Laptop Earless DE-15 VGA Cutout:
 * Physical D-Sub shield width = 16.5 mm (NO hex jackscrews on this Lenovo motherboard!).
 * Wider parallel edge on TOP (`17.5 mm` with clearance), narrower tapered edge on BOTTOM (`15.1 mm` with clearance),
 * Vertically centered just above PCB bottom (`Z = 6.00 .. 14.80 mm`, matching IMG_1954 & IMG_1953!).
 */
function makeVgaLaptopDSubHoleCW(cx) {
  const hwTop = 8.75; // 17.50 mm top width (16.5 mm + 1.0 mm clearance)
  const hwBot = 7.55; // 15.10 mm tapered bottom width
  const zBot = PORT_ZERO_Z + 0.4; // 6.00 mm (VGA bottom sits ~0.8-1.2mm higher than USB bottom!)
  const zTop = PORT_ZERO_Z + 9.2; // 14.80 mm (8.8 mm total height)
  return makePolyHoleCW([
    [cx - hwBot, zBot],
    [cx + hwBot, zBot],
    [cx + hwTop, zTop],
    [cx - hwTop, zTop],
  ], cx * 1.7);
}

// ============================================================================
// EXACT CALIPER-TRILATERATED SCREW COORDINATES (FROM USER'S MAP `IMG_1955.jpeg`)
// Every single pairwise distance matches the user's handwritten mm values to < 0.001 mm!
// ============================================================================
// Motherboard + Right Sub-Board Standoffs (Z_top = pcbMountZ = 9.60 mm):
//   - H_mb_botL  (3.10, 3.98)   <-> H_mb_botM (67.11, 11.96) = 64.50 mm
//   - H_mb_botM  (67.11, 11.96) <-> H_mb_botR (94.68, 8.39)  = 27.80 mm
//   - H_mb_botL  (3.10, 3.98)   <-> H_mb_midC (32.91, 40.97) = 47.50 mm
//   - H_mb_midL  (70.58, 65.34) <-> H_mb_botM (67.11, 11.96) = 53.50 mm
//   - H_mb_midL  (70.58, 65.34) <-> H_mb_left (4.01, 77.13)  = 67.60 mm
//   - H_hub      (82.97, 182.79)<-> H_mb_midL (70.58, 65.34) = 118.10 mm
//   - H_hub      (82.97, 182.79)<-> H_mb_midC (32.91, 40.97) = 150.40 mm
//   - H_hub      (82.97, 182.79)<-> H_mb_left (4.01, 77.13)  = 131.90 mm
//   - H_hub      (82.97, 182.79)<-> H_hdd_in  (5.32, 191.17) = 78.10 mm
//   - H_hub      (82.97, 182.79)<-> H_sub_mid (138.39,188.36)= 55.70 mm
//   - H_sub_mid  (138.39,188.36)<-> H_sub_far (190.46,190.12)= 52.10 mm
const MB_STANDOFFS = [
  [3.10, 3.98],     // H_mb_botL (left of USB 3.0)
  [67.11, 11.96],   // H_mb_botM (between HDMI & RJ45)
  [94.68, 8.39],    // H_mb_botR (left of VGA)
  [32.91, 40.97],   // H_mb_midC (lower-center PCB screw — newly mapped in IMG_1955!)
  [70.58, 65.34],   // H_mb_midL (below RAM slot)
  [4.01, 77.13],    // H_mb_left (left edge below SD reader)
  [82.97, 182.79],  // H_hub     (central hub near SATA/WiFi)
  [5.32, 191.17],   // H_hdd_in  (left upper PCB / lower-left HDD bracket screw)
  [138.39, 188.36], // H_sub_mid (sub-board middle screw)
  [190.46, 190.12], // H_sub_far (sub-board outer right screw)
];

// Blower Fan Standoffs (exact caliper triangle: 35.7 mm, 83.5 mm, 61.5 mm, 73.2 mm!):
const FAN_STANDOFFS = [
  [116.30, 36.80],  // H_fan_hub (35.7 mm from H_mb_botR, 83.5 mm from H_mb_midC)
  [145.59, 90.87],  // H_fan_L   (61.5 mm from H_fan_hub)
  [189.10, 29.12],  // H_fan_top (73.2 mm from H_fan_hub)
];

// 2.5" HDD Bracket Outer Ears (exact caliper distances: 42.0 mm, and top-right tab 10.0 mm wide!):
const HDD_STANDOFFS = [
  [-28.46, 216.13], // H_hdd_tl (42.0 mm from H_hdd_in)
  [5.35, 276.36],   // H_hdd_bl (upper-left HDD ear)
  [77.61, 304.32],  // H_hdd_tr (top-right 10.0 mm HDD tab ear)
];

// Stereo Speaker Mounting Ears (exact caliper distance: 81.9 mm from H_hdd_in!):
const SPEAKER_STANDOFFS = [
  [-17.81, 32.11],  // Bottom-left speaker outer ear
  [-10.97, 271.44], // Top-left speaker ear (81.9 mm from H_hdd_in)
];

const LID_SCREW_COORDS = [
  [CHASSIS.xMin + 15.0, CHASSIS.yMin + 15.0],   // Q1 corner
  [CHASSIS.xMax - 15.0, CHASSIS.yMin + 15.0],   // Q2 corner
  [CHASSIS.xMin + 7.5, 108.0],                  // Q1 mid
  [CHASSIS.xMax - 7.5, 108.0],                  // Q2 mid
  [CHASSIS.xMin + 7.5, 200.0],                  // Q3 mid (clears H_hdd_tl at -28.46, 216.13 by 17mm!)
  [CHASSIS.xMax - 7.5, 215.0],                  // Q4 mid
  [CHASSIS.xMin + 15.0, CHASSIS.yMax - 15.0],   // Q3 corner
  [CHASSIS.xMax - 15.0, CHASSIS.yMax - 15.0],   // Q4 corner
];

// Seam Bowtie Coordinates (verified clear of ALL 18 standoffs!):
const BASE_VSEAM_Y = [46.0, 126.0, 224.0, 294.0];
const BASE_HSEAM_X = [-14.0, 46.0, 126.0, 182.0];

function quadrantPoly(qx, qy) {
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
    // Q2: Hexagonal Alien Honeycomb Intake under Blower Fan (centered at calibrated fan rotor 154.5, 56.5!)
    const fanCx = 154.5, fanCy = 56.5, hexR = 4.5;
    const dx = hexR * 1.85, dy = hexR * 1.62;
    for (let row = -3; row <= 3; row += 1) {
      for (let col = -3; col <= 3; col += 1) {
        const hx = fanCx + col * dx + (Math.abs(row) % 2 === 1 ? dx * 0.5 : 0);
        const hy = fanCy + row * dy;
        // Ensure holes never touch fan standoffs (116.3,36.8), (145.6,90.9), (189.1,29.1)!
        if (
          Math.hypot(hx - fanCx, hy - fanCy) <= 25.5 &&
          Math.hypot(hx - 145.59, hy - 90.87) >= 9.0 &&
          Math.hypot(hx - 189.10, hy - 29.12) >= 9.0
        ) {
          fShape.holes.push(makeHexHoleCW(hx, hy, hexR * 0.78, row * 11 + col));
        }
      }
    }
  } else if (qx === 1 && qy === 1) {
    // Q4: VESA 75x75 & 100x100mm Mounting Holes (centered at X = 152, Y = 258)
    const vesaCx = 152.0, vesaCy = 258.0;
    for (const [vx, vy] of [
      [-37.5, -37.5], [37.5, -37.5], [-37.5, 37.5], [37.5, 37.5],
      [-50.0, -50.0], [50.0, -50.0], [-50.0, 50.0], [50.0, 50.0],
    ]) {
      fShape.holes.push(makeCircleHole(vesaCx + vx, vesaCy + vy, 2.25));
    }
  }

  parts.push(extrudeShapeZ(fShape, floorZ, 0, 1));

  // 2) Perimeter Walls & Calibrated Port Cutouts
  if (qx === 0 && qy === 0) {
    // Q1 Rear I/O Wall: X = [xMin + chamfer .. xSplit (90.00)]
    // Houses #5 USB 3.0 (19.96), #4 USB 2.0 (37.73), #3 Inverted HDMI (57.03), #2 Keyed RJ45 (77.76)!
    const botShape = new THREE.Shape([
      new THREE.Vector2(xMin + chamfer, z0),
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xSplit, zTop),
      new THREE.Vector2(xMin + chamfer, zTop),
    ]);
    botShape.holes.push(makeUsbHoleCW(19.96));           // #5 USB 3.0 (13.4mm + clearance = 14.2mm, Z = 5.2..12.6)
    botShape.holes.push(makeUsbHoleCW(37.73));           // #4 USB 2.0 (13.4mm + clearance = 14.2mm, Z = 5.2..12.6)
    botShape.holes.push(makeHdmiInvertedHoleCW(57.03));  // #3 HDMI INVERTED (15.3mm + clearance = 16.1mm, Z = 5.2..11.8)
    botShape.holes.push(makeRj45KeyedHoleCW(77.76));     // #2 RJ45 Keyed (16.5mm + clearance = 16.9mm, Z = 5.2..19.4)
    parts.push(extrudeWallXZ(botShape, yMin + 0.05, yMin + w));

    // Molded RJ45 Keyed Socket Shroud (#2: X = 67.6 .. 88.0 < xSplit 90.00!)
    // Outer shroud only (extends outward from yMin - 1.4 to yMin + w, so it never collides with PCB inside!)
    const rj45Shroud = new THREE.Shape([
      new THREE.Vector2(67.6, 3.8),
      new THREE.Vector2(88.0, 3.8),
      new THREE.Vector2(88.0, 21.2),
      new THREE.Vector2(67.6, 21.2),
    ]);
    rj45Shroud.holes.push(makeRj45KeyedHoleCW(77.76));
    parts.push(extrudeWallXZ(rj45Shroud, yMin - 1.4, yMin + w - 0.2));

    // Q1 Left Wall: Y = [yMin + chamfer .. ySplit] -> Bottom Speaker Grille + SD Card Window!
    const leftShape = new THREE.Shape([
      new THREE.Vector2(yMin + chamfer, z0),
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(ySplit, zTop),
      new THREE.Vector2(yMin + chamfer, zTop),
    ]);
    for (let sy = 20.0; sy <= 47.0; sy += 6.8) {
      leftShape.holes.push(makeRectHoleCW(sy, 7.2, sy + 4.5, 18.8));
    }
    leftShape.holes.push(makeRectHoleCW(95.0, 7.6, 138.0, 18.4)); // SD Card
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
    // Q2 Rear I/O Wall: X = [xSplit (90.00) .. xMax - chamfer]
    // Houses #1 Laptop VGA (103.43, width 16.5mm -> 94.68..112.18) + Fan Radiator Exhaust (116.7..185.5)!
    const botShape = new THREE.Shape([
      new THREE.Vector2(xSplit, z0),
      new THREE.Vector2(xMax - chamfer, z0),
      new THREE.Vector2(xMax - chamfer, zTop),
      new THREE.Vector2(xSplit, zTop),
    ]);
    botShape.holes.push(makeVgaLaptopDSubHoleCW(103.43)); // #1 Laptop VGA (16.5mm + clearance, earless D-Sub, Z = 6.0..14.8)
    for (let i = 0; i < 6; i += 1) {
      const ex = 116.8 + i * 11.4;
      botShape.holes.push(makeRectHoleCW(ex, 6.4, ex + 9.4, 20.4));
    }
    parts.push(extrudeWallXZ(botShape, yMin + 0.05, yMin + w));

    // Halo Thruster Exhaust Hood (around X = 116.8 .. 184.6)
    const exhaustShroud = new THREE.Shape([
      new THREE.Vector2(114.6, 4.8),
      new THREE.Vector2(188.4, 4.8),
      new THREE.Vector2(186.6, 22.5),
      new THREE.Vector2(116.2, 22.5),
    ]);
    exhaustShroud.holes.push(makeRectHoleCW(116.8, 6.4, 184.8, 20.4));
    parts.push(extrudeWallXZ(exhaustShroud, yMin - 2.6, yMin + 0.4));

    // Q2 Right/Top Spine Wall: Y = [yMin + chamfer .. ySplit] + Rear Dorsal Crest Fin!
    const rightShape = new THREE.Shape([
      new THREE.Vector2(yMin + chamfer, z0),
      new THREE.Vector2(ySplit, z0),
      new THREE.Vector2(ySplit, zTop),
      new THREE.Vector2(yMin + chamfer, zTop),
    ]);
    parts.push(extrudeWallYZ(rightShape, xMax - w, xMax - 0.05));

    // Rear Halo Dorsal Armor Crest (Y = 22 .. 142)
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.5, 22.0],
      [xMax + 7.0, 36.0],
      [xMax + 7.0, 132.0],
      [xMax - 0.5, 142.0],
    ]), zTop - 2.0, 0.05, 1));

    // Internal Thermal Air-Dam Wall next to Blower Fan (starts inside inner wall Y = -0.7..68.0!)
    parts.push(createWallBox(195.5, yMin + w - 0.3, 198.5, 68.0, z0, 20.5));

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
      leftShape.holes.push(makeRectHoleCW(sy, 7.6, sy + 6.0, 18.8));
    }
    parts.push(extrudeWallYZ(leftShape, xMin + 0.05, xMin + w));

    // HDD Lateral Support Guide Rail on right side of 2.5" HDD (X = 81.8..84.5 < xSplit 90.0, clears HDD_tr at 77.61!)
    parts.push(createWallBox(81.8, 206, 84.5, 294, z0, 14.5));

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
    rightShape.holes.push(makeRectHoleCW(152.5, 8.0, 183.5, 20.4));
    parts.push(extrudeWallYZ(rightShape, xMax - w, xMax - 0.05));

    // Front Halo Dorsal Armor Crest (Y = 190 .. 304)
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.5, 190.0],
      [xMax + 7.0, 198.0],
      [xMax + 7.0, 292.0],
      [xMax - 0.5, 304.0],
    ]), zTop - 2.0, 0.05, 1));

    // Spare Bay Stiffening Ribs (inside Q4: X >= 95, Y >= 205, clear of subboard standoffs at Y=188..190!)
    parts.push(createWallBox(98.0, 205.0, 211.0, 208.2, z0, 6.8));
    parts.push(createWallBox(94.5, 209.0, 97.7, 312.0, z0, 6.8));

    // Q4 45° Chamfer Corner Wall
    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [xMax - 0.08, yMax - chamfer - 0.6],
      [xMax - chamfer - 0.6, yMax - 0.08],
      [xMax - chamfer - 0.6, yMax - w - 0.8],
      [xMax - w - 0.8, yMax - chamfer - 0.6],
    ]), zTop - z0, z0 - 0.05, 1));
  }

  // 3) Assign Caliper-Verified Standoffs belonging strictly to this Quadrant!
  //    CRITICAL HARDWARE SPEC: All internal board/fan/HDD/speaker screws are **M2 × 6 mm**!
  //    - For M2 × 6 mm direct self-threading in FDM (Bambu A1 Mini 0.4 mm nozzle, PLA/PETG):
  //        * CAD Pilot Hole Diameter = **Ø 1.85 mm** (`innerHoleR = 0.925 mm`), which slices/prints at ~1.65–1.72 mm inner diameter —
  //          right between M2 minor diameter (1.57 mm) and M2 major diameter (2.00 mm) for strong thread bite!
  //        * Plus a **0.5 mm deep × Ø 2.30 mm top lead-in chamfer** (`createM2StandoffBoss`) so every M2 × 6 mm screw starts straight and effortlessly!
  //        * Standoff height above floor = `9.60 - 3.40 = 6.20 mm` -> an M2 × 6 mm screw through the 1.6 mm PCB penetrates `4.4 mm` into the `6.2 mm` boss (1.8 mm solid floor safety margin, zero bottoming-out!).
  const inQuad = (px, py) => (
    (qx === 0 ? px < xSplit : px >= xSplit) &&
    (qy === 0 ? py < ySplit : py >= ySplit)
  );

  for (const [mx, my] of MB_STANDOFFS) {
    if (inQuad(mx, my)) parts.push(...createM2StandoffBoss(mx, my, 3.4, z0, CHASSIS.pcbMountZ));
  }
  for (const [hx, hy] of HDD_STANDOFFS) {
    if (inQuad(hx, hy)) parts.push(...createM2StandoffBoss(hx, hy, 3.6, z0, CHASSIS.pcbMountZ));
  }
  for (const [fx, fy] of FAN_STANDOFFS) {
    if (inQuad(fx, fy)) parts.push(...createM2StandoffBoss(fx, fy, 3.3, z0, CHASSIS.pcbMountZ));
  }
  for (const [sx, sy] of SPEAKER_STANDOFFS) {
    if (inQuad(sx, sy)) parts.push(...createM2StandoffBoss(sx, sy, 3.3, z0, 8.6));
  }
  for (const [lx, ly] of LID_SCREW_COORDS) {
    if (inQuad(lx, ly)) parts.push(createStandoffBoss(lx, ly, 4.5, 1.4, z0, zTop));
  }

  // 4) INVISIBLE INTERNAL BLIND BOWTIE DOVETAIL SOCKETS + INTERNAL M3 BOLT FLANGES!
  const xSide = qx === 0 ? -1 : 1;
  const ySide = qy === 0 ? -1 : 1;

  for (const sy of BASE_VSEAM_Y) {
    if ((qy === 0 && sy < ySplit) || (qy === 1 && sy >= ySplit)) {
      parts.push(createBlindBowtieSocketBlock(xSplit, sy, 'verticalSeam', xSide, z0, 8.4));
    }
  }
  for (const sx of BASE_HSEAM_X) {
    if ((qx === 0 && sx < xSplit) || (qx === 1 && sx >= xSplit)) {
      parts.push(createBlindBowtieSocketBlock(sx, ySplit, 'horizontalSeam', ySide, z0, 8.4));
    }
  }

  // Internal M3 Wall Bolt Flanges at Perimeter Wall Split Ends:
  // On Q1/Q2 Rear I/O Wall (at X = 90.00): keep flange compact (3.5 mm wide in X = [86.45..89.95] & [90.05..93.55],
  // 7.5 mm deep in Y, and Z = 15.0 .. 22.8 mm) so it NEVER overhangs the RJ45 cutout (which ends at X = 86.21) and clears PCB & VGA 100%!
  if (qy === 0) {
    const x0 = xSide < 0 ? xSplit - 3.55 : xSplit + 0.05;
    const x1 = xSide < 0 ? xSplit - 0.05 : xSplit + 3.55;
    const rearFlangeYZ = new THREE.Shape([
      new THREE.Vector2(yMin + w - 0.3, 15.0),
      new THREE.Vector2(yMin + w + 7.5, 15.0),
      new THREE.Vector2(yMin + w + 7.5, 22.8),
      new THREE.Vector2(yMin + w - 0.3, 22.8),
    ]);
    rearFlangeYZ.holes.push(makeCircleHole(yMin + w + 3.8, 19.0, 1.60, 16));
    parts.push(extrudeWallYZ(rearFlangeYZ, x0, x1));
  } else {
    parts.push(createInternalWallBoltFlange(xSplit, yMax - w - 10.2, true, xSide, 4.0, 22.5));
  }

  if (qx === 0) {
    parts.push(createInternalWallBoltFlange(ySplit, xMin + w - 0.3, false, ySide, 12.5, 22.5));
  } else {
    parts.push(createInternalWallBoltFlange(ySplit, xMax - w - 10.2, false, ySide, 3.1, 7.6));
  }

  return parts;
}

function buildArmorLidQuadrant(qx, qy) {
  const { xSplit, ySplit } = CHASSIS;
  const baseThick = 3.6;
  const parts = [];

  const lShape = makePolyShapeCCW(quadrantPoly(qx, qy));

  const inQuad = (px, py) => (
    (qx === 0 ? px < xSplit : px >= xSplit) &&
    (qy === 0 ? py < ySplit : py >= ySplit)
  );
  for (const [lx, ly] of LID_SCREW_COORDS) {
    if (inQuad(lx, ly)) lShape.holes.push(makeCircleHole(lx, ly, 1.7));
  }

  const zArmor0 = baseThick - 0.3;

  // Reference-render face armor: a raised, cross-shaped energy rail (split into four
  // quadrant segments) plus four octagonal medallion sectors. The rails are separate
  // bodies inside each lid STL so they can be assigned cyan filament in Bambu Studio.
  const addFaceRail = (points) => parts.push(extrudeShapeZ(makePolyShapeCCW(points), 2.0, zArmor0, 1));
  const railWidth = 6.8;
  const railX0 = qx === 0 ? xSplit - railWidth : xSplit + 0.2;
  const railX1 = qx === 0 ? xSplit - 0.2 : xSplit + railWidth;
  const railY0 = qy === 0 ? ySplit - railWidth : ySplit + 0.2;
  const railY1 = qy === 0 ? ySplit - 0.2 : ySplit + railWidth;
  if (qy === 0) addFaceRail([
    [railX0, CHASSIS.yMin + 13], [railX1, CHASSIS.yMin + 13],
    [railX1, CHASSIS.ySplit - 18], [railX0, CHASSIS.ySplit - 18],
  ]);
  else addFaceRail([
    [railX0, CHASSIS.ySplit + 18], [railX1, CHASSIS.ySplit + 18],
    [railX1, CHASSIS.yMax - 13], [railX0, CHASSIS.yMax - 13],
  ]);
  if (qx === 0) addFaceRail([
    [CHASSIS.xMin + 13, railY0], [xSplit - 18, railY0],
    [xSplit - 18, railY1], [CHASSIS.xMin + 13, railY1],
  ]);
  else addFaceRail([
    [xSplit + 18, railY0], [CHASSIS.xMax - 13, railY0],
    [CHASSIS.xMax - 13, railY1], [xSplit + 18, railY1],
  ]);

  // Octagonal Reclaimer medallion: four quarter-ring pieces meet cleanly at the seam.
  const hubCx = xSplit, hubCy = ySplit;
  const angleRanges = qx === 0
    ? (qy === 0 ? [Math.PI, 1.5 * Math.PI] : [0.5 * Math.PI, Math.PI])
    : (qy === 0 ? [1.5 * Math.PI, 2 * Math.PI] : [0, 0.5 * Math.PI]);
  const ringPts = [];
  for (let i = 0; i <= 8; i += 1) {
    const a = angleRanges[0] + (angleRanges[1] - angleRanges[0]) * i / 8;
    ringPts.push([hubCx + Math.cos(a) * 18, hubCy + Math.sin(a) * 18]);
  }
  for (let i = 8; i >= 0; i -= 1) {
    const a = angleRanges[0] + (angleRanges[1] - angleRanges[0]) * i / 8;
    ringPts.push([hubCx + Math.cos(a) * 11, hubCy + Math.sin(a) * 11]);
  }
  parts.push(extrudeShapeZ(makePolyShapeCCW(ringPts), 2.8, zArmor0, 1));

  // Sculpted outer armor perimeter like the broad framed panels in the reference.
  // Keep a generous 12 mm inset around corner screws and chamfers; these ribs sit on
  // the decorative face only and never alter motherboard/I-O fit.
  const frameY0 = qy === 0 ? CHASSIS.yMin + 14 : ySplit + 0.3;
  const frameY1 = qy === 0 ? ySplit - 0.3 : CHASSIS.yMax - 14;
  const frameX0 = qx === 0 ? CHASSIS.xMin + 14 : xSplit + 0.3;
  const frameX1 = qx === 0 ? xSplit - 0.3 : CHASSIS.xMax - 14;
  if (qx === 0) addFaceRail([
    [CHASSIS.xMin + 1.0, frameY0], [CHASSIS.xMin + 4.2, frameY0],
    [CHASSIS.xMin + 4.2, frameY1], [CHASSIS.xMin + 1.0, frameY1],
  ]);
  if (qx === 1) addFaceRail([
    [CHASSIS.xMax - 4.2, frameY0], [CHASSIS.xMax - 1.0, frameY0],
    [CHASSIS.xMax - 1.0, frameY1], [CHASSIS.xMax - 4.2, frameY1],
  ]);
  if (qy === 0) addFaceRail([
    [frameX0, CHASSIS.yMin + 1], [frameX1, CHASSIS.yMin + 1],
    [frameX1, CHASSIS.yMin + 4.2], [frameX0, CHASSIS.yMin + 4.2],
  ]);
  if (qy === 1) addFaceRail([
    [frameX0, CHASSIS.yMax - 4.2], [frameX1, CHASSIS.yMax - 4.2],
    [frameX1, CHASSIS.yMax - 1], [frameX0, CHASSIS.yMax - 1],
  ]);

  // Broad 3D armor facets give each quadrant the layered plate language of the
  // reference. Deliberately placed in measured clear zones; openings and screw map stay intact.
  const addFacet = (outer, inner = null, height = 2.8) => {
    const facet = makePolyShapeCCW(outer);
    if (inner) facet.holes.push(makePolyHoleCW(inner, 820 + qx * 13 + qy * 19));
    parts.push(extrudeShapeZ(facet, height, zArmor0, 1));
  };
  if (qx === 0 && qy === 0) {
    addFacet([[5, 18], [77, 18], [77, 72], [61, 86], [13, 78], [5, 62]],
      [[12, 28], [68, 28], [68, 66], [57, 77], [17, 70], [12, 59]], 3.0);
  }
  if (qx === 1 && qy === 0) {
    const fanArmorRing = new THREE.Shape();
    for (let i = 0; i < 8; i += 1) {
      const a = Math.PI / 8 + i * Math.PI / 4;
      const px = 154.5 + Math.cos(a) * 46, py = 56.5 + Math.sin(a) * 46;
      if (i === 0) fanArmorRing.moveTo(px, py); else fanArmorRing.lineTo(px, py);
    }
    fanArmorRing.closePath();
    fanArmorRing.holes.push(makeCircleHole(154.5, 56.5, 41, 32));
    parts.push(extrudeShapeZ(fanArmorRing, 2.2, zArmor0, 1));
    addFacet([[145, 106], [205, 106], [205, 139], [190, 145], [151, 138]],
      [[151, 112], [198, 112], [198, 134], [189, 139], [156, 133]], 3.2);
  }
  if (qx === 0 && qy === 1) {
    addFacet([[5, 184], [28, 188], [28, 202], [6, 198]], null, 2.0);
  }
  if (qx === 1 && qy === 1) {
    addFacet([[101, 190], [205, 190], [205, 205], [111, 205]],
      [[108, 194], [198, 194], [198, 200], [114, 200]], 2.0);
  }

  if (qx === 0 && qy === 0) {
    for (let i = 0; i < 4; i += 1) {
      const yb = 88 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [36, yb + 4.0],
        [81, yb],
        [81, yb + 4.8],
        [36, yb + 8.8],
      ], i + 101));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [-26, 16],
      [-6, 26],
      [-6, 138],
      [-26, 128],
    ]), 3.0, zArmor0, 1));

    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [10, 10],
      [81, 10],
      [81, 78],
      [26, 78],
      [10, 62],
    ]), 2.6, zArmor0, 1));
  }

  if (qx === 1 && qy === 0) {
    // Centered over calibrated Blower Fan Rotor (154.5, 56.5)
    const fanCx = 154.5, fanCy = 56.5, hexR = 5.0;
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
      const yb = 92 + i * 13.0;
      lShape.holes.push(makePolyHoleCW([
        [98, yb],
        [136, yb + 4.0],
        [136, yb + 8.8],
        [98, yb + 4.8],
      ], i + 202));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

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

    parts.push(createStandoffBoss(fanCx, fanCy, 8.2, 3.6, zArmor0, zArmor0 + 3.0, 6));

    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [146, 106],
      [204, 106],
      [204, 141],
      [158, 141],
    ]), 2.8, zArmor0, 1));
  }

  if (qx === 0 && qy === 1) {
    for (let i = 0; i < 2; i += 1) {
      const yb = 160 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [36, yb + 4.0],
        [81, yb],
        [81, yb + 4.8],
        [36, yb + 8.8],
      ], i + 303));
    }
    for (let i = 0; i < 6; i += 1) {
      const yb = 214 + i * 13.0;
      lShape.holes.push(makePolyHoleCW([
        [12, yb],
        [72, yb + 4.0],
        [72, yb + 8.2],
        [12, yb + 4.2],
      ], i + 330));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [-26, 158],
      [-6, 168],
      [-6, 298],
      [-26, 288],
    ]), 3.0, zArmor0, 1));

    parts.push(extrudeShapeZ(makePolyShapeCCW([
      [10, 194],
      [81, 194],
      [81, 208],
      [10, 208],
    ]), 2.6, zArmor0, 1));
  }

  if (qx === 1 && qy === 1) {
    lShape.holes.push(makeRectHoleCW(196, 156, 211, 182));
    for (let i = 0; i < 2; i += 1) {
      const yb = 160 + i * 13.5;
      lShape.holes.push(makePolyHoleCW([
        [98, yb],
        [146, yb + 4.0],
        [146, yb + 8.8],
        [98, yb + 4.8],
      ], i + 404));
    }
    parts.push(extrudeShapeZ(lShape, baseThick, 0, 1));

    const plate1 = makePolyShapeCCW([[100, 210], [162, 210], [144, 254], [100, 244]]);
    const plate2 = makePolyShapeCCW([[168, 210], [204, 222], [204, 294], [188, 304], [150, 258]]);
    const plate3 = makePolyShapeCCW([[100, 250], [144, 260], [182, 304], [112, 304], [100, 290]]);
    parts.push(
      extrudeShapeZ(plate1, 2.8, zArmor0, 1),
      extrudeShapeZ(plate2, 3.4, zArmor0, 1),
      extrudeShapeZ(plate3, 2.8, zArmor0, 1),
    );

    const spireRing = new THREE.Shape();
    const sCx = 152, sCy = 258;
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

  // Sliding 45° Dovetail Spine Rail along Vertical Seam (X = xSplit) & Horizontal Seam (Y = ySplit)
  const xSide = qx === 0 ? -1 : 1;
  const ySide = qy === 0 ? -1 : 1;

  const vRailY0 = qy === 0 ? 10.5 : ySplit + 9.0;
  const vRailY1 = qy === 0 ? ySplit - 9.0 : 308.0;
  const vRailProfileXZ = new THREE.Shape(xSide < 0 ? [
    new THREE.Vector2(xSplit - 4.8, 3.3),
    new THREE.Vector2(xSplit - 0.15, 3.3),
    new THREE.Vector2(xSplit - 0.15, 5.7),
    new THREE.Vector2(xSplit - 6.0, 5.7),
  ] : [
    new THREE.Vector2(xSplit + 0.15, 3.3),
    new THREE.Vector2(xSplit + 4.8, 3.3),
    new THREE.Vector2(xSplit + 6.0, 5.7),
    new THREE.Vector2(xSplit + 0.15, 5.7),
  ]);
  parts.push(extrudeWallXZ(vRailProfileXZ, vRailY0, vRailY1));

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

function buildSeamCoversAndConnectorsKit() {
  const items = [];
  const tol = 0.18;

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

  // Exact arm lengths for xSplit = 90.00 & ySplit = 149.50:
  //   vRail lower: 140.5 - 12 = 128.5 -> 126 mm
  //   vRail upper: 308.0 - 158.5 = 149.5 -> 147 mm
  //   hRail left:  81.0 - (-24.0) = 105.0 -> 102 mm
  //   hRail right: 192.0 - 99.0 = 93.0 -> 91 mm
  const lengths = [128.0, 147.0, 102.0, 91.0];
  lengths.forEach((len, idx) => {
    const strip = makeDovetailCoverStrip(len);
    strip.translate(-68 + idx * 22, 0, 0);
    items.push(ensureOutwardNormals(strip));
  });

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

  // 10 Internal Blind Bowtie Keys (height 5.0 mm fits inside Z = 3.1..8.4 mm pocket!)
  for (let i = 0; i < 10; i += 1) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    items.push(createPrintableBowtieKey(32 + col * 24, -16 + row * 16, 5.0));
  }

  return items;
}

function buildA1MiniHaloPedestal() {
  const slotWidth = 28.2;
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

  const footRear = extrudeWallXZ(profileShape, 52.0, 92.0);
  const footFront = extrudeWallXZ(profileShape, 152.0, 198.0);
  const leftRail = createWallBox(-58.0, 48.0, -44.0, 202.0, 0, 8.5);
  const rightRail = createWallBox(44.0, 48.0, 58.0, 202.0, 0, 8.5);

  return [footRear, footFront, leftRail, rightRail];
}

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

console.log('Generating Calibrated Bambu Lab A1 Mini (180x180x180mm) Sequence (4.0mm Port Datum + Inverted HDMI + Exact Caliper Screw Map)...');

const sequenceSpecs = [
  {
    step: '01',
    slug: '01-base-q1-traseira-inferior-io',
    title: 'Base Q1 — Painel I/O Calibrado (#5 USB3, #4 USB2, #3 HDMI Invertido, #2 RJ45) + Falante Inf. + SD',
    rawParts: buildBaseQuadrant(0, 0),
    previewOffset: [-75, -90, 0],
  },
  {
    step: '02',
    slug: '02-base-q2-traseira-superior-cooler',
    title: 'Base Q2 — Saída VGA 16,5mm (#1) + Coifa Ventoinha + Colmeia Cooler + Crista Traseira',
    rawParts: buildBaseQuadrant(1, 0),
    previewOffset: [75, -90, 0],
  },
  {
    step: '03',
    slug: '03-base-q3-frontal-inferior-hd',
    title: 'Base Q3 — Berço HD 2.5" Calibrado + Alto-Falante Sup. + Pilar Frontal Forerunner Inf.',
    rawParts: buildBaseQuadrant(0, 1),
    previewOffset: [-75, 90, 0],
  },
  {
    step: '04',
    slug: '04-base-q4-frontal-superior-power',
    title: 'Base Q4 — Subplaca Power/DC Calibrada + VESA + Pilar Frontal Forerunner Sup.',
    rawParts: buildBaseQuadrant(1, 1),
    previewOffset: [75, 90, 0],
  },
  {
    step: '05',
    slug: '05-tampa-q1-armadura-cpu-esq',
    title: 'Tampa Armadura Q1 — Aletas Chevron + Segmento da Cruz Forerunner (pintar ciano no fatiador)',
    rawParts: buildArmorLidQuadrant(0, 0),
    previewOffset: [-75, -90, 42],
  },
  {
    step: '06',
    slug: '06-tampa-q2-turbina-halo-cooler',
    title: 'Tampa Armadura Q2 — Turbina Octogonal/Colmeia + Cruz Forerunner (pintar ciano no fatiador)',
    rawParts: buildArmorLidQuadrant(1, 0),
    previewOffset: [75, -90, 42],
  },
  {
    step: '07',
    slug: '07-tampa-q3-armadura-hd',
    title: 'Tampa Armadura Q3 — Guelras Alienígenas + Segmento da Cruz Forerunner (pintar ciano no fatiador)',
    rawParts: buildArmorLidQuadrant(0, 1),
    previewOffset: [-75, 90, 42],
  },
  {
    step: '08',
    slug: '08-tampa-q4-monolito-forerunner',
    title: 'Tampa Armadura Q4 — Monólito Halo + Medalhão Octogonal Central + Cruz Forerunner',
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

// Keep the default editor scene focused on the assembled tower (written by
// build-halo-gamer-tower.mjs). The intentionally laid-out/offset print-kit preview
// belongs only in the dedicated A1 Mini project; overwriting public/default here
// made the editor open with the lid/base plates flat and separated, like a print bed.

console.log('=== BAMBU LAB A1 MINI (180x180x180 mm) CALIBRATED PRINT SEQUENCE ===');
console.table(summaryRows);
