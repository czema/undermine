// Distortion: what's seen through hot air, a blast's shock or a cloak
// wavers. Each source draws how far to shift the pixels it covers into a
// small picture (an eighth of the screen's size), where they add up;
// bloom.js's last pass reads the scene shifted by it. Nothing is drawn, or
// paid for, while there's no source in view.
//   heat    the air over volatile walls (lava): a box standing on the wall,
//           taller over floors than by walls or under ceilings (heat rises,
//           toward the level's up: +y). A pixel is shifted by how far its ray
//           runs through the box, up to what's drawn there, and by noise in
//           the world that drifts up: it holds still as the view turns.
//   shocks  a blast's shell, growing (effects.js shocks): rays that graze it bend.
//   cloaks  cloaked models (enemies.js cloakModel puts them in `cloaked`), by their shape.
import * as THREE from 'three';
import { faceNormal, centroid } from './levelutil.js';

export const cloaked = new Set(); // the models now cloaked, each with userData.cloakLook: { amount, meshes: [{ o }] }

const WARP = 0.3; // units a pixel is shifted by heat, at most (while playing: game.distort.warp.value)
const DEPTH = [4, 6]; // units the heat stands out from a ceiling, and more for each step to wall and floor
const DRIFT = 5; // units a second it drifts up
const THROUGH = 8; // units of hot air that shift a pixel most of the way
const MOST = 96; // heat boxes drawn, the nearest
const FAR = 160; // units: none beyond
const WIDER = 1.15; // a box reaches this much past its wall's edges, fading: neighbours' blend
const SHOCKS = 8; // shells drawn at once
const BEND = 1.6; // units a grazing ray is shifted by a blast's shell
const CLOAK = 0.3; // units a cloak shifts what's behind it, at its edges
const NOISE = 16; // the noise's size, each way

// Noise that repeats: random values, smoothed between as they're read (wobble() in the shaders).
function noise() {
	const data = new Uint8Array(NOISE ** 3 * 4);
	for (let i = 0; i < data.length; i++) data[i] = Math.random() * 256;
	const t = new THREE.Data3DTexture(data, NOISE, NOISE, NOISE);
	t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
	t.minFilter = t.magFilter = THREE.LinearFilter;
	t.needsUpdate = true;
	return t;
}
// Shared by the sources' shaders. away(p): units from the eye to what's drawn
// at `p` of the picture, along the pixel's ray. across: a unit there, as a
// part of the picture, at 1 unit away.
const COMMON = `uniform sampler2D depth;
uniform sampler3D noise;
uniform vec4 lens; // half the view's width and height at 1 unit, near, far
uniform vec2 size; // the picture's, in pixels
#define across ( 0.5 / lens.xy )
float away( vec2 p ) {
	float z = lens.z * lens.w / ( lens.w - texture2D( depth, p ).r * ( lens.w - lens.z ) );
	return z * length( vec3( ( p * 2.0 - 1.0 ) * lens.xy, 1.0 ) );
}
vec2 wobble( vec3 p ) {
	p *= ${NOISE.toFixed(1)};
	vec3 f = fract( p );
	return texture( noise, ( floor( p ) + f * f * ( 3.0 - 2.0 * f ) + 0.5 ) / ${NOISE.toFixed(1)} ).rg * 2.0 - 1.0;
}`;
const ADD = { depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };

// Whether `obj` is in a scene, and shown.
function shown(obj) {
	while (obj.parent && obj.visible) obj = obj.parent;
	return !!obj.isScene && obj.visible;
}

export class Distortion {
	constructor(depth) {
		this.boxes = []; // the level's heat: { segment, at, u, v, n (half its size each way) }
		this.warp = { value: WARP };
		this.time = { value: 0 };
		this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
		const shared = this.shared = { depth: { value: depth }, noise: { value: noise() }, lens: { value: new THREE.Vector4() }, size: { value: new THREE.Vector2() }, time: this.time };

		// Heat: a cube for each box, its far sides drawn (so it shows from inside too).
		const cube = new THREE.BoxGeometry(2, 2, 2), heat = this.heat = new THREE.InstancedBufferGeometry();
		heat.setAttribute('position', cube.getAttribute('position'));
		heat.setIndex(cube.getIndex());
		for (const name of ['at', 'u', 'v', 'n']) heat.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(MOST * 3), 3));
		heat.instanceCount = 0;
		this.scene = new THREE.Scene().add(new THREE.Mesh(heat, new THREE.ShaderMaterial({
			uniforms: { ...shared, warp: this.warp },
			vertexShader: `attribute vec3 at, u, v, n;
varying vec3 vAt, vU, vV, vN, vTo;
void main() {
	vec3 p = at + position.x * u + position.y * v + position.z * n;
	mat3 own = transpose( inverse( mat3( u, v, n ) ) ); // (a point in the box's own measure: -1 to 1 each way)
	vAt = at; vU = own[0]; vV = own[1]; vN = own[2];
	vTo = p - cameraPosition;
	gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
}`,
			fragmentShader: `${COMMON}
uniform float warp, time;
varying vec3 vAt, vU, vV, vN, vTo;
void main() {
	// Where the pixel's ray goes into the box and comes out, or meets what's drawn.
	vec3 d = normalize( vTo ), from = cameraPosition - vAt;
	vec3 o = vec3( dot( from, vU ), dot( from, vV ), dot( from, vN ) ), l = vec3( dot( d, vU ), dot( d, vV ), dot( d, vN ) );
	vec3 a = ( -1.0 - o ) / l, b = ( 1.0 - o ) / l, lo = min( a, b ), hi = max( a, b );
	vec2 p = gl_FragCoord.xy / size;
	float enter = max( max( lo.x, max( lo.y, lo.z ) ), 0.0 ), leave = min( min( hi.x, min( hi.y, hi.z ) ), away( p ) );
	if ( leave <= enter ) discard;
	// Half-way through: thinner further out from the wall and toward the box's edges.
	float mid = 0.5 * ( enter + leave );
	vec3 m = o + l * mid, w = cameraPosition + d * mid;
	vec2 edge = 1.0 - smoothstep( ${(2 / WIDER - 1).toFixed(3)}, 1.0, abs( m.xy ) );
	float thick = ( 1.0 - smoothstep( -0.6, 1.0, m.z ) ) * edge.x * edge.y * ( 1.0 - exp( -( leave - enter ) / ${THROUGH.toFixed(1)} ) );
	thick *= smoothstep( 2.0, 10.0, mid ) * ( 1.0 - smoothstep( ${(FAR * 0.6).toFixed(1)}, ${FAR.toFixed(1)}, mid ) );
	w.y -= time * ${DRIFT.toFixed(1)};
	vec2 n = wobble( w * 0.011 ) + 0.5 * wobble( w * 0.027 + 0.5 );
	vec2 shift = n * thick * warp * across / max( mid, 15.0 ); // (no wilder up close)
	// (Nothing is taken from in front of the heat: it would smear.)
	gl_FragColor = vec4( shift * smoothstep( 0.0, 3.0, away( p + shift ) - enter ), 0.0, 1.0 );
}`,
			side: THREE.BackSide, ...ADD,
		})));

		// Shocks: a square that covers each shell (the whole view, from near it).
		const ring = this.ring = new THREE.InstancedBufferGeometry();
		ring.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
		ring.setIndex([0, 1, 2, 0, 2, 3]);
		ring.setAttribute('shell', new THREE.InstancedBufferAttribute(new Float32Array(SHOCKS * 4), 4)); // where it's from, and how far out it is
		ring.setAttribute('wave', new THREE.InstancedBufferAttribute(new Float32Array(SHOCKS * 2), 2)); // how thick, and how strong
		ring.instanceCount = 0;
		this.scene.add(new THREE.Mesh(ring, new THREE.ShaderMaterial({
			uniforms: shared,
			vertexShader: `attribute vec4 shell;
attribute vec2 wave;
varying vec4 vShell;
varying vec2 vWave, vOn;
void main() {
	vec4 c = viewMatrix * vec4( shell.xyz, 1.0 );
	float reach = shell.w + 2.0 * wave.x;
	vShell = vec4( c.xyz, shell.w ); vWave = wave;
	gl_Position = projectionMatrix * vec4( c.xy + position.xy * reach * 1.5, c.z, 1.0 );
	if ( length( c.xyz ) < 2.5 * reach ) gl_Position = vec4( position.xy, 0.0, 1.0 );
	vOn = gl_Position.xy / gl_Position.w;
}`,
			fragmentShader: `${COMMON}
varying vec4 vShell;
varying vec2 vWave, vOn;
void main() {
	// Where the pixel's ray passes nearest the blast, and how near the shell that is.
	vec3 ray = normalize( vec3( vOn * lens.xy, -1.0 ) );
	float along = dot( vShell.xyz, ray ), inside = step( length( vShell.xyz ), vShell.w + vWave.x );
	vec3 off = vShell.xyz - ray * along;
	float x = ( length( off ) - vShell.w ) / vWave.x, bend = exp( -2.5 * x * x ) * vWave.y * max( step( 0.0, along ), inside );
	bend *= smoothstep( -vWave.x, 0.0, away( vOn * 0.5 + 0.5 ) - max( along, 0.0 ) ); // (not through what's in front of it)
	gl_FragColor = vec4( normalize( off.xy + 1e-5 ) * bend * across / max( along, 8.0 ), 0.0, 1.0 );
}`,
			...ADD,
		})));
		for (const m of this.scene.children) m.frustumCulled = false;

		// Cloaks: the model itself, shifting what's behind it by which way its surface faces.
		this.amount = { value: 1 };
		this.cloak = new THREE.ShaderMaterial({
			uniforms: { ...shared, amount: this.amount },
			vertexShader: `varying vec3 vFacing, vAt, vOwn;
void main() {
	vec4 p = modelViewMatrix * vec4( position, 1.0 );
	vFacing = normalMatrix * normal; vAt = p.xyz; vOwn = position;
	gl_Position = projectionMatrix * p;
}`,
			fragmentShader: `${COMMON}
uniform float amount, time;
varying vec3 vFacing, vAt, vOwn;
void main() {
	float far = length( vAt );
	if ( away( gl_FragCoord.xy / size ) < far - 0.5 ) discard; // (behind something)
	vec2 n = normalize( vFacing + 1e-5 ).xy + 0.35 * wobble( vOwn * 0.05 + time * 0.3 );
	gl_FragColor = vec4( n * amount * ${CLOAK.toFixed(2)} * across / max( far, 4.0 ), 0.0, 1.0 );
}`,
			...ADD,
		});
		this.blank = new THREE.Mesh(new THREE.BoxGeometry(0, 0, 0), this.cloak);
		this.warm = true;
	}

	// Whether there's anything to draw this frame.
	get seen() { return this.warm || this.heat.instanceCount > 0 || this.ring.instanceCount > 0 || !this._cloaked().next().done; }

	// The level's heat: a box on each volatile wall.
	load(level) {
		this.boxes = [];
		for (const o of cloaked) if (!shown(o)) cloaked.delete(o); // (the level before's)
		for (const w of level.walls) {
			if (!w.volatile) continue;
			const c = w.corners, half = (a, b, p, q) => [0, 1, 2].map(i => (c[a][i] - c[b][i] + c[p][i] - c[q][i]) / 4 * WIDER);
			const up = faceNormal(c), n = up.map(x => x * (DEPTH[0] + DEPTH[1] * (1 + up[1])) / 2), mid = centroid(c);
			this.boxes.push({ segment: w.segment, at: mid.map((x, i) => x + n[i]), u: half(1, 0, 2, 3), v: half(3, 0, 2, 1), n });
		}
		this.warm = true; // (drawn once with nothing to show, so the shaders are built before the first lava or blast)
	}

	// Each frame the game runs. `lit`: the segments whose heat may be seen, or
	// null for all; `shocks`: effects.js's.
	update(dt, lit, camera, shocks = []) {
		this.time.value = (this.time.value + dt) % 2000; // (whole turns of the noise: no jump)
		const up = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
		this.shared.lens.value.set(up * camera.aspect, up, camera.near, camera.far);
		const e = camera.matrixWorldInverse.elements, near = [];
		for (const b of this.boxes) {
			if (lit && !lit.has(b.segment)) continue;
			const away = -(e[2] * b.at[0] + e[6] * b.at[1] + e[10] * b.at[2] + e[14]);
			if (away > -40 && away < FAR) near.push([away, b]);
		}
		if (near.length > MOST) near.sort((a, b) => a[0] - b[0]).length = MOST;
		const h = this.heat.attributes;
		for (const name of ['at', 'u', 'v', 'n']) {
			near.forEach(([, b], i) => h[name].setXYZ(i, ...b[name]));
			h[name].needsUpdate = near.length > 0;
		}
		this.heat.instanceCount = near.length;
		const r = this.ring.attributes, live = shocks.slice(-SHOCKS);
		live.forEach((s, i) => {
			const k = s.age / s.life;
			r.shell.setXYZW(i, s.position.x, s.position.y, s.position.z, s.reach * (0.15 + 0.85 * k));
			r.wave.setXY(i, s.reach * 0.12, BEND * s.power * (1 - k) * (1 - k));
		});
		r.shell.needsUpdate = r.wave.needsUpdate = live.length > 0;
		this.ring.instanceCount = live.length;
	}

	// The cloaked models to draw.
	*_cloaked() {
		for (const obj of cloaked) if (shown(obj)) yield obj;
	}

	render(renderer, camera) {
		this.shared.size.value.set(this.target.width, this.target.height);
		const counts = [this.heat.instanceCount, this.ring.instanceCount];
		if (this.warm) { this.heat.instanceCount ||= 1; this.ring.instanceCount ||= 1; }
		renderer.setRenderTarget(this.target);
		renderer.clear(true, false, false);
		renderer.render(this.scene, camera);
		[this.heat.instanceCount, this.ring.instanceCount] = counts;
		if (this.warm) renderer.render(this.blank, camera);
		for (const obj of this._cloaked()) {
			const look = obj.userData.cloakLook;
			this.amount.value = look.amount;
			for (const m of look.meshes) { m.shown = m.o.material; m.o.material = this.cloak; }
			renderer.render(obj, camera);
			for (const m of look.meshes) m.o.material = m.shown;
		}
		this.warm = false;
	}
}
