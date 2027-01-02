// Run with: node test/session.test.mjs
// The campaign session: level snapshots (leave and come back), checkpoint
// respawn, voluntary drops.
import '../server/env.js';
const { Room, TICK } = await import('../public/src/room.js');
const { grant } = await import('../public/src/inventory.js');
const { saveRoom, restoreRoom, toJSON, fromJSON } = await import('../public/src/savegame.js');

const effects = { clips: new Map(), playClip: () => false, flash() {}, sparks() {}, track: () => ({}), untrack() {} };
const sfx = { play() {}, playFile() {}, playId() {} };
const env = { headless: true, effects, sfx, hud: { message() {}, flash() {} }, notice() {} };
const assert = (ok, what) => { if (!ok) { console.error('FAIL: ' + what); process.exit(1); } console.log('ok: ' + what); };

const room = new Room(env, { seed: 11, solo: true });
const pilot = room.join(1);
await room.load('descent/level01', 1);
const s = pilot.ship;

// The campaign clock and variables persist across levels; a level's own
// variables restart, then a snapshot puts their last values back.
for (let i = 0; i < 120; i++) room.step();
const clockWas = room.gameplay.clock;
assert(clockWas > 1.9, 'the campaign clock ran');
assert(room.levelVars.has('door103'), 'door103 is a level variable');
room.gameplay.set('door103', true);
const robotsWas = room.enemies.list.filter(e => !e.reactor).length;
room.enemies.list.find(e => !e.reactor).hp = 1; // a robot left hurt
const snap = fromJSON(toJSON(saveRoom(room, pilot)));
assert(snap.levelShared.some(([id, v]) => id === 'door103' && v === true), 'the snapshot carries the level variable');

// Leave and come back: the same level loaded again (level vars reset)...
grant(s, 'key_blue', 1, room.campaign);
await room.load('descent/level01', 1);
assert(room.gameplay.clock >= clockWas, 'the clock survived the level change');
assert(room.gameplay.get('door103') === false, 'the level variable restarted');
assert(s.inventory.get('key_blue') === 1, 'the ship carried its inventory through');
// ...then the snapshot restores the level without touching ship or campaign.
const energyWas = s.energy = 87;
restoreRoom(room, pilot, snap, { ship: false, gameplay: false });
assert(room.gameplay.get('door103') === true, 'the snapshot put the level variable back');
{ // (a save from before 2027-01-02, when a level was a "region")
	const { levelShared, gameplay: { levelClock, ...gameplay }, ...old } = snap;
	room.gameplay._write('door103', null, false);
	restoreRoom(room, pilot, { ...old, regionShared: levelShared, gameplay: { ...gameplay, regionClock: levelClock } }, { ship: false, gameplay: false });
	assert(room.gameplay.get('door103') === true && room.gameplay.levelClock === levelClock, 'a save with the old names');
}
assert(room.enemies.list.filter(e => !e.reactor).length === robotsWas, 'the robots came back');
assert(room.enemies.list.some(e => !e.reactor && e.hp === 1), 'a hurt robot stayed hurt');
assert(s.energy === energyWas && s.inventory.get('key_blue') === 1, 'the ship was left alone');

// A level's own timers that run out while the ship is elsewhere do so as it comes back: once, in the order
// they ran out, so the one that would have been cancelled is (fuse is declared first, but defuse ran out before it).
const arm = () => { const vars = room.campaign.variables; // (as if the level had them)
	const own = (id, v) => { vars[id] = { name: id, scope: 'shared', type: 'timer', initial: 0, ...v }; room.levelVars.add(id); room.gameplay.shared.set(id, 0); };
	own('fuse', { expired: [[{ do: 'inc', var: 'blasts', by: 100 }]] });
	own('defuse', { expired: [[{ do: 'timer', var: 'fuse', seconds: 0 }, { do: 'inc', var: 'blasts' }]] });
	own('blasts', { type: 'number' }); };
const run = n => { for (let i = 0; i < n; i++) room.step(); }, pack = () => fromJSON(toJSON(saveRoom(room, pilot))), blasts = () => room.gameplay.get('blasts');
const ride = async (to, snap) => { await room.load(to, 1); if (snap) { arm(); restoreRoom(room, pilot, snap, { ship: false, gameplay: false }); } };
arm();
room.gameplay.setTimer('fuse', 2); room.gameplay.setTimer('defuse', 1);
let kept = pack();
await ride('descent/level02');
run(180);
assert(!blasts(), 'their handlers do not run in another level');
await ride('descent/level01', kept);
assert(!blasts() && !room.gameplay.eval([{ timer: 'fuse' }]), 'back, they have run out, their handlers still to run');
// (Left again, or the game saved, before that: still to run.)
kept = pack();
await ride('descent/level02');
run(5);
await ride('descent/level01', kept);
const full = pack();
run(60);
assert(blasts() === 1, `each once, and in the order they ran out: the first cancelled the second (${blasts()})`);
restoreRoom(room, pilot, full);
run(60);
assert(blasts() === 1, 'a game saved before that runs them once when it is put back');
const after = pack();
restoreRoom(room, pilot, after);
run(60);
assert(blasts() === 1, 'and one saved after, not again');
await ride('descent/level02');
run(60);
await ride('descent/level01', after);
run(60);
assert(blasts() === 1, 'nor does coming back once more');
room.gameplay.setTimer('defuse', 1); kept = pack();
await ride('descent/level02');
run(120);
await ride('descent/level01', kept);
room.gameplay.setTimer('defuse', 0);
run(60);
assert(blasts() === 1, 'SetTimer 0 cancels a handler still to run');

// A checkpoint: the replacement ship appears there, not at the start.
const seg = 30, at = room.level.segments[seg].center;
pilot.checkpoint = { position: [...at], quaternion: [0, 0, 0, 1], segment: seg };
s.alive = false;
room._place(pilot, false);
assert(s.alive && s.position.x === at[0] && s.segment === seg, 'respawn at the checkpoint');

// A voluntary drop: one click, one item, the smallest affordable pickup.
s.inventory.set('homing', 5);
const picked = room.pickups.list.length;
let d = room.dropItem(s, 'homing');
assert(d?.quantity === 1 && s.inventory.get('homing') === 4 && room.pickups.list.length === picked + 1, 'dropped a single homing missile');
d = room.dropItem(s, 'nothing_held');
assert(d === null, 'nothing held, nothing dropped');

console.log('all passed');
process.exit(0);
