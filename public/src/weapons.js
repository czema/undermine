// Projectiles (shared by player and enemies) and the player's arsenal.
import * as THREE from 'three';
import { atDifficulty, DEFAULT_DIFFICULTY } from './robots.js';
import { trackAnimated } from './textures.js';
import { glows } from './bloom.js';
import { ROBOT, ENERGY_KEPT, dragRate } from './player.js';
import { PLAYER_HIT_CLIP, PLAYER_HIT_SIZE } from './matcens.js';

const MISSILE_RECOIL = 6; // units/s: the small kick of most missiles (see SECONDARIES)

// The player's weapons: gamedata.json weapons, fired from the ship's gun
// points (player_ship.gun_points). Which weapon ids are the player's and
// which guns each uses was code in the original, not data; these follow it.
//   guns      indexes into gun_points (0/1 lasers, 2/3 quad lasers' outer
//             pair, 4/5 missiles, 6 centre, 7 under the ship's middle)
//   ammo      fires vulcan ammo instead of energy
//   spread    spreadfire: three shots, this far apart (radians-ish), turning
//             between a horizontal and a vertical fan each shot
//   charge    fusion: hold to charge, let go to fire
//   recoil    as SECONDARIES'
export const PRIMARIES = [
	{ name: 'LASER', key: 'Digit1', weapon: 0, guns: [0, 1] }, // laser levels 1-4 fire weapons 0-3; quad lasers add guns 2 and 3
	{ name: 'VULCAN', key: 'Digit2', weapon: 11, guns: [6], ammo: true },
	{ name: 'SPREADFIRE', key: 'Digit3', weapon: 12, guns: [6], spread: 1 / 16 },
	{ name: 'PLASMA', key: 'Digit4', weapon: 13, guns: [0, 1] },
	{ name: 'FUSION', key: 'Digit5', weapon: 14, guns: [0, 1], charge: true, recoil: 32, recoilSpin: 0.8 },
];
//   max        most the ship can carry
//   proximity  a bomb: left behind, goes off when a robot comes near, the
//              ship touches it (once it has been clear of it), or a shot hits it
//   children   bursts into this many of another weapon (smart missile)
//   recoil     kicks the ship back this many units/s, turning it by up to
//              recoilSpin radians/s each way (not in the data).
export const SECONDARIES = [
	{ name: 'CONCUSSION', key: 'Digit6', weapon: 8, guns: [4, 5], max: 20, recoil: MISSILE_RECOIL },
	{ name: 'HOMING', key: 'Digit7', weapon: 15, guns: [4, 5], max: 10, recoil: MISSILE_RECOIL },
	{ name: 'PROXIMITY', key: 'Digit8', weapon: 16, guns: [7], max: 10, proximity: true },
	{ name: 'SMART', key: 'Digit9', weapon: 17, guns: [7], max: 5, children: { weapon: 19, count: 6 }, recoil: MISSILE_RECOIL },
	{ name: 'MEGA', key: 'Digit0', weapon: 18, guns: [7], max: 5, recoil: 32, recoilSpin: 0.8 },
];
const PROXIMITY = SECONDARIES.findIndex(w => w.proximity); // (never switched to: _nextSecondary)
// What robots' weapons burst into, by weapon id, as the original's: a
// robot's smart missile into the robots' smart blobs (gamedata.json weapon
// 29, weaker than the ship's), which home in on the ship.
export const ROBOT_CHILDREN = { 17: { weapon: 29, count: 6 } };
export const LASER_LEVELS = 4;
// The flare (middle button): gamedata.json weapon 9, from the centre gun.
// It sticks where it hits a wall and burns out FLARE_EXTRA seconds (at
// random within that range) after the data's lifetime, counted from launch,
// its light flickering by up to FLARE_FLICKER either way. On lava it sets
// off a blast instead. It fires every `wait` seconds at most: the
// original's engine, which ignores the data's fire_wait for flares.
export const FLARE = { name: 'FLARE', weapon: 9, guns: [6], wait: 1 / 4 };
const FLARE_EXTRA = [1, 2];
const FLARE_FLICKER = 0.15;

// A shot hitting a volatile wall (lava) sets off an explosion, as in the
// original: this vclip, the shot's impact size plus VOLATILE_SIZE, and
// splash damage of a quarter of the shot's strength plus VOLATILE_DAMAGE
// out to its damage radius plus VOLATILE_RADIUS.
export const VOLATILE_CLIP = 5;
const VOLATILE_SIZE = 3, VOLATILE_DAMAGE = 10, VOLATILE_RADIUS = 30;
export { VULCAN_MAX, VULCAN_PICKUP } from './inventory.js'; // vulcan rounds
// The fusion cannon, as the original's (its charging isn't in the data).
// Holding the trigger charges it while there's energy (FUSION_START to begin,
// FUSION_DRAIN a second after); letting go, or running out, fires it, its
// damage times fusionMultiplier(seconds charged). While charging, every
// FUSION_TICK seconds the ship is jostled (FUSION_BUMP, FUSION_JOLT), harder
// and burning shields (FUSION_BURN) past FUSION_SAFE seconds. Firing kicks
// the ship back (its recoil: PRIMARIES).
const FUSION_START = 2, FUSION_DRAIN = 1, FUSION_SAFE = 2;
const FUSION_TICK = [1 / 8, 1 / 4];
const FUSION_BUMP = 1, FUSION_JOLT = 0.2, FUSION_BURN = 2;
const SOUND_FUSION_WARMUP = 34, SOUND_FUSION_OVERCHARGE = 35;
// Up to 4 seconds of charge, 1 + seconds / 2; past that, 4 (a jump from 3,
// as in the original).
export const fusionMultiplier = t => (t <= 0 ? 1 : t <= 4 ? 1 + t / 2 : 4);
const PROX_RANGE = 12;        // a bomb goes off with a robot this close (plus its size)
const IMPACT_NOISE = 60;      // robots this close to a ship's shot hitting a wall hear it (room.js: gunfire 90, a bump 60)
// ...or when the ship touches it, once the ship has been clear of it (so it
// doesn't go off as it's dropped), or when any shot hits it.
// Homing, as the original's, run in fixed ticks of HOMING_TICK seconds:
//   - A homing shot judges targets from its nose (p.fwd). A missile's nose
//     swings toward its velocity (NOSE_RATE); a blob's stays as launched.
//   - It flies straight for its first HOMING_STRAIGHT seconds.
//   - It keeps its target while it's within TRACK_DOT of the nose and in
//     sight (not cloaked). Without one, every ACQUIRE_EVERY ticks it looks
//     for one within ACQUIRE_DOT and ACQUIRE_RANGE: the ship for a robot's
//     shot, the robot nearest the nose for the player's.
//   - With a target, it turns toward it (blobs twice as hard), speeds up by
//     half its data speed a second, and a sharp turn burns its life.
const HOMING_TICK = 1 / 30;
const HOMING_STRAIGHT = 1 / 8;
const NOSE_RATE = 8;
const TRACK_DOT = 0.9375;
const ACQUIRE_DOT = 0.75, ACQUIRE_RANGE = 250, ACQUIRE_EVERY = 4;
// Smart missile children ("blobs"), as the original's: they start at a
// quarter of their data speed (an eighth with thrust) and bounce off walls
// while they fly straight (HOMING_STRAIGHT); then they home like the rest.
const BLOB_START = 1 / 4;
// A smart missile's burst (see _burst).
const BURST_RANGE = 150, BURST_TARGETS = 30, BURST_NOISE = 1 / 4;

// Every weapon id the player's guns use (laser levels, smart missile children).
export function playerWeaponIds() {
	return [...new Set([0, 1, 2, 3, FLARE.weapon, ...PRIMARIES.map(w => w.weapon), ...SECONDARIES.map(w => w.weapon),
		...SECONDARIES.filter(w => w.children).map(w => w.children.weapon)])];
}

// A gamedata.json weapon's settings for firing it, at difficulty `d`: the
// player's guns' and robots'. `model` (its 3D model) is filled in by
// whoever loads it. Its hit size is the original's: its model's radius
// (`models`: gamedata.json's) if it's drawn as one, else its blob_size.
export function weaponStats(id, w, models, d = DEFAULT_DIFFICULTY) {
	const at = a => atDifficulty(a, d);
	const clipOk = c => (c !== null && c !== undefined && c >= 0 ? c : null);
	return {
		id, render: w.render_type, speed: at(w.speed) || 0, damage: at(w.strength) || 0,
		life: w.lifetime > 0 ? w.lifetime : 3, wait: w.fire_wait > 0 ? w.fire_wait : 0.25,
		energy: w.energy_usage || 0, ammo: w.ammo_usage || 0, splash: w.damage_radius || 0, homing: !!w.homing,
		// Sprite shots: a vclip, or a still bitmap ('blob:<id>' in Projectiles.clips).
		clip: w.render_type === 'vclip' ? clipOk(w.vclip) : w.render_type === 'blob' && w.bitmap ? `blob:${id}` : null,
		bitmap: w.bitmap || null,
		size: w.blob_size > 0 ? w.blob_size * 2 : 2, // sprite width
		radius: (w.render_type === 'polymodel' && models?.[w.model]?.radius) || (w.blob_size > 0 ? w.blob_size : 0.5),
		sound: w.flash_sound || null,
		impact: { wallClip: clipOk(w.wall_hit_vclip), robotClip: clipOk(w.robot_hit_vclip), size: w.impact_size || 2,
			wallSound: w.wall_hit_sound || null, robotSound: w.robot_hit_sound || null },
		bounce: !!w.bounce, drag: dragRate(w.drag || 0), thrust: w.thrust || 0, light: w.light || 0, color: 0xffcc88, model: null,
		persistent: !!w.persistent, // goes on through the robots it hits (fusion)
		mass: w.mass > 0 ? w.mass : 0, // knocks a robot it hits: its velocity x mass / the robot's mass
	};
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _push = new THREE.Vector3();
// Shots meet walls this close at most, whatever their hit size: a bolt's
// model reaches back from its head, and it should hit the wall it touches.
const WALL_RADIUS = 0.5;
const HOMING_WARN_SCALE = 128, HOMING_WARN_FASTEST = 1 / 8; // homing warnings (see Projectiles.update)

// Shots that give off light (the data's light) carry one along: this
// colour, at this much power per unit of the data's light.
const BOLT_COLOR = 0xffddaa, BOLT_LIGHT = 160;
// Flare lights fall off linearly, not with the square (effects.js), so they
// take this much of the power: dimmer up close, brighter farther out.
const FLARE_LIGHT_SCALE = 0.1;

// How far a model reaches ahead of its origin (+z, the way it flies).
const _box = new THREE.Box3();
function modelHead(model) {
	if (model.userData.head === undefined) model.userData.head = Math.max(0, _box.setFromObject(model).max.z);
	return model.userData.head;
}

// Shots hit robots and ships: `ships` below are the room's ships in play
// (room.js). A ship's shots hit the other ships too, and its blasts hurt
// every ship in reach, itself included. A ship's shot is tested against
// robots and ships where they were `lag` ticks before (lag compensation:
// `at`, given by the room), so it hits what its pilot saw.
export class Projectiles {
	constructor(scene, world, effects, sfx, glow) {
		this.scene = scene; this.world = world; this.effects = effects; this.sfx = sfx;
		this.list = [];
		this.glow = glow;
		this.materials = new Map();
		this.clips = new Map(); // vclip id (or 'blob:<weapon>') -> sprite texture (shots with opts.clip)
		this.rand = Math.random; // (the room's, for play: smart missiles' aim)
		this.lastId = 0;
		this.lag = 0; // ticks the next shots fired are lag-compensated by (room.js)
		this.at = t => t.position; // (t, lag): where robot or ship t was lag ticks ago
		this.targets = null; // () -> more things a player's shots hit (the room's objects)
	}

	_spriteMat(color) {
		let m = this.materials.get(color);
		if (!m) {
			m = new THREE.SpriteMaterial({ map: this.glow, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }); // (fog would add its colour)
			this.materials.set(color, m);
		}
		return m;
	}

	_clipMat(id, glow = true) {
		const tex = this.clips.get(id);
		if (!tex) return null;
		let m = this.materials.get(tex);
		if (!m) {
			m = new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true });
			if (glow) glows(m);
			trackAnimated(m); // (a looping clip)
			this.materials.set(tex, m);
		}
		return m;
	}

	// opts: {pos, vel, owner:'player'|'enemy', damage, color, size, radius, life, homing, splash, maxSpeed,
	//        clip (vclip id to draw instead of a glow; see clips),
	//        model (a Group drawn instead, pointed along the flight), invisible (draw nothing),
	//        impact ({ wallClip, robotClip, size, wallSound, robotSound }: its explosion, from the weapon's data),
	//        bounce (off walls), drag (a rate: dragRate), proximity (goes off near a robot),
	//        children ({ stats, count }: bursts into these when it goes off),
	//        light (the data's light: a light rides along with it),
	//        stick (a flare: sticks to the wall it hits; see FLARE),
	//        ship (the ship that fired it, if one did), lag (see `lag`)}
	// A model shot's position (where it hits) is its head: the model is
	// drawn behind it.
	fire(opts) {
		const p = {
			id: opts.id ?? ++this.lastId, ship: opts.ship ?? null,
			pos: opts.pos.clone(), vel: opts.vel.clone(), owner: opts.owner,
			damage: opts.damage, color: opts.color, radius: opts.radius ?? 0.5,
			life: opts.life ?? 2.5, homing: opts.homing ?? null, splash: opts.splash ?? 0,
			maxSpeed: opts.maxSpeed ?? 0,
			impact: opts.impact ?? null, bounce: !!opts.bounce, drag: opts.drag || 0,
			proximity: !!opts.proximity, children: opts.children ?? null, stick: !!opts.stick,
			mass: opts.mass ?? 0, // (see weaponStats)
			// persistent: hits each robot in its way once, and flies on.
			passed: opts.persistent ? new Set() : null,
			weapon: opts.weapon ?? null, // gamedata.json weapon id
			lag: opts.lag ?? this.lag,
		};
		p.object = new THREE.Group();
		p.oriented = !!opts.model;
		if (opts.model) {
			const m = opts.model.clone();
			m.position.z -= modelHead(opts.model);
			p.object.add(m);
		} else if (!opts.invisible) {
			const hasClip = opts.clip !== undefined && opts.clip !== null;
			const glow = new THREE.Sprite((hasClip && this._clipMat(opts.clip, !opts.proximity)) || this._spriteMat(opts.color));
			glow.scale.setScalar(opts.size ?? 2);
			p.object.add(glow);
		}
		p.object.position.copy(p.pos);
		// Its nose, which homing shots turn apart from their velocity.
		p.fwd = p.vel.clone().normalize();
		if (p.homing !== null) p.straight = HOMING_STRAIGHT;
		if (p.oriented) p.object.lookAt(_a.copy(p.pos).add(p.fwd));
		this.scene.add(p.object);
		if (opts.light > 0 && !opts.invisible) {
			p.lightPower = BOLT_LIGHT * opts.light * (p.stick ? FLARE_LIGHT_SCALE : 1);
			p.light = this.effects.track(p.object, BOLT_COLOR, p.lightPower, p.stick);
			if (opts.model && p.splash) p.light.trail = 2 * p.radius; // a missile's, from its tail (trails.js)
		}
		this.list.push(p);
		return p;
	}

	// A ship firing weapon `s` (see weaponStats) from `pos` along unit
	// `dir`. o: { ship, target (homing target), damageScale, owner (default
	// 'player'; 'enemy' for a robot's smart missile's blobs), lag }.
	// Shots fly straight along `dir` at the weapon's own speed: the ship's
	// motion doesn't change either.
	fireWeapon(s, pos, dir, o = {}) {
		// (Its own vector for the velocity: `pos` may be one of the shared
		// temporaries, such as a smart missile's blast point.)
		return this.fire({
			ship: o.ship, pos, vel: new THREE.Vector3().copy(dir).multiplyScalar(s.speed), owner: o.owner ?? 'player', weapon: s.id, lag: o.lag,
			damage: s.damage * (o.damageScale ?? 1), color: s.color, size: s.size, radius: s.radius,
			life: s.life, splash: s.splash, maxSpeed: s.speed,
			homing: s.homing ? (o.target ?? false) : null,
			clip: s.clip, model: s.model, invisible: s.render === 'none',
			impact: s.impact, bounce: s.bounce, drag: s.drag, proximity: s.proximity, children: s.children,
			light: s.light, stick: s.stick, persistent: s.persistent, mass: s.mass,
		});
	}

	update(dt, ships, enemies) {
		// The homing warning while a homing shot (a robot's, or in anarchy a
		// ship's) is after a ship, as
		// the original's: faster the nearer the nearest is, every distance /
		// HOMING_WARN_SCALE seconds, between HOMING_WARN_FASTEST and 1.
		for (const ship of ships) {
			let near = Infinity;
			for (const p of this.list) if (p.homing === ship) near = Math.min(near, p.pos.distanceTo(ship.position));
			if (near < Infinity) {
				ship.homingWarn -= dt;
				if (ship.homingWarn <= 0) {
					ship.sfx?.play('homing');
					ship.homingWarn = Math.min(1, Math.max(HOMING_WARN_FASTEST, near / HOMING_WARN_SCALE));
				}
			} else ship.homingWarn = 0;
		}
		for (let i = this.list.length - 1; i >= 0; i--) {
			const p = this.list[i];
			p.life -= dt;

			// Flares flicker; stuck to a wall, they just burn out.
			if (p.stick && p.light) p.light.intensity = p.lightPower * (1 + FLARE_FLICKER * (2 * Math.random() - 1));
			if (p.stuck) {
				if (p.life <= 0) this._remove(i);
				continue;
			}

			// (Homing shots fly straight at first; see HOMING_STRAIGHT.)
			if (p.straight > 0) p.straight -= dt;
			else if (p.homing !== null) this._steer(p, dt, enemies, ships);
			if (p.drag) p.vel.multiplyScalar(Math.exp(-p.drag * dt));

			// Bombs go off when a robot or another ship comes close, the ship
			// that dropped one touches it having been clear of it, or a shot
			// hits one (detonate, below).
			if (p.proximity) {
				// (Not through walls or closed doors.)
				const near = enemies.list.find(e => !e.dead && e.position.distanceTo(p.pos) < e.radius + PROX_RANGE && this.world.lineClear(p.pos, e.position))
					|| ships.find(s => s !== p.ship && s.alive && s.position.distanceTo(p.pos) < s.radius + PROX_RANGE && this.world.lineClear(p.pos, s.position));
				const s = p.ship, touching = !!s?.alive && ships.includes(s) && p.pos.distanceTo(s.position) < s.radius + p.radius;
				if (!touching) p.armed = true;
				const touched = touching && p.armed;
				if (near || touched || p.detonate) { this._impact(p, p.pos, null, null, ships, enemies); this._remove(i); continue; }
			}

			const speed = p.vel.length();
			const dist = speed * dt;
			_d.copy(p.vel).divideScalar(speed || 1);

			// Nearest thing along this frame's path: a wall or a target sphere.
			let hitT = Infinity, hitTarget = null, hitNormal = null;
			const wr = Math.min(p.radius, WALL_RADIUS);
			const wall = speed > 1e-3 ? this.world.raycast(p.pos.x, p.pos.y, p.pos.z, _d.x, _d.y, _d.z, dist + wr) : null;
			if (wall) { hitT = Math.max(0, wall.t - wr); hitNormal = _b.set(wall.nx, wall.ny, wall.nz); }

			const test = t => {
				if (t.dead || t.alive === false || t === p.ship || p.passed?.has(t)) return;
				const ht = raySphere(p.pos, _d, p.lag ? this.at(t, p.lag) : t.position, t.radius + p.radius);
				if (ht >= 0 && ht <= dist && ht < hitT) { hitT = ht; hitTarget = t; }
			};
			if (p.owner === 'player') { enemies.list.forEach(test); this.targets?.().forEach(test); } // (targets: the room's shootable objects)
			ships.forEach(test);
			// A bomb in the way: any shot (not another bomb) sets it off.
			let hitBomb = null;
			if (!p.proximity) for (const b of this.list) {
				if (!b.proximity || b.detonate) continue;
				const ht = raySphere(p.pos, _d, b.pos, b.radius + p.radius);
				if (ht >= 0 && ht <= dist && ht < hitT) { hitT = ht; hitTarget = null; hitBomb = b; }
			}

			if (hitT <= dist) {
				_a.copy(p.pos).addScaledVector(_d, hitT);
				if (hitBomb) {
					hitBomb.detonate = true; // (it goes off on its own turn)
					// Fusion (persistent) flies on through bombs, as through robots.
					if (p.passed) {
						p.pos.copy(_a); // (up to the bomb: walls beyond it are still met)
						p.object.position.copy(p.pos);
						continue;
					}
					this._impact(p, _a, null, null, ships, enemies);
					this._remove(i);
					continue;
				}
				// Bouncing shots (bombs) glance off walls and doors (only drag
				// slows them); so do blobs in their first moments.
				if (!hitTarget && (p.bounce || (p.blob && p.straight > 0))) {
					p.pos.copy(_a);
					p.vel.reflect(hitNormal);
					p.object.position.copy(p.pos);
					continue;
				}
				// Doors, blastable walls and switches react to shots (true: a door).
				const door = !hitTarget && wall && this.onWallHit ? this.onWallHit(wall.tri, p, _a) : false;
				// A flare sticks to the wall (lava sets it off); one that hits a
				// door opens it and is gone.
				if (!hitTarget && p.stick && !door) {
					if (wall && this.world.wallOfTri?.(wall.tri)?.volatile) { this._volatile(p, _a, ships, enemies); this._remove(i); continue; }
					p.pos.copy(_a);
					p.vel.set(0, 0, 0);
					p.object.position.copy(p.pos);
					p.stuck = true; // (burning on for the rest of its life)
					continue;
				}
				this._impact(p, _a, hitTarget, hitNormal, ships, enemies);
				if (hitTarget && p.passed && !hitTarget.isShip) {
					p.passed.add(hitTarget);
					p.pos.addScaledVector(p.vel, dt);
					p.object.position.copy(p.pos);
					continue;
				}
				if (!hitTarget && wall && this.world.wallOfTri?.(wall.tri)?.volatile) this._volatile(p, _a, ships, enemies);
				this._remove(i);
				continue;
			}

			p.pos.addScaledVector(p.vel, dt);
			p.object.position.copy(p.pos);
			if (p.oriented && p.homing !== null) p.object.lookAt(_a.copy(p.pos).add(p.fwd));
			if (p.life <= 0) {
				if (p.splash || p.children) this._impact(p, p.pos, null, null, ships, enemies);
				this._remove(i);
			}
		}
	}

	// Whether homing shot `p` can follow `t`: within `minDot` of its nose,
	// with nothing in the way (and, for a ship, not cloaked).
	_trackable(p, t, minDot) {
		if (!t || t.dead || (t.isShip && (!t.alive || t.cloaked))) return false;
		_a.subVectors(t.position, p.pos).normalize();
		return _a.dot(p.fwd) >= minDot && this.world.lineClear(p.pos, t.position);
	}

	// Homing, in fixed ticks (see HOMING_TICK).
	_steer(p, dt, enemies, ships) {
		p.tickTime = (p.tickTime ?? 0) + dt;
		while (p.tickTime >= HOMING_TICK) {
			p.tickTime -= HOMING_TICK;
			this._homingTick(p, HOMING_TICK, enemies, ships);
		}
	}

	_homingTick(p, dt, enemies, ships) {
		p.ticks = (p.ticks ?? 0) + 1;
		if (p.homing && !this._trackable(p, p.homing, TRACK_DOT)) p.homing = false; // lost: looking again
		if (!p.homing && p.ticks % ACQUIRE_EVERY === 0) {
			// A robot's: the nearest ship it can follow; a ship's: the robot (in anarchy, or
			// other ship) nearest its nose.
			let near = null;
			if (p.owner === 'enemy') for (const s of ships) {
				const d = p.pos.distanceTo(s.position);
				if (d <= ACQUIRE_RANGE && (!near || d < p.pos.distanceTo(near.position)) && this._trackable(p, s, ACQUIRE_DOT)) near = s;
			}
			p.homing = (p.owner === 'enemy' ? near : enemies.bestTarget(p.pos, p.fwd, ACQUIRE_DOT, ACQUIRE_RANGE, p.ship)) || false;
		}
		const heading = _b.copy(p.vel).normalize();
		if (p.homing) {
			let speed = p.vel.length();
			if (speed + 1 < p.maxSpeed) speed = Math.min(p.maxSpeed, speed + p.maxSpeed / 2 * dt);
			const to = _a.subVectors(p.homing.position, p.pos).normalize();
			const err = Math.abs(1 - heading.dot(to));
			if (err > 1 / 8) p.life -= Math.min(err, 1 / 4) * 16 * dt;
			heading.addScaledVector(to, p.oriented ? 1 : 2).normalize();
			p.vel.copy(heading).multiplyScalar(speed);
		}
		if (p.oriented) p.fwd.addScaledVector(heading, NOSE_RATE * dt).normalize();
	}

	_impact(p, at, target, normal, ships, enemies) {
		const fx = this.effects, im = p.impact;
		const robot = target && !target.isShip ? target : null;
		if (p.children) this._burst(p, at, enemies, ships);
		if (!target && p.ship) enemies.noise(at, IMPACT_NOISE, p.ship, true); // (robots nearby turn to look)

		// Its explosion, from the weapon's data: the wall-hit vclip, or the
		// robot-hit one (a robot shows its own where it has one, unless the
		// shot blows up anyway). A ship hit shows the original's player-hit
		// sparks instead, unless the shot blows up. Without data, a drawn burst.
		let shown = false, heard = false;
		if (im) {
			const shipHit = target?.isShip && !p.splash;
			const clip = shipHit ? PLAYER_HIT_CLIP : target ? (robot?.def?.hitClip != null && !p.splash ? null : im.robotClip) : im.wallClip;
			if (clip !== null) shown = fx.playClip(clip, at, shipHit ? PLAYER_HIT_SIZE : im.size);
			const sound = target ? im.robotSound : im.wallSound;
			if (sound && !(robot?.def?.hitSound && !p.splash)) { this.sfx.playFile(sound, at); heard = true; }
		}

		if (p.splash) {
			if (!shown) fx.playClip(0, at, im?.size || 5); // (the usual explosion, if its own isn't loaded)
			if (!heard) this.sfx.play('explode', at);
			fx.flash(at, 0xffaa66, 1500, 0.3);
			// What it hit takes its full strength; everything else in reach,
			// less the further from the blast. Ships' blasts hurt every ship
			// (the one that fired too); robots' missiles don't hurt robots.
			if (target?.isShip) target.damage(p.damage, true, p.ship ?? (p.owner === 'enemy' ? ROBOT : null));
			else if (target) target.damage(p.damage, _push.copy(p.vel).multiplyScalar(p.mass), at, p.ship, p.weapon);
			this._splash(at, p.damage, p.splash, ships, p.owner === 'player' ? enemies : null, target, p.ship ?? (p.owner === 'enemy' ? ROBOT : null));
			return;
		}
		if (target) {
			if (target.isShip) target.damage(p.damage, true, p.ship ?? (p.owner === 'enemy' ? ROBOT : null));
			else target.damage(p.damage, _push.copy(p.vel).multiplyScalar(p.mass), at, p.ship, p.weapon);
			if (!shown && !robot?.def?.hitClip) fx.sparks(at, null, p.color, 6, 30);
			fx.flash(at, p.color, 300, 0.15);
			if (!heard && (target.isShip || !target.def?.hitSound)) this.sfx.play('hit', at);
		} else {
			if (!shown) fx.sparks(at, normal, p.color, 7, 35);
			fx.flash(at, p.color, 250, 0.12);
		}
	}

	// Splash damage around `at`: `damage` at the blast, falling to nothing at
	// `radius` (measured to each one's centre, as the original), for the
	// `ships` and the robots in `enemies` (if given) that the blast can reach
	// (bombs are left be, so each one dropped can stop a missile);
	// `skip` is spared (it took the direct hit). `by`: the ship whose shot it was.
	_splash(at, damage, radius, ships, enemies, skip, by = null) {
		const hurts = o => {
			const d = o.position.distanceTo(at);
			return d < radius && this.world.lineClear(at, o.position) ? damage * (1 - d / radius) : 0;
		};
		for (const s of ships) {
			if (!s.alive || s === skip) continue;
			const n = hurts(s);
			if (n > 0) s.damage(n, true, by);
		}
		for (const e of enemies?.list || []) {
			if (e.dead || e === skip) continue;
			const n = hurts(e);
			if (n > 0) e.damage(n, null, null, by);
		}
	}

	// A shot going off on a volatile wall (lava): a blast that hurts
	// everything around it, robots and ships alike.
	_volatile(p, at, ships, enemies) {
		const size = (p.impact?.size ?? 2) + VOLATILE_SIZE;
		this.effects.playClip(VOLATILE_CLIP, at, size);
		this.sfx.play('explode', at);
		this._splash(at, p.damage / 4 + VOLATILE_DAMAGE, p.splash + VOLATILE_RADIUS, ships, enemies, null, p.ship);
	}

	// A smart missile going off, as the original's: up to BURST_TARGETS
	// targets within BURST_RANGE that it can see, in any direction (robots
	// for a ship's; for a robot's, the ships that aren't cloaked). Each
	// child picks one at random and flies at it, off by up to BURST_NOISE
	// (normalize(toward + BURST_NOISE * a random direction)); with none,
	// they fly off every which way.
	_burst(p, at, enemies, ships) {
		const { stats, count } = p.children;
		if (!stats) return;
		const sees = t => t.position.distanceTo(at) < BURST_RANGE && this.world.lineClear(at, t.position);
		const near = (p.owner === 'enemy'
			? ships.filter(s => s.alive && !s.cloaked && sees(s))
			: [...enemies.list.filter(e => !e.dead && sees(e)),
				...(enemies.anarchy ? ships.filter(s => s !== p.ship && s.alive && !s.cloaked && sees(s)) : [])]).slice(0, BURST_TARGETS);
		for (let k = 0; k < count; k++) {
			const target = near.length ? near[Math.floor(this.rand() * near.length)] : false;
			const dir = randomUnit(new THREE.Vector3(), this.rand);
			if (target) dir.multiplyScalar(BURST_NOISE).add(_b.subVectors(target.position, at).normalize()).normalize();
			const c = this.fireWeapon(stats, at, dir, { target, owner: p.owner, ship: p.ship, lag: p.lag });
			// A blob: slow at first, bouncing while it flies straight (see BLOB_START).
			c.blob = true;
			c.vel.multiplyScalar(stats.thrust > 0 ? BLOB_START / 2 : BLOB_START);
		}
	}

	_remove(i) {
		const p = this.list[i];
		this.scene.remove(p.object);
		this.effects.untrack(p.light);
		this.list.splice(i, 1);
	}

	clear() {
		for (let i = this.list.length - 1; i >= 0; i--) this._remove(i);
	}
}

// Distance along unit ray d from o to sphere (c, r); -1 on miss.
// If o starts inside the sphere, returns 0.
function raySphere(o, d, c, r) {
	const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
	const b = ox * d.x + oy * d.y + oz * d.z;
	const cc = ox * ox + oy * oy + oz * oz - r * r;
	if (cc <= 0) return 0;
	if (b > 0) return -1;
	const disc = b * b - cc;
	if (disc < 0) return -1;
	return -b - Math.sqrt(disc);
}

// The player's guns. setData() gives it the weapons (a Map of weapon id ->
// weaponStats, with models) and the ship's gun points before it can fire.
// What the ship has is on the player: primaries (owned, by PRIMARIES
// index), secondary (counts, by SECONDARIES index), laserLevel (1-4),
// quad, vulcanAmmo.
export class Arsenal {
	constructor(projectiles, effects, sfx) {
		this.projectiles = projectiles; this.effects = effects; this.sfx = sfx; // (sfx: its ship's)
		this.weapons = new Map();
		this.guns = [];
		this.onMessage = null; // (text) for "you don't have that" and the like
		this.rand = Math.random; // (the room's: the fusion cannon's jostling, flares' lives)
		this.reset();
	}

	setData(weapons, gunPoints) {
		this.weapons = weapons;
		// Ship-relative, in the camera's axes: Descent's +z (forward) is -z here.
		this.guns = (gunPoints || []).map(p => new THREE.Vector3(p[0], p[1], -p[2]));
	}

	reset() {
		this.primary = 0;
		this.secondary = 0;
		this.cooldown = 0;
		this.missileCooldown = 0;
		this.flareCooldown = 0;
		this.missileHold = false; // the secondary button is being held down to keep firing
		this.missileGun = 0;
		this.spreadTurn = false;
		this.charge = -1; // fusion charge in seconds; -1 when not charging
		this.lockTarget = null;
		this.firedThisFrame = false;
	}

	// The weapon a primary slot fires now (the laser's depends on its level).
	primaryStats(i, player) {
		const w = PRIMARIES[i];
		return this.weapons.get(i === 0 ? Math.min(LASER_LEVELS, player.laserLevel || 1) - 1 : w.weapon) || null;
	}

	// Picks a primary or secondary slot, if the ship has it.
	select(kind, i, player) {
		if (kind === 'primary') {
			if (!player.primaries?.[i]) { this.sfx.play('empty'); this.onMessage?.(`NO ${PRIMARIES[i].name}`); return; }
			if (this.primary !== i) { this.primary = i; this.charge = -1; player.charging = false; this.sfx.play('switch'); }
		} else {
			if (!(player.secondary?.[i] > 0)) { this.sfx.play('empty'); this.onMessage?.(`NO ${SECONDARIES[i].name}`); return; }
			if (this.secondary !== i) { this.secondary = i; this.sfx.play('switch2'); }
		}
	}

	// One step. `cmd`: the step's controls (main.js readCommand): fire and
	// missile (held), firePress and missilePress (pressed since the last
	// step), flare (pressed: 1 by key, 2 by the middle button), bomb, and
	// select (a weapon key pressed: PRIMARIES then SECONDARIES; -1 none).
	update(dt, cmd, player, enemies) {
		this.cooldown -= dt;
		this.missileCooldown -= dt;
		this.flareCooldown -= dt;
		this.firedThisFrame = false;
		if (cmd.select >= 0) {
			const p = cmd.select < PRIMARIES.length;
			this.select(p ? 'primary' : 'secondary', p ? cmd.select : cmd.select - PRIMARIES.length, player);
		}

		// Homing secondaries lock on to the robot (in anarchy, or ship) in the sights.
		const sec = this.weapons.get(SECONDARIES[this.secondary].weapon);
		this.lockTarget = player.alive && sec?.homing ? enemies.bestTarget(player.position, player.forward(_d), 0.93, 200, player) : null;
		if (!player.alive) { this.charge = -1; player.charging = false; return; }

		const w = PRIMARIES[this.primary];
		const s = this.primaryStats(this.primary, player);
		const want = cmd.fire;
		if (s && w.charge) this._fusion(dt, want, cmd.firePress, w, s, player);
		else if (s && want && this.cooldown <= 0) {
			const short = w.ammo ? player.vulcanAmmo < s.ammo : player.energy - ENERGY_KEPT < s.energy;
			if (short) {
				if (cmd.firePress) this.sfx.play('empty');
			} else {
				if (w.ammo) player.vulcanAmmo -= s.ammo; else player.energy -= s.energy;
				this.cooldown = s.wait;
				this._firePrimary(w, s, player);
			}
		}

		// Flares: middle button, G or numpad 5; one per click, every fire_wait at most.
		if (cmd.flare) this._fireFlare(player, cmd.flare === 2);

		// Num Lock drops a proximity bomb, whichever secondary is selected.
		if (cmd.bomb && this.missileCooldown <= 0) {
			const b = PROXIMITY, bs = this.weapons.get(SECONDARIES[b].weapon);
			if (player.secondary[b] > 0 && bs) {
				player.setSecondary(b, player.secondary[b] - 1);
				this.missileCooldown = bs.wait;
				this._fireSecondary(SECONDARIES[b], bs, player);
				if (this.secondary === b) this._nextSecondary(player);
			} else this.sfx.play('empty');
		}

		// Secondaries: right button, or K. Held down, it keeps
		// firing, one every fire_wait. Running out ends the hold, so the next
		// kind (selected automatically) waits for a new press.
		const missilePress = cmd.missilePress;
		const missileDown = cmd.missile;
		if (missilePress) this.missileHold = true;
		const wantMissile = this.missileHold && (missileDown || missilePress); // a click shorter than a frame still fires
		if (!missileDown) this.missileHold = false;
		if (wantMissile && this.missileCooldown <= 0) {
			const i = this.secondary;
			if (!(player.secondary[i] > 0) || !sec) {
				if (missilePress) this.sfx.play('empty');
				this.missileHold = false;
			} else {
				player.setSecondary(i, player.secondary[i] - 1);
				// The next one is due fire_wait later. While held, that's counted
				// from when this one was due (at most a frame ago), so held fire
				// keeps the data's rate.
				this.missileCooldown = sec.wait + (missilePress ? 0 : Math.max(this.missileCooldown, -dt));
				this._fireSecondary(SECONDARIES[i], sec, player);
				if (player.secondary[i] <= 0) this._nextSecondary(player); // held fire carries on with the next kind
			}
		}
	}

	// Out of the selected kind: on to the next lower kind the ship has (or,
	// with none lower, the next higher); never to proximity bombs.
	_nextSecondary(player) {
		if (player.secondary[this.secondary] > 0) return;
		const has = j => j !== PROXIMITY && player.secondary[j] > 0, at = this.secondary;
		let next = -1;
		for (let j = at - 1; j >= 0 && next < 0; j--) if (has(j)) next = j;
		for (let j = at + 1; j < SECONDARIES.length && next < 0; j++) if (has(j)) next = j;
		if (next >= 0) this.secondary = next;
	}

	// Fusion: holding the trigger charges it (draining energy); letting go
	// fires, harder the longer it charged.
	_fusion(dt, want, press, w, s, player) {
		if (want && this.charge < 0 && this.cooldown <= 0) {
			if (player.energy - ENERGY_KEPT < FUSION_START) { if (press) this.sfx.play('empty'); return; }
			player.energy -= FUSION_START;
			this.charge = 0;
			this.fusionTick = 0;
		}
		player.charging = this.charge >= 0;
		if (this.charge < 0) return;
		if (want && player.energy > ENERGY_KEPT) {
			this.charge += dt;
			player.energy = Math.max(ENERGY_KEPT, player.energy - FUSION_DRAIN * dt);
			this.fusionTick -= dt;
			if (this.fusionTick <= 0) {
				const rand = this.rand;
				this.fusionTick = FUSION_TICK[0] + rand() * (FUSION_TICK[1] - FUSION_TICK[0]);
				const over = this.charge >= FUSION_SAFE;
				if ((this.fusionBeat = !this.fusionBeat)) this.sfx.playId(over ? SOUND_FUSION_OVERCHARGE : SOUND_FUSION_WARMUP); // every other tick
				if (over) player.damage(rand() * FUSION_BURN, false);
				_d.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
				player.velocity.addScaledVector(_d, over ? FUSION_BUMP * this.charge : FUSION_BUMP);
				player.jolt(FUSION_JOLT, 1, 0, 1); // (pitch and roll)
			}
			if (player.energy > ENERGY_KEPT) return;
		}
		// Let go, or out of energy: fire, and the kick.
		this.cooldown = s.wait;
		this._firePrimary(w, s, player, fusionMultiplier(this.charge));
		this._recoil(w, player, player.forward(_d));
		this.charge = -1;
		player.charging = false;
	}

	// Where gun `g` is now, in the world. Pressed against a wall, a gun fires
	// from the hull centre so shots can't start behind it.
	_muzzle(player, g, out) {
		const local = this.guns[g];
		if (local) out.copy(local); else out.set(0, -1, -1.5);
		out.applyQuaternion(player.quaternion).add(player.position);
		if (!this.projectiles.world.lineClear(player.position, out)) out.copy(player.position);
		return out;
	}

	_firePrimary(w, s, player, damageScale = 1) {
		const fwd = player.forward(new THREE.Vector3());
		const guns = w === PRIMARIES[0] && player.quad ? [0, 1, 2, 3] : w.guns;
		// Spreadfire: a fan of three, turning between horizontal and vertical.
		const dirs = [fwd];
		if (w.spread) {
			this.spreadTurn = !this.spreadTurn;
			const across = new THREE.Vector3(this.spreadTurn ? 1 : 0, this.spreadTurn ? 0 : 1, 0).applyQuaternion(player.quaternion);
			dirs.push(fwd.clone().addScaledVector(across, w.spread).normalize(), fwd.clone().addScaledVector(across, -w.spread).normalize());
		}
		for (const g of guns) {
			const pos = this._muzzle(player, g, new THREE.Vector3());
			for (const dir of dirs) this.projectiles.fireWeapon(s, pos, dir, { damageScale, ship: player });
			this._flash(s, pos);
		}
		this._fired(s, player.position);
	}

	_fireSecondary(w, s, player) {
		const g = w.guns.length > 1 ? w.guns[this.missileGun++ % w.guns.length] : w.guns[0]; // (a pair alternates; the centre gun doesn't turn it)
		const pos = this._muzzle(player, g, new THREE.Vector3());
		const fwd = player.forward(new THREE.Vector3());
		if (w.proximity) {
			// Dropped at the ship's speed (the data gives it none), forward or
			// back as the ship's moving, as the original's; drag slows it.
			const v = player.velocity, speed = v.length() * Math.sign(v.dot(fwd));
			this.projectiles.fireWeapon({ ...s, speed, proximity: true }, pos, fwd, { ship: player });
		} else {
			const children = w.children ? { stats: this.weapons.get(w.children.weapon), count: w.children.count } : null;
			this.projectiles.fireWeapon({ ...s, children }, pos, fwd, { target: this.lockTarget || false, ship: player });
		}
		this._flash(s, pos);
		this._fired(s, pos);
		this._recoil(w, player, fwd);
	}

	// Weapon `w`'s kick, if it has one (recoil: PRIMARIES, SECONDARIES), the ship facing `fwd`.
	_recoil(w, player, fwd) {
		if (!w.recoil) return;
		player.velocity.addScaledVector(fwd, -w.recoil);
		player.jolt(w.recoilSpin || 0);
	}

	_fireFlare(player, clicked) {
		const s = this.weapons.get(FLARE.weapon);
		if (!s || this.flareCooldown > 0) return;
		if (player.energy - ENERGY_KEPT < s.energy) { if (clicked) this.sfx.play('empty'); return; }
		player.energy -= s.energy;
		this.flareCooldown = FLARE.wait;
		const pos = this._muzzle(player, FLARE.guns[0], new THREE.Vector3());
		const life = s.life + FLARE_EXTRA[0] + this.rand() * (FLARE_EXTRA[1] - FLARE_EXTRA[0]);
		this.projectiles.fireWeapon({ ...s, stick: true, life }, pos, player.forward(new THREE.Vector3()), { ship: player });
		this._flash(s, pos);
		this._fired(s, pos);
	}

	// Fired weapon `s`: its sound at `at`, and robots hear it (room.js _fly).
	_fired(s, at) {
		if (s.sound) this.sfx.playFile(s.sound, at);
		this.firedThisFrame = true;
	}

	// Muzzle flash: a little light at the gun.
	_flash(s, pos) {
		if (s.light > 0) this.effects.flash(pos, 0xffddaa, 120 * s.light, 0.08);
	}
}

// A random direction (uniform over the sphere), into `out`.
function randomUnit(out, rand) {
	const z = rand() * 2 - 1, a = rand() * Math.PI * 2, r = Math.sqrt(1 - z * z);
	return out.set(r * Math.cos(a), r * Math.sin(a), z);
}
