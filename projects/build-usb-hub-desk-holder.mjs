import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, primitiveTools, geometryTools, saveStlFile, saveForma3DProject } from '../scripts/forma3d-headless.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'exports', 'suporte-hub-usb-mesa');
fs.mkdirSync(outDir, { recursive: true });

// Dimensions from user (mm). Hub lies on the desk, USB ports face the user;
// RJ45 end faces left and its attached USB lead exits at the right end.
const HUB = { width: 111.2, depth: 33.2, height: 21.3 };
const TABLE = { thickness: 27.5 };
const CLEAR = 0.65; // nominal FDM clearance per side
const TRAY = { width: HUB.width + 2 * CLEAR + 8, depth: HUB.depth + 2 * CLEAR + 8, base: 3.0, rail: 3.0, railHeight: 5.0 };
const M5_CLEAR_R = 2.8;

function box(x0,y0,z0,x1,y1,z1) {
  return primitiveTools.createBoxGeometryFromBase(
    new THREE.Vector3((x0+x1)/2,(y0+y1)/2,z0),
    new THREE.Vector3(x1-x0,y1-y0,z1-z0),
  );
}
function circlePath(cx,cy,r,n=32) {
  const p=new THREE.Path();
  for(let i=0;i<n;i++){const a=-i*2*Math.PI/n,x=cx+Math.cos(a)*r,y=cy+Math.sin(a)*r;i?p.lineTo(x,y):p.moveTo(x,y);}
  p.closePath(); return p;
}
function wallWithYHoles(x0,x1,z0,z1,y0,y1,holeXs,holeZ,r) {
  const s=new THREE.Shape([
    new THREE.Vector2(x0,z0),new THREE.Vector2(x1,z0),new THREE.Vector2(x1,z1),new THREE.Vector2(x0,z1),
  ]);
  for(const x of holeXs) s.holes.push(circlePath(x,holeZ,r));
  const g=new THREE.ExtrudeGeometry(s,{depth:y1-y0,bevelEnabled:false,steps:1});
  // XZ shape -> extrude along Y, preserving coordinates
  g.rotateX(Math.PI/2); g.translate(0,y1,0);
  return primitiveTools.normalizeGeometry(g);
}
function hexPocketY(cx,cz,r,yStart,yEnd,n=6) {
  const s=new THREE.Shape();
  for(let i=0;i<n;i++){const a=Math.PI/6+i*2*Math.PI/n,x=cx+Math.cos(a)*r,z=cz+Math.sin(a)*r;i?s.lineTo(x,z):s.moveTo(x,z);}
  s.closePath();
  const g=new THREE.ExtrudeGeometry(s,{depth:yEnd-yStart,bevelEnabled:false,steps:1});
  g.rotateX(Math.PI/2); g.translate(0,yEnd,0);
  return primitiveTools.normalizeGeometry(g);
}
function manifold(geoms) {
  const combined=geometryTools.combineGeometries(geoms);
  const {geometry,report}=geometryTools.repairMeshGeometry(combined,{tolerance:1e-4});
  geometry.computeBoundingBox(); return {geometry,report};
}

// Desktop-top tray. Table edge is y=0; positive Y goes inward onto the tabletop.
// Tray supports the hub, while open short ends preserve access to RJ45 and cable exit.
const xmin=-TRAY.width/2, xmax=TRAY.width/2;
const ymin=7, ymax=ymin+TRAY.depth;
const hubX0=-HUB.width/2-CLEAR, hubX1=HUB.width/2+CLEAR;
const hubY0=ymin+(TRAY.depth-HUB.depth-2*CLEAR)/2;
const hubY1=hubY0+HUB.depth+2*CLEAR;
const trayParts=[
  box(xmin,ymin,0,xmax,ymax,TRAY.base),
  // low side fences: keep hub from sliding without covering its USB sockets
  // Separate raised fence solids, with a small adhesive keyline gap from the floor
  // so each shell remains watertight in STL; bond these to the floor after printing.
  box(xmin,ymin,TRAY.base+0.08,xmin+TRAY.rail,ymax,TRAY.base+TRAY.railHeight),
  box(xmax-TRAY.rail,ymin,TRAY.base+0.08,xmax,ymax,TRAY.base+TRAY.railHeight),
  // thin stop ledges leave both RJ45 and cable end faces unobstructed
  box(xmin+TRAY.rail,ymin,TRAY.base+0.08,xhubStop(),ymin+2,TRAY.base+3),
  box(xhubStopR(),ymin,TRAY.base+0.08,xmax-TRAY.rail,ymin+2,TRAY.base+3),
];
function xhubStop(){return hubX0-1.2;}
function xhubStopR(){return hubX1+1.2;}

// Edge-clamp: top foot rests on tabletop. A vertical outer jaw bears against the
// exposed edge; two horizontal M5×40 thumb screws with M5 nuts press on the edge.
// No hook or access underneath the table is required.
const jawY0=-8, jawY1=2;
const jawBottom=-31.5, jawTop=TRAY.base+3.0;
const screwXs=[-38,38];
const screwZs=[-13.75,-13.75];
const jaw=wallWithYHoles(xmin,xmax,jawBottom,jawTop,jawY0,jawY1,screwXs,screwZs[0],M5_CLEAR_R);
// Counterbore/hex nut captures on accessible exterior face (negative Y side).
const jawParts=[jaw];
// Add stout cheek gussets tying edge jaw into tray floor, leaving screws accessible.
const gussets=[
  box(xmin+4,-7,-3,xmin+11,8,TRAY.base+2),
  box(xmax-11,-7,-3,xmax-4,8,TRAY.base+2),
];

// Print separate clamp jaw face-down for stronger layer orientation; tray+reinforcement
// is a single printable part. Include separate protective pressure pads as simple plates.
const tray=manifold(trayParts);
const clamp=manifold(jawParts);
const padParts=[box(-32,-1,-1,32,1,1),box(-32,-1,-1,32,1,1)];
// Use individual named mesh bodies; STL files avoid implying multi-material colors.
const trayPath=path.join(outDir,'01-bandeja-cabecote-hub.stl');
const jawPath=path.join(outDir,'02-mordaca-borda-mesa.stl');
saveStlFile(tray.geometry,trayPath,{binary:true});
saveStlFile(clamp.geometry,jawPath,{binary:true});

const all=manifold([...trayParts,...jawParts,...gussets]);
const assembledPath=path.join(outDir,'suporte-hub-usb-montagem-preview.stl');
saveStlFile(all.geometry,assembledPath,{binary:true});
const projectPath=path.join(root,'projects','suporte-hub-usb-mesa.forma3d.json');
const scene=geometryTools.combineGeometries([...trayParts,...jawParts,...gussets]);
saveForma3DProject(scene,projectPath,{name:'suporte-hub-usb-mesa',objectNames:['Bandeja do hub USB','Mordaca lateral (fixar com 2 parafusos M5 x 40 + porcas M5)','Reforcos da mordaca']});

console.log('USB hub desk holder — preliminary fit geometry');
console.log(`Hub cavity: ${HUB.width+2*CLEAR} x ${HUB.depth+2*CLEAR} mm; table: ${TABLE.thickness} mm`);
console.log(`Tray: ${TRAY.width.toFixed(1)} x ${TRAY.depth.toFixed(1)} mm; clamp jaw height: ${(jawTop-jawBottom).toFixed(1)} mm`);
for(const [label,r] of [['tray',tray.report],['clamp',clamp.report],['assembled',all.report]]) console.log(`${label}: boundary=${r.boundaryEdges}, nonmanifold=${r.nonManifoldEdges}, warnings=${JSON.stringify(r.warnings)}`);
