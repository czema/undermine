// Run with: node test/gameplay.test.mjs
// The gameplay state meeting the world (room.js), on descent/level01: doors,
// hazards, energy, death, pickups, objects, the tractor beam, endings.
import '../server/env.js';
const { Room, TICK } = await import('../public/src/room.js');
const { grant } = await import('../public/src/inventory.js');

const effects = { clips: new Map(), playClip: () => false, flash() {}, sparks() {}, track: () => ({}), untrack() {} };
const sfx = { play() {}, playFile() {}, playId() {} };
const env = { headless: true, effects, sfx, hud: { message() {}, flash() {} }, notice() {} };
const assert = (ok, what) => { if (!ok) { console.error('FAIL: ' + what); process.exit(1); } console.log('ok: ' + what); };

const room = new Room(env, { seed: 7, solo: true });
const pilot = room.join(1);
await room.load('descent/level01', 1);
const s = pilot.ship;

// The classic initial loadout through the campaign.
assert(s.inventory.get('laser') === 1 && s.inventory.get('concussion') === 6 && s.inventory.has('afterburner'), 'initial loadout');
assert(s.shields === 100 && s.energy === 100 && s.caps.maxEnergy === 200, 'initial resources and caps');
assert(s.secondary[0] === 6 && s.primaries[0] === true && s.laserLevel === 1, 'legacy views');

// First step reconciles; untriggered matcens sit dark.
room.step();
assert(room.matcens.list.every(m => !m.on), 'matcens off until their variable');

// A trigger-held door: set its variable, step, and it opens.
const held = room.doors.list.find(d => d.def.hold?.some(c => c.var));
assert(held, 'a held door exists');
const hv = held.def.hold.find(c => c.var).var;
assert(held.state === 'closed', 'held door starts closed');
room.gameplay.set(hv, true);
room.step();
assert(held.state === 'opening' && held.held, 'the variable opens and holds it');

// A key door refuses without the key and opens with it.
const keyed = room.doors.list.find(d => d.def.access?.some(c => c.inv?.startsWith?.('key_')));
assert(keyed, 'a key door exists');
const why = room._access(keyed, s);
assert(/KEY REQUIRED$/.test(why), `key door refuses: ${why}`);
grant(s, keyed.def.access.find(c => c.inv).inv, 1, room.campaign);
assert(room._access(keyed, s) === null, 'key door opens with the key');

// The reactor's destruction runs the reactor handlers (level01's opens the
// exit door, door103: the upgrade put it on the reactor entity).
assert(room.level.reactor?.on?.destroyed?.length, 'the reactor carries handlers');
room.gameplay.set('door103', false); // (the held-door test set it)
room._reactorDestroyed(s);
assert(room.gameplay.get('door103') === true && room.counting, 'reactor handlers ran and the countdown started');
room.counting = false; room.countdown = 0; room.reactorDown = false; // (put the test room back)

// Crossing a scripted side runs its handlers (a synthetic side: level01's
// own triggers are all the reactor's).
const seg = s.segment >= 0 ? s.segment : 0, k = room.level.segments[seg].neighbors.findIndex(n => n >= 0);
const into = room.level.segments[seg].neighbors[k];
room.campaign.variables.t3x = { name: 't3x', description: '', scope: 'shared', type: 'boolean', initial: false };
room.gameplay.shared.set('t3x', false);
room.level.sides.set(seg * 6 + k, { crossed: [[{ do: 'set', var: 't3x', value: true }]] });
s.lastSeg = seg; s.segment = into; s.alive = true;
room._crossings([s]);
assert(room.gameplay.get('t3x') === true, 'crossing wrote shared state');

// A typed hazard hurts an unprotected ship, and resistance stops it.
const hseg = s.segment;
room.level.segments[hseg].hazard = { type: 'heat', rate: 60 };
const had = s.shields;
s.invuln = 0;
room._environment([s], TICK);
assert(s.shields < had, 'hazard hurts');
s.caps.resist.add('heat');
const had2 = s.shields;
room._environment([s], TICK);
assert(s.shields === had2, 'resistance protects');
room.level.segments[hseg].hazard = null;

// The speed limit clamps.
room.level.segments[hseg].limit = 10;
s.velocity.set(40, 0, 0);
room._environment([s], TICK);
assert(Math.abs(s.velocity.length() - 10) < 1e-6, 'speed limit clamps');
room.level.segments[hseg].limit = 0;

// ModifyShields floors at 1; energy at 0.
room.gameplay.hooks.resource(1, 'shields', -500);
assert(s.shields === 1, 'shields floor at 1');
room.gameplay.hooks.resource(1, 'energy', -500);
assert(s.energy === 0, 'energy floors at 0');
s.shields = 100; s.energy = 100;

// Energy: 0 stays 0 till something gives some; above it, it trickles back. The
// guns and the afterburner leave the last unit; a draining segment doesn't.
const still = { thrust: [0, 0, 0], boost: false, fire: false, firePress: false, missile: false, missilePress: false, flare: 0, bomb: false, select: -1 };
const fly = (secs, cmd = {}) => { for (let i = 0; i < secs / TICK; i++) { s.update(TICK, { ...still, ...cmd }, room.world, null); pilot.arsenal.update(TICK, { ...still, ...cmd }, s, room.enemies); } };
const home = s.position.clone();
s.energy = 0; fly(2);
assert(s.energy === 0, 'no energy stays none');
fly(1, { fire: true, firePress: true, flare: 1, thrust: [0, 0, -1], boost: true });
assert(s.energy === 0 && !s.boosting && !room.projectiles.list.length, 'and fires and boosts nothing');
s.energy = 0.5; fly(1);
assert(s.energy > 1.5, 'a little energy trickles back');
s.energy = 3; let least = 3;
for (let i = 0; i < 200; i++) { fly(TICK, { fire: true, thrust: [0, 0, -1], boost: true }); least = Math.min(least, s.energy); }
assert(least >= 1 && least < 2, 'guns and afterburner stop short of the last unit');
s.inventory.set('fusion', 1); pilot.arsenal.select('primary', 4, s); pilot.arsenal.cooldown = 0;
s.energy = 4; fly(6, { fire: true });
assert(s.energy >= 1 && s.energy < 6, 'the fusion cannon too');
s.inventory.delete('fusion'); pilot.arsenal.select('primary', 0, s); pilot.arsenal.charge = -1; s.charging = false;
s.energy = 2; room.level.segments[s.segment].resource = { type: 'energy', rate: -1 };
for (let i = 0; i < 3 / TICK; i++) { s.velocity.set(0, 0, 0); fly(TICK); room._environment([s], TICK); }
assert(s.energy === 0, 'a slow drain empties the ship');
room.level.segments[s.segment].resource = { type: 'energy', rate: 5 };
room._environment([s], TICK);
assert(s.energy > 0, 'and an energizing segment ends it');
room.level.segments[s.segment].resource = null;
s.position.copy(home); s.velocity.set(0, 0, 0); s.segment = hseg; s.energy = s.shields = 100; s.alive = true;
room.projectiles.clear();

// A key can be dropped; death spews by denominations, keys too, and the respawn loadout's merged.
grant(s, 'key_red', 1, room.campaign);
assert(room.dropItem(s, 'key_red')?.id === 5 && !s.inventory.has('key_red') && room.pickups.list.some(p => p.powerup === 5 && p.life === Infinity), 'a key dropped lies there for good');
room.pickups.clear();
grant(s, 'key_blue', 1, room.campaign);
s.inventory.set('homing', 5);
const picked = room.pickups.list.length;
s.alive = false; s.cloak = 0.5;
s.update(1, still, room.world, null); // (it tumbles on for longer than the cloak had)
room._spew(s);
assert(room.pickups.list.filter(p => p.powerup === 23).length === 1 && s.cloak === 0, 'a ship destroyed cloaked spews a cloak');
assert(room.pickups.list.length > picked, 'death spews pickups');
assert(room.pickups.list.filter(p => p.powerup === 4).length === 1 && !pilot.retained.has('key_blue'), 'a key is spewed');
assert(!room.pickups.list.some(p => p.powerup === 3), 'the ship\'s own laser isn\'t');
assert(s.inventory.size === 0, 'the wreck holds nothing');
room.pickups.clear(); // (the new ship would stand in the pile and take it all back)
room._place(pilot, false);
assert(!s.inventory.has('key_blue') && s.inventory.get('concussion') === 6 && s.inventory.has('afterburner'), 'the respawn loadout, and what was retained');
assert(s.shields === 100 && s.energy === 100, 'respawn resources');

// A laser boost pickup applies; a duplicate cannon stays in the world.
const p3 = room.pickups.spawn(3, s.position);
room.pickups.update(TICK, [s], () => {});
assert(s.laserLevel === 2, 'laser boost picked up');
grant(s, 'vulcan', 1, room.campaign);
room.pickups.spawn(13, s.position);
const n13 = room.pickups.list.length;
room.pickups.update(TICK, [s], () => {});
assert(room.pickups.list.length === n13, 'a duplicate cannon stays in the world');

// ---- campaign objects and the tractor beam
// Object types injected into the campaign (level01 places none of its own).
Object.assign(room.campaign.objects, {
	crate: { radius: 3, solid: true, towable: true, mass: 8 },
	button: { radius: 2 }, // no hp: indestructible, reacts to shots
	cache: { radius: 2, pickup: { type: 'homing', quantity: 2 } },
	console: { radius: 3, mode: 'terminal' },
});
room.campaign.variables.t3o = { name: 't3o', description: '', scope: 'shared', type: 'number', initial: 0 };
room.gameplay.shared.set('t3o', 0);

// CreateObject places an instance at a segment's centre.
const segKey = room.level.segments[s.segment].key;
room.gameplay.run([[{ do: 'create', type: 'crate', segment: segKey }]], { event: 'Test' });
const crate = room.objects.list.find(o => o.type === 'crate');
assert(crate && crate.segment === s.segment, 'CreateObject places a crate');

// A shot at a button runs its hit handlers; nothing kills it.
const button = room.objects.spawn('button', s.position, s.segment, { on: { hit: [[{ do: 'inc', var: 't3o', by: 1 }]] } });
button.damage(50, null, null, s);
assert(room.gameplay.get('t3o') === 1 && room.objects.list.includes(button), 'a shot button reacts and survives');
assert(room.objects.shootable().includes(button), 'the button is a shot target');

// Contact fires once per touch; a pickup object is collected whole.
const cache = room.objects.spawn('cache', s.position, s.segment, { on: { collected: [[{ do: 'inc', var: 't3o', by: 1 }]] } });
const homing = s.inventory.get('homing') ?? 0;
room.objects.update(TICK, [s]);
assert(!room.objects.list.includes(cache) && s.inventory.get('homing') === homing + 2, 'a cache is collected whole');
assert(room.gameplay.get('t3o') === 2, 'collection ran its handlers');

// A terminal bumped calls up the page, and not again while still touching.
let terminals = 0;
room.onTerminal = () => terminals++;
const consoleO = room.objects.spawn('console', s.position, s.segment);
room.objects.update(TICK, [s]);
room.objects.update(TICK, [s]);
assert(terminals === 1, 'a terminal is used once per bump');
room.objects.remove(consoleO);
room.objects.remove(button);

// The tractor beam: a capable ship takes the crate, drags it, lets it go.
assert(!s.caps.tractor && (room._tractor(pilot), !pilot.tow), 'no beam, no tow');
grant(s, 'tractor', 1, room.campaign);
// Only what's in the narrow cone straight out the back.
const V3 = s.position.constructor, place = (x, z) => crate.position.copy(new V3(x, 0, z).applyQuaternion(s.quaternion).add(s.position));
room.world.lineClear = () => true; // (the cone alone: no walls between)
for (const [x, z, want, what] of [[0, -10, false, 'ahead'], [10, 0, false, 'beside'], [12, 20, false, 'behind, off to the side'], [0, 60, false, 'behind, too far'], [5, 20, true, 'behind, its edge in the cone'], [0, 10, true, 'straight behind']]) {
	place(x, z);
	assert((room.towTarget(s) === crate) === want, `${what}: ${want ? 'a' : 'no'} target`);
}
delete room.world.lineClear;
// (The last place, moved in to where it's in sight whatever the walls.)
place(0, 4);
room._tractor(pilot);
assert(pilot.tow === crate && crate.towedBy === s, 'the beam takes the crate');
place(0, 30);
room.world.moveSphere = (p, x, y, z) => { p.x += x; p.y += y; p.z += z; }; // (open space)
for (let i = 0; i < 30; i++) room._tows(TICK);
delete room.world.moveSphere;
assert(crate.position.distanceTo(s.position) < 29, 'the crate is drawn in');
room._tractor(pilot);
assert(!pilot.tow && !crate.towedBy, 'the trigger again lets go');

// RemoveObject releases any tow and takes the thing away.
place(0, 4);
room._tractor(pilot);
room.gameplay.run([[{ do: 'remove', object: 'it' }]], { event: 'Test', instance: crate.id });
assert(!room.objects.list.includes(crate) && !pilot.tow, 'RemoveObject clears the crate and the tow');

// Placed robots and powerups have handlers of their own, kept by a save; conditions read the kind, type and weapon.
room.campaign.variables.seen = { name: 'seen', description: '', scope: 'shared', type: 'number', initial: 0 };
room.gameplay.shared.set('seen', 0);
const only = (...conds) => [[{ do: 'require', if: conds.map(([ctx, value]) => ({ ctx, is: '==', value })) }, { do: 'inc', var: 'seen', by: 1 }]];
const placed = room.enemies.list.find(e => !e.reactor && !e.def.boss), type = placed.robotId;
placed.on = { hit: only(['category', 'robot'], ['type', type], ['weapon', 15]), destroyed: only(['instance', placed.entity], ['type', type]) };
assert(placed.entity > 0, 'a placed robot knows its entity');
{
	const { saveRoom, restoreRoom, toJSON, fromJSON } = await import('../public/src/savegame.js');
	restoreRoom(room, pilot, fromJSON(toJSON(saveRoom(room, pilot))));
}
const robot = room.enemies.list.find(e => e.entity === placed.entity);
assert(robot !== placed && robot.on?.destroyed, 'its handlers come back with it');
robot.damage(1, null, null, s, 13);
assert(room.gameplay.get('seen') === 0, 'another weapon: nothing');
robot.damage(1, null, null, s, 15);
assert(room.gameplay.get('seen') === 1, 'the homing missile it asks for');
robot.damage(1e4, null, null, s, 13);
room.enemies.update(TICK, [s], room.time);
assert(room.gameplay.get('seen') === 2, 'destroyed, once');
const orb = room.pickups.spawn(2, s.position, { entity: 77, on: { collected: only(['category', 'powerup'], ['instance', 77]) } });
s.alive = true; s.shields = 50; room.step();
assert(!room.pickups.list.includes(orb) && room.gameplay.get('seen') === 3, 'a powerup picked up');

// Offline save and restore: objects come back as they were.
const { saveRoom, restoreRoom, toJSON, fromJSON } = await import('../public/src/savegame.js');
const crate2 = room.objects.spawn('crate', s.position, s.segment);
crate2.hp = Infinity;
const snap = fromJSON(toJSON(saveRoom(room, pilot)));
room.objects.clear();
restoreRoom(room, pilot, snap);
const back = room.objects.list.find(o => o.type === 'crate');
assert(back && back.id === crate2.id && back.hp === Infinity && back.segment === crate2.segment, 'objects survive save and restore');

// EndGame commits at tick end, first valid wins.
room.gameplay.run([[{ do: 'end', ending: 'escaped' }]], { event: 'Test', player: 1, ship: s });
room.step();
assert(room.ended === 'ending' && room.ending.ending === 'escaped' && room.ending.player === 1, 'EndGame commits at tick end');

console.log('all passed');
process.exit(0);
