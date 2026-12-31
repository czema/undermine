// Run with: node test/noise.test.mjs
// Walls deformed by noise (src/noise.js): the simplex noise itself, no
// cracks between walls, still edges at doors and plain walls, a side's own noise before
// its texture's; and rounded corners, on a tunnel made here.
import assert from 'node:assert/strict';
import '../server/env.js';
const { simplex } = await import('../public/src/noise.js');
const { levelData, playableLevel, textureTable } = await import('../public/src/data.js');
const { levelCollision } = await import('../public/src/collision.js');

let failures = 0;
async function test(name, fn) {
	try { await fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}
const { byName } = await textureTable(), NAME = 'descent/level01', data = await levelData(NAME);
// The level with noise for the textures `which` takes (whatever gamedata.json gives them).
async function load(which, noise = { amplitude: 2, frequency: 0.055 }, d = data) {
	for (const [name, t] of byName) t.noise = which(name) ? noise : null;
	return playableLevel(structuredClone(d));
}
const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9;

await test('simplex noise: -1 to 1, varied, smooth', () => {
	let lo = 0, hi = 0, jump = 0;
	for (let i = 0; i < 200000; i++) {
		const [x, y, z] = [i * 0.137 - 9000, i * 0.071, 50 - i * 0.093], n = simplex(x, y, z);
		lo = Math.min(lo, n); hi = Math.max(hi, n); jump = Math.max(jump, Math.abs(n - simplex(x + 1e-4, y, z)));
	}
	assert.ok(lo > -1.01 && lo < -0.7 && hi < 1.01 && hi > 0.7, `${lo} to ${hi}`);
	assert.ok(jump < 1e-3, `jumps ${jump}`);
});

await test('no cracks: every edge inside or between deformed walls is shared, or still where it was', async () => {
	const level = await load(n => /^rock/.test(n)), plain = await load(() => false), k = p => p.map(x => x.toFixed(6)).join();
	const count = new Map(), patched = level.walls.filter(w => w.patch);
	assert.ok(patched.length > 100);
	for (const w of patched) for (const { corners: c } of w.patch) c.forEach((p, i) => { const e = [k(p), k(c[(i + 1) % 4])].sort().join('|'); count.set(e, (count.get(e) ?? 0) + 1); });
	const edges = plain.walls.flatMap(w => w.corners.map((p, i) => [p, w.corners[(i + 1) % 4]])), loose = [...count].filter(([, n]) => n === 1).flatMap(([e]) => e.split('|').map(p => p.split(',').map(Number)));
	const off = p => Math.min(...edges.map(([a, b]) => { const d = b.map((x, i) => x - a[i]), l = d.reduce((s, x) => s + x * x, 0) || 1, t = Math.max(0, Math.min(1, d.reduce((s, x, i) => s + x * (p[i] - a[i]), 0) / l)); return Math.hypot(...d.map((x, i) => a[i] + x * t - p[i])); }));
	assert.ok(loose.length);
	assert.ok(Math.max(...loose.map(off)) < 1e-4, 'an open edge has moved');
	assert.ok(patched.some(w => w.patch.some(q => q.corners.some(p => off(p) > 0) )));
});

await test('a door\'s frame stays still', async () => {
	const level = await load(() => true), at = level.doors.flatMap(d => d.sides[0].corners);
	const touching = level.walls.filter(w => w.patch && w.corners.some(c => at.some(p => near(p, c))));
	assert.ok(touching.length);
	for (const w of touching) for (const c of w.corners) if (at.some(p => near(p, c))) assert.ok(w.patch.some(q => q.corners.some(p => near(p, c))));
});

await test('a side\'s own noise goes before its texture\'s; null is none', async () => {
	const base = await load(() => true), pick = base.walls.filter(w => w.patch).slice(0, 2), d = structuredClone(data);
	d.segments[pick[0].segment].sides[pick[0].dir].noise = null;
	d.segments[pick[1].segment].sides[pick[1].dir].noise = { amplitude: 0.5, frequency: 0.055 };
	const level = await load(() => true, undefined, d), find = w => level.walls.find(x => x.segment === w.segment && x.dir === w.dir);
	assert.equal(find(pick[0]).patch, undefined);
	assert.equal(find(pick[1]).noise.amplitude, 0.5);
	assert.ok(find(pick[1]).patch);
});

await test('collision is the deformed shape, and its triangles know their walls', async () => {
	const level = await load(n => /^rock/.test(n)), world = levelCollision(level), w = level.walls.find(x => x.patch);
	assert.equal(world.count, 2 * (level.walls.reduce((n, x) => n + (x.patch?.length ?? 1), 0) + level.doors.length));
	let i = 0;
	for (const x of level.walls) for (const _ of x.patch ?? [x]) { assert.equal(world.wallOfTri(i++), x); assert.equal(world.wallOfTri(i++), x); }
	assert.equal(world.wallOfTri(i), null);
	const p = w.patch[14].corners[0];
	assert.ok(Math.min(...Array.from({ length: i }, (_, t) => t).filter(t => world.wallOfTri(t) === w).map(t => world.distanceToTriangle(...p, t))) < 1e-9);
});

// Rounded corners: a tunnel 20 across, radius 6. A (its front a wall), then
// B C D E on from it; F off C's left (a branch); a door between D and E.
const { Draft, newLevel, extrude, tunnel, setBarrier } = await import('../public/src/edit/ops.js');
const { compileLevel } = await import('../public/src/compile.js');
const { portalsBySide, SIDE_VERTS } = await import('../public/src/level.js');
const { deform } = await import('../public/src/noise.js');
const tube = newLevel('Round'), td = new Draft(tube), A = Number(Object.keys(tube.segments)[0]);
td.set('segments', A, { ...tube.segments[A], round: 6 });
const [B, C, D, E] = tunnel(td, [A, 4], 4, 20), F = extrude(td, [C, 0], 20);
setBarrier(td, portalsBySide(tube).get(`${D}/4`), { type: 'door', clip: 1 });
td.commit('built');
const rounded = compileLevel(tube);
deform(rounded);
const R = 6, wallOf = (seg, k) => rounded.walls.find(w => w.segment === rounded.segmentIndex.get(seg) && w.dir === k);
const cornerOf = (seg, i) => rounded.segments[rounded.segmentIndex.get(seg)].sideCorners[SIDE_VERTS.findIndex(s => s.includes(i))][SIDE_VERTS[SIDE_VERTS.findIndex(s => s.includes(i))].indexOf(i)];
const points = w => (w.patch ?? [w]).flatMap(q => q.corners);
const unitSum = (...ns) => { const s = ns.reduce((a, n) => a.map((x, i) => x + n[i])); const l = Math.hypot(...s); return s.map(x => x / l); };
const inward = w => { const [a, b, c] = w.corners, u = b.map((x, i) => x - a[i]), v = c.map((x, i) => x - a[i]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n); return n.map(x => x / l); };
const has = (list, p, by = 1e-6) => list.some(q => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < by);

await test('rounded corners: a tunnel goes on rounded; a corner\'s edge is on the curve, a corner of three on the ball', () => {
	assert.equal(tube.segments[B].round, 6);
	assert.equal(tube.segments[F].round, 6);
	// B's top-right edge, half way along: in along the corner's middle by r(√2 - 1).
	const top = wallOf(B, 1), right = wallOf(B, 2), [p, q] = [0, 4].map(i => cornerOf(B, i)), mid = p.map((x, i) => (x + q[i]) / 2);
	const want = mid.map((x, i) => x + unitSum(inward(top), inward(right))[i] * R * (Math.SQRT2 - 1));
	assert.ok(top.patch && right.patch);
	assert.ok(has(points(top), want) && has(points(right), want), 'the edge\'s middle isn\'t on the curve');
	// A's front-top-right corner: in along its middle by r(√3 - 1).
	const front = wallOf(A, 5), corner = cornerOf(A, 0), ball = corner.map((x, i) => x + unitSum(inward(front), inward(wallOf(A, 1)), inward(wallOf(A, 2)))[i] * R * (Math.sqrt(3) - 1));
	assert.ok(has(points(front), ball), 'the corner of three isn\'t on the ball');
	// The middle of a wall stays.
	assert.ok(has(points(top), mix3(cornerOf(B, 0), cornerOf(B, 7))));
});
function mix3(a, b) { return a.map((x, i) => (x + b[i]) / 2); }

await test('rounded corners: no cracks; a door\'s frame and a branch\'s corners stay square', () => {
	const k = p => p.map(x => x.toFixed(6)).join(), count = new Map();
	for (const w of rounded.walls) for (const { corners: c } of w.patch ?? []) c.forEach((p, i) => { const e = [k(p), k(c[(i + 1) % 4])].sort().join('|'); count.set(e, (count.get(e) ?? 0) + 1); });
	const edges = [...rounded.walls, ...rounded.doors.flatMap(x => x.sides)].flatMap(w => w.corners.map((p, i) => [p, w.corners[(i + 1) % 4]]));
	const off = p => Math.min(...edges.map(([a, b]) => { const d = b.map((x, i) => x - a[i]), l = d.reduce((s, x) => s + x * x, 0) || 1, t = Math.max(0, Math.min(1, d.reduce((s, x, i) => s + x * (p[i] - a[i]), 0) / l)); return Math.hypot(...d.map((x, i) => a[i] + x * t - p[i])); }));
	const loose = [...count].filter(([, n]) => n === 1).flatMap(([e]) => e.split('|').map(p => p.split(',').map(Number)));
	assert.ok(loose.length, 'no loose edges: the test sees nothing');
	assert.ok(Math.max(...loose.map(off)) < 1e-4, 'an edge beside a flat wall or a door has moved');
	// Every wall at a door's or the branch's corner still has that corner.
	const square = [...rounded.doors[0].sides[0].corners, ...rounded.segments[rounded.segmentIndex.get(C)].sideCorners[0]];
	for (const w of rounded.walls) for (const c of w.corners) if (has(square, c)) assert.ok(has(points(w), c), `wall ${w.segment}/${w.dir} moved a square corner`);
});

await test('rounded corners: shaded as one surface across the curve; none without a radius', () => {
	const top = wallOf(B, 1), right = wallOf(B, 2), [p, q] = [0, 4].map(i => cornerOf(B, i)), at = w => { for (const x of w.patch) for (let i = 0; i < 4; i++) if (has([x.corners[i]], p.map((v, j) => v + unitSum(inward(top), inward(right))[j] * R * (Math.SQRT2 - 1) + (q[j] - v) / 2))) return x.normals[i]; };
	const [a, b] = [at(top), at(right)];
	assert.ok(a && b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9, 'a crease along the curve');
	const flat = structuredClone(tube);
	for (const s of Object.values(flat.segments)) delete s.round;
	const level = compileLevel(flat);
	deform(level);
	assert.ok(level.walls.every(w => !w.patch));
});

await test('rounded corners: the radius is held to the room there is', () => {
	const big = structuredClone(tube);
	for (const s of Object.values(big.segments)) s.round = 100;
	const level = compileLevel(big);
	deform(level);
	const find = k => level.walls.find(x => x.segment === level.segmentIndex.get(B) && x.dir === k), top = find(1), right = find(2), mid = mix3(cornerOf(B, 0), cornerOf(B, 4));
	assert.ok(has(points(top), mid.map((x, i) => x + unitSum(inward(top), inward(right))[i] * 9.5 * (Math.SQRT2 - 1))), 'not 9.5: 0.95 of the 10 to its walls');
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
