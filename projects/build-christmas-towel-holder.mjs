import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THREE,
  primitiveTools,
  geometryTools,
  booleanGeometry,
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
 * Extrude a 2D THREE.Shape (with optional holes) along +Z from zMin to zMin + depth.
 * Produces a 100% manifold closed solid with zero T-junctions!
 */
function extrudeShapeZ(shape, depth, zMin = 0, curveSegments = 28) {
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: false,
    curveSegments,
    steps: 1,
  });
  geom.translate(0, 0, zMin);
  return toNonIndexed(geom);
}

/**
 * Helper to create a circular hole Path in X-Y plane.
 */
function makeCircleHole(cx, cy, radius, segments = 32) {
  const hole = new THREE.Path();
  hole.absarc(cx, cy, radius, 0, Math.PI * 2, true);
  return hole;
}

/**
 * Body 1: Layered Christmas Tree Wall Backplate (with 2x M4 screw holes built directly into the 2D profile!)
 * Plus countersunk pockets cleanly cut on the front.
 */
function createChristmasTreeBackplate(plateThickness = 7.5) {
  const shape = new THREE.Shape();

  const rightContour = [
    [0, -64],
    [14, -64],     // trunk bottom right
    [14, -44],     // trunk top right
    [54, -44],     // bottom tier outer right
    [31, -12],     // bottom tier inner right
    [44, -12],     // middle tier outer right
    [23, 18],      // middle tier inner right
    [34, 18],      // top tier outer right
    [0, 62],       // tree apex
  ];

  shape.moveTo(rightContour[0][0], rightContour[0][1]);
  for (let i = 1; i < rightContour.length; i += 1) {
    shape.lineTo(rightContour[i][0], rightContour[i][1]);
  }
  for (let i = rightContour.length - 2; i >= 1; i -= 1) {
    shape.lineTo(-rightContour[i][0], rightContour[i][1]);
  }
  shape.closePath();

  // Built-in M4 mounting screw through-holes (Ø 4.6 mm)
  shape.holes.push(makeCircleHole(0, 42, 2.3, 32));
  shape.holes.push(makeCircleHole(0, -10, 2.3, 32));

  // Build stepped countersink recess on the top 2.5 mm of the backplate using a second clean layer!
  // Layer A: Bottom 5.0 mm with Ø 4.6 mm shaft holes
  const bottomLayer = extrudeShapeZ(shape, plateThickness - 2.5, 0, 32);

  const topShape = new THREE.Shape(shape.getPoints());
  topShape.holes.push(makeCircleHole(0, 42, 4.6, 32));
  topShape.holes.push(makeCircleHole(0, -10, 4.6, 32));
  // Slight 0.02mm XY inset on front layer avoids identical outer vertical wall edges with bottomLayer
  const topLayer = extrudeShapeZ(topShape, 2.75, plateThickness - 2.75, 32);
  topLayer.scale(0.9995, 0.9995, 1);

  return geometryTools.combineGeometries([bottomLayer, topLayer]);
}

/**
 * Body 2: 5-Pointed Bethlehem Star Topper at the apex of the Christmas Tree (3D faceted star).
 */
function createStarTopper(centerX = 0, centerY = 66, outerR = 20, innerR = 8.8, baseThickness = 9.5) {
  const makeStarShape = (scale = 1) => {
    const s = new THREE.Shape();
    const pts = 5;
    for (let i = 0; i < pts * 2; i += 1) {
      const r = (i % 2 === 0 ? outerR : innerR) * scale;
      const angle = (Math.PI / 2) + (i * Math.PI) / pts;
      const x = centerX + Math.cos(angle) * r;
      const y = centerY + Math.sin(angle) * r;
      if (i === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    }
    s.closePath();
    return s;
  };

  const mainStar = extrudeShapeZ(makeStarShape(1.0), baseThickness, 0);
  const raisedFacet = extrudeShapeZ(makeStarShape(0.55), 3.0, baseThickness - 0.5);
  return geometryTools.combineGeometries([mainStar, raisedFacet]);
}

/**
 * Body 3: Heavy-Duty Candy-Cane J-Hook for Bath / Hand Towels
 * Extruded cleanly with structural wall gusset, smooth rounded tip, and towel-retaining finial.
 */
function createCandyCaneTowelHook(baseY = -48, zStart = 0) {
  const hookWidth = 20;
  const thickness = 10;
  const reachZ = 50; // 50mm total projection from wall (42.5mm past front of 7.5mm plate)
  const curveRadius = 16;
  const tipHeight = 22;

  const shape = new THREE.Shape();
  const u0 = zStart + 1.0; // embedded 6.5mm deep inside the 7.5mm backplate!
  const vBottom = -63.0; // slightly inside bottom of tree trunk so zero shared outer edges
  const vTopRoot = baseY + 11;

  const centerU = u0 + reachZ - curveRadius;
  const centerV = baseY + curveRadius - 2;

  shape.moveTo(u0, vTopRoot);
  shape.lineTo(7.5, vTopRoot);
  shape.lineTo(centerU, baseY + thickness - 2);

  const innerR = Math.max(curveRadius - thickness, 5);
  const arcSteps = 24;
  for (let i = 0; i <= arcSteps; i += 1) {
    const theta = -Math.PI / 2 + (i / arcSteps) * (Math.PI * 0.6);
    const u = centerU + Math.cos(theta) * innerR;
    const v = centerV + Math.sin(theta) * innerR;
    shape.lineTo(u, v);
  }

  const innerTipAngle = -Math.PI / 2 + Math.PI * 0.6;
  const dirU = Math.cos(innerTipAngle);
  const dirV = Math.sin(innerTipAngle);
  const tangU = -dirV;
  const tangV = dirU;

  const innerEndU = centerU + dirU * innerR + tangU * tipHeight;
  const innerEndV = centerV + dirV * innerR + tangV * tipHeight;
  const outerEndU = centerU + dirU * curveRadius + tangU * tipHeight;
  const outerEndV = centerV + dirV * curveRadius + tangV * tipHeight;

  shape.lineTo(innerEndU, innerEndV);

  // Smooth semicircular rounded candy-cane tip
  const capMidU = (innerEndU + outerEndU) / 2;
  const capMidV = (innerEndV + outerEndV) / 2;
  const capR = thickness / 2;
  const startCapAngle = Math.atan2(innerEndV - capMidV, innerEndU - capMidU);
  for (let i = 1; i <= 16; i += 1) {
    const a = startCapAngle - (i / 16) * Math.PI;
    shape.lineTo(capMidU + Math.cos(a) * capR, capMidV + Math.sin(a) * capR);
  }

  for (let i = arcSteps; i >= 0; i -= 1) {
    const theta = -Math.PI / 2 + (i / arcSteps) * (Math.PI * 0.6);
    const u = centerU + Math.cos(theta) * curveRadius;
    const v = centerV + Math.sin(theta) * curveRadius;
    shape.lineTo(u, v);
  }

  // Structural gusset sweep down to bottom of trunk
  shape.lineTo(14, -56);
  shape.lineTo(7.5, vBottom);
  shape.lineTo(u0, vBottom);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: hookWidth,
    bevelEnabled: false,
    curveSegments: 24,
    steps: 1,
  });

  // Remap local (X=Z, Y=Y, Z=X) -> world (X = localZ - hookWidth/2, Y = localY, Z = localX)
  // Note: determinant of [0,0,1; 0,1,0; 1,0,0] is -1 (reflection), which would invert winding!
  // Use [0,0,-1; 0,1,0; 1,0,0] (det = +1, pure +90° rotation around Y!) centered at X = +hookWidth/2:
  const rotY90 = new THREE.Matrix4().makeRotationY(Math.PI / 2);
  geom.applyMatrix4(rotY90);
  // After +90° around Y: worldX = localZ (0..hookWidth), worldY = localY, worldZ = -localX (-reachZ..0)
  // Instead, rotate -90° around Y: worldX = -localZ (-hookWidth..0), worldY = localY, worldZ = +localX (0..+reachZ)!
  const fix = new THREE.Matrix4().makeRotationY(-Math.PI); // total -90° around Y
  geom.applyMatrix4(fix);
  geom.translate(hookWidth / 2, 0, 0);

  return toNonIndexed(geom);
}

/**
 * Body 4 & 5: Side Auxiliary Hooks (Left & Right Pine-Branch Pegs for Washcloths / Hand Towels)
 */
function createSideAuxiliaryHooks(plateThickness = 7.5) {
  const makePeg = (xPos) => {
    const pegArm = primitiveTools.createCylinderGeometryFromBase(
      new THREE.Vector3(xPos, -34, plateThickness - 2),
      4.5,
      20,
      new THREE.Vector3(0, 0.28, 1).normalize(),
      28,
    );
    const stopperDisc = primitiveTools.createCylinderGeometryFromBase(
      new THREE.Vector3(xPos, -34 + 5.2, plateThickness + 16.5),
      6.2,
      3.2,
      new THREE.Vector3(0, 0.28, 1).normalize(),
      28,
    );
    return geometryTools.combineGeometries([pegArm, stopperDisc]);
  };

  return {
    leftPeg: makePeg(-32),
    rightPeg: makePeg(32),
  };
}

/**
 * Body 6: Festive Raised Garland & Bauble Ornaments across the Christmas Tree Tiers
 */
function createFestiveOrnaments(plateThickness = 7.5) {
  const parts = [];

  // Raised Christmas baubles (avoiding screw hole centers at (0,42) and (0,-10))
  const baubles = [
    [-22, -26, 5.2],
    [22, -26, 5.2],
    [0, -27, 5.8],
    [-16, 4, 4.6],
    [16, 4, 4.6],
    [-11, 28, 4.2],
    [11, 28, 4.2],
  ];

  for (const [bx, by, r] of baubles) {
    const base = primitiveTools.createCylinderGeometryFromBase(
      new THREE.Vector3(bx, by, plateThickness - 0.5),
      r,
      2.5,
      new THREE.Vector3(0, 0, 1),
      28,
    );
    const jewel = primitiveTools.createConeGeometryFromBase(
      new THREE.Vector3(bx, by, plateThickness + 1.5),
      r * 0.85,
      2.7,
      new THREE.Vector3(0, 0, 1),
      8, // octagonal faceted crystal ornament!
    );
    parts.push(base, jewel);
  }

  // Snow trim bars along the three pine branch hems
  const snowTrims = [
    { y: -42.2, width: 100, height: 3.4 },
    { y: -10.2, width: 26, xOffset: -29, height: 3.2 },
    { y: -10.2, width: 26, xOffset: 29, height: 3.2 },
    { y: 19.8, width: 62, height: 3.2 },
  ];

  for (const trim of snowTrims) {
    const bar = primitiveTools.createBoxGeometryFromBase(
      new THREE.Vector3(trim.xOffset ?? 0, trim.y, plateThickness - 0.5),
      new THREE.Vector3(trim.width, trim.height, 2.0),
    );
    parts.push(bar);
  }

  return geometryTools.combineGeometries(parts);
}

console.log('Building Manifold Christmas Bathroom Towel Holder (Suporte de Toalha Natalino)...');

const plateThickness = 7.5;
const treeBackplate = createChristmasTreeBackplate(plateThickness);
const starTopper = createStarTopper(0, 66, 20, 8.8, plateThickness + 2.5);
const candyCaneHook = createCandyCaneTowelHook(-48, 0);
const { leftPeg, rightPeg } = createSideAuxiliaryHooks(plateThickness);
const ornaments = createFestiveOrnaments(plateThickness);

const allBodies = geometryTools.combineGeometries([
  treeBackplate,
  starTopper,
  candyCaneHook,
  leftPeg,
  rightPeg,
  ornaments,
]);

const { geometry: finalMesh, report } = geometryTools.repairMeshGeometry(allBodies, {
  tolerance: 1e-4,
});

finalMesh.computeBoundingBox();
const bb = finalMesh.boundingBox;
const size = new THREE.Vector3();
bb.getSize(size);

const components = geometryTools.collectConnectedComponents(finalMesh);

const stlPath = path.join(rootDir, 'exports', 'suporte-toalha-natal.stl');
const objPath = path.join(rootDir, 'exports', 'suporte-toalha-natal.obj');
const projectPath = path.join(rootDir, 'projects', 'suporte-toalha-natal.forma3d.json');
const publicProjectPath = path.join(rootDir, 'public', 'default-project.forma3d.json');

saveStlFile(finalMesh, stlPath, { binary: true });
saveObjFile(finalMesh, objPath);

const cameraConfig = {
  position: [155, -175, 145],
  target: [0, 5, 18],
  up: [0, 0, 1],
};

const bodyNames = [
  'Placa Árvore de Natal (Base c/ Furos M4)',
  'Placa Árvore de Natal (Escareado Frontal)',
  'Estrela de Belém (Base)',
  'Estrela de Belém (Relevo)',
  'Gancho Principal Toalha (Bengala Doce)',
  'Gancho Lateral Esquerdo (Rosto/Lavabo)',
  'Ponteira Lateral Esquerda',
  'Gancho Lateral Direito (Rosto/Lavabo)',
  'Ponteira Lateral Direita',
  'Bola Natalina Esq. Inferior',
  'Cristal Bola Esq. Inferior',
  'Bola Natalina Dir. Inferior',
  'Cristal Bola Dir. Inferior',
  'Bola Natalina Central',
  'Cristal Bola Central',
  'Bola Natalina Esq. Média',
  'Cristal Bola Esq. Média',
  'Bola Natalina Dir. Média',
  'Cristal Bola Dir. Média',
  'Bola Natalina Esq. Superior',
  'Cristal Bola Esq. Superior',
  'Bola Natalina Dir. Superior',
  'Cristal Bola Dir. Superior',
  'Faixa de Neve Ramo Inferior',
  'Faixa de Neve Ramo Médio Esq.',
  'Faixa de Neve Ramo Médio Dir.',
  'Faixa de Neve Ramo Superior',
];

saveForma3DProject(finalMesh, projectPath, {
  name: 'suporte-toalha-natal',
  objectNames: bodyNames,
  camera: cameraConfig,
});

saveForma3DProject(finalMesh, publicProjectPath, {
  name: 'suporte-toalha-natal',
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
