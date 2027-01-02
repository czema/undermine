// Run with: node test/session.test.mjs
// The campaign session: region snapshots (leave and come back), checkpoint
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

// The campaign clock and variables persist across regions; a region's own
// variables restart, then a snapshot puts their last values back.
for (let i = 0; i < 120; i++) room.step();
const clockWas = room.gameplay.clock;
assert(clockWas > 1.9, 'the campaign clock ran');
assert(room.regionVars.has('door103'), 'door103 is a region variable');
room.gameplay.set('door103', true);
const robotsWas = room.enemies.list.filter(e => !e.reactor).length;
room.enemies.list.find(e => !e.reactor).hp = 1; // a robot left hurt
const snap = fromJSON(toJSON(saveRoom(room, pilot)));
assert(snap.regionShared.some(([id, v]) => id === 'door103' && v === true), 'the snapshot carries the region variable');

// Leave and come back: the same level loaded again (region vars reset)...
grant(s, 'key_blue', 1, room.campaign);
await room.load('descent/level01', 1);
assert(room.gameplay.clock >= clockWas, 'the clock survived the region change');
assert(room.gameplay.get('door103') === false, 'the region variable restarted');
assert(s.inventory.get('key_blue') === 1, 'the ship carried its inventory through');
// ...then the snapshot restores the region without touching ship or campaign.
const energyWas = s.energy = 87;
restoreRoom(room, pilot, snap, { ship: false, gameplay: false });
assert(room.gameplay.get('door103') === true, 'the snapshot put the region variable back');
assert(room.enemies.list.filter(e => !e.reactor).length === robotsWas, 'the robots came back');
assert(room.enemies.list.some(e => !e.reactor && e.hp === 1), 'a hurt robot stayed hurt');
assert(s.energy === energyWas && s.inventory.get('key_blue') === 1, 'the ship was left alone');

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
