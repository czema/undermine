// Heat over lava (volatile walls): the picture behind it shimmers. Soft puffs
// over the walls are drawn into a small picture (an eighth of the screen's
// size: overlapping puffs are what costs) as how far to shift each pixel
// (noise, moving up); bloom.js's last pass reads the scene shifted.
// Heat leaves along the wall's normal and rises toward the level's up (+y):
// tall over floors, less by walls, a thin layer under ceilings.
import * as THREE from 'three';
import { faceNormal } from './levelutil.js';
import { across, simplex } from './noise.js';

const WARP = 0.22; // units a pixel is shifted, at most (while playing: game.heat.warp.value)
const CELL = 20; // units of wall to a puff, about
const MOST = 96; // puffs drawn, the nearest
const NEAR = 4; // units from the eye: none nearer, where one would cover the screen
const FAR = 160; // units: gone by there
const NOISE = 64; // the noise picture's size

// Noise that repeats, one for each way: simplex on a torus would take four dimensions, so its edges are blended.
function noise() {
	const data = new Uint8Array(NOISE * NOISE * 4), f = 6 / NOISE;
	for (let y = 0; y < NOISE; y++) for (let x = 0; x < NOISE; x++) for (let c = 0; c < 2; c++) {
		const at = (x, y) => simplex(x * f, y * f, c * 50), u = x / NOISE, v = y / NOISE;
		const n = (1 - v) * ((1 - u) * at(x, y) + u * at(x - NOISE, y)) + v * ((1 - u) * at(x, y - NOISE) + u * at(x - NOISE, y - NOISE));
		data[(y * NOISE + x) * 4 + c] = Math.round(127.5 + 127.5 * THREE.MathUtils.clamp(n, -1, 1));
	}
	const t = new THREE.DataTexture(data, NOISE, NOISE);
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	t.minFilter = t.magFilter = THREE.LinearFilter;
	t.needsUpdate = true;
	return t;
}

export class Heat {
	constructor(depth) {
		this.puffs = [];
		this.warp = { value: WARP };
		this.time = { value: 0 };
		this.lens = { value: new THREE.Vector2() }; // near, far
		this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
		const geo = this.geometry = new THREE.InstancedBufferGeometry();
		geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
		geo.setIndex([0, 1, 2, 0, 2, 3]);
		geo.setAttribute('at', new THREE.InstancedBufferAttribute(new Float32Array(MOST * 3), 3));
		geo.setAttribute('size', new THREE.InstancedBufferAttribute(new Float32Array(MOST * 3), 3)); // half its width and height, and where in the noise
		geo.instanceCount = 0;
		const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
			uniforms: { depth: { value: depth }, noise: { value: noise() }, warp: this.warp, time: this.time, lens: this.lens },
			vertexShader: `attribute vec3 at, size;
varying vec2 on, spot;
varying vec4 clip;
varying float away;
varying vec2 perUnit, up;
void main() {
	vec4 p = viewMatrix * vec4( at, 1.0 );
	up = normalize( viewMatrix[1].xy + vec2( 0.0, 1e-3 ) ); // (the level's up, as seen)
	vec2 by = position.xy * size.xy;
	p.xy += up * by.y + vec2( up.y, -up.x ) * by.x;
	on = position.xy; spot = by / 16.0 + size.z; away = -p.z;
	perUnit = 0.5 * vec2( projectionMatrix[0][0], projectionMatrix[1][1] ) / max( away, 15.0 ); // (no wilder up close)
	gl_Position = clip = projectionMatrix * p;
}`,
			fragmentShader: `uniform sampler2D depth, noise;
uniform float warp, time;
uniform vec2 lens;
varying vec2 on, spot;
varying vec4 clip;
varying float away;
varying vec2 perUnit, up;
// How much of the puff is in front of what's drawn at \`p\`.
float before( vec2 p ) { return smoothstep( 0.0, 3.0, lens.x * lens.y / ( lens.y - texture2D( depth, p ).r * ( lens.y - lens.x ) ) - away ); }
void main() {
	float soft = max( 1.0 - dot( on, on ), 0.0 );
	soft *= soft * smoothstep( ${NEAR.toFixed(1)}, 12.0, away ) * ( 1.0 - smoothstep( ${(FAR * 0.6).toFixed(1)}, ${FAR.toFixed(1)}, away ) );
	vec2 n = texture2D( noise, spot - vec2( 0.0, time * 0.35 ) ).rg + texture2D( noise, spot.yx * 1.7 - vec2( time * 0.8, 0.0 ) ).rg - 1.0;
	vec2 p = clip.xy / clip.w * 0.5 + 0.5, shift = n * soft * warp * perUnit;
	// (Nor from what's in front of the heat: it would smear.)
	gl_FragColor = vec4( shift * before( p ) * before( p + shift ), 0.0, 1.0 );
}`,
			depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
		}));
		mesh.frustumCulled = false;
		this.scene = new THREE.Scene().add(mesh);
	}

	get seen() { return this.geometry.instanceCount > 0; }

	load(level) {
		this.puffs = [];
		for (const w of level.walls) {
			if (!w.volatile) continue;
			const c = w.corners, n = faceNormal(c), rise = 1 + n[1]; // 0 ceiling, 1 wall, 2 floor
			const long = (a, b) => Math.hypot(c[a][0] - c[b][0], c[a][1] - c[b][1], c[a][2] - c[b][2]);
			const U = (long(0, 1) + long(3, 2)) / 2, V = (long(1, 2) + long(0, 3)) / 2;
			const nu = THREE.MathUtils.clamp(Math.round(U / CELL), 1, 4), nv = THREE.MathUtils.clamp(Math.round(V / CELL), 1, 4);
			const wide = Math.max(U / nu, V / nv) * 0.9, tall = 3 + 4 * rise;
			for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
				const p = across(c, (i + 0.5) / nu, (j + 0.5) / nv);
				this.puffs.push({ segment: w.segment, x: p[0] + n[0] * 3, y: p[1] + n[1] * 3 + tall * rise * 0.35, z: p[2] + n[2] * 3, wide, tall, spot: (this.puffs.length * 0.618) % 1 });
			}
		}
		this.geometry.instanceCount = Math.min(1, this.puffs.length); // (one, so main.js's warmShaders builds the shaders: no hitch at the first lava)
	}

	// Each frame the game runs. `lit`: the segments whose puffs may be seen, or null for all.
	update(dt, lit, camera) {
		this.time.value = (this.time.value + dt) % 100; // (whole turns of the noise: no jump)
		this.lens.value.set(camera.near, camera.far);
		const e = camera.matrixWorldInverse.elements, near = [];
		if (this.puffs.length) for (const p of this.puffs) {
			if (lit && !lit.has(p.segment)) continue;
			const away = -(e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14]);
			if (away > NEAR && away < FAR) near.push([away, p]);
		}
		if (near.length > MOST) near.sort((a, b) => a[0] - b[0]).length = MOST;
		const { at, size } = this.geometry.attributes;
		near.forEach(([, p], i) => { at.setXYZ(i, p.x, p.y, p.z); size.setXYZ(i, p.wide, p.tall, p.spot); });
		at.needsUpdate = size.needsUpdate = near.length > 0;
		this.geometry.instanceCount = near.length;
	}

	render(renderer, camera) {
		renderer.setRenderTarget(this.target);
		renderer.clear(true, false, false);
		renderer.render(this.scene, camera);
	}
}
