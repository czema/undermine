// Builds the two campaign demo regions, undermine/demo01 ("Relay Outpost")
// and undermine/demo02 ("Supply Cave"), with the editor's operations
// (public/src/edit/ops.js), and writes them to public/assets/missions/
// undermine/. They exercise the gameplay architecture's worked scenarios
// (docs/Gameplay-Architecture.md §9) with assets/missions/undermine/
// campaign.json. Rerunning OVERWRITES both files: don't hand-edit those,
// edit this and rerun.
//
//   node utils/make-demo.mjs        (from U:\)
import { writeFileSync } from 'fs';
import { Draft, newLevel, tunnel, extrude, setBarrier, setExit, paint, addEntity, segmentCenter, outward, check } from '../public/src/edit/ops.js';
import { stringify, portalsBySide } from '../public/src/level.js';
import { compileLevel } from '../public/src/compile.js';

const OUT = new URL('../public/assets/missions/undermine/', import.meta.url);
const at = (L, seg, dx = 0, dy = 0, dz = 0) => { const c = segmentCenter(L, seg); return [c[0] + dx, c[1] + dy, c[2] + dz]; };
const on = (d, seg, key, value) => d.set('segments', seg, { ...d.level.segments[seg], [key]: value });
const side = (L, seg, k, record) => { L.sides[`${seg}/${k}`] = record; };
const lamp = (d, seg, color = '#9fd8ff', power = 420, range = 70) => addEntity(d, { light: { color, power, range } }, at(d.level, seg), seg);

// ---------------------------------------------------------------- demo02: Supply Cave
// A short cave behind the transport: a checkpoint, a couple of robots (one
// towable, one that only hunts while the generator runs), supplies, and the
// ride home.
function makeDemo02() {
	const L = newLevel('Supply Cave', 20, 'rock021');
	const d = new Draft(L);
	const S0 = Number(Object.keys(L.segments)[0]);
	const [c1] = tunnel(d, [S0, 4], 1, 20, { yaw: 15 });
	const [cave] = tunnel(d, [c1, 4], 1, 26, { scale: 1.4, pitch: -8 });
	const [back] = tunnel(d, [cave, 4], 1, 20, { scale: 0.8 });
	// Arriving sets the checkpoint on the way in.
	side(L, S0, 4, { checkpoint: true });
	addEntity(d, { robot: { id: 3 } }, at(L, cave, 5, 0, 0), cave);
	addEntity(d, { robot: { id: 4 } }, at(L, cave, -5, 2, 0), cave);
	addEntity(d, { object: { id: 'ammo_cache' } }, at(L, back, 0, -4, 0), back);
	lamp(d, cave);
	lamp(d, S0, '#d0b0ff');
	setExit(d, [back, 4], true);
	// The arrival room is the pad home too (arriving on it doesn't prompt).
	return { L, d, pad: S0 };
}

// ---------------------------------------------------------------- demo01: Relay Outpost
// The worked scenarios in a line: a save station and a public terminal with
// the job offer; a shootable switch holding a forcefield open on a timer,
// with an indicator wall; a heat corridor vented while the generator runs;
// the generator, whose destruction pays (or offends) by the job taken; an
// energy recharge and a speed-limited passage; a towable power core and the
// receiving dock that installs it; and the vault it opens, with the ending.
function makeDemo01(demo02Arrival) {
	const L = newLevel('Relay Outpost', 20, 'rock020');
	const d = new Draft(L);
	const S0 = Number(Object.keys(L.segments)[0]);

	// The rooms, straight on from the start.
	const [c1] = tunnel(d, [S0, 4], 1, 20);
	const [G] = tunnel(d, [c1, 4], 1, 26, { scale: 1.3 });            // gate room
	const [v1, v2] = tunnel(d, [G, 4], 2, 20, { scale: 0.85 });       // heat corridor
	const [gen] = tunnel(d, [v2, 4], 1, 30, { scale: 1.5, yaw: 10 }); // generator hall
	const [s1] = tunnel(d, [gen, 4], 1, 20, { scale: 0.7 });          // services: energy
	const [s2] = tunnel(d, [s1, 4], 1, 20);                           // services: slow zone
	const [CH] = tunnel(d, [s2, 4], 1, 30, { scale: 1.5, yaw: -10 }); // core hall
	const [V] = tunnel(d, [CH, 4], 1, 26, { scale: 0.9 });            // the vault
	const dock = extrude(d, [CH, 2], 16);                             // the receiver, off the core hall
	const pad = extrude(d, [s1, 0], 16);                              // the transport pad, off services

	// The gate override is this region's own variable; reactor_down and
	// core_installed are the campaign's (campaign.json refers to them).
	L.variables = {
		gate_override: { name: 'Gate override', type: 'timer' },
	};

	// Scenario 1: the switch holds the forcefield open for 30 seconds; the
	// indicator wall beside it glows cool while the override runs.
	const ports = () => portalsBySide(L);
	setBarrier(d, ports().get(`${G}/4`), { type: 'forcefield', hold: [{ timer: 'gate_override', active: true }] });
	paint(d, [[G, 4], [v1, 5]], 'lava02'); // (the field is drawn with its sides' texture)
	addEntity(d, { object: { id: 'gate_switch' }, on: { hit: [[{ do: 'timer', var: 'gate_override', seconds: 30 }]] } }, at(L, G, 8, 2, 0), G);
	paint(d, [[G, 2]], 'lava02');
	side(L, G, 2, { alt: { m: 'ceil015', when: [{ timer: 'gate_override', active: true }] } });
	// Supplies by the gate: the thermal suit and the tractor beam.
	addEntity(d, { object: { id: 'suit_cache' } }, at(L, G, -7, -3, 0), G);
	addEntity(d, { object: { id: 'tractor_cache' } }, at(L, G, -7, 3, 0), G);

	// The heat corridor vents while the generator runs; crossing out of it
	// sets the checkpoint (recovery past the thermal barrier).
	for (const s of [v1, v2]) {
		on(d, s, 'hazard', { type: 'heat', rate: 20, when: [{ var: 'reactor_down', is: '==', value: false }] });
		paint(d, [[s, 3]], 'lava02');
	}
	side(L, v2, 4, { checkpoint: true });

	// Scenario 2: the generator's destruction, with its independent
	// consequences; the security terminal pays the accepted job (campaign.json).
	const generator = addEntity(d, { object: { id: 'generator' }, on: { destroyed: [
		[{ do: 'set', var: 'reactor_down', value: true }],
		[{ do: 'require', if: [{ var: 'security_job', is: '==', value: true }] }, { do: 'inc', var: 'security_rep', by: 25 }, { do: 'message', id: 'security_thanks' }],
		[{ do: 'require', if: [{ var: 'research_job', is: '==', value: true }] }, { do: 'dec', var: 'research_rep', by: 50 }, { do: 'message', id: 'research_loss' }],
	] } }, at(L, gen, 0, 0, 0), gen);
	addEntity(d, { object: { id: 'sec_terminal' } }, at(L, gen, 10, -4, 0), gen);
	addEntity(d, { robot: { id: 4 } }, at(L, gen, -8, 4, 0), gen); // (hunts only while the generator runs: campaign robots)
	addEntity(d, { robot: { id: 3 } }, at(L, gen, 8, 6, 0), gen);  // (towable)

	// Services: an energy recharge, then a slow zone.
	on(d, s1, 'resource', { type: 'energy', rate: 25 });
	paint(d, [[s1, 3]], 'ceil015');
	on(d, s2, 'limit', 15);

	// Scenario 3: the core towed (or pushed) into the dock installs itself;
	// the vault door holds open on it.
	const core = addEntity(d, { object: { id: 'core' } }, at(L, CH, -8, -4, 0), CH);
	side(L, CH, 2, { others: true, crossed: [[
		{ do: 'require', if: [{ ctx: 'instance', is: '==', value: core }, { var: 'core_installed', is: '==', value: false }] },
		{ do: 'release', object: 'it' },
		{ do: 'remove', object: 'it' },
		{ do: 'set', var: 'core_installed', value: true },
	]] });
	paint(d, [[dock, 4]], 'ceil015');
	setBarrier(d, ports().get(`${CH}/4`), { type: 'door', clip: 1, mech: { bump: false, shot: false }, hold: [{ var: 'core_installed', is: '==', value: true }] });

	// The vault: the ending, and the classic exit for the road home.
	addEntity(d, { object: { id: 'end_switch' }, on: { hit: [[
		{ do: 'require', if: [{ var: 'core_installed', is: '==', value: true }] },
		{ do: 'end', ending: 'delivered' },
	]] } }, at(L, V, 0, 0, 0), V);
	setExit(d, [V, 4], true);

	// The start room's comforts, on the floor clear of the spawn (contact
	// there would open the terminal and save the game the moment you appear).
	addEntity(d, { object: { id: 'save_station' } }, at(L, S0, -7, -6, 0), S0);
	addEntity(d, { object: { id: 'terminal' } }, at(L, S0, 7, -6, 0), S0);
	on(d, pad, 'transport', { to: 'undermine/demo02', segment: demo02Arrival });
	paint(d, [[pad, 3]], 'ceil015');

	for (const [s, color] of [[S0, '#ffd9a0'], [G, '#9fd8ff'], [gen, '#ffb080'], [CH, '#9fd8ff'], [V, '#b0ffd0'], [pad, '#d0b0ff']]) lamp(d, s, color);
	console.log(`demo01 entities: generator ${generator} (campaign.json's mark must match), core ${core}`);
	return { L, d, pad };
}

const two = makeDemo02();
const one = makeDemo01(two.pad);
two.L.segments[two.pad].transport = { to: 'undermine/demo01', segment: one.pad };

for (const [file, { L }] of [['demo01.level.json', one], ['demo02.level.json', two]]) {
	const problems = check(L, compileLevel(L));
	for (const p of problems) console.warn(`${file}: ${p.text}`);
	writeFileSync(new URL(file, OUT), stringify(L));
	console.log(`${file}: ${Object.keys(L.segments).length} segments, ${Object.keys(L.entities).length} entities`);
}
