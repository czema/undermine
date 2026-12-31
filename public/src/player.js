// Six-degrees-of-freedom ship. Its flight runs in the game's fixed steps,
// from each step's command (update); its turning is the client's own, each
// frame (turn). The camera follows it (main.js placeCamera).
import * as THREE from 'three';
import { SEG_ENERGY } from './level.js';
import { slide } from './collision.js';

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3();

// Energy centers (segments flagged SEG_ENERGY) refill energy up to this,
// at this many units per second, while the ship is inside.
const ENERGY_CENTER_MAX = 100;
const ENERGY_CENTER_RATE = 25;
// The afterburner (boost) takes this much energy a second, and needs some.
const BOOST_ENERGY = 2;
// Hitting a wall faster than this (units per second, into the wall) makes a
// noise robots can hear (see bumped), cloaked or not.
const BUMP_SPEED = 5;
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

// How fast turning knocked into the ship (spin) dies away, per second.
const SPIN_DRAG = 4;
// A cloak fades in over its first CLOAK_RAMP seconds and out over its last
// (its end sound starts then).
export const CLOAK_RAMP = 2;

// Turning on the keys: TURN_SHARE of player_ship's turning rate, which the
// keys' turning closes on at TURN_SPIN_UP per second.
const TURN_SHARE = 0.31, TURN_SPIN_UP = 5;
// The idle bob (player_ship.wiggle): up and down once every BOB_PERIOD
// seconds, adding wiggle x BOB_PUSH units per second of speed at the most.
const BOB_PERIOD = 1, BOB_PUSH = 18;

// While touching lava its hiss plays every this many seconds (about its length).
const LAVA_SOUND_EVERY = 1.2;

// Lava (the worst damaging wall among triangles `tris`) touched for `dt`
// seconds: the damage it does to `o`, a ship or robot, hissing at `at` (none:
// the ship's own) every LAVA_SOUND_EVERY seconds at most.
export function lavaBurn(world, tris, dt, o, sfx, at) {
	o.lavaSfx = Math.max(0, (o.lavaSfx ?? 0) - dt);
	const burn = world.damageOf(tris) * dt;
	if (burn > 0 && o.lavaSfx === 0) { sfx?.play('lava', at); o.lavaSfx = LAVA_SOUND_EVERY; }
	return burn;
}

// The data's drag (the fraction of speed lost each 1/64 s step) as a rate:
// speed falls by exp(-rate x seconds).
export const dragRate = drag => -64 * Math.log(1 - drag);

// The flight controls, shared with the automap's view. steer turns `q` with
// the mouse and keys (`turn`: the keys' turning, smoothed, kept between
// frames; `extra`: more turning, radians per second about each axis).
// `rate`: the keys' top turning speed (radians per second). Keys: numpad
// 8/2 pitch down/up, 4/6 yaw left/right, 7/9 (and Q/E) roll left/right.
export function steer(q, input, turn, dt, sensitivity, invertY, rate, extra = ZERO) {
	const ramp = 1 - Math.exp(-TURN_SPIN_UP * dt);
	turn.x += (input.axis('Numpad8', 'Numpad2') * rate - turn.x) * ramp;
	turn.y += (input.axis('Numpad6', 'Numpad4') * rate - turn.y) * ramp;
	turn.z += (rollInput(input) * rate - turn.z) * ramp;
	const pitch = input.mouseDY * sensitivity * (invertY ? 1 : -1) + (turn.x + extra.x) * dt;
	const yaw = -input.mouseDX * sensitivity + (turn.y + extra.y) * dt;
	q.multiply(_q.setFromAxisAngle(Y, yaw));
	q.multiply(_q.setFromAxisAngle(X, pitch));
	q.multiply(_q.setFromAxisAngle(Z, (turn.z + extra.z) * dt));
	q.normalize();
}
const rollInput = input => input.axis('KeyE', 'KeyQ') || input.axis('Numpad9', 'Numpad7');
// The thrust asked for, in ship space (at most 1 long), into `out`. Keys:
// W/S or numpad 0/. forward/back, A/D or numpad 1/3 left/right, Space/C,
// or numpad +/Enter up/down.
export function thrustInput(input, out) {
	out.set(input.axis('KeyA', 'KeyD') || input.axis('Numpad1', 'Numpad3'),
		input.axis('KeyC', 'Space') || input.axis('NumpadEnter', 'NumpadAdd'),
		input.axis('KeyW', 'KeyS') || input.axis('Numpad0', 'NumpadDecimal'));
	return out.lengthSq() > 1 ? out.normalize() : out;
}
export const boosting = input => input.down('ShiftLeft') || input.down('ShiftRight');
const ZERO = new THREE.Vector3();

// Turns quaternion `q` to face along `forward` with its top toward `up`
// (vectors) as nearly as it can: a model's front is its +z (the camera
// looks down its -z: give it the way back). As it was if they're parallel.
const _fx = new THREE.Vector3(), _fy = new THREE.Vector3(), _fz = new THREE.Vector3(), _m4 = new THREE.Matrix4();
export function faceAlong(q, forward, up) {
	const z = _fz.copy(forward).normalize(), x = _fx.crossVectors(up, z);
	if (x.lengthSq() < 1e-12) return q;
	x.normalize();
	return q.setFromRotationMatrix(_m4.makeBasis(x, _fy.crossVectors(z, x), z));
}

// What a robot's shot or claw gives as `by` (Player.damage): any robot.
export const ROBOT = Object.freeze({ robot: true });

export class Player {
	constructor() {
		this.position = new THREE.Vector3();
		this.quaternion = new THREE.Quaternion();
		this.velocity = new THREE.Vector3();
		this.flown = 0; // seconds of flight (the idle bob's clock)
		this.turnRate = new THREE.Vector3(); // keyboard pitch/yaw/roll, smoothed
		// Turning knocked into the ship (the fusion cannon), radians per second
		// about its pitch, yaw and roll axes; it dies away (SPIN_DRAG).
		this.spin = new THREE.Vector3();
		this.charging = false; // charging the fusion cannon (no energy trickle meanwhile)
		this.thrusting = false; // thrust asked for this step (online, others see its engines glow: net/mirror.js)
		this.boosting = false;  // and with the afterburner
		// radius, mass, thrust, drag, turnMax, wiggle and deathClip come from
		// gamedata (setShip).
		this.mouseSensitivity = 0.00115;
		this.invertY = false;
		this.level = null; // set by the game
		// Set by the room (room.js): its id there, its sounds (Sfx; those
		// without a place are its own), hud (its pilot's: message and flash)
		// and keys (shared by the room's ships). score: points so far;
		// kills (ships destroyed) and deaths, this level's and the room's;
		// robots destroyed and hostages rescued, the room's.
		this.id = 0;
		this.sfx = null;
		this.hud = null;
		this.keys = new Set();
		this.score = 0;
		this.kills = this.deaths = this.totalKills = this.totalDeaths = this.robots = this.rescued = 0;
		// Online, the page's own ship: it flies here ahead of the server, but
		// only the server hurts it (net/online.js).
		this.predicted = false;
		this.reset([0, 0, 0]);
		this._normals = [];
		this._tris = [];
	}

	// The ship's handling and size from gamedata.json (player_ship and its
	// model). player_ship's numbers are for physics run in steps of 1/64 s:
	// each step adds thrust / mass to the speed (or turning), then takes the
	// fraction `drag` off it. The same per second: a drag of dragRate(drag)
	// and a top speed of (thrust / mass)(1 - drag) / drag. Turning is in
	// turns per second.
	setShip(gd) {
		const s = gd.player_ship, keep = 1 - s.drag;
		const top = thrust => thrust / s.mass * keep / s.drag;
		this.radius = gd.models[s.model].radius;
		this.mass = s.mass;
		this.drag = dragRate(s.drag);
		this.thrust = top(s.max_thrust) * this.drag; // top speed = thrust / drag
		this.turnMax = top(s.max_rotthrust) * 2 * Math.PI * TURN_SHARE;
		this.wiggle = s.wiggle;
		this.deathClip = s.explosion_vclip;
	}

	reset(pos) {
		this.position.set(pos[0], pos[1], pos[2]);
		this.quaternion.identity();
		this.velocity.set(0, 0, 0);
		this.turnRate.set(0, 0, 0);
		this.spin.set(0, 0, 0);
		this.charging = false;
		this.segment = this.level ? this.level.segmentAt(pos[0], pos[1], pos[2]) : -1;
		this.shields = 100;
		this.energy = 100;
		// Weapons: owned primaries and secondary counts, by slot (see PRIMARIES
		// and SECONDARIES in weapons.js). A new ship has the laser and 6
		// concussion missiles.
		this.primaries = [true, false, false, false, false];
		this.secondary = [6, 0, 0, 0, 0];
		this.laserLevel = 1;
		this.quad = false;
		this.vulcanAmmo = 0;
		this.alive = true;
		this.blown = false; // (destroyed, it tumbles a while, then blows up: room.js)
		this.hurtTimer = 0;
		this.invuln = 1.5;
		// Powerups: seconds of cloak and invulnerability left. powerSounds
		// ({ cloakOff, invulnerableOff }: sound files) are set by the room.
		this.cloak = 0;
		this.invulnerable = 0;
		this.bumped = false; // hit a wall this frame (robots hear it)
		this._hazardSfx = 0; // throttles the refuel sound (lava's: lavaBurn)
		this.hostages = 0;   // on board
		this.exited = false; // out through the exit (room.js)
		this.secretExit = false; // and that exit was the secret one
		this.lastSeg = -1;   // the segment it was in (the triggers it flies through: doors.js)
		this.homingWarn = 0; // (weapons.js)
	}

	get isShip() { return true; }

	// A new ship at a player start (level.start, or one of level.starts),
	// facing its way. `level` must be set.
	startAt(start) {
		this.reset(start.position);
		const f = start.facing;
		if (f) faceAlong(this.quaternion, _v.fromArray(f.forward).negate(), _up.fromArray(f.up));
	}

	forward(out) { return out.set(0, 0, -1).applyQuaternion(this.quaternion); }

	// Robots can't see a cloaked ship (they can still hear it).
	get cloaked() { return this.cloak > 0; }

	// A random knock to the ship's turning: up to `amount` radians per second
	// either way about its pitch, yaw and roll axes (times x, y, z).
	jolt(amount, x = 1, y = 1, z = 1) {
		this.spin.x += (Math.random() * 2 - 1) * amount * x;
		this.spin.y += (Math.random() * 2 - 1) * amount * y;
		this.spin.z += (Math.random() * 2 - 1) * amount * z;
	}

	// `sound`: the ship's hurt sound (not for lava and scraping); `by`: the
	// ship whose shot it was, or ROBOT (killedBy, if it's destroyed).
	damage(amount, sound = true, by = null) {
		if (!this.alive || this.invuln > 0 || this.invulnerable > 0 || this.god || this.predicted) return;
		this.shields -= amount;
		this.hurtTimer = 0.35;
		if (sound) this.sfx?.play('hurt');
		if (this.shields <= 0) { this.shields = 0; this.alive = false; this.killedBy = by; }
	}

	// Turning, each frame while the ship is under control: the mouse is
	// direct, the keys ramp up for precision, and turning knocked into it
	// (spin) dies away.
	turn(dt, input) {
		steer(this.quaternion, input, this.turnRate, dt, this.mouseSensitivity, this.invertY, this.turnMax, this.spin);
		this.spin.multiplyScalar(Math.exp(-SPIN_DRAG * dt));
	}

	// One step of flight. `cmd`: the step's controls (main.js readCommand):
	// thrust ([x, y, z] in ship space, at most 1 long) and boost; noclip and god
	// (debug: through walls, nothing hurts it); online also q, the way the pilot had the ship turned
	// ([x, y, z, w]).
	update(dt, cmd, world, sfx) {
		this.noclip = !!cmd.noclip;
		this.god = !!cmd.god;
		this.thrusting = this.alive && cmd.thrust.some(t => t !== 0);
		const boost = this.boosting = this.thrusting && !!cmd.boost && this.energy > 0;
		this.hurtTimer = Math.max(0, this.hurtTimer - dt);
		this._hazardSfx = Math.max(0, this._hazardSfx - dt);
		this.invuln = Math.max(0, this.invuln - dt);
		this.bumped = false;
		// Cloak and invulnerability run out, each with its sound (the cloak's
		// as it starts fading, CLOAK_RAMP seconds before).
		for (const [k, off, at] of [['cloak', 'cloakOff', CLOAK_RAMP], ['invulnerable', 'invulnerableOff', 0]]) {
			if (!(this[k] > 0)) continue;
			const was = this[k];
			this[k] = Math.max(0, was - dt);
			if (was > at && this[k] <= at && this.alive && this.powerSounds?.[off]) sfx?.playFile(this.powerSounds[off], this.position);
		}
		if (!this.alive) {
			// Drift and tumble.
			this.velocity.multiplyScalar(Math.exp(-0.8 * dt));
			_q.setFromAxisAngle(_v.set(0.3, 1, 0.5).normalize(), dt * 1.5);
			this.quaternion.multiply(_q);
			this._move(dt, world, null, 0);
			return;
		}

		if (cmd.q) this.quaternion.fromArray(cmd.q);
		// Thrust in ship space.
		this.flown += dt;
		_v.fromArray(cmd.thrust).applyQuaternion(this.quaternion).multiplyScalar(this.thrust * (boost ? 1.6 : 1) * dt);
		if (boost) this.energy = Math.max(0, this.energy - BOOST_ENERGY * dt);
		this.velocity.add(_v);
		// With no thrust asked for, the ship bobs up and down (BOB_PERIOD).
		if (_v.lengthSq() === 0) this.velocity.addScaledVector(_up.set(0, 1, 0).applyQuaternion(this.quaternion),
			this.wiggle * BOB_PUSH * Math.sin(this.flown * 2 * Math.PI / BOB_PERIOD) * dt);
		this.velocity.multiplyScalar(Math.exp(-this.drag * dt));

		this._move(dt, world, sfx, dt);
		this._energyCenter(dt, sfx);

		// Slow passive energy trickle so you are never completely stuck (not
		// while the afterburner's asked for: it would run on the trickle).
		if (this.energy < 25 && !this.charging && !(this.thrusting && cmd.boost)) this.energy = Math.min(25, this.energy + 1.5 * dt);
	}

	// Inside an energy center: top energy up to ENERGY_CENTER_MAX.
	_energyCenter(dt, sfx) {
		if (!this.level || this.energy >= ENERGY_CENTER_MAX) return;
		const seg = this.segment;
		if (seg < 0 || this.level.segments[seg].special !== SEG_ENERGY) return;
		this.energy = Math.min(ENERGY_CENTER_MAX, this.energy + ENERGY_CENTER_RATE * dt);
		if (this._hazardSfx === 0) { sfx?.play('refuel'); this._hazardSfx = 0.25; }
	}

	// `hurtDt`: seconds of contact to charge against damaging walls (lava);
	// 0 while the ship is already destroyed.
	_move(dt, world, sfx, hurtDt) {
		const n = this._normals, tris = this._tris;
		n.length = 0; tris.length = 0;
		const v = this.velocity;
		if (this.noclip) {
			// Debug: fly through walls (no pushing, scraping or lava).
			this.position.addScaledVector(v, dt);
			if (this.level) this.segment = this.level.trackSegment(this.segment, this.position.x, this.position.y, this.position.z);
			return;
		}
		world.moveSphere(this.position, v.x * dt, v.y * dt, v.z * dt, this.radius, n, tris);
		if (this.level) this.segment = this.level.trackSegment(this.segment, this.position.x, this.position.y, this.position.z);

		// Damaging walls: the worst one touched this frame, per second of contact.
		const burn = hurtDt > 0 ? lavaBurn(world, tris, hurtDt, this, sfx) : 0;
		if (burn > 0) this.damage(burn, false);
		// Off the walls, with a small bounce.
		const worst = slide(v, n, 1.25);
		if (worst > BUMP_SPEED) this.bumped = true;
		if (worst > 55 && hurtDt > 0) {
			sfx?.play('scrape');
			this.damage((worst - 55) * 0.08, false);
		}
	}
}
