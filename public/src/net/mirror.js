// Online: the page's room (room.js, mirror) kept as the server's, from its
// snapshots (protocol.js), into the same lists the room's systems keep
// offline, so they're drawn, mapped and shown the same way: robots, the
// other ships, shots, pickups, doors, shot-out walls, matcens, and the
// room's state. Everything is taken as it comes (apply), and so are the
// events (what the server's room drew and played: they're drawn and played
// here). Robots and the other ships are drawn between snapshots, `view`
// ticks behind (frame: net/online.js); shots at the page's ship's tick,
// ahead of the server's, each flying straight on from where it was last
// sent, so what's coming at the ship is drawn where it is for the ship. The
// page's own shots (fired there: net/online.js fire) are swapped for the
// server's as they come; others' new shots ease from the gun onto where
// they're drawn, over EASE_IN.
import * as THREE from 'three';
import { TICK } from '../room.js';
import { robotShots, shotModel, paintShip, cloakModel } from '../enemies.js';
import { CLOAK_RAMP } from '../player.js';
import { HOSTAGE, roomFlags, playArg, SNAPSHOT_EVERY, FAR, FAR_EVERY } from './protocol.js';

const KEEP = 40; // snapshots kept to draw between (over a second)
const NET_KEEP = 8; // a robot's newest numbers kept to draw between (back past INTERP, net/online.js, with room to spare)
const FAR_EASE = 0.5; // seconds (about) a robot takes to settle to drawing further behind, or back
const EASE_IN = 0.2;  // seconds
const UNMATCHED = 30; // ticks a shot the page fired is kept without the server's (one the server didn't fire)
const MAX_SKEW = 30;
const PICKUP_EASE = 0.05; // seconds (about) a flying pickup takes to catch up with where it was last sent
const TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI); // (a ship model's front is its +z)
// A ship's engines (its model's glow textures) are lit by themselves alone,
// as the original's: a fifth as bright at rest, full while it thrusts. (The
// original's light levels are as seen: sRGB, made linear here.) With the
// afterburner they glow yellow instead: flat, as the texture is red.
const ENGINE_REST = new THREE.Color().setScalar(0.2).convertSRGBToLinear(), ENGINE_THRUST = new THREE.Color(1, 1, 1);
const ENGINE_BOOST = new THREE.Color().setRGB(1, 0.85, 0, THREE.SRGBColorSpace);
const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();

export class Mirror {
	// `play`: what events are played on ({ fx, sfx, hud }: the page's).
	constructor(room, play) {
		Object.assign(this, { room, play });
		this.meshes = new Map(); // the other ships drawn: id -> mesh
		this.reset();
	}

	// For a new level: nothing in it yet. `self`: the page's own ship's id
	// (that one isn't drawn here).
	reset(self) {
		this.self = self;
		this.robots = new Map(); // id -> the robot (in room.enemies.list)
		this.now = { robots: new Map(), ships: new Map() }; // id -> the newest numbers
		this.snaps = [];         // { tick, ships }: as they were at each snapshot, oldest first
		this.stats = null;       // shots' weapons: 'owner:weapon id' -> weaponStats
		this.skew = 0;           // ticks the ship's tick is further ahead than net/online.js reckons (see apply)
		for (const mesh of this.meshes.values()) mesh.removeFromParent();
		this.meshes.clear();
	}

	// A snapshot (readSnapshot) into the room.
	apply(snap) {
		const room = this.room, k = snap.kinds, { enemies, projectiles, pickups, doors } = room;
		for (const { id, s, d } of k.robots.put) {
			let e = this.robots.get(id);
			if (!e && s) {
				e = s[1] ? enemies.spawnReactor(room.level.reactor, id) : enemies.spawn(_v.fromArray(d), s[0], {}, id);
				if (e) this.robots.set(id, e);
			}
			if (!e) continue;
			e.flash = d[7] & 1;
			if (d[7] & 2 && !e.dying) { e.dying = {}; enemies.showDying(e); }
			e.cloak = d[8] / 255;
			this.now.robots.set(id, d);
			(e.net ??= []).push({ tick: snap.tick, d }); // (frame)
			if (e.net.length > NET_KEEP) e.net.shift();
		}
		for (const id of k.robots.gone) {
			const e = this.robots.get(id);
			this.robots.delete(id);
			this.now.robots.delete(id);
			if (!e) continue;
			// (Gone: destroyed. It breaks up; its explosion is an event.)
			const i = enemies.list.indexOf(e);
			if (i >= 0) enemies.list.splice(i, 1);
			enemies.remove(e, true);
			if (e === enemies.reactor) enemies.reactor = null;
		}
		for (const { id, d } of k.ships.put) if (id !== this.self) this.now.ships.set(id, d);
		for (const id of k.ships.gone) this.now.ships.delete(id);
		for (const { id, s, d } of k.shots.put) {
			let p = projectiles.list.find(p => p.id === id);
			if (!p && s) {
				const stats = this._stats(s[0], s[1] & 1);
				if (!stats) continue;
				// The page's own (the oldest of its kind it fired) gives way to
				// it. When the server had it at the page's gun tells how far
				// ahead the ship's tick really is (skew).
				const own = s[2] === this.self && !(s[1] & 1) ? projectiles.list.findIndex(q => q.predicted && q.weapon === s[0]) : -1;
				if (own >= 0) {
					const q = projectiles.list[own], speed = Math.hypot(d[0], d[1], d[2]);
					if (speed > 0) {
						const at = d[6] - _v.fromArray(d, 3).sub(q.from).dot(_d.fromArray(d)) / (speed * speed * TICK);
						this.skew = THREE.MathUtils.clamp(this.skew + (at - q.t0) * 0.3, -MAX_SKEW, MAX_SKEW);
					}
					projectiles._remove(own);
				}
				p = projectiles.fireWeapon(stats, _v.fromArray(d, 3), _d.fromArray(d).normalize(), { owner: s[1] & 1 ? 'enemy' : 'player' });
				Object.assign(p, { id, blob: !!(s[1] & 2), from: new THREE.Vector3(), mine: own >= 0, age: 0 });
			}
			if (!p) continue;
			p.vel.fromArray(d);
			p.from.fromArray(d, 3);
			p.t0 = d[6];
			p.object.visible = true; // (a new course: off a wall, or stuck to it)
		}
		for (const id of k.shots.gone) {
			const i = projectiles.list.findIndex(p => p.id === id);
			if (i >= 0) projectiles._remove(i);
		}
		for (const { id, s, d } of k.pickups.put) {
			if (!s) { // (on the move: frame eases it there)
				const p = d && pickups.list.find(q => q.id === id);
				if (p) (p.to ??= new THREE.Vector3()).fromArray(d);
				continue;
			}
			pickups.spawn(s[0] === HOSTAGE ? 'hostage' : s[0], _v.fromArray(d), { size: s[1] || undefined, up: s[2] || s[3] || s[4] ? s.slice(2) : null, id });
		}
		for (const id of k.pickups.gone) {
			const i = pickups.list.findIndex(p => p.id === id);
			if (i >= 0) pickups.remove(i);
		}
		for (const { id, d } of k.doors.put) if (doors.list[id]) doors.setNetState(doors.list[id], d);
		for (const { id } of k.walls.put) if (room.level.walls[id]) room.wallEffects.destroy(room.level.walls[id]);
		for (const { id, d } of k.matcens.put) if (room.matcens.list[id]) room.matcens.list[id].on = !!d[0];
		for (const { d } of k.room.put) Object.assign(room, { countdown: d[0], levelTime: d[2] }, roomFlags(d[1]));
		for (const [target, method, ...args] of snap.events) this.play[target]?.[method]?.(...args.map(playArg));
		this.snaps.push({ tick: snap.tick, ships: new Map(this.now.ships) });
		if (this.snaps.length > KEEP) this.snaps.shift();
	}

	// The weapon a shot is (weapon id `id`, a robot's if `enemy`): the
	// player's weapons, the robots' (at the room's difficulty) and what they
	// burst into; worked out again for each level.
	_stats(id, enemy) {
		if (this.statsOf !== this.room.level) {
			this.statsOf = this.room.level;
			this.stats = new Map();
			const add = (s, owner) => {
				if (!s || this.stats.has(`${owner}:${s.id}`)) return;
				this.stats.set(`${owner}:${s.id}`, s);
				add(s.children?.stats, owner);
			};
			for (const s of this.room.weapons.weapons.values()) add(s, 0);
			for (const s of robotShots(this.room.difficulty)) add({ ...s, model: shotModel(s) }, 1);
		}
		return this.stats.get(`${enemy}:${id}`) ?? this.stats.get(`${1 - enemy}:${id}`);
	}

	// Each frame: robots and the other ships (copies of `model`) drawn at
	// server tick `view`, between the snapshots around it; shots at tick
	// `ship` (the server's now is `now`); robots' debris and hostages
	// animated (game time `time`).
	frame(view, now, ship, time, dt, model) {
		const { enemies, projectiles, pickups } = this.room, snaps = this.snaps;
		while (snaps.length > 2 && snaps[1].tick <= view) snaps.shift();
		if (snaps.length) {
			let b = snaps.findIndex(s => s.tick >= view);
			if (b < 0) b = snaps.length - 1; // (none that new yet: the newest, held)
			const A = snaps[Math.max(0, b - 1)], B = snaps[b];
			const k = B.tick > A.tick ? THREE.MathUtils.clamp((view - A.tick) / (B.tick - A.tick), 0, 1) : 1;
			for (const [id, mesh] of this.meshes) if (!B.ships.has(id)) { mesh.removeFromParent(); this.meshes.delete(id); }
			if (model) for (const [id, d] of B.ships) {
				let mesh = this.meshes.get(id);
				if (!mesh) {
					mesh = model.clone();
					paintShip(mesh, d[7] >> 4 & 7, this.room.gd);
					mesh.userData.engines = [];
					mesh.traverse(o => {
						if (!o.isMesh || !o.material.name.startsWith('glow')) return;
						o.material = o.material.clone();
						o.material.color.setScalar(0); // (no other light on it)
						mesh.userData.engines.push(o.material);
					});
					this.room.env.scene.add(mesh);
					this.meshes.set(id, mesh);
				}
				between(mesh.position, mesh.quaternion, A.ships.get(id) ?? d, d, k);
				mesh.quaternion.multiply(TURN);
				mesh.visible = (d[7] & 1) === 1; // (flying)
				// Cloaked (the flag's set until the cloak starts fading): faded
				// into it and out of it over CLOAK_RAMP seconds.
				const ud = mesh.userData, to = d[7] & 2 ? 1 : 0;
				ud.cloak ??= 0;
				ud.cloak = to > ud.cloak ? Math.min(to, ud.cloak + dt / CLOAK_RAMP) : Math.max(to, ud.cloak - dt / CLOAK_RAMP);
				cloakModel(mesh, ud.cloak, time, !!(d[7] & 128));
				const boost = !!(d[7] & 8);
				for (const m of mesh.userData.engines) {
					m.emissive.copy(boost ? ENGINE_BOOST : d[7] & 4 ? ENGINE_THRUST : ENGINE_REST);
					if (!m.emissiveMap === boost) continue;
					m.emissiveMap = boost ? null : m.map; m.needsUpdate = true;
				}
			}
		}
		this.drawRobots(view, dt);
		const world = this.room.world;
		for (let i = projectiles.list.length - 1; i >= 0; i--) {
			const p = projectiles.list[i];
			if (p.t0 === undefined) continue;
			if (p.predicted && now > p.t0 + UNMATCHED) { projectiles._remove(i); continue; }
			const ease = p.predicted || p.mine ? 1 : Math.min(1, (p.age += dt) / EASE_IN);
			const go = Math.max(0, ship - p.t0) * TICK * ease, speed = p.vel.length();
			p.pos.copy(p.from).addScaledVector(p.vel, go);
			p.object.position.copy(p.pos);
			// Drawn ahead of the server, it may reach a wall first: it's hidden there.
			if (speed > 0 && world.raycast(p.from.x, p.from.y, p.from.z, p.vel.x / speed, p.vel.y / speed, p.vel.z / speed, go * speed)) p.object.visible = false;
			if (p.oriented && speed > 0) p.object.lookAt(_v.copy(p.pos).add(p.vel)); // (a stuck flare stays as it hit)
		}
		enemies._updateDebris(dt);
		for (const p of pickups.list) {
			if (p.to) p.object.position.lerp(p.to, 1 - Math.exp(-dt / PICKUP_EASE));
			pickups.face(p);
		}
	}

	// Each robot between the numbers it was last sent (e.net), at tick
	// `view`; one far from the page's ship (sent less often: FAR) up to FAR_EVERY
	// snapshots later than that (e.lag, easing to it and back), so there's
	// always newer numbers to move it towards. Numbers held unchanged for a
	// while (it was still) count from a snapshot before the new ones.
	drawRobots(view, dt) {
		const me = this.room.pickups.viewer?.position;
		for (const e of this.robots.values()) {
			const h = e.net;
			if (!h) continue;
			const last = h.at(-1).d, far = !!me && Math.hypot(last[0] - me.x, last[1] - me.y, last[2] - me.z) > FAR;
			const gap = SNAPSHOT_EVERY * (far ? FAR_EVERY : 1);
			e.lag = (e.lag ?? 0) + ((gap - SNAPSHOT_EVERY) - (e.lag ?? 0)) * Math.min(1, dt / FAR_EASE);
			const t = view - e.lag;
			let i = h.length - 1;
			while (i > 0 && h[i].tick > t) i--;
			const a = h[i], b = h[i + 1] ?? a, from = Math.max(a.tick, b.tick - gap);
			between(e.position, e.mesh.quaternion, a.d, b.d, b.tick > from ? THREE.MathUtils.clamp((t - from) / (b.tick - from), 0, 1) : 1);
		}
	}
}

// Position and orientation `k` of the way from a's to b's ([x, y, z, qx, qy, qz, qw, ...]).
function between(pos, q, a, b, k) {
	pos.set(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
	q.slerpQuaternions(_qa.fromArray(a, 3), _qb.fromArray(b, 3), k);
}
