// Placed campaign objects (a level's `object` entities, and CreateObject):
// cargo, switches, terminals, save stations. Each is a sprite in the world
// doing what its campaign type (campaign.js `objects`) says:
//   radius    its size (sprite and collisions)
//   solid     ships are pushed out of it (a towable one is pushed away instead)
//   towable   the tractor beam can take it (room.js), and ships push it
//   pickup    { type, quantity } granted on contact, all or none; taken, it's collected
//   mode      'terminal' | 'save': a player bump uses it (the room's onUse)
//   hp        shots hurt it and at zero it's destroyed; absent, shots never destroy it
// The instance's own handlers (entity on.hit/contact/destroyed/collected) run
// through the room (onEvent); this module only detects the occurrences.
// Pure-ish JS (three.js, no DOM): it runs on the server too.
import * as THREE from 'three';
import { grant } from './inventory.js';
import { spriteSize } from './effects.js';
import { slide } from './collision.js';
import { dragRate } from './player.js';

const _v = new THREE.Vector3(), _n = new THREE.Vector3();
const _normals = [], _tris = [];
const USE_EVERY = 1.2;   // seconds between uses of a terminal while still touching it
const PUSH = 30;         // how hard a ship shoves a towable object (speed given)
const DRAG = dragRate(1 / 64);

export class Objects {
	// clipFor(typeId) -> { tex, size, light } (the room loads them), or null
	// (headless, or no sprite: simulated unseen).
	constructor(scene, effects, sfx, campaign, world, level, clipFor) {
		Object.assign(this, { scene, effects, sfx, campaign, world, level, clipFor });
		this.list = [];
		this.lastId = 1e6; // (past any entity's key: find takes either)
		this.mats = new Map();
		this.onEvent = null; // (o, 'contact'|'hit'|'destroyed'|'collected', ship|null, detail) -> the room runs the handlers
		this.onUse = null;   // (o, ship): a terminal or save station bumped
		this._touch = new Set(); this._touch2 = new Set(); // ship-object contacts, this tick and last
	}

	// An instance of campaign object type `typeId`. `key`: its authored
	// entity key (null for a created one); `at` may be a segment's centre.
	spawn(typeId, at, segment, { key = null, on = null, contactOthers = false, automap } = {}, id = ++this.lastId) {
		const def = this.campaign.objects[typeId];
		if (!def) { console.warn(`object type ${typeId} isn't in the campaign`); return null; }
		const clip = this.clipFor?.(typeId);
		let mesh = null;
		if (clip?.tex) {
			if (!this.mats.has(clip.tex)) this.mats.set(clip.tex, new THREE.SpriteMaterial({ map: clip.tex, transparent: true, alphaTest: 0.5 }));
			mesh = new THREE.Sprite(this.mats.get(clip.tex));
			spriteSize(mesh, clip.tex, def.radius ?? clip.size ?? 4);
			this.scene.add(mesh);
		}
		const o = {
			id, key, type: typeId, def, on, contactOthers, automap,
			position: new THREE.Vector3().copy(at), velocity: new THREE.Vector3(),
			segment, lastSeg: segment, radius: def.radius ?? clip?.size ?? 4, light: clip?.light || 0,
			hp: def.hp > 0 ? def.hp : Infinity, dead: false, towedBy: null, movedBy: null, useTimer: 0,
			object: mesh, isObject: true,
			// Shots (weapons.js _impact) call this like a robot's.
			damage: (amount, impulse, hitAt, by, weapon) => this._damaged(o, amount, by, weapon),
		};
		mesh?.position.copy(o.position);
		this.list.push(o);
		return o;
	}

	// The instance an action names: a runtime id, an authored entity key, or
	// an occurrence snapshot carrying `instance`.
	find(ref) {
		const instance = typeof ref === 'object' && ref !== null ? ref.instance : ref;
		return this.list.find(o => o.id === instance || (o.key !== null && o.key === instance)) ?? null;
	}

	// Silent removal (RemoveObject, and collection): no explosion, no loot,
	// no destruction handler; attachments are the room's to clear.
	remove(o) {
		const i = this.list.indexOf(o);
		if (i < 0) return;
		this.list.splice(i, 1);
		if (o.object) this.scene.remove(o.object);
	}

	_damaged(o, amount, by, weapon) {
		if (o.dead) return;
		const ship = by?.isShip ? by : null;
		this.onEvent?.(o, 'hit', ship, { damage: amount, weapon });
		if (o.hp === Infinity) return; // (a switch: it reacts, nothing kills it)
		o.hp -= amount;
		if (o.hp > 0) return;
		o.dead = true;
		this.effects.playClip(0, o.position, o.radius * 1.5);
		this.sfx.play('explode', o.position);
		this.onEvent?.(o, 'destroyed', ship, null);
		this.remove(o);
	}

	// The objects shots are tested against (weapons.js: room wires projectiles.targets).
	shootable() { return this.list.filter(o => o.on?.hit || o.def.hp > 0); }

	update(dt, ships) {
		const touch = this._touch2; touch.clear();
		for (const o of this.list) {
			o.useTimer -= dt;
			for (const s of ships) {
				if (!s.alive) continue;
				const min = o.radius + s.radius, d = o.position.distanceTo(s.position);
				if (d >= min) continue;
				const at = `${s.id}:${o.id}`;
				touch.add(at);
				if (!this._touch.has(at)) this.onEvent?.(o, 'contact', s, null); // (first touch only)
				if (o.def.pickup && !o.dead && grant(s, o.def.pickup.type, o.def.pickup.quantity ?? 1, this.campaign)) {
					this.sfx.play('pickup', s.position);
					this.onEvent?.(o, 'collected', s, null); // (the snapshot keeps its identity)
					this.remove(o);
					break;
				}
				if (o.def.mode && o.useTimer <= 0) { o.useTimer = USE_EVERY; this.onUse?.(o, s); }
				if (o.def.solid && d > 1e-4) {
					_n.subVectors(o.position, s.position).divideScalar(d);
					if (o.def.towable && !o.towedBy) { o.velocity.addScaledVector(_n, PUSH * dt * 4); o.movedBy = s; }
					else {
						// As solid as a wall: the ship is pushed out and bounced.
						this.world.moveSphere(s.position, _n.x * -(min - d), _n.y * -(min - d), _n.z * -(min - d), s.radius);
						const closing = s.velocity.dot(_n);
						if (closing > 0) s.velocity.addScaledVector(_n, -closing);
						s.bumped = true;
					}
				}
			}
			// A pushed (or just released) object drifts, slowed, off the walls.
			if (o.velocity.lengthSq() > 1e-4 && !o.towedBy) {
				o.velocity.multiplyScalar(Math.exp(-DRAG * dt));
				_normals.length = _tris.length = 0;
				this.world.moveSphere(o.position, o.velocity.x * dt, o.velocity.y * dt, o.velocity.z * dt, o.radius, _normals, _tris);
				slide(o.velocity, _normals, 1.5);
				o.object?.position.copy(o.position);
			} else if (!o.towedBy) o.movedBy = null; // (at rest: a push's responsibility ends)
			if (this.level) o.segment = this.level.trackSegment(o.segment, o.position.x, o.position.y, o.position.z);
		}
		const t = this._touch; this._touch = touch; this._touch2 = t;
	}

	clear() {
		for (const o of this.list) if (o.object) this.scene.remove(o.object);
		this.list.length = 0;
	}
}
