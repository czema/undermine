// The level's lights (public/src/lights.js) on a level made here: where a
// light falls, what walls, corners, doors and rock do to it, and the light map.
//   node test/lights.test.mjs
import '../server/env.js';
import assert from 'node:assert/strict';
const THREE = await import('three');
const { compileLevel } = await import('../public/src/compile.js');
const { opened, stringify, portalsBySide } = await import('../public/src/level.js');
const { Draft, newLevel, extrude, setBarrier, addEntity, segmentCenter, outward, paint, setLamp } = await import('../public/src/edit/ops.js');
const { Lighting } = await import('../public/src/lights.js');

let failures = 0;
function test(name, fn) {
	try { fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.stack); }
}

// A tunnel A B C D; G off D's left and H on from it, round the corner; E off
// B's left; and N off A's left, beside E with a wall between the two.
const level = newLevel('Lights'), d = new Draft(level), A = Number(Object.keys(level.segments)[0]);
const B = extrude(d, [A, 4], 20), C = extrude(d, [B, 4], 20), D = extrude(d, [C, 4], 20);
const G = extrude(d, [D, 0], 20), H = extrude(d, [G, 0], 20), E = extrude(d, [B, 0], 20), N = extrude(d, [A, 0], 20);
d.commit('built');
const white = (power, range) => ({ light: { color: '#ffffff', power, range } });

// The level with `change` made to a copy of it, compiled, and its lights.
function lit(change) {
	const copy = opened(JSON.parse(stringify(level))), draft = new Draft(copy);
	change(draft, copy);
	const c = compileLevel(copy), L = new Lighting();
	assert.deepEqual(c.warnings, []);
	for (const w of c.walls) w.glow = w.texture === 'ceil002' ? 0.9 : 0; // (as the game's data says: data.js)
	L.load(c);
	const at = id => c.segmentIndex.get(id);
	// The light map's values for segment `id`'s walls: [r, g, b] at each point.
	const map = id => L.squares[at(id)].flatMap(({ x, y }) => {
		const { data, width } = L.map.image, out = [];
		for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) out.push([0, 1, 2].map(k => THREE.DataUtils.fromHalfFloat(data[((y + j) * width + x + i) * 4 + k])));
		return out;
	});
	return { c, L, at, map, has: id => L.lists[at(id)].length > 0, sum: id => map(id).reduce((a, p) => a + p[0], 0) };
}
const add = (a, b, k = 1) => a.map((x, i) => x + b[i] * k);

test('a light falls where it sees: through openings, not through a wall beside it', () => {
	const { has } = lit(d => addEntity(d, white(600, 100), segmentCenter(d.level, N), N));
	assert.ok(has(N) && has(A), 'its own segment and the one it opens to');
	assert.ok(has(B), 'through two openings');
	assert.ok(!has(E), 'not through the wall between them, 20 units off');
});

test('not round a corner; and no further than it reaches', () => {
	// (Off to the side away from G, so it sees into G past the corner.)
	const from = add(segmentCenter(level, A), outward(level, D, 0), -5);
	const { has } = lit(d => addEntity(d, white(600, 150), from, A));
	assert.ok(has(D) && has(G), 'down the tunnel and into the side of its end');
	assert.ok(!has(H), 'not on round the corner');
	const near = lit(d => addEntity(d, white(600, 25), segmentCenter(d.level, A), A));
	assert.ok(near.has(B) && !near.has(C));
});

test('the light map: brighter nearer, by the falloff; none from behind', () => {
	const { L, at, map, c } = lit(d => addEntity(d, white(600, 100), segmentCenter(d.level, A), A));
	const wall = map(A).slice(0, 49), mid = wall[24][0], corner = wall[0][0];
	// 10 units off: 600 / (10² + 4²) / pi, a little less for its reach, rolled off toward 5.
	const w = 1 - 0.1 ** 4, plain = 600 * w * w / 116 / Math.PI, expected = 5 * (1 - Math.exp(-plain / 5));
	assert.ok(Math.abs(mid - expected) < 0.01, `${mid} for ${expected}`);
	assert.ok(corner < mid && corner > 0);
	assert.deepEqual(wall[24], [mid, mid, mid], 'white');
	const p = c.segments[at(A)].center;
	assert.ok(L.on(at(A), add(p, [0, 0, 10]), [0, 0, -1])[0] > 1, 'a face toward it');
	assert.deepEqual(L.on(at(A), add(p, [0, 0, 10]), [0, 0, 1]), [0, 0, 0], 'a face away from it');
	assert.ok(map(H).every(v => v[0] === 0), 'dark where it does not fall');
});

test('a door: shut, nothing passes; open, the light falls beyond, and is taken back when it shuts', () => {
	const { L, at, has, sum } = lit((d, copy) => {
		setBarrier(d, portalsBySide(copy).get([A, 4].join('/')), { type: 'door', clip: 1 });
		addEntity(d, white(600, 100), segmentCenter(copy, A), A);
	});
	assert.ok(has(A) && !has(B) && !has(C));
	assert.equal(sum(B), 0);
	assert.ok(!L.near(at(A), 60).includes(at(B)), 'a moving light does not reach through it either');
	const dark = sum(A);
	L.blocked = () => false;
	L.doors();
	assert.ok(has(B) && has(C));
	assert.ok(sum(B) > 0 && sum(C) > 0);
	assert.equal(sum(A), dark, 'its own segment as it was');
	assert.ok(L.near(at(A), 60).includes(at(B)));
	L.blocked = () => true;
	L.doors();
	assert.ok(!has(B) && !has(C));
	assert.equal(sum(B) + sum(C), 0);
});

test('rock: none through it till it goes; a moving light reaches its faces', () => {
	const { L, at, has } = lit((d, copy) => {
		copy.segments[C].fill = 'rock021';
		addEntity(d, white(600, 100), segmentCenter(copy, A), A);
	});
	assert.ok(has(B) && !has(C) && !has(D));
	const near = L.near(at(A), 100);
	assert.ok(near.includes(at(C)) && !near.includes(at(D)));
	L.blocked = () => false;
	L.doors();
	assert.ok(has(C) && has(D));
});

test('a glowing wall is a light, out from it; as strong as its side and the level say', () => {
	const lamp = lit(d => paint(d, [[B, 1]], 'ceil002'));
	assert.equal(lamp.L.lights.length, 1);
	const [l] = lamp.L.lights, mid = lamp.c.segments[lamp.at(B)].center;
	assert.ok(l.wall && l.segment === lamp.at(B));
	assert.deepEqual(l.at.map(Math.round), [mid[0], mid[1] + 5, mid[2]], '5 units under the ceiling');
	assert.ok(lamp.has(A) && lamp.has(C));
	assert.equal(lit(d => { paint(d, [[B, 1]], 'ceil002'); setLamp(d, [[B, 1]], 0); }).L.lights.length, 0);
	const twice = lit((d, copy) => { paint(d, [[B, 1]], 'ceil002'); setLamp(d, [[B, 1]], 0.5); copy.settings.lamps = 4; });
	assert.ok(Math.abs(twice.L.lights[0].color[0] / l.color[0] - 2) < 1e-9);
});

test('a converted level keeps what its lights do not account for', () => {
	const { c, at } = lit((d, copy) => {
		copy.settings.baked = true;
		addEntity(d, white(600, 100), segmentCenter(copy, A), A);
	});
	const lights = id => c.walls.filter(w => w.segment === at(id)).flatMap(w => w.light);
	assert.ok(lights(A).every(x => x === 0), 'beside the light: all of it is the light\'s');
	assert.ok(lights(D).every(x => x > 0 && x < 0.25), 'far down the tunnel: some');
	assert.ok(lights(H).every(x => x === 0.25), 'out of its sight: as it was');
});

console.log(failures ? `${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
