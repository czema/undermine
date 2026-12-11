// Run with: node test/ship.test.mjs
// Flies a ship outside the browser, from fixed commands, as a server will:
// its top speeds, its turning, and the same commands flying the same path.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setAssetReader, gameData, levelData, playableLevel } from '../src/data.js';
import { levelCollision } from '../src/collision.js';

// The page's import map supplies 'three'; three.js's core (no renderer) will do.
const three = new URL('../lib/three.core.js', import.meta.url).href;
registerHooks({ resolve: (spec, ctx, next) => spec === 'three' ? { url: three, shortCircuit: true } : next(spec, ctx) });
const { Player } = await import('../src/player.js');

setAssetReader(async (path, as) => {
	const file = new URL(`../assets/${path}`, import.meta.url);
	if (!fs.existsSync(file)) return null;
	const buf = fs.readFileSync(file);
	return as === 'json' ? JSON.parse(buf) : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

let failures = 0;
function test(name, fn) {
	try { fn(); console.log('ok   ', name); }
	catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
}

const TICK = 1 / 60;
const gd = await gameData();
const level = await playableLevel(await levelData('level01'));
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
		ship.noclip = true;
		for (let i = 0; i < 600; i++) ship.update(TICK, { thrust: [0, 0, -1], boost }, world, null);
		// Thrust and drag settle at thrust / drag; in steps of 1/60 s about 2% under it.
		const top = ship.thrust / ship.drag * (boost ? 1.6 : 1), speed = ship.velocity.length();
		console.log(`      ${boost ? 'boosted ' : ''}${speed.toFixed(2)} units/s (${top.toFixed(2)} continuous)`);
		assert.ok(Math.abs(speed / top - 1) < 0.025, `${speed} for ${top}`);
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
