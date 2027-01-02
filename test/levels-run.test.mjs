// Run with: node test/levels-run.test.mjs
// Every shipped level running: each loads into a headless Room
// (campaign joined, gameplay built, doors/matcens/rocks/objects live) and
// runs a second of ticks. Catches runtime references the compile-only
// check (levels.test.mjs) can't.
import '../server/env.js';
import { readdirSync } from 'node:fs';
const { Room } = await import('../public/src/room.js');

const effects = { clips: new Map(), playClip: () => false, flash() {}, sparks() {}, track: () => ({}), untrack() {} };
const sfx = { play() {}, playFile() {}, playId() {} };
const env = { headless: true, effects, sfx, hud: { message() {}, flash() {} }, notice() {} };

const base = new URL('../public/assets/missions', import.meta.url).pathname.replace(/^\/(?=\w:)/, '');
const missions = ['descent', 'chet', 'minerva', 'undermine'];
let levels = 0, warned = 0, failed = 0;
const warns = [];
const realWarn = console.warn;
console.warn = (...a) => warns.push(a.join(' '));

for (const m of missions) {
	for (const f of readdirSync(`${base}/${m}`).filter(f => f.endsWith('.level.json'))) {
		const name = `${m}/${f.replace('.level.json', '')}`;
		warns.length = 0;
		try {
			const room = new Room(env, { seed: 3, solo: true });
			room.join(1);
			await room.load(name, 1);
			for (let i = 0; i < 60; i++) room.step();
			levels++;
			if (warns.length) { warned++; realWarn(`${name}:`); for (const w of warns) realWarn(`  ${w}`); }
		} catch (e) {
			failed++;
			realWarn(`${name} FAILED: ${e.stack}`);
		}
	}
}
console.warn = realWarn;
console.log(`${levels} levels ran, ${warned} with warnings, ${failed} failed`);
process.exit(failed ? 1 : 0);
