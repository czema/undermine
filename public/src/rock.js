// Blastable segments: tunnels filled with rock that the right weapon opens.
//
// A level marks one with segment type 2 (rdl.js SEG_BLAST: "repair" in
// editors). What opens it is marked on an opening, the face to blast: an
// illusion wall there, with the texture of one of the rocks (ROCK). One is
// enough for a whole tunnel or region: segments without take the nearest's.
// Its open sides look like that rock until it's open: where it's shot, the
// whole side wears back, unevenly, and at 1 in all it bursts. What's inside
// (a powerup) shows as the rock wears past it. Its walls are the level's own,
// of any texture; inside a region it may have none.
//
// Solo only so far (room.js): online they're open from the start.
import * as THREE from 'three';
import { centroid, faceNormal } from './levelutil.js';
import { simplex } from './noise.js';
import { quadMesh, levelMaterial } from './world.js';
import { SEG_BLAST, SIDE_VERTS } from './rdl.js';

const LASERS = n => ({ 0: n, 1: n, 2: n, 3: n });
const QUAD = 1.5; // (a quad laser's bolts open this much more each)
const SPREADFIRE = 12, VULCAN = 11, PLASMA = 13, FUSION = 14; // (gamedata.json weapon ids)
// By texture: what a bolt of each weapon opens of it, and its dust's colour.
export const ROCK = {
	rock187: { bolts: { ...LASERS(1 / 9), [SPREADFIRE]: 1 / 6 }, dust: 0xffa030 },
	rock177: { bolts: { [VULCAN]: 1 / 20 }, dust: 0x8090c0 }, // (a second's fire)
	rock254: { bolts: { [PLASMA]: 1 / 6 }, dust: 0x90a060 },
	rock131: { bolts: { [FUSION]: 1 / 2 }, dust: 0xa088b0 }, // and as much of the one beyond
};
const GRID = 6;                  // a side is this many squares across
const DEPTH = 0.9, UNEVEN = 0.3; // how far in it wears before it bursts (well past a powerup in the middle), some of it this much more or less
const HEAT = 0.12, COOL = 2;     // it glows this much more with each hit (1: all it ever does), and cools in this many seconds
const DARKER = 0.4;              // the baked light lost at the far end
const GLIMPSE = 0.2;             // a side worn this far can be seen into
const LUMPS = 0.3;               // how close together the uneven spots are (simplex's frequency)
const TILE = 20;                 // units a texture spans
const TRIS = GRID * GRID * 2;

const vec = a => new THREE.Vector3(...a);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lerp = (a, b, t) => Array.isArray(a) ? a.map((x, i) => x + (b[i] - x) * t) : a + (b - a) * t;
const across = (c, u, v) => lerp(lerp(c[0], c[1], u), lerp(c[3], c[2], u), v); // (between four corners, u and v 0 to 1)
// A segment's three directions, each by the sides at its ends, and where along them each corner of each side is (0 or 1).
const AXES = [[0, 2], [1, 3], [4, 5]], SIDE_ATS = SIDE_VERTS.map(vs => vs.map(v => AXES.map(ends => +SIDE_VERTS[ends[1]].includes(v))));
const within = (c, [x, y, z]) => lerp(across([c[0], c[1], c[3], c[2]], x, y), across([c[4], c[5], c[7], c[6]], x, y), z);
const key = p => p.map(x => Math.round(x * 100)).join(',');

// Each blastable segment's rock: segment id -> { texture, ...ROCK[texture] }.
export function rockKinds({ segments }) {
	const kinds = new Map();
	for (const s of segments) { const texture = s.marks?.find(t => ROCK[t]); if (texture) kinds.set(s.id, { texture, ...ROCK[texture] }); }
	for (const [id, kind] of kinds) for (const n of segments[id].neighbors) if (segments[n]?.special === SEG_BLAST && !kinds.has(n)) kinds.set(n, kind); // (on to those added)
	return kinds;
}

export class Rocks {
	// `named`: level textures by name.
	constructor(level, world, named, { effects, sfx, headless }) {
		Object.assign(this, { level, world, effects, sfx });
		this.group = new THREE.Group();
		this.list = [];
		this.sides = [];    // every open side of each, TRIS triangles each from this.first
		this.onOpen = null; // (set by main.js)
		const light = new Map(); // corner -> the baked light there
		for (const w of level.walls) w.corners.forEach((p, i) => { const k = key(p); light.set(k, [...light.get(k) ?? [], w.light?.[i] ?? 0]); });
		const lightAt = p => { const l = light.get(key(p)) ?? [0]; return l.reduce((a, b) => a + b) / l.length; };
		const kinds = rockKinds(level), unmarked = level.segments.filter(s => s.special === SEG_BLAST && !kinds.has(s.id));
		if (unmarked.length) console.warn(`blastable, but nothing says with what (no illusion with a rock texture on an opening), so left open: segments ${unmarked.map(s => s.id).join(', ')}`);
		for (const [id, kind] of kinds) {
			const seg = level.segments[id];
			const r = seg.rock = { seg, ...kind, worn: [0, 0, 0, 0, 0, 0], heat: 0, sides: [], mesh: null };
			r.cube = []; // (its corners, as within takes them)
			SIDE_ATS.forEach((ats, k) => ats.forEach(([x, y, z], i) => { r.cube[x + 2 * y + 4 * z] = seg.sideCorners[k][i]; }));
			seg.neighbors.forEach((n, k) => { if (n >= 0) r.sides.push(this._side(r, k, lightAt)); });
			if (!headless) {
				r.mesh = quadMesh([], levelMaterial(named.get(kind.texture)));
				r.mesh.material.side = THREE.DoubleSide;
				this.group.add(r.mesh);
			}
			this.list.push(r);
			this.sides.push(...r.sides);
		}
		this.first = world.grow(this.sides.flatMap(s => Array(TRIS).fill(s.r.cube.flat())));
		for (const r of this.list) this._shape(r);
	}

	// Open side `k` of rock `r`: its points, by where they are in the segment
	// (0 to 1 along each of AXES), and its squares.
	_side(r, k, lightAt) {
		const { sideCorners, center } = r.seg, mid = centroid(sideCorners[k]), n = faceNormal(sideCorners[k]);
		const inward = n[0] * (center[0] - mid[0]) + n[1] * (center[1] - mid[1]) + n[2] * (center[2] - mid[2]) > 0;
		const turn = c => inward ? [...c].reverse() : c, near = turn(sideCorners[k]), ats = turn(SIDE_ATS[k]); // (it faces out)
		const axis = AXES.findIndex(ends => ends.includes(k)), far = ats.map(at => within(r.cube, at.map((x, a) => a === axis ? 1 - x : x)));
		const w = dist(near[0], near[1]) / TILE, h = dist(near[1], near[2]) / TILE, [la, lb] = [near, far].map(c => c.map(lightAt));
		const points = [], squares = [], at = (i, j) => j * (GRID + 1) + i;
		for (let j = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++) {
			const [u, v] = [i / GRID, j / GRID];
			points.push({ at: across(ats, u, v), light: [across(la, u, v), across(lb, u, v) * (1 - DARKER)] });
			if (i < GRID && j < GRID) squares.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
		}
		return { r, k, points, squares, uvAt: at => [[1, w], [3, h]].map(([i, size]) => size * at.reduce((sum, x, a) => sum + (x - ats[0][a]) * (ats[i][a] - ats[0][a]), 0)) };
	}

	// How far in rock `r` has worn from its side `k` (0 to 1), at `at`. How
	// uneven goes by where in the world that is: rocks side by side, as worn, meet.
	_depth(r, k, at) {
		if (!r.worn[k]) return 0;
		const axis = AXES.findIndex(ends => ends.includes(k)), p = within(r.cube, at.map((x, a) => a === axis ? AXES[axis].indexOf(k) : x));
		return Math.min(1, DEPTH * r.worn[k] * (1 + UNEVEN * simplex(...p.map(x => x * LUMPS))));
	}

	// Can't be flown through: rock on either side of side `k` of segment `seg`.
	blocks(seg, k) {
		const s = this.level.segments;
		return !!(s[seg].rock || s[s[seg].neighbors[k]]?.rock);
	}

	// Nor seen through, till the rock's worn enough there.
	blocksSight(seg, k) {
		const s = this.level.segments, n = s[s[seg].neighbors[k]], solid = (r, side) => !!r && r.worn[side] < GLIMPSE;
		return solid(s[seg].rock, k) || solid(n?.rock, n?.neighbors.indexOf(seg));
	}

	// Side `k` of rock `r` can be got at: what's behind it is open, or worn (in a region, it's bared as that wears back).
	_exposed({ r, k }) { const n = this.level.segments[r.seg.neighbors[k]].rock; return !!r.seg.rock && (!n || n.worn.some(x => x)); }

	// Shot `p` hit collision triangle `tri` at `at`: every rock it touches wears.
	shot(tri, p, at) {
		if (p.owner !== 'player') return;
		const hits = new Map(), hit = this.sides[Math.floor((tri - this.first) / TRIS)]; // (hits: rock -> the side it wears from)
		if (hit) hits.set(hit.r, hit.k);
		// (The walls around a rock, bared as it wears back, count as it.)
		const bared = this.level.segments[this.world.wallOfTri(tri)?.segment]?.rock;
		if (bared) hits.set(bared, bared.worn.indexOf(Math.max(...bared.worn)));
		this.sides.forEach((s, i) => {
			if (hits.has(s.r) || !s.r.bolts[p.weapon] || !this._exposed(s)) return;
			for (let t = this.first + i * TRIS, end = t + TRIS; t < end; t++) if (this.world.distanceToTriangle(at.x, at.y, at.z, t) <= p.radius) { hits.set(s.r, s.k); return; }
		});
		for (const [r] of hits) this.effects.sparks(at, p.vel.clone().normalize().negate(), r.dust, 5, 25);
		if (p.weapon === FUSION) for (const [r, k] of [...hits]) {
			const n = r.bolts[FUSION] && this._beyond(r.seg, k, p.vel);
			if (n?.rock?.bolts[FUSION] && !hits.has(n.rock)) hits.set(n.rock, n.neighbors.indexOf(r.seg.id));
		}
		for (const [r, k] of hits) if (r.bolts[p.weapon]) this._wear(r, k, r.bolts[p.weapon] * (p.weapon in LASERS() && p.ship?.quad ? QUAD : 1));
	}

	// The segment a bolt going along `vel` comes to through `seg`, in by side `k`.
	_beyond(seg, k, vel) {
		let best = null, most = 0;
		seg.neighbors.forEach((n, j) => {
			const h = n >= 0 && j !== k ? vec(centroid(seg.sideCorners[j])).sub(vec(seg.center)).normalize().dot(vel) : 0;
			if (h > most) { best = this.level.segments[n]; most = h; }
		});
		return best;
	}

	_wear(r, k, amount) {
		r.worn[k] += amount;
		r.heat = Math.min(1, r.heat + HEAT);
		if (!this._worn(r)) { this._shape(r); this._around(r); return; }
		this._open(r);
		const { center, sideCorners } = r.seg;
		for (let i = 0; i < 3; i++) this.effects.playClip(0, vec(lerp(across(sideCorners[k], Math.random(), Math.random()), center, 0.3 + Math.random() * 0.7)), 4 + Math.random() * 3, true);
		this.sfx.play('wallExplode', vec(center));
	}

	_worn(r) { return r.worn.reduce((a, b) => a + b) > 1 - 1e-6; }

	_open(r) {
		r.seg.rock = null;
		this._shape(r);
		this._around(r);
		this.onOpen?.();
	}

	// The rocks beside `r`, whose sides toward it may show now.
	_around(r) { for (const n of r.seg.neighbors) if (this.level.segments[n]?.rock) this._shape(this.level.segments[n].rock); }

	// The rock as it is now, drawn and solid: the sides that can be got at.
	_shape(r) {
		const quads = [];
		for (const s of r.sides) {
			const shown = this._exposed(s), first = this.first + this.sides.indexOf(s) * TRIS;
			// Each point where the rock left is: worn back from this side, and from those around it (or a thin wall of it would stay in front of them).
			const points = s.points.map(({ at, light }) => {
				const now = at.map((x, a) => { const [lo, hi] = AXES[a].map(k => this._depth(r, k, at)); return lo + Math.max(0, 1 - lo - hi) * x; });
				return { corner: within(r.cube, now), uv: s.uvAt(now), light: lerp(...light, this._depth(r, s.k, at)) };
			});
			s.squares.forEach((sq, q) => {
				const c = sq.map(i => points[i].corner);
				this.world.moveTriangle(first + q * 2, c[0], c[1], c[2]);
				this.world.moveTriangle(first + q * 2 + 1, c[0], c[2], c[3]);
				if (shown) quads.push({ corners: c, uvs: sq.map(i => points[i].uv), light: sq.map(i => points[i].light) });
				else for (const t of [0, 1]) this.world.setEnabled(first + q * 2 + t, false);
			});
		}
		if (!r.mesh) return;
		r.mesh.geometry.dispose();
		r.mesh.geometry = quadMesh(quads, r.mesh.material).geometry;
		r.mesh.visible = quads.length > 0;
	}

	// Rock that's been shot glows a little, orange, and cools.
	update(dt) {
		for (const r of this.list) {
			if (!r.heat || !r.mesh) continue;
			const h = r.heat = Math.max(0, r.heat - dt / COOL);
			r.mesh.material.color.setRGB(1 + 0.4 * h, 1 - 0.25 * h, 1 - 0.55 * h);
			r.mesh.material.userData.u.glow.value = 0.45 * h; // (seen in the dark)
		}
	}

	// For a saved game: [segment, how worn each side is], of those shot at.
	save() { return this.list.filter(r => r.worn.some(x => x)).map(r => [r.seg.id, r.worn]); }

	restore(saved) {
		for (const [id, worn] of saved) {
			const r = this.level.segments[id]?.rock;
			if (!r) continue;
			r.worn = [...worn];
			if (this._worn(r)) this._open(r); else { this._shape(r); this._around(r); }
		}
	}
}
