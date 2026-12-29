// Run with: node test/rock.test.mjs  (blastable segments, public/src/rock.js: some of descent/level01's filled with rock)
import '../server/env.js';
import assert from 'node:assert/strict';
const THREE = await import('three');
const { Room } = await import('../public/src/room.js');
const { Player } = await import('../public/src/player.js');
const { levelCollision } = await import('../public/src/collision.js');
const { saveRoom, restoreRoom, toJSON, fromJSON } = await import('../public/src/savegame.js');
const { centroid } = await import('../public/src/levelutil.js');
const { Effects } = await import('../public/src/effects.js');
const { SEG_BLAST } = await import('../public/src/rdl.js');

let failures = 0;
async function test(name, fn) {
	try { await fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.stack); }
}
const quiet = new Proxy({}, { get: () => () => {} });
const env = () => ({ effects: Object.assign(new Effects(new THREE.Scene(), null), { sfx: quiet }), sfx: quiet, hud: quiet, headless: true });
// The level with `rocks` (segment -> texture) full of rock.
async function open(rocks) {
	const room = new Room(env(), { solo: true });
	await room.load('descent/level01', 1, level => {
		for (const [id, texture] of Object.entries(rocks)) Object.assign(level.segments[id], { special: SEG_BLAST, marks: texture && [texture] });
		return { world: levelCollision(level), named: new Map() };
	});
	const pilot = room.join(0, new Player());
	pilot.ship.quad = true;
	for (const e of [...room.enemies.list]) if (!e.reactor) { room.enemies.list.splice(room.enemies.list.indexOf(e), 1); room.enemies.remove(e); }
	return { room, pilot, seg: id => room.level.segments[id] };
}
// A bolt of weapon `id` from the middle of segment `from` toward the side it shares with `to` (or a point), and what comes of it.
function fire(room, pilot, id, from, to, off = [0, 0, 0]) {
	const s = room.level.segments[from], pos = new THREE.Vector3(...s.center);
	const goal = new THREE.Vector3(...(Array.isArray(to) ? to : centroid(s.sideCorners[s.neighbors.indexOf(to)]))).add(new THREE.Vector3(...off));
	const vel = goal.sub(pos).normalize().multiplyScalar(100);
	room.projectiles.fire({ pos, vel, owner: 'player', damage: 10, color: 0xffffff, weapon: id, radius: 0.5, ship: pilot.ship });
	for (let i = 0; i < 60; i++) room.projectiles.update(1 / 60, [], room.enemies);
}
const worn = r => r ? r.worn.reduce((a, b) => a + b) : 1;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a}, not ${b}`);

const LASER = 0, VULCAN = 11, SPREADFIRE = 12, PLASMA = 13, FUSION = 14;
for (const [name, texture, id, n] of [['laser', 'rock187', LASER, 9], ['quad laser', 'rock187', LASER, 6], ['spreadfire', 'rock187', SPREADFIRE, 6], ['vulcan', 'rock177', VULCAN, 20], ['plasma', 'rock254', PLASMA, 6], ['fusion', 'rock131', FUSION, 2]]) {
	await test(`${name}: ${n} bolts open its rock, and nothing else does`, async () => {
		const { room, pilot, seg } = await open({ 1: texture });
		pilot.ship.quad = name === 'quad laser';
		for (const other of [LASER, VULCAN, SPREADFIRE, PLASMA, FUSION, 8]) if (other !== id && !(texture === 'rock187' && [LASER, SPREADFIRE].includes(other))) fire(room, pilot, other, 0, 1);
		near(worn(seg(1).rock), 0);
		for (let i = 1; i < n; i++) { fire(room, pilot, id, 0, 1); near(worn(seg(1).rock), i / n); }
		assert.equal(room.world.lineClear(new THREE.Vector3(...seg(0).center), new THREE.Vector3(...seg(2).center)), false);
		assert.equal(room.enemies.passable(0, seg(0).neighbors.indexOf(1)), false);
		fire(room, pilot, id, 0, 1);
		assert.equal(seg(1).rock, null);
		assert.equal(room.world.lineClear(new THREE.Vector3(...seg(0).center), new THREE.Vector3(...seg(2).center)), true);
		assert.equal(room.enemies.passable(0, seg(0).neighbors.indexOf(1)), true);
	});
}
await test('fusion goes on into the segment beyond, not past it', async () => {
	const { room, pilot, seg } = await open({ 5: 'rock131', 6: 'rock131', 7: 'rock131' });
	fire(room, pilot, FUSION, 4, 5);
	near(worn(seg(5).rock), 0.5); near(worn(seg(6).rock), 0.5); near(worn(seg(7).rock), 0);
	fire(room, pilot, FUSION, 4, 5);
	assert.ok(!seg(5).rock && !seg(6).rock); near(worn(seg(7).rock), 0);
});
await test('a bolt between two segments does both', async () => {
	const { room, pilot, seg } = await open({ 9: 'rock187', 10: 'rock187' });
	const down = s => seg(s).sideCorners[seg(s).neighbors.indexOf(s + 5)], [a, b] = [down(4), down(5)];
	const edge = a.filter(p => b.some(q => Math.hypot(...p.map((x, i) => x - q[i])) < 0.01));
	assert.equal(edge.length, 2);
	fire(room, pilot, LASER, 4, centroid(edge));
	near(worn(seg(9).rock), 1 / 6); near(worn(seg(10).rock), 1 / 6);
	fire(room, pilot, LASER, 4, 9);
	near(worn(seg(9).rock), 2 / 6); near(worn(seg(10).rock), 1 / 6);
});
await test('a powerup inside is hidden, then shows as the rock wears past it', async () => {
	const { room, pilot, seg } = await open({ 1: 'rock187' });
	const eye = new THREE.Vector3(...seg(0).center), at = new THREE.Vector3(...seg(1).center), side = seg(0).neighbors.indexOf(1);
	const seen = () => room.world.lineClear(eye, at); // (its picture is flat, at its middle)
	assert.ok(!seen() && room.rocks.blocksSight(0, side));
	for (let i = 0; i < 5; i++) fire(room, pilot, LASER, 0, 1);
	assert.ok(seg(1).rock && seen() && !room.rocks.blocksSight(0, side));
});
await test('one mark does for all the segments joined to it, each by the nearest', async () => {
	const { seg } = await open({ 0: 'rock187', 1: null, 5: 'rock131', 6: null, 7: null });
	assert.deepEqual([0, 1, 5, 6, 7].map(i => seg(i).rock.texture), ['rock187', 'rock187', 'rock131', 'rock131', 'rock131']);
});
await test('undermine/level01: its tunnels are marked, and the marks themselves are gone', async () => {
	const room = await Room.open('undermine/level01', env(), { solo: true }), { level } = room;
	assert.equal(room.rocks.list.length, level.segments.filter(s => s.special === SEG_BLAST).length);
	assert.equal(new Set(room.rocks.list.map(r => r.texture)).size, 4);
	assert.ok(!level.doors.some(d => d.sides.some(s => level.segments[s.segment].special === SEG_BLAST)));
});
await test('in a region, rock wearing back bares the rock beside it', async () => {
	const { room, pilot, seg } = await open({ 4: 'rock187', 5: 'rock187', 9: 'rock187', 10: 'rock187' }), shows = (a, b) => room.rocks._exposed(room.rocks.sides.find(s => s.r === seg(a).rock && s.r.seg.neighbors[s.k] === b));
	assert.ok(shows(4, 3) && !shows(9, 4) && !shows(5, 4));
	fire(room, pilot, LASER, 3, 4);
	near(worn(seg(4).rock), 1 / 6);
	assert.ok(shows(9, 4) && shows(5, 4) && !shows(10, 5));
	for (let i = 0; i < 5; i++) fire(room, pilot, LASER, 3, 4);
	assert.ok(!seg(4).rock && seg(9).rock && seg(5).rock);
	for (const [from, to] of [[4, 9], [4, 5], [5, 10]]) { for (let i = 0; i < 6; i++) fire(room, pilot, LASER, from, to); assert.equal(seg(to).rock, null); }
});
await test('two side by side, worn back, leave no thin wall between them', async () => {
	const { room, pilot, seg } = await open({ 9: 'rock187', 10: 'rock187' }), { world } = room, side = (a, b) => seg(a).sideCorners[seg(a).neighbors.indexOf(b)];
	const top = side(4, 9).filter(p => side(5, 10).some(q => Math.hypot(...p.map((x, i) => x - q[i])) < 0.01)), mid = centroid(side(9, 10));
	const at = d => new THREE.Vector3(...centroid(top)).lerp(new THREE.Vector3(...mid), d * 2); // (this far down the side between them)
	const across = d => { const n = new THREE.Vector3(...seg(10).center).sub(new THREE.Vector3(...seg(9).center)).normalize().multiplyScalar(2); return world.lineClear(at(d).sub(n), at(d).add(n)); };
	for (let i = 0; i < 4; i++) { fire(room, pilot, LASER, 4, 9); fire(room, pilot, LASER, 5, 10); }
	near(worn(seg(9).rock), 4 / 6); near(worn(seg(10).rock), 4 / 6);
	for (const d of [0.05, 0.15, 0.25, 0.35]) assert.ok(across(d), `a wall ${d} down`);
	// One alone: the side between them shows the other's rock, whole.
	const b = await open({ 9: 'rock187', 10: 'rock187' });
	for (let i = 0; i < 4; i++) fire(b.room, b.pilot, LASER, 4, 9);
	assert.ok(!b.room.world.lineClear(at(0.2).add(new THREE.Vector3(...b.seg(9).center).sub(at(0.2)).setLength(2)), new THREE.Vector3(...b.seg(10).center)));
});
await test('a saved game keeps how worn each is', async () => {
	const { room, pilot } = await open({ 1: 'rock187', 5: 'rock131', 6: 'rock131' });
	fire(room, pilot, LASER, 0, 1); fire(room, pilot, FUSION, 4, 5); fire(room, pilot, FUSION, 4, 5);
	const save = fromJSON(toJSON(saveRoom(room, pilot))), b = await open({ 1: 'rock187', 5: 'rock131', 6: 'rock131' });
	restoreRoom(b.room, b.pilot, save);
	near(worn(b.seg(1).rock), 1 / 6);
	assert.ok(!b.seg(5).rock && !b.seg(6).rock);
	fire(b.room, b.pilot, LASER, 0, 1);
	near(worn(b.seg(1).rock), 2 / 6);
});
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
