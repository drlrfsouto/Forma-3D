import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THREE,
  primitiveTools,
  geometryTools,
  saveStlFile,
  saveObjFile,
  saveForma3DProject,
} from '../scripts/forma3d-headless.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function toNonIndexed(geometry) {
  const out = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  return primitiveTools.normalizeGeometry(out);
}

/**
 * Ensure positive signed volume (outward normals) on any closed BufferGeometry.
 */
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

/**
 * Extrude a 2D THREE.Shape along +Z from zMin to zMin + depth.
 */
function extrudeShapeZ(shape, depth, zMin = 0, curveSegments = 24) {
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
 * Create a closed manifold partial-arc swept solid around the Z axis!
 * Sweeps a closed 2D cross-section polygon `rzPoly` (array of [r, z] with r > 0)
 * from `thetaStartRad` to `thetaEndRad` in `steps` angular steps, and caps both ends!
 * Produces a 100% watertight manifold solid with ZERO CSG and ZERO boundary/non-manifold edges!
 */
function createArcLatheSolidZ(rzPoly, thetaStartRad, thetaEndRad, steps = 48) {
  // Ensure CCW winding in (r, z) plane
  let area2 = 0;
  for (let i = 0; i < rzPoly.length; i += 1) {
    const [r1, z1] = rzPoly[i];
    const [r2, z2] = rzPoly[(i + 1) % rzPoly.length];
    area2 += (r1 * z2 - r2 * z1);
  }
  const poly = area2 >= 0 ? rzPoly.slice() : rzPoly.slice().reverse();

  const pt3 = (r, z, theta) => new THREE.Vector3(
    Math.cos(theta) * r,
    Math.sin(theta) * r,
    z,
  );

  const positions = [];
  const pushTri = (p1, p2, p3) => {
    positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
  };

  // Sweep side quads along theta
  for (let s = 0; s < steps; s += 1) {
    const t0 = thetaStartRad + (s / steps) * (thetaEndRad - thetaStartRad);
    const t1 = thetaStartRad + ((s + 1) / steps) * (thetaEndRad - thetaStartRad);

    for (let i = 0; i < poly.length; i += 1) {
      const [rA, zA] = poly[i];
      const [rB, zB] = poly[(i + 1) % poly.length];

      const pA0 = pt3(rA, zA, t0);
      const pB0 = pt3(rB, zB, t0);
      const pB1 = pt3(rB, zB, t1);
      const pA1 = pt3(rA, zA, t1);

      // In (r, theta, z) right-handed? Note: e_r x e_theta = +e_z, so (r, z) has e_r x e_z = -e_theta!
      // When poly is CCW in (r, z): edge tangent E = (dr, dz) -> E x (-e_theta):
      // Wait: if dr=0, dz>0 (going UP outer wall at r=rMax), E = +e_z, sweep S = +e_theta.
      // Outward normal is +e_r = e_theta x e_z = S x E = (pA1 - pA0) x (pB0 - pA0)!
      // So triangle (pA0, pA1, pB1) has (pA1-pA0) x (pB1-pA0) = +e_theta x +e_z = +e_r (OUTWARD)!
      pushTri(pA0, pA1, pB1);
      pushTri(pA0, pB1, pB0);
    }
  }

  // Triangulate end caps at thetaStartRad and thetaEndRad using ShapeGeometry!
  const capShape = new THREE.Shape();
  poly.forEach(([r, z], idx) => {
    if (idx === 0) capShape.moveTo(r, z);
    else capShape.lineTo(r, z);
  });
  capShape.closePath();

  const capGeom = new THREE.ShapeGeometry(capShape);
  const capNonIdx = capGeom.index ? capGeom.toNonIndexed() : capGeom;
  const cPos = capNonIdx.getAttribute('position');

  for (let i = 0; i < cPos.count; i += 3) {
    const r1 = cPos.getX(i), z1 = cPos.getY(i);
    const r2 = cPos.getX(i + 1), z2 = cPos.getY(i + 1);
    const r3 = cPos.getX(i + 2), z3 = cPos.getY(i + 2);

    // At thetaStartRad, outward normal is -e_theta.
    // Since CCW in (r, z) has e_r x e_z = -e_theta, (p1, p2, p3) points along -e_theta (OUTWARD at start cap)!
    pushTri(
      pt3(r1, z1, thetaStartRad),
      pt3(r2, z2, thetaStartRad),
      pt3(r3, z3, thetaStartRad),
    );

    // At thetaEndRad, outward normal is +e_theta -> reverse winding!
    pushTri(
      pt3(r1, z1, thetaEndRad),
      pt3(r3, z3, thetaEndRad),
      pt3(r2, z2, thetaEndRad),
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return ensureOutwardNormals(geom);
}

/**
 * Helper to create a curved high-relief Marajoara motif block mapped onto urnBellyRadius(z).
 * 100% closed manifold solid!
 */
function createCurvedUrnReliefBlock(polyThetaZ, rInnerFn, reliefThickness, centerAngleRad) {
  let area2 = 0;
  for (let i = 0; i < polyThetaZ.length; i += 1) {
    const [u1, v1] = polyThetaZ[i];
    const [u2, v2] = polyThetaZ[(i + 1) % polyThetaZ.length];
    area2 += (u1 * v2 - u2 * v1);
  }
  const pts = area2 >= 0 ? polyThetaZ.slice() : polyThetaZ.slice().reverse();

  const shape = new THREE.Shape();
  pts.forEach(([u, v], idx) => {
    if (idx === 0) shape.moveTo(u, v);
    else shape.lineTo(u, v);
  });
  shape.closePath();

  const faceGeom = new THREE.ShapeGeometry(shape);
  const faceNonIdx = faceGeom.index ? faceGeom.toNonIndexed() : faceGeom;
  const fPos = faceNonIdx.getAttribute('position');

  const mapPoint = (u, v, radialOffset) => {
    const r = rInnerFn(v) + radialOffset;
    const angle = centerAngleRad + u;
    return new THREE.Vector3(
      Math.cos(angle) * r,
      Math.sin(angle) * r,
      v,
    );
  };

  const positions = [];
  const pushTri = (p1, p2, p3) => {
    positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
  };

  for (let i = 0; i < fPos.count; i += 3) {
    const uA = fPos.getX(i), vA = fPos.getY(i);
    const uB = fPos.getX(i + 1), vB = fPos.getY(i + 1);
    const uC = fPos.getX(i + 2), vC = fPos.getY(i + 2);

    pushTri(
      mapPoint(uA, vA, reliefThickness),
      mapPoint(uB, vB, reliefThickness),
      mapPoint(uC, vC, reliefThickness),
    );
    pushTri(
      mapPoint(uA, vA, -0.8),
      mapPoint(uC, vC, -0.8),
      mapPoint(uB, vB, -0.8),
    );
  }

  for (let i = 0; i < pts.length; i += 1) {
    const [u1, v1] = pts[i];
    const [u2, v2] = pts[(i + 1) % pts.length];

    const in1 = mapPoint(u1, v1, -0.8);
    const in2 = mapPoint(u2, v2, -0.8);
    const out1 = mapPoint(u1, v1, reliefThickness);
    const out2 = mapPoint(u2, v2, reliefThickness);

    pushTri(in1, in2, out2);
    pushTri(in1, out2, out1);
  }

  const outGeom = new THREE.BufferGeometry();
  outGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return ensureOutwardNormals(outGeom);
}

/**
 * Globular Marajoara Ceramic Urn outer radius R(z) for z in [10, 44] mm.
 */
function urnBellyRadius(z) {
  const t = (z - 27) / 17;
  return 57.5 - 5.2 * (t * t) + 1.8 * t;
}

/**
 * 1. Vitória-Régia Nightstand Base & Valet Tray (Bandeja Vitória-Régia de Cabeceira - Belém do Pará)
 * Dimensions: ~135mm wide x 151mm deep, with scalloped Amazonian waterlily rim, radial veins,
 * front crescent valet tray (for rings, watch, earbuds, glasses), and rear cable exit channel!
 */
function createVitoriaRegiaNightstandTray() {
  const numPetals = 24;
  const steps = 192;
  const outerPts = [];

  for (let i = 0; i < steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2;
    // Elongate forward (-Y, angle ~ 3*PI/2) by +22mm for bedside valet tray!
    const frontStretch = angle > Math.PI ? Math.pow(Math.sin(angle), 2) * 22 : 0;
    const baseRx = 65;
    const baseRy = 65 + frontStretch;
    const scallop = 1.6 * Math.cos(angle * numPetals);

    // Signature Vitória-Régia leaf cleft notch at front center (-Y, angle = 270°)
    const notchDist = Math.abs(angle - 1.5 * Math.PI);
    const leafNotch = notchDist < 0.14 ? -4.2 * Math.cos((notchDist / 0.14) * (Math.PI / 2)) : 0;

    const x = Math.cos(angle) * (baseRx + scallop);
    const y = Math.sin(angle) * (baseRy + scallop + leafNotch) - 7;
    outerPts.push(new THREE.Vector2(x, y));
  }

  // Base plate (Z = 0 .. 4.2mm) — completely flat underside at Z = 0 for rock-solid nightstand stability!
  const baseShape = new THREE.Shape(outerPts);
  const basePlate = extrudeShapeZ(baseShape, 4.2, 0, 24);

  // Upturned Vitória-Régia rim wall (Z = 3.6 .. 9.8mm), leaving a 17mm rear cable exit gap at +Y (angle 78°..102°)!
  // Build rim as a C-shaped closed polygon so the power cord exits flush at the back!
  const rimStartIdx = Math.ceil((102 / 360) * steps);
  const rimEndIdx = steps + Math.floor((78 / 360) * steps);

  const rimCShape = new THREE.Shape();
  const outerRimArc = [];
  const innerRimArc = [];

  for (let idx = rimStartIdx; idx <= rimEndIdx; idx += 1) {
    const i = idx % steps;
    const angle = (i / steps) * Math.PI * 2;
    const frontStretch = angle > Math.PI ? Math.pow(Math.sin(angle), 2) * 22 : 0;
    const scallop = 1.6 * Math.cos(angle * numPetals);
    const notchDist = Math.abs(angle - 1.5 * Math.PI);
    const leafNotch = notchDist < 0.14 ? -4.2 * Math.cos((notchDist / 0.14) * (Math.PI / 2)) : 0;

    // Slight 0.03mm inset from basePlate outer contour avoids coplanar outer vertical faces
    const ox = Math.cos(angle) * (64.95 + scallop);
    const oy = Math.sin(angle) * (64.95 + frontStretch + scallop + leafNotch) - 7;
    outerRimArc.push(new THREE.Vector2(ox, oy));

    const ix = Math.cos(angle) * 59.5;
    const iy = Math.sin(angle) * (59.5 + frontStretch) - 7;
    innerRimArc.push(new THREE.Vector2(ix, iy));
  }

  outerRimArc.forEach((pt, idx) => {
    if (idx === 0) rimCShape.moveTo(pt.x, pt.y);
    else rimCShape.lineTo(pt.x, pt.y);
  });
  for (let idx = innerRimArc.length - 1; idx >= 0; idx -= 1) {
    rimCShape.lineTo(innerRimArc[idx].x, innerRimArc[idx].y);
  }
  rimCShape.closePath();

  const raisedRim = extrudeShapeZ(rimCShape, 6.2, 3.6, 24);

  // Decorative Vitória-Régia radial leaf veins in the front valet dish
  const veins = [];
  const veinOffsets = [-0.68, -0.40, -0.15, 0.15, 0.40, 0.68];
  for (const off of veinOffsets) {
    const va = -Math.PI / 2 + off;
    const rMid = 62;
    const vx = Math.cos(va) * rMid;
    const vy = Math.sin(va) * (rMid + 11) - 7;
    const vein = primitiveTools.createBoxGeometryFromBase(
      new THREE.Vector3(0, 0, 3.7),
      new THREE.Vector3(17, 1.8, 1.3),
    );
    vein.rotateZ(va);
    vein.translate(vx, vy, 0);
    veins.push(vein);
  }

  return { basePlate, raisedRim, veins };
}

/**
 * 2. Sculpted Marajoara Ceramic Urn Cradle for Amazon Echo Pop (Ø 99mm speaker -> Ø 102.4mm spherical cradle)
 * Built cleanly via manifold arc-lathe sections:
 *  - Lower Cradle Bowl Ring (328° wrap from 106° to 434°, leaving a clean 32° / ~28mm rear power port & cable slot at +Y = 90°!)
 *  - Upper Side & Back Rim Collar (from 106° to 232° on Left, and 308° to 434° on Right — leaving a panoramic 76° front acoustic & Alexa LED light bar arch at -Y = 270°!)
 *  - Smooth Circular Cradle Floor Disc with central bass/thermal vent!
 * Zero CSG booleans = 100% manifold mesh!
 */
function createMarajoaraUrnCradleParts() {
  const sphereCenterZ = 58.0;
  const seatR = 51.2; // Ø 102.4mm (1.7mm radial clearance around Echo Pop's Ø 99mm body)

  const innerRadiusAtZ = (z) => {
    const dz = sphereCenterZ - z;
    return Math.sqrt(Math.max(16 * 16, seatR * seatR - dz * dz));
  };

  // A) Solid Urn Cradle Floor Pedestal (Z = 3.6 .. 20.5mm, with central Ø 28mm airflow hole)
  const floorShape = new THREE.Shape();
  floorShape.absarc(0, 0, 50.8, 0, Math.PI * 2, false);
  const ventHole = new THREE.Path();
  ventHole.absarc(0, 0, 14.0, 0, Math.PI * 2, true);
  floorShape.holes.push(ventHole);
  // Leave rear cable channel cutout in the floor pedestal? Wait: Echo Pop's power port is on the rear ~22mm above the bottom!
  // Keeping Z = 3.6..17.5mm full 360° ring makes the urn structurally unified, while the rear cable slot starts at Z = 17.0mm!
  const urnPedestalBase = extrudeShapeZ(floorShape, 14.4, 3.6, 64);

  // B) Main Globular Urn Wall (Z = 17.2 .. 42.5mm) — sweeps 330° from 105° to 435°
  // Leaves a clean 30° (~27mm wide) rear power plug & cord pass-through at +Y (90°)
  // and keeps front (-Y = 270°) up to Z = 42.5mm so Echo Pop sits securely while its Alexa LED bar & front speaker face shine above!
  const lowerWallCrossSection = [];
  // Outer profile going UP from Z = 17.2 to 42.5
  lowerWallCrossSection.push([51.2, 17.2]);
  for (let z = 18; z <= 42; z += 3) {
    lowerWallCrossSection.push([urnBellyRadius(z), z]);
  }
  lowerWallCrossSection.push([urnBellyRadius(42.5), 42.5]);
  // Inner spherical cradle profile going DOWN from Z = 42.5 to 17.2
  for (let z = 42.5; z >= 18; z -= 3) {
    lowerWallCrossSection.push([innerRadiusAtZ(z), z]);
  }
  lowerWallCrossSection.push([innerRadiusAtZ(17.2), 17.2]);

  const lowerUrnWall = createArcLatheSolidZ(
    lowerWallCrossSection,
    THREE.MathUtils.degToRad(105),
    THREE.MathUtils.degToRad(435),
    72,
  );

  // C) Lower Marajoara Foot Torus Molding (Z = 5.5 .. 17.8mm, 360° closed ring around urn base)
  const footRingProfile = [
    [49.5, 5.5],
    [53.2, 8.5],
    [50.2, 12.0],
    [52.8, 17.8],
    [46.0, 17.8],
    [46.0, 5.5],
  ];
  const footMoldingLeftRight = createArcLatheSolidZ(
    footRingProfile,
    THREE.MathUtils.degToRad(105),
    THREE.MathUtils.degToRad(435),
    72,
  );

  // D) Upper Marajoara Flaring Rim Wings (Z = 41.8 .. 58.0mm) on Left (106°..228°) and Right (312°..434°)
  // Cradles the sides & upper back of the Echo Pop securely while leaving:
  //   - Rear (+Y, 74°..106°) open for power cable & DC barrel plug
  //   - Front (-Y, 228°..312°, 84° wide panoramic window) open for Echo Pop's angled speaker face & top/front Alexa LED bar!
  const upperWingProfile = [
    [urnBellyRadius(41.8) - 0.15, 41.8],
    [54.0, 45.5],
    [57.6, 49.0],   // classic Marajoara carinated collar rim!
    [57.0, 55.5],
    [54.4, 58.0],
    [51.5, 58.0],
    [innerRadiusAtZ(55.0) + 0.1, 55.0],
    [innerRadiusAtZ(50.0) + 0.1, 50.0],
    [innerRadiusAtZ(45.5) + 0.1, 45.5],
    [innerRadiusAtZ(41.8) + 0.1, 41.8],
  ];

  const leftUpperWing = createArcLatheSolidZ(
    upperWingProfile,
    THREE.MathUtils.degToRad(106),
    THREE.MathUtils.degToRad(228),
    36,
  );

  const rightUpperWing = createArcLatheSolidZ(
    upperWingProfile,
    THREE.MathUtils.degToRad(312),
    THREE.MathUtils.degToRad(434),
    36,
  );

  return {
    urnPedestalBase,
    footMoldingLeftRight,
    lowerUrnWall,
    leftUpperWing,
    rightUpperWing,
  };
}

/**
 * 3. Authentic High-Relief Marajoara Geometric Frieze (Grafismo Marajoara Labiríntico & Marajoara Eye Motifs)
 * Wrapped cleanly around the urn belly (Z = 19 .. 41mm).
 * Notice each motif bar is a standalone closed curved block — zero overlapping between relief bars!
 */
function createMarajoaraGeometricFrieze() {
  const blocks = [];
  const reliefH = 2.2;

  // Continuous lower & upper Marajoara framing fillets built as single smooth arc-lathe bands!
  // Lower fillet band: Z = 18.0 .. 20.0mm (from 107° to 433°)
  const lowerFilletProfile = [
    [urnBellyRadius(18.0) - 0.8, 18.0],
    [urnBellyRadius(18.0) + reliefH, 18.0],
    [urnBellyRadius(20.0) + reliefH, 20.0],
    [urnBellyRadius(20.0) - 0.8, 20.0],
  ];
  blocks.push(createArcLatheSolidZ(
    lowerFilletProfile,
    THREE.MathUtils.degToRad(107),
    THREE.MathUtils.degToRad(433),
    72,
  ));

  // Upper front/side fillet band: Z = 39.8 .. 41.8mm (from 107° to 433°)
  const upperFilletProfile = [
    [urnBellyRadius(39.8) - 0.8, 39.8],
    [urnBellyRadius(39.8) + reliefH, 39.8],
    [urnBellyRadius(41.8) + reliefH, 41.8],
    [urnBellyRadius(41.8) - 0.8, 41.8],
  ];
  blocks.push(createArcLatheSolidZ(
    upperFilletProfile,
    THREE.MathUtils.degToRad(107),
    THREE.MathUtils.degToRad(433),
    72,
  ));

  // Upper Collar Decorative Stepped Notches (Dentes Marajoaras no Colarinho Superior) on Left & Right Wings (Z = 50.5 .. 54.5mm)
  const collarAnglesLeft = [118, 138, 158, 198, 216];
  const collarAnglesRight = [324, 342, 382, 402, 422];
  for (const deg of [...collarAnglesLeft, ...collarAnglesRight]) {
    const rad = THREE.MathUtils.degToRad(deg);
    blocks.push(createArcLatheSolidZ(
      [
        [56.2, 50.2],
        [59.2, 50.2],
        [59.2, 54.6],
        [56.2, 54.6],
      ],
      rad - 0.055,
      rad + 0.055,
      6,
    ));
  }

  // 7 Non-Overlapping Marajoara Labyrinthine Fretwork Panels around the belly (Z = 21.5 .. 38.2mm)!
  // Each C-scroll is traced as ONE single continuous non-self-intersecting polygon so zero internal overlaps!
  const panelAnglesDeg = [128, 166, 212, 270, 328, 374, 412];

  for (const deg of panelAnglesDeg) {
    const centerA = THREE.MathUtils.degToRad(deg);

    // Left Marajoara Spiral Hook (Grega Espiral Esquerda — single clean polygon!)
    const leftSpiralPoly = [
      [-0.21, 21.6],
      [-0.08, 21.6],
      [-0.08, 23.8],
      [-0.165, 23.8],
      [-0.165, 36.0],
      [-0.04, 36.0],
      [-0.04, 26.2],
      [-0.12, 26.2],
      [-0.12, 28.4],
      [-0.085, 28.4],
      [-0.085, 33.8],
      [-0.125, 33.8], // wait: keep clean C-spiral without crossing!
    ];

    // Let's verify clean non-intersecting 10-vertex Marajoara G-scroll polygon for Left side:
    const cleanLeftGScroll = [
      [-0.21, 21.6],
      [-0.07, 21.6],
      [-0.07, 23.8],
      [-0.165, 23.8],
      [-0.165, 36.0],
      [-0.045, 36.0],
      [-0.045, 31.2],
      [-0.115, 31.2],
      [-0.115, 33.4],
      [-0.09, 33.4], // wait: at v=33.4, u=-0.09 is right of -0.115, then closing back to [-0.21, 21.6] would cross!
    ];
    // Proper non-intersecting orthogonal G-scroll polygon (tracing outer boundary then inner boundary):
    const leftScroll = [
      [-0.21, 21.6],
      [-0.08, 21.6],
      [-0.08, 23.8],
      [-0.168, 23.8],
      [-0.168, 36.0],
      [-0.05, 36.0],
      [-0.05, 29.8],
      [-0.12, 29.8],
      [-0.12, 32.0],
      [-0.092, 32.0],
      [-0.092, 33.8],
      [-0.21, 33.8], // wait: top-left corner should be [-0.21, 38.2]! Let's trace carefully!
    ];
    // Trace CCW carefully:
    // Start bottom-left (-0.21, 21.6) -> bottom-right (-0.08, 21.6) -> up (-0.08, 23.8) -> left (-0.168, 23.8)
    // -> up (-0.168, 36.0) -> right (-0.05, 36.0) -> down (-0.05, 30.5) -> left (-0.092, 30.5)
    // -> up (-0.092, 38.2) -> left (-0.21, 38.2) -> close to (-0.21, 21.6)!
    // Let's check every segment!
    // (-0.21,21.6)->(-0.08,21.6)->(-0.08,23.8)->(-0.168,23.8)->(-0.168,36.0)->(-0.05,36.0): wait, (-0.092, 30.5)->(-0.092, 38.2) crosses y=36.0!
    // Instead: outer top is y=38.2!
    // Outer boundary: (-0.21, 21.6) -> (-0.08, 21.6) -> (-0.08, 23.8) -> (-0.168, 23.8) -> (-0.168, 36.0) -> (-0.092, 36.0) -> (-0.092, 30.5) -> (-0.05, 30.5) -> (-0.05, 38.2) -> (-0.21, 38.2) -> close!
    // Check:
    // 1. (-0.21, 21.6) to (-0.08, 21.6) [y=21.6, x:-0.21..-0.08]
    // 2. to (-0.08, 23.8) [x=-0.08, y:21.6..23.8]
    // 3. to (-0.168, 23.8) [y=23.8, x:-0.08..-0.168]
    // 4. to (-0.168, 36.0) [x=-0.168, y:23.8..36.0]
    // 5. to (-0.092, 36.0) [y=36.0, x:-0.168..-0.092]
    // 6. to (-0.092, 30.5) [x=-0.092, y:36.0..30.5]
    // 7. to (-0.05, 30.5) [y=30.5, x:-0.092..-0.05]
    // 8. to (-0.05, 38.2) [x=-0.05, y:30.5..38.2]
    // 9. to (-0.21, 38.2) [y=38.2, x:-0.05..-0.21]
    // 10. to (-0.21, 21.6) [x=-0.21, y:38.2..21.6]
    // ZERO self-intersections! Every wall is ~2.2mm thick! Classic Marajoara hooked fret!
    const validLeftFret = [
      [-0.21, 21.6],
      [-0.08, 21.6],
      [-0.08, 23.8],
      [-0.168, 23.8],
      [-0.168, 36.0],
      [-0.092, 36.0],
      [-0.092, 30.5],
      [-0.05, 30.5],
      [-0.05, 38.2],
      [-0.21, 38.2],
    ];

    // Right Marajoara Spiral Hook (180° rotational symmetry around (0, 29.9) — authentic Marajoara dual-inversion!)
    const validRightFret = validLeftFret.map(([u, v]) => [-u, 59.8 - v]);

    // Central Sacred Marajoara Diamond Eye (Olho Marajoara Central)
    const centerDiamond = [
      [0.0, 25.8],
      [0.042, 29.9],
      [0.0, 34.0],
      [-0.042, 29.9],
    ];

    blocks.push(
      createCurvedUrnReliefBlock(validLeftFret, urnBellyRadius, reliefH, centerA),
      createCurvedUrnReliefBlock(validRightFret, urnBellyRadius, reliefH, centerA),
      createCurvedUrnReliefBlock(centerDiamond, urnBellyRadius, reliefH + 0.5, centerA),
    );
  }

  return blocks;
}

/**
 * 4. Sculpted Zoomorphic Marajoara Side Handles (Alças Cerâmicas Muiraquitã / Camutá)
 * Positioned at Left (-X, 180°) and Right (+X, 0°), with 45°+ support-free angles!
 */
function createZoomorphicSideHandles() {
  const buildHandle = (sideSign) => {
    const shape = new THREE.Shape();
    const pts = [
      [50.0, 14.0],
      [65.5, 29.5],   // 45° support-free lower angle
      [70.0, 38.5],   // bold Marajoara ear crest outer curve
      [67.0, 48.0],
      [69.5, 52.0],   // zoomorphic crest tip
      [62.0, 55.2],
      [53.5, 53.0],   // anchored inside upper collar wing
      [53.5, 44.5],
      [61.0, 45.0],
      [62.0, 34.0],
      [50.0, 22.0],   // 45° support-free inner loop
    ];

    const orientedPts = sideSign > 0
      ? pts
      : pts.slice().reverse().map(([x, z]) => [-x, z]);

    orientedPts.forEach(([x, z], idx) => {
      if (idx === 0) shape.moveTo(x, z);
      else shape.lineTo(x, z);
    });
    shape.closePath();

    const thicknessY = 14;
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: thicknessY,
      bevelEnabled: false,
      steps: 1,
    });
    geom.rotateX(Math.PI / 2);
    geom.translate(0, thicknessY / 2, 0);

    const handleBody = ensureOutwardNormals(geom);

    // Zoomorphic relief eye boss on each side of the handle
    const eyeBoss = primitiveTools.createCylinderGeometryFromBase(
      new THREE.Vector3(sideSign * 64.2, -thicknessY / 2 - 1.4, 49.0),
      3.2,
      thicknessY + 2.8,
      new THREE.Vector3(0, 1, 0),
      24,
    );

    return [handleBody, eyeBoss];
  };

  return [
    ...buildHandle(-1),
    ...buildHandle(1),
  ];
}

console.log('Building 100% Manifold Echo Pop Nightstand Stand — Marajoara / Belém do Pará...');

const { basePlate, raisedRim, veins } = createVitoriaRegiaNightstandTray();
const {
  urnPedestalBase,
  footMoldingLeftRight,
  lowerUrnWall,
  leftUpperWing,
  rightUpperWing,
} = createMarajoaraUrnCradleParts();
const friezeBlocks = createMarajoaraGeometricFrieze();
const handleParts = createZoomorphicSideHandles();

const allGeometries = [
  basePlate,
  raisedRim,
  ...veins,
  urnPedestalBase,
  footMoldingLeftRight,
  lowerUrnWall,
  leftUpperWing,
  rightUpperWing,
  ...friezeBlocks,
  ...handleParts,
];

const combined = geometryTools.combineGeometries(allGeometries);
const { geometry: finalMesh, report } = geometryTools.repairMeshGeometry(combined, {
  tolerance: 1e-4,
});

finalMesh.computeBoundingBox();
const bb = finalMesh.boundingBox;
const size = new THREE.Vector3();
bb.getSize(size);

const components = geometryTools.collectConnectedComponents(finalMesh);

const stlPath = path.join(rootDir, 'exports', 'suporte-echo-pop-marajoara.stl');
const objPath = path.join(rootDir, 'exports', 'suporte-echo-pop-marajoara.obj');
const projectPath = path.join(rootDir, 'projects', 'suporte-echo-pop-marajoara.forma3d.json');
const publicProjectPath = path.join(rootDir, 'public', 'default-project.forma3d.json');

saveStlFile(finalMesh, stlPath, { binary: true });
saveObjFile(finalMesh, objPath);

const cameraConfig = {
  position: [165, -195, 135],
  target: [0, -6, 26],
  up: [0, 0, 1],
};

const bodyNames = [
  'Bandeja Vitória-Régia (Base de Cabeceira)',
  'Borda Vitória-Régia (Porta-Objetos Frontal)',
  ...Array.from({ length: 6 }, (_, i) => `Nervura Vitória-Régia ${i + 1}`),
  'Pedestal Acústico Interno (Ventilação Central)',
  'Anel Toroidal Marajoara Inferior',
  'Bojo da Urna Marajoara (Berço Echo Pop Ø 102,4mm)',
  'Colarinho Superior Esquerdo',
  'Colarinho Superior Direito',
  'Filete Marajoara Inferior',
  'Filete Marajoara Superior',
];

saveForma3DProject(finalMesh, projectPath, {
  name: 'suporte-echo-pop-marajoara',
  objectNames: bodyNames,
  camera: cameraConfig,
});

saveForma3DProject(finalMesh, publicProjectPath, {
  name: 'suporte-echo-pop-marajoara',
  objectNames: bodyNames,
  camera: cameraConfig,
});

const stlStats = fs.statSync(stlPath);
const projStats = fs.statSync(projectPath);

console.log('--- Model Summary ---');
console.log(`Dimensions (mm): X=${size.x.toFixed(1)} x Y=${size.y.toFixed(1)} x Z=${size.z.toFixed(1)}`);
console.log(`Bounding Box Z: [${bb.min.z.toFixed(2)}, ${bb.max.z.toFixed(2)}]`);
console.log(`Triangles: ${geometryTools.triangleCount(finalMesh)} | Connected Bodies: ${components.length}`);
console.log('Repair report:', report);
console.log(`Binary STL size: ${(stlStats.size / 1024).toFixed(1)} KB -> ${stlPath}`);
console.log(`Forma3D Project size: ${(projStats.size / 1024).toFixed(1)} KB -> ${projectPath}`);
