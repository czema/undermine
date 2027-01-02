// Materialization centres (robotmaker segments; level.matcens), as the
// original's. None makes anything until its condition coming on pulls
// trigger() (the room's _reconcile). It then runs for 30 - 2 x difficulty
// seconds, or until it has made difficulty + 3 robots (its capacity), and
// can be switched on LIVES times in all.
//
// While on, it makes a robot every few seconds, sooner the closer the
// nearest ship is (_waitTime). Each starts with the materialize clip
// (MORPH_CLIP) at the segment's centre; half way through, the robot appears
// there, facing that ship, and goes after it.
//
// It waits while the level has its placed robots + EXTRA_ROBOTS alive, or
// while more than its capacity of its own are. Anything in the segment when a
// robot is due is hurt and pushed toward an opening, and the robot waits.
import * as THREE from 'three';
import { centroid } from './levelutil.js';

const LIVES = 3;
const EXTRA_ROBOTS = 15;
const GEN_TIME = 5;
// gamedata.json vclips: the materialize clip (shown radius 10) and the
// clip where the ship is hit (radius 5).
export const MORPH_CLIP = 10, PLAYER_HIT_CLIP = 1;
const MORPH_SIZE = 10;
export const PLAYER_HIT_SIZE = 5; // (the original's: a ship hit, by a shot too (weapons.js))
// Pushes on what's in the way (a force; speed gained = force / mass).
const ROBOT_PUSH = 8, SHIP_PUSH = 64;
const ROBOT_HURT = 1, SHIP_HURT = 4;
// The light an active matcen gives off: the original's 8, in the units of
// robots' and powerups' lighting (main.js).
export const MATCEN_LIGHT = 8;

const _v = new THREE.Vector3(), _c = new THREE.Vector3();

export class Matcens {
	constructor(level, enemies, effects, sfx, rand) {
		Object.assign(this, { level, enemies, effects, sfx, rand });
		// Robots alive at once, at most.
		this.maxRobots = level.spawns.length + EXTRA_ROBOTS;
		this.list = level.matcens.map(m => ({
			...m, center: new THREE.Vector3().fromArray(level.segments[m.segment].center),
			lives: LIVES, on: false, left: 0, capacity: 0, timer: 0, wait: 0, materializing: false,
		}));
		this.bySegment = new Map(this.list.map(m => [m.segment, m]));
	}

	// A matcen trigger linked to `segment`: switch its matcen on.
	trigger(segment) {
		const m = this.bySegment.get(segment);
		if (!m || m.on || m.lives <= 0) return;
		m.lives--;
		m.on = true;
		m.left = 30 - 2 * this.enemies.difficulty;
		m.capacity = this.enemies.difficulty + 3;
		m.materializing = false;
		m.timer = 0;
		m.wait = 0; // the first robot comes at once
	}

	// Matcens on now (the page lights them).
	active() { return this.list.filter(m => m.on); }

	// `ships`: the room's ships in play (none: nothing is made).
	update(dt, ships) {
		for (const m of this.list) {
			if (!m.on) continue;
			m.left -= dt;
			if (m.left <= 0 && !m.materializing) { m.on = false; continue; } // (a clip under way still makes its robot)
			if (m.capacity <= 0 || !m.robots.length || !ships.length) continue;
			const robots = this.enemies.list.filter(e => !e.reactor && !e.dead);
			if (robots.length >= this.maxRobots) continue;
			m.timer += dt;
			const near = ships.reduce((a, s) => s.position.distanceTo(m.center) < a.position.distanceTo(m.center) ? s : a);
			if (m.materializing) {
				// Half way through the clip, the robot.
				if (m.timer < this._clipTime() / 2) continue;
				m.materializing = false;
				m.capacity--;
				m.timer = 0;
				m.wait = this._waitTime(m, near);
				const id = m.robots[Math.floor(this.rand() * m.robots.length)];
				const e = this.enemies.spawnMaterializing(m.center, id, m.segment, near);
				if (e) e.madeBy = m;
				continue;
			}
			if (m.timer < m.wait) continue;
			// Too many of its own about: try again in half the time.
			if (robots.filter(e => e.madeBy === m).length > m.capacity) { m.timer /= 2; continue; }
			// Anything in the way is hurt and pushed out.
			const inside = robots.find(e => e.segment === m.segment);
			const ship = ships.find(s => s.alive && s.segment === m.segment);
			if (inside || ship) {
				if (inside) this._pushOut(inside, m);
				else this._pushShipOut(ship, m);
				m.timer = m.wait / 2;
				continue;
			}
			this.effects.playClip(MORPH_CLIP, m.center, MORPH_SIZE);
			m.materializing = true;
			m.timer = 0;
		}
	}

	// Seconds between robots, by the ship's distance, as the original.
	_waitTime(m, player) {
		let t = m.center.distanceTo(player.position) / 64 + this.rand() + 2;
		if (t > GEN_TIME) t = GEN_TIME + this.rand() / 2;
		if (t < 2) t = 1.5 + this.rand();
		return t;
	}

	_clipTime() {
		const c = this.effects.clips.get(MORPH_CLIP);
		return c ? c.frames.length * c.frameTime : 1;
	}

	// Toward the centre of one of the segment's openings.
	_exitDir(m, from, out) {
		const seg = this.level.segments[m.segment];
		const k = seg.neighbors.findLastIndex(n => n >= 0);
		if (k < 0) return out.set(0, 0, 0);
		return out.subVectors(_c.fromArray(centroid(seg.sideCorners[k])), from).normalize();
	}

	_pushOut(e, m) {
		this._exitDir(m, e.position, _v);
		e.velocity.addScaledVector(_v, ROBOT_PUSH / e.def.mass);
		e.damage(ROBOT_HURT);
		this.sfx.play('hit', e.position);
	}

	_pushShipOut(player, m) {
		this._exitDir(m, player.position, _v);
		_v.x += (this.rand() - 0.5) / 2; _v.y += (this.rand() - 0.5) / 2; _v.z += (this.rand() - 0.5) / 2;
		player.velocity.addScaledVector(_v.normalize(), SHIP_PUSH / player.mass);
		player.damage(SHIP_HURT);
		this.effects.playClip(PLAYER_HIT_CLIP, player.position, PLAYER_HIT_SIZE);
	}
}
