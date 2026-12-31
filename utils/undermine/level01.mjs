// Makes public/assets/missions/undermine/level01.rdl from descent/level01 and
// the tunnels of blastable rock (public/src/rock.js) in TUNNELS. Everything
// else is as it was.
//
//   node utils/undermine/level01.mjs [FILE.rdl: written there instead]
//
// from, to: segment/side, as no-clip shows them in red. rock: what opens it,
// marked on both ends with illusion walls of its texture (MARKS). hides:
// powerups inside, by segment along it. cave: from this one along it to that
// one, it's three times as wide and high (where there's room), all rock.
import { fileURLToPath } from 'node:url';
import { readRdl, writeRdl, original, PUBLIC, SIDE_VERTS, setObj } from '../levelgen/rdl.mjs';
import { V } from '../levelgen/sheets.mjs';
import { solid, clash, depth, quality, gd } from '../levelgen/fuse.mjs';
import { SEG_BLAST } from '../../public/src/edit/rdl.js';
import { mulberry32 } from '../../public/src/levelutil.js';
const { sub, add, mul, dot, cross, len, norm, mean } = V;

const VULCAN = 13, SPREADFIRE = 14, PLASMA = 15, FUSION = 16; // (powerup ids)
const MARKS = { laser: 'rock187', vulcan: 'rock177', plasma: 'rock254', fusion: 'rock131' }; // (rock.js ROCK)
const TUNNELS = [
	{ from: '7/0', to: '179/1', rock: 'laser', hides: { 1: SPREADFIRE, 2: VULCAN, 3: PLASMA, 4: FUSION } },
	{ from: '7/2', to: '177/1', rock: 'vulcan' },
	{ from: '5/2', to: '78/1', rock: 'plasma', cave: [1, 4] },
	{ from: '217/0', to: '205/1', rock: 'fusion' },
];
const FACED = 'rock021'; // their walls' texture
const ROUGH = 0.3; // how far off the grid a cave's corners are, at most (of a segment's width)
const WIDE = 20, LONG = 28; // a tunnel's width, and about how long its segments are

const rdl = readRdl(original(1)), { segs, verts } = rdl;
// A segment's solid, with points along its edges too: clash (fuse.mjs) looks at the middles of the sides only.
const EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
const boxed = P => { const S = solid(P); S.pts.push(...EDGES.flatMap(([a, b]) => Array.from({ length: 15 }, (_, i) => add(P[a], mul(sub(P[b], P[a]), (i + 0.5) / 15))))); return S; };
const solids = segs.map(s => boxed(s.v.map(i => verts[i])));
const texture = name => Number(Object.keys(gd.textures).find(id => gd.textures[id]?.file === `textures/${name}.png`));
const powerup = rdl.game.objects.find(o => o.type === 7);

// A wall a tunnel opens onto: its corners, middle, and direction out of its segment.
function face(name) {
	const [s, k] = name.split('/').map(Number), side = segs[s].sides[k];
	if (segs[s].children[k] !== -1 || side.wall >= 0) throw new Error(`${name} isn't a wall`);
	const c = SIDE_VERTS[k].map(j => verts[segs[s].v[j]]), o = mean(c), n = norm(cross(sub(c[2], c[0]), sub(c[3], c[1])));
	return { name, s, k, c, o, n: dot(n, sub(o, mean(segs[s].v.map(j => verts[j])))) < 0 ? mul(n, -1) : n, light: side.uvl.reduce((a, x) => a + x[2], 0) / 4 };
}

// The rings of a tunnel from `a` to `b`: a curve, straight out of each wall
// for about `h` (and off by `bend`, there), its cross-section going from the one's shape through a
// square to the other's, turned as it goes to meet it.
function sweep(a, b, h, bend) {
	const P = [a.o, add(add(a.o, mul(a.n, h)), bend[0]), add(add(b.o, mul(b.n, h)), bend[1]), b.o];
	const curve = t => { let q = P; while (q.length > 1) q = q.slice(1).map((p, i) => add(mul(q[i], 1 - t), mul(p, t))); return q[0]; };
	const fine = Array.from({ length: 401 }, (_, i) => curve(i / 400)), run = [0];
	for (let i = 1; i <= 400; i++) run.push(run[i - 1] + len(sub(fine[i], fine[i - 1])));
	const n = Math.max(2, Math.round(run[400] / LONG)), mids = [], dirs = [];
	for (let r = 0, i = 0; r <= n; r++) {
		while (i < 399 && run[i + 1] < run[400] * r / n) i++;
		mids.push(r === n ? b.o : add(fine[i], mul(sub(fine[i + 1], fine[i]), (run[400] * r / n - run[i]) / (run[i + 1] - run[i]))));
		dirs.push(r === 0 ? a.n : r === n ? mul(b.n, -1) : norm(sub(fine[i + 1], fine[i])));
	}
	// A frame carried along the curve; each wall's corners in its frame there.
	let u = sub(a.c[1], a.c[0]);
	const frames = dirs.map(w => { u = norm(sub(u, mul(w, dot(u, w)))); return [u, cross(w, u), w]; });
	const local = (c, o, F) => c.map(p => F.map(x => dot(sub(p, o), x))), way = c => Math.sign(c[0][0] * c[1][1] - c[0][1] * c[1][0]);
	const spin = (p, q) => [p[0] * Math.cos(q) - p[1] * Math.sin(q), p[0] * Math.sin(q) + p[1] * Math.cos(q), p[2]];
	const A = local(a.c, a.o, frames[0]), B = local(b.c, b.o, frames[n]);
	// The square that's turned most like `c`.
	const squared = (c, of) => { let x = 0, y = 0; c.forEach((p, i) => { x += p[0] * of[i][0] + p[1] * of[i][1]; y += p[1] * of[i][0] - p[0] * of[i][1]; }); return Math.atan2(y, x); };
	const unit = [0, 1, 2, 3].map(i => { const q = i * Math.PI / 2 * way(A); return [Math.cos(q) * WIDE / Math.SQRT2, Math.sin(q) * WIDE / Math.SQRT2, 0]; });
	const lean = squared(A, unit), square = unit.map(p => spin(p, lean));
	// The other wall's corners in the order that needs the least turning.
	// (And, if it's warped, so that both sides of it are split the same way.)
	const warped = Math.abs(dot(sub(b.c[1], b.o), b.n)) > 0.2;
	let best = null;
	for (const c of [B, [...B].reverse()].filter(c => way(c) === way(A))) for (let k = 0; k < 4; k++) {
		const turned = [0, 1, 2, 3].map(i => c[(i + k) % 4]), q = squared(turned, square);
		if (warped && turned[0] !== B[0] && turned[0] !== B[2]) continue;
		if (!best || Math.abs(q) < Math.abs(best.q)) best = { q, c: turned.map(p => spin(p, -q)) };
	}
	const mix = (p, q, t) => p.map((x, i) => x + (q[i] - x) * t);
	return mids.map((m, r) => square.map((p, i) => {
		const l = spin(mix(mix(p, A[i], Math.max(0, 1 - r / 2)), best.c[i], Math.max(0, 1 - (n - r) / 2)), best.q * r / n), F = frames[r];
		if (r && r < n) l[2] = 0; // (flat between its segments)
		return add(m, add(add(mul(F[0], l[0]), mul(F[1], l[1])), mul(F[2], l[2])));
	}));
}

// What's wrong with the tunnel from `a` to `b` through `rings`, if anything (its
// segments' solids go in `out`). The segments at its ends may seem to overlap
// it a little, at a warped wall.
function wrong(a, b, rings, out) {
	const deep = (o, S) => S.pts.some(p => depth(o.pl, p) > 2) || o.pts.some(p => depth(S.pl, p) > 2);
	for (let i = 0; i + 1 < rings.length; i++) {
		const P = [...rings[i], ...rings[i + 1]], q = quality(P), S = boxed(P), hit = solids.findIndex((o, j) => clash(o, S) && !([a.s, b.s].includes(j) && !deep(o, S)));
		// (poke: corners past its own sides, as next to a warped wall.)
		if (q.jac < 0.4 || q.poke < -4 || q.room < 6) return `segment ${i} is misshapen (${q.jac.toFixed(2)}, ${q.poke.toFixed(1)}, ${q.room.toFixed(1)})`;
		if (hit >= 0) return `segment ${i} runs into segment ${hit}`;
		if (out.some(o => clash(o, S))) return `segment ${i} runs into the tunnel itself`;
		out.push(S);
	}
	return null;
}

const cornerOf = new Map(verts.map((v, i) => [v.map(x => x.toFixed(2)).join(), i]));
const corner = p => { const k = p.map(x => x.toFixed(2)).join(); if (!cornerOf.has(k)) { cornerOf.set(k, verts.length); verts.push(p); } return cornerOf.get(k); };

// A blastable segment more: its corners, and the light at its near ones (0) and far ones (1).
function rockSegment(corners, children, light) {
	const v = corners.map(corner), P = v.map(j => verts[j]);
	segs.push({
		children, v, special: SEG_BLAST, hasSpecial: true, matcen: -1, value: 0, light: light(0),
		sides: SIDE_VERTS.map((c, k) => children[k] >= 0 ? { wall: -1 } : {
			// (A texture every 20 units; corners 4-7 are the far ones.)
			wall: -1, tmap: texture(FACED), tmap2: 0, uvl: c.map(j => { const e = norm(sub(P[c[1]], P[c[0]])), d = sub(P[j], P[c[0]]), x = dot(d, e); return [Math.round(x * 2048 / 20), Math.round(len(sub(d, mul(e, x))) * 2048 / 20), light(j > 3 ? 1 : 0)]; }),
		}),
	});
}

for (const t of TUNNELS) {
	const a = face(t.from), b = face(t.to), gap = len(sub(b.o, a.o)), no = [];
	// (A segment's first four corners go round it one way: the one that makes it right side out.)
	if (quality([...a.c, ...a.c.map(p => add(p, mul(a.n, 10)))]).jac < 0) a.c.reverse();
	else a.c.push(a.c.shift()); // (a warped wall is split along its corners 0 and 2: so its other side is too)
	let rings, S;
	// (As straight as fits: bent aside a little if something's in the way.)
	const aside = [[0, 0, 0], ...[8, 16, 28, 40, 60].flatMap(d => [[0, d, 0], [0, -d, 0], [d, 0, 0], [-d, 0, 0], [0, 0, d], [0, 0, -d]])];
	const tries = aside.flatMap(p => aside.flatMap(q => [0.35, 0.2, 0.5, 0.7, 0.9, 0.12, 0.05].map(h => ({ h, bend: [p, q], cost: len(p) + len(q) })))).sort((x, y) => x.cost - y.cost);
	for (const { h, bend } of tries) {
		rings = sweep(a, b, gap * h, bend); S = [];
		const why = wrong(a, b, rings, S);
		if (!why) { no.length = 0; break; }
		no.push(why);
	}
	if (no.length) throw new Error(`${t.from} to ${t.to}: ${no.sort((x, y) => parseInt(y.slice(8)) - parseInt(x.slice(8)))[0]}, at best`);
	const first = segs.length, n = S.length;
	const light = f => Math.round(Math.max(5000, a.light + (b.light - a.light) * f));
	for (let i = 0; i < n; i++) {
		rockSegment([...rings[i], ...rings[i + 1]], [-1, -1, -1, -1, i + 1 < n ? first + i + 1 : b.s, i ? first + i - 1 : a.s], far => light((i + far) / n));
	}
	segs[a.s].children[a.k] = first; segs[b.s].children[b.k] = first + n - 1;
	// Each end marked, on both sides of the opening.
	for (const pair of [[[a.s, a.k], [first, 5]], [[b.s, b.k], [first + n - 1, 4]]]) pair.forEach(([seg, k], i) => {
		const w = Buffer.alloc(rdl.game.sizes.wallSize), id = rdl.game.walls.length;
		w.writeInt32LE(seg, 0); w.writeInt32LE(k, 4); w.writeInt32LE(i ? id - 1 : id + 1, 12); // (the other side's)
		w[16] = 3; w[19] = w[20] = w[22] = 255; // (an illusion; no trigger, clip or controlling trigger)
		rdl.game.walls.push(w);
		segs[seg].sides[k] = { wall: id, tmap: texture(MARKS[t.rock]), tmap2: 0, uvl: [[0, 0], [0, 2048], [2048, 2048], [2048, 0]].map(([u, v]) => [u, v, light(i)]) };
	});
	solids.push(...S);
	for (const [i, id] of Object.entries(t.hides ?? {})) {
		const o = { ...powerup, id, raw: Buffer.from(powerup.raw) };
		o.raw[1] = id;
		o.raw.writeInt32LE(gd.powerups[id].vclip, o.raw.length - 9);
		setObj(o, first + Number(i), mean([...rings[i], ...rings[Number(i) + 1]]));
		rdl.game.objects.push(o);
	}
	console.log(`${t.rock} from ${t.from} to ${t.to}: segments ${first}-${first + n - 1}`);
	Object.assign(t, { rings, first, light: f => light(f / n) });
}

// The caves (last, so that the tunnels' numbers stay as they are): segments
// round the tunnel's, on a grid carried on from its corners, a little rough.
for (const t of TUNNELS.filter(t => t.cave)) {
	const [from, to] = t.cave, rand = mulberry32(1), points = new Map(), cells = new Map(), first = segs.length;
	const point = (r, i, j) => {
		const k = [r, i, j].join();
		if (!points.has(k)) {
			const [A, B, C, D] = t.rings[r], at = (i, j) => add(add(mul(A, (1 - i) * (1 - j)), mul(B, i * (1 - j))), add(mul(C, i * j), mul(D, (1 - i) * j)));
			const off = () => i < 0 || j < 0 || i > 1 || j > 1 ? (rand() - 0.5) * ROUGH : 0; // (not the tunnel's own)
			points.set(k, at(i + off(), j + off()));
		}
		return points.get(k);
	};
	for (let r = from; r <= to; r++) cells.set([r, 0, 0].join(), t.first + r);
	const wanted = [];
	for (let r = from; r <= to; r++) for (const [i, j] of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]]) {
		const box = [r, r + 1].flatMap(q => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => point(q, i + x, j + y))), q = quality(box), S = boxed(box);
		// (Its neighbours in the cave share its sides, a little warped: not counted.)
		if (q.jac < 0.4 || q.poke < -4 || q.room < 6 || solids.some((o, k) => !(k >= t.first + from - 1 && k <= t.first + to + 1) && clash(o, S))) continue;
		if (i && j && !cells.has([r, i, 0].join()) && !cells.has([r, 0, j].join())) continue; // (joined only at an edge)
		cells.set([r, i, j].join(), first + wanted.length);
		wanted.push({ r, i, j, box, S });
	}
	const beside = (r, i, j) => [[r, i, j + 1], [r, i - 1, j], [r, i, j - 1], [r, i + 1, j], [r + 1, i, j], [r - 1, i, j]].map(c => cells.get(c.join()) ?? -1); // (by side)
	for (const { r, i, j, box } of wanted) rockSegment(box, beside(r, i, j), far => t.light(r + far));
	for (let r = from; r <= to; r++) beside(r, 0, 0).forEach((c, k) => { if (k < 4 && c >= 0) { segs[t.first + r].children[k] = c; segs[t.first + r].sides[k] = { wall: -1 }; } });
	solids.push(...wanted.map(w => w.S));
	console.log(`cave round segments ${t.first + from}-${t.first + to}: ${wanted.length} more, ${first}-${segs.length - 1}`);
}
rdl.game.name = 'First Dig';
writeRdl(process.argv[2] ?? fileURLToPath(new URL('assets/missions/undermine/level01.rdl', PUBLIC)), rdl, rdl);
