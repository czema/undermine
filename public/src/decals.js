// Geometric decals: small models on walls (pipes, ladders, panels), only for
// looks: nothing collides with them. A wall gets one from a marker: an overlay
// whose texture in gamedata.json has
//   "decal": { "file": "models/pipe.gltf", "scale": 1 }
// is drawn as that model instead (data.js), as many times as the image repeats
// on the wall (evenly, in whole ones), turned as the overlay is (its UVs). The model: +y is the overlay image's up, +z out of the
// wall, its origin on the wall, in the level's units (times scale; a wall is
// usually 20 across). On a deformed wall (noise.js) it lies loosely, along its
// length (y): straight for about SECTION, then bent a little, so long parts need
// cuts along them to bend at (every 1/12 will do), and legs that go some way
// into the wall, for where it's hollow.
// With "fit": true (pipes, cables) it runs from the middle of one edge of the
// wall to the middle of the opposite one, whichever way is nearest the image's
// up, as many times as it's long, stretched to reach: so it meets the one on
// the next wall, however crooked the walls. Its origin is then halfway along.
// Its colours' alpha (baseColorFactor's, times its texture's) is how matte they
// are, as a wall's normal map's is: 1 matte, less is shinier in the headlight.
import * as THREE from 'three';
import { loadGltf } from './gltf.js';
import { faceNormal, centroid } from './levelutil.js';
import { mix, across } from './noise.js';
import { levelMaterial, bakedLight } from './world.js';

const SECTION = 7;
const SHINE = 0.3; // the headlight's highlight on the shiniest (walls': 0.125)

// The meshes of all of `level`'s decals: one for each part of each model.
export async function buildDecals(level) {
	const group = new THREE.Group(), kinds = new Map(); // decal -> its walls
	for (const w of level.walls) if (w.decal) kinds.set(w.decal, [...kinds.get(w.decal) ?? [], w]);
	await Promise.all([...kinds].map(async ([decal, walls]) => {
		try {
			const model = await loadGltf(decal.file);
			model.scale.setScalar(decal.scale ?? 1);
			model.updateMatrixWorld(true);
			const { min, max } = new THREE.Box3().setFromObject(model);
			model.traverse(o => { if (o.isMesh) group.add(onWalls(o, walls, min.y, max.y - min.y, decal.fit)); });
		} catch (err) { console.warn(`decal ${decal.file}: ${err.message}`); }
	}));
	return group;
}

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _p = new THREE.Vector3();
const clamp = x => Math.min(1, Math.max(0, x));

// One mesh of `part` (a model's) on each of `walls`, the model going from `foot` up, `length` long; `fit`: it's to fit them.
function onWalls(part, walls, foot, length, fit) {
	const { position, normal, uv } = part.geometry.attributes, count = position.count;
	const index = part.geometry.index?.array ?? Array.from({ length: count }, (_, i) => i);
	const pos = [], nrm = [], uvs = [], col = [], seg = [], lm = [], idx = [], place = new THREE.Matrix4(), turn = new THREE.Matrix3();
	for (const w of walls) {
		const c = w.corners, mid = _p.fromArray(centroid(c)).clone();
		_z.fromArray(faceNormal(c));
		let { right, down, across: nx, along: ny } = image(w), stretch = 1;
		// Across the wall (0 to 1, as noise.js's u and v), for the wall's height and
		// light at a point: first U and V, from the middle of one edge to the opposite one's.
		const [a, b, d, e] = c.map(p => new THREE.Vector3().fromArray(p));
		const U = b.clone().add(d).sub(a).sub(e).multiplyScalar(0.5), V = d.clone().add(e).sub(a).sub(b).multiplyScalar(0.5);
		if (fit) {
			const [along, over] = Math.abs(V.dot(down)) / V.length() > Math.abs(U.dot(down)) / U.length() ? [V, U] : [U, V];
			down = along.clone().multiplyScalar(along.dot(down) < 0 ? -1 : 1);
			right = over.clone().multiplyScalar(over.dot(right) < 0 ? -1 : 1);
		}
		for (const v of [right, down]) v.addScaledVector(_z, -v.dot(_z)); // (flat: how far out is by the point)
		if (fit) {
			ny = Math.max(1, Math.round(down.length() / length));
			stretch = down.length() / ny / length;
		}
		_y.copy(down).negate().normalize();
		place.makeBasis(_x.crossVectors(_y, _z), _y.multiplyScalar(stretch), _z);
		turn.getNormalMatrix(new THREE.Matrix4().multiplyMatrices(place, part.matrixWorld));
		const uu = U.lengthSq(), vv = V.lengthSq(), uv2 = U.dot(V), area = uu * vv - uv2 * uv2, U0 = U.clone();
		U.multiplyScalar(vv / area).addScaledVector(V, -uv2 / area);
		V.multiplyScalar(uu / area).addScaledVector(U0, -uv2 / area);
		const quads = w.patch ?? [w], n = Math.sqrt(quads.length), at = new THREE.Vector3();
		const uvAt = p => { at.subVectors(p, mid); return [clamp(0.5 + at.dot(U)), clamp(0.5 + at.dot(V))]; };
		const height = p => {
			const [u, v] = uvAt(p), gu = Math.min(n - 1, Math.floor(u * n)), gv = Math.min(n - 1, Math.floor(v * n));
			return at.fromArray(across(quads[gv * n + gu].corners, u * n - gu, v * n - gv)).sub(mid).dot(_z);
		};
		const sections = Math.max(1, Math.round(length * stretch / SECTION));
		for (let k = 0; k < nx * ny; k++) {
			const base = pos.length / 3, spot = mid.clone().addScaledVector(right, (k % nx + 0.5) / nx - 0.5).addScaledVector(down, (Math.floor(k / nx) + 0.5) / ny - 0.5);
			const heights = Array.from({ length: sections + 1 }, (_, j) => height(_p.copy(spot).addScaledVector(_y, foot + length * j / sections))); // (along its middle)
			for (let i = 0; i < count; i++) {
				_p.fromBufferAttribute(position, i).applyMatrix4(part.matrixWorld);
				const t = clamp((_p.y - foot) / (length || 1)) * sections, j = Math.min(sections - 1, Math.floor(t));
				_p.applyMatrix4(place).add(spot).addScaledVector(_z, heights[j] + (heights[j + 1] - heights[j]) * (t - j));
				const [u, v] = uvAt(_p);
				pos.push(_p.x, _p.y, _p.z);
				nrm.push(..._p.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize());
				uvs.push(uv?.getX(i) ?? 0, uv?.getY(i) ?? 0);
				col.push(...bakedLight(w.light ? mix(...w.light, u, v) : 0));
				seg.push(w.segment);
				lm.push(w.lm ? w.lm[0] + w.lm[2] * u : 0, w.lm ? w.lm[1] + w.lm[3] * v : 0);
			}
			for (const i of index) idx.push(base + i);
		}
	}
	const geo = new THREE.BufferGeometry(), set = (name, list, n) => geo.setAttribute(name, new THREE.Float32BufferAttribute(list, n));
	set('position', pos, 3); set('normal', nrm, 3); set('uv', uvs, 2); set('ovlUv', uvs, 2); set('color', col, 3); set('seg', seg, 1); set('lm', lm, 2);
	geo.setAttribute('face', geo.attributes.normal); // (its faces are lit by where they look, not where the wall does)
	geo.setIndex(idx);
	geo.computeBoundingSphere();
	const from = part.material, m = levelMaterial(from.map ?? white(), null, { glow: walls[0].overlayGlow, holes: from.alphaTest > 0 });
	m.color.copy(from.color);
	m.opacity = from.userData.alpha ?? 1; // (not see-through: SHINY)
	m.defines = { ...m.defines, SHINY: SHINE.toFixed(3) };
	m.side = from.side;
	const mesh = new THREE.Mesh(geo, m);
	mesh.matrixAutoUpdate = false;
	return mesh;
}

// How wall `w`'s overlay image lies on it: right and down, the way those go,
// as long as the wall is; and how many times it repeats across and along them.
function image(w) {
	const uv = w.ovlUvs ?? w.uvs, [a, b, c] = uv, [p, q, r] = w.corners.map(x => new THREE.Vector3().fromArray(x));
	const u1 = b[0] - a[0], v1 = b[1] - a[1], u2 = c[0] - a[0], v2 = c[1] - a[1], det = u1 * v2 - u2 * v1;
	q.sub(p); r.sub(p);
	if (Math.abs(det) < 1e-9) return { right: new THREE.Vector3(), down: r.sub(q), across: 1, along: 1 }; // (squashed flat: no telling)
	const [wide, high] = [0, 1].map(i => Math.max(...uv.map(t => t[i])) - Math.min(...uv.map(t => t[i])));
	return {
		right: q.clone().multiplyScalar(v2).addScaledVector(r, -v1).multiplyScalar(wide / det),
		down: r.clone().multiplyScalar(u1).addScaledVector(q, -u2).multiplyScalar(high / det),
		across: Math.max(1, Math.round(wide)), along: Math.max(1, Math.round(high)),
	};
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
