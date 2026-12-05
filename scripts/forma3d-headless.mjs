import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { ADDITION, Brush, Evaluator, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';

import * as geometryTools from '../src/geometry.js';
import * as primitiveTools from '../src/primitives.js';
import * as holeDetection from '../src/hole-detection.js';
import * as measurement from '../src/measurement.js';
import * as snapping from '../src/snapping.js';

export {
  THREE,
  geometryTools,
  primitiveTools,
  holeDetection,
  measurement,
  snapping,
};

/**
 * Perform a CSG boolean operation ('subtract' | 'union' | 'intersect') between two geometries.
 */
export function booleanGeometry(baseGeometry, toolGeometry, mode = 'subtract') {
  const evaluator = new Evaluator();
  evaluator.useGroups = false;
  evaluator.attributes = ['position', 'normal'];
  const geomA = primitiveTools.normalizeGeometry(baseGeometry.clone());
  const geomB = primitiveTools.normalizeGeometry(toolGeometry.clone());
  const brushA = new Brush(geomA);
  brushA.updateMatrixWorld();
  const brushB = new Brush(geomB);
  brushB.updateMatrixWorld();

  const opMap = {
    subtract: SUBTRACTION,
    union: ADDITION,
    add: ADDITION,
    intersect: INTERSECTION,
  };
  const op = opMap[mode] ?? SUBTRACTION;
  const result = evaluator.evaluate(brushA, brushB, op);
  const out = result.geometry.index ? result.geometry.toNonIndexed() : result.geometry;
  return primitiveTools.normalizeGeometry(out);
}

/**
 * Load an STL file (binary or ASCII) from disk into a Three.js BufferGeometry.
 */
export function loadStlFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const loader = new STLLoader();
  const geometry = loader.parse(arrayBuffer);
  return primitiveTools.normalizeGeometry(geometry.index ? geometry.toNonIndexed() : geometry);
}

/**
 * Export a Three.js BufferGeometry to disk as a binary (default) or ASCII STL file.
 */
export function saveStlFile(geometry, filePath, { binary = true } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const mesh = new THREE.Mesh(geometry);
  mesh.updateMatrixWorld();
  const exporter = new STLExporter();
  const output = exporter.parse(mesh, { binary });
  if (binary) {
    const view = output instanceof DataView
      ? Buffer.from(output.buffer, output.byteOffset, output.byteLength)
      : Buffer.from(output);
    fs.writeFileSync(filePath, view);
  } else {
    fs.writeFileSync(filePath, String(output), 'utf8');
  }
  return filePath;
}

/**
 * Export a Three.js BufferGeometry to disk as an OBJ file.
 */
export function saveObjFile(geometry, filePath) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const mesh = new THREE.Mesh(geometry);
  mesh.updateMatrixWorld();
  const exporter = new OBJExporter();
  const objText = exporter.parse(mesh);
  fs.writeFileSync(filePath, objText, 'utf8');
  return filePath;
}

/**
 * Save a compact .forma3d.json project file compatible with Forma3D's web/desktop editor.
 */
export function saveForma3DProject(geometry, filePath, options = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry;
  const posAttr = nonIndexed.getAttribute('position');
  const positions = Array.from(posAttr.array, (v) => Number(v.toFixed(5)));
  const cleanForProject = new THREE.BufferGeometry();
  cleanForProject.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const baseName = options.name || path.basename(filePath, '.forma3d.json');

  const components = geometryTools.collectConnectedComponents(cleanForProject);
  const objects = components.map((comp, idx) => ({
    name: options.objectNames?.[idx] || `Body ${idx + 1}`,
    triangleCount: comp.triangles.length,
  }));

  const payload = {
    version: 1,
    name: baseName,
    units: 'mm',
    sourceStlName: options.sourceStlName || `${baseName}.stl`,
    currentFileName: `${baseName}.stl`,
    savedAt: new Date().toISOString(),
    camera: options.camera || {
      position: [120, -150, 110],
      target: [0, 0, 15],
      up: [0, 0, 1],
    },
    objects,
    guides: options.guides || [],
    geometry: {
      type: 'triangle-position-float32',
      positions,
    },
  };

  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

/**
 * Load a .forma3d.json project file into a Three.js BufferGeometry + metadata.
 */
export function loadForma3DProject(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.geometry?.positions)) {
    throw new Error(`Invalid Forma3D project file: ${filePath}`);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(raw.geometry.positions, 3));
  primitiveTools.normalizeGeometry(geometry);
  return { project: raw, geometry };
}
