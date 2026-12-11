// Online: the page's room (room.js, mirror) kept as the server's, from its
// snapshots (protocol.js), into the same lists the room's systems keep
// offline, so they're drawn, mapped and shown the same way: robots, the
// other ships, shots, pickups, doors, shot-out walls, matcens, and the
// room's state. Everything is taken as it comes (apply), and so are the
// events (what the server's room drew and played: they're drawn and played
// here). Robots and the other ships are drawn between snapshots, `view`
// ticks behind (frame: net/online.js); shots at the server's tick now, each
// flying straight on from where it was last sent.
import * as THREE from 'three';
import { TICK } from '../room.js';
import { powerupKind } from '../levelutil.js';
import { robotShots, shotModel } from '../enemies.js';
import { HOSTAGE, roomFlags, playArg } from './protocol.js';

const KEEP = 40; // snapshots kept to draw between (over a second)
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
		this.snaps = [];         // { tick, robots, ships }: as they were at each snapshot, oldest first
		this.stats = null;       // shots' weapons: 'owner:weapon id' -> weaponStats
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
		}
		for (const id of k.robots.gone) {
			const e = this.robots.get(id);
			this.robots.delete(id);
			this.now.robots.delete(id);
			if (!e) continue;
			// (Gone: destroyed. It breaks up; its explosion is an event.)
			enemies.list.splice(enemies.list.indexOf(e), 1);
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
				p = projectiles.fireWeapon(stats, _v.fromArray(d, 3), _d.fromArray(d).normalize(), { owner: s[1] & 1 ? 'enemy' : 'player' });
				p.id = id;
				p.blob = !!(s[1] & 2);
				p.from = new THREE.Vector3();
			}
			if (!p) continue;
			p.vel.fromArray(d);
			p.from.fromArray(d, 3);
			p.t0 = d[6];
		}
		for (const id of k.shots.gone) {
			const i = projectiles.list.findIndex(p => p.id === id);
			if (i >= 0) projectiles._remove(i);
		}
		for (const { id, s } of k.pickups.put) {
			if (!s) continue;
			const kind = s[0] === HOSTAGE ? { kind: 'hostage' } : powerupKind(s[0]);
			if (!kind) continue;
			pickups.spawn(kind.kind, _v.set(s[2], s[3], s[4]), {
				...kind, powerup: s[0] === HOSTAGE ? 'hostage' : s[0], size: s[1] || undefined, up: s[5] || s[6] || s[7] ? s.slice(5) : null, id,
			});
		}
		for (const id of k.pickups.gone) {
			const i = pickups.list.findIndex(p => p.id === id);
			if (i >= 0) pickups.remove(i);
		}
		for (const { id, d } of k.doors.put) if (doors.list[id]) doors.setNetState(doors.list[id], d);
		for (const { id } of k.walls.put) if (room.level.walls[id]) room.wallEffects.destroy(room.level.walls[id]);
		for (const { id, d } of k.matcens.put) if (room.matcens.list[id]) room.matcens.list[id].on = !!d[0];
		for (const { d } of k.room.put) Object.assign(room, { countdown: d[0] }, roomFlags(d[1]));
		for (const [target, method, ...args] of snap.events) this.play[target]?.[method]?.(...args.map(playArg));
		this.snaps.push({ tick: snap.tick, robots: new Map(this.now.robots), ships: new Map(this.now.ships) });
		if (this.snaps.length > KEEP) this.snaps.shift();
	}

	// The weapon a shot is (weapon id `id`, a robot's if `enemy`): the
	// player's weapons, the robots' and what they burst into.
	_stats(id, enemy) {
		if (!this.stats) {
			this.stats = new Map();
			const add = (s, owner) => {
				if (!s || this.stats.has(`${owner}:${s.id}`)) return;
				this.stats.set(`${owner}:${s.id}`, s);
				add(s.children?.stats, owner);
			};
			for (const s of this.room.weapons.weapons.values()) add(s, 0);
			for (const s of robotShots()) add({ ...s, model: shotModel(s) }, 1);
		}
		return this.stats.get(`${enemy}:${id}`) ?? this.stats.get(`${1 - enemy}:${id}`);
	}

	// Each frame: robots and the other ships (copies of `model`) drawn at
	// server tick `view`, between the snapshots around it; shots at tick
	// `now`; robots, their debris and hostages animated (game time `time`).
	frame(view, now, time, dt, model) {
		const { enemies, projectiles, pickups } = this.room, snaps = this.snaps;
		while (snaps.length > 2 && snaps[1].tick <= view) snaps.shift();
		if (snaps.length) {
			let b = snaps.findIndex(s => s.tick >= view);
			if (b < 0) b = snaps.length - 1; // (none that new yet: the newest, held)
			const A = snaps[Math.max(0, b - 1)], B = snaps[b];
			const k = B.tick > A.tick ? THREE.MathUtils.clamp((view - A.tick) / (B.tick - A.tick), 0, 1) : 1;
			for (const [id, e] of this.robots) {
				const d = B.robots.get(id);
				if (d) between(e.position, e.mesh.quaternion, A.robots.get(id) ?? d, d, k);
			}
			for (const [id, mesh] of this.meshes) if (!B.ships.has(id)) { mesh.removeFromParent(); this.meshes.delete(id); }
			if (model) for (const [id, d] of B.ships) {
				let mesh = this.meshes.get(id);
				if (!mesh) {
					mesh = model.clone();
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
				mesh.visible = (d[7] & 3) === 1; // (flying, and not cloaked)
				const boost = !!(d[7] & 8);
				for (const m of mesh.userData.engines) {
					m.emissive.copy(boost ? ENGINE_BOOST : d[7] & 4 ? ENGINE_THRUST : ENGINE_REST);
					if (!m.emissiveMap === boost) continue;
					m.emissiveMap = boost ? null : m.map; m.needsUpdate = true;
				}
			}
		}
		for (const p of projectiles.list) {
			if (p.t0 === undefined) continue;
			p.pos.copy(p.from).addScaledVector(p.vel, (now - p.t0) * TICK);
			p.object.position.copy(p.pos);
			if (p.oriented && p.vel.lengthSq() > 0) p.object.lookAt(_v.copy(p.pos).add(p.vel)); // (a stuck flare stays as it hit)
		}
		for (const e of enemies.list) enemies._animate(e, time);
		enemies._updateDebris(dt);
		for (const p of pickups.list) pickups.face(p);
	}
}

// Position and orientation `k` of the way from a's to b's ([x, y, z, qx, qy, qz, qw, ...]).
function between(pos, q, a, b, k) {
	pos.set(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
	q.slerpQuaternions(_qa.fromArray(a, 3), _qb.fromArray(b, 3), k);
}
