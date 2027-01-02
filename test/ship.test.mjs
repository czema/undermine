// Run with: node test/ship.test.mjs
// Flies a ship outside the browser, from fixed commands, as a server will:
// its top speeds, its turning, and the same commands flying the same path.
import assert from 'node:assert/strict';
import '../server/env.js'; // ('three', and assets from disk)
import { gameData, levelData, playableLevel } from '../public/src/data.js';
import { levelCollision } from '../public/src/collision.js';
const { Player } = await import('../public/src/player.js');

let failures = 0;
function test(name, fn) {
	try { fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}

const TICK = 1 / 60;
const gd = await gameData();
const level = await playableLevel(await levelData('descent/level01'));
const world = levelCollision(level);
function newShip() {
	const ship = new Player();
	ship.setShip(gd);
	ship.level = level;
	ship.reset(level.start.position);
	return ship;
}

test('top speed, and boosted', () => {
	for (const boost of [false, true]) {
		const ship = newShip();
		for (let i = 0; i < 600; i++) ship.update(TICK, { thrust: [0, 0, -1], boost, noclip: true }, world, null); // (no walls in the way)
		// Thrust and drag settle at thrust / drag; in steps of 1/60 s about 2% under it.
		const top = ship.thrust / ship.drag * (boost ? 1.6 : 1), speed = ship.velocity.length();
		console.log(`      ${boost ? 'boosted ' : ''}${speed.toFixed(2)} units/s (${top.toFixed(2)} continuous)`);
		assert.ok(Math.abs(speed / top - 1) < 0.025, `${speed} for ${top}`);
	}
});

test('the afterburner takes 2 energy a second, but not the last unit; none is none, till something gives some', () => {
	const ship = newShip(), cmd = { thrust: [0, 0, -1], boost: true, noclip: true };
	ship.energy = 10;
	for (let i = 0; i < 120; i++) ship.update(TICK, cmd, world, null);
	assert.ok(Math.abs(ship.energy - 6) < 1e-6, `${ship.energy} left of 10 after 2 s`);
	for (const left of [1, 0]) {
		ship.energy = left;
		for (let i = 0; i < 120; i++) ship.update(TICK, cmd, world, null);
		assert.deepEqual([ship.energy, ship.boosting], [left, false]); // (nor the trickle while it's asked for)
		ship.update(TICK, { ...cmd, boost: false }, world, null);
		assert.equal(ship.energy > left, left > 0, 'a trickle without it, but not from 0');
	}
});

test('a held turning key closes on the top turning rate', () => {
	const ship = newShip(), held = { mouseDX: 0, mouseDY: 0, axis: (neg, pos) => +(pos === 'Numpad4') };
	for (let i = 0; i < 120; i++) ship.turn(TICK, held);
	const was = ship.quaternion.clone();
	ship.turn(TICK, held);
	const rate = was.angleTo(ship.quaternion) / TICK;
	assert.ok(Math.abs(rate / ship.turnMax - 1) < 0.01, `${rate} for ${ship.turnMax}`);
});

test('the same commands fly the same path, off the walls', () => {
	// Boosted forward, strafing, then idle (the bob), turning all the while.
	const cmd = i => ({ thrust: i < 240 ? [0, 0, -1] : i < 480 ? [1, 0, 0] : [0, 0, 0], boost: i < 120 });
	const fly = () => {
		const ship = newShip(), mouse = { mouseDX: 4, mouseDY: 1, axis: () => 0 }, path = [];
		let bumps = 0;
		for (let i = 0; i < 900; i++) {
			ship.turn(TICK, mouse);
			ship.update(TICK, cmd(i), world, null);
			assert.ok(ship.segment >= 0, `out of the level at step ${i}`);
			bumps += ship.bumped;
			path.push(...ship.position.toArray());
		}
		return { path, bumps };
	};
	const a = fly(), b = fly();
	assert.ok(a.bumps > 0, 'never met a wall');
	assert.deepEqual(a.path, b.path);
});

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
