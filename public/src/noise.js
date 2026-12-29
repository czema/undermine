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
import { faceNormal, triNormal, centroid, mulberry32 } from './levelutil.js';
import { SEG_BLAST } from './rdl.js';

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
	const steps = [[0, 0, 0], [+(X && Z), +(!X && Y), +(!Z && !Y)], [+(X || Z), +(!X || Y), +(!Z || !Y)], [1, 1, 1]];
	let sum = 0;
	steps.forEach(([p, q, r], n) => {
		const u = a - p + n / 6, v = b - q + n / 6, w = c - r + n / 6, f = 0.5 - u * u - v * v - w * w;
		if (f <= 0) return;
		const g = GRAD[perm(i + p + perm(j + q + perm(k + r))) % 12];
		sum += f * f * f * f * (g[0] * u + g[1] * v + g[2] * w);
	});
	return 76 * sum;
}

const lerp = (a, b, t) => a + (b - a) * t;
const across = (c, u, v) => c[0].map((_, i) => lerp(lerp(c[0][i], c[1][i], u), lerp(c[3][i], c[2][i], u), v)); // (between four corners)
const ease = (from, to, x) => { const t = Math.min(1, x / EASE); return from + (to - from) * t * t * (3 - 2 * t); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = n => { const l = Math.max(0.3, Math.sqrt(dot(n, n))); return n.map(x => x / l); }; // (shorter where walls all but cancel out)
const key = p => p.map(x => Math.round(x * 100)).join(',');

// Gives each wall of `level` with noise its `patch`: quads as walls are, with
// `normals` at their corners and `face`, the flat wall's normal.
export function deform(level) {
	const noisy = new Set(level.walls.filter(w => w.noise?.amplitude > 0 && w.noise.frequency > 0));
	if (!noisy.size) return;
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
	const points = new Map(); // key -> { p: where it is now, sides: [{ face, sum: its triangles' normals there }] }
	for (const w of noisy) {
		const { amplitude: height, frequency } = w.noise, c = w.corners, face = faceNormal(c), grid = [];
		const ends = c.map(p => corners.get(key(p))), sides = c.map((p, i) => edges.get(edge(p, c[(i + 1) % 4])));
		for (let j = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++) {
			const u = i / GRID, v = j / GRID, p = across(c, u, v), k = p.map(x => Math.round(x * 1000)).join(',');
			if (!points.has(k)) {
				// The least of what each edge allows: along it (t), then away from it (d).
				const h = Math.min(height, ...[[u, v], [v, 1 - u], [1 - u, 1 - v], [1 - v, u]].map(([t, d], e) =>
					ease(Math.min(ease(ends[e], sides[e], t), ease(ends[(e + 1) % 4], sides[e], 1 - t)), height, d)));
				const [x, y, z] = p.map(a => a * frequency);
				const out = unit(across(c.map(p => outs.get(key(p))), u, v)), [half] = across(c.map(p => [room.get(key(p))]), u, v), most = Math.max(0, half - SHIP);
				const by = [[71, 13, 37], [29, 97, 53], [43, 61, 17]].map(([a, b, c]) => h * SIDEWAYS * simplex(x + a, y + b, z + c));
				const far = h * OUT * simplex(...p.map((x, i) => (x - out[i] * half * TOGETHER) * frequency)) + dot(by, out), to = far < 0 ? far * most / (most - far) : far; // (in: less and less, never past the room there is)
				points.set(k, { p: h ? p.map((x, i) => x + by[i] + out[i] * (to - dot(by, out))) : p, sides: [] });
			}
			const side = { face, sum: [0, 0, 0] }, point = points.get(k);
			point.sides.push(side);
			grid.push({ u, v, point, side });
		}
		w.patch = [];
		for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
			const at = j * (GRID + 1) + i, g = [at, at + 1, at + GRID + 2, at + GRID + 1].map(n => grid[n]);
			const quad = { corners: g.map(q => q.point.p), face, overlayRot: w.overlayRot, g };
			quad.uvs = w.uvs && g.map(q => across(w.uvs, q.u, q.v));
			quad.light = w.light && g.map(q => across(w.light.map(l => [l]), q.u, q.v)[0]);
			for (const t of [[0, 1, 2], [0, 2, 3]]) { const n = triNormal(...t.map(x => quad.corners[x])); for (const x of t) g[x].side.sum.forEach((_, a, sum) => { sum[a] += n[a]; }); }
			w.patch.push(quad);
		}
	}
	for (const w of noisy) for (const quad of w.patch) {
		quad.normals = quad.g.map(({ point }) => {
			const n = [0, 1, 2].map(a => point.sides.reduce((sum, s) => sum + (dot(s.face, quad.face) > SMOOTH ? s.sum[a] : 0), 0)), l = Math.sqrt(dot(n, n)) || 1;
			return n.map(x => x / l);
		});
		delete quad.g;
	}
}
