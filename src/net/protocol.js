// Messages between a page (net/online.js) and the server (server/main.js).
//
// The page sends JSON text:
//   { list: true }         the lobby: the games on the server
//   { join: { game } }     a ship in that game, or { join: { rules, new, level } }:
//                          quick match into a game of those rules (room.js
//                          RULES) with room for it, or a new one if `new`
//                          (a new one starts on `level`, if given)
//   { ready: level }       it has the room's level loaded: send it the room
//   { c: [command, ...] }  its commands (packCommand), 60 a second
// The server sends JSON text:
//   { games: [{ id, rules, level, depth, ships, max, over }] }  the lobby
//   { welcome: { id, game, rules, level, depth } }  the ship's id, its game,
//                          and the level the room is on
//   { level, depth }       the room has gone on to another level (null: there
//                          are no more); snapshots stop until the page is ready
//   { full: true } or { error }  no ship (then it closes)
// and binary snapshots (writeSnapshot), 30 a second: the server tick, the
// page's last command its ship has flown (ack), the ship as the server has it
// (you: in full, so the page flies on from exactly there), then what has
// changed in the room since the page's last snapshot, kind by kind (KINDS),
// and the events since: what the room's systems drew and played (room.js env).
import * as THREE from 'three';
import { PRIMARIES, SECONDARIES } from '../weapons.js';

// A command: [seq, view, qx, qy, qz, qw, tx, ty, tz, buttons, select]. seq
// counts the page's commands from 1; view is the server tick it was drawing
// the room at (for lag compensation: room.js). buttons: BUTTONS' bits, and
// the flare (1 by key, 2 by the middle button) above them; select: a weapon
// key pressed (PRIMARIES then SECONDARIES), -1 none. noclip and loadout are
// for debugging (main.js: N and L with ?debug); waiting: the page is on the
// title screen (room.js: until it launches, its ship is safe); respawn:
// its ship destroyed, its pilot wants another (room.js RESPAWN).
export const BUTTONS = ['boost', 'fire', 'firePress', 'missile', 'missilePress', 'bomb', 'noclip', 'loadout', 'waiting', 'respawn'];
const WEAPONS = PRIMARIES.length + SECONDARIES.length;
export const packCommand = c => [c.seq, c.view, ...c.q, ...c.thrust,
	BUTTONS.reduce((b, k, i) => b | (c[k] ? 1 << i : 0), 0) | c.flare << BUTTONS.length, c.select];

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

// ---------------------------------------------------------------- snapshots
// Numbers are written as one of these: f64, f32, q (-1 to 1, in 16 bits:
// quaternions, directions), u8, u16, u32, i32.
const SIZE = { f64: 8, f32: 4, q: 2, u8: 1, u16: 2, u32: 4, i32: 4 };
// A number as it will read back (so the server sends only what changed as read).
const as = (t, x) => t === 'f32' ? Math.fround(x) : t === 'q' ? Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767 : x;

class Writer {
	constructor() { this.v = new DataView(new ArrayBuffer(1 << 12)); this.n = 0; }
	put(t, x) {
		if (this.n + 8 > this.v.byteLength) {
			const b = new Uint8Array(this.v.byteLength * 2);
			b.set(new Uint8Array(this.v.buffer, 0, this.n));
			this.v = new DataView(b.buffer);
		}
		const v = this.v, n = this.n;
		if (t === 'f64') v.setFloat64(n, x, true);
		else if (t === 'f32') v.setFloat32(n, x, true);
		else if (t === 'q') v.setInt16(n, Math.round(x * 32767), true);
		else if (t === 'u8') v.setUint8(n, x);
		else if (t === 'u16') v.setUint16(n, x, true);
		else if (t === 'u32') v.setUint32(n, x, true);
		else v.setInt32(n, x, true);
		this.n += SIZE[t];
	}
	all(types, values) { for (let i = 0; i < types.length; i++) this.put(types[i], values[i]); }
	bytes() { return new Uint8Array(this.v.buffer, 0, this.n); }
}

class Reader {
	constructor(buf) { this.v = new DataView(buf); this.n = 0; }
	get(t) {
		const v = this.v, n = this.n;
		this.n += SIZE[t];
		return t === 'f64' ? v.getFloat64(n, true) : t === 'f32' ? v.getFloat32(n, true) : t === 'q' ? v.getInt16(n, true) / 32767
			: t === 'u8' ? v.getUint8(n) : t === 'u16' ? v.getUint16(n, true) : t === 'u32' ? v.getUint32(n, true) : v.getInt32(n, true);
	}
	all(types) { return types.map(t => this.get(t)); }
}

// The page's own ship (packYou): where it is and how it's moving, exactly;
// its orientation (taken only when it's a new ship: life); the rest of it;
// and its guns (Arsenal: which are selected, the fusion charge, the robot
// locked on to).
const YOU = [
	'f64', 'f64', 'f64', 'f64', 'f64', 'f64', 'f64', 'f64', 'i32', // position, velocity, flown, energy, segment
	'q', 'q', 'q', 'q', 'u8',                                    // quaternion, life
	'f32', 'f32', 'f32', 'f32', 'f32', 'f32',                    // shields, invuln, invulnerable, cloak, hurtTimer, charge
	'u8', 'u8', 'u8', 'u16', ...SECONDARIES.map(() => 'u8'),     // flags, primaries, laserLevel, vulcanAmmo, secondary counts
	'u8', 'u32', 'u8', 'u8', 'u8', 'u32',                        // hostages, score, keys, primary, secondary, lockTarget
];
const SHIP_FLAGS = ['alive', 'charging', 'exited', 'quad'], KEY_NAMES = ['blue', 'red', 'gold'];
const bits = (names, has) => names.reduce((b, k, i) => b | (has(k) ? 1 << i : 0), 0);

export function packYou(s, a, life) {
	return [...s.position.toArray(), ...s.velocity.toArray(), s.flown, s.energy, s.segment, ...s.quaternion.toArray(), life,
		s.shields, s.invuln, s.invulnerable, s.cloak, s.hurtTimer, a.charge,
		bits(SHIP_FLAGS, k => s[k]), s.primaries.reduce((b, on, i) => b | (on ? 1 << i : 0), 0), s.laserLevel, s.vulcanAmmo, ...s.secondary,
		s.hostages, s.score, bits(KEY_NAMES, k => s.keys.has(k)), a.primary, a.secondary, a.lockTarget?.id ?? 0];
}

// Ship `s` (and `a`, its guns' state: { primary, secondary, charge,
// lockTarget }) as `you` has it, but for its position, velocity, segment,
// flown and energy (placeOwn) and its orientation; `robot(id)`: the robot
// locked on to. Returns its life.
export function placeYou(s, a, you, robot) {
	let i = 14;
	[s.shields, s.invuln, s.invulnerable, s.cloak, s.hurtTimer, a.charge] = you.slice(i, i += 6);
	const flags = you[i++];
	SHIP_FLAGS.forEach((k, j) => { s[k] = !!(flags & 1 << j); });
	const primaries = you[i++];
	s.primaries = PRIMARIES.map((_, j) => !!(primaries & 1 << j));
	[s.laserLevel, s.vulcanAmmo] = you.slice(i, i += 2);
	s.secondary = you.slice(i, i += SECONDARIES.length);
	[s.hostages, s.score] = you.slice(i, i += 2);
	const keys = you[i++];
	s.keys = new Set(KEY_NAMES.filter((_, j) => keys & 1 << j));
	[a.primary, a.secondary] = you.slice(i, i += 2);
	a.lockTarget = you[i] ? robot(you[i]) : null;
	return you[13];
}
export function placeOwn(s, you) {
	s.position.fromArray(you);
	s.velocity.fromArray(you, 3);
	[s.flown, s.energy, s.segment] = you.slice(6, 9);
}

// What a snapshot carries of the room, kind by kind: [name, the numbers
// sent once, as it first appears (static), the numbers sent whenever they
// change (dynamic), how many of those (from the first) count as a change
// (all, if not given)]. Each thing has an id; those gone since are listed.
//   ships    the other ships: position, orientation, flags (1 shown: flying,
//            or destroyed but not yet blown up; 2 cloaked, 4 thrusting, 8 afterburning)
//   robots   static: robot id, 1 if the reactor. Position, orientation,
//            flags (1 lit by a hit, 2 a boss dying), how far cloaked (0-255)
//   shots    static: weapon id, flags (1 a robot's, 2 a blob), the ship that
//            fired it (its id; 0 none). Velocity, and
//            the position at server tick t (from which it flies straight on):
//            sent again only when the velocity changes
//   pickups  static: powerup id (65535: a hostage), radius (0: its clip's),
//            the way up it stands (0,0,0: a plain sprite). Position (sent
//            again as it flies: those a destroyed ship spews)
//   doors    Doors.netState
//   walls    the walls shot out (their index in level.walls)
//   matcens  1 if on
//   room     the countdown, flags (1 counting, 2 the mine blown, 4 the
//            sector over: out through the exit; 8 the sector over: blown)
export const KINDS = [
	['ships', [], ['f32', 'f32', 'f32', 'q', 'q', 'q', 'q', 'u8']],
	['robots', ['u16', 'u8'], ['f32', 'f32', 'f32', 'q', 'q', 'q', 'q', 'u8', 'u8']],
	['shots', ['u16', 'u8', 'u16'], ['f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'u32'], 3],
	['pickups', ['u16', 'f32', 'q', 'q', 'q'], ['f32', 'f32', 'f32']],
	['doors', [], ['u8', 'u8', 'u8']],
	['walls', [], []],
	['matcens', [], ['u8']],
	['room', [], ['f32', 'u8']],
];
export const HOSTAGE = 65535;
const ENDED = { exit: 4, blown: 8 };

// The room's state as KINDS has it (on the server, once a snapshot):
// { kind: { list: [{ id, s, d }], ids: Set } }, numbers as they'll read back.
export function packRoom(room) {
	const out = {}, { tick } = room;
	const add = (kind, id, s, d) => {
		const [, st, dt] = KINDS.find(k => k[0] === kind);
		(out[kind] ??= { list: [], ids: new Set() }).list.push({ id, s: s.map((x, i) => as(st[i], x)), d: d.map((x, i) => as(dt[i], x)) });
		out[kind].ids.add(id);
	};
	for (const [name] of KINDS) out[name] = { list: [], ids: new Set() };
	for (const p of room.pilots.values()) {
		const s = p.ship;
		if (!s.exited) add('ships', p.id, [], [...s.position.toArray(), ...s.quaternion.toArray(), (s.alive || !s.blown ? 1 : 0) | (s.cloaked ? 2 : 0) | (s.thrusting ? 4 : 0) | (s.boosting ? 8 : 0)]);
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
	add('room', 0, [], [room.countdown, (room.counting ? 1 : 0) | (room.mineBlown ? 2 : 0) | (ENDED[room.ended] ?? 0)]);
	return out;
}
export const roomFlags = f => ({ counting: !!(f & 1), mineBlown: !!(f & 2), ended: f & 4 ? 'exit' : f & 8 ? 'blown' : null });

// A snapshot for one page: `you` (packYou), and of `packed` (packRoom) what
// differs from `sent` (what this page has been sent: { kind: Map(id ->
// dynamic numbers) }, kept up to date here); `hold(kind, r)`: true to leave
// a change of r for a later snapshot. `events`: what the page is to play.
export function writeSnapshot(tick, ack, you, packed, sent, events, hold = () => false) {
	const w = new Writer();
	w.put('u32', tick);
	w.put('u32', ack);
	w.all(YOU, you);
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
	const text = new TextEncoder().encode(JSON.stringify(events));
	const out = new Uint8Array(w.n + text.length);
	out.set(w.bytes());
	out.set(text, w.n);
	return out;
}
const same = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };

// A snapshot read: { tick, ack, you, kinds: { kind: { put: [{ id, s (new
// ones), d }], gone: [id] } }, events }.
export function readSnapshot(buf) {
	const r = new Reader(buf);
	const tick = r.get('u32'), ack = r.get('u32'), you = r.all(YOU), kinds = {};
	for (const [name, st, dt] of KINDS) {
		const put = [], gone = [];
		for (let n = r.get('u16'); n > 0; n--) {
			const id = r.get('u32'), fresh = r.get('u8');
			put.push({ id, s: fresh ? r.all(st) : null, d: r.all(dt) });
		}
		for (let n = r.get('u16'); n > 0; n--) gone.push(r.get('u32'));
		kinds[name] = { put, gone };
	}
	const events = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, r.n)));
	return { tick, ack, you, kinds, events };
}

// An event's arguments as sent (vectors as [x, y, z], to a hundredth), and as
// played (back to vectors; undefined for null, so defaults apply).
export const sendArg = a => a?.isVector3 ? [round(a.x), round(a.y), round(a.z)] : a;
export const playArg = a => Array.isArray(a) ? new THREE.Vector3(a[0], a[1], a[2]) : a ?? undefined;
const round = x => Math.round(x * 100) / 100;
