// Playing online (main.js, ?online): the page's side. Each step's command
// is flown here at once and sent to the server (command, flush). Snapshots
// come back 30 a second (receive): the ship is put back where the server
// has it and the commands the server hadn't flown yet are flown again on
// top, so it stays where the page had it unless the server disagreed; then
// the difference eases out (correction). The other ships are drawn INTERP
// ticks behind the newest snapshot, between the two around then (frame).
//
// ?lag=150&jitter=20: as if the server were further away: each message
// waits half of `lag` ms, plus up to `jitter` more at random, each way.
import * as THREE from 'three';
import { TICK } from '../room.js';
import { packCommand, placeOwn } from './protocol.js';

const INTERP = 6;     // ticks the others are drawn behind the newest snapshot (100 ms)
const EASE = 0.1;     // seconds a correction takes to ease out (about)
const SNAP_OVER = 10; // a correction this far (units) isn't eased: the ship jumps
const KEEP = 120;     // commands kept to fly again, at most (2 s)
const TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI); // (a model's front is its +z)
const _was = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const ticksNow = () => performance.now() / 1000 / TICK;

export class Online {
	constructor(url, { lag = 0, jitter = 0 } = {}) {
		Object.assign(this, { url, lag, jitter });
		this.id = undefined;  // the ship's, once joined
		this.seq = 0;
		this.pending = [];    // commands the server hadn't flown at the last snapshot
		this.outbox = [];
		this.inbox = [];      // snapshots come, not yet taken (receive)
		this.snaps = [];      // { tick, ships: Map(id -> packOther) }, oldest first
		this.offset = null;   // the server's tick less ours as snapshots arrive, smoothed
		this.view = 0;        // the server tick the others are drawn at
		this.correction = new THREE.Vector3(); // added to where the ship is drawn, easing out
		this.meshes = new Map(); // the others drawn: id -> mesh
		this.stats = { sent: 0, received: 0, corrections: 0, since: performance.now() };
		this.onClose = null;  // the connection dropped
	}

	// Into the room for level `name`: resolves to the welcome
	// ({ id, tick, you, q }; protocol.js).
	join(name) {
		const ws = this.ws = new WebSocket(this.url);
		this._send = delayed(this.lag, this.jitter, text => {
			if (ws.readyState !== WebSocket.OPEN) return;
			ws.send(text);
			this.stats.sent += text.length;
		});
		return new Promise((resolve, reject) => {
			ws.onopen = () => this._send(JSON.stringify({ join: name }));
			ws.onmessage = delayed(this.lag, this.jitter, e => {
				this.stats.received += e.data.length;
				const m = JSON.parse(e.data);
				if (m.s !== undefined) {
					m.at = ticksNow();
					if (this.inbox.push(m) > 60) this.inbox.shift(); // (a hidden page draws no frames to take them)
				}
				else if (m.welcome) { this.id = m.welcome.id; resolve(m.welcome); }
				else reject(new Error(m.full ? 'the room is full' : m.error));
			});
			ws.onclose = () => {
				reject(new Error('no connection to the server'));
				if (this.id === undefined || this.closing) return;
				this.onClose?.();
				reloadWhenBack(this.url);
			};
		});
	}

	close() { this.closing = true; this.ws?.close(); }

	// A step's command (main.js readCommand), with `q`, the ship's
	// orientation as the page flies it: kept to fly again, and sent (flush).
	command(cmd, q) {
		cmd.seq = ++this.seq;
		cmd.view = Math.round(this.view);
		cmd.q = q.toArray();
		this.pending.push(cmd);
		if (this.pending.length > KEEP) this.pending.shift();
		this.outbox.push(packCommand(cmd));
	}

	flush() {
		if (!this.outbox.length) return;
		this._send(JSON.stringify({ c: this.outbox }));
		this.outbox = [];
	}

	// At the start of a frame: the snapshots come since. The others are kept
	// for drawing; `ship` goes back to where the newest has it, and the
	// commands since are flown again on top. `shipWas` (where the camera
	// comes from: main.js placeCamera) moves with it, so the view doesn't
	// jump: the difference goes in `correction` and eases out instead.
	receive(ship, world, shipWas) {
		let own = null;
		for (const m of this.inbox) {
			const sample = m.s - m.at;
			this.offset = this.offset === null ? sample : this.offset + (sample - this.offset) * 0.05;
			this.snaps.push({ tick: m.s, ships: new Map(m.ships.map(a => [a[0], a])) });
			own = m;
		}
		this.inbox.length = 0;
		while (this.snaps.length > 2 && this.snaps[1].tick <= this.view) this.snaps.shift();
		if (!own) return;
		while (this.pending.length && this.pending[0].seq <= own.ack) this.pending.shift();
		_was.copy(ship.position);
		_q.copy(ship.quaternion);
		placeOwn(ship, own.you);
		for (const c of this.pending) ship.update(TICK, c, world, null);
		ship.quaternion.copy(_q); // (the pilot's, turned since)
		const off = _d.subVectors(ship.position, _was).length();
		if (off < 1e-9) return;
		this.stats.corrections++;
		if (off > SNAP_OVER) { shipWas.copy(ship.position); this.correction.set(0, 0, 0); return; }
		shipWas.add(_d);
		this.correction.sub(_d);
	}

	// Each frame: the tick the others are drawn at (INTERP behind the newest
	// snapshot, as they've been coming), the correction eased, and the
	// others drawn, each a copy of `model` in `scene`.
	frame(dt, scene, model) {
		if (this.offset !== null) this.view = Math.max(this.view, ticksNow() + this.offset - INTERP);
		this.correction.multiplyScalar(Math.exp(-dt / EASE));
		const snaps = this.snaps;
		if (!snaps.length || !model) return;
		let b = snaps.findIndex(s => s.tick >= this.view);
		if (b < 0) b = snaps.length - 1; // (none that new yet: the newest, held)
		const A = snaps[Math.max(0, b - 1)], B = snaps[b];
		const k = B.tick > A.tick ? THREE.MathUtils.clamp((this.view - A.tick) / (B.tick - A.tick), 0, 1) : 1;
		for (const [id, mesh] of this.meshes) if (!B.ships.has(id)) { scene.remove(mesh); this.meshes.delete(id); }
		for (const [id, b2] of B.ships) {
			const a2 = A.ships.get(id) ?? b2;
			let mesh = this.meshes.get(id);
			if (!mesh) { mesh = model.clone(); scene.add(mesh); this.meshes.set(id, mesh); }
			mesh.position.set(a2[1] + (b2[1] - a2[1]) * k, a2[2] + (b2[2] - a2[2]) * k, a2[3] + (b2[3] - a2[3]) * k);
			mesh.quaternion.slerpQuaternions(_qa.fromArray(a2, 4), _qb.fromArray(b2, 4), k).multiply(TURN);
		}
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
