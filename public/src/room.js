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
import { levelCollision, slide } from './collision.js';
import { mulberry32, powerupKind } from './levelutil.js';
import { loadNamedTextures, loadSpriteClip, loadClipFrames, loadFrameTexture } from './textures.js';
import { Projectiles, Arsenal, playerWeaponIds, weaponStats, VOLATILE_CLIP, SECONDARIES } from './weapons.js';
import { Enemies, Pickups, robotShots, dropPowerups, explosionClips, loadRobotModels, weaponModel, FIREBALL_CLIP } from './enemies.js';
import { Doors } from './doors.js';
import { WallEffects } from './walleffects.js';
import { BURSTS } from './particles.js'; // (their frames aren't drawn: not loaded)
import { Rocks } from './rock.js';
import { Matcens, MORPH_CLIP, PLAYER_HIT_CLIP } from './matcens.js';
import { Objects } from './objects.js';
import { DEFAULT_DIFFICULTY } from './robots.js';
import { Gameplay } from './gameplay.js';
import { campaignOf, withRegionVariables } from './campaign.js';
import { grant, take, loadout, onDeath, recompute, drop, KEY_TYPES } from './inventory.js';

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
// blows up and spews what it carried (_spew) like debris: from its
// centre, with its velocity plus up to DROP_SPEED either way along each
// axis. From RESPAWN seconds after it was destroyed, its pilot may have a
// new ship at its start (cmd.respawn: the page asks once its pilot says so);
// not if it was destroyed in the countdown: it's out of the sector (lost).
export const SHIP_DYING = 2, RESPAWN = 4;
const SHIP_FIREBALL_EVERY = 0.4, DROP_SPEED = 16;
// The powerups a ship may spew (their sprites are loaded with the level's).
const SHIP_DROPS = [1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
const SHIELD_POWERUP = 2, ENERGY_POWERUP = 1;
// Anarchy: powerups put back in the mine as ships use them up (_usedUp):
// for each homing, smart or mega missile fired, its powerup; for every 4
// proximity bombs dropped (by any ship), a pack of them; a cloak or
// invulnerability once it runs out on a ship.
const RETURNS = { HOMING: 18, SMART: 20, MEGA: 21, PROXIMITY: 17 }, CLOAK_POWERUP = 23, INVULNERABLE_POWERUP = 25;

// (What a destroyed ship spews comes from its inventory's dispositions and
// denominations — inventory.js onDeath — plus a shield and an energy orb.)
// gamedata.json sounds played when a cloak or invulnerability runs out.
const SOUND_CLOAK_OFF = 161, SOUND_INVULNERABLE_OFF = 163;
// Robots within this distance hear a ship fire or hit a wall.
const FIRE_NOISE = 90, BUMP_NOISE = 60;
// A key type's colour name (door access messages).
const KEY_NAMES = Object.fromEntries(Object.entries(KEY_TYPES).map(([name, type]) => [type, name]));
// The tractor beam: how far a tow stretches before it snaps, and the towed thing's top speed (heavier comes slower).
const TOW_BREAK = 80, TOW_SPEED = 60;
// It searches a cone straight out the back: this long, this wide (the
// tangent of its half angle; towcone.js shows it in the rear view).
export const TOW_RANGE = 25, TOW_CONE = 0.2;
// Lag compensation: a ship's shots are tested against robots and ships
// where they were when its pilot fired (its command's view: the tick its
// page drew them at), up to MAX_LAG ticks (200 ms) back. Where they were is
// kept for HISTORY ticks.
const MAX_LAG = 12, HISTORY = 16;
const _n = new THREE.Vector3(), _v = new THREE.Vector3();

// What a thing (an object, a robot, the reactor, a powerup, a hostage) is called
// in an occurrence and by actions: its entity's key in the level, or if it was
// made in play, a number no entity and nothing else has.
export const instanceOf = o => o.isObject ? o.key ?? o.id : o.entity ?? -o.id - (o.powerup === undefined ? 0 : 1e6);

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
		// waiting: not launched yet this sector (_fly),
		// tow: the object or robot its ship drags (_tows) }
		this.pilots = new Map();
		this._towNormals = [];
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
		// The campaign (campaign.js), with this region's own variables joined
		// on, and the gameplay state (gameplay.js). The state lives as long as
		// the campaign: a new region keeps the clock and the shared variables,
		// only its own start fresh.
		const campaignWarnings = [];
		const base = await campaignOf(name);
		const campaign = this.campaign = withRegionVariables(base, data.variables, campaignWarnings);
		for (const w of [...base.warnings, ...campaignWarnings]) console.warn(`${base.id}: ${w}`);
		this.regionVars = new Set(Object.keys(data.variables ?? {}).filter(id => !base.variables[id]));
		if (!this.gameplay || this._campaignId !== base.id) {
			this.gameplay = new Gameplay(campaign);
			this._campaignId = base.id;
		} else {
			this.gameplay.campaign = campaign;
			// This region's variables start from their initial values (a region
			// state snapshot may put its last values back: savegame.js).
			for (const [id, v] of Object.entries(campaign.variables)) {
				if (!this.regionVars.has(id) || v.scope !== 'shared') continue;
				this.gameplay.shared.set(id, this.gameplay.first(v));
			}
			this.gameplay.sharedRev++;
		}
		Object.assign(this.gameplay, { hooks: this._hooks(), regionVars: this.regionVars, regionClock: this.gameplay.clock });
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
		enemies.onReactorDestroyed = by => this._reactorDestroyed(by);
		enemies.onEvent = (e, slot, ship, detail) => this._objectEvent(e, slot, ship, detail);
		enemies.anarchy = this.rules === 'anarchy';
		// A robot type with a target condition only hunts players it passes
		// (or who provoked that robot); evaluated at acquisition (enemies.js).
		enemies.eligible = (e, s) => {
			const conds = this.campaign.robots[e.robotId]?.targetWhen;
			return !conds || e.provoked?.has(s.id) || this.gameplay.eval(conds, { player: s.id, ship: s });
		};
		// (0/1: the lasers, out on the wings; Descent's +z forward is -z here, as Arsenal.setData)
		enemies.shipGuns = pw.guns.slice(0, 2).map(p => new THREE.Vector3(p[0], p[1], -p[2]));
		const matcens = new Matcens(level, enemies, env.effects, env.sfx, rand);
		// Door access (keys and other conditions) and shot wall switches go
		// through the gameplay state; enemies.campaign: robot eligibility.
		doors.access = (d, ship) => this._access(d, ship);
		doors.onWallShot = (wall, p) => this._wallShot(wall, p);
		pickups.campaign = campaign;
		// Campaign objects (terminals, cargo, switches): their sprites, then
		// the manager; shots test them alongside the robots.
		const objectClips = new Map();
		if (!env.headless) await Promise.all(Object.entries(campaign.objects).map(async ([tid, def]) => {
			const sp = def.sprite;
			const tex = sp?.vclip !== undefined ? await vclipSprite(gd, sp.vclip, false) : sp?.texture ? await loadFrameTexture(sp.texture) : null;
			if (tex) objectClips.set(tid, { tex, size: def.radius, light: sp?.light || 0 });
		}));
		const objects = new Objects(env.scene, env.effects, env.sfx, campaign, world, level, tid => objectClips.get(tid));
		objects.onEvent = (o, slot, ship, detail) => this._objectEvent(o, slot, ship, detail);
		objects.onUse = (o, ship) => this._useObject(o, ship);
		projectiles.targets = () => objects.shootable();
		Object.assign(this, { level, world, doors, wallEffects, rocks, rand, projectiles, pickups, enemies, matcens, objects });
		this._reconciledRev = 0; // (the first step reconciles: doors held, matcens, illusions)
		this._othersCross = [...level.sides.values()].some(d => d.others); // (robots watched for crossings only then)
		this._altWalls = level.walls.filter(w => w.alt); // (walls with an alternate material, reconciled)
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
		for (const p of this.pilots.values()) { p.tow = null; this._place(p, true); p.waiting = true; Object.assign(p.ship, { kills: 0, deaths: 0 }); }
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
			if (!pickups.spawn(id, v.fromArray(p.position), { entity: p.key, on: p.on })) skipped++;
		}
		if (skipped) console.warn(`${level.name}: ${skipped} powerup(s) with no known id or no sprite; skipped`);
		for (const h of level.hostages) {
			if (anarchy) pickups.spawn(SHIELD_POWERUP, v.fromArray(h.position));
			else pickups.spawn('hostage', v.fromArray(h.position), { size: h.size > 0 ? h.size : undefined, up: h.up, entity: h.key });
		}
		for (const e of level.objects) this.objects.spawn(e.id, v.fromArray(e.position), e.segment, { key: e.key, on: e.on, contactOthers: e.contactOthers, automap: e.automap });
	}

	_clear() {
		this.projectiles?.clear();
		this.pickups?.clear();
		this.enemies?.clear();
		this.objects?.clear();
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
		const pilot = { id, ship, start, arsenal, commands: [], credit: 0, ack: 0, last: 0, deadAt: 0, life: 0, waiting: true, tow: null, checkpoint: null };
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

	// `pilot`'s ship (again) at its start: carrying its inventory, shields
	// and energy if `carry` and it's still flying (made it out of the last
	// sector; topped up to the campaign's entry floor). Otherwise the
	// campaign loadout: initial on its very first ship, respawn after a
	// death, either merged with what its death retained (inventory.js).
	_place(p, carry) {
		const s = p.ship, level = this.level, a = p.arsenal, cfg = this.campaign.ship;
		const keep = carry && s.alive ? {
			inventory: s.inventory, shields: Math.max(cfg.initialShields, s.shields), energy: Math.max(cfg.initialEnergy, s.energy),
		} : null;
		const selected = keep && { primary: a.primary, secondary: a.secondary }; // (the weapons picked, kept too)
		const first = p.life === 0; // (its very first ship of the campaign)
		s.setShip(this.gd);
		s.campaign = this.campaign;
		s.level = level;
		this.gameplay.join(p.id);
		const starts = level.starts.length ? level.starts : [level.start];
		s.startAt(starts[p.start % starts.length]); // (reset() leaves the classic fallback inventory)
		// A checkpoint crossed in this region: a replacement ship respawns there
		// (solo, when a checkpoint in another region, the page travels first).
		if (!carry && p.checkpoint) {
			s.position.fromArray(p.checkpoint.position);
			s.quaternion.fromArray(p.checkpoint.quaternion);
			s.segment = p.checkpoint.segment;
		}
		if (keep) { Object.assign(s, keep); recompute(s, this.campaign); }
		else {
			loadout(s, first ? cfg.initial : cfg.respawn, p.retained, this.campaign);
			s.shields = first ? cfg.initialShields : cfg.respawnShields;
			s.energy = first ? cfg.initialEnergy : cfg.respawnEnergy;
		}
		// Anarchy: every door's key from the start.
		if (this.rules === 'anarchy') { for (const t of Object.values(KEY_TYPES)) s.inventory.set(t, 1); recompute(s, this.campaign); }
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
		// (The campaign clock runs whenever the room steps.)
		this.gameplay.advance(TICK, (timer, d, player) => this.gameplay.run(d.expired, { event: 'TimerExpired', region: this.name, timer, player, ship: this.pilots.get(player)?.ship ?? null }));
		const ships = this.ships, dt = TICK;
		if (ships.length) { // (all out through the exit: the mine stands still, doors and robots too)
			if (this.rules === 'anarchy') this._limits();
			this._crossings(ships);
			this._environment(ships, dt);
			this._bump(ships);
			this.enemies.update(dt, ships, this.time);
			this.matcens.update(dt, ships);
			this.projectiles.update(dt, ships, this.enemies);
			this.doors.update(dt, ships, this.enemies);
			this.rocks?.update(dt);
			this.objects.update(dt, ships);
			this._tows(dt);
			this.pickups.update(dt, ships, (ship, kind, label, item, flash) => { this._picked(ship, kind, label, item, flash); this._objectEvent(item, 'collected', ship); });
			this._countdown(ships);
			this._deaths();
			this._remember(ships);
		}
		// All this tick's writes in: the environment matches the shared state.
		if (this.gameplay.sharedRev !== this._reconciledRev) this._reconcile();
		// The first valid EndGame wins, committed here at tick end.
		if (this.gameplay.pendingEnding && !this.ended) { this.ended = 'ending'; this.ending = this.gameplay.pendingEnding; }
		// Over once a ship is out (or lost in the countdown) and none is still flying.
		const all = [...this.pilots.values()], out = p => p.ship.exited || p.lost;
		if (!this.ended && all.some(out) && all.every(p => out(p) || !p.ship.alive)) this.ended = 'exit';
	}

	// ---- the gameplay state meets the world (gameplay.js)

	// What gameplay actions do in this room: see gameplay.js NO_HOOKS.
	_hooks() {
		const ship = player => this.pilots.get(player)?.ship ?? null;
		return {
			give: (player, type, count) => { const s = ship(player); return !!s && grant(s, type, count, this.campaign); },
			take: (player, type, count) => { const s = ship(player); return !!s && take(s, type, count, this.campaign); },
			resource: (player, kind, by) => {
				const s = ship(player);
				if (!s || !s.alive) return;
				if (kind === 'energy') s.energy = Math.max(0, Math.min(s.caps?.maxEnergy ?? 200, s.energy + by));
				// ModifyShields may hurt but never kill: it floors at 1.
				else s.shields = Math.max(by < 0 ? 1 : 0, Math.min(s.caps?.maxShields ?? 200, s.shields + by));
			},
			message: (player, id) => this.onShipMessage?.(ship(player), id),
			// (These three take any thing, and say false if it's gone.)
			mark: (player, ref) => { const o = this.find(ref); if (!o) return false; this.onMark?.(ship(player), o); },
			create: (type, segment) => {
				const i = this.level.segmentIndex.get(segment);
				if (i !== undefined) this.objects.spawn(type, _n.fromArray(this.level.segments[i].center), i);
			},
			release: ref => { // whoever tows it (object or robot) lets go
				const o = this.find(ref);
				if (!o) return false;
				for (const p of this.pilots.values()) if (p.tow === o) this._releaseTow(p);
			},
			remove: ref => { // (silently: no explosion, nothing left behind, no handlers)
				const o = this.find(ref);
				if (!o) return false;
				for (const p of this.pilots.values()) if (p.tow === o) this._releaseTow(p);
				this._lists().find(l => l.list.includes(o)).drop(o);
			},
		};
	}

	// Everything in the level, by who runs it: each has its `list` and drop(thing).
	_lists() { return [this.objects, this.enemies, this.pickups]; }
	// The thing an action names (instanceOf), or that an occurrence was about; null once it's gone.
	find(ref) {
		const instance = typeof ref === 'object' && ref !== null ? ref.instance : ref;
		for (const { list } of this._lists()) for (const o of list) if (!o.dead && instanceOf(o) === instance) return o;
		return null;
	}

	// Shared state changed (a write, a timer expiring, a restore): the
	// conditional environment matches it — desired against actual, never a
	// transition, except matcens, whose condition coming on pulls the classic
	// trigger (a session of robots; false keeps one off for good).
	_reconcile() {
		this._reconciledRev = this.gameplay.sharedRev;
		const holds = conds => this.gameplay.eval(conds);
		this.doors.reconcile(holds);
		if (this.rules !== 'anarchy') for (const m of this.matcens.list) {
			const want = m.active === undefined ? true : m.active !== false && holds(m.active);
			if (want && !m.enabled) this.matcens.trigger(m.segment);
			m.enabled = want;
		}
		// A wall with an alternate material shows and acts as it while its
		// condition holds (contact: player.js; looks: the page's onReconcile).
		for (const w of this._altWalls) w.shownTexture = holds(w.alt.when) ? w.alt.m : w.texture;
		this.onReconcile?.(holds); // (the page: alternate wall textures and the like)
	}

	// May `ship` open door `d` (doors.js)? Null, or the message saying why not.
	_access(d, ship) {
		const conds = d.def.access, ctx = { player: ship?.id, ship };
		if (!conds || this.gameplay.eval(conds, ctx)) return null;
		const key = conds.find(c => KEY_NAMES[c.inv] && !this.gameplay.eval([c], ctx));
		return key ? `${KEY_NAMES[key.inv].toUpperCase()} KEY REQUIRED` : 'DOOR LOCKED';
	}

	// A shot hit a plain wall: the side's `hit` handlers (wall switches).
	_wallShot(wall, p) {
		const sd = this.level.sides.get(wall.segment * 6 + wall.dir);
		if (!sd?.hit || !p.ship?.isShip) return;
		this.gameplay.run(sd.hit, { event: 'SideHit', region: this.name, segment: this.level.segments[wall.segment].key, side: wall.dir,
			player: p.ship.id, ship: p.ship, weapon: p.weapon, damage: p.damage });
	}

	// Ships (and, through sides that ask for others, robots) flying out
	// through scripted sides: handlers, checkpoints and exits (level.sides).
	_crossings(ships) {
		const { sides, segments } = this.level;
		for (const s of ships) {
			const seg = s.segment;
			if (seg >= 0 && seg !== s.lastSeg && s.lastSeg >= 0 && s.alive) {
				const k = segments[s.lastSeg].neighbors.indexOf(seg);
				const sd = k >= 0 ? sides.get(s.lastSeg * 6 + k) : null;
				if (sd) {
					if (sd.crossed) this.gameplay.run(sd.crossed, { event: 'SideCrossed', region: this.name, segment: segments[s.lastSeg].key, side: k, category: 'ship', player: s.id, ship: s });
					if (sd.checkpoint) {
						// Respawns come back here (the ship's own pose: it's just inside).
						const p = this.pilots.get(s.id);
						if (p) p.checkpoint = { position: s.position.toArray(), quaternion: s.quaternion.toArray(), segment: seg };
						this.onCheckpoint?.(s);
					}
					if (sd.exit) this._exit(s, sd.exit === 'secret');
				}
			}
			if (seg >= 0) s.lastSeg = seg;
		}
		if (!this._othersCross) return;
		for (const e of this.enemies.list) {
			const seg = e.segment;
			if (seg >= 0 && seg !== e.lastSeg && e.lastSeg >= 0 && !e.dead) {
				const k = segments[e.lastSeg].neighbors.indexOf(seg);
				const sd = k >= 0 ? sides.get(e.lastSeg * 6 + k) : null;
				// A robot knocked through by a player's shot crosses as that player.
				if (sd?.others && sd.crossed) this.gameplay.run(sd.crossed, { event: 'SideCrossed', region: this.name, segment: segments[e.lastSeg].key, side: k,
					player: e.movedBy?.id ?? null, ship: e.movedBy ?? undefined, category: 'robot', objectType: e.robotId, instance: instanceOf(e) });
			}
			if (seg >= 0) e.lastSeg = seg;
		}
		// Towed or pushed objects cross as the ship responsible for the motion.
		for (const o of this.objects.list) {
			const seg = o.segment;
			if (seg >= 0 && seg !== o.lastSeg && o.lastSeg >= 0) {
				const k = segments[o.lastSeg].neighbors.indexOf(seg);
				const sd = k >= 0 ? sides.get(o.lastSeg * 6 + k) : null;
				if (sd?.others && sd.crossed) {
					const by = o.towedBy ?? o.movedBy;
					this.gameplay.run(sd.crossed, { event: 'SideCrossed', region: this.name, segment: segments[o.lastSeg].key, side: k,
						player: by?.id ?? null, ship: by ?? undefined, category: 'object', objectType: o.type, instance: instanceOf(o) });
				}
			}
			if (seg >= 0) o.lastSeg = seg;
		}
		// Projectiles too, as their shooter (a robot's carry no player).
		for (const p of this.projectiles.list) {
			const seg = this.level.trackSegment(p._seg ?? -1, p.pos.x, p.pos.y, p.pos.z);
			if (seg >= 0 && p._seg >= 0 && seg !== p._seg) {
				const k = segments[p._seg].neighbors.indexOf(seg);
				const sd = k >= 0 ? sides.get(p._seg * 6 + k) : null;
				if (sd?.others && sd.crossed) this.gameplay.run(sd.crossed, { event: 'SideCrossed', region: this.name, segment: segments[p._seg].key, side: k,
					player: p.ship?.id ?? null, ship: p.ship ?? undefined, category: 'projectile', weapon: p.weapon, damage: p.damage, instance: null });
			}
			p._seg = seg;
		}
	}

	// ---- campaign objects and the tractor beam

	// What happened to a placed thing (an object, a robot, a powerup): its own handlers for it run.
	_objectEvent(o, slot, ship, detail) {
		const handlers = o.on?.[slot];
		if (!handlers?.length) return;
		const event = { contact: 'ObjectContact', hit: 'ObjectHit', destroyed: 'ObjectDestroyed', collected: 'ObjectCollected' }[slot];
		this.gameplay.run(handlers, { event, region: this.name, segment: this.level.segments[o.segment]?.key,
			category: o.isObject ? 'object' : o.robotId !== undefined ? 'robot' : 'powerup', objectType: o.type ?? o.robotId ?? o.powerup,
			instance: instanceOf(o), player: ship?.id ?? null, ship: ship ?? undefined, ...detail });
	}

	// A player bumped a terminal or save station (the page shows it).
	_useObject(o, ship) {
		if (o.def.mode === 'terminal') this.onTerminal?.(ship, o);
		else if (o.def.mode === 'save') this.onSaveStation?.(ship, o);
	}

	// The nearest thing `ship` could tow (rear view indicates it): a free
	// towable object, or a robot whose campaign entry allows it, any of it in
	// the beam's cone, in sight.
	towTarget(ship) {
		let best = null, bestD = TOW_RANGE;
		ship.forward(_v).negate();
		for (const o of [...this.objects.list, ...this.enemies.list]) {
			if (o.dead || o.towedBy || !(o.isObject ? o.def.towable : !o.reactor && this.campaign.robots[o.robotId]?.towable)) continue;
			const d = _n.subVectors(o.position, ship.position).length(), along = _n.dot(_v);
			if (d >= bestD || along <= 0 || Math.sqrt(Math.max(0, d * d - along * along)) > along * TOW_CONE + o.radius) continue;
			if (this.world.lineClear(ship.position, o.position)) { best = o; bestD = d; }
		}
		return best;
	}

	// Fire in rear view: take the indicated target, or let the present one go.
	_tractor(p) {
		if (p.tow) return this._releaseTow(p);
		if (!p.ship.caps?.tractor) return;
		const t = this.towTarget(p.ship);
		if (!t) return;
		p.tow = t;
		t.towedBy = p.ship;
		t.movedBy = p.ship;
		p.ship.sfx?.play('switch2');
	}

	_releaseTow(p) {
		if (!p?.tow) return;
		p.tow.towedBy = null;
		p.tow = null;
		p.ship.sfx?.play('switch2');
	}

	// Each towed thing follows a point just behind its ship, by swept
	// collision, slower the heavier it is; too far stretched, the tow snaps.
	// A towed robot's own AI holds still meanwhile (its `hold`).
	_tows(dt) {
		for (const p of this.pilots.values()) {
			const t = p.tow, s = p.ship;
			if (!t) continue;
			const gone = t.dead || (t.isObject && !this.objects.list.includes(t));
			if (gone || !s.alive || s.exited || !s.caps?.tractor || t.position.distanceTo(s.position) > TOW_BREAK) { this._releaseTow(p); continue; }
			_n.set(0, 0, 1).applyQuaternion(s.quaternion).multiplyScalar(s.radius + t.radius + 3).add(s.position).sub(t.position);
			const d = _n.length();
			const speed = Math.min(TOW_SPEED, d * 6) / Math.max(1, (t.def?.mass ?? 4) / 4);
			t.velocity.copy(_n.divideScalar(d || 1).multiplyScalar(speed));
			this._towNormals.length = 0;
			this.world.moveSphere(t.position, t.velocity.x * dt, t.velocity.y * dt, t.velocity.z * dt, t.radius, this._towNormals);
			slide(t.velocity, this._towNormals);
			if (t.isObject) t.object?.position.copy(t.position);
			else { t.hold = 0.2; t.movedBy = s; } // (a robot: its AI waits, and it crosses as its tower)
		}
	}

	// The segment a ship is in acts on it: a typed hazard (unless something
	// aboard resists its type), a resource (the classic energy center,
	// generalized), and a speed limit.
	_environment(ships, dt) {
		for (const s of ships) {
			if (!s.alive || s.segment < 0) continue;
			const seg = this.level.segments[s.segment];
			const h = seg.hazard;
			if (h?.rate > 0 && !s.caps?.resist?.has(h.type) && (!h.when || this.gameplay.eval(h.when))) s.damage(h.rate * dt, false);
			const r = seg.resource;
			if (r?.rate) {
				if (r.type === 'energy') s.energy = Math.max(0, Math.min(s.caps?.maxEnergy ?? 200, s.energy + r.rate * dt));
				else if (r.type === 'shields') s.shields = Math.max(1, Math.min(s.caps?.maxShields ?? 200, s.shields + r.rate * dt));
			}
			if (seg.limit > 0 && s.velocity.lengthSq() > seg.limit * seg.limit) s.velocity.setLength(seg.limit);
		}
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
		// Looking back with a tractor beam, the trigger is the beam's.
		const towing = cmd.rear && s.alive && s.caps?.tractor;
		if (towing && cmd.firePress) this._tractor(p);
		this.projectiles.lag = cmd.view > 0 ? THREE.MathUtils.clamp(this.tick - cmd.view, 0, MAX_LAG) : 0;
		p.arsenal.update(TICK, towing ? { ...cmd, fire: false, firePress: false } : cmd, s, this.enemies);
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

	// Debug (L, with main.js's ?debug): every weapon and tool at its maximum,
	// and all the energy and shields the ship can carry, homing selected.
	_loadout(s, arsenal) {
		if (!s.alive) return;
		for (const [t, d] of Object.entries(this.campaign.inventory)) {
			const m = d.mode ?? {};
			if (m.weapon || m.ammo || m.quad || m.afterburner || m.tractor) s.inventory.set(t, d.max ?? 1);
		}
		recompute(s, this.campaign);
		s.energy = Math.max(s.energy, s.caps.maxEnergy);
		s.shields = Math.max(s.shields, s.caps.maxShields);
		arsenal.secondary = 1; // homing
		s.hud?.message('FULL LOADOUT', 1.5);
		s.sfx?.play('switch'); // the weapon-switch sound
	}

	_picked(ship, kind, label, item, flash) {
		const hud = ship.hud;
		if (flash) hud?.flash(flash);
		hud?.message(label ?? { shield: '+SHIELD', energy: '+ENERGY' }[kind], 1);
		// A key is the picker's own now; the others still hear who has it.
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

	// The reactor (or the last boss) destroyed by `by`: its handlers run (the
	// classic reactor doors open through them) and the countdown starts (the
	// pages show and play it: main.js).
	_reactorDestroyed(by) {
		const handlers = [...this.level.reactor?.on?.destroyed ?? [], ...this.level.settings.onReactorDown ?? []];
		const ship = by?.isShip ? by : null;
		this.gameplay.run(handlers, { event: 'ObjectDestroyed', category: 'reactor', region: this.name, instance: this.level.reactor?.key, player: ship?.id ?? null, ship });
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
				this._releaseTow(p);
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

	// Ship `s`'s contents flung out from it: a shield and an energy orb, its
	// cloak if it was cloaked, and its inventory's spew dispositions in pickup denominations; what it
	// retains waits for its next ship (_place). A spewed weapon that carries
	// rider ammo comes out empty: its rounds spew as their own packs.
	_spew(s) {
		const { pickups, rand } = this;
		if (this.rules === 'anarchy') for (const t of Object.values(KEY_TYPES)) s.inventory.delete(t); // (every ship has them all there)
		const { spew, retained } = onDeath(s, this.campaign);
		const p = this.pilots.get(s.id);
		if (p) p.retained = retained;
		s.inventory = new Map();
		recompute(s, this.campaign);
		if (s.cloak > 0) spew.push(CLOAK_POWERUP); // (cloaked when it was destroyed)
		s.cloak = 0;
		for (const id of [SHIELD_POWERUP, ENERGY_POWERUP, ...spew]) {
			const vel = _n.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).multiplyScalar(DROP_SPEED).add(s.velocity);
			pickups.spawn(id, s.position, { vel, ammo: this.campaign.pickups[id]?.ammo ? 0 : undefined });
		}
	}

	// A click on the inventory overlay: one item of `type` leaves the ship as
	// the smallest pickup denomination it can afford (inventory.js drop),
	// drifting out behind, clear of being taken straight back.
	dropItem(ship, type) {
		const d = drop(ship, type, this.campaign);
		if (!d) return null;
		_n.set(0, 0, 1).applyQuaternion(ship.quaternion);
		const at = _v.copy(ship.position).addScaledVector(_n, ship.radius + 6);
		this.pickups.spawn(d.id, at, { vel: _n.multiplyScalar(DROP_SPEED).add(ship.velocity), ammo: this.campaign.pickups[d.id]?.ammo ? 0 : undefined });
		return d;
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
