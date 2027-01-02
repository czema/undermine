// Run with: node test/online.test.mjs
// Online play without a browser: the server (server/main.js, here on port
// 8091) and two pages' worth of net/online.js, each with its room as a page
// keeps it (net/mirror.js), flying and predicting its own ship through 150 ms
// of simulated lag. Checks that each page has the room as the server does,
// that a robot attacks both ships, that one ship's key opens a door for the
// other, that a destroyed ship comes back, and that once both are out of the
// mine the host starts the next level for both; and the lobby: a game
// forming and starting, joining by the game's number, new games, join
// policies, the host's options, removing a player, and the host's
// handover. (The game's rules themselves:
// test/room.test.mjs.) The rooms run in this thread (WORKERS=0), to look in.
import assert from 'node:assert/strict';
process.env.PORT ??= '8091'; // (another, to run several at once)
process.env.WORKERS = '0';
await import('../server/main.js');
const { rooms } = await import('../server/rooms.js');
const { Online } = await import('../public/src/net/online.js');
const { readCommand, packCommands, readCommands, BUTTONS } = await import('../public/src/net/protocol.js');
const { Room, TICK } = await import('../public/src/room.js');
const { Player } = await import('../public/src/player.js');
const { LASER_LEVELS, VULCAN_MAX, SECONDARIES } = await import('../public/src/weapons.js');
const { Vector3 } = await import('three');

let failures = 0;
async function test(name, fn) {
	try { await fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(ok, secs = 20) {
	for (const end = performance.now() + secs * 1000; !await ok();) {
		if (performance.now() > end) throw new Error(`waited ${secs} s`);
		await sleep(25);
	}
}
const SERVER = `ws://127.0.0.1:${process.env.PORT}/play`;
const IDLE = { thrust: [0, 0, 0], boost: false, fire: false, firePress: false, missile: false, missilePress: false, flare: 0, bomb: false, select: -1 };

// A page: its room (as a page online keeps it: filled from snapshots), its
// ship, and the HUD messages it was sent.
const nothing = new Proxy({}, { get: () => () => {} });
async function page(lag, jitter, what) {
	const net = new Online(SERVER, { lag, jitter }), ship = new Player();
	const fx = { clips: new Map(), playClip: () => true, flash() {}, sparks() {}, spawn() {}, track: () => ({}), untrack() {} };
	const room = new Room({ headless: true, effects: fx, sfx: nothing }, { mirror: true });
	const pg = { net, room, ship, was: new Vector3(), messages: [] };
	ship.predicted = true;
	net.attach(room, { fx, sfx: nothing, hud: { message: text => pg.messages.push(text), flash() {} } });
	const enter = async () => {
		await room.load(net.level, net.depth);
		ship.setShip(room.gd);
		ship.level = room.level;
		await net.ready();
		net.receive(ship, room.world, pg.was, true);
	};
	net.onLevel = name => { pg.loading = name && enter(); };
	net.onRoom = r => { pg.lobby = r; };
	net.onGo = secs => { pg.go = secs; };
	await net.join(what);
	return pg;
}

// Waits below are for what's awaited (`until`), up to LONG: on a busy machine
// it may take a while. Only what mustn't happen is given a set time.
const LONG = 15;
// The pages fly by the clock, as the browser does, for `secs`, or until
// `until()`: each step, `cmd(step, page)` (none: still).
async function fly(secs, cmd = () => ({}), until = () => false) {
	const t0 = performance.now(), steps = Math.round(secs / TICK);
	for (let done = 0; done < steps && !until();) {
		await sleep(4);
		if (process.env.LATE && !done) while (performance.now() - t0 < 3.5 * TICK * 1000); // (LATE=1: a late wake, three steps at once)
		for (const p of pages) p.net.receive(p.ship, p.room.world, p.was, true);
		for (const due = Math.min(steps, Math.floor((performance.now() - t0) / (TICK * 1000))); done < due; done++) {
			for (const p of pages) {
				p.was.copy(p.ship.position);
				const c = { ...IDLE, ...cmd(done, p) };
				p.net.command(c, p.ship.quaternion);
				p.ship.update(TICK, c, p.room.world, null);
			}
		}
		for (const p of pages) { p.net.flush(); p.net.frame(1 / 60, null, 0); }
	}
}
// On the server: ship `s` moved to `pos`, still.
function put(s, pos) {
	s.position.copy(pos);
	s.velocity.set(0, 0, 0);
	s.segment = s.lastSeg = server.level.segmentAt(pos.x, pos.y, pos.z);
}
const ids = list => list.map(x => x.id).sort((a, b) => a - b);

await test('the server takes only well-formed commands', () => {
	const ok = [1, 0, 0, 0, 0, 1, 0, 0, -1, 3, 2], bit = k => 1 << BUTTONS.indexOf(k), flare = n => n << BUTTONS.length;
	assert.ok(readCommand(ok));
	for (const bad of [null, {}, ok.slice(1), [...ok.slice(0, 10), null], [1, 0, 0, 0, 0, 0, 0, 0, -1, 0, -1], [1, 0, 0, 0, 0, 1, 0, 0, '-1', 0, -1],
		[1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 10], [1, 0, 0, 0, 0, 1, 0, 0, -1, 0.5, -1], [1, 0, 0, 0, 0, 1, 0, 0, -1, flare(3), -1]])
		assert.equal(readCommand(bad), null, JSON.stringify(bad));
	// (Made a unit quaternion, and thrust 1 long.)
	const c = readCommand([1, 0, 0, 0, 0, 1.5, 3, 0, 4, bit('boost') | bit('fire') | bit('noclip') | bit('waiting') | flare(2), 2]);
	assert.deepEqual([c.q, c.thrust, c.boost, c.fire, c.missile, c.noclip, c.loadout, c.waiting, c.flare, c.select],
		[[0, 0, 0, 1], [0.6, 0, 0.8], true, true, false, true, false, true, 2, 2]);
	// In binary, two at a time; a message of the wrong length is none.
	const two = packCommands([ok, [2, 5, 0, 0.6, 0, 0.8, 0, 0, -1, bit('fire'), -1]]);
	assert.deepEqual(readCommands(two).map(c => [c.seq, c.view, c.fire, c.select]), [[1, 0, true, 2], [2, 5, true, -1]]);
	assert.ok(Math.abs(readCommands(two)[1].q[1] - 0.6) < 1e-4);
	assert.deepEqual(readCommands(two.slice(0, -1)), []);
	assert.deepEqual(readCommands(new Uint8Array(0)), []);
});

await test('a game that isn\'t there is refused', async () => {
	const net = new Online(SERVER);
	await assert.rejects(net.join({ game: 999 }), /that game is over/);
	assert.deepEqual(await net.list(), []); // (and the page can ask again)
	net.close();
});

// A game forms: two pages in its waiting room; the second's START is
// nothing (it isn't the host), the first's opens the room, which waits for
// both to have the level, then counts down, then runs.
const first = await page(150, 20, { new: true, rules: 'coop', policy: 'open', level: 'descent/level01', name: 'Ann', guid: 'ann' });
const pages = [first, await page(150, 20, { game: first.net.game, name: 'Bo', guid: 'bo' })];
await until(() => pages.every(p => p.lobby?.players.length === 2));
const formed = first.lobby;
pages[1].net.send({ start: true });
await sleep(300);
const startedByGuest = rooms.has(first.net.game);
first.net.send({ set: { debug: true } }); // (a debug game: no-clip and loadout, tested below)
first.net.send({ start: true });
await until(() => pages.every(p => p.loading));
const server = await rooms.get(first.net.game);
await Promise.all(pages.map(p => p.loading));
const heldTillReady = server.held;
await until(() => !server.held);

await test('a game forms in its waiting room; its host starts it; it runs once both pages have the level, after a countdown', () => {
	assert.deepEqual([formed.forming, formed.ready, formed.host, formed.players.map(p => p.name)], [true, true, first.net.id, ['Ann', 'Bo']]);
	assert.deepEqual([formed.players.map(p => p.player), pages.map(p => p.net.player)], [[0, 1], [0, 1]]); // (their colours, as they fly)
	assert.equal(startedByGuest, false, 'not the host, and it started');
	assert.ok(heldTillReady);
	assert.deepEqual(pages.map(p => p.go), [5, 5]);
});

await test('once a game starts, its mode and most players are fixed; who may join is not, nor debug (from the next level)', async () => {
	first.net.send({ set: { rules: 'anarchy', max: 2, debug: false, policy: 'closed' } });
	await until(() => first.lobby.policy === 'closed');
	assert.deepEqual([first.lobby.rules, first.lobby.max, first.lobby.debug, first.lobby.debugNow], ['coop', 4, false, true]);
	assert.equal((await rooms.get(first.net.game)).debug, true, 'the level playing is still a debug one');
	first.net.send({ set: { policy: 'open', debug: true } });
	await until(() => first.lobby.policy === 'open' && first.lobby.debug);
});

await test('the second joins by the game number; a new game is another; the first to join hosts', async () => {
	assert.equal(pages[1].net.game, pages[0].net.game);
	const other = new Online(SERVER), w = await other.join({ new: true, rules: 'coop' });
	assert.notEqual(w.game, pages[0].net.game);
	const games = await new Online(SERVER).list();
	assert.deepEqual(games.map(g => [g.id, g.rules, g.forming, g.ships, g.max, g.host, g.policy]),
		[[pages[0].net.game, 'coop', false, 2, 4, 'Ann', 'open'], [w.game, 'coop', true, 1, 4, 'Material Defender', 'restricted']]);
	other.close();
	await until(() => !rooms.has(w.game)); // (the empty game closes)
});

const conns = [], at = async what => { const n = new Online(SERVER); n.onRoom = r => { n.lobby = r; }; conns.push(n); await n.join(what); return n; };
await test('join policies: closed refuses strangers once it starts; restricted takes its password, or a player it has had; the host goes to the next to join', async () => {
	const list = async () => (await new Online(SERVER).list());
	const closed = await at({ new: true, policy: 'closed', name: 'Cy', guid: 'cy' });
	await at({ game: closed.game, guid: 'early' });
	closed.send({ start: true });
	await until(() => rooms.has(closed.game));
	await assert.rejects(at({ game: closed.game, guid: 'someone' }), /closed/);
	const di = await at({ new: true, policy: 'restricted', password: 'pw', name: 'Di', guid: 'di' }), r = di.game;
	await assert.rejects(at({ game: r, guid: 'x' }), /wrong password/);
	const ed = await at({ game: r, password: 'pw', name: 'Ed', guid: 'ed' });
	di.close();
	await until(async () => (await list()).find(g => g.id === r).host === 'Ed');
	await at({ game: r, name: 'Di', guid: 'di' }); // (back without the password)
	ed.close();
	await until(async () => (await list()).find(g => g.id === r).host === 'Di');
	for (const n of conns.splice(0)) n.close();
	await until(async () => !(await list()).some(g => g.id === r || g.id === closed.game)); // (nor are empty games listed)
});

await test('a new game is anarchy, restricted, with a made-up password; only its host sets its options; a player it removes can\'t come back', async () => {
	const fy = await at({ new: true, name: 'Fy', guid: 'fy' });
	await until(() => fy.lobby);
	assert.equal(fy.lobby.policy, 'restricted');
	assert.match(fy.lobby.password, /^[A-Z2-9]{6}$/);
	const gu = await at({ game: fy.game, password: fy.lobby.password, name: 'Gu', guid: 'gu' });
	gu.send({ set: { max: 1 } });
	await sleep(200);
	assert.deepEqual([fy.lobby.rules, fy.lobby.max, fy.lobby.debug], ['anarchy', 8, false]); // (a new game's)
	fy.send({ set: { rules: 'coop' } });
	await until(() => gu.lobby?.rules === 'coop');
	assert.equal(gu.lobby.max, 4); // (a new mode: as many as it takes)
	fy.send({ set: { level: 'descent/level03', policy: 'open', max: '2' } });
	await until(() => gu.lobby.max === 2);
	assert.deepEqual([gu.lobby.next, gu.lobby.policy], ['descent/level03', 'open']);
	// The mode's own rules: a new game's, then the host's picks (nonsense ignored); everyone sees them.
	assert.deepEqual([gu.lobby.difficulty, gu.lobby.reactorSafe, gu.lobby.timeLimit, gu.lobby.killLimit], [1, 5, 0, '']);
	fy.send({ set: { difficulty: '3', reactorSafe: '-1', timeLimit: '7', killLimit: '25' } });
	await until(() => gu.lobby.killLimit === 25);
	assert.deepEqual([gu.lobby.difficulty, gu.lobby.reactorSafe, gu.lobby.timeLimit], [3, -1, 0]);
	gu.send({ set: { killLimit: '3' } }); // (not the host)
	fy.send({ set: { difficulty: 9, killLimit: '' } });
	await until(() => gu.lobby.killLimit === '');
	assert.equal(gu.lobby.difficulty, 3);
	await assert.rejects(at({ game: fy.game, guid: 'third' }), /full/);
	gu.closing = true; // (not reloaded: there's no page)
	fy.send({ kick: gu.id });
	await until(() => fy.lobby.players.length === 1);
	await assert.rejects(at({ game: fy.game, guid: 'gu' }), /removed/);
	for (const n of conns.splice(0)) n.close();
});
const ships = pages.map(p => server.pilots.get(p.net.id).ship);

await test('two ships join, at different starts', () => {
	assert.notEqual(pages[0].net.id, pages[1].net.id);
	assert.ok(pages[0].ship.position.distanceTo(pages[1].ship.position) > 1);
});

await test('each page has the room: its robots, pickups, doors and the other ship', async () => {
	const e = server.enemies.list[0], off = p => p.net.mirror.robots.get(e.id)?.position.distanceTo(e.position) ?? Infinity;
	await fly(0.5);
	await fly(LONG, () => ({}), () => pages.every(p => off(p) < 1)); // (drawn a little behind: not while it's fast)
	for (const p of pages) {
		assert.deepEqual([...p.net.mirror.now.ships.keys()], pages.filter(q => q !== p).map(q => q.net.id));
		assert.deepEqual(ids(p.room.enemies.list), ids(server.enemies.list));
		assert.deepEqual(ids(p.room.pickups.list), ids(server.pickups.list));
		assert.deepEqual(p.room.doors.list.map(d => d.state), server.doors.list.map(d => d.state));
		assert.ok(off(p) < 1, 'a robot far from where the server has it');
	}
});

// The last commands' round trip (none sent meanwhile); then each page's
// ship must be exactly where the server has it.
async function settle() {
	// (Commands go in twos: an odd one last would wait for the next, and none is coming.)
	for (const { net } of pages) if (net.outbox.length) { net._send(packCommands(net.outbox)); net.outbox = []; }
	for (let i = 0; i < LONG * 40 && (i < 20 || pages.some(p => p.net.pending.length)); i++) {
		await sleep(25);
		for (const p of pages) p.net.receive(p.ship, p.room.world, p.was, true);
	}
	for (const [n, p] of pages.entries()) {
		assert.equal(p.net.pending.length, 0, 'commands not yet flown');
		assert.ok(p.ship.position.distanceTo(ships[n].position) < 1e-9, `${p.ship.position.toArray()} for ${ships[n].position.toArray()}`);
	}
}

await test('each ship is flown where the server has it', async () => {
	await fly(4, (i, p) => ({ thrust: i < 120 ? [0, 0, -1] : i < 180 ? [p === pages[0] ? 1 : -1, 0, 0] : [0, 0, 0], boost: i < 60 }));
	await settle();
	console.log(`      corrections: ${pages.map(p => p.net.stats.corrections).join(', ')} (robots and walls push the ships)`);
});

await test('not a debug game: a full loadout is ignored', async () => {
	const p = pages[1], had = p.ship.laserLevel;
	server.debug = false;
	await fly(0.5, (i, q) => q === p && i === 0 ? { loadout: true } : {});
	await settle();
	server.debug = true;
	assert.equal(ships[1].laserLevel, had);
	assert.doesNotMatch(p.messages.join(), /FULL LOADOUT/);
});

await test('debug: no-clip flies a ship through a wall, and L gives it everything, homing selected', async () => {
	const p = pages[0], s = ships[0], back = s.position.clone();
	const fwd = new Vector3(0, 0, -1).applyQuaternion(s.quaternion);
	const hit = server.world.raycast(s.position.x, s.position.y, s.position.z, fwd.x, fwd.y, fwd.z, 1000);
	const wall = s.position.clone().addScaledVector(fwd, hit.t);
	put(s, wall.clone().addScaledVector(fwd, -4));
	await fly(0.5);
	await fly(1, (i, q) => q === p ? { thrust: [0, 0, -1], noclip: true } : {});
	await settle();
	assert.ok(new Vector3().subVectors(s.position, wall).dot(fwd) > 5, 'the ship didn\'t go through the wall');
	await fly(0.5, (i, q) => q === p && i === 0 ? { loadout: true } : {});
	await settle();
	assert.deepEqual([p.ship.primaries.every(Boolean), p.ship.laserLevel, p.ship.quad, p.ship.vulcanAmmo, p.ship.secondary, p.ship.shields >= 200, SECONDARIES[p.net.arsenal.secondary].name],
		[true, LASER_LEVELS, true, VULCAN_MAX, SECONDARIES.map(w => w.max), true, 'HOMING']);
	assert.match(p.messages.join(), /FULL LOADOUT/);
	// (And I: nothing hurts it, until it's off again.)
	for (const god of [true, false]) {
		await fly(0.5, (i, q) => q === p ? { god } : {});
		await settle();
		Object.assign(s, { invuln: 0, invulnerable: 0, shields: 200 });
		s.damage(10);
		assert.equal(s.shields, god ? 200 : 190);
	}
	s.shields = 200;
	put(s, back);
});

await test('a robot attacks both ships, after the nearer one it sees', async () => {
	const e = server.enemies.list.find(e => !e.reactor && !e.def.boss && e.def.shot);
	const seg = server.level.segments[e.segment], next = seg.neighbors.find(n => n >= 0);
	const far = new Vector3().fromArray(server.level.segments[next].center), near = e.position.clone().lerp(far, 0.4);
	for (const s of ships) Object.assign(s, { invuln: 0, shields: 200 });
	put(ships[0], far);
	server.enemies.noise(far, 1000, ships[0]);
	await fly(LONG, () => ({}), () => pages[0].ship.shields < 200);
	assert.ok(pages[0].ship.shields < 200, 'the first ship isn\'t hit');
	put(ships[1], near);
	await fly(LONG, () => ({}), () => pages[1].ship.shields < 200 && e.target === ships[1]);
	assert.equal(e.target, ships[1]);
	assert.ok(pages[1].ship.shields < 200, 'the second ship isn\'t hit');
	for (const s of ships) s.invuln = Infinity;
});

await test('a key is its picker\'s own, and its page\'s is told; the door it opens is open on every page', async () => {
	const door = server.doors.list[1], at = door.center.clone().addScaledVector(door.sides[0].normal, ships[1].radius + 0.2);
	put(ships[1], at);
	await fly(LONG, () => ({}), () => /RED KEY REQUIRED/.test(pages[1].messages.join()));
	assert.match(pages[1].messages.join(), /RED KEY REQUIRED/);
	const key = server.pickups.list.find(p => p.kind === 'key' && p.key === 'red');
	put(ships[0], key.object.position);
	await fly(LONG, () => ({}), () => pages[0].ship.keys.has('red') && pages[0].messages.includes('RED KEY') && pages.every(p => !p.room.pickups.list.some(q => q.id === key.id)));
	assert.ok(pages[0].ship.keys.has('red'), 'the key isn\'t on board');
	assert.ok(pages[0].messages.includes('RED KEY'), 'not told of the key');
	assert.ok(!pages[1].ship.keys.has('red'), 'the other ship has it too');
	for (const p of pages) {
		assert.ok(!p.room.pickups.list.some(q => q.id === key.id), 'the key is still there');
	}
	put(ships[1], new Vector3().fromArray(server.level.starts[3].position)); // (not where it'll come back)
	put(ships[0], at);
	await fly(LONG, () => ({}), () => pages.every(p => ['opening', 'open'].includes(p.room.doors.list[1].state)));
	for (const p of pages) assert.ok(['opening', 'open'].includes(p.room.doors.list[1].state), p.room.doors.list[1].state);
});

await test('a destroyed ship counts a death and its killer a kill, and comes back, at its start', async () => {
	const p = pages[1], life = p.net.life, start = server.level.starts[server.pilots.get(p.net.id).start];
	Object.assign(ships[1], { invuln: 0 });
	const was = [pages[0].ship.kills, p.ship.deaths];
	ships[1].damage(1e6, true, ships[0]); // (by the other: friendly fire)
	await fly(LONG, () => ({}), () => !p.ship.alive && pages[0].ship.kills > was[0] && p.ship.deaths > was[1]);
	assert.equal(p.ship.alive, false);
	assert.deepEqual([pages[0].ship.kills, p.ship.deaths], [was[0] + 1, was[1] + 1], 'a kill and a death, on the pages');
	await until(() => p.lobby.players.find(q => q.id === p.net.id).stats?.[3] === ships[1].totalDeaths);
	assert.equal(Math.abs(pages[0].room.levelTime - Math.floor(server.levelTime)) <= 1, true, 'the level time, on the page');
	await fly(4, () => ({}));
	assert.equal(p.ship.alive, false, 'back unasked');
	await fly(LONG, (i, q) => q === p ? { respawn: true } : {}, () => p.ship.alive);
	assert.equal(p.ship.alive, true);
	// What it spewed, flying, as the server has it on both pages (eased to it: about).
	for (const q of pages) {
		assert.deepEqual(ids(q.room.pickups.list), ids(server.pickups.list));
		for (const k of q.room.pickups.list) assert.ok(k.object.position.distanceTo(server.pickups.list.find(o => o.id === k.id).object.position) < 3, 'a pickup far from where the server has it');
	}
	assert.notEqual(p.net.life, life);
	assert.ok(p.ship.position.distanceTo(new Vector3().fromArray(start.position)) < 2);
});

await test('the host ends the level (NEXT LEVEL): the reactor goes, and both pages say the host did it', async () => {
	const host = pages.find(p => p.lobby.host === p.net.id), other = pages.find(p => p !== host);
	other.net.send({ endLevel: true }); // (not the host: nothing)
	await fly(0.5);
	assert.equal(server.counting, false);
	host.net.send({ endLevel: true });
	await fly(LONG, () => ({}), () => server.counting && pages.every(p => p.room.counting && p.room.byHost));
	assert.ok(server.counting && pages.every(p => p.room.counting && p.room.byHost));
});

await test('both out of the mine: 7 s on, the host starts the next level, and both go on to it', async () => {
	server._exit(ships[0]);
	await fly(0.5);
	assert.equal(pages[0].room.ended, null);
	server._exit(ships[1]);
	await fly(LONG, () => ({}), () => pages.every(p => p.room.ended));
	for (const p of pages) assert.equal(p.room.ended, 'exit');
	assert.equal(first.lobby.next, 'descent/level02');
	first.net.send({ start: true }); // (too soon)
	await fly(1);
	assert.equal(server.name, 'descent/level01');
	await fly(LONG, () => ({}), () => first.lobby.ready);
	assert.deepEqual(first.lobby.players.map(p => p.status), ['OUT', 'OUT']);
	pages.forEach(p => { p.go = null; });
	first.net.send({ start: true });
	await fly(20, () => ({}), () => pages.every(p => p.room.name === 'descent/level02' && p.room.enemies?.list.length && p.go === 3) && !server.held);
	for (const p of pages) {
		assert.equal(p.net.level, 'descent/level02');
		assert.deepEqual(ids(p.room.enemies.list), ids(server.enemies.list));
		assert.ok(p.ship.alive && !p.ship.exited);
	}
});

const secs = (performance.now() - pages[0].net.stats.since) / 1000;
for (const p of pages) console.log(`      ship ${p.net.id}: ${(p.net.stats.received / secs / 1024).toFixed(1)} KB/s down, ${(p.net.stats.sent / secs / 1024).toFixed(1)} KB/s up`);
for (const p of pages) p.net.close();
await sleep(200); // (closing sockets as the process exits trips an assertion in Node on Windows)
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
