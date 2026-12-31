// Walls deformed by noise, once, as the level loads: what's drawn, hit and
// seen past is the same shape, on the server too.
//
// A wall's `noise` (data.js: its side's own, or its texture's) is
// { amplitude: about the farthest it moves, in units, frequency: how close
// its bumps are, about 1 / the units between them }. Its patch is GRID x GRID
// quads, each point moved mostly in or out (so a tunnel's sides pinch or swell
// together), and some any way at all. How far
// goes by where in the world it is, and "out" by all the walls that meet
// there: walls that share a point move it the same way, so no cracks open.
// Along an edge the walls sharing it must agree: the least amplitude of
// theirs, and none beside a wall with no noise (or another frequency), a door
// or a blastable rock.
//
// A segment's `round` (the curve's radius, in units) rounds its corners: its
// walls bend toward each other where they meet, as a tube's do, before any
// noise. A point goes to the nearest place the walls leave once each is moved
// in by the radius, then back out by the radius toward where it was: a wall's
// middle stays, a corner's edge comes onto the curve, a corner of three onto a
// ball. Each corner of a wall has a radius, eased across the wall: the
// segments that draw that corner agree where it goes, or it stays (0: beside
// a door, a plain wall or a branch, the curve comes to a square corner there).
import { faceNormal, triNormal, centroid, mulberry32 } from './levelutil.js';
import { SEG_BLAST } from './level.js';

const ROUND = 0.95; // a radius is at most this much of the way from a segment's middle to its nearest wall
const GRID = 6;     // the same for every wall, so their edges' points meet
const EASE = 0.4;   // of the wall's width: how soon it's at full height from a lower edge
const OUT = 0.75, SIDEWAYS = 0.3; // how much of the amplitude goes in and out, and any way (along each axis)
const TOGETHER = 0.75; // in and out goes by the noise this far toward the segment's middle, so facing walls pinch and swell together (1: exactly)
const SHIP = 5.5;   // from a segment's middle, walls coming in leave about this much (the ship's radius, and some)
const SMOOTH = 0.5; // walls meeting at less than 60 degrees (cosine) are shaded as one surface

// 3D simplex noise, -1 to 1 (Gustavson's, but reaching 0.5: his 0.6 has small jumps). Plain arithmetic only: the same in every browser and on the server.
const PERM = Array.from({ length: 256 }, (_, i) => i), rand = mulberry32(1);
for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [PERM[i], PERM[j]] = [PERM[j], PERM[i]]; }
const perm = i => PERM[i & 255];
const GRAD = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]];
export function simplex(x, y, z) {
	const s = (x + y + z) / 3, i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s), t = (i + j + k) / 6;
	const a = x - i + t, b = y - j + t, c = z - k + t;
	// The corners of the simplex it's in: steps along the axes, the largest first.
	const X = a >= b, Y = b >= c, Z = a >= c;
	const corner = (p, q, r, n) => {
		const u = a - p + n / 6, v = b - q + n / 6, w = c - r + n / 6, f = 0.5 - u * u - v * v - w * w;
		if (f <= 0) return 0;
		const g = GRAD[perm(i + p + perm(j + q + perm(k + r))) % 12];
		return f * f * f * f * (g[0] * u + g[1] * v + g[2] * w);
	};
	return 76 * (corner(0, 0, 0, 0) + corner(+(X && Z), +(!X && Y), +(!Z && !Y), 1) + corner(+(X || Z), +(!X || Y), +(!Z || !Y), 2) + corner(1, 1, 1, 3));
}

const lerp = (a, b, t) => a + (b - a) * t;
export const mix = (a, b, c, d, u, v) => lerp(lerp(a, b, u), lerp(d, c, u), v); // (between four corners)
export const across = ([a, b, c, d], u, v) => [mix(a[0], b[0], c[0], d[0], u, v), mix(a[1], b[1], c[1], d[1], u, v), mix(a[2], b[2], c[2], d[2], u, v)];
const ease = (from, to, x) => { const t = Math.min(1, x / EASE); return from + (to - from) * t * t * (3 - 2 * t); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = n => { const l = Math.max(0.3, Math.sqrt(dot(n, n))); return [n[0] / l, n[1] / l, n[2] / l]; }; // (shorter where walls all but cancel out)
const key = p => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;

// The normal at a point: of the `sides` there, those near enough to facing as `face` does (or all: on a rounded corner).
function normal(sides, face, all) {
	const n = [0, 0, 0];
	for (const s of sides) if (all || dot(s.face, face) > SMOOTH) for (let a = 0; a < 3; a++) n[a] += s.sum[a];
	const l = Math.sqrt(dot(n, n)) || 1;
	return [n[0] / l, n[1] / l, n[2] / l];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Rounded segments: index -> { planes: [{ n (inward), c (n·x there), wall }], r: its radius };
// and each corner's radius (key -> units).
function tubes(level) {
	const tubes = new Map(), at = new Map();
	for (const w of level.walls) {
		const s = level.segments[w.segment];
		if (!(s.round > 0)) continue;
		if (!tubes.has(w.segment)) tubes.set(w.segment, { planes: [], r: s.round });
		const n = faceNormal(w.corners);
		tubes.get(w.segment).planes.push({ n, c: dot(n, centroid(w.corners)), wall: w });
	}
	for (const [i, t] of tubes) {
		t.r = Math.min(t.r, ROUND * Math.min(...t.planes.map(q => dot(q.n, level.segments[i].center) - q.c)));
		if (t.planes.length < 2 || !(t.r > 0.01)) tubes.delete(i);
	}
	const radii = new Map();
	if (!tubes.size) return { tubes, radii };
	// Who draws each corner: rounded segments' walls, and anything that stays flat.
	const here = k => at.get(k) ?? at.set(k, { walls: [], flat: false }).get(k);
	for (const w of level.walls) for (const p of w.corners) { const e = here(key(p)); if (tubes.has(w.segment)) e.walls.push(w); else e.flat = true; }
	for (const d of level.doors) for (const s of d.sides) for (const p of s.corners) here(key(p)).flat = true;
	for (const [k, e] of at) {
		if (!e.walls.length) continue;
		const p = e.walls[0].corners.find(c => key(c) === k), segs = [...new Set(e.walls.map(w => w.segment))];
		const r = Math.min(...segs.map(i => tubes.get(i).r));
		const goes = segs.map(i => bend(tubes.get(i), e.walls.filter(w => w.segment === i), p, r)?.p ?? p);
		const moved = goes.some(g => apart(g, p) > 0.01), agree = goes.every(g => apart(g, goes[0]) < 0.01 + 0.05 * r);
		radii.set(k, !moved || (!e.flat && agree) ? r : 0);
	}
	return { tubes, radii };
}

// Where point `p` on walls `own` of rounded segment `t` goes with radius r:
// { p, out: the way out there }, or null if it stays.
function bend(t, own, p, r) {
	if (!(r > 1e-6)) return null;
	const planes = t.planes.map(x => own.includes(x.wall) ? { n: x.n, c: dot(x.n, p) } : x), n = own.length === 1 && planes[t.planes.findIndex(x => x.wall === own[0])].n;
	if (n && planes.every(x => dot(x.n, p) + r * dot(x.n, n) >= x.c + r - 1e-7)) return null; // (moved in from its own wall, it's inside the rest: it stays)
	const q = nearestIn(planes, p, r);
	if (!q) return null;
	const d = sub(p, q), l = Math.sqrt(dot(d, d));
	if (l <= r * (1 + 1e-9)) return null;
	const out = d.map(x => x / l);
	return { p: q.map((x, i) => x + out[i] * r), out };
}

// The point nearest `p` that's at least r in from every plane, or null if p
// is. It's on one, two or three of them: of those, the nearest that's inside the rest.
function nearestIn(planes, p, r) {
	const short = x => x.c + r - dot(x.n, p); // (how far p is short of the plane moved in)
	if (!planes.some(x => short(x) > 1e-9)) return null;
	let best = null, most = Infinity;
	const on = set => {
		const a = solve(set.map(x => set.map(y => dot(x.n, y.n))), set.map(short));
		if (!a) return;
		const q = p.map((v, i) => v + set.reduce((s, x, j) => s + a[j] * x.n[i], 0)), d = apart(q, p);
		if (d < most && planes.every(x => dot(x.n, q) >= x.c + r - 1e-7)) { best = q; most = d; }
	};
	for (const near of [planes.filter(x => short(x) > -2 * r), planes]) { // (the nearby ones first; all if none of those does)
		for (let i = 0; i < near.length; i++) {
			on([near[i]]);
			for (let j = i + 1; j < near.length; j++) {
				on([near[i], near[j]]);
				for (let k = j + 1; k < near.length; k++) on([near[i], near[j], near[k]]);
			}
		}
		if (best) return best;
	}
	return null;
}

// a with g·a = s (g: 1x1 to 3x3), or null if g has no inverse.
function solve(g, s) {
	const det = m => m.length === 1 ? m[0][0] : m.length === 2 ? m[0][0] * m[1][1] - m[0][1] * m[1][0]
		: m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
	const all = det(g);
	if (Math.abs(all) < 1e-9) return null;
	return g.map((_, j) => det(g.map((row, i) => row.map((x, k) => k === j ? s[i] : x))) / all);
}

// Gives each wall of `level` with noise, or in a rounded segment, its
// `patch`: quads as walls are, with `normals` at their corners and `face`,
// the flat wall's normal. (A rounded segment's wall that nothing moves keeps none.)
export function deform(level) {
	const noisy = new Set(level.walls.filter(w => w.noise?.amplitude > 0 && w.noise.frequency > 0));
	const { tubes: round, radii } = tubes(level);
	if (!noisy.size && !round.size) return;
	// Each edge's height, by its ends; and each corner's, the least of its edges'.
	const edges = new Map(), corners = new Map(), edge = (a, b) => [key(a), key(b)].sort().join('|');
	const add = (c, noise) => c.forEach((p, i) => { const k = edge(p, c[(i + 1) % 4]); if (!edges.has(k)) edges.set(k, []); edges.get(k).push(noise); });
	for (const w of level.walls) add(w.corners, noisy.has(w) ? w.noise : null);
	for (const d of level.doors) for (const s of d.sides) add(s.corners, null);
	for (const s of level.segments) if (s.special === SEG_BLAST) s.neighbors.forEach((n, k) => { if (n >= 0) add(s.sideCorners[k], null); });
	for (const [k, list] of edges) {
		const height = list.length > 1 && list.every(n => n && n.frequency === list[0].frequency) ? Math.min(...list.map(n => n.amplitude)) : 0; // (on one wall only: something odd is there)
		edges.set(k, height);
		for (const c of k.split('|')) corners.set(c, Math.min(height, corners.get(c) ?? Infinity));
	}
	// Each corner's way out, by the walls there, and how far in the middle of their segments is (the nearest).
	const outs = new Map(), room = new Map();
	for (const w of level.walls) {
		const n = faceNormal(w.corners), mid = centroid(w.corners), half = level.segments[w.segment].center.reduce((sum, x, i) => sum + (x - mid[i]) * n[i], 0);
		for (const k of w.corners.map(key)) {
			outs.set(k, (outs.get(k) ?? [0, 0, 0]).map((x, i) => x - n[i]));
			room.set(k, Math.min(room.get(k) ?? Infinity, Math.max(0, half)));
		}
	}
	for (const [k, n] of outs) outs.set(k, unit(n));
	const quads = []; // [each patch's quad, its grid points]
	const points = new Map(); // (those on walls' edges, which others may share) key -> { p: where it is now, sides: [{ face, sum: its triangles' normals there }] }
	for (const w of new Set([...noisy, ...level.walls.filter(x => round.has(x.segment))])) {
		const { amplitude: height = 0, frequency = 0 } = noisy.has(w) ? w.noise : {}, c = w.corners, face = faceNormal(c), grid = [];
		const ends = c.map(p => corners.get(key(p))), sides = c.map((p, i) => edges.get(edge(p, c[(i + 1) % 4])));
		const ways = c.map(p => outs.get(key(p))), halves = c.map(p => room.get(key(p)));
		const tube = round.get(w.segment), spans = tube && c.map(p => radii.get(key(p)) ?? 0);
		for (let j = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++) {
			const u = i / GRID, v = j / GRID, p = across(c, u, v), k = i % GRID && j % GRID ? null : key(p);
			let point = k && points.get(k);
			if (!point) {
				// The least of what each edge allows: along it (t), then away from it (d).
				const least = (e, t, d) => ease(Math.min(ease(ends[e], sides[e], t), ease(ends[(e + 1) % 4], sides[e], 1 - t)), height, d);
				const h = height && Math.min(height, least(0, u, v), least(1, v, 1 - u), least(2, 1 - u, 1 - v), least(3, 1 - v, u));
				const bent = tube && bend(tube, [w], p, mix(...spans, u, v)), at = bent?.p ?? p;
				point = { p: at, sides: [], round: !!bent };
				if (h) {
					const x = p[0] * frequency, y = p[1] * frequency, z = p[2] * frequency;
					const out = bent?.out ?? unit(across(ways, u, v)), half = mix(...halves, u, v), most = Math.max(0, half - SHIP), back = half * TOGETHER * frequency;
					const by = [simplex(x + 71, y + 13, z + 37), simplex(x + 29, y + 97, z + 53), simplex(x + 43, y + 61, z + 17)];
					const any = h * SIDEWAYS, along = any * dot(by, out);
					const far = h * OUT * simplex(x - out[0] * back, y - out[1] * back, z - out[2] * back) + along, to = (far < 0 ? far * most / (most - far) : far) - along; // (in: less and less, never past the room there is)
					point.p = [at[0] + any * by[0] + out[0] * to, at[1] + any * by[1] + out[1] * to, at[2] + any * by[2] + out[2] * to];
				}
				if (k) points.set(k, point);
			}
			const side = { face, sum: [0, 0, 0] };
			point.sides.push(side);
			const uvAt = t => t && [0, 1].map(a => mix(t[0][a], t[1][a], t[2][a], t[3][a], u, v));
			grid.push({ point, side, normal: null, was: p, uv: uvAt(w.uvs), ovl: uvAt(w.ovlUvs), light: w.light && mix(...w.light, u, v) });
		}
		if (!noisy.has(w) && grid.every(g => apart(g.point.p, g.was) < 1e-9)) continue;
		w.patch = [];
		for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
			const at = j * (GRID + 1) + i, g = [at, at + 1, at + GRID + 2, at + GRID + 1].map(n => grid[n]);
			const quad = { corners: g.map(q => q.point.p), face, uvs: w.uvs && g.map(q => q.uv), ovlUvs: w.ovlUvs && g.map(q => q.ovl), light: w.light && g.map(q => q.light), normals: null };
			for (const t of [[0, 1, 2], [0, 2, 3]]) { const n = triNormal(quad.corners[t[0]], quad.corners[t[1]], quad.corners[t[2]]); for (const x of t) for (let a = 0; a < 3; a++) g[x].side.sum[a] += n[a]; }
			w.patch.push(quad);
			quads.push([quad, g]);
		}
	}
	for (const [quad, g] of quads) quad.normals = g.map(q => q.normal ??= normal(q.point.sides, quad.face, q.point.round));
}
