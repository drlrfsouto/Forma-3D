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

/**
 * Extrude a 2D profile in X-Z (for Front/Back walls along Y) or Y-Z (for Left/Right walls along X)
 * into a 100% single-piece watertight wall with built-in port windows!
 */
function extrudeWallXZ(shapeXZ, yMin, yMax) {
  const depthY = yMax - yMin;
  const geom = new THREE.ExtrudeGeometry(shapeXZ, {
    depth: depthY,
    bevelEnabled: false,
    curveSegments: 8,
    steps: 1,
  });
  // Rotate +90° around X: local (x, y=z, z=0..depthY) -> world (x, -z, y) -> y in [-depthY..0]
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
  // Rotate +90° around Y then +90° around Z:
  // Let's check: local (u=worldY, v=worldZ, w=0..depthX)
  // Matrix M = [0, 0, 1; 1, 0, 0; 0, 1, 0] has det = +1!
  // Maps (u, v, w) -> (w, u, v) = (0..depthX, worldY, worldZ)!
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

function makeRectHoleCW(uMin, vMin, uMax, vMax) {
  const jitter = ((Math.sin(uMin * 12.9898 + vMin * 78.233) * 43758.5453) % 1);
  const eps = Math.abs(jitter) * 0.04;
  return new THREE.Path([
    new THREE.Vector2(uMin, vMin + eps),
    new THREE.Vector2(uMin, vMax - eps),
    new THREE.Vector2(uMax, vMax - eps * 0.7),
    new THREE.Vector2(uMax, vMin + eps * 0.7),
  ]);
}

function makeCircleHole(cx, cy, r, segments = 20) {
  const h = new THREE.Path();
  for (let i = 0; i < segments; i += 1) {
    const a = -((i / segments) * Math.PI * 2); // clockwise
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
// EXACT CALIBRATED COORDINATES FROM CUTTING MAT + WD5000LPCX HDD (in mm)
// ============================================================================
const CHASSIS = {
  xMin: -41.0,
  xMax: 219.0,   // Total Width  = 260.0 mm
  yMin: -4.0,
  yMax: 322.0,   // Total Length = 326.0 mm (+ 32mm carry handle = 358mm total)
  wall: 3.8,
  floorZ: 3.2,
  pcbMountZ: 8.2, // 5.0 mm standoff height above floor
  baseTopZ: 22.5, // 22.5 mm base wall height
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

// 8 Lid Corner/Perimeter Screw Pillars (inset safely inside walls)
const LID_PILLARS = [
  [CHASSIS.xMin + 8.5, CHASSIS.yMin + 8.5],
  [CHASSIS.xMax - 8.5, CHASSIS.yMin + 8.5],
  [CHASSIS.xMin + 8.5, 108.0],
  [CHASSIS.xMax - 8.5, 108.0],
  [CHASSIS.xMin + 8.5, 215.0],
  [CHASSIS.xMax - 8.5, 215.0],
  [CHASSIS.xMin + 8.5, CHASSIS.yMax - 8.5],
  [CHASSIS.xMax - 8.5, CHASSIS.yMax - 8.5],
];

/**
 * 1. Base Floor Plate (Z = 0 .. 3.2mm) with Fan Intake Slots, CPU/RAM Vents & VESA 75/100 Mount!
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
 * 2. Four Single-Piece Watertight Perimeter Walls (with Built-In I/O Port Cutouts & Speaker/Exhaust Grilles!)
 * Slightly inset by 0.05mm from floor outer perimeter and embedded 0.3mm into floor so ZERO shared coplanar edges!
 */
function buildSinglePiecePerimeterWalls() {
  const w = CHASSIS.wall;
  const z0 = CHASSIS.floorZ - 0.3; // 2.9mm
  const zTop = CHASSIS.baseTopZ;   // 22.5mm

  // A) BOTTOM I/O WALL (along X, at Y = [-3.95 .. -0.15])
  const botWallShape = new THREE.Shape();
  const bx0 = CHASSIS.xMin + CHASSIS.cornerR;
  const bx1 = CHASSIS.xMax - CHASSIS.cornerR;
  botWallShape.moveTo(bx0, z0);
  botWallShape.lineTo(bx1, z0);
  botWallShape.lineTo(bx1, zTop);
  botWallShape.lineTo(bx0, zTop);
  botWallShape.closePath();

  // Exact Bottom Edge Port Windows:
  botWallShape.holes.push(makeRectHoleCW(12.0, 7.6, 28.5, 17.4));   // USB 1 (center 20.65)
  botWallShape.holes.push(makeRectHoleCW(30.5, 7.6, 47.0, 17.4));   // USB 2 (center 38.35)
  botWallShape.holes.push(makeRectHoleCW(49.5, 7.6, 66.2, 16.6));   // HDMI (center 57.89)
  botWallShape.holes.push(makeRectHoleCW(68.2, 7.2, 85.2, 20.5));   // RJ45 Ethernet (center 76.70)
  botWallShape.holes.push(makeRectHoleCW(97.5, 7.6, 112.8, 16.8));  // Lenovo Rectangular DC Power (center 105.09)

  // Copper Heatsink Exhaust Fin Louvers (X = 118.5 .. 191.5, 6 wide airflow windows)
  for (let ex = 118.5; ex < 188.0; ex += 12.2) {
    botWallShape.holes.push(makeRectHoleCW(ex, 7.5, ex + 9.8, 20.2));
  }

  const bottomWall = extrudeWallXZ(botWallShape, CHASSIS.yMin + 0.05, CHASSIS.yMin + w);

  // B) TOP WALL (along X, at Y = [318.2 .. 321.95])
  const topWallShape = new THREE.Shape();
  topWallShape.moveTo(bx0, z0);
  topWallShape.lineTo(bx1, z0);
  topWallShape.lineTo(bx1, zTop);
  topWallShape.lineTo(bx0, zTop);
  topWallShape.closePath();
  // Rear upper ventilation slots in spare bay
  for (let tx = 105; tx <= 195; tx += 18) {
    topWallShape.holes.push(makeRectHoleCW(tx, 9.0, tx + 12.0, 18.5));
  }
  const topWall = extrudeWallXZ(topWallShape, CHASSIS.yMax - w, CHASSIS.yMax - 0.05);

  // C) LEFT WALL (along Y, at X = [-40.95 .. -37.2], spanning full Y between corner fillets and overlapping bot/top walls cleanly?
  // Wait: to avoid corner gaps, let Left & Right walls span from yMin + cornerR to yMax - cornerR, and add 4 rounded corner pillars!)
  const ly0 = CHASSIS.yMin + CHASSIS.cornerR;
  const ly1 = CHASSIS.yMax - CHASSIS.cornerR;

  const leftWallShape = new THREE.Shape();
  leftWallShape.moveTo(ly0, z0);
  leftWallShape.lineTo(ly1, z0);
  leftWallShape.lineTo(ly1, zTop);
  leftWallShape.lineTo(ly0, zTop);
  leftWallShape.closePath();

  // Bottom-Left Speaker Grille Slots (Y = 20..52)
  for (let sy = 20.0; sy <= 47.0; sy += 6.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 4.5, 18.5));
  }
  // SD Card / Side Access Window (Y = 95..138)
  leftWallShape.holes.push(makeRectHoleCW(95.0, 8.0, 138.0, 18.0));
  // Top-Left Speaker Grille Slots (Y = 204..272)
  for (let sy = 204.0; sy <= 266.0; sy += 8.8) {
    leftWallShape.holes.push(makeRectHoleCW(sy, 8.0, sy + 6.0, 18.5));
  }

  const leftWall = extrudeWallYZ(leftWallShape, CHASSIS.xMin + 0.05, CHASSIS.xMin + w);

  // D) RIGHT WALL (along Y, at X = [215.2 .. 218.95])
  const rightWallShape = new THREE.Shape();
  rightWallShape.moveTo(ly0, z0);
  rightWallShape.lineTo(ly1, z0);
  rightWallShape.lineTo(ly1, zTop);
  rightWallShape.lineTo(ly0, zTop);
  rightWallShape.closePath();

  // Right Sub-Board Power Button / Audio / LED Edge Cutout (Y = 150.0 .. 178.0)
  rightWallShape.holes.push(makeRectHoleCW(150.0, 7.6, 178.0, 19.2));

  const rightWall = extrudeWallYZ(rightWallShape, CHASSIS.xMax - w, CHASSIS.xMax - 0.05);

  // E) 4 Rounded Corner Wall Pillars (aligned with the 4 corner lid screw holes at inset 8.5mm!)
  const cornerPillars = [
    [CHASSIS.xMin + 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMin + 8.5],
    [CHASSIS.xMin + 8.5, CHASSIS.yMax - 8.5],
    [CHASSIS.xMax - 8.5, CHASSIS.yMax - 8.5],
  ].map(([cx, cy]) => createStandoffBoss(cx, cy, 8.2, 1.4, z0 - 0.1, zTop));

  return [bottomWall, topWall, leftWall, rightWall, ...cornerPillars];
}

/**
 * 3. Integrated Portable Carry Handle on Top Edge (Y = 321 .. 355 mm)
 */
function buildPortableCarryHandle() {
  const cx = (CHASSIS.xMin + CHASSIS.xMax) / 2; // +89.0 mm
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
 * 4. Internal Calibrated Standoffs, HDD Anti-Vibration Cradle & Stiffening Ribs
 */
function buildInternalMounts() {
  const mounts = [];
  const zFloor = CHASSIS.floorZ - 0.3;

  // 9 Motherboard Standoffs (Z = 2.9 .. 8.2mm)
  for (const [mx, my] of MB_STANDOFFS) {
    mounts.push(createStandoffBoss(mx, my, 3.7, 1.15, zFloor, CHASSIS.pcbMountZ));
  }

  // 4 HDD Caddy Standoffs (Z = 2.9 .. 9.0mm)
  for (const [hx, hy] of HDD_STANDOFFS) {
    mounts.push(createStandoffBoss(hx, hy, 3.8, 1.2, zFloor, 9.0));
  }

  // HDD Side Guide Rails
  mounts.push(createWallBox(3.5, 212, 6.2, 272, zFloor, 13.5));
  mounts.push(createWallBox(78.6, 212, 81.3, 295, zFloor, 13.5));

  // 3 Blower Fan Standoffs (Z = 2.9 .. 8.2mm)
  for (const [fx, fy] of FAN_STANDOFFS) {
    mounts.push(createStandoffBoss(fx, fy, 3.4, 1.1, zFloor, CHASSIS.pcbMountZ));
  }

  // 4 Stereo Speaker Mounting Posts
  for (const [sx, sy] of SPEAKER_STANDOFFS) {
    mounts.push(createStandoffBoss(sx, sy, 3.3, 1.1, zFloor, 7.2));
  }

  // 4 Mid-Side Lid Screw Pillars (corners already built in buildSinglePiecePerimeterWalls!)
  const midLidPillars = [
    [CHASSIS.xMin + 6.5, 108.0],
    [CHASSIS.xMax - 6.5, 108.0],
    [CHASSIS.xMin + 6.5, 215.0],
    [CHASSIS.xMax - 6.5, 215.0],
  ];
  for (const [lx, ly] of midLidPillars) {
    mounts.push(createStandoffBoss(lx, ly, 4.4, 1.4, zFloor, CHASSIS.baseTopZ));
  }

  // Non-overlapping internal chassis stiffening & cable-bay divider ribs!
  mounts.push(createWallBox(92.0, 205.0, 211.0, 208.2, zFloor, 6.8));
  mounts.push(createWallBox(88.0, 209.0, 91.2, 314.0, zFloor, 6.8));

  return mounts;
}

/**
 * 5. Matching Ventilated Top Lid Cover (`Tampa Superior Ventilada`)
 */
function buildVentilatedTopLid(zOffset = 24.0) {
  const lidThickness = 3.4;
  const lidShape = makeRoundedRectPath(
    CHASSIS.xMin,
    CHASSIS.yMin,
    CHASSIS.xMax,
    CHASSIS.yMax,
    CHASSIS.cornerR,
    false,
  );

  // 8 M3 Lid Screw Holes (4 corners inset safely inside corner radius + 4 mid-sides)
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

  // Fan Top Air Intake Grille centered at (161.9, 61.9)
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

  // Top Inspection/Button Window over Right Sub-Board Power Button area
  lidShape.holes.push(makeRectHoleCW(198, 156, 211, 171));

  return extrudeShapeZ(lidShape, lidThickness, zOffset, 8);
}

console.log('Building 100% Manifold Portable PC Chassis from Calibrated Photo...');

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
const topLidPreview = centerGeometryXY(buildVentilatedTopLid(24.5)); // elevated 2mm in preview so interior standoffs are visible from side!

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

// Save BOTH a Base-Only Default Preview? Wait: let's check if showing Base + Lid or Base Only is clearer!
// If Top Lid covers the top at Z=24.5, from top isometric view the lid partially hides the motherboard standoffs!
// Let's position the Ventilated Top Lid NEXT TO the Base Chassis in the `.forma3d.json` project (side-by-side X offset +275mm),
// OR show Base Chassis centered and Lid neatly beside it so the user can immediately inspect ALL internal standoffs, port cutouts, AND the ventilated lid in 3D!
// That's SO clear for inspection in Forma3D! Let's check!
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

const cameraConfig = {
  position: [130, -440, 340],
  target: [95, 0, 10],
  up: [0, 0, 1],
};

const bodyNames = [
  'Base Principal do Gabinete (c/ VESA 75/100 e Entradas de Ar)',
  'Parede Frontal I/O (2x USB, HDMI, RJ45, Fonte Lenovo, Exaustor)',
  'Parede Superior Traseira',
  'Parede Lateral Esquerda (Grades Alto-Falantes + Slot SD)',
  'Parede Lateral Direita (Botão Power / Subplaca)',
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

console.log('--- 100% Manifold Portable PC Chassis Summary ---');
console.log(`Base Chassis Dimensions: X=${baseSize.x.toFixed(1)} mm x Y=${baseSize.y.toFixed(1)} mm x Z=${baseSize.z.toFixed(1)} mm`);
console.log(`Base Triangles: ${geometryTools.triangleCount(baseMesh)} | Boundary: ${baseReport.boundaryEdges} | NonManifold: ${baseReport.nonManifoldEdges} | Warnings:`, baseReport.warnings);
console.log(`Lid Triangles:  ${geometryTools.triangleCount(lidMesh)}  | Boundary: ${lidReport.boundaryEdges}  | NonManifold: ${lidReport.nonManifoldEdges}  | Warnings:`, lidReport.warnings);
console.log(`Preview Bodies: ${geometryTools.collectConnectedComponents(fullPreviewMesh).length} | Warnings:`, fullReport.warnings);
console.log(`Base STL: ${(fs.statSync(baseStlPath).size / 1024).toFixed(1)} KB`);
console.log(`Lid STL:  ${(fs.statSync(lidStlPath).size / 1024).toFixed(1)} KB`);
console.log(`Project JSON: ${(fs.statSync(projectPath).size / 1024).toFixed(1)} KB`);
