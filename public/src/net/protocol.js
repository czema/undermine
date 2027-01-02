// Messages between a page (net/online.js) and the server (server/main.js).
//
// The page sends JSON text to the lobby:
//   { list: true }         the lobby: the games on the server
//   { join: { game, password } }   a ship in that game, or { join: { new:
//                          true, rules, level, policy, password } }: a new one,
//                          of those rules (room.js RULES), starting on `level`
//                          if given, joined as its policy says (server/main.js
//                          JOIN); either with the player's { name, guid }
//   { set: { rules, level, policy, password, max } }, { kick: ship id },
//   { start: true }        its game's host's: server/main.js hosting
//   { ready: level }       it has the room's level loaded: send it the room
//   { say: text }          a chat line, for every player in its game
// and its commands in binary (packCommands), two at a time: 60 a second, in
// 30 messages.
// The server sends JSON text:
//   { games: [{ id, rules, level, forming, between, over, ships, max,
//              policy, host }] }  the lobby
//   { joined: { id, game } }  the ship's id, and its game
//   { room: { host, rules, next, policy, password, max, forming, ready,
//             countdown, players: [{ id, name, player, status }] } }  the game's
//                          waiting room (server/main.js tellRoom)
//   { level, depth, rules, player }  a level to load, and the ship's player
//                          number (null: there are no more); snapshots stop
//                          until the page is ready
//   { go: seconds }        the level runs in that many: the ship waits till then
//   { say: text }          a line for the feed: a chat line ("name: text"),
//                          or what happened (joins, kills, keys: server/main.js announce)
//   { killedBy: text }     its ship was destroyed by that (the death view's)
//   { full: true } or { error }  no ship (then it closes)
// and binary snapshots (writeSnapshot), 30 a second: the server tick, the
// page's last command its ship has flown (ack), what has changed of the ship
// as the server has it (you: exactly, so the page flies on from exactly
// there), then what has changed in the room since the page's last snapshot,
// kind by kind (KINDS), and the events since: what the room's systems drew
// and played (room.js env). A snapshot says only what changed since the last
// the page was sent, so the page reads every one, in order (readSnapshot,
// with what it has: newState).
import * as THREE from 'three';
import { PRIMARIES, SECONDARIES } from '../weapons.js';
import { CLOAK_RAMP } from '../player.js';
import { KEYS } from '../levelutil.js';

// A command: [seq, view, qx, qy, qz, qw, tx, ty, tz, buttons, select]. seq
// counts the page's commands from 1; view is the server tick it was drawing
// the room at (for lag compensation: room.js). buttons: BUTTONS' bits, and
// the flare (1 by key, 2 by the middle button) above them; select: a weapon
// key pressed (PRIMARIES then SECONDARIES), -1 none. noclip, loadout
// and god are for debugging (main.js: N, L and I with ?debug); waiting: the page hasn't
// launched its ship (room.js: until it does, its ship is safe); respawn:
// its ship destroyed, its pilot wants another (room.js RESPAWN).
// A player's name, as the page keeps it and the server takes it: any
// letters (Unicode), but no control or invisible formatting characters and
// at most two accents stacked on one, NAME_MAX of them at most (each emoji
// one), starting and ending with something seen. '' if none is left.
// A chat line is cleaned the same way, CHAT_MAX at most.
export const NAME_MAX = 24, CHAT_MAX = 120;
export const cleanText = (v, max) => typeof v !== 'string' ? '' : Array.from(v.replace(/\p{C}/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').trim())
	.slice(0, max).join('').trimEnd();
export const cleanName = v => cleanText(v, NAME_MAX);

export const BUTTONS = ['boost', 'fire', 'firePress', 'missile', 'missilePress', 'bomb', 'noclip', 'loadout', 'god', 'waiting', 'respawn'];
const WEAPONS = PRIMARIES.length + SECONDARIES.length;
export const packCommand = c => [c.seq, c.view, ...c.q, ...c.thrust,
	BUTTONS.reduce((b, k, i) => b | (c[k] ? 1 << i : 0), 0) | c.flare << BUTTONS.length, c.select];
// As written (packCommands): the orientation and thrust in 16 bits each.
const COMMAND = ['u32', 'u32', 'q', 'q', 'q', 'q', 'q', 'q', 'q', 'u16', 'i8'];
// Packed commands (packCommand), as a message: how many, then each.
export function packCommands(list) {
	const w = new Writer();
	w.put('u8', list.length);
	for (const a of list) w.all(COMMAND, a);
	return w.bytes().slice();
}
// A message of commands (bytes) read back, those that are well formed
// (readCommand); none if it isn't one.
export function readCommands(bytes) {
	const r = new Reader(bytes), n = bytes.byteLength && r.get('u8');
	if (!n || bytes.byteLength !== 1 + n * COMMAND.reduce((s, t) => s + SIZE[t], 0)) return [];
	const out = [];
	for (let i = 0; i < n; i++) {
		const c = readCommand(r.all(COMMAND));
		if (c) out.push(c);
	}
	return out;
}
// Packed command `a` as the server will read it (the page flies that).
export const commandAsRead = a => readCommand(a.map((x, i) => as(COMMAND[i], x)));

// The command packed in `a`, or null if it isn't one. The orientation must
// be close to a unit quaternion (it's made exactly one), and the thrust at
// most 1 long.
export function readCommand(a) {
	if (!Array.isArray(a) || a.length !== 11 || !a.every(Number.isFinite)) return null;
	const q = a.slice(2, 6), thrust = a.slice(6, 9), [buttons, select] = a.slice(9);
	const ql = Math.hypot(...q), tl = Math.hypot(...thrust);
	if (!(ql > 0.5 && ql < 2) || !Number.isInteger(buttons) || buttons < 0 || buttons >> BUTTONS.length > 2
		|| !Number.isInteger(select) || select < -1 || select >= WEAPONS) return null;
	if (Math.abs(ql - 1) > 1e-6) for (let i = 0; i < 4; i++) q[i] /= ql;
	if (tl > 1 + 1e-9) for (let i = 0; i < 3; i++) thrust[i] /= tl;
	const c = { seq: a[0], view: a[1], q, thrust, flare: buttons >> BUTTONS.length, select };
	BUTTONS.forEach((k, i) => { c[k] = !!(buttons & 1 << i); });
	return c;
}

// ---------------------------------------------------------------- binary
// Numbers are written as one of these: f64, f32, q (-1 to 1, in 16 bits:
// quaternions, directions), u8, i8, u16, u32, i32, and px, py, pz: a
// position in the level, in 16 bits across its bounds on that axis (box:
// levelBox; about a hundredth of a unit apart in a level 700 across).
const SIZE = { f64: 8, f32: 4, q: 2, u8: 1, i8: 1, u16: 2, u32: 4, i32: 4, px: 2, py: 2, pz: 2 };
const AXIS = { px: 0, py: 1, pz: 2 };
const toP = (x, box, k) => Math.max(0, Math.min(65535, Math.round((x - box.min[k]) / box.step[k])));
// A number as it will read back (so the server sends only what changed as read).
const as = (t, x, box) => t === 'f32' ? Math.fround(x) : t === 'q' ? Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767
	: t in AXIS ? box.min[AXIS[t]] + toP(x, box, AXIS[t]) * box.step[AXIS[t]] : x;

// The level's bounds (of `world`, its collision), for positions in 16 bits.
export function levelBox(world) {
	const v = world.tv, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < v.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], v[i]); hi[k] = Math.max(hi[k], v[i]); }
	return { min: lo.map(x => x - 1), step: hi.map((x, k) => (x - lo[k] + 2) / 65535) };
}
export const boxOf = room => room.level.netBox ??= levelBox(room.world);

class Writer {
	constructor(box = null) { this.v = new DataView(new ArrayBuffer(1 << 12)); this.n = 0; this.box = box; }
	room(more) {
		if (this.n + more <= this.v.byteLength) return;
		const b = new Uint8Array(Math.max(this.v.byteLength * 2, this.n + more));
		b.set(new Uint8Array(this.v.buffer, 0, this.n));
		this.v = new DataView(b.buffer);
	}
	put(t, x) {
		this.room(8);
		const v = this.v, n = this.n;
		if (t === 'f64') v.setFloat64(n, x, true);
		else if (t === 'f32') v.setFloat32(n, x, true);
		else if (t === 'q') v.setInt16(n, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true);
		else if (t === 'u8') v.setUint8(n, x);
		else if (t === 'i8') v.setInt8(n, x);
		else if (t === 'u16') v.setUint16(n, x, true);
		else if (t === 'u32') v.setUint32(n, x, true);
		else if (t in AXIS) v.setUint16(n, toP(x, this.box, AXIS[t]), true);
		else v.setInt32(n, x, true);
		this.n += SIZE[t];
	}
	all(types, values) { for (let i = 0; i < types.length; i++) this.put(types[i], values[i]); }
	text(s) { // (up to 255 bytes of it)
		const b = new TextEncoder().encode(s).slice(0, 255);
		this.put('u8', b.length);
		this.room(b.length);
		new Uint8Array(this.v.buffer).set(b, this.n);
		this.n += b.length;
	}
	bytes() { return new Uint8Array(this.v.buffer, 0, this.n); }
}

class Reader {
	constructor(buf, box = null) { // (buf: an ArrayBuffer, or bytes in one)
		this.v = ArrayBuffer.isView(buf) ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf);
		this.n = 0;
		this.box = box;
	}
	get(t) {
		const v = this.v, n = this.n;
		this.n += SIZE[t];
		if (t in AXIS) return this.box.min[AXIS[t]] + v.getUint16(n, true) * this.box.step[AXIS[t]];
		return t === 'f64' ? v.getFloat64(n, true) : t === 'f32' ? v.getFloat32(n, true) : t === 'q' ? v.getInt16(n, true) / 32767
			: t === 'u8' ? v.getUint8(n) : t === 'i8' ? v.getInt8(n) : t === 'u16' ? v.getUint16(n, true) : t === 'u32' ? v.getUint32(n, true) : v.getInt32(n, true);
	}
	all(types) { return types.map(t => this.get(t)); }
	text() {
		const len = this.get('u8'), s = new TextDecoder().decode(new Uint8Array(this.v.buffer, this.v.byteOffset + this.n, len));
		this.n += len;
		return s;
	}
}

// ---------------------------------------------------------------- snapshots

// The page's own ship (packYou), in groups, each sent only when it changes:
// where it is and how it's moving, exactly (placeOwn); its orientation,
// sent and taken only with a new ship (ORIENTATION: its life says it
// changed); the rest of it, and its guns (Arsenal: which are selected, the
// fusion charge, the robot locked on to: placeYou). Each number: [its type,
// get(ship, guns, life), set(ship, guns, number, robot(id), ship(id))].
const own = (t, k) => [t, s => s[k], (s, a, x) => { s[k] = x; }];
const gun = (t, k) => [t, (s, a) => a[k], (s, a, x) => { a[k] = x; }];
const parts = (t, k, axes) => [...axes].map(c => [t, s => s[k][c], (s, a, x) => { s[k][c] = x; }]);
const bits = (list, has) => list.reduce((b, k, i) => b | (has(k) ? 1 << i : 0), 0);
const SHIP_FLAGS = ['alive', 'charging', 'exited', 'quad', 'secretExit'];
// A lock's id: a robot's, or a ship's past SHIP_LOCK (anarchy).
const SHIP_LOCK = 2 ** 31;
const lockId = t => !t ? 0 : t.isShip ? SHIP_LOCK + t.id : t.id;
const LIFE = ['u8', (s, a, life) => life, () => {}];
const GROUPS = [
	[...parts('f64', 'position', 'xyz'), ...parts('f64', 'velocity', 'xyz')],
	[own('f64', 'flown'), own('f64', 'energy')],
	[own('i32', 'segment')],
	[...parts('q', 'quaternion', 'xyzw'), LIFE],
	[...['shields', 'invuln', 'invulnerable', 'cloak', 'hurtTimer'].map(k => own('f32', k)), gun('f32', 'charge')],
	[
		['u8', s => bits(SHIP_FLAGS, k => s[k]), (s, a, x) => SHIP_FLAGS.forEach((k, i) => { s[k] = !!(x & 1 << i); })],
		['u8', s => bits(s.primaries, on => on), (s, a, x) => { s.primaries = PRIMARIES.map((_, i) => !!(x & 1 << i)); }],
		own('u8', 'laserLevel'), own('u16', 'vulcanAmmo'),
		...SECONDARIES.map((_, i) => ['u8', s => s.secondary[i], (s, a, x) => { if (s.setSecondary) s.setSecondary(i, x); else s.secondary[i] = x; }]),
		own('u8', 'hostages'), own('u32', 'score'),
		['u8', s => bits(KEYS, k => s.keys.has(k.name)), (s, a, x) => { s.keys = new Set(KEYS.filter((_, i) => x & 1 << i).map(k => k.name)); }],
		gun('u8', 'primary'), gun('u8', 'secondary'),
		['u32', (s, a) => lockId(a.lockTarget), (s, a, x, robot, ship) => { a.lockTarget = !x ? null : x >= SHIP_LOCK ? ship(x - SHIP_LOCK) : robot(x); }],
		own('u16', 'kills'), own('u16', 'deaths'), // (this level's)
	],
];
const ORIENTATION = 3, YOU = GROUPS.flat(), YOU_TYPES = YOU.map(f => f[0]);
// Each group's numbers, [from, to) in YOU, and the orientation's life.
const YOU_GROUPS = GROUPS.map((g, i) => [YOU.indexOf(g[0]), YOU.indexOf(g[0]) + g.length, ...(i === ORIENTATION ? [YOU.indexOf(LIFE)] : [])]);

export const packYou = (s, a, life) => YOU.map(([, get]) => get(s, a, life));

// Ship `s` (and `a`, its guns' state: { primary, secondary, charge,
// lockTarget }) as `you` has it, but for what placeOwn places and its
// orientation; `robot(id)` and `ship(id)`: the robot or ship locked on to.
// Returns its life.
export function placeYou(s, a, you, robot, ship) {
	for (let i = YOU_GROUPS[ORIENTATION][1]; i < YOU.length; i++) YOU[i][2](s, a, you[i], robot, ship);
	return you[YOU_GROUPS[ORIENTATION][2]];
}
// Its position, velocity, flown, energy and segment; `fresh` (a new ship):
// its orientation too, made a unit one as the server reads it (readCommand).
export function placeOwn(s, you, fresh = false) {
	for (let i = 0; i < YOU_GROUPS[fresh ? ORIENTATION : ORIENTATION - 1][1]; i++) YOU[i][2](s, null, you[i]);
	if (fresh) s.quaternion.normalize();
}

// What a snapshot carries of the room, kind by kind: [name, the numbers
// sent once, as it first appears (static), the numbers sent whenever they
// change (dynamic), how many of those (from the first) count as a change
// (all, if not given)]. Each thing has an id; those gone since are listed.
//   ships    the other ships: position, orientation, flags (1 shown: flying,
//            or destroyed but not yet blown up; 2 cloaked (and not yet fading: CLOAK_RAMP), 4 thrusting, 8 afterburning;
//            bits 4-6: its pilot's player number, 0-7, which colours it; 128 lit by a hit)
//   robots   static: robot id, 1 if the reactor. Position, orientation,
//            flags (1 lit by a hit, 2 a boss dying), how far cloaked (0-255)
//   shots    static: weapon id, flags (1 a robot's, 2 a blob), the ship that
//            fired it (its id, in 16 bits: server/rooms.js endRoom; 0 none).
//            Velocity, and the position at server tick t (from which it
//            flies straight on): sent again only when the velocity changes
//   pickups  static: powerup id (65535: a hostage), radius (0: its clip's),
//            the way up it stands (0,0,0: a plain sprite). Position (sent
//            again as it flies: those a destroyed ship spews)
//   doors    Doors.netState
//   walls    the walls shot out (their index in level.walls)
//   matcens  1 if on
//   room     the countdown, flags (1 counting, 2 the mine blown, 4 the
//            sector over: out through the exit; 8 the sector over: blown;
//            16 the reactor destroyed by the host: Room.endLevel),
//            the level's time (whole seconds)
export const KINDS = [
	['ships', [], ['px', 'py', 'pz', 'q', 'q', 'q', 'q', 'u8']],
	['robots', ['u16', 'u8'], ['px', 'py', 'pz', 'q', 'q', 'q', 'q', 'u8', 'u8']],
	['shots', ['u16', 'u8', 'u16'], ['f32', 'f32', 'f32', 'px', 'py', 'pz', 'u32'], 3],
	['pickups', ['u16', 'f32', 'q', 'q', 'q'], ['px', 'py', 'pz']],
	['doors', [], ['u8', 'u8', 'u8']],
	['walls', [], []],
	['matcens', [], ['u8']],
	['room', [], ['f32', 'u8', 'u16']],
];
export const HOSTAGE = 65535;
// A snapshot every SNAPSHOT_EVERY ticks (30 a second); robots further than
// FAR from a page's ship are sent it only every FAR_EVERY snapshots (the
// page draws them that much later: net/mirror.js).
export const SNAPSHOT_EVERY = 2, FAR = 250, FAR_EVERY = 8;
const ENDED = { exit: 4, blown: 8 };

// The room's state as KINDS has it (on the server, once a snapshot):
// { kind: { list: [{ id, s, d }], ids: Set } }, numbers as they'll read back.
export function packRoom(room) {
	const out = { box: boxOf(room) }, { tick } = room, box = out.box;
	const add = (kind, id, s, d) => {
		const [, st, dt] = KINDS.find(k => k[0] === kind);
		(out[kind] ??= { list: [], ids: new Set() }).list.push({ id, s: s.map((x, i) => as(st[i], x, box)), d: d.map((x, i) => as(dt[i], x, box)) });
		out[kind].ids.add(id);
	};
	for (const [name] of KINDS) out[name] = { list: [], ids: new Set() };
	for (const p of room.pilots.values()) {
		const s = p.ship;
		if (!s.exited) add('ships', p.id, [], [...s.position.toArray(), ...s.quaternion.toArray(), (s.alive || !s.blown ? 1 : 0) | (s.cloak > CLOAK_RAMP ? 2 : 0) | (s.thrusting ? 4 : 0) | (s.boosting ? 8 : 0) | (p.start & 7) << 4 | (s.hurtTimer > 0 ? 128 : 0)]);
	}
	for (const e of room.enemies.list) add('robots', e.id, [e.robotId ?? 0, e.reactor ? 1 : 0],
		[...e.position.toArray(), ...e.mesh.quaternion.toArray(), (e.flash > 0 ? 1 : 0) | (e.dying ? 2 : 0), Math.round(e.cloak * 255)]);
	for (const p of room.projectiles.list) add('shots', p.id, [p.weapon ?? 0, (p.owner === 'enemy' ? 1 : 0) | (p.blob ? 2 : 0), p.ship?.id ?? 0],
		[...p.vel.toArray(), ...p.pos.toArray(), tick]);
	for (const p of room.pickups.list) add('pickups', p.id, [p.powerup === 'hostage' ? HOSTAGE : p.powerup, p.size ?? 0,
		...(p.up ? p.up.toArray() : [0, 0, 0])], p.object.position.toArray());
	room.doors.list.forEach((d, i) => add('doors', i, [], room.doors.netState(d)));
	room.level.walls.forEach((w, i) => { if (w.destroyed) add('walls', i, [], []); });
	room.matcens.list.forEach((m, i) => add('matcens', i, [], [m.on ? 1 : 0]));
	add('room', 0, [], [room.countdown, (room.counting ? 1 : 0) | (room.mineBlown ? 2 : 0) | (ENDED[room.ended] ?? 0) | (room.byHost ? 16 : 0), Math.min(65535, Math.floor(room.levelTime))]);
	return out;
}
export const roomFlags = f => ({ counting: !!(f & 1), mineBlown: !!(f & 2), ended: f & 4 ? 'exit' : f & 8 ? 'blown' : null, byHost: !!(f & 16) });

// A snapshot for one page: of `you` (packYou) and `packed` (packRoom) what
// differs from `sent` (what this page has been sent: { you, kind: Map(id ->
// dynamic numbers), strings: Map(text -> its number) }, kept up to date
// here; {} for a page that has nothing yet); `hold(kind, r)`: true to leave
// a change of r for a later snapshot. `events`: what the page is to play.
export function writeSnapshot(tick, ack, you, packed, sent, events, hold = () => false) {
	const w = new Writer(packed.box);
	w.put('u32', tick);
	w.put('u32', ack);
	const was = sent.you;
	let mask = 0;
	YOU_GROUPS.forEach(([from, to, key], g) => {
		const changed = !was || (key !== undefined ? was[key] !== you[key] : !same(was.slice(from), you.slice(from), to - from));
		if (changed) mask |= 1 << g;
	});
	w.put('u8', mask);
	YOU_GROUPS.forEach(([from, to], g) => { if (mask & 1 << g) w.all(YOU_TYPES.slice(from, to), you.slice(from, to)); });
	sent.you = was ? you.map((x, i) => mask & 1 << YOU_GROUPS.findIndex(([f, t]) => i >= f && i < t) ? x : was[i]) : you;
	for (const [name, st, dt, cmp = dt.length] of KINDS) {
		const had = sent[name] ??= new Map(), now = packed[name];
		let at = w.n, n = 0;
		w.put('u16', 0);
		for (const r of now.list) {
			const old = had.get(r.id);
			if (old && (same(old, r.d, cmp) || hold(name, r))) continue;
			w.put('u32', r.id);
			w.put('u8', old ? 0 : 1);
			if (!old) w.all(st, r.s);
			w.all(dt, r.d);
			had.set(r.id, r.d);
			n++;
		}
		w.v.setUint16(at, n, true);
		at = w.n; n = 0;
		w.put('u16', 0);
		for (const id of had.keys()) if (!now.ids.has(id)) { w.put('u32', id); had.delete(id); n++; }
		w.v.setUint16(at, n, true);
	}
	writeEvents(w, events, sent.strings ??= new Map());
	return w.bytes();
}
const same = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };

// What a page has of the snapshots it has read (readSnapshot), for the
// level whose bounds are `box` (levelBox).
export const newState = box => ({ box, you: YOU.map(() => 0), strings: [] });

// A snapshot read, with `state` (newState), which it brings up to date:
// { tick, ack, you, kinds: { kind: { put: [{ id, s (new ones), d }],
// gone: [id] } }, events }.
export function readSnapshot(buf, state) {
	const r = new Reader(buf, state.box);
	const tick = r.get('u32'), ack = r.get('u32'), mask = r.get('u8'), kinds = {};
	YOU_GROUPS.forEach(([from, to], g) => { if (mask & 1 << g) for (let i = from; i < to; i++) state.you[i] = r.get(YOU_TYPES[i]); });
	const you = [...state.you];
	for (const [name, st, dt] of KINDS) {
		const put = [], gone = [];
		for (let n = r.get('u16'); n > 0; n--) {
			const id = r.get('u32'), fresh = r.get('u8');
			put.push({ id, s: fresh ? r.all(st) : null, d: r.all(dt) });
		}
		for (let n = r.get('u16'); n > 0; n--) gone.push(r.get('u32'));
		kinds[name] = { put, gone };
	}
	const events = readEvents(r, state.strings);
	return { tick, ack, you, kinds, events };
}

// ---------------------------------------------------------------- events
// What the room's systems drew and played ([target, method, ...args]), as
// sent: how many; then each: which (EVENTS), how many arguments, and each
// argument, a tag (ARG) then its value. Vectors ([x, y, z]: sendArg) go as a
// direction (one at most 1 long), a position in the level, or else in full.
// Texts (sound files, messages) go in full the first time, then by number.
const EVENTS = ['sfx.play', 'sfx.playFile', 'sfx.playId', 'fx.playClip', 'fx.flash', 'fx.sparks', 'hud.message', 'hud.flash'];
const ARG = { null: 0, true: 1, false: 2, u8: 3, u16: 4, i32: 5, f32: 6, dir: 7, pos: 8, vec: 9, known: 10, text: 11 };
const MAX_STRINGS = 60000;
function writeEvents(w, events, strings) {
	const known = events.filter(e => EVENTS.includes(`${e[0]}.${e[1]}`) || void console.warn(`no event ${e[0]}.${e[1]}`));
	w.put('u16', known.length);
	for (const [target, method, ...args] of known) {
		w.put('u8', EVENTS.indexOf(`${target}.${method}`));
		w.put('u8', args.length);
		for (const a of args) writeArg(w, a, strings);
	}
}
function writeArg(w, a, strings) {
	const tag = t => w.put('u8', ARG[t]), box = w.box;
	if (a === null || a === undefined) tag('null');
	else if (a === true || a === false) tag(String(a));
	else if (typeof a === 'number') {
		const t = !Number.isInteger(a) ? 'f32' : a >= 0 && a < 256 ? 'u8' : a >= 0 && a < 65536 ? 'u16' : a >= -(2 ** 31) && a < 2 ** 31 ? 'i32' : 'f32';
		tag(t);
		w.put(t, a);
	} else if (Array.isArray(a)) {
		const inBox = a.every((x, k) => x >= box.min[k] && x <= box.min[k] + 65535 * box.step[k]);
		const t = Math.hypot(...a) <= 1.0001 ? 'dir' : inBox ? 'pos' : 'vec';
		tag(t);
		w.all(t === 'dir' ? ['q', 'q', 'q'] : t === 'pos' ? ['px', 'py', 'pz'] : ['f32', 'f32', 'f32'], a);
	} else {
		const s = String(a);
		if (strings.has(s)) { tag('known'); w.put('u16', strings.get(s)); return; }
		tag('text');
		w.text(s);
		if (strings.size < MAX_STRINGS) strings.set(s, strings.size);
	}
}
function readEvents(r, strings) {
	const out = [];
	for (let n = r.get('u16'); n > 0; n--) {
		const [target, method] = EVENTS[r.get('u8')].split('.'), e = [target, method];
		for (let k = r.get('u8'); k > 0; k--) e.push(readArg(r, strings));
		out.push(e);
	}
	return out;
}
function readArg(r, strings) {
	const tag = r.get('u8');
	switch (tag) {
		case ARG.null: return null;
		case ARG.true: return true;
		case ARG.false: return false;
		case ARG.u8: return r.get('u8');
		case ARG.u16: return r.get('u16');
		case ARG.i32: return r.get('i32');
		case ARG.f32: return r.get('f32');
		case ARG.dir: return r.all(['q', 'q', 'q']);
		case ARG.pos: return r.all(['px', 'py', 'pz']);
		case ARG.vec: return r.all(['f32', 'f32', 'f32']);
		case ARG.known: return strings[r.get('u16')];
		default: { // (ARG.text)
			const s = r.text();
			if (strings.length < MAX_STRINGS) strings.push(s);
			return s;
		}
	}
}

// An event's arguments as sent (vectors as [x, y, z]), and as played (back
// to vectors; undefined for null, so defaults apply).
export const sendArg = a => a?.isVector3 ? [a.x, a.y, a.z] : a;
export const playArg = a => Array.isArray(a) ? new THREE.Vector3(a[0], a[1], a[2]) : a ?? undefined;
