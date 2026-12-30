// Explosions, sparks and hits as particles that glow, and smoke, which
// doesn't: theirs and missiles'. Each is written once, when it's born, and
// moved, sized and coloured by its shader from its age, so all of them are
// two draw calls and cost the CPU nothing while they live.
//
// What they cost is the screen they cover, layer on layer: fire comes in few,
// large puffs, fewer when blasts already fill the view (_crowd), and a puff
// fades as the eye goes into it.
import * as THREE from 'three';
import { glows } from './bloom.js';

const MAX = 6000, MAX_SMOKE = 700; // particles, puffs of smoke; past it, the oldest make way
const FLOATS = 16;
const SPARK = 0, PUFF = 1, RING = 2, EMBER = 3, SMOKE = 4, TRAIL = 5; // (TRAIL: a missile's smoke)
const PUFFS = 10, SPARKS = 110, EMBERS = 7, SMOKES = 4; // the most in a blast
const DABS = 26; // in an ember's trail
const FIRE = 0xff7a1e, ORANGE = 0xff8418, VIOLET = 0xe050f0, GREEN = 0x38e838, GREY = 0x868585, BLUE = 0x6868ff;

// The vclips drawn as particles instead: their colour, and how much fire,
// sparks and shockwave (1: as a robot's explosion). The others stay sprites.
export const BURSTS = {
	0: [FIRE, 1, 1], 2: [FIRE, 1, 0.7], 5: [0xff5210, 1, 1], 7: [FIRE, 1, 1], 58: [FIRE, 1, 1.3], 60: [FIRE, 1, 1.3], // explosions
	3: [0xc8b8d0, 0.3, 1.5], // a monitor's glass
	59: [ORANGE, 0.5, 0.4], 21: [VIOLET, 0.5, 0.4], 22: [GREEN, 0.5, 0.4], 23: [BLUE, 0.5, 0.4], // shots on robots
	1: [ORANGE, 0, 0.6], 9: [0xffe060, 0, 0.6], 30: [VIOLET, 0, 0.6], 31: [0xa8a8ff, 0, 0.6], 32: [GREEN, 0, 0.6], // on walls
	63: [FIRE, 1, 1.5, 1], 65: [VIOLET, 0, 0.8, 1], // the mega missile, fusion
};

const _v = new THREE.Vector3(), _at = new THREE.Vector3(), _go = new THREE.Vector3(), _c = new THREE.Color(), _size = new THREE.Vector2();
const between = (a, b) => a + Math.random() * (b - a);

export class Particles {
	constructor(scene) {
		this.time = { value: 0 };
		const uniforms = { fogColor: { value: new THREE.Color() }, fogNear: { value: 0 }, fogFar: { value: 0 }, time: this.time, height: { value: 1 }, noise: { value: noiseTexture() } };
		this.pools = [false, true].map(smoke => { // (what glows, and smoke)
			const geo = new THREE.InstancedBufferGeometry(), max = smoke ? MAX_SMOKE : MAX;
			geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
			geo.setIndex([0, 1, 2, 0, 2, 3]);
			const data = new THREE.InstancedInterleavedBuffer(new Float32Array(max * FLOATS), FLOATS).setUsage(THREE.DynamicDrawUsage);
			['at', 'go', 'form', 'look'].forEach((name, i) => geo.setAttribute(name, new THREE.InterleavedBufferAttribute(data, 4, i * 4)));
			const m = new THREE.ShaderMaterial({ uniforms, defines: { SMOKY: smoke }, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, fog: true });
			const mesh = new THREE.Mesh(geo, smoke ? m : glows(m, 0.3)); // (little: it adds up, layer on layer)
			mesh.frustumCulled = false;
			mesh.renderOrder = smoke ? -1 : 1; // (smoke under shots and powerups, so it hides none; the rest over them)
			mesh.onBeforeRender = renderer => { uniforms.height.value = renderer.getDrawingBufferSize(_size).y; };
			scene.add(mesh);
			return { geo, data, max, next: 0 };
		});
		this.eye = new THREE.Vector3();
		this.clear();
	}

	clear() {
		this.time.value = this.until = 0;
		for (const b of this.pools) b.next = b.geo.instanceCount = 0;
		this.blasts = []; // { at, size, until }
	}

	// world: the level's collision, which stops embers.
	update(dt, eye, world) {
		this.world = world;
		this.eye.copy(eye);
		this.time.value += dt;
		if (this.time.value > this.until) this.clear(); // (all gone: nothing to draw, and the clock stays small)
	}

	// sizes: from, to (units, half its width). drag: how fast it slows (1/s).
	// wait: seconds until it shows.
	add(kind, pos, vel, color, life, from, to, drag, wait = 0) {
		const now = this.time.value + wait, b = this.pools[+(kind >= SMOKE)];
		_c.set(color).convertLinearToSRGB(); // (the picture's colours: bloom.js)
		b.data.array.set([pos.x, pos.y, pos.z, now, vel.x, vel.y, vel.z, life, from, to, drag, kind, _c.r, _c.g, _c.b, Math.random()], b.next * FLOATS);
		b.data.addUpdateRange(b.next * FLOATS, FLOATS);
		b.data.needsUpdate = true;
		b.next = (b.next + 1) % b.max;
		b.geo.instanceCount = Math.max(b.geo.instanceCount, b.next || b.max);
		this.until = Math.max(this.until, now + life);
	}

	// A puff of the smoke a missile leaves (trails.js).
	trail(pos) { this.add(TRAIL, pos, _v.randomDirection().multiplyScalar(1.2), 0x7c828e, 1.8, 0.8, 3, 0); }

	// Sparks flying up to `reach` units, most of them far less; off a wall, given its normal.
	sparks(pos, normal, color, count, reach, size, life) {
		for (let i = 0; i < count; i++) {
			_v.randomDirection();
			if (normal && _v.dot(normal) < 0) _v.reflect(normal);
			this.add(SPARK, pos, _v.multiplyScalar(reach * (0.6 + 3 * Math.random() ** 2)), color, life * between(0.4, 1), size * between(0.5, 1), size * 0.3, 3);
		}
	}

	// An ember flying `reach` units or to a wall, crackling. Its trail is all
	// made now, each dab to show when the ember gets there.
	ember(pos, color, reach, size, life) {
		_v.randomDirection();
		const wall = this.world?.raycast(pos.x, pos.y, pos.z, _v.x, _v.y, _v.z, reach);
		const step = (wall ? wall.t : reach) / DABS, flight = life * 0.6 * (wall ? wall.t / reach : 1);
		_at.copy(pos);
		for (let i = 1; i <= DABS; i++) {
			const k = i / DABS;
			_go.randomDirection().multiplyScalar(0.3).add(_v).multiplyScalar(step); // (a little crooked)
			_at.add(_go);
			this.add(EMBER, _at, _go.multiplyScalar(between(0.3, 0.8)), color, life * between(0.3, 0.8), size * between(0.5, 1.2), size * 0.3, 0, flight * k * k);
		}
	}

	// Vclip `id`'s explosion, of radius `size`, over `life` seconds.
	burst(id, pos, size, life) {
		const [color, fire, sparks, ring] = BURSTS[id], crowd = Math.max(1, (0.4 + this._crowd(pos, size, life)) ** 1.5); // (1: room for all of it)
		if (ring) this.add(RING, pos, _v.set(0, 0, 0), color, life, size * 0.1, size, 0);
		if (fire === 1 && size >= 5) for (let i = Math.round(SMOKES / crowd); i > 0; i--) {
			_v.randomDirection();
			_at.copy(pos).addScaledVector(_v, size * 0.2);
			this.add(SMOKE, _at, _v.multiplyScalar(size * between(0.5, 1.2)), GREY, between(1.4, 2.4), size * 0.3, size * between(0.6, 0.9), 2);
		}
		if (fire) {
			const n = Math.ceil(Math.min(PUFFS, 3 + size) * fire / crowd);
			for (let i = 0; i < n; i++) {
				_v.randomDirection();
				_at.copy(pos).addScaledVector(_v, size * 0.1);
				this.add(PUFF, _at, _v.multiplyScalar(size * between(0.8, 2.4)), color, life * between(0.6, 1), size * 0.2, size * between(0.4, 0.65), 5);
			}
		}
		if (crowd < 6) this.add(SPARK, pos, _v.set(0, 0, 0), color, 0.12, size * 0.5, size * (fire ? 1.1 : 0.7), 0); // (its flash)
		const thin = 0.08 + 0.007 * size;
		this.sparks(pos, null, color, Math.ceil(Math.min(SPARKS, fire === 1 ? 12 * size : 10 + 3 * size) * sparks / crowd), size * 3, thin, Math.max(0.7, life));
		if (fire === 1 && size >= 5) for (let i = Math.round(Math.min(EMBERS, size * 0.7) / crowd); i > 0; i--) this.ember(pos, color, size * between(2, 4.5), thin * 1.3, Math.max(0.8, life));
	}

	// How many screenfuls the blasts now burning cover, about.
	_crowd(at, size, life) {
		const now = this.time.value;
		this.blasts = this.blasts.filter(b => b.until > now);
		this.blasts.push({ at: at.clone(), size, until: now + life });
		return this.blasts.reduce((sum, b) => sum + Math.min(1, (b.size / Math.max(1, b.at.distanceTo(this.eye))) ** 2), 0);
	}
}

const VERTEX = `
attribute vec4 at, go, form, look; // position, birth; velocity, life; sizes, drag, kind; colour, random
uniform float time, height;
varying vec2 vAt, vNoise;
varying vec4 vLook; // colour, age (0 to 1)
varying float vFade;
flat varying int vKind;
#include <fog_pars_vertex>
void main() {
	float t = time - at.w, k = t / go.w;
	vKind = int( form.w );
	bool streak = vKind == ${SPARK} || vKind == ${EMBER};
	vec3 went = vKind == ${EMBER} ? go.xyz * k : form.z > 0.0 ? go.xyz * ( 1.0 - exp( -form.z * t ) ) / form.z : go.xyz * t;
	vec4 mvPosition = viewMatrix * vec4( at.xyz + went, 1.0 );
	float r = mix( form.x, form.y, streak ? k : 1.0 - ( 1.0 - k ) * ( 1.0 - k ) );
	vFade = streak ? 1.0 : smoothstep( 0.5, 1.6, -mvPosition.z / r );
	if ( streak && go.xyz != vec3( 0.0 ) ) { // never under about a pixel wide, or it flickers: fainter instead; nor a blob by the eye (the flash, which doesn't move, may be)
		float least = -3.0 * mvPosition.z / ( projectionMatrix[ 1 ][ 1 ] * height );
		if ( r < least ) { vFade = max( 0.6, r / least ); r = least; }
		r = min( r, 3.0 * least );
	}
	vAt = position.xy;
	vLook = vec4( look.rgb, k );
	if ( vKind == ${TRAIL} ) { // lit by the missile at first; none by the camera, where it would cover the view
		vLook.rgb = mix( vec3( 0.82, 0.53, 0.31 ), look.rgb, min( 4.0 * k, 1.0 ) );
		vFade = 0.75 * smoothstep( 10.0, 35.0, length( mvPosition.xyz ) );
	}
	if ( vKind >= ${SMOKE} ) vFade *= 0.6 * smoothstep( 0.0, 0.12, k ) * ( 1.0 - k );
	vec2 along = vec2( 1.0, 0.0 );
	float longer = 0.0;
	if ( streak ) { // drawn out the way it flies, as seen
		vec2 v = ( viewMatrix * vec4( go.xyz, 0.0 ) ).xy;
		longer = length( v ) * ( vKind == ${EMBER} ? 1.0 : 0.05 * exp( -form.z * t ) );
		if ( longer > 0.0 ) along = normalize( v );
	} else {
		float turn = look.w * 40.0 + ( look.w - 0.5 ) * k;
		along = vec2( cos( turn ), sin( turn ) );
	}
	// (Every puff its own piece of the noise.)
	vNoise = position.xy * 0.3 + fract( look.w * vec2( 17.0, 91.0 ) );
	mvPosition.xy += along * position.x * ( r + longer ) + vec2( -along.y, along.x ) * position.y * r;
	gl_Position = projectionMatrix * mvPosition;
	// Its depth is as if nearer by its size, so walls it's on don't cut it off in a line.
	vec4 nearer = projectionMatrix * vec4( mvPosition.xy, mvPosition.z + min( r, -0.5 * mvPosition.z ), 1.0 );
	gl_Position.z = nearer.z / nearer.w * gl_Position.w;
	if ( k < 0.0 || k >= 1.0 || vFade < 0.03 ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 ); // not there, or too faint to see (such smoke by the camera cost 1 ms): outside the picture
	#include <fog_vertex>
}`;

const FRAGMENT = `
uniform sampler2D noise;
varying vec2 vAt, vNoise;
varying vec4 vLook;
varying float vFade;
flat varying int vKind;
#include <fog_pars_fragment>
void main() {
	float d = length( vAt ), k = vLook.w, heat, a;
	if ( d >= 1.0 ) discard;
#ifdef SMOKY
	bool soft = vKind == ${TRAIL}; // (so its puffs join up)
	float body = ( soft ? 2.0 : 3.0 ) * ( texture2D( noise, vNoise + 0.04 * k ).r - 0.5 ) + 0.9 - d * d;
	gl_FragColor = vec4( vLook.rgb, vFade * smoothstep( 0.0, 0.8, body ) * smoothstep( 1.0, soft ? 0.3 : 0.6, d ) );
#else
	if ( vKind == ${PUFF} ) {
		// Burns out from its edges and its thin parts, through red to soot.
		float body = 3.2 * ( texture2D( noise, vNoise + 0.06 * k ).r - 0.5 ) + 0.9 - 0.9 * d * d - 0.9 * k * k;
		a = smoothstep( 0.0, 0.4, body ) * smoothstep( 1.0, 0.7, d ) * smoothstep( 1.0, 0.6, k );
		heat = ( 0.2 + body ) * ( 1.0 - k ) * ( 1.0 - 0.7 * k );
	} else if ( vKind == ${RING} ) {
		a = smoothstep( 0.7, 0.93, d ) * smoothstep( 1.0, 0.93, d ) * ( 1.0 - k );
		heat = 0.75;
	} else {
		a = ( 1.0 - d ) * ( 1.0 - d ) * ( 1.0 - k * k );
		a = min( 1.0, a * 3.0 );
		heat = ( 0.5 + 0.55 * a ) * ( 1.0 - 0.35 * k );
	}
	if ( a * vFade < 0.01 ) discard;
	// (Never over 1: the tone mapping would turn orange pink.)
	gl_FragColor = vec4( mix( vLook.rgb * min( heat * 1.6, 1.0 ), mix( vLook.rgb, vec3( 1.0 ), vec3( 0.95, 0.75, 0.5 ) ), smoothstep( 0.5, 1.2, heat ) ), a * vFade );
#endif
	#include <fog_fragment>
}`;

// Cloudy noise that repeats: four layers, each twice as fine as the last.
function noiseTexture(size = 128) {
	const sum = new Float32Array(size * size);
	for (const [cells, weight] of [[4, 0.4], [8, 0.3], [16, 0.2], [32, 0.1]]) {
		const grid = Array.from({ length: cells * cells }, Math.random), smooth = t => t * t * (3 - 2 * t);
		for (let i = 0; i < sum.length; i++) {
			const x = (i % size) * cells / size, y = Math.floor(i / size) * cells / size, x0 = Math.floor(x), y0 = Math.floor(y);
			const g = (x, y) => grid[(y % cells) * cells + x % cells], lerp = THREE.MathUtils.lerp, u = smooth(x - x0);
			sum[i] += weight * lerp(lerp(g(x0, y0), g(x0 + 1, y0), u), lerp(g(x0, y0 + 1), g(x0 + 1, y0 + 1), u), smooth(y - y0));
		}
	}
	const t = new THREE.DataTexture(Uint8Array.from(sum, v => 255 * v), size, size, THREE.RedFormat);
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	t.magFilter = t.minFilter = THREE.LinearFilter;
	t.needsUpdate = true;
	return t;
}
