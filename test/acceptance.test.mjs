// Run with: node test/acceptance.test.mjs
// The acceptance tests of docs/Gameplay-Architecture.md §10, by number. Not
// here: 6 (each player's own map knowledge) and 5's shared region, which wait
// for the campaign online.
import '../server/env.js';
const THREE = await import('three');
const { Room, TICK } = await import('../public/src/room.js');
const { grant } = await import('../public/src/inventory.js');
const { saveRoom, restoreRoom, toJSON, fromJSON } = await import('../public/src/savegame.js');

const effects = { clips: new Map(), playClip: () => false, flash() {}, sparks() {}, track: () => ({}), untrack() {} };
const sfx = { play() {}, playFile() {}, playId() {} };
const env = { headless: true, effects, sfx, hud: { message() {}, flash() {} }, notice() {} };
const assert = (ok, what) => { if (!ok) { console.error('FAIL: ' + what); process.exit(1); } console.log('ok: ' + what); };
const decl = (room, id, v = {}) => {
	room.campaign.variables[id] = { name: id, description: '', scope: 'shared', type: 'boolean', initial: false, ...v };
	if ((v.scope ?? 'shared') === 'shared') room.gameplay.shared.set(id, v.initial ?? false);
};
const center = (room, i) => new THREE.Vector3().fromArray(room.level.segments[i].center);

const roomA = new Room(env, { seed: 11, solo: true });
const pilotA = roomA.join(1);
await roomA.load('descent/level01', 1);
const sA = pilotA.ship, gA = roomA.gameplay;
roomA.step();

// ---- 1. Directional crossing
console.log('-- 1 directional crossing');
{
	const segA = sA.segment, k = roomA.level.segments[segA].neighbors.findIndex(n => n >= 0);
	const segB = roomA.level.segments[segA].neighbors[k];
	const kBack = roomA.level.segments[segB].neighbors.indexOf(segA);
	decl(roomA, 'ab'); decl(roomA, 'ba');
	roomA.level.sides.set(segA * 6 + k, { crossed: [[{ do: 'set', var: 'ab', value: true }]] });
	roomA.level.sides.set(segB * 6 + kBack, { crossed: [[{ do: 'set', var: 'ba', value: true }]] });
	sA.lastSeg = segA; sA.segment = segB;
	roomA._crossings([sA]);
	assert(gA.get('ab') === true && gA.get('ba') === false, 'A to B fires only the exited side');
	gA.set('ab', false);
	sA.lastSeg = segB; sA.segment = segA;
	roomA._crossings([sA]);
	assert(gA.get('ba') === true && gA.get('ab') === false, 'and B to A only the other');
	// A projectile is ignored by default; allowed non-player crossings qualify it.
	gA.set('ab', false); gA.set('ba', false);
	const proj = { id: 901, ship: sA, pos: center(roomA, segA) };
	roomA.projectiles.list.push(proj);
	roomA._crossings([sA]); // (tracks its segment)
	proj.pos.copy(center(roomA, segB));
	roomA._crossings([sA]);
	assert(gA.get('ab') === false, 'a projectile is ignored by default');
	roomA.level.sides.get(segA * 6 + k).others = true;
	roomA._othersCross = true;
	proj.pos.copy(center(roomA, segA));
	roomA._crossings([sA]); // (back to A: B's side has no binding for others)
	proj.pos.copy(center(roomA, segB));
	roomA._crossings([sA]);
	assert(gA.get('ab') === true && gA.get('ba') === false, 'allowed, the same projectile qualifies');
	roomA.projectiles.list.pop();
	roomA.level.sides.delete(segA * 6 + k); roomA.level.sides.delete(segB * 6 + kBack);
	sA.lastSeg = sA.segment;
}

// ---- 2. Flat execution
console.log('-- 2 flat execution');
{
	decl(roomA, 'f2a'); decl(roomA, 'f2b'); decl(roomA, 'f2c');
	gA.run([
		[{ do: 'set', var: 'f2a', value: true }, { do: 'require', if: [{ var: 'f2a', is: '==', value: false }] }, { do: 'set', var: 'f2b', value: true }],
		[{ do: 'require', if: [{ var: 'f2a', is: '==', value: true }] }, { do: 'set', var: 'f2c', value: true }],
	], { event: 'Test', region: roomA.name, player: 1, ship: sA });
	assert(gA.get('f2a') === true, 'the write before the failed Require persists');
	assert(gA.get('f2b') === false, 'the failed Require stops its own handler');
	assert(gA.get('f2c') === true, 'a later handler reads the write');
}

// ---- 3. Shared gate
console.log('-- 3 shared gate');
const sA2 = roomA.join(2).ship;
{
	const keyed = roomA.doors.list.find(d => d.def.access?.some(c => c.inv?.startsWith?.('key_')));
	assert(keyed && keyed.state === 'closed', 'a restricted door starts closed');
	roomA.doors._tryOpen(keyed, sA2, 'shot');
	assert(keyed.state === 'closed', 'an unauthorized shot at it fails');
	grant(sA, keyed.def.access.find(c => c.inv).inv, 1, roomA.campaign);
	roomA.doors._tryOpen(keyed, sA, 'shot');
	assert(keyed.state === 'opening', 'a qualified player opens it by projectile');
	roomA.doors.update(keyed.play + 1, [], { list: [] });
	assert(keyed.passable, 'another player passes through');
	// An emergency hold overrides ordinary access; released while a ship
	// obstructs, the door waits for it to clear.
	const auto = roomA.doors.list.find(d => d.auto && d.def.type === 'door' && d.state === 'closed');
	assert(auto, 'an auto door exists');
	decl(roomA, 'emg');
	auto.def.hold = [{ var: 'emg', is: '==', value: true }];
	gA.set('emg', true);
	roomA.step();
	assert(auto.held && auto.state !== 'closed', 'the emergency hold opens it without access');
	roomA.doors.update(auto.play + 1, [], { list: [] });
	gA.set('emg', false);
	roomA.step();
	assert(!auto.held && auto.state === 'open', 'released, it is no longer held');
	sA2.position.copy(auto.center);
	auto.wait = 999;
	roomA.doors.update(TICK, [sA2], { list: [] });
	assert(auto.state === 'open', 'it will not close on the obstructing ship');
	sA2.position.set(1e6, 1e6, 1e6);
	auto.wait = 999;
	roomA.doors.update(TICK, [sA2], { list: [] });
	assert(auto.state === 'closing', 'and closes once the doorway is clear');
}

// ---- 7. Pickup boundaries (on roomA while it is quiet)
console.log('-- 7 pickup boundaries');
{
	roomA.pickups.clear();
	sA.inventory.set('concussion', 18);
	roomA.pickups.spawn(11, sA.position); // 4 concussions
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.inventory.get('concussion') === 18 && roomA.pickups.list.length === 1, 'at 18 of 20 a four-pack is rejected intact');
	sA.inventory.set('concussion', 16);
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.inventory.get('concussion') === 20 && roomA.pickups.list.length === 0, 'at 16 it is accepted');
	sA.cloak = 16;
	roomA.pickups.spawn(23, sA.position); // cloak, 30 s
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.cloak === 16 && roomA.pickups.list.length === 1, 'a cloak is rejected with 16 s left');
	sA.cloak = 15;
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.cloak === 30 && roomA.pickups.list.length === 0, 'and accepted at 15 (reset, never added)');
	sA.cloak = 0;
	sA.shields = 195;
	roomA.pickups.spawn(2, sA.position); // shield boost, 15
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.shields === 200 && roomA.pickups.list.length === 0, 'a shield boost clamps excess without creating pickups');
	roomA.pickups.spawn(2, sA.position);
	roomA.pickups.update(TICK, [sA], () => {});
	assert(sA.shields === 200 && roomA.pickups.list.length === 1, 'and is refused at capacity');
	roomA.pickups.clear();
}

// ---- 8. Death
console.log('-- 8 death');
{
	roomA.pickups.clear();
	sA.inventory = new Map([['homing', 5]]);
	roomA._spew(sA);
	let ids = roomA.pickups.list.map(p => p.powerup);
	assert(ids.filter(i => i === 19).length === 1 && ids.filter(i => i === 18).length === 1, 'five missiles spew as four plus one');
	roomA.pickups.clear();
	sA.inventory = new Map([['proximity', 5]]);
	roomA._spew(sA);
	ids = roomA.pickups.list.map(p => p.powerup);
	assert(ids.filter(i => i === 17).length === 1 && !ids.includes(10) && !ids.includes(18), 'five four-pack-only bombs spew as four');
	roomA.pickups.clear();
	pilotA.retained = new Map([['concussion', 8]]);
	roomA._place(pilotA, false);
	assert(sA.inventory.get('concussion') === 8, 'eight retained beats the respawn six');
	pilotA.retained = new Map([['concussion', 3]]);
	roomA._place(pilotA, false);
	assert(sA.inventory.get('concussion') === 6, 'three retained still receives the respawn six');
	decl(roomA, 'p8', { scope: 'personal' });
	gA.set('p8', true, 1);
	pilotA.checkpoint = { position: [0, 0, 0], quaternion: [0, 0, 0, 1], segment: sA.segment };
	roomA._spew(sA);
	roomA.pickups.clear();
	roomA._place(pilotA, false);
	assert(gA.get('p8', 1) === true && pilotA.checkpoint, 'death keeps the personal consequences and the checkpoint');
}

// ---- 9. Attribution
console.log('-- 9 attribution');
{
	decl(roomA, 'p9', { scope: 'personal' });
	roomA.level.reactor.on = { ...roomA.level.reactor.on, destroyed: [...roomA.level.reactor.on?.destroyed ?? [], [{ do: 'set', var: 'p9', value: true }]] };
	roomA.enemies.reactor.damage(1e5, null, null, sA); // (a missile's splash passes its ship the same way)
	roomA.step();
	assert(gA.get('p9', 1) === true, 'the reactor kill credits the shooter through the chain');
	roomA.counting = false; roomA.countdown = 0; roomA.reactorDown = false; // (put the room back)
	// A robot's own projectile carries nobody: shared writes land, personal are skipped.
	decl(roomA, 's9'); decl(roomA, 'p9b', { scope: 'personal' });
	const seg = sA.segment, k = roomA.level.segments[seg].neighbors.findIndex(n => n >= 0);
	roomA.level.sides.set(seg * 6 + k, { others: true, crossed: [[{ do: 'set', var: 's9', value: true }, { do: 'set', var: 'p9b', value: true }]] });
	roomA._othersCross = true;
	const proj = { id: 902, ship: null, pos: center(roomA, seg) };
	roomA.projectiles.list.push(proj);
	roomA._crossings([]);
	proj.pos.copy(center(roomA, roomA.level.segments[seg].neighbors[k]));
	roomA._crossings([]);
	assert(gA.get('s9') === true, 'a playerless crossing retains valid shared writes');
	assert(![...gA.personal.values()].some(m => m.get('p9b')), 'and skips personal writes');
	roomA.projectiles.list.pop();
	roomA.level.sides.delete(seg * 6 + k);
}

// ---- 10. Provocation
console.log('-- 10 provocation');
{
	const e = roomA.enemies.list.find(x => !x.reactor && !x.dead);
	assert(e, 'a robot stands');
	e.hp += 100;
	e.damage(10, null, null, sA);
	assert(e.provoked.size === 0, 'ten damage does not provoke');
	e.damage(11, null, null, sA);
	assert(e.provoked.has(sA.id) && !e.provoked.has(sA2.id), 'a hit above ten provokes, locally to the attacker');
	// (Reputation at next acquisition and reload persistence: _ok runs at
	// acquisition only (demo.test.mjs), and provoked rides the save below in 5.)
}

// ---- 13. Resources
console.log('-- 13 resources');
{
	const seg = roomA.level.segments[sA.segment];
	seg.hazard = { type: 'heat', rate: 40 };
	seg.resource = { type: 'energy', rate: -30 };
	sA.invuln = 0; sA.shields = 100; sA.energy = 100;
	sA.caps.resist.add('heat');
	roomA._environment([sA], TICK);
	assert(sA.shields === 100, 'protection suppresses the heat');
	assert(sA.energy < 100, 'the negative energy rate still drains');
	seg.hazard = null; seg.resource = null;
	sA.caps.resist.delete('heat');
	// Contact with a typed material knocks once per touch, not every frame.
	const was = sA.campaign;
	sA.campaign = { ...was, materials: { rock020: { type: 'heat', damage: 12, impulse: 30 } } };
	const wall = { segment: 0, dir: 0, texture: 'rock020' };
	const world = { damageOf: () => 0, wallOfTri: () => wall,
		moveSphere: (pos, dx, dy, dz, r, n, tris) => { n.length = 0; tris.length = 0; n.push(0, 1, 0); tris.push(0); } };
	const cmd = { thrust: [0, 0, 0], boost: false };
	sA.invuln = 0; sA.shields = 100;
	sA.velocity.set(0, 0, 0);
	sA.update(TICK, cmd, world, null);
	assert(sA.velocity.length() > 5, 'first contact knocks the ship off the wall');
	assert(sA.shields < 100, 'and the typed damage runs per second of contact');
	sA.velocity.set(0, 0, 0);
	sA.update(TICK, cmd, world, null);
	assert(sA.velocity.length() < 0.5, 'sustained contact does not repeat the impulse');
	sA.caps.resist.add('heat');
	const had = sA.shields;
	sA.update(TICK, cmd, world, null);
	assert(sA.shields === had, 'resistance suppresses the material damage too');
	sA.caps.resist.delete('heat');
	sA.campaign = was;
	sA.shields = 100; sA.energy = 100;
}

// ---- 14. Debug reproduction
console.log('-- 14 debug reproduction');
{
	decl(roomA, 'p14', { scope: 'personal' }); decl(roomA, 'f14');
	grant(sA, 'tractor', 1, roomA.campaign);
	gA.set('p14', true, 1);
	sA.inventory.set('concussion', 20);
	gA.run([[{ do: 'give', type: 'concussion', count: 1000 }, { do: 'set', var: 'f14', value: true }]], { event: 'Test', region: roomA.name, player: 1, ship: sA });
	assert(sA.inventory.get('concussion') === 20, 'a failed grant leaves inventory unchanged');
	assert(gA.get('f14') === true, 'and the next action runs');
	const text = toJSON(saveRoom(roomA, pilotA));
	const roomA2 = new Room(env, { seed: 11, solo: true });
	const pilotA2 = roomA2.join(1);
	await roomA2.load('descent/level01', 1);
	decl(roomA2, 'p14', { scope: 'personal' }); // (test-time declaration, made on both sides)
	restoreRoom(roomA2, pilotA2, fromJSON(text));
	assert(pilotA2.ship.caps?.tractor === true, 'restored capabilities derive from inventory');
	assert(roomA2.gameplay.get('p14', 1) === true, 'personal scope survives the save');
	assert(roomA2.gameplay.get('door103') === true, 'and the environmental conditions (the reactor doors variable)');
}

// ---- 5 + 10b. Persistence (undermine/level01: robots, a blastable tunnel)
console.log('-- 5 persistence');
{
	const roomL = new Room(env, { seed: 12, solo: true });
	const pilotL = roomL.join(1);
	await roomL.load('undermine/level01', 1);
	const sL = pilotL.ship;
	roomL.step();
	const bots = roomL.enemies.list.filter(e => !e.reactor && !e.dead);
	const hurt = bots[0], killed = bots[1];
	hurt.hp = 9; // (left damaged)
	hurt.provoked.add(sL.id); // (10b: hostility rides the save)
	killed.damage(1e4, null, null, sL);
	roomL.step();
	assert(!roomL.enemies.list.includes(killed), 'a robot destroyed');
	roomL.pickups.clear();
	roomL.pickups.spawn(18, center(roomL, sL.segment)); // (a dropped weapon)
	const rocky = roomL.level.segments.findIndex(x => x.rock);
	assert(rocky >= 0, 'a blastable tunnel exists');
	const r = roomL.level.segments[rocky].rock;
	roomL.rocks._wear(r, r.sides[0]?.k ?? 0, 1); // (blasted through)
	assert(roomL.level.segments[rocky].rock === null, 'the tunnel is open');
	const text = toJSON(saveRoom(roomL, pilotL));
	const roomL2 = new Room(env, { seed: 12, solo: true });
	const pilotL2 = roomL2.join(1);
	await roomL2.load('undermine/level01', 1);
	restoreRoom(roomL2, pilotL2, fromJSON(text));
	const hurt2 = roomL2.enemies.list.find(e => e.id === hurt.id);
	assert(hurt2?.hp === 9, 'the damaged robot is still hurt');
	assert(hurt2.provoked.has(sL.id), 'and still hostile to its attacker');
	assert(!roomL2.enemies.list.some(e => e.id === killed.id), 'the destroyed robot stays gone');
	assert(roomL2.pickups.list.some(p => p.powerup === 18), 'the dropped weapon lies where it fell');
	assert(roomL2.level.segments[rocky].rock === null, 'the blasted tunnel stays open');
	// (A region with another player present staying live is multiplayer: deferred.)
}

// ---- 4, 11, 12 + 2b on the demo campaign
console.log('-- 4 expiration');
const roomD = new Room(env, { seed: 13, solo: true });
const pilotD = roomD.join(1);
await roomD.load('undermine/demo01', 1);
const sD = pilotD.ship, gD = roomD.gameplay;
roomD.step();
{
	const active = () => gD.eval([{ timer: 'gate_override', active: true }]);
	const c0 = gD.clock;
	const occ = { event: 'Test', region: roomD.name, player: 1, ship: sD };
	gD.run([[{ do: 'timer', var: 'gate_override', seconds: 30 }]], occ);
	gD.clock = c0 + 20;
	assert(active(), 'the timer runs at second 20');
	gD.run([[{ do: 'timer', var: 'gate_override', seconds: 30 }]], occ); // (restarted)
	gD.clock = c0 + 49;
	assert(active(), 'restarted, it still runs at 49');
	gD.clock = c0 + 50;
	assert(!active(), 'and releases at 50');
	// The same with the region unloaded: the absolute expiry rides the
	// region snapshot while the campaign clock runs on.
	gD.clock = c0 + 20;
	gD.run([[{ do: 'timer', var: 'gate_override', seconds: 30 }]], occ); // (expires at 50)
	const snap = saveRoom(roomD, pilotD).regionShared;
	gD.clock = c0 + 100;
	for (const [id, v] of snap) gD._write(id, null, v);
	assert(!active(), 'unloaded meanwhile, it expired on the campaign clock');
	// A solo save preserves the remaining duration exactly.
	gD.clock = c0;
	gD.run([[{ do: 'timer', var: 'gate_override', seconds: 30 }]], occ);
	const save = gD.save(), left = gD.shared.get('gate_override') - gD.clock;
	gD.clock += 12; gD.run([[{ do: 'timer', var: 'gate_override', seconds: 5 }]], occ);
	gD.restore(save);
	assert(gD.shared.get('gate_override') - gD.clock === left && left === 30, 'a solo save preserves the remaining duration');
	gD.run([[{ do: 'timer', var: 'gate_override', seconds: 0 }]], occ);
	assert(!active(), 'SetTimer zero releases immediately');
	// OnExpired, in the room's own tick: by the clock, not by SetTimer zero; nobody's doing for a shared timer, its player's for their own.
	const seen = [];
	gD.trace = t => seen.push(t);
	gD.def('gate_override').expired = [[{ do: 'inc', var: 'x4' }]];
	decl(roomD, 'x4', { type: 'number', initial: 0 });
	decl(roomD, 't4', { scope: 'personal', type: 'timer', initial: 0, expired: [[{ do: 'require', if: [{ ship: 'energy', is: '>', value: 0 }] }, { do: 'give', type: 'homing', count: 2 }]] });
	const homing = sD.inventory.get('homing') ?? 0, steps = s => { for (let i = 0; i < s * 60; i++) roomD.step(); };
	gD.setTimer('gate_override', 1); gD.setTimer('gate_override', 0);
	steps(2);
	assert(!seen.length, 'cancelled, it runs no handler');
	gD.setTimer('gate_override', 1); gD.setTimer('t4', 1, 1);
	steps(2);
	assert(seen.map(t => `${t.event} ${t.occ.timer} ${t.occ.player}`).join() === 'TimerExpired gate_override null,TimerExpired t4 1', 'run out, each runs its handlers once: ' + seen.map(t => t.occ.timer));
	assert(gD.get('x4') === 1 && sD.inventory.get('homing') === homing + 2, 'a player\'s own gives to that player');
	gD.trace = null;
	delete gD.def('gate_override').expired;
}

console.log('-- 2b removal is silent');
{
	decl(roomD, 'x2');
	const c = roomD.objects.spawn('core', center(roomD, sD.segment), sD.segment, { key: 't2core', on: { destroyed: [[{ do: 'set', var: 'x2', value: true }]] } });
	assert(c, 'a delivered object stands in');
	gD.run([[{ do: 'remove', object: 't2core' }]], { event: 'Test', region: roomD.name, player: 1, ship: sD });
	assert(!roomD.objects.list.includes(c), 'RemoveObject takes it away');
	assert(gD.get('x2') === false, 'without ever firing OnDestroyed');
}

console.log('-- 12 terminal safety');
{
	assert(!roomD.campaign.warnings.length, 'the campaign (with its unconditional messages) validates');
	assert(roomD.campaign.messages.security_thanks.when === undefined, 'an unconditional message is legal');
	const offer = roomD.campaign.messages.job_offer;
	const occ = { event: 'Test', player: 1, ship: sD };
	assert(gD.eval(offer.when, occ) && gD.eval(offer.when, occ), 'an ignored message remains eligible');
	gD.run(offer.options[0].selected, { event: 'OptionSelected', player: 1, ship: sD });
	assert(!gD.eval(offer.when, occ), 'a stale selection no longer qualifies (the page rechecks this before running)');
}

console.log('-- 11 concurrent ending');
{
	decl(roomD, 'f11');
	roomD.campaign.endings.second = { title: 'SECOND', text: '' };
	gD.run([
		[{ do: 'end', ending: 'delivered' }],
		[{ do: 'set', var: 'f11', value: true }],
		[{ do: 'end', ending: 'second' }],
	], { event: 'Test', region: roomD.name, player: 1, ship: sD });
	assert(gD.pendingEnding?.ending === 'delivered', 'the first valid ending wins');
	assert(gD.get('f11') === true, 'later actions still run');
	assert(roomD.ended !== 'ending', 'nothing ends mid-tick');
	roomD.step();
	assert(roomD.ended === 'ending' && roomD.ending.ending === 'delivered' && roomD.ending.player === 1, 'everyone finishes together at tick end');
}

console.log('all passed');
process.exit(0);
