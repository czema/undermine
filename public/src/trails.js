// Missiles' trails: a hot streak, and the smoke it leaves. For the lights
// (effects.js) that have `trail`: how far behind their position it starts.
// All streaks are one mesh and all smoke another, built anew each frame.
import * as THREE from 'three';

const STREAK_LIFE = 0.45, STREAK_WIDTH = 0.28; // seconds; units, from its middle
const STREAK_STEP = 1.5; // units between its points, and
const SMOKE_STEP = 2.5; // between puffs
const SMOKE_LIFE = 1.8, SMOKE_SIZE = [0.6, 3.2], SMOKE_DRIFT = 1.2; // seconds; from, to (units, half its width); units/s
const SMOKE_ALPHA = 0.5;
const NEAR = [4, 25]; // units from the camera: none of either, all of it (so they don't blind the pilot)
const SMOKE_NEAR = [10, 35]; // the smoke's, further out: a puff by the camera covers the view, and costs it (3 ms for a barrage's)
const HOT = new THREE.Color(0xffd0a0), COOL = new THREE.Color(0xff5a18); // the streak's, along it
const LIT = new THREE.Color(0xd08850), GREY = new THREE.Color(0x7c828e); // the smoke's: by the missile, then
const MAX_STREAK = 1000, MAX_SMOKE = 600; // points, puffs
const ACROSS = [[-1, 0], [-0.3, 1], [0.3, 1], [1, 0]]; // the streak's: [to the side, brightness]

export class Trails {
	constructor(scene) {
		this.streaks = []; // { light, points: [{ p, age }] }, the last where it's burning
		this.smoke = []; // { p, vel, age, turn }
		this.streak = batch(scene, MAX_STREAK * 4, 4, { blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide }, 1);
		this.puffs = batch(scene, MAX_SMOKE * 4, 4, { map: smokeTexture() }, -1);
	}

	// Each frame the game runs. `lights`: those that follow something.
	update(dt, lights, camera) {
		for (const s of this.streaks) for (const q of s.points) q.age += dt;
		for (const s of this.smoke) { s.age += dt; s.p.addScaledVector(s.vel, dt); }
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
				this.smoke.push({ p: s.puff.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(SMOKE_DRIFT), age: 0, turn: Math.random() * 7 });
			}
		}
		for (const s of this.streaks) s.points = s.points.filter(q => q.age < STREAK_LIFE);
		this.streaks = this.streaks.filter(s => s.points.length);
		this.smoke = this.smoke.filter(s => s.age < SMOKE_LIFE).slice(-MAX_SMOKE);
		this._drawStreaks(camera.position);
		this._drawSmoke(camera);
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

	_drawSmoke(camera) {
		const b = this.puffs, right = new THREE.Vector3(), up = new THREE.Vector3(), c = new THREE.Color();
		right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);
		b.start();
		for (const { p, age, turn } of this.smoke) {
			const k = age / SMOKE_LIFE, r = THREE.MathUtils.lerp(...SMOKE_SIZE, Math.sqrt(k)) * Math.SQRT2;
			const a = SMOKE_ALPHA * Math.min(1, k * 12) * (1 - k) * THREE.MathUtils.smoothstep(p.distanceTo(camera.position), ...SMOKE_NEAR);
			if (a < 0.02) continue;
			c.lerpColors(LIT, GREY, Math.min(1, k * 4));
			b.quad(b.n, b.n + 1, b.n + 2, b.n + 3);
			for (let i = 0; i < 4; i++) {
				const q = turn + k * 0.6 + i * Math.PI / 2, x = Math.cos(q) * r, y = Math.sin(q) * r;
				b.point(p.x + right.x * x + up.x * y, p.y + right.y * x + up.y * y, p.z + right.z * x + up.z * y, c.r, c.g, c.b, a);
			}
		}
		b.end();
	}

	clear() {
		this.streaks = [];
		this.smoke = [];
		for (const b of [this.streak, this.puffs]) { b.start(); b.end(); }
	}
}

// A mesh of up to `max` points, filled in between start() and end(). Its
// texture (map) is a whole one to every four points.
function batch(scene, max, colours, material, order) {
	const geo = new THREE.BufferGeometry(), attr = (name, size) => {
		const a = new THREE.BufferAttribute(new Float32Array(max * size), size).setUsage(THREE.DynamicDrawUsage);
		geo.setAttribute(name, a);
		return a;
	};
	const pos = attr('position', 3), col = attr('color', colours);
	if (material.map) geo.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from({ length: max * 2 }, (_, i) => [0, 0, 1, 0, 1, 1, 0, 1][i % 8]), 2));
	const idx = new THREE.BufferAttribute(new Uint16Array(max * 6), 1).setUsage(THREE.DynamicDrawUsage);
	geo.setIndex(idx);
	geo.setDrawRange(0, 0);
	const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, ...material }));
	mesh.frustumCulled = false;
	mesh.renderOrder = order;
	scene.add(mesh);
	let k = 0;
	return {
		n: 0, // points so far
		start() { this.n = k = 0; },
		point(x, y, z, ...c) { pos.setXYZ(this.n, x, y, z); col.array.set(c, this.n++ * colours); },
		quad(a, b, c, d) { idx.array.set([a, b, c, a, c, d], k); k += 6; },
		end() {
			geo.setDrawRange(0, k);
			for (const [a, n] of [[pos, this.n * 3], [col, this.n * colours], [idx, k]]) { a.clearUpdateRanges(); a.addUpdateRange(0, n); if (n) a.needsUpdate = true; }
		},
	};
}

// A soft, lumpy puff: white, its shape in its alpha.
function smokeTexture() {
	const c = document.createElement('canvas'), g = c.getContext('2d');
	c.width = c.height = 64;
	for (let i = 0; i < 16; i++) {
		const q = i * 2.4, d = 14 * Math.sqrt(i / 16), x = 32 + Math.cos(q) * d, y = 32 + Math.sin(q) * d, r = 10 + (i * 7) % 8;
		const grad = g.createRadialGradient(x, y, 0, x, y, r);
		grad.addColorStop(0, 'rgba(255,255,255,0.4)');
		grad.addColorStop(1, 'rgba(255,255,255,0)');
		g.fillStyle = grad;
		g.fillRect(0, 0, 64, 64);
	}
	return new THREE.CanvasTexture(c);
}
