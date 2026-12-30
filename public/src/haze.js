// Haze lit by shots, explosions and flares: a glow in the air around them.
// For each pixel of a quarter-size picture, the light the air sends it, from
// the eye to whatever is drawn there (the scene's depth): a formula per light
// (the integral of 1 / distance² along the way), not samples. bloom.js adds
// it to its glow.
//
// Nothing shades it, so a light would show through walls: only those in, or
// one open side from, segments the camera sees count (update's `lit`).
import * as THREE from 'three';
import { merged } from './dynlight.js';

const MOST = 8; // lights at once, the brightest as seen
const STRENGTH = 0.0014; // how thick the haze is (while playing: game.haze.strength.value)
const CEILING = 0.3; // the brightest it gets, however many lights (1: white), so heavy fire doesn't hide the view
const NEAR = [5, 40]; // units from the eye: a light there counts for nothing, for all it is (the ship's own shots leaving)
const SOFT = 2.5; // units: a light's core, no brighter further in
const REACH = 45; // units around a light that glow, at most
const FLARE = 70; // flares' power, against the others' (theirs falls off by distance, not its square: effects.js)
const FADE = 0.12; // seconds to come and go as a light passes in and out of sight

export class Haze {
	constructor(depth) {
		this.strength = { value: STRENGTH };
		this.count = { value: 0 };
		this.at = Array.from({ length: MOST }, () => new THREE.Vector4()); // in view space, 1 / reach²
		this.glow = Array.from({ length: MOST }, () => new THREE.Vector3());
		this.lens = { value: new THREE.Vector4() }; // half the view's width and height at 1 unit, near, far
		this.material = new THREE.ShaderMaterial({
			uniforms: { from: { value: null }, texel: { value: new THREE.Vector2() }, depth: { value: depth },
				strength: this.strength, count: this.count, at: { value: this.at }, glow: { value: this.glow }, lens: this.lens },
			vertexShader: 'varying vec2 on;\nvoid main() { on = position.xy; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
			fragmentShader: `uniform sampler2D depth;
uniform float strength;
uniform int count;
uniform vec4 at[${MOST}], lens;
uniform vec3 glow[${MOST}];
varying vec2 on;
void main() {
	vec3 ray = vec3( on * lens.xy, -1.0 ), sum = vec3( 0.0 );
	float longer = length( ray ), d = texture2D( depth, on * 0.5 + 0.5 ).r;
	float far = longer * lens.z * lens.w / ( lens.w - d * ( lens.w - lens.z ) ); // units to what's drawn here
	ray /= longer;
	for ( int i = 0; i < count; i++ ) {
		float along = dot( at[i].xyz, ray ), ll = dot( at[i].xyz, at[i].xyz );
		vec3 off = at[i].xyz - ray * clamp( along, 0.0, far );
		float w = 1.0 - dot( off, off ) * at[i].w;
		if ( w <= 0.0 ) continue;
		float h = sqrt( max( ll - along * along, 0.0 ) + ${(SOFT * SOFT).toFixed(2)} );
		sum += glow[i] * ( w * w * atan( far * h, h * h - along * ( far - along ) ) / h );
	}
	sum *= strength;
	gl_FragColor = vec4( sum / ( 1.0 + max( sum.r, max( sum.g, sum.b ) ) / ${CEILING.toFixed(2)} ), 1.0 ); // (rolled off, keeping its colour)
}`,
			depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, transparent: true,
		});
		this._p = new THREE.Vector3();
	}

	// Each frame the game runs. `lights`: effects.js's; `lit`: the segments
	// whose lights count, or null for all; `fog`: how thick the scene's is.
	update(dt, lights, lit, level, camera, fog) {
		const src = [], toView = camera.matrixWorldInverse;
		for (const l of lights) {
			const { x, y, z } = l.position;
			l.segment = level.trackSegment(l.segment ?? -1, x, y, z);
			const on = !lit || l.segment < 0 || lit.has(l.segment) ? 1 : 0;
			l.haze = l.haze === undefined ? on : l.haze + THREE.MathUtils.clamp(on - l.haze, -dt / FADE, dt / FADE);
			const k = l.haze * l.intensity * (l.decay === 1 ? FLARE : 1);
			if (k > 0) src.push({ x, y, z, r: l.color.r * k, g: l.color.g * k, b: l.color.b * k, range: Math.min(l.distance, REACH), decay: 2 });
		}
		const seen = [];
		for (const L of merged(src)) {
			const v = this._p.set(L.x, L.y, L.z).applyMatrix4(toView), d = v.length();
			const near = THREE.MathUtils.smoothstep(d, ...NEAR);
			if (v.z > L.range || !near) continue; // (all behind the eye, or too close)
			seen.push({ at: [v.x, v.y, v.z, 1 / L.range ** 2], glow: [L.r * near, L.g * near, L.b * near], dim: Math.exp(-((fog * d) ** 2)), k: L.k / (d + 10) * near });
		}
		seen.sort((a, b) => b.k - a.k);
		// Less the first one left out, so none pops as they change places.
		const out = seen[MOST]?.k ?? 0;
		this.count.value = Math.min(seen.length, MOST);
		seen.slice(0, MOST).forEach((s, i) => {
			this.at[i].fromArray(s.at);
			this.glow[i].fromArray(s.glow).multiplyScalar(s.dim * (1 - out / s.k));
		});
		const up = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
		this.lens.value.set(up * camera.aspect, up, camera.near, camera.far);
	}
}
