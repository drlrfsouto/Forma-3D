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

/**
 * Create an angular sci-fi chamfered octagon-rectangle contour (Forerunner / Alienware gamer chassis silhouette!)
 */
function makeForerunnerChamferedRect(xMin, yMin, xMax, yMax, chamferX = 16, chamferY = 22, cw = false) {
  const pts = [
    [xMin + chamferX, yMin],
    [xMax - chamferX, yMin],
    [xMax, yMin + chamferY],
    [xMax, yMax - chamferY],
    [xMax - chamferX, yMax],
    [xMin + chamferX, yMax],
    [xMin, yMax - chamferY],
    [xMin, yMin + chamferY],
  ];
  const ordered = cw ? pts.slice().reverse() : pts;
  const pathObj = cw ? new THREE.Path() : new THREE.Shape();
  ordered.forEach(([px, py], idx) => {
    if (idx === 0) pathObj.moveTo(px, py);
    else pathObj.lineTo(px, py);
  });
  pathObj.closePath();
  return pathObj;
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
    const a = (Math.PI / 6) + (i * Math.PI) / 3; // pointy-top alien hexagon!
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
 * Shaped Port Profiles (#1..#5) — Preserved 1:1 from Calibrated Motherboard Measurements!
 */
function makeUsbHoleCW(cx) {
  const hw = 7.10; // 13.40 mm + 0.80 mm clearance
  return makeRectHoleCW(cx - hw, PORT_ZERO_Z - 0.4, cx + hw, PORT_ZERO_Z + 7.0);
}

function makeHdmiInvertedHoleCW(cx) {
  const hw = 8.05; // 15.30 mm + 0.80 mm clearance (INVERTED: flat base on bottom, beveled shoulders on top!)
  const zBot = PORT_ZERO_Z - 0.4;
  const zTop = PORT_ZERO_Z + 6.2;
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

function makeRj45KeyedHoleCW(cx) {
  const hwBase = 8.45;    // 16.90 mm lower socket body clearance (16.50 mm + 0.40 mm)
  const hwPlug = 6.10;    // 12.20 mm upper RJ45 plug guide chamber (standard RJ45 plug = 11.68 mm)
  const latchHw = 3.40;   // 6.80 mm top latch tab slot
  const zBot = PORT_ZERO_Z - 0.4;       // 5.20 mm
  const zPcbTop = PORT_ZERO_Z + 5.8;    // 11.40 mm
  const zBodyTop = PORT_ZERO_Z + 11.4;  // 17.00 mm
  const zLatchTop = PORT_ZERO_Z + 13.6; // 19.20 mm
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

function makeVgaLaptopDSubHoleCW(cx) {
  const hwTop = 8.75; // 16.50 mm + 1.00 mm clearance (earless laptop DE-15 D-Sub!)
  const hwBot = 7.55;
  const zBot = PORT_ZERO_Z + 0.4;
  const zTop = PORT_ZERO_Z + 9.2;
  return makePolyHoleCW([
    [cx - hwBot, zBot],
    [cx + hwBot, zBot],
    [cx + hwTop, zTop],
    [cx - hwTop, zTop],
  ], cx * 1.7);
}

// ============================================================================
// EXACT CALIPER-TRILATERATED COORDINATES FROM USER'S MAP (IMG_1955 + IMG_1953 + IMG_1954)
// ============================================================================
const CHASSIS = {
  xMin: -41.0,
  xMax: 219.0,   // Width  = 260.0 mm
  yMin: -4.8,    // Shifted +1.7 mm closer to PCB so USB/HDMI/VGA protrude nicely into the 4.0 mm wall cutouts!
  yMax: 320.0,   // Length = 324.8 mm (NO carry handle!)
  wall: 4.0,
  floorZ: 3.4,
  pcbMountZ: 9.60, // +4.0 mm above port zero-plane (5.60 mm)!
  baseTopZ: 23.5,
  chamferX: 14.0,
  chamferY: 14.0,
};

const PORT_ZERO_Z = CHASSIS.pcbMountZ - 4.0; // 5.60 mm!

const MB_STANDOFFS = [
  [3.10, 3.98],
  [67.11, 11.96],
  [94.68, 8.39],
  [32.91, 40.97],
  [70.58, 65.34],
  [4.01, 77.13],
  [82.97, 182.79],
  [5.32, 191.17],
  [138.39, 188.36],
  [190.46, 190.12],
];

const HDD_STANDOFFS = [
  [-28.46, 216.13],
  [5.35, 276.36],
  [77.61, 304.32],
];

const FAN_STANDOFFS = [
  [116.30, 36.80],
  [145.59, 90.87],
  [189.10, 29.12],
];

const SPEAKER_STANDOFFS = [
  [-17.81, 32.11],
  [-10.97, 271.44],
];

const LID_SCREW_COORDS = [
  [CHASSIS.xMin + 15.5, CHASSIS.yMin + 15.5],
  [CHASSIS.xMax - 15.5, CHASSIS.yMin + 15.5],
  [CHASSIS.xMin + 7.5, 108.0],
  [CHASSIS.xMax - 7.5, 108.0],
  [CHASSIS.xMin + 7.5, 200.0],
  [CHASSIS.xMax - 7.5, 215.0],
  [CHASSIS.xMin + 15.5, CHASSIS.yMax - 15.5],
  [CHASSIS.xMax - 15.5, CHASSIS.yMax - 15.5],
];

/**
 * 1. Halo Forerunner Back-Armor Floor Plate (Z = 0 .. 3.4mm) + Exterior Alien Armor Plates (protruding on back or stepped edge!)
 * Keeps Z = 0 completely flat for support-free 3D printing!
 */
function buildForerunnerFloorPlate() {
  const floorShape = makeForerunnerChamferedRect(
    CHASSIS.xMin,
    CHASSIS.yMin,
    CHASSIS.xMax,
    CHASSIS.yMax,
    CHASSIS.chamferX,
    CHASSIS.chamferY,
    false,
  );

  // Hexagonal Alien Honeycomb Intake Matrix on the rear/floor behind Blower Fan (154.5, 56.5)
  const fanCx = 154.5;
  const fanCy = 56.5;
  const hexR = 4.5;
  const dx = hexR * 1.85;
  const dy = hexR * 1.62;
  for (let row = -3; row <= 3; row += 1) {
    for (let col = -3; col <= 3; col += 1) {
      const hx = fanCx + col * dx + (Math.abs(row) % 2 === 1 ? dx * 0.5 : 0);
      const hy = fanCy + row * dy;
      if (
        Math.hypot(hx - fanCx, hy - fanCy) <= 25.5 &&
        Math.hypot(hx - 145.59, hy - 90.87) >= 9.0 &&
        Math.hypot(hx - 189.10, hy - 29.12) >= 9.0
      ) {
        floorShape.holes.push(makeHexHoleCW(hx, hy, hexR * 0.78, row * 11 + col));
      }
    }
  }

  // Angular Forerunner Slanted Energy-Conduit Vents behind CPU/RAM (X = 40..102, Y = 96..156)
  for (let i = 0; i < 5; i += 1) {
    const y0 = 96 + i * 13.0;
    floorShape.holes.push(makePolyHoleCW([
      [40, y0],
      [102, y0 + 5.0],
      [102, y0 + 9.2],
      [40, y0 + 4.2],
    ], i + 50));
  }

  // VESA 75x75 & 100x100mm Mounting Holes
  const vesaCx = 150.0;
  const vesaCy = 262.0;
  for (const [vx, vy] of [
    [-37.5, -37.5], [37.5, -37.5], [-37.5, 37.5], [37.5, 37.5],
    [-50.0, -50.0], [50.0, -50.0], [-50.0, 50.0], [50.0, 50.0],
  ]) {
    floorShape.holes.push(makeCircleHole(vesaCx + vx, vesaCy + vy, 2.25));
  }

  return extrudeShapeZ(floorShape, CHASSIS.floorZ, 0, 4);
}

/**
 * 2. Perimeter Armor Walls with Angular Halo Forerunner / Covenant Side Exoskeleton Ribs + Exact Ports (#1..#5) & Exhaust!
 * Notice: NO carry handle on top! Instead, the top/crest features a sculpted Forerunner Monolith Crown!
 */
function buildForerunnerPerimeterWalls() {
  const w = CHASSIS.wall;
  const z0 = CHASSIS.floorZ - 0.3;
  const zTop = CHASSIS.baseTopZ;

  const bx0 = CHASSIS.xMin + CHASSIS.chamferX;
  const bx1 = CHASSIS.xMax - CHASSIS.chamferX;
  const ly0 = CHASSIS.yMin + CHASSIS.chamferY;
  const ly1 = CHASSIS.yMax - CHASSIS.chamferY;

  // A) I/O + FAN EXHAUST WALL (Y = [-6.45 .. -2.45]) — Becomes REAR VERTICAL SPINE when standing on the Desktop Tower Base!
  const botWallShape = new THREE.Shape([
    new THREE.Vector2(bx0, z0),
    new THREE.Vector2(bx1, z0),
    new THREE.Vector2(bx1, zTop),
    new THREE.Vector2(bx0, zTop),
  ]);
  botWallShape.holes.push(makeUsbHoleCW(19.96));              // #5 USB 3.0 (13.4mm + clearance)
  botWallShape.holes.push(makeUsbHoleCW(37.73));              // #4 USB 2.0 (13.4mm + clearance)
  botWallShape.holes.push(makeHdmiInvertedHoleCW(57.03));     // #3 HDMI INVERTED (15.3mm + clearance)
  botWallShape.holes.push(makeRj45KeyedHoleCW(77.76));        // #2 Keyed RJ45 (16.5mm + clearance)
  botWallShape.holes.push(makeVgaLaptopDSubHoleCW(103.43));   // #1 Laptop VGA (16.5mm + clearance)
  for (let i = 0; i < 6; i += 1) {
    const ex = 116.8 + i * 11.4;
    botWallShape.holes.push(makeRectHoleCW(ex, 6.4, ex + 9.4, 20.4)); // Fan Radiator Exhaust
  }
  const bottomWall = extrudeWallXZ(botWallShape, CHASSIS.yMin + 0.05, CHASSIS.yMin + w);

  // Molded RJ45 Keyed Socket Bezel (#2)
  const rj45ShroudShape = new THREE.Shape([
    new THREE.Vector2(67.6, 3.8),
    new THREE.Vector2(88.0, 3.8),
    new THREE.Vector2(88.0, 21.2),
    new THREE.Vector2(67.6, 21.2),
  ]);
  rj45ShroudShape.holes.push(makeRj45KeyedHoleCW(77.76));
  const rj45KeyedShroud = extrudeWallXZ(rj45ShroudShape, CHASSIS.yMin - 1.4, CHASSIS.yMin + w - 0.2);

  // Aggressive Angular Halo Exhaust Thruster Shroud around Fan Radiator (X = 114.6 .. 188.4)
  const exhaustShroudShape = new THREE.Shape([
    new THREE.Vector2(114.6, 4.8),
    new THREE.Vector2(188.4, 4.8),
    new THREE.Vector2(186.6, 22.5),
    new THREE.Vector2(116.2, 22.5),
  ]);
  exhaustShroudShape.holes.push(makeRectHoleCW(116.8, 6.4, 184.8, 20.4));
  const exhaustDuctHood = extrudeWallXZ(exhaustShroudShape, CHASSIS.yMin - 2.6, CHASSIS.yMin + 0.4);

  // B) FRONT GAMER FACADE WALL (Y = [318.0 .. 321.95], NO HANDLE! Becomes the FRONT FACE of the Desktop Tower!)
  const topWallShape = new THREE.Shape([
    new THREE.Vector2(bx0, z0),
    new THREE.Vector2(bx1, z0),
    new THREE.Vector2(bx1, zTop),
    new THREE.Vector2(bx0, zTop),
  ]);
  // Sleek Alien Intake Gill Slits on Front Tower Face (X = 104 .. 196)
  for (let tx = 106; tx <= 186; tx += 16) {
    topWallShape.holes.push(makePolyHoleCW([
      [tx, 8.5],
      [tx + 10.5, 8.5],
      [tx + 12.5, 18.5],
      [tx + 2.0, 18.5],
    ], tx));
  }
  const topWall = extrudeWallXZ(topWallShape, CHASSIS.yMax - w, CHASSIS.yMax - 0.05);

  // Sculpted Halo Forerunner Front Bezel Armor Spine along Y = [321.8 .. 329.5] (Replaces the handle with a badass alien gamer tower front crest!)
  const frontBezelBlades = [];
  const cxMid = (CHASSIS.xMin + CHASSIS.xMax) / 2; // 89.0 mm
  // Left & Right Armored Pylons flanking a glowing-look recessed Halo Energy Core Channel on the front tower face!
  const leftPylon = extrudeShapeZ(makePolyShapeCCW([
    [bx0 + 6, CHASSIS.yMax - 0.5],
    [cxMid - 14, CHASSIS.yMax - 0.5],
    [cxMid - 22, CHASSIS.yMax + 7.5],
    [bx0 + 18, CHASSIS.yMax + 7.5],
  ]), zTop - 1.5, 0.05, 1);

  const rightPylon = extrudeShapeZ(makePolyShapeCCW([
    [cxMid + 14, CHASSIS.yMax - 0.5],
    [bx1 - 6, CHASSIS.yMax - 0.5],
    [bx1 - 18, CHASSIS.yMax + 7.5],
    [cxMid + 22, CHASSIS.yMax + 7.5],
  ]), zTop - 1.5, 0.05, 1);

  // Central Recessed Halo Forerunner Glyph Fin in the front channel!
  const centerCoreFin = extrudeShapeZ(makePolyShapeCCW([
    [cxMid - 5.5, CHASSIS.yMax - 0.5],
    [cxMid + 5.5, CHASSIS.yMax - 0.5],
    [cxMid + 2.5, CHASSIS.yMax + 5.2],
    [cxMid - 2.5, CHASSIS.yMax + 5.2],
  ]), zTop - 4.0, 2.0, 1);
  frontBezelBlades.push(leftPylon, rightPylon, centerCoreFin);

  // C) BOTTOM / LEFT CHASSIS WALL (X = [-40.95 .. -37.0] — Rests inside the Tower Cradle Stand when vertical!)
  const leftWallShape = new THREE.Shape([
    new THREE.Vector2(ly0, z0),
    new THREE.Vector2(ly1, z0),
    new THREE.Vector2(ly1, zTop),
    new THREE.Vector2(ly0, zTop),
  ]);
  for (let sy = 20.0; sy <= 47.0; sy += 6.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 4.5, 18.8));
  }
  leftWallShape.holes.push(makeRectHoleCW(95.0, 8.0, 138.0, 18.4)); // SD Card / Expansion
  for (let sy = 204.0; sy <= 266.0; sy += 8.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 6.0, 18.8));
  }
  const leftWall = extrudeWallYZ(leftWallShape, CHASSIS.xMin + 0.05, CHASSIS.xMin + w);

  // D) TOP / RIGHT CHASSIS WALL (X = [215.0 .. 218.95] — Becomes the TOP CREST of the Horizontal/Vertical Gamer Tower!)
  // Houses the Power Button / DC Sub-Board Edge right on top of the tower like a real gaming PC!
  const rightWallShape = new THREE.Shape([
    new THREE.Vector2(ly0, z0),
    new THREE.Vector2(ly1, z0),
    new THREE.Vector2(ly1, zTop),
    new THREE.Vector2(ly0, zTop),
  ]);
  rightWallShape.holes.push(makeRectHoleCW(148.0, 7.4, 184.0, 19.8)); // Power / DC Sub-board
  const rightWall = extrudeWallYZ(rightWallShape, CHASSIS.xMax - w, CHASSIS.xMax - 0.05);

  // Sculpted Halo Forerunner Dorsal Armor Crest Fins along the Top Spine of the Tower (X = 218.8 .. 226.5)!
  // Leaves Y = 142..190 completely open for the Power Button / DC connector!
  const dorsalCrestA = extrudeShapeZ(makePolyShapeCCW([
    [CHASSIS.xMax - 0.5, 22.0],
    [CHASSIS.xMax + 7.0, 36.0],
    [CHASSIS.xMax + 7.0, 134.0],
    [CHASSIS.xMax - 0.5, 142.0],
  ]), zTop - 2.0, 0.05, 1);

  const dorsalCrestB = extrudeShapeZ(makePolyShapeCCW([
    [CHASSIS.xMax - 0.5, 190.0],
    [CHASSIS.xMax + 7.0, 198.0],
    [CHASSIS.xMax + 7.0, 294.0],
    [CHASSIS.xMax - 0.5, 306.0],
  ]), zTop - 2.0, 0.05, 1);

  // E) 4 Solid 45° Chamfered Corner ArmorWalls (with slight 0.05mm Z-offset and 0.5mm overlap into straight walls so zero shared edges!)
  const zc0 = z0 - 0.05;
  const zcTop = zTop - 0.05;
  const chamferWalls = [
    // Bottom-Left chamfer
    extrudeShapeZ(makePolyShapeCCW([
      [CHASSIS.xMin + 0.08, ly0 + 0.6],
      [bx0 + 0.6, CHASSIS.yMin + 0.08],
      [bx0 + 0.6, CHASSIS.yMin + w + 0.8],
      [CHASSIS.xMin + w + 0.8, ly0 + 0.6],
    ]), zcTop - zc0, zc0, 1),
    // Bottom-Right chamfer
    extrudeShapeZ(makePolyShapeCCW([
      [bx1 - 0.6, CHASSIS.yMin + 0.08],
      [CHASSIS.xMax - 0.08, ly0 + 0.6],
      [CHASSIS.xMax - w - 0.8, ly0 + 0.6],
      [bx1 - 0.6, CHASSIS.yMin + w + 0.8],
    ]), zcTop - zc0, zc0, 1),
    // Top-Right chamfer
    extrudeShapeZ(makePolyShapeCCW([
      [CHASSIS.xMax - 0.08, ly1 - 0.6],
      [bx1 - 0.6, CHASSIS.yMax - 0.08],
      [bx1 - 0.6, CHASSIS.yMax - w - 0.8],
      [CHASSIS.xMax - w - 0.8, ly1 - 0.6],
    ]), zcTop - zc0, zc0, 1),
    // Top-Left chamfer
    extrudeShapeZ(makePolyShapeCCW([
      [bx0 + 0.6, CHASSIS.yMax - 0.08],
      [CHASSIS.xMin + 0.08, ly1 - 0.6],
      [CHASSIS.xMin + w + 0.8, ly1 - 0.6],
      [bx0 + 0.6, CHASSIS.yMax - w - 0.8],
    ]), zcTop - zc0, zc0, 1),
  ];

  return [
    bottomWall,
    rj45KeyedShroud,
    exhaustDuctHood,
    topWall,
    ...frontBezelBlades,
    leftWall,
    rightWall,
    dorsalCrestA,
    dorsalCrestB,
    ...chamferWalls,
  ];
}

/**
 * 3. Internal Calibrated Standoffs, Fan Thermal Baffle, HDD Rails & 8 Lid Screw Pillars
 */
function buildInternalMounts() {
  const mounts = [];
  const zFloor = CHASSIS.floorZ - 0.3;

  for (const [mx, my] of MB_STANDOFFS) {
    mounts.push(...createM2StandoffBoss(mx, my, 3.4, zFloor, CHASSIS.pcbMountZ));
  }
  for (const [hx, hy] of HDD_STANDOFFS) {
    mounts.push(...createM2StandoffBoss(hx, hy, 3.6, zFloor, CHASSIS.pcbMountZ));
  }
  mounts.push(createWallBox(81.8, 206, 84.5, 294, zFloor, 14.5));

  for (const [fx, fy] of FAN_STANDOFFS) {
    mounts.push(...createM2StandoffBoss(fx, fy, 3.3, zFloor, CHASSIS.pcbMountZ));
  }
  // Thermal Air-Dam Wall next to Blower Fan
  mounts.push(createWallBox(195.5, CHASSIS.yMin + CHASSIS.wall - 0.3, 198.5, 68.0, zFloor, 20.5));

  for (const [sx, sy] of SPEAKER_STANDOFFS) {
    mounts.push(...createM2StandoffBoss(sx, sy, 3.3, zFloor, 8.6));
  }
  for (const [lx, ly] of LID_SCREW_COORDS) {
    mounts.push(createStandoffBoss(lx, ly, 4.5, 1.4, zFloor, CHASSIS.baseTopZ));
  }

  mounts.push(createWallBox(98.0, 205.0, 211.0, 208.2, zFloor, 6.8));
  mounts.push(createWallBox(94.5, 209.0, 97.7, 312.0, zFloor, 6.8));

  return mounts;
}

/**
 * 4. Sculpted Halo Forerunner / Covenant Side Armor Panel (`Tampa Lateral Gamer Alienígena`)!
 * Features:
 *   - Multi-layered angular Forerunner exo-armor plates (+3.2mm sculpted sci-fi relief!)
 *   - Iconic Halo "Reclaimer / Zeta Ring" Hexagonal Reactor Core Turbine Shroud over the Blower Fan!
 *   - Slanted Covenant/Forerunner Plasma-Conduit Cooling Louvers over CPU & RAM!
 *   - Engraved-look Forerunner Geometric Energy Channels (recessed light-catchers that look insane with dual-color filament or LED strip!)
 */
function buildForerunnerArmorLid(zOffset = 0) {
  const baseThick = 3.4;
  const lidShape = makeForerunnerChamferedRect(
    CHASSIS.xMin,
    CHASSIS.yMin,
    CHASSIS.xMax,
    CHASSIS.yMax,
    CHASSIS.chamferX,
    CHASSIS.chamferY,
    false,
  );

  // 8 M3 Lid Screw Holes
  for (const [lx, ly] of LID_SCREW_COORDS) {
    lidShape.holes.push(makeCircleHole(lx, ly, 1.7));
  }

  // A) Hexagonal Alien Honeycomb Reactor Intake over Blower Fan (154.5, 56.5)
  const fanCx = 154.5;
  const fanCy = 56.5;
  const hexR = 5.0;
  const dx = hexR * 1.85;
  const dy = hexR * 1.62;
  for (let row = -3; row <= 3; row += 1) {
    for (let col = -3; col <= 3; col += 1) {
      const hx = fanCx + col * dx + (Math.abs(row) % 2 === 1 ? dx * 0.5 : 0);
      const hy = fanCy + row * dy;
      const dist = Math.hypot(hx - fanCx, hy - fanCy);
      // Leave central solid hub (dist < 8.5) for the Halo Reclaimer Ring Core emblem, open honeycomb ring around it!
      if (dist >= 9.0 && dist <= 30.5) {
        lidShape.holes.push(makeHexHoleCW(hx, hy, hexR * 0.78, row * 13 + col));
      }
    }
  }

  // B) Angular Forerunner Chevron Cooling Vents over CPU Heatpipe & RAM (X = 36..146, Y = 94..180)
  for (let i = 0; i < 6; i += 1) {
    const yBase = 96 + i * 13.5;
    // Left chevron wing
    lidShape.holes.push(makePolyHoleCW([
      [38, yBase + 4.5],
      [88, yBase],
      [88, yBase + 4.8],
      [38, yBase + 9.3],
    ], i * 3 + 1));
    // Right chevron wing
    lidShape.holes.push(makePolyHoleCW([
      [96, yBase],
      [146, yBase + 4.5],
      [146, yBase + 9.3],
      [96, yBase + 4.8],
    ], i * 3 + 2));
  }

  // C) Slanted Alien Gill Vents over 2.5" HDD Bay (X = 12..72, Y = 216..294)
  for (let i = 0; i < 6; i += 1) {
    const yBase = 216 + i * 13.0;
    lidShape.holes.push(makePolyHoleCW([
      [14, yBase],
      [70, yBase + 4.0],
      [70, yBase + 8.2],
      [14, yBase + 4.2],
    ], i + 80));
  }

  // Power/DC Inspection Window
  lidShape.holes.push(makeRectHoleCW(196, 152, 211, 178));

  const mainLidPlate = extrudeShapeZ(lidShape, baseThick, zOffset, 4);

  // --- SCULPTED 3D HALO FORERUNNER EXO-ARMOR PLATES ON TOP OF LID (z = zOffset + 3.1 .. + 6.4 mm) ---
  const armorParts = [];
  const zArmor0 = zOffset + baseThick - 0.3;

  // Reference-image signature: raised cross energy rails and an octagonal central seal.
  // These are distinct shells in the lid STL and can be painted cyan in the slicer.
  const railHalf = 3.4;
  const addFaceRail = (pts) => armorParts.push(extrudeShapeZ(makePolyShapeCCW(pts), 2.0, zArmor0, 1));
  addFaceRail([[90 - railHalf, -4.8 + 13], [90 + railHalf, -4.8 + 13], [90 + railHalf, 149.5 - 18], [90 - railHalf, 149.5 - 18]]);
  addFaceRail([[90 - railHalf, 149.5 + 18], [90 + railHalf, 149.5 + 18], [90 + railHalf, 320 - 13], [90 - railHalf, 320 - 13]]);
  addFaceRail([[-41 + 13, 149.5 - railHalf], [90 - 18, 149.5 - railHalf], [90 - 18, 149.5 + railHalf], [-41 + 13, 149.5 + railHalf]]);
  addFaceRail([[90 + 18, 149.5 - railHalf], [219 - 13, 149.5 - railHalf], [219 - 13, 149.5 + railHalf], [90 + 18, 149.5 + railHalf]]);
  const medallion = new THREE.Shape();
  const mx = 90, my = 149.5;
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + i * Math.PI / 4;
    const px = mx + Math.cos(a) * 18, py = my + Math.sin(a) * 18;
    if (i === 0) medallion.moveTo(px, py); else medallion.lineTo(px, py);
  }
  medallion.closePath();
  medallion.holes.push(makeHexHoleCW(mx, my, 11, 779));
  armorParts.push(extrudeShapeZ(medallion, 2.8, zArmor0, 1));

  // Raised perimeter frame matching the broad inset armor border in the reference image.
  const fx0 = CHASSIS.xMin + 14, fx1 = CHASSIS.xMax - 14;
  const fy0 = CHASSIS.yMin + 14, fy1 = CHASSIS.yMax - 14;
  const framePieces = [
    [[CHASSIS.xMin + 1, fy0], [CHASSIS.xMin + 4.2, fy0], [CHASSIS.xMin + 4.2, fy1], [CHASSIS.xMin + 1, fy1]],
    [[CHASSIS.xMax - 4.2, fy0], [CHASSIS.xMax - 1, fy0], [CHASSIS.xMax - 1, fy1], [CHASSIS.xMax - 4.2, fy1]],
    [[fx0, CHASSIS.yMin + 1], [fx1, CHASSIS.yMin + 1], [fx1, CHASSIS.yMin + 4.2], [fx0, CHASSIS.yMin + 4.2]],
    [[fx0, CHASSIS.yMax - 4.2], [fx1, CHASSIS.yMax - 4.2], [fx1, CHASSIS.yMax - 1], [fx0, CHASSIS.yMax - 1]],
  ];
  for (const pts of framePieces) {
    armorParts.push(extrudeShapeZ(makePolyShapeCCW(pts), 1.8, zArmor0, 1));
  }

  // Large interlocking outer armor facets, intentionally clear of calibrated apertures.
  const addFacet = (outer, inner = null, height = 2.8) => {
    const facet = makePolyShapeCCW(outer);
    if (inner) facet.holes.push(makePolyHoleCW(inner, 827));
    armorParts.push(extrudeShapeZ(facet, height, zArmor0, 1));
  };
  addFacet([[5, 18], [77, 18], [77, 72], [61, 86], [13, 78], [5, 62]],
    [[12, 28], [68, 28], [68, 66], [57, 77], [17, 70], [12, 59]], 3.0);
  const fanArmorRing = new THREE.Shape();
  for (let i = 0; i < 8; i += 1) {
    const a = Math.PI / 8 + i * Math.PI / 4;
    const px = fanCx + Math.cos(a) * 46, py = fanCy + Math.sin(a) * 46;
    if (i === 0) fanArmorRing.moveTo(px, py); else fanArmorRing.lineTo(px, py);
  }
  fanArmorRing.closePath();
  fanArmorRing.holes.push(makeCircleHole(fanCx, fanCy, 41, 32));
  armorParts.push(extrudeShapeZ(fanArmorRing, 2.2, zArmor0, 1));
  addFacet([[145, 106], [205, 106], [205, 139], [190, 145], [151, 138]],
    [[151, 112], [198, 112], [198, 134], [189, 139], [156, 133]], 3.2);
  addFacet([[5, 184], [28, 188], [28, 202], [6, 198]], null, 2.0);
  addFacet([[101, 190], [205, 190], [205, 205], [111, 205]],
    [[108, 194], [198, 194], [198, 200], [114, 200]], 2.0);

  // 1) Iconic Halo Ring / Hexagonal Turbine Shroud Bezel around the Fan (161.9, 61.9)
  const ringOuterR = 37.5;
  const ringInnerR = 31.8;
  const turbineShroudShape = new THREE.Shape();
  for (let i = 0; i < 8; i += 1) {
    const a = (Math.PI / 8) + (i * Math.PI) / 4; // Octagonal Forerunner Halo Ring Shroud!
    const x = fanCx + Math.cos(a) * ringOuterR;
    const y = fanCy + Math.sin(a) * ringOuterR;
    if (i === 0) turbineShroudShape.moveTo(x, y);
    else turbineShroudShape.lineTo(x, y);
  }
  turbineShroudShape.closePath();
  turbineShroudShape.holes.push(makeCircleHole(fanCx, fanCy, ringInnerR, 32));
  armorParts.push(extrudeShapeZ(turbineShroudShape, 3.2, zArmor0, 1));

  // Central Halo Reclaimer Glyph Disc over the fan hub (Ø 16mm with inner ring!)
  armorParts.push(createStandoffBoss(fanCx, fanCy, 8.2, 3.6, zArmor0, zArmor0 + 2.8, 6));

  // 2) Upper-Right Halo Forerunner Monolith Armor Shield (covers X = 98..204, Y = 212..308 with stepped alien hardlight channels!)
  // Split into 3 angular interlocking Forerunner armor plates separated by 3.5mm glowing-style energy trenches!
  const plate1 = makePolyShapeCCW([
    [100, 214],
    [164, 214],
    [146, 256],
    [100, 246],
  ]);
  const plate2 = makePolyShapeCCW([
    [170, 214],
    [204, 224],
    [204, 296],
    [188, 306],
    [152, 260],
  ]);
  const plate3 = makePolyShapeCCW([
    [100, 252],
    [146, 262],
    [182, 306],
    [114, 306],
    [100, 292],
  ]);
  armorParts.push(
    extrudeShapeZ(plate1, 2.8, zArmor0, 1),
    extrudeShapeZ(plate2, 3.4, zArmor0, 1),
    extrudeShapeZ(plate3, 2.8, zArmor0, 1),
  );

  // Raised Central Halo "Reclaimer Marathon/Forerunner" Hexagonal Spire Crest inside Upper-Right Bay!
  const spireRing = new THREE.Shape();
  const sCx = 152, sCy = 260;
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    const x = sCx + Math.cos(a) * 16.0;
    const y = sCy + Math.sin(a) * 22.0;
    if (i === 0) spireRing.moveTo(x, y);
    else spireRing.lineTo(x, y);
  }
  spireRing.closePath();
  spireRing.holes.push(makeHexHoleCW(sCx, sCy, 9.5, 99));
  armorParts.push(extrudeShapeZ(spireRing, 4.6, zArmor0, 1));

  // 3) Left Flanking Covenant/Forerunner Angular Armor Cheek Strips (along X = -26 .. -6)
  const cheekLower = makePolyShapeCCW([
    [-25, 16],
    [-8, 26],
    [-8, 92],
    [-25, 82],
  ]);
  const cheekUpper = makePolyShapeCCW([
    [-25, 146],
    [-8, 156],
    [-8, 296],
    [-25, 286],
  ]);
  armorParts.push(
    extrudeShapeZ(cheekLower, 2.8, zArmor0, 1),
    extrudeShapeZ(cheekUpper, 2.8, zArmor0, 1),
  );

  // 4) Central Spine Energy Conduit Rib between left & right CPU chevron vents (X = 89.5 .. 94.5, Y = 88 .. 198)
  const spineRib = makePolyShapeCCW([
    [89.5, 86],
    [94.5, 86],
    [96.5, 196],
    [87.5, 196],
  ]);
  armorParts.push(extrudeShapeZ(spineRib, 3.0, zArmor0, 1));

  return [mainLidPlate, ...armorParts];
}

/**
 * 5. Sculpted Halo Forerunner Vertical Desktop Tower Cradle Stand (`Base de Mesa Torre Gamer Alienígena`)!
 * Holds the assembled PC vertically (or at an aggressive 6° Halo Monolith lean / straight vertical) on your desk!
 *   - Assembled Tower thickness (Base 23.5mm + Lid 3.4mm) = 26.9 mm -> Cradle channel = 27.8 mm wide (0.45mm smooth slip-fit clearance per side!)
 *   - Cradles the lower wall (`X_min = -41 mm` side) with raised outrigger Covenant/Forerunner stabilizer wings (142 mm wide stance so the tower NEVER tips!)
 *   - Built-in acoustic tunnel cutouts so the Left-side stereo speakers project sound out through the Halo Stand!
 *   - Prints 100% flat on the bed (Z = 0) with ZERO supports!
 */
function buildHaloVerticalTowerStandPrintable() {
  // Let's build it in printable orientation (flat on X-Y bed, Z = 0 .. 46 mm tall!):
  // Stand length along X: 230 mm (supports Y = 35 .. 295 mm of the tower height/depth!)
  // Wait: when the tower stands vertically on the desk:
  //   - Tower Height (vertical) = Y dimension of motherboard (328.5 mm tall!) OR X dimension of motherboard (260 mm tall!)?
  //   HOLD ON! Let's think which orientation is the BEST Desktop Gaming Tower!
  //   Look at the two vertical tower possibilities:
  //   Option A (Tall Vertical Tower — 336 mm tall x 267 mm deep):
  //     - Stands on the Left Wall (`X = -41 mm`):
  //       * Height = 336 mm (classic Mini-ITX Gaming PC Tower height!)
  //       * Rear Vertical Spine = `Y = -6.5 mm` wall -> ALL cables (#5 USB 3.0, #4 USB 2.0, #3 HDMI, #2 RJ45, #1 VGA) AND the Fan Hot-Air Exhaust point **STRAIGHT OUT THE BACK** of the tower, just like a real Desktop Gaming Tower!!
  //       * Front Vertical Face = `Y = +322 mm` wall -> Sculpted Halo Forerunner Pylon Bezel faces **STRAIGHT FORWARD** toward the gamer!!
  //       * Top Horizontal Crest = `X = +219 mm` wall -> Power Button / Sub-board sits **RIGHT ON TOP** of the tower within easy reach, flanked by the Halo Dorsal Armor Crest!!
  //       * Side Window / Armor Panel = Sculpted Halo Forerunner Hex-Reactor Lid faces out to the **RIGHT SIDE** of your desk!!
  //   THAT ALIGNMENT IS 1000% LIKE A REAL CUSTOM GAMING PC TOWER!!
  //     - Rear = USB3, USB2, HDMI, RJ45, VGA + Exhaust!
  //     - Top = Power Button + Dorsal Fins!
  //     - Front = Halo Forerunner Monolith Facade (no ugly handle)!
  //     - Side = Hexagonal Reactor Fan Shroud + Alien Chevron Armor!
  //     - Bottom = Sits securely in the wide Halo Forerunner Cradle Base (with acoustic channels for the bottom speakers)!

  const standLen = 250.0; // spans along tower depth (Y = 30 .. 280 mm, leaving rear I/O and front bezel sleek & overhanging!)
  const slotWidth = 28.0; // cradles the 26.9 mm thick tower (Base 23.5 + Lid 3.4 + 1.1 mm tolerance; armor is above Z=26.9!)
  const wingSpan = 136.0; // 136 mm wide desktop footprint for rock-solid vertical stability!

  // Cross-section in (u =横向 width across tower thickness, v = vertical height from desk 0..44mm), extruded along standLen!
  // Let's check: u = 0 is center of the 28mm tower slot (slot from u = -14.0 to u = +14.0, floor thickness = 8.0 mm so tower rests at v = 8.0 mm, side jaws rise up to v = 42.0 mm = 34 mm deep grip!).
  const profileShape = makePolyShapeCCW([
    [-wingSpan / 2, 0],
    [wingSpan / 2, 0],
    [wingSpan / 2 - 12, 10],
    [28.0, 18.0],
    [21.0, 42.0],           // right Forerunner jaw outer peak
    [slotWidth / 2, 42.0],  // right slot wall top (u = +14.0)
    [slotWidth / 2, 8.0],   // slot floor right
    [-slotWidth / 2, 8.0],  // slot floor left
    [-slotWidth / 2, 42.0], // left slot wall top (u = -14.0)
    [-21.0, 42.0],          // left Forerunner jaw outer peak
    [-28.0, 18.0],
    [-wingSpan / 2 + 12, 10],
  ]);

  // Add side weight-reduction / Halo energy-conduit triangular cutouts through the stabilizer wings!
  profileShape.holes.push(makePolyHoleCW([
    [-52.0, 3.8],
    [-24.0, 3.8],
    [-24.0, 12.5],
  ], 11));
  profileShape.holes.push(makePolyHoleCW([
    [24.0, 3.8],
    [52.0, 3.8],
    [24.0, 12.5],
  ], 22));

  // Extrude in 3 interlocking segments (Front Foot, Center Acoustic Bridge, Rear Foot) or 2 wide Halo Arch Pedestals connected by side rails
  // Wait: if we make 2 sculpted Halo Forerunner Pedestal Feet (Front Foot & Rear Foot) OR a full-length 240mm cradle with open speaker & SD card arches:
  // Remember on the bottom edge (`X = -41 mm`):
  //   - Bottom-Left Speaker is at Y = 20..52
  //   - SD Card Slot is at Y = 95..138
  //   - Top-Left Speaker is at Y = 204..272
  // Making **TWO Sculpted Halo Forerunner Outrigger Tower Feet** (Foot 1 at Y = 54..92, Foot 2 at Y = 142..202 — connected by sleek lower outrigger beams!)
  // leaves BOTH stereo speakers AND the SD card slot 100% unobstructed while gripping the solid sections of the chassis wall!
  // AND each foot is compact (`136 mm x 56 mm x 42 mm`), super strong, fast to print, and looks like Halo Forerunner architecture!

  const footRear = extrudeWallXZ(profileShape, 52.0, 94.0);     // 42 mm wide rear pedestal foot
  const footFront = extrudeWallXZ(profileShape, 142.0, 198.0);  // 56 mm wide front pedestal foot

  // Connect the two pedestal feet with sleek Forerunner side outrigger stabilizer rails along Y = 46..204!
  const leftRail = createWallBox(-58.0, 48.0, -44.0, 202.0, 0, 8.5);
  const rightRail = createWallBox(44.0, 48.0, 58.0, 202.0, 0, 8.5);

  return [footRear, footFront, leftRail, rightRail];
}

console.log('Building Halo Forerunner / Alien Gamer Desktop Tower Edition (No Handle + Vertical Tower Stand)...');

// First build printable flat components (for individual 3D printing without supports!)
const centerShiftX = -(CHASSIS.xMin + CHASSIS.xMax) / 2; // -89.0 mm
const centerShiftY = -(CHASSIS.yMin + CHASSIS.yMax) / 2; // -157.75 mm

function centerFlatXY(geom) {
  const g = geom.clone();
  g.translate(centerShiftX, centerShiftY, 0);
  return primitiveTools.normalizeGeometry(g);
}

const floorPlateFlat = centerFlatXY(buildForerunnerFloorPlate());
const wallPartsFlat = buildForerunnerPerimeterWalls().map(centerFlatXY);
const internalMountsFlat = buildInternalMounts().map(centerFlatXY);

// 1) Printable Base Chassis STL (flat on bed Z=0, NO carry handle!)
const basePrintableRaw = geometryTools.combineGeometries([
  floorPlateFlat,
  ...wallPartsFlat,
  ...internalMountsFlat,
]);
const { geometry: basePrintableMesh, report: baseReport } = geometryTools.repairMeshGeometry(basePrintableRaw, {
  tolerance: 1e-4,
});

// 2) Printable Halo Armor Side Lid STL (flat on bed Z=0!)
const lidPartsFlat = buildForerunnerArmorLid(0).map(centerFlatXY);
const lidPrintableRaw = geometryTools.combineGeometries(lidPartsFlat);
const { geometry: lidPrintableMesh, report: lidReport } = geometryTools.repairMeshGeometry(lidPrintableRaw, {
  tolerance: 1e-4,
});

// 3) Printable Halo Vertical Desktop Tower Cradle Stand STL (flat on bed Z=0!)
const standPartsRaw = buildHaloVerticalTowerStandPrintable().map((g) => {
  const c = g.clone();
  c.translate(0, -125.0, 0); // center around Y=0 for printing
  return primitiveTools.normalizeGeometry(c);
});
const standPrintableRaw = geometryTools.combineGeometries(standPartsRaw);
const { geometry: standPrintableMesh, report: standReport } = geometryTools.repairMeshGeometry(standPrintableRaw, {
  tolerance: 1e-4,
});

// ============================================================================
// BUILD ASSEMBLED VERTICAL DESKTOP GAMING TOWER SCENE FOR LIVE 3D PREVIEW!
// ============================================================================
// Let's transform the assembled Chassis + Halo Armor Lid into VERTICAL DESKTOP TOWER ORIENTATION
// standing proudly inside its Halo Forerunner Pedestal Stand on Z >= 0!
// Mapping from local motherboard coords (x in [-41..226], y in [-9..329.5], z in [0..30]):
//   - Stand rests on desk at world Z = 0; tower bottom edge (local x = -41) sits in stand slot at world Z = 8.0 mm!
//   - So worldZ = (localX - (-41.0)) + 8.0 = localX + 49.0  (Power button & Dorsal Crest at top: worldZ ~ 275 mm!)
//   - Tower Front-to-Back Depth along worldY:
//       * Front Facade (localY = +329.5) faces FORWARD toward viewer (-worldY)!
//       * Rear I/O (#1 VGA..#5 USB3 + Exhaust at localY = -9) faces BACKWARD (+worldY) or let's put Front at -Y and Rear I/O at +Y!
//       * Let's check right-handed rotation matrix so normals stay 100% outward (det = +1):
//         We want:
//           worldZ = +localX   (Bottom X=-41 at bottom, Top X=+226 at top!)
//           worldY = -localY   (Front Bezel localY=+322 at -worldY facing viewer; Rear I/O localY=-6.5 at +worldY!)
//           worldX = +localZ   (Backplate at worldX = -13.5, Sculpted Halo Armor Lid at worldX = +13.5 facing right-front!)
//         Check determinant of M = [0, 0, 1; 0, -1, 0; 1, 0, 0]:
//           det = +1 * (0 - (-1)) = +1 !! Pure proper 3D rotation! Zero normal inversion!
function toVerticalTowerTransform(localGeom) {
  const g = localGeom.clone();
  // Wait: lid closes onto baseTopZ = 23.5 mm with its flat underside facing the interior, and its sculpted Halo armor facing OUTWARD (+localZ)!
  // Center thickness localZ around 13.45 mm -> worldX = localZ - 13.45 (so tower is centered at worldX = 0, matching the stand slot u in [-14..+14]!)
  const mat = new THREE.Matrix4().set(
    0, 0, 1, -13.45,
    0, -1, 0, 158.0,
    1, 0, 0, 49.0,
    0, 0, 0, 1,
  );
  g.applyMatrix4(mat);
  return ensureOutwardNormals(g);
}

const towerBasePartsVertical = [
  buildForerunnerFloorPlate(),
  ...buildForerunnerPerimeterWalls(),
  ...buildInternalMounts(),
].map(toVerticalTowerTransform);

// Place the Halo Armor Lid closed onto the tower (at localZ = 23.6 mm, facing +worldX!)
const towerLidPartsVertical = buildForerunnerArmorLid(23.6).map(toVerticalTowerTransform);

// Place the Halo Pedestal Stand at worldX = 0, aligned with localY = 52..198 -> worldY = 158 - localY!
const standPartsVertical = buildHaloVerticalTowerStandPrintable().map((g) => {
  const s = g.clone();
  // Stand was built with X = u (-68..+68), Y = localY (48..202), Z = v (0..42)!
  // Reflect Y -> 158 - Y and flip X -> -X so det = (-1)*(-1)*(+1) = +1!
  const mat = new THREE.Matrix4().set(
    -1, 0, 0, 0,
    0, -1, 0, 158.0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  );
  s.applyMatrix4(mat);
  return ensureOutwardNormals(s);
});

const verticalTowerRaw = geometryTools.combineGeometries([
  ...standPartsVertical,
  ...towerBasePartsVertical,
  ...towerLidPartsVertical,
]);
const { geometry: verticalTowerMesh, report: towerReport } = geometryTools.repairMeshGeometry(verticalTowerRaw, {
  tolerance: 1e-4,
});

verticalTowerMesh.computeBoundingBox();
const towerSize = new THREE.Vector3();
verticalTowerMesh.boundingBox.getSize(towerSize);

const baseStlPath = path.join(rootDir, 'exports', 'torre-gamer-halo-base.stl');
const lidStlPath = path.join(rootDir, 'exports', 'torre-gamer-halo-tampa-armadura.stl');
const standStlPath = path.join(rootDir, 'exports', 'torre-gamer-halo-pedestal.stl');
const fullTowerStlPath = path.join(rootDir, 'exports', 'torre-gamer-halo-montada.stl');
const projectPath = path.join(rootDir, 'projects', 'torre-gamer-halo.forma3d.json');
const publicProjectPath = path.join(rootDir, 'public', 'default-project.forma3d.json');

// Also keep updated files at previous names or clean exports? Let's write the new dedicated Halo Gamer Tower files AND update default preview!
saveStlFile(basePrintableMesh, baseStlPath, { binary: true });
saveStlFile(lidPrintableMesh, lidStlPath, { binary: true });
saveStlFile(standPrintableMesh, standStlPath, { binary: true });
saveStlFile(verticalTowerMesh, fullTowerStlPath, { binary: true });

// Hero 3/4 Gamer Tower Camera Angle showing the Sculpted Halo Armor Side, Front Monolith Facade, Top Dorsal Crest & Pedestal Stand!
const cameraConfig = {
  position: [340, -330, 240],
  target: [0, 0, 135],
  up: [0, 0, 1],
};

const bodyNames = [
  'Pedestal Halo Traseiro (Base de Mesa Estabilizadora)',
  'Pedestal Halo Frontal (Base de Mesa Estabilizadora)',
  ' Estabilizador Outrigger Esquerdo',
  'Estabilizador Outrigger Direito',
  'Chassi Traseiro Blindado (c/ Favo Alienígena e VESA)',
  'Painel Traseiro I/O (#5 USB3, #4 USB2, #3 HDMI, #2 RJ45, #1 VGA + Exaustor)',
  'Moldura de Encaixe RJ45 (#2)',
  'Coifa Propulsora de Exaustão Térmica',
  'Painel Frontal da Torre (Guelras de Admissão)',
  'Pilar Blindado Frontal Inferior (Estilo Forerunner)',
  'Pilar Blindado Frontal Superior (Estilo Forerunner)',
  'Núcleo Central de Energia Frontal (Canal de Luz Halo)',
  'Parede Inferior da Torre (Grades Acústicas + SD)',
  'Topo da Torre (Acesso Botão Power / Conector DC)',
  'Crista Dorsal Alienígena Traseira',
  'Crista Dorsal Alienígena Frontal',
];

saveForma3DProject(verticalTowerMesh, projectPath, {
  name: 'torre-gamer-halo',
  objectNames: bodyNames,
  camera: cameraConfig,
});

saveForma3DProject(verticalTowerMesh, publicProjectPath, {
  name: 'torre-gamer-halo',
  objectNames: bodyNames,
  camera: cameraConfig,
});

console.log('--- Halo Forerunner Gamer Desktop Tower Summary ---');
console.log(`Assembled Vertical Tower Dimensions: Width=${towerSize.x.toFixed(1)} mm x Depth=${towerSize.y.toFixed(1)} mm x Height=${towerSize.z.toFixed(1)} mm`);
console.log(`Base Printable:  ${geometryTools.triangleCount(basePrintableMesh)} tris | Boundary: ${baseReport.boundaryEdges} | NonManifold: ${baseReport.nonManifoldEdges} | Warnings:`, baseReport.warnings);
console.log(`Armor Lid:       ${geometryTools.triangleCount(lidPrintableMesh)} tris | Boundary: ${lidReport.boundaryEdges} | NonManifold: ${lidReport.nonManifoldEdges} | Warnings:`, lidReport.warnings);
console.log(`Tower Pedestal:  ${geometryTools.triangleCount(standPrintableMesh)} tris | Boundary: ${standReport.boundaryEdges} | NonManifold: ${standReport.nonManifoldEdges} | Warnings:`, standReport.warnings);
console.log(`Assembled Tower: ${geometryTools.triangleCount(verticalTowerMesh)} tris | Boundary: ${towerReport.boundaryEdges} | NonManifold: ${towerReport.nonManifoldEdges} | Warnings:`, towerReport.warnings);
