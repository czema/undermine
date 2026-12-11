// Run with: node test/online.test.mjs
// Online play without a browser: the server (server/main.js, here on port
// 8091) and two pages' worth of net/online.js, each flying and predicting
// its own ship through 150 ms of simulated lag. Checks that the server flies
// each ship exactly as its page did (no corrections), and that each page
// gets the other's ship.
import assert from 'node:assert/strict';
process.env.PORT = '8091';
await import('../server/main.js');
const { Online } = await import('../src/net/online.js');
const { placeOwn, readCommand } = await import('../src/net/protocol.js');
const { Room, TICK } = await import('../src/room.js');
const { Player } = await import('../src/player.js');
const { Quaternion, Vector3 } = await import('three');

let failures = 0;
async function test(name, fn) {
	try { await fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SERVER = 'ws://127.0.0.1:8091/play';

// A page: its own copy of the level (as the room has it: doors open), and its ship.
const { level, world, gd } = await Room.open('level01');
async function page(lag, jitter) {
	const net = new Online(SERVER, { lag, jitter }), ship = new Player();
	ship.setShip(gd);
	ship.level = level;
	const w = await net.join('level01');
	placeOwn(ship, w.you);
	ship.quaternion.fromArray(w.q);
	ship.invuln = Infinity;
	return { net, ship, was: ship.position.clone() };
}

await test('the server takes only well-formed commands', () => {
	const ok = [1, 0, 0, 0, 0, 1, 0, 0, -1, 0];
	assert.ok(readCommand(ok));
	for (const bad of [null, {}, ok.slice(1), [...ok.slice(0, 9), null], [1, 0, 0, 0, 0, 0, 0, 0, -1, 0], [1, 0, 0, 0, 0, 1, 0, 0, '-1', 0]])
		assert.equal(readCommand(bad), null, JSON.stringify(bad));
	const long = readCommand([1, 0, 0, 0, 0, 1.5, 3, 0, 4, 1]); // (made a unit quaternion, and thrust 1 long)
	assert.deepEqual([long.q, long.thrust, long.boost], [[0, 0, 0, 1], [0.6, 0, 0.8], true]);
});

await test('a level that isn\'t there is refused', async () => {
	await assert.rejects(new Online(SERVER).join('nope'), /no level nope/);
});

const pages = [await page(150, 20), await page(150, 20)];
await test('two ships join, at different starts', () => {
	assert.notEqual(pages[0].net.id, pages[1].net.id);
	assert.ok(pages[0].ship.position.distanceTo(pages[1].ship.position) > 1);
});

// Each page flies by the clock, as the browser does: forward, boosted at
// first, then strafing, then idle (the bob), turning all the while.
const STEPS = 600, turn = new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0).normalize(), 0.01);
const cmd = i => ({ thrust: i < 240 ? [0, 0, -1] : i < 420 ? [1, 0, 0] : [0, 0, 0], boost: i < 120 });
const t0 = performance.now();
for (let done = 0; done < STEPS;) {
	await sleep(4);
	for (const p of pages) p.net.receive(p.ship, world, p.was);
	for (const due = Math.min(STEPS, Math.floor((performance.now() - t0) / (TICK * 1000))); done < due; done++) {
		for (const [n, p] of pages.entries()) {
			p.was.copy(p.ship.position);
			p.ship.quaternion.multiply(n ? turn : turn.clone().invert());
			const c = cmd(done);
			p.net.command(c, p.ship.quaternion);
			p.ship.update(TICK, c, world, null);
		}
	}
	for (const p of pages) { p.net.flush(); p.net.frame(1 / 60, null, null); }
}
// The last commands' round trip, and a snapshot of where they left the other ship.
for (let i = 0; i < 60 && (i < 20 || pages.some(p => p.net.pending.length)); i++) {
	await sleep(25);
	for (const p of pages) p.net.receive(p.ship, world, p.was);
}

await test('each ship is exactly where the server has it, never corrected', async () => {
	const status = await (await fetch('http://127.0.0.1:8091/status')).json();
	const ships = status.rooms.find(r => r.level === 'level01').ships;
	for (const p of pages) {
		const s = ships.find(s => s.id === p.net.id);
		assert.equal(p.net.pending.length, 0, 'commands not yet flown');
		assert.deepEqual(p.ship.position.toArray(), s.position);
		assert.equal(p.net.stats.corrections, 0, `${p.net.stats.corrections} corrections`);
	}
	assert.ok(pages[0].ship.position.distanceTo(pages[1].ship.position) > 1);
});

await test('each page has the other ship where the server has it', () => {
	for (const [n, p] of pages.entries()) {
		const other = pages[1 - n], seen = p.net.snaps.at(-1).ships.get(other.net.id);
		assert.ok(seen, 'not in its snapshots');
		assert.ok(new Vector3(seen[1], seen[2], seen[3]).distanceTo(other.ship.position) < 0.01, `${seen.slice(1, 4)} for ${other.ship.position.toArray()}`);
	}
});

const secs = (performance.now() - pages[0].net.stats.since) / 1000;
for (const p of pages) console.log(`      ship ${p.net.id}: ${(p.net.stats.received / secs / 1024).toFixed(1)} KB/s down, ${(p.net.stats.sent / secs / 1024).toFixed(1)} KB/s up`);
for (const p of pages) p.net.close();
await sleep(200); // (closing sockets as the process exits trips an assertion in Node on Windows)
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
