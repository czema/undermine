// Dynamic lighting of the level, per pixel, without three.js lights: the
// light of explosions, shots and flares (effects.js) and of robots and
// powerups (main.js), on the walls and doors.
//
// The lights are handed to the walls' and doors' shaders each frame as
// uniforms (up to MAX_LIGHTS). The falloff is
// three.js's point lights', from a soft core (SOFT), and, as the original,
// by distance only, not angle. Faces with the light more than BEHIND behind
// them take none. Only bumps (a normal map's, or a deformed wall's:
// noise.js) go by angle, against the flat face's: brighter leaning
// toward the light, darker leaning away. The sum rolls off toward CEILING,
// keeping its colour; what's too bright for the screen, bloom.js eases in.
// Models (robots, the reactor) take one value for the whole model, the light
// where they are (lightAt; enemies.js), as the original did.
import * as THREE from 'three';

// The most lights drawn at once: each costs every pixel of wall (0.27 ms at
// 1080p on integrated graphics). The brightest, as seen from the camera; the
// others' light goes to the nearest of those (fewest()).
const MAX_LIGHTS = 14;
const GIVE = 40; // units: one gives less the further off, and from here on none
// Lights closer together than this (units), with the same decay, are drawn
// as one: a quad laser's four bolts, or their four hits, cost one light.
const MERGE = 6;
// Distance is measured as sqrt(d² + SOFT²).
const SOFT = 4;
// A light this far behind a face's plane (units) still lights it: shots and
// flares sit on the wall they hit.
const BEHIND = 0.5;
// How much bumps show in these lights (1: fully). As a light
// flies past, each bump's bright side changes over; much more than this and
// the texture seems to be dragged along.
const BUMP = 0.4;
// The most dynamic light a surface takes, as a share of its own colour
// (1: as bright again as the texture itself), approached smoothly: light
// well under it is as it was. Models' is lower: they're lit all over by one
// value, and would go flat.
const CEILING = 5, MODEL_CEILING = 0.95;

// Shared by every patched material: the lights' position (in view space,
// as the shader works) and 1 / reach², colour (times power) and decay (1 or
// 2), and how many are in use.
const uniforms = {
	dynCount: { value: 0 },
	dynPos: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) },
	dynCol: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) },
};

// For the walls' and doors' Lambert materials, in onBeforeCompile: adds the
// dynamic lights as direct light, worked out per pixel from the shader's
// own view-space position and (unit) normals: the face's, and the bumps'.
export function dynamicLights(shader) {
	Object.assign(shader.uniforms, uniforms);
	shader.fragmentShader = shader.fragmentShader
		.replace('#include <lights_pars_begin>', `#include <lights_pars_begin>
uniform int dynCount;
uniform vec4 dynPos[${MAX_LIGHTS}];
uniform vec4 dynCol[${MAX_LIGHTS}];
varying vec3 vFace; // (the flat face's normal: world.js)
vec3 dynamicLight(vec3 p, vec3 n, vec3 bump) {
	vec3 sum = vec3(0.0);
	for (int i = 0; i < dynCount; i++) {
		// No square roots or pow: t² = d² / reach², and the falloff
		// 1 / (d² + SOFT²)^(decay / 2) for decay 2 or 1.
		vec3 L = dynPos[i].xyz - p;
		float d2 = dot(L, L), t2 = d2 * dynPos[i].w;
		if (t2 >= 1.0 || dot(L, n) < -${BEHIND.toFixed(2)}) continue;
		float w = 1.0 - t2 * t2, s2 = d2 + ${(SOFT * SOFT).toFixed(1)};
		vec3 light = dynCol[i].rgb * (w * w * (dynCol[i].w > 1.5 ? 1.0 / s2 : inversesqrt(s2)));
		light *= max(0.0, 1.0 + ${BUMP.toFixed(2)} * dot(L, bump - n) * inversesqrt(max(d2, 1e-4)));
		sum += light;
	}
	// The roll-off (as compress()), on its brightness: in units of the
	// surface's own colour (BRDF_Lambert divides by pi).
	float x = max(max(sum.r, sum.g), sum.b) / PI;
	if (x > 1e-4) sum *= ${CEILING.toFixed(3)} * (1.0 - exp(-x / ${CEILING.toFixed(3)})) / x;
	return sum;
}`)
		.replace('#include <lights_fragment_begin>', '#include <lights_fragment_begin>\nreflectedLight.directDiffuse += dynamicLight( geometryPosition, normalize( vFace ) * faceDirection, geometryNormal ) * BRDF_Lambert( material.diffuseColor );');
	if (!shader.fragmentShader.includes('+= dynamicLight(')) console.warn('dynlight: shader not patched (three.js changed?)');
}

export class DynamicLighting {
	constructor() {
		this.src = []; // this frame's lights: { from (the position given), x, y, z, r, g, b, range, decay }
		this._c = new THREE.Color();
		this._view = new THREE.Frustum();
		this._m = new THREE.Matrix4();
		this._sphere = new THREE.Sphere();
		this._eye = new THREE.Vector3();
		this._p = new THREE.Vector3();
	}

	// Each frame, before drawing. `lights`: { position, color (THREE.Color),
	// intensity, distance, decay } (effects.js); `objects`: robots and
	// powerups giving off light, { position, power, color, visible } (main.js),
	// each reaching `objectRange`; only visible ones (in segments open to the
	// ship's) count. Only lights whose reach comes into `camera`'s view are
	// drawn (all of them still light the robots: lightAt).
	update(lights, objects, objectRange, camera) {
		const src = this.src;
		src.length = 0;
		for (const l of lights) if (l.intensity > 0) src.push(this._src(l.position, l.color, l.intensity, l.distance, l.decay));
		for (const o of objects) if (o.visible) src.push(this._src(o.position, this._c.set(o.color), o.power, objectRange, 2));
		camera.updateMatrixWorld();
		this._view.setFromProjectionMatrix(this._m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
		const eye = this._eye.setFromMatrixPosition(camera.matrixWorld), sphere = this._sphere;
		let use = merged(src).filter(L => this._view.intersectsSphere(sphere.set(sphere.center.set(L.x, L.y, L.z), L.range)));
		if (use.length > MAX_LIGHTS) use = fewest(use, eye);
		use.forEach((L, i) => {
			const p = this._p.set(L.x, L.y, L.z).applyMatrix4(camera.matrixWorldInverse); // (into view space)
			uniforms.dynPos.value[i].set(p.x, p.y, p.z, 1 / (L.range * L.range));
			uniforms.dynCol.value[i].set(L.r, L.g, L.b, L.decay);
		});
		uniforms.dynCount.value = this.drawn = use.length; // (drawn: for checking)
	}

	// The light at `p` (this frame's lights), into `out` (a THREE.Color), as
	// a surface facing it would take it in: for lighting a model as a whole.
	// Not its own light: one given with this same position object. Rolled
	// off as the walls' light is, toward MODEL_CEILING.
	lightAt(p, out) {
		out.setRGB(0, 0, 0);
		for (const L of this.src) {
			if (L.from === p) continue;
			const d = Math.hypot(L.x - p.x, L.y - p.y, L.z - p.z);
			if (d >= L.range) continue;
			const k = falloff(d, L.range, L.decay) / Math.PI;
			out.r += L.r * k; out.g += L.g * k; out.b += L.b * k;
		}
		return compress(out);
	}

	_src(p, color, power, range, decay) {
		return { from: p, x: p.x, y: p.y, z: p.z, r: color.r * power, g: color.g * power, b: color.b * power, range, decay };
	}
}

// The lights to draw: those within MERGE of one another (and of the same
// decay) as one, where they are on average (weighted by brightness), with
// their light added up and the longest reach.
export function merged(src) {
	const out = [];
	for (const L of src) {
		const m = out.find(o => o.decay === L.decay && Math.hypot(o.x - L.x, o.y - L.y, o.z - L.z) < MERGE);
		if (!m) { out.push({ ...L, k: L.r + L.g + L.b }); continue; }
		const k = L.r + L.g + L.b, a = m.k / (m.k + k || 1);
		m.x = m.x * a + L.x * (1 - a); m.y = m.y * a + L.y * (1 - a); m.z = m.z * a + L.z * (1 - a);
		m.r += L.r; m.g += L.g; m.b += L.b; m.k += k;
		m.range = Math.max(m.range, L.range);
	}
	return out;
}

// The MAX_LIGHTS brightest of `lights` from `eye`, given the others' light.
// They stay where they are, so nothing on the walls jumps.
function fewest(lights, eye) {
	const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
	for (const L of lights) L.seen = L.k * falloff(apart(L, eye), Infinity, L.decay);
	lights.sort((a, b) => b.seen - a.seen);
	const kept = lights.slice(0, MAX_LIGHTS);
	for (const L of lights.slice(MAX_LIGHTS)) {
		let to = null, near = GIVE;
		for (const K of kept) if (K.decay === L.decay && apart(K, L) < near) { to = K; near = apart(K, L); }
		const k = 1 - near / GIVE; // (less from further off, or it makes a hot spot)
		if (to) { to.r += L.r * k; to.g += L.g * k; to.b += L.b * k; }
	}
	return kept;
}

// The shader's falloff (three.js's getDistanceAttenuation, from the soft core).
function falloff(d, range, decay) {
	const t = d / range, w = 1 - t * t * t * t;
	return w * w / Math.max(Math.pow(d * d + SOFT * SOFT, decay / 2), 0.01);
}

// Models' roll-off: light `c` (in units of a surface's own
// colour) scaled so its brightest channel x becomes MODEL_CEILING * (1 - e^(-x / MODEL_CEILING)):
// about x while small, never past it. The colour stays.
function compress(c) {
	const x = Math.max(c.r, c.g, c.b);
	if (x > 1e-4) c.multiplyScalar(MODEL_CEILING * (1 - Math.exp(-x / MODEL_CEILING)) / x);
	return c;
}
