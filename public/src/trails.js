// Missiles' trails: a hot streak, and the smoke it leaves (particles.js). For
// the lights (effects.js) that have `trail`: how far behind their position it
// starts. All streaks are one mesh, built anew each frame.
import * as THREE from 'three';

const STREAK_LIFE = 0.45, STREAK_WIDTH = 0.28; // seconds; units, from its middle
const STREAK_STEP = 1.5; // units between its points, and
const SMOKE_STEP = 2.5; // between puffs
const NEAR = [4, 25]; // units from the camera: no streak, all of it (so it doesn't blind the pilot)
const HOT = new THREE.Color(0xffd0a0), COOL = new THREE.Color(0xff5a18); // the streak's, along it
const MAX_STREAK = 1000; // points
const ACROSS = [[-1, 0], [-0.3, 1], [0.3, 1], [1, 0]]; // the streak's: [to the side, brightness]

export class Trails {
	constructor(scene, particles) {
		this.particles = particles;
		this.streaks = []; // { light, points: [{ p, age }], puff }, the last point where it's burning; puff: where its last one is
		this.streak = batch(scene, MAX_STREAK * 4);
	}

	// Each frame the game runs. `lights`: those that follow something.
	update(dt, lights, camera) {
		for (const s of this.streaks) for (const q of s.points) q.age += dt;
		for (const l of lights) {
			if (!l.trail || !l.follow.visible) continue;
			const p = new THREE.Vector3(0, 0, -l.trail).applyQuaternion(l.follow.quaternion).add(l.follow.position);
			let s = this.streaks.find(s => s.light === l);
			if (!s) this.streaks.push(s = { light: l, points: [{ p, age: 0 }], puff: p });
			// Its last point goes along with the missile until it's a step from the one before.
			const n = s.points.length;
			if (n > 1 && s.points[n - 2].p.distanceTo(p) < STREAK_STEP) s.points[n - 1] = { p, age: 0 };
			else s.points.push({ p, age: 0 });
			for (let d = s.puff.distanceTo(p); d >= SMOKE_STEP; d -= SMOKE_STEP) {
				s.puff = s.puff.clone().lerp(p, SMOKE_STEP / d);
				this.particles.trail(s.puff);
			}
		}
		for (const s of this.streaks) s.points = s.points.filter(q => q.age < STREAK_LIFE);
		this.streaks = this.streaks.filter(s => s.points.length);
		this._drawStreaks(camera.position);
	}

	_drawStreaks(eye) {
		const b = this.streak, along = new THREE.Vector3(), out = new THREE.Vector3(), c = new THREE.Color();
		b.start();
		for (const { points } of this.streaks) {
			if (points.length < 2 || b.n + points.length * 4 > MAX_STREAK * 4) continue;
			points.forEach(({ p, age }, i) => {
				const k = age / STREAK_LIFE;
				along.subVectors(points[Math.min(i + 1, points.length - 1)].p, points[Math.max(i - 1, 0)].p);
				out.subVectors(eye, p).cross(along).normalize().multiplyScalar(STREAK_WIDTH * (1 - 0.6 * k));
				const dim = (1 - k) ** 2 * THREE.MathUtils.smoothstep(p.distanceTo(eye), ...NEAR);
				c.lerpColors(HOT, COOL, Math.min(1, k * 1.5));
				if (i) for (let j = 0; j < 3; j++) b.quad(b.n - 4 + j, b.n - 3 + j, b.n + 1 + j, b.n + j);
				for (const [x, bright] of ACROSS) b.point(p.x + out.x * x, p.y + out.y * x, p.z + out.z * x, c.r, c.g, c.b, bright * dim);
			});
		}
		b.end();
	}

	clear() {
		this.streaks = [];
		this.streak.start(); this.streak.end();
	}
}

// A mesh of up to `max` points, filled in between start() and end().
function batch(scene, max) {
	const geo = new THREE.BufferGeometry(), attr = (name, size) => {
		const a = new THREE.BufferAttribute(new Float32Array(max * size), size).setUsage(THREE.DynamicDrawUsage);
		geo.setAttribute(name, a);
		return a;
	};
	const pos = attr('position', 3), col = attr('color', 4);
	const idx = new THREE.BufferAttribute(new Uint16Array(max * 6), 1).setUsage(THREE.DynamicDrawUsage);
	geo.setIndex(idx);
	geo.setDrawRange(0, 0);
	const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
		vertexColors: true, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
		side: THREE.DoubleSide, forceSinglePass: true, // (or three.js sets it up and draws it twice, every frame)
	}));
	mesh.frustumCulled = false;
	mesh.renderOrder = 1;
	scene.add(mesh);
	let k = 0;
	return {
		n: 0, // points so far
		start() { this.n = k = 0; },
		point(x, y, z, ...c) { pos.setXYZ(this.n, x, y, z); col.array.set(c, this.n++ * 4); },
		quad(a, b, c, d) { idx.array.set([a, b, c, a, c, d], k); k += 6; },
		end() {
			geo.setDrawRange(0, k);
			for (const [a, n] of [[pos, this.n * 3], [col, this.n * 4], [idx, k]]) { a.clearUpdateRanges(); a.addUpdateRange(0, n); if (n) a.needsUpdate = true; }
		},
	};
}
