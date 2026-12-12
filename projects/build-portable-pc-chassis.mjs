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

function makeRoundedRectPath(xMin, yMin, xMax, yMax, radius = 6, cw = false, segsPerCorner = 5) {
  const r = Math.min(radius, (xMax - xMin) / 2 - 0.05, (yMax - yMin) / 2 - 0.05);
  const pathObj = cw ? new THREE.Path() : new THREE.Shape();

  const corners = [
    [xMax - r, yMin + r, -Math.PI / 2, 0],
    [xMax - r, yMax - r, 0, Math.PI / 2],
    [xMin + r, yMax - r, Math.PI / 2, Math.PI],
    [xMin + r, yMin + r, Math.PI, 1.5 * Math.PI],
  ];

  const pts = [];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= segsPerCorner; i += 1) {
      const a = a0 + (i / segsPerCorner) * (a1 - a0);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }

  const ordered = cw ? pts.slice().reverse() : pts;
  ordered.forEach(([px, py], idx) => {
    if (idx === 0) pathObj.moveTo(px, py);
    else pathObj.lineTo(px, py);
  });
  pathObj.closePath();
  return pathObj;
}

/**
 * Clockwise polygon hole helper with tiny deterministic sub-0.03mm Y-perturbation
 * so Earcut never hits collinear horizontal hole-bridge degeneracies!
 */
function makePolyHoleCW(ptsCCW, seed = 1) {
  // Ensure CW winding in 2D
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

/**
 * Shaped Port Profiles (in X-Z plane, Z upward from floor):
 *  - Port 5: USB 3.0 Type-A (center X = 20.65 mm)
 *  - Port 4: USB 2.0 Type-A (center X = 38.35 mm)
 *  - Port 3: HDMI Type-A Beveled Profile (center X = 57.89 mm — wider top, chamfered lower corners!)
 *  - Port 2: RJ45 Drop-Jaw Ethernet Keyed Profile (center X = 76.70 mm — stepped T-keyed socket + lower latch well!)
 *  - Port 1: VGA DE-15 D-Subminiature Profile + Hex Nut Clearance (center X = 105.09 mm — trapezoidal D-sub + flanking jackscrew ears!)
 */
function makeUsbHoleCW(cx, zBase = 8.4) {
  // Standard USB-A receptacle + plug overmold clearance: 15.2 mm x 8.0 mm
  return makeRectHoleCW(cx - 7.6, zBase, cx + 7.6, zBase + 8.2);
}

function makeHdmiHoleCW(cx, zBase = 8.6) {
  // Shaped HDMI Type-A profile: beveled bottom corners like a real HDMI port!
  // Total width 16.4 mm, height 6.8 mm, 45° lower bevels
  const hw = 8.2;
  const h = 6.8;
  const bev = 2.2;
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
  // Shaped RJ45 Ethernet port for laptop drop-jaw / hinged receptacle!
  // Laptop RJ45 has:
  //   - Upper wider body for the 8P8C plug body (width 16.4 mm, Z = 8.2 .. 18.8 mm)
  //   - Top central clip tab keyway step (width 7.6 mm, Z = 18.8 .. 20.5 mm) OR bottom hinged jaw + clip tab!
  //   - Notice in the photo of this Lenovo board (crop-bottom-io.png):
  //     Look at port #2 (x=484): the 8 gold pins are at the TOP of the cutout (facing down into the plug),
  //     and the hinged spring-jaw + RJ45 latch tab drops DOWNWARD when you plug the Ethernet cable in!
  //     AND standard RJ45 wallplates have the stepped T-profile:
  //       * Main plug body: width 16.2 mm (cx - 8.1 .. cx + 8.1), Z = 7.4 .. 18.8 mm
  //       * Lower hinged jaw + RJ45 locking clip tab recess: width 9.6 mm (cx - 4.8 .. cx + 4.8), dropping down to Z = 4.6 mm!
  //       * Upper top step (in case clip is up or strain-relief boot): width 11.0 mm, Z = 18.8 .. 20.2 mm!
  //     Plus we also recess the floor/sill directly in front of Port #2 so even bulky booted Cat6 RJ45 plugs click right in!
  return makePolyHoleCW([
    [cx - 5.2, zBase],         // bottom latch/jaw recess left (Z = 5.4)
    [cx + 5.2, zBase],         // bottom latch/jaw recess right
    [cx + 5.2, 7.4],
    [cx + 8.2, 7.4],           // main 8P8C RJ45 plug body right
    [cx + 8.2, 18.8],
    [cx + 5.5, 18.8],          // upper strain-relief / tab step right
    [cx + 5.5, 20.3],
    [cx - 5.5, 20.3],          // upper step left
    [cx - 5.5, 18.8],
    [cx - 8.2, 18.8],          // main 8P8C RJ45 plug body left
    [cx - 8.2, 7.4],
    [cx - 5.2, 7.4],
  ], cx * 2.3);
}

function makeVgaDSubHoleCW(cx, zBase = 7.2) {
  // Shaped VGA DE-15 D-Subminiature cutout + hex jackscrew ears!
  // In crop-bottom-io.png (x=561, port #1):
  //   - Total metal shield width with left/right screw tabs: ~31.0 mm (cx - 15.5 .. cx + 15.5)
  //   - Center D-shaped shell + VGA cable thumbscrew clearance:
  //     * Central trapezoidal D-sub shell: 19.6 mm wide, Z = 7.2 .. 17.8 mm (tapered D-shape)
  //     * Left & Right hex standoff / cable thumbscrew ears: extending to cx ± 15.6 mm at Z = 8.8 .. 16.2 mm!
  return makePolyHoleCW([
    [cx - 9.2, zBase],         // D-sub narrower bottom/base
    [cx + 9.2, zBase],
    [cx + 10.2, 8.8],
    [cx + 15.6, 8.8],          // right VGA hex screw ear bottom
    [cx + 15.6, 16.2],         // right VGA hex screw ear top
    [cx + 10.4, 16.2],
    [cx + 10.0, 18.0],         // D-sub wider top
    [cx - 10.0, 18.0],
    [cx - 10.4, 16.2],
    [cx - 15.6, 16.2],         // left VGA hex screw ear top
    [cx - 15.6, 8.8],          // left VGA hex screw ear bottom
    [cx - 10.2, 8.8],
  ], cx * 1.7);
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

function createStandoffBoss(cx, cy, outerR, innerHoleR, zMin, zMax, segments = 20) {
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

// ============================================================================
// EXACT CALIBRATED COORDINATES FROM ANNOTATED PHOTOGRAPH (in mm)
// ============================================================================
const CHASSIS = {
  xMin: -41.0,
  xMax: 219.0,   // Total Width  = 260.0 mm
  yMin: -6.5,    // Positioned flush with protruding VGA (#1), RJ45 (#2), HDMI (#3), USB 2.0 (#4), USB 3.0 (#5) & Exhaust!
  yMax: 322.0,   // Total Body Length = 328.5 mm (+ 32mm carry handle)
  wall: 3.8,
  floorZ: 3.2,
  pcbMountZ: 8.6, // 5.4 mm standoff height above floor so RJ45 drop-jaw & VGA shield have ideal clearance!
  baseTopZ: 23.0, // 23.0 mm base wall height
  cornerR: 7.0,
};

// 9 Motherboard Screw Standoffs (from copper mounting rings in photo)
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

// 4 HDD Caddy Mounting Ears (WD5000LPCX plugged directly into SATA connector)
const HDD_STANDOFFS = [
  [1.47, 195.72],
  [73.38, 194.62],
  [1.11, 281.98],
  [73.75, 313.31],
];

// 3 Blower Fan Mounting Tabs
const FAN_STANDOFFS = [
  [152.65, 96.94],
  [188.79, 76.30],
  [123.89, 71.14],
];

// 4 Stereo Speaker Mounting Ears
const SPEAKER_STANDOFFS = [
  [-19.54, 33.91],
  [29.50, 40.91],
  [-23.97, 196.09],
  [-9.22, 254.70],
];

/**
 * 1. Base Floor Plate (Z = 0 .. 3.2mm)
 * Includes:
 *   - RJ45 Drop-Jaw Bottom Relief Notch right under Port #2 (X = 76.7 mm) so thick Cat6 plugs click cleanly!
 *   - Fan Bottom Intake Slots under Blower Fan (161.9, 61.9)
 *   - CPU/RAM Bottom Cooling Vents
 *   - VESA 75x75 & 100x100mm Mount
 */
function buildChassisFloorPlate() {
  const floorShape = makeRoundedRectPath(
    CHASSIS.xMin,
    CHASSIS.yMin,
    CHASSIS.xMax,
    CHASSIS.yMax,
    CHASSIS.cornerR,
    false,
  );

  // Fan Bottom Intake Slots centered at (161.9, 61.9)
  const fanCx = 161.9;
  const fanCy = 61.9;
  for (let dy = -20; dy <= 20; dy += 8) {
    const halfLen = Math.sqrt(Math.max(16, 26 * 26 - dy * dy));
    floorShape.holes.push(makeRectHoleCW(
      fanCx - halfLen,
      fanCy + dy - 2.2,
      fanCx + halfLen,
      fanCy + dy + 2.2,
    ));
  }

  // Bottom CPU/RAM cooling slots
  for (let y = 98; y <= 154; y += 11) {
    floorShape.holes.push(makeRectHoleCW(38, y - 2.0, 104, y + 2.0));
  }

  // VESA 75x75 & 100x100mm universal monitor-back mounting holes in upper-right bay
  const vesaCx = 150.0;
  const vesaCy = 262.0;
  for (const [vx, vy] of [
    [-37.5, -37.5], [37.5, -37.5], [-37.5, 37.5], [37.5, 37.5],
    [-50.0, -50.0], [50.0, -50.0], [-50.0, 50.0], [50.0, 50.0],
  ]) {
    floorShape.holes.push(makeCircleHole(vesaCx + vx, vesaCy + vy, 2.25));
  }

  return extrudeShapeZ(floorShape, CHASSIS.floorZ, 0, 8);
}

/**
 * 2. Four Single-Piece Watertight Perimeter Walls with Keyed Port Cutouts (#1..#5) & Fan Exhaust Bracket!
 *   - #5: USB 3.0        (X = 20.65 mm)
 *   - #4: USB 2.0        (X = 38.35 mm)
 *   - #3: HDMI           (X = 57.89 mm — beveled HDMI silhouette)
 *   - #2: RJ45 Ethernet  (X = 76.70 mm — keyed T-socket + drop-jaw clip clearance + external plug guide shroud!)
 *   - #1: VGA DE-15      (X = 105.09 mm — trapezoidal D-Sub + left/right hex screw ears: X = 89.5 .. 120.7 mm!)
 *   - Fan Hot-Air Exhaust (X = 122.0 .. 193.5 mm — high-airflow radiator grille matching red bracket in photo!)
 *   - Right Wall: DC Power Input Jack + Power Button / Sub-board Edge (Y = 148.0 .. 182.0 mm)
 */
function buildSinglePiecePerimeterWalls() {
  const w = CHASSIS.wall;
  const z0 = CHASSIS.floorZ - 0.3; // 2.9mm
  const zTop = CHASSIS.baseTopZ;   // 23.0mm

  // A) BOTTOM / VENT-SIDE I/O WALL (along X, at Y = [-6.45 .. -2.65])
  const botWallShape = new THREE.Shape();
  const bx0 = CHASSIS.xMin + CHASSIS.cornerR;
  const bx1 = CHASSIS.xMax - CHASSIS.cornerR;
  botWallShape.moveTo(bx0, z0);
  botWallShape.lineTo(bx1, z0);
  botWallShape.lineTo(bx1, zTop);
  botWallShape.lineTo(bx0, zTop);
  botWallShape.closePath();

  // #5: USB 3.0 (X = 20.65 mm -> [13.05 .. 28.25])
  botWallShape.holes.push(makeUsbHoleCW(20.65, 8.4));

  // #4: USB 2.0 (X = 38.35 mm -> [30.75 .. 45.95])
  botWallShape.holes.push(makeUsbHoleCW(38.35, 8.4));

  // #3: HDMI (X = 57.89 mm -> [49.69 .. 66.09], beveled HDMI profile!)
  botWallShape.holes.push(makeHdmiHoleCW(57.89, 8.6));

  // #2: RJ45 Ethernet (X = 76.70 mm -> [68.50 .. 84.90], keyed 8P8C + drop-jaw latch profile!)
  botWallShape.holes.push(makeRj45KeyedHoleCW(76.70, 5.4));

  // #1: VGA DE-15 (X = 105.09 mm -> [89.49 .. 120.69], D-Sub trapezoid + hex jackscrew ears!)
  botWallShape.holes.push(makeVgaDSubHoleCW(105.09, 7.2));

  // Blower Fan Radiator Exhaust Grille (marked in red bracket: X = 123.0 .. 193.0 mm -> 70 mm wide!)
  // 6 wide vertical airflow louvers (9.6mm wide openings, thin 2.0mm protective aerodynamic ribs)
  for (let i = 0; i < 6; i += 1) {
    const ex = 123.2 + i * 11.6;
    botWallShape.holes.push(makeRectHoleCW(ex, 7.4, ex + 9.6, 20.6));
  }

  const bottomWall = extrudeWallXZ(botWallShape, CHASSIS.yMin + 0.05, CHASSIS.yMin + w);

  // Add a molded RJ45 Keyed Socket Bezel Frame on the inside/outside of Port #2 (Y = -6.4 .. -1.2 mm)
  // so the laptop's hinged RJ45 jack has a physical snap-in guide tunnel!
  const rj45ShroudShape = new THREE.Shape([
    new THREE.Vector2(66.8, 4.2),
    new THREE.Vector2(86.6, 4.2),
    new THREE.Vector2(86.6, 21.6),
    new THREE.Vector2(66.8, 21.6),
  ]);
  rj45ShroudShape.holes.push(makeRj45KeyedHoleCW(76.70, 5.4));
  const rj45KeyedShroud = extrudeWallXZ(rj45ShroudShape, CHASSIS.yMin - 1.2, CHASSIS.yMin + w + 1.4);

  // Add a molded Hot-Air Exhaust Shroud Hood around the Blower Fan Radiator (X = 121.5 .. 194.8 mm)
  // channeling hot air straight out away from the VGA cable (#1)!
  const exhaustShroudShape = new THREE.Shape([
    new THREE.Vector2(121.8, 5.8),
    new THREE.Vector2(194.8, 5.8),
    new THREE.Vector2(194.8, 22.0),
    new THREE.Vector2(121.8, 22.0),
  ]);
  exhaustShroudShape.holes.push(makeRectHoleCW(123.2, 7.4, 193.0, 20.6));
  const exhaustDuctHood = extrudeWallXZ(exhaustShroudShape, CHASSIS.yMin - 1.8, CHASSIS.yMin + 0.4);

  // B) TOP WALL (along X, at Y = [318.2 .. 321.95])
  const topWallShape = new THREE.Shape([
    new THREE.Vector2(bx0, z0),
    new THREE.Vector2(bx1, z0),
    new THREE.Vector2(bx1, zTop),
    new THREE.Vector2(bx0, zTop),
  ]);
  for (let tx = 105; tx <= 195; tx += 18) {
    topWallShape.holes.push(makeRectHoleCW(tx, 9.0, tx + 12.0, 18.8));
  }
  const topWall = extrudeWallXZ(topWallShape, CHASSIS.yMax - w, CHASSIS.yMax - 0.05);

  // C) LEFT WALL (along Y, at X = [-40.95 .. -37.2])
  const ly0 = CHASSIS.yMin + CHASSIS.cornerR;
  const ly1 = CHASSIS.yMax - CHASSIS.cornerR;

  const leftWallShape = new THREE.Shape([
    new THREE.Vector2(ly0, z0),
    new THREE.Vector2(ly1, z0),
    new THREE.Vector2(ly1, zTop),
    new THREE.Vector2(ly0, zTop),
  ]);
  // Bottom-Left Speaker Grille Slots
  for (let sy = 20.0; sy <= 47.0; sy += 6.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 4.5, 18.8));
  }
  // SD Card / Optical Bay Access Window
  leftWallShape.holes.push(makeRectHoleCW(95.0, 8.0, 138.0, 18.4));
  // Top-Left Speaker Grille Slots
  for (let sy = 204.0; sy <= 266.0; sy += 8.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 6.0, 18.8));
  }
  const leftWall = extrudeWallYZ(leftWallShape, CHASSIS.xMin + 0.05, CHASSIS.xMin + w);

  // D) RIGHT WALL (along Y, at X = [215.2 .. 218.95])
  // Features the DC-In Power Connector & Power Button / Audio Sub-board Edge (Y = 148.0 .. 184.0)
  const rightWallShape = new THREE.Shape([
    new THREE.Vector2(ly0, z0),
    new THREE.Vector2(ly1, z0),
    new THREE.Vector2(ly1, zTop),
    new THREE.Vector2(ly0, zTop),
  ]);
  rightWallShape.holes.push(makeRectHoleCW(148.0, 7.4, 184.0, 19.8));
  const rightWall = extrudeWallYZ(rightWallShape, CHASSIS.xMax - w, CHASSIS.xMax - 0.05);

  // E) 4 Rounded Corner Wall Pillars (M3 Lid Screw Pillars)
  const cornerPillars = [
    [CHASSIS.xMin + 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMin + 8.5, CHASSIS.yMax - 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMax - 8.5],
  ].map(([cx, cy]) => createStandoffBoss(cx, cy, 8.2, 1.4, z0 - 0.1, zTop));

  return [
    bottomWall,
    rj45KeyedShroud,
    exhaustDuctHood,
    topWall,
    leftWall,
    rightWall,
    ...cornerPillars,
  ];
}

/**
 * 3. Integrated Portable Carry Handle on Top Edge (opposite the I/O & Fan Exhaust edge,
 * so when standing on a desk or carried, cables & hot air exit cleanly on the I/O side!)
 */
function buildPortableCarryHandle() {
  const cx = (CHASSIS.xMin + CHASSIS.xMax) / 2;
  const yBase = CHASSIS.yMax - 1.8;
  const handleOuter = makeRoundedRectPath(
    cx - 68.0,
    yBase,
    cx + 68.0,
    yBase + 32.0,
    11.0,
    false,
    6,
  );
  handleOuter.holes.push(makeRoundedRectPath(
    cx - 48.0,
    yBase + 6.5,
    cx + 48.0,
    yBase + 23.5,
    7.0,
    true,
    5,
  ));

  return extrudeShapeZ(handleOuter, 18.0, 0.05, 1);
}

/**
 * 4. Internal Calibrated Standoffs, Fan Duct Baffle (separates hot exhaust from motherboard intake!),
 * HDD Anti-Vibration Cradle & Stiffening Ribs
 */
function buildInternalMounts() {
  const mounts = [];
  const zFloor = CHASSIS.floorZ - 0.3;

  // 9 Motherboard Standoffs (Z = 2.9 .. 8.6mm)
  for (const [mx, my] of MB_STANDOFFS) {
    mounts.push(createStandoffBoss(mx, my, 3.7, 1.15, zFloor, CHASSIS.pcbMountZ));
  }

  // 4 HDD Caddy Standoffs (Z = 2.9 .. 9.4mm)
  for (const [hx, hy] of HDD_STANDOFFS) {
    mounts.push(createStandoffBoss(hx, hy, 3.8, 1.2, zFloor, 9.4));
  }

  // HDD Side Guide Rails
  mounts.push(createWallBox(3.5, 212, 6.2, 272, zFloor, 14.0));
  mounts.push(createWallBox(78.6, 212, 81.3, 295, zFloor, 14.0));

  // 3 Blower Fan Standoffs (Z = 2.9 .. 8.6mm)
  for (const [fx, fy] of FAN_STANDOFFS) {
    mounts.push(createStandoffBoss(fx, fy, 3.4, 1.1, zFloor, CHASSIS.pcbMountZ));
  }

  // Internal Thermal Air-Dam Wall next to Blower Fan Right Edge (X = 196.5..199.5, Y = -2.5..68.0)
  // Prevents hot exhaust air from recirculating back inside the right side of the chassis!
  mounts.push(createWallBox(196.5, -2.5, 199.5, 68.0, zFloor, 20.5));

  // 4 Stereo Speaker Mounting Posts
  for (const [sx, sy] of SPEAKER_STANDOFFS) {
    mounts.push(createStandoffBoss(sx, sy, 3.3, 1.1, zFloor, 7.6));
  }

  // 4 Mid-Side Lid Screw Pillars
  const midLidPillars = [
    [CHASSIS.xMin + 6.5, 108.0],
    [CHASSIS.xMax - 6.5, 108.0],
    [CHASSIS.xMin + 6.5, 215.0],
    [CHASSIS.xMax - 6.5, 215.0],
  ];
  for (const [lx, ly] of midLidPillars) {
    mounts.push(createStandoffBoss(lx, ly, 4.4, 1.4, zFloor, CHASSIS.baseTopZ));
  }

  // Internal stiffening & spare SSD/battery bay divider ribs
  mounts.push(createWallBox(92.0, 205.0, 211.0, 208.2, zFloor, 6.8));
  mounts.push(createWallBox(88.0, 209.0, 91.2, 314.0, zFloor, 6.8));

  return mounts;
}

/**
 * 5. Matching Ventilated Top Lid Cover (`Tampa Superior Ventilada`)
 */
function buildVentilatedTopLid(zOffset = 0) {
  const lidThickness = 3.4;
  const lidShape = makeRoundedRectPath(
    CHASSIS.xMin,
    CHASSIS.yMin,
    CHASSIS.xMax,
    CHASSIS.yMax,
    CHASSIS.cornerR,
    false,
  );

  // 8 M3 Lid Screw Holes
  const lidHoles = [
    [CHASSIS.xMin + 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMin + 6.5, 108.0],
    [CHASSIS.xMax - 6.5, 108.0],
    [CHASSIS.xMin + 6.5, 215.0],
    [CHASSIS.xMax - 6.5, 215.0],
    [CHASSIS.xMin + 8.5, CHASSIS.yMax - 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMax - 8.5],
  ];
  for (const [lx, ly] of lidHoles) {
    lidShape.holes.push(makeCircleHole(lx, ly, 1.7));
  }

  // Fan Top Air Intake Grille directly over the Blower Fan Rotor (161.9, 61.9)
  const fanCx = 161.9;
  const fanCy = 61.9;
  for (let dy = -24; dy <= 24; dy += 8.0) {
    const halfLen = Math.sqrt(Math.max(18, 29 * 29 - dy * dy));
    lidShape.holes.push(makeRectHoleCW(
      fanCx - halfLen,
      fanCy + dy - 2.2,
      fanCx + halfLen,
      fanCy + dy + 2.2,
    ));
  }

  // CPU Heatpipe & DDR3L RAM Airflow Louvers
  for (let y = 92; y <= 176; y += 12.0) {
    lidShape.holes.push(makeRectHoleCW(44, y - 2.2, 92, y + 2.2));
    lidShape.holes.push(makeRectHoleCW(100, y - 2.2, 148, y + 2.2));
  }

  // 2.5" HDD Cooling Slots
  for (let y = 216; y <= 293; y += 13.0) {
    lidShape.holes.push(makeRectHoleCW(14, y - 2.0, 70, y + 2.0));
  }

  // Top Inspection/Button Window over Right Sub-Board Power/DC area
  lidShape.holes.push(makeRectHoleCW(196, 152, 211, 178));

  return extrudeShapeZ(lidShape, lidThickness, zOffset, 8);
}

console.log('Rebuilding Portable PC Chassis with Exact Annotated Port Profiles (#1 VGA, #2 Keyed RJ45, #3 HDMI, #4 USB 2.0, #5 USB 3.0 + Fan Exhaust)...');

const centerShiftX = -(CHASSIS.xMin + CHASSIS.xMax) / 2;
const centerShiftY = -(CHASSIS.yMin + CHASSIS.yMax) / 2;

function centerGeometryXY(geom) {
  const g = geom.clone();
  g.translate(centerShiftX, centerShiftY, 0);
  return primitiveTools.normalizeGeometry(g);
}

const floorPlate = centerGeometryXY(buildChassisFloorPlate());
const wallParts = buildSinglePiecePerimeterWalls().map(centerGeometryXY);
const carryHandle = centerGeometryXY(buildPortableCarryHandle());
const internalMounts = buildInternalMounts().map(centerGeometryXY);

const baseRaw = geometryTools.combineGeometries([
  floorPlate,
  ...wallParts,
  carryHandle,
  ...internalMounts,
]);
const { geometry: baseMesh, report: baseReport } = geometryTools.repairMeshGeometry(baseRaw, {
  tolerance: 1e-4,
});

const lidPrintableRaw = centerGeometryXY(buildVentilatedTopLid(0));
const { geometry: lidMesh, report: lidReport } = geometryTools.repairMeshGeometry(lidPrintableRaw, {
  tolerance: 1e-4,
});

const lidBesideBase = lidPrintableRaw.clone();
lidBesideBase.translate(275, 0, 0);
primitiveTools.normalizeGeometry(lidBesideBase);

const fullPreviewRaw = geometryTools.combineGeometries([baseMesh, lidBesideBase]);
const { geometry: fullPreviewMesh, report: fullReport } = geometryTools.repairMeshGeometry(fullPreviewRaw, {
  tolerance: 1e-4,
});

baseMesh.computeBoundingBox();
const baseSize = new THREE.Vector3();
baseMesh.boundingBox.getSize(baseSize);

const baseStlPath = path.join(rootDir, 'exports', 'carcaca-pc-portatil-base.stl');
const lidStlPath = path.join(rootDir, 'exports', 'carcaca-pc-portatil-tampa.stl');
const projectPath = path.join(rootDir, 'projects', 'carcaca-pc-portatil.forma3d.json');
const publicProjectPath = path.join(rootDir, 'public', 'default-project.forma3d.json');

saveStlFile(baseMesh, baseStlPath, { binary: true });
saveStlFile(lidMesh, lidStlPath, { binary: true });

// Aim default camera directly at the annotated I/O + Fan Exhaust edge (-Y front-bottom edge) so the user immediately sees #5 USB3, #4 USB2, #3 HDMI, #2 Keyed RJ45, #1 VGA & Fan Exhaust!
const cameraConfig = {
  position: [20, -340, 145],
  target: [15, -80, 12],
  up: [0, 0, 1],
};

const bodyNames = [
  'Base Principal do Gabinete (c/ VESA 75/100 e Entradas de Ar)',
  'Painel I/O (#5 USB3, #4 USB2, #3 HDMI, #2 RJ45, #1 VGA + Exaustor)',
  'Moldura de Encaixe RJ45 (#2 Keyed Socket)',
  'Coifa Exaustora de Ar Quente da Ventoinha',
  'Parede Traseira Oposta',
  'Parede Lateral Esquerda (Grades Alto-Falantes + Slot SD)',
  'Parede Lateral Direita (Conector DC / Botão Power)',
  'Coluna Canto Inf. Esquerdo',
  'Coluna Canto Inf. Direito',
  'Coluna Canto Sup. Esquerdo',
  'Coluna Canto Sup. Direito',
  'Alça Integrada de Transporte (PC Portátil)',
  ...Array.from({ length: 9 }, (_, i) => `Standoff Placa-Mãe M2.5 #${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `Standoff HD 2.5" WD5000LPCX #${i + 1}`),
  'Guia Antivibração HD Esq.',
  'Guia Antivibração HD Dir.',
  ...Array.from({ length: 3 }, (_, i) => `Standoff Cooler Blower #${i + 1}`),
  'Defletor Térmico Interno do Cooler (Anti-Recirculação)',
  ...Array.from({ length: 4 }, (_, i) => `Pino Alto-Falante Estéreo #${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `Coluna Lateral Tampa M3 #${i + 1}`),
  'Nervura Estrutural Horizontal (Baia Extra SSD/Cabos)',
  'Nervura Estrutural Vertical (Baia Extra SSD/Cabos)',
  'Tampa Superior Ventilada (c/ Grelha Cooler, CPU/RAM e HD)',
];

saveForma3DProject(fullPreviewMesh, projectPath, {
  name: 'carcaca-pc-portatil',
  objectNames: bodyNames,
  camera: cameraConfig,
});

saveForma3DProject(fullPreviewMesh, publicProjectPath, {
  name: 'carcaca-pc-portatil',
  objectNames: bodyNames,
  camera: cameraConfig,
});

console.log('--- Updated Portable PC Chassis Summary ---');
console.log(`Base Chassis Dimensions: X=${baseSize.x.toFixed(1)} mm x Y=${baseSize.y.toFixed(1)} mm x Z=${baseSize.z.toFixed(1)} mm`);
console.log(`Base Triangles: ${geometryTools.triangleCount(baseMesh)} | Boundary: ${baseReport.boundaryEdges} | NonManifold: ${baseReport.nonManifoldEdges} | Warnings:`, baseReport.warnings);
console.log(`Lid Triangles:  ${geometryTools.triangleCount(lidMesh)}  | Boundary: ${lidReport.boundaryEdges}  | NonManifold: ${lidReport.nonManifoldEdges}  | Warnings:`, lidReport.warnings);
console.log(`Preview Bodies: ${geometryTools.collectConnectedComponents(fullPreviewMesh).length} | Warnings:`, fullReport.warnings);
console.log(`Base STL: ${(fs.statSync(baseStlPath).size / 1024).toFixed(1)} KB`);
console.log(`Lid STL:  ${(fs.statSync(lidStlPath).size / 1024).toFixed(1)} KB`);
