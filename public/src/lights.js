// Light on the level, without three.js lights (the headlight is the only one
// of those): the level's own lights, which stay where they are, and the
// moving ones, of explosions, shots and flares (effects.js) and of robots and
// powerups (main.js).
//
// The level's own: each wall whose texture gives off light (gamedata.json
// lighting) is a light a little way out from it, in the colour of the
// texture's bright parts, one for a segment's walls of the same texture; and
// each light placed in the level (its entities). A light falls in the
// segments it can see into: out through openings by straight lines, as far
// as it reaches, and not through shut doors (flood). Each segment has the
// list of the lights that fall in it. Their light on a wall is worked out at
// a grid of points across it (LUX each way) when the level loads, and again
// where a door has opened or shut, and kept in a picture the walls' shader
// reads, a square of it a wall (the light map). Worked out for every pixel
// instead, a segment's lights cost about 2 ms a frame on integrated graphics
// (of 5); this costs a lookup. A converted level's corners have its lamps'
// light in them already (settings.baked), so they keep only what the lights
// don't account for.
//
// The moving ones are worked out for every pixel, from uniforms (up to
// MOVING), on the walls of the segments each reaches (segBits): through open
// segments, by distance, so not through walls or shut doors.
//
// The falloff is three.js's point lights', from a soft core (SOFT), and, as
// the original, by distance only, not angle. Faces with the light more than
// BEHIND behind them take none. Only bumps go by angle, against the flat
// face's: brighter leaning toward the light, darker leaning away (the moving
// lights on a normal map's, or a deformed wall's, noise.js; the level's own
// on a deformed wall's only). The sum rolls off toward CEILING, keeping its
// colour; what's too bright for the screen, bloom.js eases in.
// Models (robots, the reactor) take one value for the whole model, the light
// where they are (lightAt; enemies.js), as the original did.
import * as THREE from 'three';
import { faceNormal, centroid } from './levelutil.js';
import { across } from './noise.js';

// The most moving lights drawn at once: each costs every pixel of wall it
// reaches. The brightest, as seen from the camera; the others' light goes to
// the nearest of those (fewest()).
const MOVING = 14;
const GIVE = 40; // units: a moving light left out gives less the further off, and from here on none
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
// The most of this light a surface takes, as a share of its own colour
// (1: as bright again as the texture itself), approached smoothly: light
// well under it is as it was. Models' is lower: they're lit all over by one
// value, and would go flat.
const CEILING = 5, MODEL_CEILING = 0.95;
// A texture's light: its power for each unit of its lighting, on a wall a
// texture across (20 units each way); how far out from the wall it is, at
// most; how far it reaches, by its power (REACH x its square root, between
// the two FAR); and how much paler than the texture's bright parts it is
// (0: their colour; 1: white).
const GLOW = 200, OUT = 5, REACH = 4.8, FAR = [30, 110], PALE = 0.3;
const STEP = 30; // units: moving lights' reach is worked out to the next of these
const LUX = 6; // the light map's squares across a wall (noise.js GRID: a deformed wall's points are its own)

// The level's own light (the corners' and the lights'; textures' glow too:
// world.js), all of it scaled by this: every shader shares the uniform (1: as
// built; the self-destruct dims it, main.js).
export const mapLight = { value: 1 };

const table = (data, width, height, format, type) => Object.assign(new THREE.DataTexture(data, width, height, format, type), { needsUpdate: true });
// The light map: `width` x `height`, dark.
function lightMap(width, height) {
	const map = table(new Uint16Array(width * height * 4), width, height, THREE.RGBAFormat, THREE.HalfFloatType);
	map.magFilter = map.minFilter = THREE.LinearFilter;
	return map;
}
// Shared by every patched material: the moving lights' position (in view
// space, as the shader works) and 1 / reach², colour (times power) and decay
// (1 or 2), how many are in use and which reach everywhere (those in no
// segment); which reach each segment; and the light map.
const uniforms = {
	dynCount: { value: 0 }, dynAll: { value: 0 },
	dynPos: { value: Array.from({ length: MOVING }, () => new THREE.Vector4()) },
	dynCol: { value: Array.from({ length: MOVING }, () => new THREE.Vector4()) },
	segBits: { value: table(new Uint32Array(256), 256, 1, THREE.RedIntegerFormat, THREE.UnsignedIntType) },
	ownMap: { value: lightMap(1, 1) },
	mapLight,
};

// For the walls' and doors' Lambert materials, in onBeforeCompile. The moving
// lights are added as direct light, worked out per pixel from the shader's
// own view-space position and (unit) normals, the flat face's (the vertices'
// `face`) and the bumps', on the walls of segments they reach (the vertices'
// `seg`). ownLight() is the level's own lights' there (the vertices' `lm`,
// their place in the light map), for world.js to add.
export function lightShader(shader) {
	Object.assign(shader.uniforms, uniforms);
	shader.vertexShader = shader.vertexShader
		.replace('#include <common>', '#include <common>\nattribute vec3 face;\nattribute vec2 lm;\nattribute float seg;\nvarying vec3 vFace;\nvarying vec2 vLm;\nvarying float vSeg;')
		.replace('#include <project_vertex>', '#include <project_vertex>\nvFace = normalMatrix * face;\nvLm = lm;\nvSeg = seg;');
	shader.fragmentShader = shader.fragmentShader
		.replace('#include <lights_pars_begin>', `#include <lights_pars_begin>
uniform highp usampler2D segBits; // each segment's: the moving lights that reach it, a bit each
uniform sampler2D ownMap;
uniform int dynCount;
uniform uint dynAll;
uniform vec4 dynPos[${MOVING}];
uniform vec4 dynCol[${MOVING}];
uniform float mapLight;
varying vec3 vFace;
varying vec2 vLm;
varying float vSeg; // (the same at a quad's corners. Not flat: that costs a third of a millisecond a frame on integrated graphics)
vec3 ownLight() { return texture2D( ownMap, vLm ).rgb; }
vec3 movingLight( vec3 p, vec3 n, vec3 bump ) {
	vec3 sum = vec3( 0.0 );
	if ( dynCount == 0 ) return sum;
	vec3 lean = ${BUMP.toFixed(2)} * ( bump - n );
	int seg = int( vSeg + 0.5 );
	uint bits = texelFetch( segBits, ivec2( seg & 255, seg >> 8 ), 0 ).r | dynAll;
	for ( int i = 0; i < dynCount; i++ ) {
		if ( ( bits >> i & 1u ) == 0u ) continue;
		// One square root a light, as each costs every pixel: r = 1 / sqrt(d² + SOFT²)
		// does for the falloff, r^decay, and the bumps. t² = d² / reach².
		vec3 L = dynPos[i].xyz - p;
		float d2 = dot( L, L ), t2 = d2 * dynPos[i].w;
		if ( t2 >= 1.0 || dot( L, n ) < -${BEHIND.toFixed(2)} ) continue;
		float w = 1.0 - t2 * t2, r = inversesqrt( d2 + ${(SOFT * SOFT).toFixed(1)} );
		sum += dynCol[i].rgb * ( w * w * ( dynCol[i].w > 1.5 ? r * r : r ) * max( 0.0, 1.0 + dot( L, lean ) * r ) );
	}
	// The roll-off (as compress()), on its brightness: in units of the
	// surface's own colour (BRDF_Lambert divides by pi).
	float x = max( max( sum.r, sum.g ), sum.b ) / PI;
	if ( x > 1e-4 ) sum *= ${CEILING.toFixed(3)} * ( 1.0 - exp( -x / ${CEILING.toFixed(3)} ) ) / x;
	return sum;
}`)
		.replace('#include <lights_fragment_begin>', '#include <lights_fragment_begin>\nreflectedLight.directDiffuse += movingLight( geometryPosition, normalize( vFace ) * faceDirection, geometryNormal ) * BRDF_Lambert( material.diffuseColor );');
	if (!shader.fragmentShader.includes('+= movingLight(') || !shader.vertexShader.includes('vSeg = ')) console.warn('lights: shader not patched (three.js changed?)');
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// The segments a light at `p`, in segment `from`, falls in, as far as
// `range`: its own, and those it sees into through openings, one after
// another, each seen through what's left of the one before (the way
// main.js's visibleSegments walks them for the camera). shut(segment, side):
// nothing gets through there (a shut door); it hears of every such side the
// light gets to.
export function flood(level, from, p, range, shut = () => false) {
	const segs = level.segments, lit = new Set([from]), times = new Map(), queue = [[from, null]];
	for (let at = 0; at < queue.length; at++) {
		const [s, through] = queue[at], S = segs[s];
		for (let k = 0; k < 6; k++) {
			const n = S.neighbors[k], plane = S.planes[2 * k];
			// Out through sides that face away from it only (it's on their inner side).
			if (n < 0 || dot(plane, p) + plane[3] < -0.01) continue;
			let poly = S.sideCorners[k];
			if (through) {
				// What shows of this opening through the last: inside the planes from the light through its edges.
				const mid = centroid(through);
				for (let i = 0; i < through.length && poly.length > 2; i++) {
					let edge = cross(sub(through[i], p), sub(through[(i + 1) % through.length], p));
					if (dot(edge, sub(mid, p)) < 0) edge = edge.map(x => -x);
					poly = clip(poly, p, edge);
				}
				if (poly.length < 3 || area(poly) < 0.25) continue;
			}
			if (Math.min(...poly.map(c => apart(c, p)), apart(centroid(poly), p)) > range) continue;
			const key = s * 6 + k, seen = times.get(key) ?? 0;
			if (shut(s, k) || seen > 1) continue; // (twice at most: light may come to an opening two ways, each showing its own part)
			times.set(key, seen + 1);
			lit.add(n);
			queue.push([n, poly]);
		}
	}
	return lit;
}
// `poly` (corners in order) cut down to the side of the plane through `p` that `n` points to.
function clip(poly, p, n) {
	const out = [];
	poly.forEach((a, i) => {
		const b = poly[(i + 1) % poly.length], da = dot(sub(a, p), n), db = dot(sub(b, p), n);
		if (da >= 0) out.push(a);
		if (da * db < 0) out.push(a.map((x, j) => x + (b[j] - x) * da / (da - db)));
	});
	return out;
}
function area(poly) {
	const sum = [0, 0, 0];
	for (let i = 1; i + 1 < poly.length; i++) cross(sub(poly[i], poly[0]), sub(poly[i + 1], poly[0])).forEach((x, j) => { sum[j] += x; });
	return Math.hypot(...sum) / 2;
}

// The colour of the light a texture gives off (the brightest channel 1): its
// bright parts', from its image, made paler. null if it has none (an overlay
// that's all see-through, or no image). White where there's no page to draw
// it on.
const hues = new Map();
function hue(name, texture) {
	if (hues.has(name)) return hues.get(name);
	let c = [1, 1, 1];
	if (typeof document !== 'undefined') {
		c = null;
		if (!texture?.image) return c; // (not kept: it may load yet)
		let d = texture.image.data; // (one with see-through pixels is its pixels already: textures.js bleed)
		if (!d) {
			const size = 32, g = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d', { willReadFrequently: true });
			g.drawImage(texture.image, 0, 0, size, size);
			d = g.getImageData(0, 0, size, size).data;
		}
		const sum = [0, 0, 0];
		for (let i = 0; i < d.length; i += 4) {
			const bright = THREE.MathUtils.smoothstep(Math.max(d[i], d[i + 1], d[i + 2]) / 255, 0.35, 0.9) * d[i + 3] / 255; // (what blooms: world.js)
			for (let k = 0; k < 3; k++) sum[k] += bright * (d[i + k] / 255) ** 2.2;
		}
		if (Math.max(...sum) > 0) c = sum.map(x => x / Math.max(...sum) * (1 - PALE) + PALE);
	}
	hues.set(name, c);
	return c;
}

// The level's own lights: { at, segment, color (times power), range, decay;
// wall: it's a wall's }. `named`: its textures (name -> texture), for their
// colours.
export function levelLights(level, named = new Map()) {
	const by = new Map();
	for (const w of level.walls) {
		const scale = (level.settings?.lamps ?? 1) * (w.lamp ?? 1); // (the level's, and the side's own)
		const glows = [[w.texture, w.glow], [w.overlay, w.overlayGlow]].filter(([name, glow]) => glow * scale > 0 && hue(name, named.get(name)));
		if (!glows.length) continue;
		const c = w.corners, long = (a, b) => apart(c[a], c[b]), size = (long(0, 1) + long(3, 2)) * (long(1, 2) + long(0, 3)) / 4 / 400;
		const n = faceNormal(c), mid = centroid(c), out = Math.min(OUT, Math.max(0.5, dot(sub(level.segments[w.segment].center, mid), n)));
		const key = `${w.segment}|${w.texture}|${w.overlay}`, l = by.get(key) ?? { at: [0, 0, 0], segment: w.segment, color: [0, 0, 0], power: 0 };
		by.set(key, l);
		for (const [name, glow] of glows) {
			const power = GLOW * scale * glow * size;
			hue(name, named.get(name)).forEach((x, i) => { l.color[i] += x * power; });
			mid.forEach((x, i) => { l.at[i] += (x + n[i] * out) * power; });
			l.power += power;
		}
	}
	const lights = [...by.values()].map(l => ({
		at: l.at.map(x => x / l.power), segment: l.segment, color: l.color, decay: 2, wall: true,
		range: THREE.MathUtils.clamp(REACH * Math.sqrt(l.power), ...FAR),
	}));
	const c = new THREE.Color();
	for (const e of level.lights ?? []) {
		if (!(e.power > 0 && e.range > 0)) continue;
		c.set(e.color ?? '#ffffff');
		lights.push({ at: e.position, segment: e.segment, color: [c.r * e.power, c.g * e.power, c.b * e.power], range: e.range, decay: 2 });
	}
	// (One whose middle came out in another segment, or none: its walls face each other across a bend.)
	for (const l of lights) if (level.segmentAt(...l.at) !== l.segment) l.at = level.segments[l.segment].center.slice();
	return lights;
}

// The light of `lights` (the level's own) on a surface at `p`, as a share of
// its own colour: `face` the flat wall's normal, `n` the surface's there.
// Rolled off as the shader's.
function ownAt(lights, p, face, n) {
	const sum = [0, 0, 0];
	for (const l of lights) {
		const to = sub(l.at, p), far = dot(to, face);
		if (far < -BEHIND) continue;
		const d2 = dot(to, to), k = falloff(Math.sqrt(d2), l.range, l.decay) / Math.PI * Math.max(0, 1 + BUMP * (dot(to, n) - far) / Math.sqrt(d2 + SOFT * SOFT));
		for (let i = 0; i < 3; i++) sum[i] += l.color[i] * k;
	}
	const x = Math.max(...sum);
	return x > 1e-4 ? sum.map(c => c * CEILING * (1 - Math.exp(-x / CEILING)) / x) : sum;
}

export class Lighting {
	constructor() {
		this.src = []; // this frame's moving lights: { from (the position given), x, y, z, r, g, b, range, decay, seg }
		this.lights = []; // the level's own
		this.lists = []; // segment -> those that fall in it
		this.squares = []; // segment -> its walls' and door sides' squares of the light map: { q, x, y }
		this.sides = new Map(); // segment * 6 + side -> { segment, side, shut, lights }: the openings that can be shut, and the lights that get to them
		this.blocked = null; // (segment, side) -> nothing's seen through it now (main.js: the doors' and rocks'); till it's set, as the level starts
		this._near = new Map();
		this._c = new THREE.Color();
		this._view = new THREE.Frustum();
		this._m = new THREE.Matrix4();
		this._sphere = new THREE.Sphere();
		this._eye = new THREE.Vector3();
		this._p = new THREE.Vector3();
	}

	// The level's own lights, before its walls are built (world.js): where
	// each falls, and the light map, each wall's and door side's place in it
	// (its `lm`: where its first corner is and how far across, for world.js).
	load(level, named) {
		const segs = level.segments, lights = this.lights = levelLights(level, named);
		const quads = [...level.walls, ...level.doors.flatMap(d => d.sides)];
		this.level = level;
		this.blocked = null;
		this._near.clear();
		this.radius = segs.map(s => Math.max(...s.corners.map(c => apart(c, s.center))));
		this.sides.clear();
		const closes = (s, k) => { this.sides.set(s * 6 + k, { segment: s, side: k, shut: true, lights: new Set() }); };
		for (const [key, id] of level.doorAt) if (['door', 'blastable'].includes(level.doors[id].type)) closes(Math.floor(key / 6), key % 6);
		for (const s of segs) s.neighbors.forEach((to, k) => { if (to >= 0 && (s.fill || segs[to].fill)) closes(s.id, k); });
		if (level.settings?.baked) {
			// (With every door open: what's behind one keeps none of a lamp's light for when it's shut.)
			const lists = segs.map(() => []);
			for (const l of lights) for (const s of flood(level, l.segment, l.at, l.range)) lists[s].push(l);
			for (const w of quads) {
				const list = lists[w.segment], face = faceNormal(w.corners), lit = new Map(); // (a deformed wall's quads share their corners)
				if (list.length) for (const q of [w, ...w.patch ?? []]) if (q.light) q.light = q.light.map((x, i) => {
					const c = q.corners[i];
					if (!lit.has(c)) lit.set(c, Math.max(...ownAt(list, c, face, face)));
					return Math.max(0, x - lit.get(c));
				});
			}
		}
		this.lists = segs.map(() => []);
		for (const l of lights) this._flood(l);
		// (The first square stays dark: for what has no place in the map, rock faces.)
		const n = LUX + 1, wide = Math.ceil(Math.sqrt(quads.length + 1)), width = wide * n, height = Math.ceil((quads.length + 1) / wide) * n;
		this.squares = segs.map(() => []);
		quads.forEach((q, i) => {
			const x = (i + 1) % wide * n, y = Math.floor((i + 1) / wide) * n;
			q.lm = [(x + 0.5) / width, (y + 0.5) / height, LUX / width, LUX / height];
			this.squares[q.segment].push({ q, x, y });
		});
		uniforms.ownMap.value.dispose();
		uniforms.ownMap.value = this.map = lightMap(width, height);
		this._bake(this.squares.keys());
		uniforms.segBits.value.dispose();
		this.bits = new Uint32Array(Math.ceil(Math.max(segs.length, 1) / 256) * 256);
		uniforms.segBits.value = table(this.bits, 256, this.bits.length / 256, THREE.RedIntegerFormat, THREE.UnsignedIntType);
	}

	// Light `l` falls where it does now: in its segments' lists (`dirty`: those it left or came to).
	_flood(l, dirty = null) {
		const was = l.segments ?? new Set();
		for (const side of l.sides ?? []) side.lights.delete(l);
		l.sides = [];
		l.segments = flood(this.level, l.segment, l.at, l.range, (s, k) => {
			const side = this.sides.get(s * 6 + k);
			if (!side) return false;
			side.lights.add(l);
			l.sides.push(side);
			return side.shut;
		});
		for (const s of was) if (!l.segments.has(s)) { this.lists[s] = this.lists[s].filter(o => o !== l); dirty?.add(s); }
		for (const s of l.segments) if (!was.has(s)) { this.lists[s].push(l); dirty?.add(s); }
	}

	// The light map's squares of segments `which`, by their lists.
	_bake(which) {
		const { data, width } = this.map.image;
		for (const s of which) for (const { q, x, y } of this.squares[s]) {
			const list = this.lists[s], parts = q.patch ?? [q], g = Math.sqrt(parts.length), face = faceNormal(q.corners);
			for (let j = 0; j <= LUX; j++) for (let i = 0; i <= LUX; i++) {
				const u = i / LUX * g, v = j / LUX * g, a = Math.min(g - 1, Math.floor(u)), b = Math.min(g - 1, Math.floor(v)), part = parts[b * g + a];
				let n = face;
				if (part.normals) { n = across(part.normals, u - a, v - b); const long = Math.hypot(...n); n = n.map(c => c / long); }
				const light = list.length ? ownAt(list, across(part.corners, u - a, v - b), face, n) : [0, 0, 0];
				for (let k = 0; k < 3; k++) data[((y + j) * width + x + i) * 4 + k] = THREE.DataUtils.toHalfFloat(light[k]);
			}
		}
		this.map.needsUpdate = true;
	}

	// The level's own lights' light on a surface at `p` facing `n`, seen from
	// segment `seg`: for what has no place in the light map (rock.js).
	on(seg, p, n) { return ownAt(this.lists[seg] ?? [], p, n, n); }

	// Each frame: the openings that have shut or opened since (doors, rock
	// blasted away). The lights that get to them fall where they now do, and
	// the moving ones' reach is worked out again.
	doors() {
		if (!this.blocked) return;
		const lights = new Set();
		for (const side of this.sides.values()) {
			const shut = this.blocked(side.segment, side.side);
			if (shut === side.shut) continue;
			side.shut = shut;
			for (const l of side.lights) lights.add(l);
			this._near.clear();
		}
		if (!lights.size) return;
		const dirty = new Set();
		for (const l of lights) this._flood(l, dirty);
		this._bake(dirty);
	}

	// The segments a moving light in segment `seg` may reach, `range` units
	// off: those open to it (not through shut doors) and near enough, and the
	// rock at their sides (its faces are drawn as its own segment's). Kept
	// till a door moves.
	near(seg, range) {
		const far = Math.ceil(range / STEP) * STEP, key = seg * 64 + far / STEP;
		let out = this._near.get(key);
		if (!out) {
			const segs = this.level.segments, seen = new Set([seg]), rock = new Set();
			out = [seg];
			for (let at = 0; at < out.length; at++) {
				const s = out[at];
				segs[s].neighbors.forEach((n, k) => {
					if (n < 0 || seen.has(n)) return;
					if (this.sides.get(s * 6 + k)?.shut) { if (segs[n].fill) rock.add(n); return; }
					seen.add(n);
					if (apart(segs[n].center, segs[seg].center) - this.radius[n] - this.radius[seg] <= far) out.push(n);
				});
			}
			out.push(...rock);
			this._near.set(key, out);
		}
		return out;
	}

	// Each frame, before drawing. `lights`: { position, color (THREE.Color),
	// intensity, distance, decay } (effects.js); `objects`: robots and
	// powerups giving off light, { position, power, color, visible, segment }
	// (main.js), each reaching `objectRange`; only visible ones (in segments
	// open to the ship's) count. Only lights whose reach comes into `camera`'s
	// view are drawn (all of them still light the robots: lightAt).
	update(lights, objects, objectRange, camera) {
		const src = this.src, level = this.level;
		src.length = 0;
		if (!level) return;
		this.doors();
		for (const l of lights) {
			if (!(l.intensity > 0)) continue;
			l.segment = level.trackSegment(l.segment ?? -1, l.position.x, l.position.y, l.position.z);
			src.push(this._src(l.position, l.color, l.intensity, l.distance, l.decay, l.segment));
		}
		for (const o of objects) if (o.visible) src.push(this._src(o.position, this._c.set(o.color), o.power, objectRange, 2, o.segment ?? -1));
		camera.updateMatrixWorld();
		this._view.setFromProjectionMatrix(this._m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
		const eye = this._eye.setFromMatrixPosition(camera.matrixWorld), sphere = this._sphere;
		let use = merged(src).filter(L => this._view.intersectsSphere(sphere.set(sphere.center.set(L.x, L.y, L.z), L.range)));
		if (use.length > MOVING) use = fewest(use, eye);
		const bits = this.bits;
		if (use.length || this.drawn) {
			bits.fill(0);
			uniforms.segBits.value.needsUpdate = true;
		}
		let all = 0;
		use.forEach((L, i) => {
			const p = this._p.set(L.x, L.y, L.z).applyMatrix4(camera.matrixWorldInverse); // (into view space)
			uniforms.dynPos.value[i].set(p.x, p.y, p.z, 1 / (L.range * L.range));
			uniforms.dynCol.value[i].set(L.r, L.g, L.b, L.decay);
			if (L.seg < 0) all |= 1 << i;
			else for (const s of this.near(L.seg, L.range)) bits[s] |= 1 << i;
		});
		uniforms.dynAll.value = all;
		uniforms.dynCount.value = this.drawn = use.length; // (drawn: for checking)
	}

	// The light at `p`, in segment `seg` (this frame's moving lights, and the
	// segment's own), into `out` (a THREE.Color), as a surface facing it would
	// take it in: for lighting a model as a whole. Not its own light: one given
	// with this same position object. Rolled off as the walls' light is,
	// toward MODEL_CEILING.
	lightAt(p, out, seg = -1) {
		out.setRGB(0, 0, 0);
		for (const L of this.src) {
			if (L.from === p) continue;
			const k = falloff(Math.hypot(L.x - p.x, L.y - p.y, L.z - p.z), L.range, L.decay) / Math.PI;
			out.r += L.r * k; out.g += L.g * k; out.b += L.b * k;
		}
		for (const l of this.lists[seg] ?? []) {
			const k = falloff(Math.hypot(l.at[0] - p.x, l.at[1] - p.y, l.at[2] - p.z), l.range, l.decay) / Math.PI * mapLight.value;
			out.r += l.color[0] * k; out.g += l.color[1] * k; out.b += l.color[2] * k;
		}
		return compress(out);
	}

	_src(p, color, power, range, decay, seg) {
		return { from: p, x: p.x, y: p.y, z: p.z, r: color.r * power, g: color.g * power, b: color.b * power, range, decay, seg };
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

// The MOVING brightest of `lights` from `eye`, given the others' light.
// They stay where they are, so nothing on the walls jumps.
function fewest(lights, eye) {
	const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
	for (const L of lights) L.seen = L.k * falloff(apart(L, eye), Infinity, L.decay);
	lights.sort((a, b) => b.seen - a.seen);
	const kept = lights.slice(0, MOVING);
	for (const L of lights.slice(MOVING)) {
		let to = null, near = GIVE;
		for (const K of kept) if (K.decay === L.decay && apart(K, L) < near) { to = K; near = apart(K, L); }
		const k = 1 - near / GIVE; // (less from further off, or it makes a hot spot)
		if (to) { to.r += L.r * k; to.g += L.g * k; to.b += L.b * k; }
	}
	return kept;
}

// The shader's falloff (three.js's getDistanceAttenuation, from the soft core): none from `range` on.
function falloff(d, range, decay) {
	const t = d / range, w = 1 - t * t * t * t;
	return t < 1 ? w * w / Math.max(Math.pow(d * d + SOFT * SOFT, decay / 2), 0.01) : 0;
}

// Models' roll-off: light `c` (in units of a surface's own
// colour) scaled so its brightest channel x becomes MODEL_CEILING * (1 - e^(-x / MODEL_CEILING)):
// about x while small, never past it. The colour stays.
function compress(c) {
	const x = Math.max(c.r, c.g, c.b);
	if (x > 1e-4) c.multiplyScalar(MODEL_CEILING * (1 - Math.exp(-x / MODEL_CEILING)) / x);
	return c;
}
