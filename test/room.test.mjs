// Run with: node test/room.test.mjs
// The room (src/room.js) as the server runs it, without pages: the same seed
// and commands play out the same, and the co-op rules (shared keys and doors,
// robots after the ships, ships coming back, the sector's end and what the
// ships keep, ships safe until their pilots launch), and anarchy's.
import assert from 'node:assert/strict';
import '../server/env.js';
const { Room, TICK, MINE_GRACE, shipDrops } = await import('../public/src/room.js');
const { Vector3, Quaternion } = await import('three');

let failures = 0;
async function test(name, fn) {
	try { await fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}

// A room with nothing to draw or play; each ship's HUD messages are kept
// (messages: id -> [text]).
const messages = new Map();
const nothing = new Proxy({}, { get: () => () => {} });
const env = () => ({
	headless: true, sfx: nothing,
	effects: { clips: new Map(), playClip(id) { return this.clips.has(id); }, flash() {}, sparks() {}, spawn() {}, track: () => ({}), untrack() {} },
	forShip: id => ({ sfx: nothing, hud: { message: text => messages.set(id, [...messages.get(id) ?? [], text]), flash() {} } }),
});
const command = (i, q, o = {}) => ({ seq: i, q: q.toArray(), thrust: [0, 0, 0], boost: false, fire: false, firePress: false, missile: false, missilePress: false, flare: 0, bomb: false, select: -1, ...o });

// Pilots fly (or sit still) for `secs`: each tick, `cmd(i, pilot)` (none: still).
function run(room, secs, cmd = () => ({})) {
	for (let i = 0; i < secs / TICK; i++) {
		for (const p of room.pilots.values()) room.command(p, command(p.last + 1, p.ship.quaternion, cmd(i, p)));
		room.step();
	}
}
// A ship moved to `pos`, still (and not setting off triggers on the way).
function put(room, s, pos) {
	s.position.copy(pos);
	s.velocity.set(0, 0, 0);
	s.segment = s.lastSeg = room.level.segmentAt(pos.x, pos.y, pos.z);
}

await test('the same seed and commands play out the same', async () => {
	const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.004);
	const play = async seed => {
		const room = await Room.open('descent/level01', env(), { seed });
		room.join(1);
		// A minute: flying about, turning and firing, which wakes the robots.
		run(room, 60, (i, p) => { p.ship.quaternion.multiply(turn); return { thrust: i % 600 < 300 ? [0, 0, -1] : [0.5, 0, 0.5], fire: i % 90 < 30, missilePress: i % 400 === 0 }; });
		return { robots: room.enemies.list.map(e => [e.id, ...e.position.toArray()]), ship: room.pilots.get(1).ship, shots: room.projectiles.list.length };
	};
	const [a, b] = [await play(7), await play(7)];
	assert.ok(a.robots.some((r, i) => i > 0), 'no robots');
	assert.deepEqual(a.robots, b.robots);
	assert.deepEqual([a.ship.position.toArray(), a.ship.shields, a.ship.score, a.shots], [b.ship.position.toArray(), b.ship.shields, b.ship.score, b.shots]);
});

const room = await Room.open('descent/level01', env(), { seed: 3 });
const askBack = (i, p) => p === B ? { respawn: true } : {}; // (B's pilot wants another ship)
const A = room.join(1), B = room.join(2);
const ship = { A: A.ship, B: B.ship };

await test('ships start at different player starts', () => {
	assert.ok(ship.A.position.distanceTo(ship.B.position) > 1);
	assert.equal(room.join(3).start, 2);
	room.leave(3);
});

await test('one ship\'s key opens a door for the other', () => {
	const door = room.doors.list[1], side = door.sides[0];
	const at = door.center.clone().addScaledVector(side.normal, ship.B.radius + 0.2);
	put(room, ship.B, at);
	run(room, 0.2);
	assert.equal(door.state, 'closed');
	assert.match(messages.get(2)?.at(-1) ?? '', /RED KEY REQUIRED/);
	const key = room.pickups.list.find(p => p.kind === 'key' && p.key === 'red');
	put(room, ship.A, key.object.position);
	run(room, 0.1);
	assert.ok(ship.B.keys.has('red'), 'B hasn\'t the key A picked up');
	put(room, ship.B, at);
	run(room, 0.2);
	assert.ok(door.state === 'opening' || door.state === 'open', door.state);
});

await test('a robot goes after the ship that woke it, then a nearer one it sees', () => {
	const e = room.enemies.list.find(e => !e.reactor && !e.def.boss);
	const far = new Vector3(), near = new Vector3();
	// Ships in the robot's own segment and the one next to it, B the nearer.
	const seg = room.level.segments[e.segment], next = seg.neighbors.find(n => n >= 0);
	far.fromArray(room.level.segments[next].center);
	near.copy(e.position).lerp(far, 0.3);
	put(room, ship.A, far);
	room.enemies.noise(ship.A.position, 1000, ship.A);
	assert.equal(e.target, ship.A);
	put(room, ship.B, near);
	run(room, 0.1);
	assert.equal(e.target, ship.B);
	// Hit by A, it goes after A.
	e.damage(0.01, null, null, ship.A);
	assert.equal(e.target, ship.A);
});

await test('a destroyed ship comes back once its pilot asks, from 4 seconds on, new, at its start', () => {
	const life = B.life, score = ship.B.score = 1234;
	ship.B.secondary[0] = 1;
	ship.B.invuln = 0; // (a new ship's moment of safety)
	ship.B.damage(1e6);
	run(room, 3.9, askBack);
	assert.equal(ship.B.alive, false, 'back too soon');
	run(room, 1);
	assert.equal(ship.B.alive, false, 'back unasked');
	run(room, 0.1, askBack);
	assert.equal(ship.B.alive, true);
	assert.equal(B.life, (life + 1) & 255);
	assert.equal(ship.B.shields, 100);
	assert.equal(ship.B.secondary[0], 6);
	assert.equal(ship.B.score, score, 'its score is kept');
	assert.equal(ship.B.keys, room.keys, 'it has the room\'s keys');
});

await test('the sector ends when every ship still flying is out', () => {
	room._exit(ship.A);
	run(room, 0.1);
	assert.equal(room.ended, null);
	assert.ok(!room.ships.includes(ship.A), 'out, but still in play');
	room._exit(ship.B);
	run(room, 0.1);
	assert.equal(room.ended, 'exit');
});

await test('the mine blows with a ship in it: that one starts over, the one out keeps what it had', async () => {
	await room.load('descent/level01', 1);
	room._exit(ship.A);
	ship.A.shields = 150;
	ship.A.secondary[0] = 1;
	room._reactorDestroyed();
	run(room, room.countdownTime + MINE_GRACE + 0.1);
	assert.equal(room.ended, 'blown');
	assert.equal(ship.B.alive, false);
	await room.load('descent/level02', 2);
	assert.deepEqual([ship.A.shields, ship.A.secondary[0]], [150, 1]);
	assert.deepEqual([ship.B.alive, ship.B.shields, ship.B.secondary[0]], [true, 100, 6]);
	assert.equal(room.ended, null);
	assert.equal(ship.A.exited, false);
});

await test('a ship is safe until its pilot launches, then has a new ship\'s grace', () => {
	// (Just into level02: both pages on the title screen.)
	run(room, 3, () => ({ waiting: true }));
	for (const s of [ship.A, ship.B]) {
		const before = s.shields;
		assert.equal(s.invuln, 1.5);
		s.damage(10);
		assert.equal(s.shields, before, 'hurt while waiting');
	}
	run(room, 2); // launched: the grace runs out
	run(room, 0.5, () => ({ waiting: true })); // (and isn't had again)
	const before = ship.B.shields;
	assert.equal(ship.B.invuln, 0);
	ship.B.damage(10);
	assert.equal(ship.B.shields, before - 10);
});

// Two ships in the open: A at a segment's centre facing B, `gap` ahead.
const { Matrix4 } = await import('three');
function faceOff(gap) {
	for (const seg of room.level.segments) for (const n of seg.neighbors) {
		if (n < 0) continue;
		const a = new Vector3().fromArray(seg.center), b = new Vector3().fromArray(room.level.segments[n].center);
		if (a.distanceTo(b) < gap + 2 || !room.world.lineClear(a, b)) continue;
		const at = a.clone().lerp(b, gap / a.distanceTo(b));
		put(room, ship.A, a);
		put(room, ship.B, at);
		ship.A.quaternion.setFromRotationMatrix(new Matrix4().lookAt(a, at, new Vector3(0, 1, 0)));
		for (const s of [ship.A, ship.B]) Object.assign(s, { invuln: 0, energy: 100 });
		room.projectiles.clear();
		return;
	}
	throw new Error('no room for two ships');
}
const fireOnce = lag => (i, p) => ({ view: room.tick + 1 - lag, ...(p === A && i === 0 ? { fire: true, firePress: true } : {}) });

await test('ships bump apart', () => {
	faceOff(15);
	put(room, ship.B, ship.B.position.clone().sub(ship.A.position).setLength(1).add(ship.A.position));
	run(room, TICK);
	assert.ok(ship.A.position.distanceTo(ship.B.position) >= ship.A.radius + ship.B.radius - 0.01);
});

await test('a ship\'s shots hurt another ship', () => {
	faceOff(15);
	const before = ship.B.shields;
	run(room, 0.5, fireOnce(0));
	assert.ok(ship.B.shields < before, `B's shields ${ship.B.shields}`);
});

await test('a shot hits a ship where its pilot saw it (lag compensation), not where it is now', () => {
	// B was in the way 10 ticks ago, as A's page drew it; it's since gone.
	const away = new Vector3().fromArray(room.level.segments.at(-1).center);
	const shot = lag => {
		faceOff(15);
		run(room, 0.3);
		put(room, ship.B, away);
		const before = ship.B.shields;
		run(room, 0.5, fireOnce(lag));
		return before - ship.B.shields;
	};
	assert.ok(shot(10) > 0, 'missed what A saw');
	assert.equal(shot(0), 0, 'hit what A didn\'t see');
});

await test('a destroyed ship tumbles 2 s, then blows up and spews what it carried', () => {
	const s = ship.B, far = room.level.segments.map(g => new Vector3().fromArray(g.center)).sort((a, b) => b.distanceTo(s.position) - a.distanceTo(s.position))[0];
	put(room, ship.A, far); // (out of reach of what's spewed)
	Object.assign(s, { invuln: 0, laserLevel: 3, quad: true, primaries: [true, true, false, true, false], vulcanAmmo: 1234, secondary: [5, 8, 5, 1, 4], cloak: 10 });
	// Lasers 2, quad, plasma, the vulcan with its rounds, 4 of 5 concussion (a
	// pack), 6 of 8 homing (a pack and 2), 5 proximity (2 packs), smart, 3 of 4 mega, cloak.
	const drops = ['2', '1', '3', '3', '12', '15', '13:1234', '11', '19', '18', '18', '17', '17', '20', '21', '21', '21', '23'];
	assert.deepEqual(shipDrops(s).map(d => d.join(':')), drops);
	assert.deepEqual(shipDrops({ ...s, primaries: [true, false, false, false, false], quad: false, laserLevel: 1, vulcanAmmo: 201, secondary: [3, 0, 0, 0, 0], cloak: 0 })
		.map(d => d.join(':')), ['2', '1', '22:200', '22:200', '10', '10', '10']);
	const before = new Set(room.pickups.list.map(p => p.id));
	s.damage(1e6);
	run(room, 1.9);
	assert.ok(!s.blown && room.pickups.list.every(p => before.has(p.id)), 'spewed too soon');
	run(room, 0.2);
	const spewed = room.pickups.list.filter(p => !before.has(p.id));
	assert.ok(s.blown);
	assert.equal(spewed.length, drops.length);
	assert.ok(spewed.every(p => p.vel && p.life === Infinity));
	const start = spewed.map(p => p.object.position.clone());
	run(room, 0.6);
	assert.ok(spewed.every((p, i) => p.object.position.distanceTo(start[i]) > 0.1), 'not flying');
	run(room, 1.2, askBack); // (3.9 s)
	assert.ok(!s.alive, 'back too soon');
	run(room, 0.2, askBack);
	assert.ok(s.alive, 'not back');
});

await test('anarchy: no robots or hostages, 8 ships, and a ship destroyed scores its destroyer 1', async () => {
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy' });
	assert.deepEqual(ar.enemies.list.map(e => !!e.reactor), [true]);
	assert.ok(!ar.pickups.list.some(p => p.kind === 'hostage') && ar.pickups.list.length > 0);
	const ps = [1, 2, 3, 4, 5, 6, 7, 8].map(id => ar.join(id));
	assert.ok(ps.every(Boolean) && ar.join(9) === null);
	const [a, b] = ps.map(p => p.ship);
	for (const s of [a, b]) s.invuln = 0;
	b.damage(1e6, true, a);
	a.damage(1e6, true, a); // (its own blast: nothing)
	run(ar, TICK);
	assert.deepEqual([a.score, b.score], [1, 0]);
});

await test('anarchy: every key from the start, the level\'s keys and hostages shields instead', async () => {
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy' });
	assert.deepEqual([...ar.keys].sort(), ['blue', 'gold', 'red']);
	assert.ok(!ar.pickups.list.some(p => p.kind === 'key'));
	const co = await Room.open('descent/level01', env(), { seed: 3 }), keys = co.pickups.list.filter(p => p.kind === 'key').length;
	assert.ok(keys > 0 && co.keys.size === 0);
	const hostages = co.pickups.list.filter(p => p.kind === 'hostage').length;
	assert.ok(hostages > 0 && !ar.pickups.list.some(p => p.kind === 'hostage'));
	assert.equal(ar.pickups.list.filter(p => p.powerup === 2).length, co.pickups.list.filter(p => p.powerup === 2).length + keys + hostages);
});

await test('anarchy: missiles fired, every 4th bomb, and cloaks and invulnerability run out are put back in the mine, for good', async () => {
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy' });
	const [a, b] = [1, 2].map(id => ar.join(id).ship);
	ar.pickups.clips.set(25, ar.pickups.clips.get(23)); // (level 1 has no invulnerability to load the sprite of)
	const placed = () => ar.pickups.list.filter(p => !p.vel).map(p => p.powerup);
	const before = placed();
	run(ar, TICK);
	Object.assign(a, { secondary: [0, 1, 5, 1, 1], cloak: 0.05, invulnerable: 0.05, shields: 1e5 });
	b.cloak = 30;
	b.invuln = 0;
	b.damage(1e6, true, a); // (its cloak is spewed: not put back)
	run(ar, 4, () => ({ bomb: true }));
	for (const i of [1, 3, 4]) run(ar, 1, k => k === 0 ? { select: 5 + i } : { missile: true, missilePress: k === 1 });
	const back = placed().slice(before.length);
	assert.deepEqual(a.secondary, [0, 0, 0, 0, 0]);
	assert.deepEqual(back.sort((x, y) => x - y), [17, 18, 20, 21, 23, 25]);
	assert.ok(ar.pickups.list.filter(p => !p.vel).every(p => p.life === Infinity));
	assert.equal(ar.pickups.list.filter(p => p.powerup === 23 && p.vel).length, 1);
});

await test('offline, a new ship switches the matcens off and mends the robots left', async () => {
	const solo = await Room.open('descent/level03', env(), { seed: 3, solo: true }), p = solo.join(1), s = p.ship; // (level01 has no matcens)
	const m = solo.matcens.list[0], e = solo.enemies.list.find(e => !e.reactor);
	solo.matcens.trigger(m.segment);
	e.hp = 1;
	s.invuln = 0;
	s.damage(1e6);
	run(solo, 4.1, () => ({ respawn: true }));
	assert.ok(s.alive && !m.on && e.hp === e.def.hp);
});

await test('a ship destroyed in the countdown is out of the sector: no new ship, and alone, the sector is over', async () => {
	const solo = await Room.open('descent/level01', env(), { seed: 3, solo: true }), s = solo.join(1).ship;
	solo.enemies.reactor.damage(1e6);
	run(solo, 0.1);
	assert.ok(solo.counting);
	s.invuln = 0;
	s.damage(1e6);
	run(solo, 5, () => ({ respawn: true }));
	assert.ok(!s.alive, 'a new ship');
	assert.equal(solo.ended, 'exit');
});

await test('a pilot who leaves: its ship spews what it carried, once launched; not before', async () => {
	const co = await Room.open('descent/level01', env(), { seed: 3 });
	const count = () => co.pickups.list.length, before = (co.join(1), co.join(2), count());
	co.leave(2); // (never launched)
	assert.equal(count(), before);
	const s = co.join(3).ship;
	run(co, 0.1);
	const drops = shipDrops(s).length;
	co.leave(3);
	assert.equal(count(), before + drops);
	assert.deepEqual([...co.pilots.keys()], [1]);
});

await test('difficulty: the data\'s column for robots, and the countdown 30 + 15 a step below Insane; anarchy\'s 60', async () => {
	const [easy, hard] = await Promise.all([0, 4].map(difficulty => Room.open('descent/level01', env(), { seed: 3, difficulty })));
	const gd = easy.gd, e = easy.enemies.list.find(e => !e.reactor), h = hard.enemies.list.find(o => o.robotId === e.robotId);
	assert.deepEqual([e.def.speed, h.def.speed], [gd.robots[e.robotId].max_speed[0], gd.robots[e.robotId].max_speed[4]]);
	assert.deepEqual([easy.countdownTime, hard.countdownTime], [90, 30]);
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy', difficulty: 4 });
	assert.equal(ar.countdownTime, 60);
});

await test('anarchy: the reactor can\'t be hurt until reactorSafe minutes are up (-1: ever)', async () => {
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy', reactorSafe: 5 });
	const s = ar.join(1).ship;
	run(ar, 0.1);
	messages.delete(1);
	ar.enemies.reactor.damage(1e6, null, null, s);
	ar.enemies.reactor.damage(1e6, null, null, s); // (told once)
	run(ar, TICK);
	assert.ok(ar.enemies.reactor && !ar.counting);
	assert.deepEqual(messages.get(1), ['REACTOR INVULNERABLE<small>FOR 05:00</small>'], "its pilot told it's safe");
	ar.startedAt -= 5 * 60;
	run(ar, TICK);
	ar.enemies.reactor.damage(1e6);
	run(ar, TICK);
	assert.ok(!ar.enemies.reactor && ar.counting);
	ar.reactorSafe = -1;
	await ar.load('descent/level01', 1);
	ar.startedAt -= 1e6;
	run(ar, TICK);
	ar.enemies.reactor.damage(1e6);
	run(ar, TICK);
	assert.ok(ar.enemies.reactor && !ar.counting);
});

await test('anarchy: the reactor is destroyed at the time limit, and at the kill limit', async () => {
	const ar = await Room.open('descent/level01', env(), { seed: 3, rules: 'anarchy', reactorSafe: -1, timeLimit: 5 });
	ar.join(1);
	run(ar, 1);
	assert.ok(!ar.counting);
	ar.startedAt -= 5 * 60;
	run(ar, TICK);
	assert.ok(!ar.enemies.reactor && ar.counting && ar.countdown > 59);
	Object.assign(ar, { timeLimit: 0, killLimit: 2 });
	await ar.load('descent/level01', 1);
	const [a, b] = [ar.pilots.get(1).ship, ar.join(2).ship];
	run(ar, 0.1);
	for (const s of [a, b]) s.invuln = 0;
	b.damage(1e6, true, a);
	run(ar, TICK * 2);
	assert.ok(ar.kills === 1 && !ar.counting);
	run(ar, 5, () => ({ respawn: true }));
	b.invuln = 0;
	b.damage(1e6, true, a);
	run(ar, TICK * 2);
	assert.ok(ar.kills === 2 && ar.counting);
	assert.deepEqual([a.kills, a.deaths, b.kills, b.deaths, b.totalDeaths], [2, 0, 0, 2, 2], 'kills and deaths');
	await ar.load('descent/level01', 1);
	assert.deepEqual([b.deaths, b.totalDeaths], [0, 2], "the level's deaths start over; the room's don't");
});

await test("the host's NEXT LEVEL destroys the reactor, whatever the limits; the room says the host did", async () => {
	const co = await Room.open('descent/level01', env(), { seed: 3 });
	co.join(1);
	run(co, 1);
	assert.ok(co.enemies.reactor && !co.counting && !co.byHost);
	co.endLevel();
	run(co, TICK * 2);
	assert.ok(!co.enemies.reactor && co.counting && co.byHost);
	await co.load('descent/level01', 1);
	assert.ok(!co.byHost && !co.counting);
});

await test('homing missiles picked up with none on board switch from concussion; out of a kind, the next lower one (never bombs)', async () => {
	const co = await Room.open('descent/level01', env(), { seed: 3 }), p = co.join(1), s = p.ship, a = p.arsenal;
	run(co, 0.1);
	s.secondary = [3, 0, 0, 0, 0];
	s.secondary[1] = 4;
	co._picked(s, 'secondary', 'HOMING', { slot: 1, count: 4 });
	assert.equal(a.secondary, 1);
	a.secondary = 0;
	s.secondary[1] = 5;
	co._picked(s, 'secondary', 'HOMING', { slot: 1, count: 1 }); // (had some: no switch)
	assert.equal(a.secondary, 0);
	s.secondary = [0, 2, 4, 1, 0];
	a.secondary = 4; // (mega, run out)
	a._nextSecondary(s);
	assert.equal(a.secondary, 3);
	s.secondary = [1, 0, 4, 0, 0];
	a.secondary = 3;
	a._nextSecondary(s);
	assert.equal(a.secondary, 0, 'past the bombs');
	s.secondary = [0, 0, 4, 2, 0];
	a.secondary = 1;
	a._nextSecondary(s);
	assert.equal(a.secondary, 3, 'none lower: the next higher, past the bombs');
});

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
