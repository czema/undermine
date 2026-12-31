// A running level, stepped in fixed ticks: the ships, each flown by its
// pilot's commands, and the rest of the game: robots, shots, doors, matcens,
// pickups, the reactor and its countdown, the exit. Offline the page runs one
// (main.js); online the server runs one for each game (server/main.js), and
// the pages' own rooms only hold what they draw, filled in from the server's
// snapshots (mirror: net/mirror.js).
//
// What the room's systems draw and play goes to `env` (the page's scene,
// effects, sounds and HUD; on the server, recorders that send it on). Its
// randomness that matters to play is its own (rand, from the seed), so the
// same seed and commands play out the same; what's only seen may differ.
//
// The rules (RULES): co-op, against the robots, or anarchy, ship against
// ship, with no robots, matcens or hostages, and every door's key from the
// start (the level's keys and hostages are shields instead; a ship destroyed by another
// scores it 1). Offline (solo), a new ship after one is destroyed switches
// off the matcens and mends the robots left. Doors, keys, triggers and the countdown are shared; shields,
// energy, weapons, score and hostages are each ship's. Ships collide, and
// their shots and blasts hurt each other. A ship that flies out through the
// exit waits outside; the sector ends once a ship is out and none is still
// flying in the mine (ended), or when the mine blows.
//
// Co-op has a difficulty (robots.js DIFFICULTIES). Anarchy's own rules, the
// host's (minutes): the reactor can't be hurt for reactorSafe from the start
// (-1: ever); it's destroyed once the level has run for timeLimit (0: no
// limit), or once killLimit ships have been destroyed by others (0: none).
import * as THREE from 'three';
import { Player, ROBOT } from './player.js';
import { gameData, levelData, playableLevel, sectorOf } from './data.js';
import { levelCollision } from './collision.js';
import { mulberry32, powerupKind } from './levelutil.js';
import { loadNamedTextures, loadSpriteClip, loadClipFrames, loadFrameTexture } from './textures.js';
import { Projectiles, Arsenal, playerWeaponIds, weaponStats, VOLATILE_CLIP, PRIMARIES, SECONDARIES, LASER_LEVELS, VULCAN_MAX } from './weapons.js';
import { Enemies, Pickups, robotShots, dropPowerups, explosionClips, loadRobotModels, weaponModel, FIREBALL_CLIP } from './enemies.js';
import { Doors } from './doors.js';
import { WallEffects } from './walleffects.js';
import { BURSTS } from './particles.js'; // (their frames aren't drawn: not loaded)
import { Rocks } from './rock.js';
import { Matcens, MORPH_CLIP, PLAYER_HIT_CLIP } from './matcens.js';
import { DEFAULT_DIFFICULTY } from './robots.js';
import { KEYS } from './levelutil.js';

export const TICK = 1 / 60;
export const RULES = { coop: { ships: 4 }, anarchy: { ships: 8 } }; // (ships: at most, in a room)
// A ship flies one of its pilot's commands each tick, catching up with up to
// BURST more after a late bunch, so never more than one a tick on average:
// a pilot can't speed a ship up. At most MAX_QUEUE wait; past that the
// oldest are dropped (a page whose clock runs fast). Both cover half a
// second: a lost packet stalls a WebSocket (TCP) 200 ms or more, then its
// commands come all at once, and any dropped the page has already flown.
// They're caught up on CATCH_UP a tick at most, so the others see the ship
// hurry on rather than jump.
const BURST = 30, MAX_QUEUE = 30, CATCH_UP = 3;
// Seconds from the reactor's destruction until the mine blows (Room's
// countdownTime): as the original, 30 + 15 per difficulty step below Insane
// (Rookie: 75); in anarchy, ANARCHY_COUNTDOWN. At zero
// the ships have MINE_GRACE seconds more to make the exit. Robots and the
// reactor stop shooting HOLD_FIRE_AT seconds before zero.
export const MINE_GRACE = 1, ANARCHY_COUNTDOWN = 60;
const HOLD_FIRE_AT = 3;
// Points for each hostage on board when a ship exits the mine.
export const HOSTAGE_SCORE = 20000;
// A ship blowing up: the usual explosion (vclip 0), this big.
const SHIP_BLAST_SIZE = 12;
// Hostages: the original's hostage vclip and rescue sound (gamedata.json).
const HOSTAGE_CLIP = 33, SOUND_HOSTAGE = 91;
// Powerups dropped in play dematerialize after a while (enemies.js's
// POWERUP_LIFE) as this vclip: the original's powerup disappearance.
const POWERUP_GONE_CLIP = 62;
// A destroyed ship tumbles for SHIP_DYING seconds, small explosions
// (FIREBALL_CLIP) going off on it every SHIP_FIREBALL_EVERY seconds; then it
// blows up and spews what it carried (shipDrops) like debris: from its
// centre, with its velocity plus up to DROP_SPEED either way along each
// axis. From RESPAWN seconds after it was destroyed, its pilot may have a
// new ship at its start (cmd.respawn: the page asks once its pilot says so);
// not if it was destroyed in the countdown: it's out of the sector (lost).
export const SHIP_DYING = 2, RESPAWN = 4;
const SHIP_FIREBALL_EVERY = 0.4, DROP_SPEED = 16;
// Vulcan rounds in each ammo pack a ship with no vulcan cannon spews.
const VULCAN_DROP = 200;
// The powerups a ship may spew (their sprites are loaded with the level's).
const SHIP_DROPS = [1, 2, 3, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
const SHIELD_POWERUP = 2, ENERGY_POWERUP = 1;
// Anarchy: powerups put back in the mine as ships use them up (_usedUp):
// for each homing, smart or mega missile fired, its powerup; for every 4
// proximity bombs dropped (by any ship), a pack of them; a cloak or
// invulnerability once it runs out on a ship.
const RETURNS = { HOMING: 18, SMART: 20, MEGA: 21, PROXIMITY: 17 }, CLOAK_POWERUP = 23, INVULNERABLE_POWERUP = 25;

// What destroyed ship `s` spews, as [powerup id, vulcan rounds in it]: a
// shield and an energy; a laser for each laser level above the first; its
// quad lasers and cannons; its vulcan cannon with all its rounds in it, or
// with none, its rounds in packs of VULCAN_DROP (a part pack counted whole);
// up to 4 concussion and 6 homing missiles (a pack of 4 if it has that
// many, the rest singles); its proximity bombs in packs of 4 (a part pack
// counted whole); up to 3 smart and 3 mega missiles; a cloak if it's
// cloaked. Never invulnerability, nor keys (they're the room's).
export function shipDrops(s) {
	const out = [[SHIELD_POWERUP], [ENERGY_POWERUP]];
	for (let i = 1; i < s.laserLevel; i++) out.push([3]);
	if (s.quad) out.push([12]);
	for (const [slot, id] of [[2, 14], [3, 15], [4, 16]]) if (s.primaries[slot]) out.push([id]);
	if (s.primaries[1]) out.push([13, s.vulcanAmmo]);
	else for (let n = 0; n < s.vulcanAmmo; n += VULCAN_DROP) out.push([22, VULCAN_DROP]);
	const [concussion, homing, proximity, smart, mega] = s.secondary;
	const missiles = (n, single, pack) => {
		if (n >= 4) { out.push([pack]); n -= 4; }
		for (; n > 0; n--) out.push([single]);
	};
	missiles(Math.min(concussion, 4), 10, 11);
	missiles(Math.min(homing, 6), 18, 19);
	for (let n = 0; n < proximity; n += 4) out.push([17]);
	for (let n = Math.min(smart, 3); n > 0; n--) out.push([20]);
	for (let n = Math.min(mega, 3); n > 0; n--) out.push([21]);
	if (s.cloak > 0) out.push([CLOAK_POWERUP]);
	return out;
}
// gamedata.json sounds played when a cloak or invulnerability runs out.
const SOUND_CLOAK_OFF = 161, SOUND_INVULNERABLE_OFF = 163;
// Robots within this distance hear a ship fire or hit a wall.
const FIRE_NOISE = 90, BUMP_NOISE = 60;
// Lag compensation: a ship's shots are tested against robots and ships
// where they were when its pilot fired (its command's view: the tick its
// page drew them at), up to MAX_LAG ticks (200 ms) back. Where they were is
// kept for HISTORY ticks.
const MAX_LAG = 12, HISTORY = 16;
const _n = new THREE.Vector3();

export class Room {
	// env: { scene, effects, sfx, hud, glow, headless }: what the room's
	// systems draw and play with; forShip(id) gives a ship its own sounds
	// and HUD ({ sfx, hud }: what only its pilot hears and sees; the room's
	// if not given), and what its guns play with ({ gunSfx, gunFx }: on a
	// server, for the other pages only: its own page fires them first, as
	// net/online.js does). headless: nothing is drawn (a server).
	// opts: seed; rules: RULES' name; mirror: a page online (nothing placed
	// or stepped here); solo: offline, the page's own; difficulty,
	// reactorSafe, timeLimit, killLimit (see above: each level is played
	// with the room's as it loads).
	constructor(env, { seed = 1, rules = 'coop', mirror = false, solo = false, difficulty = DEFAULT_DIFFICULTY, reactorSafe = 5, timeLimit = 0, killLimit = 0 } = {}) {
		this.env = { scene: new THREE.Scene(), glow: null, ...env };
		Object.assign(this, { seed, rules, mirror, solo, difficulty, reactorSafe, timeLimit, killLimit });
		this.tick = 0;
		this.time = 0;
		this.level = null; // (null while one loads: no steps)
		// id -> { id, ship, arsenal, start: its index in the level's starts,
		// commands: waiting, credit: how many it may fly now, ack: the last
		// one flown, last: the newest taken, deadAt: the tick its ship was
		// destroyed, life: counts its ships (a page online sees a new one),
		// waiting: not launched yet this sector (_fly) }
		this.pilots = new Map();
	}

	// The room for level `name` (data.js levelData: descent/level01), loaded.
	static async open(name, env, opts) {
		const room = new Room(env, opts);
		await room.load(name, await sectorOf(name)); // (the sector: its place in its mission)
		return room;
	}

	// Level `name` (at sector `depth`), with everything in it, in place of
	// the last; ships that made it out of the last keep what they had.
	// build(level): the level's collision and the textures of its door sides
	// ({ world, named }), if not those alone (the page's draws all the walls).
	async load(name, depth = 1, build = null) {
		this.level = null;
		this._clear();
		const { env } = this;
		const gd = this.gd = await gameData();
		const data = await levelData(name);
		if (!data) throw new Error(`no level ${name}` + (depth > 1 ? ` (sector ${depth})` : ''));
		const level = await playableLevel(data, name);
		for (const w of level.warnings) console.warn(`${name}: ${w}`);
		Object.assign(this, { name, depth });
		// What placed robots carry (see Enemies._leave) is loaded with them.
		const carried = level.spawns.map(s => s.contains).filter(Boolean);
		const robotsLoaded = loadRobotModels([...level.spawns.map(s => s.id), ...carried.filter(c => c.type === 'robot').map(c => c.id), ...level.matcens.flatMap(m => m.robots)]);
		const weaponsLoaded = loadPlayerWeapons(gd);
		const { world, named } = await (build ?? doorsOnly)(level);
		const [doors, wallEffects] = await Promise.all([
			Doors.create(level, world, named, gd, env.sfx, env.effects),
			WallEffects.create(level, world, env.effects, env.sfx),
		]);
		const rocks = this.solo ? new Rocks(level, world, named, env) : null; // (blastable segments)
		const rand = mulberry32(this.seed + depth);
		const projectiles = new Projectiles(env.scene, world, env.effects, env.sfx, env.glow);
		projectiles.rand = rand;
		projectiles.at = (o, lag) => {
			const t = this.tick - lag;
			return o.pastFrom !== undefined && t >= o.pastFrom ? o.past[t % HISTORY] : o.position;
		};
		projectiles.onWallHit = (tri, p, at) => {
			const door = doors.shot(tri, p, at);
			if (!door) { wallEffects.shot(tri, at); rocks?.shot(tri, p, at); } // (monitors and the like, and rock)
			return door;
		};
		await robotsLoaded;
		const pw = this.weapons = await weaponsLoaded;
		const clips = await loadClips(gd, level, carried, pw, env.effects, projectiles, env.headless);
		const pickups = new Pickups(env.scene, env.effects, env.sfx, clips);
		pickups.goneClip = POWERUP_GONE_CLIP;
		pickups.world = world;
		// Powerup pickup sounds and the cloak/invulnerability end sounds, from the data.
		pickups.sounds = new Map(Object.entries(gd.powerups || {}).map(([id, pu]) => [Number(id), pu.hit_sound]));
		pickups.sounds.set('hostage', gd.sounds?.[SOUND_HOSTAGE]);
		this.powerSounds = { cloakOff: gd.sounds?.[SOUND_CLOAK_OFF], invulnerableOff: gd.sounds?.[SOUND_INVULNERABLE_OFF] };
		const enemies = new Enemies(env.scene, world, level, projectiles, env.effects, env.sfx, pickups, rand);
		enemies.difficulty = this.difficulty;
		enemies.headless = !!env.headless;
		enemies.passable = (seg, side) => !doors.blocksPassage(seg, side) && !rocks?.blocks(seg, side);
		enemies.onReactorDestroyed = () => this._reactorDestroyed();
		enemies.anarchy = this.rules === 'anarchy';
		// (0/1: the lasers, out on the wings; Descent's +z forward is -z here, as Arsenal.setData)
		enemies.shipGuns = pw.guns.slice(0, 2).map(p => new THREE.Vector3(p[0], p[1], -p[2]));
		const matcens = new Matcens(level, enemies, env.effects, env.sfx, rand);
		if (this.rules !== 'anarchy') doors.onMatcen = seg => matcens.trigger(seg);
		doors.onExit = (ship, secret) => this._exit(ship, secret);
		Object.assign(this, { level, world, doors, wallEffects, rocks, rand, projectiles, pickups, enemies, matcens });
		this.keys = new Set(this.rules === 'anarchy' ? KEYS.map(k => k.name) : []); // (keys are per sector, and shared)
		this.countdown = 0;
		this.counting = false;
		this.reactorDown = false;
		this.startedAt = this.time; // (anarchy's limits: from here)
		this.levelTime = 0; // seconds since (the HUD's clock)
		this.kills = 0;
		this.byHost = false; // the reactor destroyed by the host's NEXT LEVEL (endLevel)
		this.mineBlown = false;
		this.bombsDropped = 0; // (anarchy: _usedUp)
		this.ended = null; // 'exit' or 'blown', once the sector is over
		if (!this.mirror) this._populate();
		for (const p of this.pilots.values()) { this._place(p, true); p.waiting = true; Object.assign(p.ship, { kills: 0, deaths: 0 }); }
	}

	// The level's robots, reactor, powerups and hostages, where it places them
	// (in anarchy, the reactor and powerups only, its keys and hostages shields).
	_populate() {
		const { level, enemies, pickups } = this, v = new THREE.Vector3(), anarchy = this.rules === 'anarchy';
		if (!anarchy) for (const s of level.spawns) enemies.spawn(v.fromArray(s.position), s.id, s);
		// Destroying the reactor opens the reactor doors and starts the
		// countdown. In a level with a boss there's no reactor, as in the
		// original: destroying the boss does that instead (Enemies.update).
		if (level.reactor && !enemies.list.some(e => e.def.boss)) enemies.spawnReactor(level.reactor);
		let skipped = 0;
		for (const p of level.powerups) {
			const id = anarchy && powerupKind(p.id)?.kind === 'key' ? SHIELD_POWERUP : p.id;
			if (!pickups.spawn(id, v.fromArray(p.position))) skipped++;
		}
		if (skipped) console.warn(`${level.name}: ${skipped} powerup(s) with no known id or no sprite; skipped`);
		for (const h of level.hostages) {
			if (anarchy) pickups.spawn(SHIELD_POWERUP, v.fromArray(h.position));
			else pickups.spawn('hostage', v.fromArray(h.position), { size: h.size > 0 ? h.size : undefined, up: h.up });
		}
	}

	_clear() {
		this.projectiles?.clear();
		this.pickups?.clear();
		this.enemies?.clear();
		this.wallEffects?.dispose();
		this.env.effects.clear?.();
	}

	// A new pilot, `id`, flying `ship` (a new one if not given) from player
	// start `start` (its player number: its colour), or the next free one;
	// null if the room is full.
	join(id, ship = new Player(), start = 0) {
		const taken = new Set([...this.pilots.values()].map(p => p.start));
		while (taken.has(start)) start++;
		if (this.pilots.size >= RULES[this.rules].ships) return null;
		const own = this.env.forShip?.(id) ?? { sfx: this.env.sfx, hud: this.env.hud };
		Object.assign(ship, { id, sfx: own.sfx, hud: own.hud, othersFx: own.othersFx ?? null });
		const arsenal = new Arsenal(null, own.gunFx ?? this.env.effects, own.gunSfx ?? ship.sfx);
		const pilot = { id, ship, start, arsenal, commands: [], credit: 0, ack: 0, last: 0, deadAt: 0, life: 0, waiting: true };
		this.pilots.set(id, pilot);
		if (this.level) this._place(pilot, false);
		return pilot;
	}

	// Pilot `id` gone (its page disconnected). Its ship, if still in the mine,
	// dematerializes as at the exit and, if it was launched, spews what it
	// carried as a destroyed one does (one never launched has nothing to give).
	leave(id) {
		const p = this.pilots.get(id), s = p?.ship;
		this.pilots.delete(id);
		if (!s || !this.level || s.exited || s.blown || this.mineBlown) return;
		this.env.effects.playClip(POWERUP_GONE_CLIP, s.position, s.radius);
		if (!p.waiting) this._spew(s);
	}

	// `pilot`'s ship (again) at its start: carrying its shields, energy and
	// weapons if `carry` and it's still flying (made it out of the last
	// sector); a new ship otherwise.
	_place(p, carry) {
		const s = p.ship, level = this.level, a = p.arsenal;
		const keep = carry && s.alive ? {
			shields: Math.max(100, s.shields), energy: Math.max(100, s.energy), primaries: [...s.primaries], secondary: [...s.secondary],
			laserLevel: s.laserLevel, quad: s.quad, vulcanAmmo: s.vulcanAmmo,
		} : null;
		const selected = keep && { primary: a.primary, secondary: a.secondary }; // (the weapons picked, kept too)
		s.setShip(this.gd);
		s.level = level;
		const starts = level.starts.length ? level.starts : [level.start];
		s.startAt(starts[p.start % starts.length]);
		if (keep) Object.assign(s, keep);
		s.keys = this.keys;
		s.powerSounds = this.powerSounds;
		a.projectiles = this.projectiles;
		a.rand = this.rand;
		a.reset();
		if (selected) Object.assign(a, selected);
		a.setData(this.weapons.weapons, this.weapons.guns);
		a.onMessage = this.env.headless ? null : text => s.hud?.message(text, 1.5); // (a page online shows its own)
		p.commands.length = 0;
		p.deadAt = 0;
		p.back = p.lost = false;
		p.life = (p.life + 1) & 255;
	}

	// A command for `pilot`'s ship (checked: protocol.js readCommand).
	command(pilot, cmd) {
		if (cmd.seq <= pilot.last) return; // (old, or sent twice)
		pilot.last = cmd.seq;
		pilot.commands.push(cmd);
		if (pilot.commands.length > MAX_QUEUE) pilot.commands.shift();
	}

	// A ship's pilot's name (online: server/rooms.js gives it).
	_name(ship) { return this.pilots.get(ship?.id)?.name ?? 'Someone'; }

	// The ships still in the mine (destroyed ones too): one list, filled again each time.
	get ships() {
		const out = this._ships ??= [];
		out.length = 0;
		for (const p of this.pilots.values()) if (!p.ship.exited) out.push(p.ship);
		return out;
	}

	// One tick of the game.
	step() {
		if (!this.level) return;
		this.tick++;
		this.time += TICK;
		this.levelTime = this.time - this.startedAt;
		for (const p of this.pilots.values()) {
			p.credit = Math.min(p.credit + 1, 1 + BURST);
			for (let n = 0; n < CATCH_UP && p.credit >= 1 && p.commands.length; n++, p.credit--) {
				const cmd = p.commands.shift();
				p.ack = cmd.seq;
				this._fly(p, cmd);
			}
		}
		if (this.mineBlown) return; // (it's over: nothing moves)
		const ships = this.ships, dt = TICK;
		if (ships.length) { // (all out through the exit: the mine stands still, doors and robots too)
			if (this.rules === 'anarchy') this._limits();
			this._bump(ships);
			this.enemies.update(dt, ships, this.time);
			this.matcens.update(dt, ships);
			this.projectiles.update(dt, ships, this.enemies);
			this.doors.update(dt, ships, this.enemies);
			this.rocks?.update(dt);
			this.pickups.update(dt, ships, (ship, kind, label, item, flash) => this._picked(ship, kind, label, item, flash));
			this._countdown(ships);
			this._deaths();
			this._remember(ships);
		}
		// Over once a ship is out (or lost in the countdown) and none is still flying.
		const all = [...this.pilots.values()], out = p => p.ship.exited || p.lost;
		if (!this.ended && all.some(out) && all.every(p => out(p) || !p.ship.alive)) this.ended = 'exit';
	}

	// A tick of `pilot`'s ship: its flight, its guns, and the noise it makes.
	_fly(p, cmd) {
		const s = p.ship;
		p.back = !!cmd.respawn; // (its pilot wants another ship: _deaths)
		if (s.exited || this.mineBlown) return;
		if (cmd.loadout) this._loadout(s, p.arsenal);
		// Until its pilot launches (its page on the title screen, as a sector
		// starts or it joins), the ship keeps the grace a new ship starts with.
		if (!cmd.waiting) p.waiting = false;
		const grace = s.invuln, powers = [s.cloak, s.invulnerable], had = [...s.secondary];
		// (Online the page plays its ship's own flight sounds: net/online.js.)
		s.update(TICK, cmd, this.world, this.env.headless ? null : s.sfx);
		if (p.waiting) s.invuln = grace;
		this.projectiles.lag = cmd.view > 0 ? THREE.MathUtils.clamp(this.tick - cmd.view, 0, MAX_LAG) : 0;
		p.arsenal.update(TICK, cmd, s, this.enemies);
		this.projectiles.lag = 0;
		if (this.rules === 'anarchy') this._usedUp(s, powers, had);
		if (!s.alive) return;
		if (p.arsenal.firedThisFrame || s.charging) this.enemies.noise(s.position, FIRE_NOISE, s); // (a charging fusion is heard as gunfire)
		if (s.bumped) this.enemies.noise(s.position, BUMP_NOISE, s);
	}

	// Anarchy: what ship `s` used up this tick (it had cloak and
	// invulnerability `powers`, secondaries `had`) put back in the mine
	// (RETURNS). A cloak a destroyed ship spews isn't used up: only one that
	// runs out before it blows up.
	_usedUp(s, powers, had) {
		[[s.cloak, CLOAK_POWERUP], [s.invulnerable, INVULNERABLE_POWERUP]].forEach(([left, id], i) => {
			if (powers[i] > 0 && left === 0 && !s.blown) this._putBack(id);
		});
		s.secondary.forEach((n, i) => {
			const back = RETURNS[SECONDARIES[i].name];
			for (let k = n; k < had[i] && back; k++) {
				if (!SECONDARIES[i].proximity || ++this.bombsDropped % 4 === 0) this._putBack(back);
			}
		});
	}

	// Powerup `id` put back for good, materializing (as one dematerializes)
	// at the centre of a segment picked at random, one no ship is in if the
	// first few picks find one.
	_putBack(id) {
		const segs = this.level.segments, ships = this.ships;
		let seg;
		for (let n = 0; n < 8; n++) {
			seg = Math.floor(this.rand() * segs.length);
			if (!ships.some(s => s.segment === seg)) break;
		}
		const p = this.pickups.spawn(id, _n.fromArray(segs[seg].center));
		if (p) this.env.effects.playClip(POWERUP_GONE_CLIP, p.object.position, p.radius);
	}

	// Ships touching are pushed apart, and if they're closing, they bounce
	// (an elastic knock, ships all weighing the same).
	_bump(ships) {
		for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) {
			const a = ships[i], b = ships[j];
			if (!a.alive || !b.alive) continue;
			const n = _n.subVectors(b.position, a.position), d = n.length(), min = a.radius + b.radius;
			if (d >= min || d < 1e-4) continue;
			n.divideScalar(d);
			for (const [s, k] of [[a, -1], [b, 1]]) this.world.moveSphere(s.position, n.x * k * (min - d) / 2, n.y * k * (min - d) / 2, n.z * k * (min - d) / 2, s.radius);
			const closing = a.velocity.dot(n) - b.velocity.dot(n);
			if (closing > 0) { a.velocity.addScaledVector(n, -closing); b.velocity.addScaledVector(n, closing); }
			a.bumped = b.bumped = true;
		}
	}

	// Where the robots and ships are this tick (lag compensation:
	// projectiles.at gives where one was).
	_remember(ships) {
		const k = this.tick % HISTORY;
		for (const list of [this.enemies.list, ships]) for (const o of list) {
			o.past ??= [];
			(o.past[k] ??= new THREE.Vector3()).copy(o.position);
			o.pastFrom ??= this.tick;
		}
	}

	// Debug (L, with main.js's ?debug): every weapon, and all the ammo, energy
	// and shields the ship can carry, with homing missiles selected.
	_loadout(s, arsenal) {
		if (!s.alive) return;
		Object.assign(s, {
			primaries: PRIMARIES.map(() => true), laserLevel: LASER_LEVELS, quad: true, vulcanAmmo: VULCAN_MAX,
			secondary: SECONDARIES.map(w => w.max), energy: Math.max(s.energy, 200), shields: Math.max(s.shields, 200),
		});
		arsenal.secondary = 1; // homing
		s.hud?.message('FULL LOADOUT', 1.5);
		s.sfx?.play('switch'); // the weapon-switch sound
	}

	_picked(ship, kind, label, item, flash) {
		const hud = ship.hud;
		if (flash) hud?.flash(flash);
		// A weapon already on board, taken as energy.
		if (kind !== 'energy' && flash === 'energy') { hud?.message(`${label}<small>+ENERGY</small>`, 1); return; }
		// A key is everyone's (this.keys): every pilot is told.
		(kind === 'key' ? this.env.hud ?? hud : hud)?.message(label ?? { shield: '+SHIELD', energy: '+ENERGY' }[kind], 1);
		if (kind === 'key') this.env.notice?.(`${this._name(ship)} picked up the ${item?.key ?? label.toLowerCase()} key.`);
		// A better primary is switched to as it's picked up; homing missiles
		// too, from concussion, if the ship had none (its count is just what it picked up);
		// and any secondary but proximity bombs, if the one selected is out.
		const a = this.pilots.get(ship.id)?.arsenal;
		if (kind === 'primary' && a && item.slot > a.primary) a.select('primary', item.slot, ship);
		if (kind === 'secondary' && a && (item.slot === 1 && a.secondary === 0 && ship.secondary[1] <= (item.count || 1)
			|| !(ship.secondary[a.secondary] > 0) && !SECONDARIES[item.slot].proximity)) a.select('secondary', item.slot, ship);
	}

	// Seconds from the reactor's destruction until the mine blows.
	get countdownTime() {
		return this.rules === 'anarchy' ? ANARCHY_COUNTDOWN : 30 + 15 * (4 - this.difficulty);
	}

	// The reactor (or the last boss) destroyed: the reactor doors open and the
	// countdown starts (the pages show and play it: main.js).
	_reactorDestroyed() {
		this.doors.openReactorDoors();
		this.countdown = this.countdownTime;
		this.counting = true;
		this.reactorDown = true;
	}

	// Anarchy's rules (see the top): the reactor safe for a while, and
	// destroyed at the time or kill limit (its countdown started at once, if
	// the level has none).
	_limits() {
		if (this.reactorDown) return;
		const r = this.enemies.reactor, minutes = (this.time - this.startedAt) / 60;
		if (r) {
			r.safe = this.reactorSafe < 0 || minutes < this.reactorSafe;
			r.safeLeft = this.reactorSafe < 0 ? Infinity : (this.reactorSafe - minutes) * 60; // (seconds: Enemies._safeHit)
		}
		if (!(this.timeLimit > 0 && minutes >= this.timeLimit || this.killLimit > 0 && this.kills >= this.killLimit)) return;
		this._blowReactor();
	}

	// The reactor destroyed now (its countdown started at once, if the level has none).
	_blowReactor() {
		const r = this.enemies.reactor;
		if (r) Object.assign(r, { safe: false, hp: 0, dead: true });
		else this._reactorDestroyed();
	}

	// Online, the game's host's NEXT LEVEL: the reactor destroyed, whatever
	// the limits, and the countdown on as ever; the pages say the host did it.
	endLevel() {
		if (this.reactorDown || this.ended || !this.level) return;
		this.byHost = true;
		this._blowReactor();
	}

	// The countdown runs while a ship's in the mine (destroyed ones count). At
	// -MINE_GRACE the mine blows, and the ships still in it are lost.
	_countdown(ships) {
		if (!this.counting || !ships.length) return;
		this.countdown = Math.max(-MINE_GRACE, this.countdown - TICK);
		this.enemies.holdFire = this.countdown <= HOLD_FIRE_AT;
		if (this.countdown > -MINE_GRACE) return;
		this.counting = false;
		this.mineBlown = true;
		this.ended = 'blown';
		for (const s of ships) s.alive = false;
	}

	// Ships destroyed: each tumbles a while, small explosions going off on it,
	// then blows up and spews what it carried (SHIP_DYING; its hostages are
	// lost with it; it counts a death, and a kill for the ship that destroyed
	// it, which in anarchy also scores 1). From
	// RESPAWN seconds after, once its pilot asks, it's a new ship at its start.
	_deaths() {
		const dying = Math.round(SHIP_DYING / TICK), every = Math.round(SHIP_FIREBALL_EVERY / TICK);
		for (const p of this.pilots.values()) {
			const s = p.ship;
			if (s.alive || s.exited) continue;
			if (!p.deadAt) {
				p.deadAt = this.tick;
				p.lost = this.counting;
				s.hostages = 0;
				s.deaths++; s.totalDeaths++;
				const k = s.killedBy, name = this._name(s);
				if (k?.isShip && k !== s) {
					k.kills++; k.totalKills++;
					if (this.rules === 'anarchy') { k.score++; this.kills++; }
				}
				// Said to everyone (online), and on its pilot's death view.
				const by = this._name(k);
				this.env.notice?.(k === s ? `${name} was killed by their own blast.` : k?.isShip ? `${by} killed ${name}${this.rules === 'coop' ? ' (friendly fire)' : ''}.`
					: k === ROBOT ? `${name} was killed by a robot.` : `${name} died.`);
				s.hud?.killedBy?.(k === s ? 'Killed by your own blast' : k?.isShip ? `Killed by ${by}` : k === ROBOT ? 'Killed by a robot' : '');
				s.killedBy = null;
			}
			const age = this.tick - p.deadAt;
			if (age < dying) {
				// (Where on it: only seen, so not the room's random numbers.)
				if (age % every === 0) this.env.effects.playClip(FIREBALL_CLIP,
					_n.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(s.radius).add(s.position), s.radius);
			} else if (!s.blown) {
				s.blown = true;
				this.env.effects.playClip(s.deathClip, s.position, SHIP_BLAST_SIZE);
				this.env.sfx.play('bigExplode', s.position);
				this._spew(s);
			} else if (p.back && !p.lost && age >= Math.round(RESPAWN / TICK) && !this.ended) {
				this._place(p, false);
				if (this.solo) this._calm();
			}
		}
	}

	// Offline, a new ship: the matcens off, and the robots left mended.
	_calm() {
		for (const m of this.matcens.list) m.on = false;
		for (const e of this.enemies.list) if (!e.reactor && e.hp > 0) e.hp = e.def.hp;
	}

	// Ship `s`'s contents (shipDrops) flung out from it.
	_spew(s) {
		const { pickups, rand } = this;
		for (const [id, ammo] of shipDrops(s)) {
			const vel = _n.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).multiplyScalar(DROP_SPEED).add(s.velocity);
			pickups.spawn(id, s.position, { ammo, vel });
		}
	}

	// `ship` flew through the exit: it's out (its hostages are rescued),
	// waiting for the rest. Online the others see it dematerialize, as a
	// powerup does (its own page rides it out). `secret`: the secret exit
	// (offline its sector's secret level is next; online it's the exit).
	_exit(ship, secret = false) {
		if (!ship || ship.exited || !ship.alive || this.mineBlown) return;
		ship.othersFx?.playClip(POWERUP_GONE_CLIP, ship.position, ship.radius);
		ship.exited = true;
		ship.secretExit = secret;
		ship.invuln = Infinity;
		this.env.notice?.(`${this._name(ship)} made it out.`);
		ship.score += ship.hostages * HOSTAGE_SCORE;
		ship.rescued += ship.hostages;
	}
}

// The level's collision, and its door sides' textures (doors let shots and
// sight through where they're see-through).
async function doorsOnly(level) {
	const names = level.doors.flatMap(d => d.sides.flatMap(s => [s.texture, s.overlay])).filter(Boolean);
	return { world: levelCollision(level), named: await loadNamedTextures(names) };
}

// The player's weapons from gamedata.json (weaponStats, with their models),
// and the ship's gun points. Loaded once.
let playerWeapons = null;
function loadPlayerWeapons(gd) {
	playerWeapons ??= (async () => {
		// Their models load at once; the map keeps playerWeaponIds' order.
		const ids = [...playerWeaponIds()].filter(id => gd.weapons?.[id] || void console.warn(`player weapon ${id} isn't in gamedata.json`));
		const weapons = new Map(await Promise.all(ids.map(async id => {
			const s = weaponStats(id, gd.weapons[id], gd.models);
			if (s.render === 'polymodel') s.model = await weaponModel(id);
			return [id, s];
		})));
		return { weapons, guns: gd.player_ship?.gun_points || [] };
	})();
	return playerWeapons;
}

// gamedata.json's vclips, loaded two ways:
//   vclipSprite  one looping texture (shots, powerups)
//   vclipFrames  its frames played once (explosions; Effects.clips)
// Both null if the clip has no frames, or none load. `headless`: the
// frames' files, not loaded (nothing is drawn).
const vclipSprite = (gd, id, headless) => {
	const vc = gd.vclips?.[id];
	return !vc?.frames?.length ? Promise.resolve(null) : headless ? Promise.resolve({}) : loadSpriteClip(vc.frames, vc.frame_time);
};
async function vclipFrames(gd, id, headless) {
	const vc = gd.vclips?.[id];
	const frames = vc?.frames?.length && (headless ? vc.frames : await loadClipFrames(vc.frames));
	return frames ? { frames, frameTime: vc.frame_time > 0 ? vc.frame_time : 1 / 15, light: vc.light || 0, sound: vc.sound || null } : null;
}

// The level's sprites, all at once: shots' (into projectiles.clips: a vclip,
// or a still bitmap, 'blob:<id>'), explosions' (into effects.clips: robots',
// shots' where they hit, lava's, shot-out walls', the matcens', the ship's),
// and the powerups' and hostages' (returned: Map(powerup id or 'hostage' ->
// { tex, size, light })).
async function loadClips(gd, level, carried, pw, effects, projectiles, headless) {
	const shotSprite = async s => {
		if (s.clip === null || projectiles.clips.has(s.clip) || headless) return;
		const tex = typeof s.clip === 'number' ? await vclipSprite(gd, s.clip) : await loadFrameTexture(s.bitmap);
		if (tex) projectiles.clips.set(s.clip, tex);
		else console.warn(`weapon ${s.id}'s sprite ${s.clip}: no frames; drawn as a glow`);
	};
	const wallClips = level.walls.filter(w => w.destroy).map(w => w.destroy.vclip);
	const explosionIds = [...new Set([...explosionClips(), 0, VOLATILE_CLIP, POWERUP_GONE_CLIP, ...wallClips, MORPH_CLIP, PLAYER_HIT_CLIP,
		gd.player_ship?.explosion_vclip, ...[...pw.weapons.values()].flatMap(s => [s.impact.wallClip, s.impact.robotClip])].filter(c => c !== null && c !== undefined))]
		.filter(id => !effects.clips.has(id));
	const powerupIds = [...new Set([...level.powerups.map(p => p.id), ...dropPowerups(), ...SHIP_DROPS, ...carried.filter(c => c.type === 'powerup').map(c => c.id)])];
	const [, explosions, sprites, hostage] = await Promise.all([
		Promise.all([...pw.weapons.values(), ...robotShots()].map(shotSprite)),
		Promise.all(explosionIds.map(id => vclipFrames(gd, id, headless || id in BURSTS))),
		Promise.all(powerupIds.map(id => gd.powerups?.[id]?.size > 0 ? vclipSprite(gd, gd.powerups[id].vclip, headless) : null)),
		level.hostages.length ? vclipSprite(gd, HOSTAGE_CLIP, headless) : null,
	]);
	explosionIds.forEach((id, i) => {
		if (explosions[i]) effects.clips.set(id, explosions[i]);
		else console.warn(`explosion vclip ${id}: no frames`);
	});
	const clips = new Map();
	powerupIds.forEach((id, i) => {
		const pu = gd.powerups[id];
		if (sprites[i]) clips.set(id, { tex: sprites[i], size: pu.size, light: pu.light > 0 ? pu.light : 0 });
		else if (powerupKind(id)) console.warn(`powerup ${id}: no sprite; not placed`);
	});
	// Hostages are picked up like powerups: their clip goes in as 'hostage'.
	if (level.hostages.length) {
		if (hostage) clips.set('hostage', { tex: hostage, size: 5, light: 0 });
		else console.warn(`hostage vclip ${HOSTAGE_CLIP}: no frames; hostages not placed`);
	}
	return clips;
}
