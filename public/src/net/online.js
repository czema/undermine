// Playing online (main.js, #online): the page's side. Each step's command
// is flown here at once and sent to the server (command, flush). Snapshots
// come back 30 a second: the room's goes into the page's room as it comes
// (net/mirror.js); for the ship, at the start of the next frame (receive),
// it's put back where the server has it and the commands the server hadn't
// flown yet are flown again on top, so it stays where the page had it unless
// the server disagreed; then the difference eases out (correction). Its
// guns fire here at once too (fire: the flash, the sound, the shots, the
// energy and ammo they take, the recoil), and again on the server, whose
// shots take the place of these as they come (net/mirror.js). Its shields,
// weapons and the rest are the server's, less what the commands it hasn't
// flown yet have used.
//
// ?lag=150&jitter=20: as if the server were further away: each message
// waits half of `lag` ms, plus up to `jitter` more at random, each way.
import * as THREE from 'three';
import { TICK } from '../room.js';
import { packCommand, packCommands, commandAsRead, readSnapshot, newState, boxOf, placeOwn, placeYou } from './protocol.js';
import { Mirror } from './mirror.js';
import { Arsenal } from '../weapons.js';

const INTERP = 6;     // ticks the room is drawn behind the newest snapshot (100 ms)
const EASE = 0.1;     // seconds a correction takes to ease out (about)
const SNAP_OVER = 10; // a correction this far (units) isn't eased: the ship jumps
const KEEP = 120;     // commands kept to fly again, at most (2 s)
const _was = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();
const ticksNow = () => performance.now() / 1000 / TICK;

export class Online {
	constructor(url, { lag = 0, jitter = 0 } = {}) {
		Object.assign(this, { url, lag, jitter });
		this.id = undefined;  // the ship's, once joined
		this.level = null;    // the room's level, and its sector (depth)
		this.depth = 1;
		this.seq = 0;
		this.pending = [];    // commands the server hadn't flown at the last snapshot
		this.outbox = [];
		this.latest = null;   // the newest snapshot, for the ship (receive)
		this.mirror = null;   // (attach)
		this.offset = null;   // the server's tick less ours as snapshots arrive, smoothed
		this.view = 0;        // the server tick the room is drawn at
		this.life = -1;       // the ship's (protocol.js placeYou): another is a new ship
		this.correction = new THREE.Vector3(); // added to where the ship is drawn, easing out
		this.arsenal = null;  // the ship's guns, fired here (attach)
		this.server = { primary: 0, secondary: 0, charge: -1, lockTarget: null }; // and as the server has them
		this.lead = 0;        // ticks the ship is ahead of the server's newest snapshot (the commands it hasn't flown), smoothed
		this.stats = { sent: 0, received: 0, corrections: 0, since: performance.now() };
		this._wait = {};      // the lobby's answers awaited on this connection: list, join ({ resolve, reject })
		this.onRoom = null;   // (room): the game's waiting room (server/main.js tellRoom)
		this.onLevel = null;  // (level, depth): a level to load (null: no more); rules and player (its number) with it
		this.onGo = null;     // (seconds): the level runs in that many
		this.onSay = null;    // (text): a line for the feed (chat, and what happened)
		this.onKilledBy = null; // (text): what destroyed the ship
		this.onClose = null;  // the connection dropped
	}

	// The page's room to fill in, and what events play on ({ fx, sfx, hud }).
	attach(room, play) {
		this.mirror = new Mirror(room, play);
		this.arsenal = new Arsenal(null, play.fx, play.sfx);
		this.arsenal.onMessage = text => play.hud.message(text, 1.5);
	}

	// The lobby: resolves to the server's games (protocol.js).
	list() { return this._ask('list', { list: true }); }

	// Into a game ({ game } or { new: true, rules }: protocol.js): resolves to
	// { id: the ship's, game }. If it's refused, the connection closes, and
	// the next ask opens another.
	join(what = {}) { return this._ask('join', { join: what }); }

	// A message for the server (the host's: server/main.js hosting).
	send(m) { this._post(JSON.stringify(m)); }

	_ask(kind, m) {
		if (!this.ws) this._open();
		this._post(JSON.stringify(m));
		return new Promise((resolve, reject) => { this._wait[kind] = { resolve, reject }; });
	}

	_open() {
		const ws = this.ws = new WebSocket(this.url), wait = this._wait = {};
		ws.binaryType = 'arraybuffer';
		this._send = delayed(this.lag, this.jitter, text => {
			if (ws.readyState !== WebSocket.OPEN) return;
			ws.send(text);
			this.stats.sent += text.length;
		});
		const opened = new Promise(resolve => { ws.onopen = resolve; });
		this._post = text => opened.then(() => this._send(text));
		ws.onmessage = delayed(this.lag, this.jitter, e => {
			if (typeof e.data !== 'string') { this._snapshot(e.data); return; }
			this.stats.received += e.data.length;
			const m = JSON.parse(e.data);
			if (m.games) wait.list?.resolve(m.games);
			else if (m.joined) { Object.assign(this, m.joined); wait.join?.resolve(m.joined); }
			else if (m.room) this.onRoom?.(m.room);
			else if (m.go !== undefined) this.onGo?.(m.go);
			else if (m.say !== undefined) this.onSay?.(m.say);
			else if (m.killedBy !== undefined) this.onKilledBy?.(m.killedBy);
			else if (m.level !== undefined) { Object.assign(this, m, { firstState: null }); this.onLevel?.(m.level, m.depth); }
			else { // (refused: the server closes this one)
				if (this.ws === ws) this.ws = null;
				wait.join?.reject(new Error(m.full ? 'the game is full' : m.error));
			}
		});
		ws.onclose = () => {
			for (const w of Object.values(wait)) w.reject(new Error('no connection to the server'));
			if (this.id === undefined) { if (this.ws === ws) this.ws = null; return; } // (not in a game: the next ask connects again)
			if (this.closing) return;
			this.onClose?.();
			reloadWhenBack(this.url);
		};
	}

	close() { this.closing = true; this.ws?.close(); }

	// The room's level is loaded here: the server sends the room. Resolves
	// with its first snapshot.
	ready() {
		this.mirror.reset(this.id);
		const { room } = this.mirror, a = this.arsenal;
		a.projectiles = room.projectiles;
		a.setData(room.weapons.weapons, room.weapons.guns);
		a.reset();
		this.latest = null;
		this.life = -1;
		this.pending.length = 0;
		this.outbox = []; // (one left from the last level isn't for this ship)
		this.state = newState(boxOf(room)); // (the server starts this level's snapshots afresh)
		this._send(JSON.stringify({ ready: this.level }));
		return new Promise(resolve => { this.firstState = resolve; });
	}

	_snapshot(data) {
		this.stats.received += data.byteLength;
		const snap = readSnapshot(data, this.state);
		const sample = snap.tick - ticksNow();
		// (A late one counts for little: a bunch after a hiccup would hold the room back.)
		this.offset = this.offset === null ? sample : this.offset + (sample - this.offset) * (sample < this.offset ? 0.01 : 0.05);
		this.mirror.apply(snap);
		this.latest = snap;
		this.firstState?.(snap);
		this.firstState = null;
	}

	// A step's command (main.js readCommand), with `q`, the ship's
	// orientation as the page flies it: kept to fly again, and sent (flush).
	// Its orientation and thrust become as the server will read them, so the
	// page flies exactly what the server does.
	command(cmd, q) {
		cmd.seq = ++this.seq;
		cmd.view = Math.round(this.view);
		cmd.q = q.toArray();
		const packed = packCommand(cmd), read = commandAsRead(packed);
		Object.assign(cmd, { q: read.q, thrust: read.thrust });
		this.pending.push(cmd);
		if (this.pending.length > KEEP) this.pending.shift();
		this.outbox.push(packed);
	}

	// A step's command fired from `ship` (after its flight; `enemies`: the
	// room's, for homing locks). What it took (energy, ammo, missiles) and the
	// kick it gave the ship go with the command, to be taken again whenever
	// the command is flown again (receive); its shots are marked as the
	// page's own, fired at the ship's tick.
	fire(cmd, ship, enemies) {
		const list = this.mirror.room.projectiles.list, n = list.length;
		const had = [ship.energy, ship.vulcanAmmo, ...ship.secondary];
		_v.copy(ship.velocity); _s.copy(ship.spin);
		this.arsenal.update(TICK, cmd, ship, enemies);
		// (A lock on another ship, in anarchy, is the server's: the page has only their meshes.)
		if (!this.arsenal.lockTarget && this.server.lockTarget?.isMesh) this.arsenal.lockTarget = this.server.lockTarget;
		const used = [had[0] - ship.energy, had[1] - ship.vulcanAmmo, ...ship.secondary.map((c, i) => had[i + 2] - c)];
		if (used.some(u => u !== 0)) cmd.used = used;
		_v.subVectors(ship.velocity, _v); _s.subVectors(ship.spin, _s);
		if (_v.lengthSq() + _s.lengthSq() > 0) cmd.kick = [_v.clone(), _s.clone()];
		const at = ticksNow() + (this.offset ?? 0) + this.lead + this.mirror.skew;
		for (let i = n; i < list.length; i++) Object.assign(list[i], { id: -list[i].id, predicted: true, from: list[i].pos.clone(), t0: at }); // (ids apart from the server's)
	}

	// The commands waiting, sent two at a time (30 messages a second).
	flush() {
		if (this.outbox.length < 2) return;
		this._send(packCommands(this.outbox));
		this.outbox = [];
	}

	// At the start of a frame, from the newest snapshot: `ship` as the server
	// has it. A new ship (destroyed and back, or a new level) is put at its
	// start, facing its way. Otherwise, while it's `flying` (the page isn't
	// moving it: the exit), it goes back to where the server has it, and the
	// commands since are flown again on top. `shipWas` (where the camera comes
	// from: main.js placeCamera) moves with it, so the view doesn't jump: the
	// difference goes in `correction` and eases out instead.
	receive(ship, world, shipWas, flying) {
		const snap = this.latest;
		this.latest = null;
		if (!snap) return;
		while (this.pending.length && this.pending[0].seq <= snap.ack) this.pending.shift();
		this.lead += (this.pending.length - this.lead) * 0.1;
		const sv = this.server, a = this.arsenal;
		const life = placeYou(ship, sv, snap.you, id => this.mirror.robots.get(id) ?? null, id => this.mirror.meshes.get(id) ?? null);
		// The weapons selected are the server's, but for a switch it hasn't flown yet.
		if (!this.pending.some(c => c.select >= 0)) { a.primary = sv.primary; a.secondary = sv.secondary; }
		if (life !== this.life) {
			this.life = life;
			Object.assign(a, { cooldown: 0, missileCooldown: 0, flareCooldown: 0, charge: -1 });
			placeOwn(ship, snap.you);
			ship.quaternion.fromArray(snap.you, 9).normalize(); // (as the server reads it back: readCommand)
			ship.turnRate.set(0, 0, 0);
			ship.spin.set(0, 0, 0);
			shipWas.copy(ship.position);
			this.correction.set(0, 0, 0);
			this.pending.length = 0;
			return;
		}
		if (!flying) return;
		_was.copy(ship.position);
		_q.copy(ship.quaternion);
		placeOwn(ship, snap.you);
		for (const c of this.pending) {
			ship.update(TICK, c, world, null);
			if (c.kick) { ship.velocity.add(c.kick[0]); ship.spin.add(c.kick[1]); }
			if (c.used) {
				ship.energy -= c.used[0]; ship.vulcanAmmo -= c.used[1];
				ship.secondary.forEach((_, i) => { ship.secondary[i] -= c.used[i + 2]; });
			}
		}
		ship.quaternion.copy(_q); // (the pilot's, turned since)
		const off = _d.subVectors(ship.position, _was).length();
		if (off < 1e-9) return;
		this.stats.corrections++;
		if (off > SNAP_OVER) { shipWas.copy(ship.position); this.correction.set(0, 0, 0); return; }
		shipWas.add(_d);
		this.correction.sub(_d);
	}

	// Each frame: the tick the room is drawn at (INTERP behind the newest
	// snapshot, as they've been coming), the correction eased, and the room
	// drawn (the other ships as copies of `model`; shots at the ship's tick,
	// `lead` ahead; `time`: game time).
	frame(dt, model, time) {
		if (this.offset === null) return;
		const now = ticksNow() + this.offset;
		this.view = Math.max(this.view, now - INTERP);
		this.correction.multiplyScalar(Math.exp(-dt / EASE));
		this.mirror.frame(this.view, now, now + this.lead + this.mirror.skew, time, dt, model);
	}
}

// `fn`, each call made lag / 2 ms later plus up to `jitter` ms at random,
// still in order (one queue: timers due close together may fire out of order).
function delayed(lag, jitter, fn) {
	if (!(lag > 0 || jitter > 0)) return fn;
	const queue = [];
	const run = () => {
		while (queue.length && queue[0].at <= performance.now()) fn(queue.shift().arg);
		if (queue.length) setTimeout(run, Math.max(0, queue[0].at - performance.now()));
	};
	return arg => {
		const at = Math.max(queue.at(-1)?.at ?? 0, performance.now() + lag / 2 + Math.random() * jitter);
		queue.push({ at, arg });
		if (queue.length === 1) setTimeout(run, at - performance.now());
	};
}

// After the connection drops (the server restarts when its code changes):
// tries again every 2 s, and once it can, reloads the page, new code and all.
function reloadWhenBack(url) {
	const ws = new WebSocket(url);
	ws.onopen = () => { ws.close(); location.reload(); };
	ws.onerror = () => setTimeout(() => reloadWhenBack(url), 2000);
}
