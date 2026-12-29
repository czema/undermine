// Run with: node test/noise.test.mjs
// Walls deformed by noise (src/noise.js): the simplex noise itself, no
// cracks between walls, still edges at doors and plain walls, a side's own noise before
// its texture's.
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

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
