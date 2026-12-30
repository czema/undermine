// Geometric decals: small models on walls (pipes, ladders, panels), only for
// looks: nothing collides with them. A wall gets one from a marker: an overlay
// whose texture in gamedata.json has
//   "decal": { "file": "models/pipe.gltf", "scale": 1 }
// is drawn as that model instead (data.js), at the middle of the wall, turned
// as the overlay is. The model: +y is the overlay image's up, +z out of the
// wall, its origin on the wall, in the level's units (times scale; a wall is
// usually 20 across). It follows a deformed wall (noise.js) point by point, so
// long parts need a few cuts along them to bend at.
import * as THREE from 'three';
import { loadGltf } from './gltf.js';
import { faceNormal, centroid } from './levelutil.js';
import { mix, across } from './noise.js';
import { levelMaterial, rotateOverlayUv, bakedLight } from './world.js';

// The meshes of all of `level`'s decals: one for each part of each model.
export async function buildDecals(level) {
	const group = new THREE.Group(), kinds = new Map(); // decal -> its walls
	for (const w of level.walls) if (w.decal) kinds.set(w.decal, [...kinds.get(w.decal) ?? [], w]);
	await Promise.all([...kinds].map(async ([decal, walls]) => {
		try {
			const model = await loadGltf(decal.file);
			model.scale.setScalar(decal.scale ?? 1);
			model.updateMatrixWorld(true);
			model.traverse(o => { if (o.isMesh) group.add(onWalls(o, walls)); });
		} catch (err) { console.warn(`decal ${decal.file}: ${err.message}`); }
	}));
	return group;
}

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _p = new THREE.Vector3();
const clamp = x => Math.min(1, Math.max(0, x));

// One mesh of `part` (a model's) on each of `walls`.
function onWalls(part, walls) {
	const { position, normal, uv } = part.geometry.attributes, count = position.count;
	const index = part.geometry.index?.array ?? Array.from({ length: count }, (_, i) => i);
	const pos = [], nrm = [], uvs = [], col = [], idx = [], place = new THREE.Matrix4(), turn = new THREE.Matrix3();
	for (const w of walls) {
		const c = w.corners, mid = _p.fromArray(centroid(c)).clone(), base = pos.length / 3;
		_z.fromArray(faceNormal(c));
		imageUp(w, _y).addScaledVector(_z, -_y.dot(_z)).normalize();
		place.makeBasis(_x.crossVectors(_y, _z), _y, _z).setPosition(mid).multiply(part.matrixWorld);
		turn.getNormalMatrix(place);
		// Across the wall (0 to 1, as noise.js's u and v), for a point's height and light.
		const [a, b, d, e] = c.map(p => new THREE.Vector3().fromArray(p));
		const U = b.clone().add(d).sub(a).sub(e).multiplyScalar(0.5), V = d.clone().add(e).sub(a).sub(b).multiplyScalar(0.5);
		U.divideScalar(U.lengthSq()); V.divideScalar(V.lengthSq());
		const quads = w.patch ?? [w], n = Math.sqrt(quads.length), out = _z.clone(), at = new THREE.Vector3();
		for (let i = 0; i < count; i++) {
			_p.fromBufferAttribute(position, i).applyMatrix4(place);
			at.subVectors(_p, mid);
			const u = clamp(0.5 + at.dot(U)), v = clamp(0.5 + at.dot(V));
			const gu = Math.min(n - 1, Math.floor(u * n)), gv = Math.min(n - 1, Math.floor(v * n));
			at.fromArray(across(quads[gv * n + gu].corners, u * n - gu, v * n - gv)).sub(mid);
			_p.addScaledVector(out, at.dot(out)); // (as far out as the wall is there)
			pos.push(_p.x, _p.y, _p.z);
			nrm.push(..._p.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize());
			uvs.push(uv?.getX(i) ?? 0, uv?.getY(i) ?? 0);
			col.push(...bakedLight(w.light ? mix(...w.light, u, v) : 0));
		}
		for (const i of index) idx.push(base + i);
	}
	const geo = new THREE.BufferGeometry(), set = (name, list, n) => geo.setAttribute(name, new THREE.Float32BufferAttribute(list, n));
	set('position', pos, 3); set('normal', nrm, 3); set('uv', uvs, 2); set('ovlUv', uvs, 2); set('color', col, 3);
	geo.setAttribute('face', geo.attributes.normal); // (its faces are lit by where they look, not where the wall does)
	geo.setIndex(idx);
	geo.computeBoundingSphere();
	const from = part.material, m = levelMaterial(from.map ?? white(), null, { glow: walls[0].overlayGlow, holes: from.alphaTest > 0 });
	m.color.copy(from.color);
	m.side = from.side;
	const mesh = new THREE.Mesh(geo, m);
	mesh.matrixAutoUpdate = false;
	return mesh;
}

// Which way the top of wall `w`'s overlay image points, into `up`.
function imageUp(w, up) {
	const [a, b, c] = w.uvs.map(t => rotateOverlayUv(t, w.overlayRot)), [p, q, r] = w.corners;
	const u1 = b[0] - a[0], v1 = b[1] - a[1], u2 = c[0] - a[0], v2 = c[1] - a[1], det = u1 * v2 - u2 * v1;
	// (V runs down the image. A wall whose texture is squashed flat has no up: along an edge.)
	return up.fromArray(p.map((x, i) => Math.abs(det) < 1e-9 ? r[i] - q[i] : (u2 * (q[i] - x) - u1 * (r[i] - x)) / det));
}

// For parts with a plain colour and no texture.
let blank;
function white() {
	if (!blank) {
		blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
		blank.needsUpdate = true;
	}
	return blank;
}
