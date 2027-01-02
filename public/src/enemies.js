// Enemy robots, their AI, and pickups.
//
// AI summary (numbers from gamedata.json). A robot not yet alerted waits at
// home; one that sees the ship dodges its shots and shoots back. Otherwise
// it acts on its behavior, the level's setting for it (level.js):
//   still    holds its place (dodging shots, then back), turning to fight;
//            a melee one that sees the ship turns normal for good
//   normal   sees the ship: keeps to circle_distance (ranged) or closes in
//            (melee). Lost it: goes where it was last seen, heard or shot
//            from, and gives up after FORGET_TIME
//   run      flees from the ship, segment by segment, until it's been out of
//            sight RUN_CALM seconds; fights only when cornered
//   station  fights within STATION_LEASH segments of its station, then
//            goes back to it
// Robots find their way through sides they can pass (not doors that aren't
// open: they don't open doors). Robots a materialization centre makes
// (matcens.js) act as normal, after the ship; robots another robot leaves behind act as normal.
// With more than one ship (room.js), each robot is after one (_target): the
// one that alerted it, until another it can see is closer, or hits it.
// Bosses (gamedata.json's boss) act on their behavior too, but once alerted
// they fight for BOSS_FIGHT_TIME, cloak, teleport to another spot in their
// room (_bossRoom), decloak, and fight again. Cloaking, they hold fire.
// Destroyed, a boss dies over BOSS_DEATH_TIME (_bossDying) before it blows up.
import * as THREE from 'three';
import { bfs, downhill, centroid, powerupKind, clock } from './levelutil.js';
import { loadGltf } from './gltf.js';
import { trackAnimated, animateModelTexture } from './textures.js';
import { glows } from './bloom.js';
import { cloaked } from './distort.js';
import { MaskedMaterial } from './glowmask.js';
import { gameData, ASSETS } from './data.js';
import { ROBOT_CHILDREN, weaponStats } from './weapons.js';
import { PICKUPS, POWER_TIME, VULCAN_PICKUP, grant, topUpAmmo } from './inventory.js';
import { MODEL_DEFAULTS, GLOW_MASKS, DIFFICULTIES, DEFAULT_DIFFICULTY, atDifficulty } from './robots.js';
import { lavaBurn, dragRate, faceAlong, ROBOT, CLOAK_RAMP } from './player.js';
import { spriteSize } from './effects.js';
import { slide } from './collision.js';

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _goal = new THREE.Vector3(), _face = new THREE.Vector3(), _side = new THREE.Vector3();
const _helper = new THREE.Object3D();
const _lit = new THREE.Color(), _tint = new THREE.Color();
const _q = new THREE.Quaternion(), _box = new THREE.Box3();
const _gp = new THREE.Vector3(); // (_clearTo's)
const FWD = new THREE.Vector3(0, 0, 1);

// Stand-ins for data a robot's entry leaves out (mass: the usual robot's).
const ROBOT_BASE = { hp: 30, radius: 3, mass: 4, speed: 34, turn: 4, score: 100, keepDist: 45 };
// How far a robot can see at difficulty `d` (the data doesn't say): 120 on trainee, 20 more a level.
const sightAt = d => 120 + d * 20;

// The robots' and the reactor's shots (weaponStats, after
// loadRobotModels), at difficulty `d` (or all); room.js loads their sprites
// for Projectiles.
export function robotShots(d) {
	const shots = [...shotsById.values(), reactorData.shots].flatMap(s => d === undefined ? s : [s?.[d]]).filter(Boolean);
	return [...shots, ...shots.map(s => s.children?.stats).filter(Boolean)];
}

// How the reactor (or a robot whose data has none) explodes: the data's usual explosion.
const DEFAULT_DEATH_CLIP = 0, DEFAULT_DEATH_SOUND = 'sounds/explode1.wav';

// Fire timing for a robot with a weapon but no firing_wait.
const DEFAULT_FIRING = { fireDelay: [1.5, 2.5], burst: 1 };

// A robot's stats at difficulty `d`: gamedata.json's (hp, score, radius:
// its model's, fire timing, shot) over ROBOT_BASE.
function robotDef(robotId, d) {
	const id = Number(robotId), radius = dataModels[modelOf(id)]?.radius;
	const data = dataById.get(id);
	const def = { ...ROBOT_BASE, sight: sightAt(d), ...(radius > 0 && { radius }), ...data?.stats, ...data?.levels[d], ...firingById.get(id)?.[d] };
	def.shot = shotsById.get(id)?.[d] || undefined; // none: melee
	if (def.shot && !def.fireDelay) Object.assign(def, DEFAULT_FIRING);
	return def;
}

// ---------------------------------------------------------------- models

// Models from assets/models/ (model_NN.gltf, by gamedata.json model
// number), shown as MODEL_DEFAULTS says, lit by themselves by `glow`. A
// robot's model must have loaded (loadRobotModels) before it spawns; one
// whose model fails to load (or that has none) isn't spawned.
const pad2 = n => String(n).padStart(2, '0');
let dataModels = {}; // gamedata.json models, by number
const dataById = new Map(); // robot id -> { model (number), stats: { hp, score, ... } } from gamedata.json
const modelOf = id => dataById.get(Number(id))?.model;
const models = new Map(); // 'number:glow' -> Promise of its template Group (null if it failed)
const loaded = new Map(); // the same, once loaded
function loadModel(n, glow = MODEL_DEFAULTS.glow) {
	const key = `${n}:${glow}`;
	if (!models.has(key)) models.set(key, loadGltf(`models/model_${pad2(n)}.gltf`).then(
		async g => {
			const maps = new Map();
			g.traverse(o => { if (o.isMesh && o.material.map) maps.set(o.material.map, o.material.name); });
			// Those with lights are smoothed far off (their other frames and mask
			// copy it): texels that come and go make the lights' spill shimmer.
			for (const [map, name] of maps) if (GLOW_MASKS.has(name)) Object.assign(map, { minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });
			await Promise.all([...maps].map(([map, name]) => animateModelTexture(map, `textures/${name}.png`)));
			return new THREE.Group().add(prepModel(g, glow));
		}).catch(err => { console.warn(`model ${n}: ${err.message}`); return null; })
		.then(t => { loaded.set(key, t); return t; }));
	return models.get(key);
}
// Model `n`'s template as robots show it, if it's loaded.
const template = n => loaded.get(`${n}:${MODEL_DEFAULTS.glow}`) ?? null;
// A copy of model `n` as robots show it, once loaded (null if it won't
// load). Online, the other ships are player_ship's model.
export const modelCopy = n => loadModel(n).then(t => t && fromTemplate(t));

// Player colours: player_ship's model's textures 4 and 5 (shipN-4 and
// shipN-5, player 1's) are player N's on its ship. paintShip(mesh, n, gd):
// `mesh`, a copy of that model, in player number n's colours (0-7: blue, red,
// green, purple, orange, brown, light green, yellow).
const shipImages = new Map(); // file -> Promise of its image
export function paintShip(mesh, n, gd) {
	const files = gd.models?.[gd.player_ship?.model]?.textures?.slice(4, 6) ?? [];
	mesh.traverse(o => {
		const file = o.isMesh && o.material.map && files.find(f => f.endsWith(`/${o.material.name}.png`));
		if (!file) return;
		const own = file.replace(/ship1-/, `ship${n + 1}-`);
		if (!shipImages.has(own)) shipImages.set(own, new THREE.ImageLoader().loadAsync(ASSETS + own));
		const m = o.material = o.material.clone();
		shipImages.get(own).then(img => {
			m.map = m.map.clone(); // (a copy shares its image: given its own)
			m.map.source = new THREE.TextureSource(img);
			m.map.needsUpdate = true;
		}, err => console.warn(`${own}: ${err.message}`));
	});
}
const gunsById = new Map(); // robot id -> gamedata.json gun points [{point, submodel}]
// (These two, and dataById's levels, by difficulty: an array of DIFFICULTIES.)
const shotsById = new Map(); // robot id -> shot settings from its weapon (null: melee, no shots)
const firingById = new Map(); // robot id -> fire timing from gamedata.json (firing_wait, rapidfire_count)
const weaponModels = new Map(); // weapon id -> template Group for its 3D model (outer + inner)
// A robot's shot's 3D model, if it's drawn as one (loaded with its robot: loadRobotModels).
export const shotModel = s => s.render === 'polymodel' ? weaponModels.get(s.id) ?? null : null;

// A robot's shot: its weapon in gamedata.json (weaponStats), shown in
// ROBOT_SHOT_COLOR where a colour is wanted (its muzzle light), with what it
// bursts into (ROBOT_CHILDREN), if anything, at difficulty `d`. Null for a
// melee robot.
const ROBOT_SHOT_COLOR = 0xff8844;
function robotShot(robot, wid, w, gd, d) {
	if (robot.attack_type === 1) return null; // claws: melee only
	const stats = (id, w) => ({ ...weaponStats(id, w, gd.models, d), color: ROBOT_SHOT_COLOR });
	const shot = stats(wid, w);
	const c = ROBOT_CHILDREN[wid], cw = c && gd.weapons?.[c.weapon];
	if (cw) shot.children = { stats: stats(c.weapon, cw), count: c.count };
	return shot;
}
// That at every difficulty (DIFFICULTIES' order).
const robotShotsAt = (...a) => DIFFICULTIES.map((_, d) => robotShot(...a, d));

// A robot's fire timing from gamedata.json at difficulty `d`: a volley every
// firing_wait seconds (a little jitter so robots don't fire in step) of
// rapidfire_count shots, 1/8 s apart (or half the wait, if that's shorter).
function robotFiring(robot, d) {
	const at = a => atDifficulty(a, d);
	const wait = at(robot.firing_wait), count = at(robot.rapidfire_count);
	if (!(wait > 0)) return null;
	return { fireDelay: [wait * 0.9, wait * 1.1], burst: Math.max(1, count | 0), burstGap: Math.min(0.125, wait / 2) };
}

// Prepares a loaded model: facing (MODEL_DEFAULTS), self-lighting,
// and its lights (GLOW_MASKS).
function prepModel(g, glow) {
	g.rotation.y = MODEL_DEFAULTS.turn;
	g.traverse(o => {
		if (!o.isMesh) return;
		if (o.material.map && GLOW_MASKS.has(o.material.name)) o.material = MaskedMaterial.from(o.material);
		const mat = o.material;
		if (mat.map) { mat.emissiveMap = mat.map; mat.emissive.setScalar(glow); }
		else mat.emissive.copy(mat.color).multiplyScalar(glow);
	});
	return g;
}

// ---------------------------------------------------------------- reactor
// The reactor, from gamedata.json: model (object_types' reactor, and the
// next model as its wreck), strength, guns (reactor.guns) and weapon 6, the
// original's reactor weapon. It doesn't move; it fires from whichever gun
// faces the player best, every (5 - difficulty) / 4 seconds while it can
// see the player.
const REACTOR_WEAPON = 6;
const reactorData = { template: null, wreck: null, guns: [], hp: 200, radius: 10, shots: null }; // (shots: by difficulty)

async function loadReactor(gd) {
	const t = (gd.object_types || []).find(o => o.type === 'reactor');
	if (!t) return;
	reactorData.hp = t.strength > 0 ? t.strength : 200;
	reactorData.radius = gd.models?.[t.id]?.radius || 10;
	reactorData.guns = (gd.reactor?.guns || []).map(g => ({ ...g, submodel: 0 }));
	const w = gd.weapons?.[REACTOR_WEAPON];
	if (w) reactorData.shots = robotShotsAt({}, REACTOR_WEAPON, w, gd);
	[reactorData.template, reactorData.wreck] = await Promise.all([loadModel(t.id), loadModel(t.id + 1)]);
}

// Vclip ids robots explode with (and a dying boss's small explosions),
// after loadRobotModels; room.js loads them into Effects.
export function explosionClips() {
	return [...new Set([...[...dataById.values()].flatMap(d => [d.stats.hitClip, d.stats.deathClip]),
		...robotShots().flatMap(s => [s.impact?.wallClip, s.impact?.robotClip]),
		FIREBALL_CLIP] // (bosses dying, and ships: room.js)
		.filter(c => c !== null && c !== undefined && c >= 0))];
}

// Powerup ids robots may leave behind (after loadRobotModels); room.js
// loads their sprites.
export function dropPowerups() {
	return [...new Set([...dataById.values()].map(d => d.stats.contains)
		.filter(c => c?.type === 'powerup').map(c => c.id))];
}

// Loads these robot ids' data and models, and the reactor's.
export function loadRobotModels(ids) {
	return gameData().then(gd => Promise.all([...robotData(gd, ids), loadReactor(gd), ...loadModels(ids)]));
}

// Reads these robots' entries from gamedata.json; returns the jobs loading
// their weapons' models.
function robotData(gd, ids) {
	dataModels = gd.models ?? {};
	const jobs = [];
	for (const id of new Set(ids)) {
		const robot = gd.robots?.[id];
		if (!robot) continue;
		const melee = robot.attack_type === 1;
		dataById.set(Number(id), {
			model: robot.model ?? null,
			// Its stats at each difficulty (DIFFICULTIES' order).
			levels: DIFFICULTIES.map((_, d) => {
				const at = a => atDifficulty(a, d);
				const speed = at(robot.max_speed), turnTime = at(robot.turn_time), circle = at(robot.circle_distance), evade = at(robot.evade_speed);
				return {
					...(robot.strength > 0 && { hp: robot.strength }),
					...(speed >= 0 && { speed }),
					...(circle >= 0 && { keepDist: circle }), // circle_distance: how far off it hangs
					// Melee robots hit by touching, for their weapon's damage (see _dataMove).
					...(melee && { meleeDamage: at(gd.weapons?.[robot.weapon]?.strength) || 3 }),
					evade: evade > 0 ? evade : 0, // evade_speed: dodging shots coming at it
					// turn_time: the original's turn rate; facing closes on its goal at 1/turn_time per second.
					...(turnTime > 0 && { turn: 1 / turnTime }),
					// field_of_view: a robot not yet after the ship notices it only
					// within this cone (the cosine of its half-angle).
					...(typeof at(robot.field_of_view) === 'number' && { fov: at(robot.field_of_view) }),
				};
			}),
			stats: {
				...(robot.score > 0 && { score: robot.score }),
				melee,
				// contains: what it leaves when destroyed (or nothing).
				contains: robot.contains?.count > 0 ? robot.contains : null,
				// Explosions: explosion_vclip where a shot hits it, death_vclip
				// in its place when destroyed, each with its sound.
				hitClip: robot.explosion_vclip ?? null, hitSound: robot.explosion_sound || null,
				deathClip: robot.death_vclip ?? null, deathSound: robot.death_sound || null,
				// see_sound when it spots the ship; a melee robot's attack_sound
				// as it closes to strike, claw_sound when it does.
				seeSound: robot.see_sound || null, attackSound: robot.attack_sound || null, clawSound: robot.claw_sound || null,
				cloaked: robot.cloak_type > 0, // cloak_type: always cloaked
				boss: robot.boss > 0, // boss: cloaks and teleports (_boss), dies slowly (_bossDying)
				// Dying (a boss): its model's dying_model, if any, and BOSS_DYING_SOUNDS' sound.
				...(gd.models?.[robot.model]?.dying_model != null && { dyingModel: gd.models[robot.model].dying_model }),
				...(robot.boss > 0 && { dyingSound: BOSS_DYING_SOUNDS[robot.boss] ?? null }),
				lighting: robot.lighting > 0 ? robot.lighting : 0, // the light it gives off (main.js)
				...(robot.mass > 0 && { mass: robot.mass }), // how hard shots knock it (Enemy.damage)
				// Its velocity closes on the one it wants at its drag's rate
				// (dragRate), and its debris slows at it.
				drag: dragRate(robot.drag > 0 ? robot.drag : 0),
			},
		});
		// Robots it can leave behind need their data and models too.
		if (robot.contains?.type === 'robot') for (const more of robotData(gd, [robot.contains.id].filter(c => !dataById.has(c)))) jobs.push(more);
		if (robot.guns?.length) gunsById.set(Number(id), robot.guns);
		firingById.set(Number(id), DIFFICULTIES.map((_, d) => robotFiring(robot, d)));
		const w = gd.weapons?.[robot.weapon];
		if (!w) continue;
		shotsById.set(Number(id), robotShotsAt(robot, robot.weapon, w, gd));
		if (w.render_type === 'polymodel' && !weaponModels.has(robot.weapon)) {
			weaponModels.set(robot.weapon, null);
			jobs.push(loadWeaponModel(robot.weapon, [w.model, w.model_inner]));
		}
	}
	return jobs;
}

// The robots' models, and their dying models (a boss's: its model's
// dying_model in gamedata.json), with those of robots they may leave behind.
function loadModels(ids) {
	for (const [, d] of dataById) if (d.stats.contains?.type === 'robot') ids = [...ids, d.stats.contains.id];
	return [...new Set(ids)].flatMap(id => [modelOf(id), dataById.get(Number(id))?.stats.dyingModel])
		.filter(n => n !== null && n !== undefined).map(n => loadModel(n));
}

// A gamedata.json weapon's 3D model for the player's guns (null: it has none).
export async function weaponModel(wid) {
	const w = (await gameData()).weapons?.[wid];
	if (w?.render_type === 'polymodel' && !weaponModels.get(wid)) await loadWeaponModel(wid, [w.model, w.model_inner]);
	return weaponModels.get(wid) || null;
}

// A weapon's 3D look: its model with the inner one (a laser's core) inside,
// at the robots' scale, lit by itself.
async function loadWeaponModel(wid, ids) {
	const parts = await Promise.all(ids.filter(m => m !== null && m !== undefined).map(m => loadModel(m, 1)));
	if (!parts.length || parts.includes(null)) { console.warn(`weapon ${wid} model: not loaded; drawn as a glow`); return; }
	const g = new THREE.Group();
	for (const p of parts) g.add(p.clone());
	// With an inner model, the outer one is a glow around it: drawn
	// additively, so it's see-through and brightens what's behind it.
	if (parts.length > 1) g.children[0].traverse(o => {
		if (!o.isMesh) return;
		const m = o.material;
		o.material = new THREE.MeshBasicMaterial({ color: m.color, map: m.map || null, transparent: true,
			blending: THREE.AdditiveBlending, depthWrite: false, fog: false }); // (fog would add its colour)
	});
	// Bolts and flares glow; missiles don't (their trails do).
	if (!((await gameData()).weapons[wid].damage_radius > 0)) g.traverse(o => { if (o.isMesh && !o.material.transparent) glows(o.material); });
	weaponModels.set(wid, g);
}

// Markers at a model's gun points (gamedata.json robots[id].guns), added to
// the submodel each sits on, so shots leave from the guns whatever the
// model's pose. Points are in the level's (Descent) axes: the model files
// flip z.
function addGuns(mesh, guns) {
	const out = [];
	for (const g of guns || []) {
		const node = mesh.getObjectByName(`submodel_${g.submodel}`);
		if (!node) continue;
		const m = new THREE.Object3D();
		m.position.set(g.point[0], g.point[1], -g.point[2]);
		if (g.direction) m.userData.direction = new THREE.Vector3(g.direction[0], g.direction[1], -g.direction[2]);
		node.add(m);
		out.push(m);
	}
	mesh.userData.guns = out;
}

// A copy of a loaded model with its own materials (hit flashes are per robot).
function fromTemplate(t) {
	const g = t.clone(true), hull = [];
	g.traverse(o => { if (o.isMesh) { o.material = trackAnimated(o.material.clone()); hull.push(o.material); } });
	g.userData = { hull, hullGlow: hull.map(m => m.emissive.clone()) };
	return g;
}

// ---------------------------------------------------------------- enemy

class Enemy {
	constructor(mesh, pos, rand, def) {
		this.def = def;
		this.mesh = mesh;
		this.position = mesh.position.copy(pos);
		this.home = pos.clone();
		this.homeSeg = -1; // the segment home is in (-1: where it starts)
		this.behavior = 'normal'; // see the AI summary
		this.lastKnownSeg = -1; // the segment of lastKnown
		// Stuck: the opening it's heading through (segment * 6 + side, -1:
		// none), for how long it's barely moved, and one to keep off a while.
		this.via = -1; this.stuckTime = 0; this.avoidSide = -1; this.avoidUntil = 0;
		this._prev = pos.clone();
		this.cloak = 0; // how far cloaked, 0-1 (a boss's cycle; `def.cloaked` is always)
		this.boss = null; // a boss's cycle: { state, time, room }
		this.velocity = new THREE.Vector3();
		this.hp = this.def.hp;
		this.radius = this.def.radius;
		this.dead = false;
		this.alerted = false;
		this.sinceSeen = 99;
		this.lastKnown = new THREE.Vector3();
		this.fireTimer = 1;
		this.warmup = 0;
		this.burstLeft = 0;
		this.flash = 0;
		this.contactCooldown = 0;
		this.segment = -1;
		this.phase = rand() * 10;
		this.orbitAxis = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
		this.slot = Math.floor(rand() * 16); // spreads out a crowd's distances (the original's objnum & 0xf)
		this.meleeMode = null; this.meleeTimer = 0; // melee robots after a hit: 'retreat' or 'strafe' for a while
		this.target = null; // the ship it's after (Enemies._target)
		this.hitBy = null;  // the ship that hit it last (its score, if it's destroyed)
		this.provoked = new Set(); // player ids that hurt it enough: targets for good (saved)
		this.movedBy = null; // the ship whose shot last knocked it (crossing attribution; cleared as it moves on its own)
		this._normals = [];
		this._tris = []; // wall triangles touched this frame
	}

	// `at`: where the shot hit, for its hit explosion (none for splash).
	// `by`: the ship whose shot it was.
	damage(amount, impulse, at, by = null, weapon = undefined) {
		if (this.dead) return;
		if (by) this.hitBy = by;
		// More than 10 damage in one attributed blow (a splash counts) provokes
		// it against that player for the rest of its life; smaller hits never
		// add up to that.
		if (by?.isShip && amount > 10) this.provoked.add(by.id);
		this.onHit?.(at, by, { damage: amount, weapon }); // (Enemies.spawn: the explosion, and it's after the ship)
		if (this.safe) return; // (the reactor, while anarchy's rules keep it safe: room.js)
		this.hp -= amount;
		this.flash = 0.12;
		// A shot's momentum (its velocity x the weapon's mass) knocks it by
		// that over its own mass (gamedata.json robots' mass), as the original.
		if (impulse) { this.velocity.addScaledVector(impulse, 1 / this.def.mass); if (by?.isShip) this.movedBy = by; }
		if (this.hp <= 0 && !this.def.boss) this.dead = true; // (a boss dies slowly: _bossDying)
	}
}

// ---------------------------------------------------------------- manager

export class Enemies {
	constructor(scene, world, level, projectiles, effects, sfx, pickups, rand) {
		Object.assign(this, { scene, world, level, projectiles, effects, sfx, pickups, rand });
		this.list = [];
		this.wrecks = []; // destroyed reactor models left in place
		this.debris = []; // pieces of destroyed robots (_breakUp)
		this.reactor = null; // the live reactor, if any
		this.ships = []; // the room's ships in play (update)
		this.anarchy = false; // set by the room: ships are targets too (bestTarget), and robots score nothing
		this._live = []; // (update's separation)
		this.difficulty = DEFAULT_DIFFICULTY; // (DIFFICULTIES' index: the room's)
		this.flow = null;
		this.flowTimer = 0;
		this._paths = new Map(); // segment -> path distances to it (_distTo)
		// Whether a robot can cross side `side` of segment `seg` (this.passable, set by the room).
		this._pass = (seg, side) => !this.passable || this.passable(seg, side);
		this.lastId = 0;
		// On a server, nothing's drawn: debris, wrecks and the robots' looks are left out.
		this.headless = false;
		// (p, out Color, segment) -> the light at p, set by main.js (lights.js's lightAt).
		this.lightAt = null;
		// The ships' two laser guns, ship-relative (set by the room): robots see
		// and shoot at a ship peeking round a corner by them (_clearTo).
		this.shipGuns = [];
		// (e, ship) -> may it target that ship (set by the room: the campaign's
		// robot eligibility); a provoked robot always may.
		this.eligible = null;
		this.onEvent = null;
	}

	_ok(e, s) { return !s || !this.eligible || this.eligible(e, s); }

	// `robotId`: the level's robot id (gamedata.json's robots table). From
	// the level, if it says: `up` and `forward`, the way it faces ([x,y,z];
	// otherwise a random turn), `contains`, what it carries (see _leave),
	// `segment`, the segment it's in, `behavior` (see the AI summary) and
	// `station`, a station robot's station segment (null: where it starts);
	// `key`, its entity's, and `on`, its handlers (onEvent runs them: room.js).
	// `id`: its own (online, the server's). Null if it has no model.
	spawn(pos, robotId, { up = null, forward = null, contains = null, segment = -1, behavior = 'normal', station = null, key = null, on = null } = {}, id = ++this.lastId) {
		const t = template(modelOf(robotId));
		if (!t) { console.warn(`robot ${robotId} has no model; not spawned`); return null; }
		const e = this._add(t, gunsById.get(robotId), pos, robotDef(robotId, this.difficulty), id), mesh = e.mesh;
		e.robotId = robotId;
		e.contains = contains;
		e.segment = e.homeSeg = segment;
		e.behavior = behavior;
		if (behavior === 'station' && station !== null && station !== segment && this.level.segments[station]) {
			e.homeSeg = station;
			e.home.fromArray(this.level.segments[station].center);
		}
		// Hit: its explosion where the shot hit, and it knows where the ship is
		// (the one whose shot it was).
		if (key !== null) Object.assign(e, { entity: key, on });
		e.onHit = (at, by, detail) => {
			this.onEvent?.(e, 'hit', by?.isShip ? by : null, detail);
			if (at) this._hitExplosion(e, at);
			const s = by ?? this._target(e);
			if (s) this._alert(e, s.position, s.segment, HIT_ALERT, s);
		};
		if (up && forward) faceAlong(mesh.quaternion, _v.fromArray(forward), _w.fromArray(up));
		else mesh.quaternion.setFromAxisAngle(_v.set(0, 1, 0), this.rand() * Math.PI * 2);
		// Hidden (main.js's cullRobots), its many parts' matrices aren't worked
		// out each frame. (Guns' getWorldPosition and _breakUp's
		// updateWorldMatrix work theirs out when they need them.)
		mesh.updateMatrixWorld = function (force) { if (this.visible) THREE.Object3D.prototype.updateMatrixWorld.call(this, force); };
		return e;
	}

	// A robot (or the reactor) from model template `t`, with gun points `guns`, in the scene.
	_add(t, guns, pos, def, id) {
		const mesh = fromTemplate(t);
		addGuns(mesh, guns);
		const e = new Enemy(mesh, pos, this.rand, def);
		e.id = id;
		this.scene.add(mesh);
		this.list.push(e);
		return e;
	}

	// A robot a materialization centre makes, at `pos` in `segment`, facing
	// `ship`; after MATCEN_HOLD seconds it goes after that ship.
	// Null if it has no model.
	spawnMaterializing(pos, robotId, segment, ship) {
		const e = this.spawn(pos, robotId);
		if (!e) return null;
		e.segment = segment;
		_helper.position.copy(pos);
		_helper.lookAt(ship.position);
		e.mesh.quaternion.copy(_helper.quaternion);
		this._alert(e, ship.position, ship.segment, 0, ship);
		e.hold = MATCEN_HOLD;
		return e;
	}

	// Puts robot `e` on a ship's trail (`ship`'s, if given: it's after that
	// one now): it knows the ship was at `pos` (in segment `seg`) `ago`
	// seconds ago (or later). One that wasn't after the ship wakes up, after
	// its reaction time.
	_alert(e, pos, seg, ago, ship = null) {
		if (ship && this._ok(e, ship)) e.target = ship; // (one it may not target still wakes it)
		if (!e.alerted) { e.alerted = true; e.warmup = 0.6 + this.rand() * 0.5; }
		e.sinceSeen = Math.min(e.sinceSeen, ago);
		e.lastKnown.copy(pos);
		e.lastKnownSeg = seg;
	}

	// A shot hitting the reactor while it's safe (anarchy: room.js): as at a
	// locked door, its pilot is told (and for how long yet) and it clangs, every SAFE_TELL_EVERY seconds at most.
	_safeHit(e, at, by) {
		if (!by || this.time - (by.safeToldAt ?? -Infinity) < SAFE_TELL_EVERY) return;
		by.safeToldAt = this.time;
		const left = Math.ceil(e.safeLeft); // (Infinity: for good)
		by.hud?.message(`REACTOR INVULNERABLE${left < Infinity ? `<small>FOR ${clock(left)}</small>` : ''}`, 1.5);
		this.sfx.play('doorHit', at ?? e.position);
	}

	// A shot hitting a robot: its explosion_vclip at the hit point, 3/8 of
	// its radius, as in the original.
	_hitExplosion(e, at) {
		if (e.def.hitClip === null || e.def.hitClip === undefined) return;
		this.effects.playClip(e.def.hitClip, at, e.radius * 3 / 8);
		if (e.def.hitSound) this.sfx.playFile(e.def.hitSound, at);
	}

	// What a destroyed robot leaves, as in the original: what the level gave
	// this one (its contains in the editor), always and exactly; otherwise
	// what its kind carries (gamedata.json's contains), with a chance of
	// probability in 16, from 1 to count powerups or robots.
	_leave(e) {
		let c = e.contains, n = c?.count;
		const authored = !!c; // keys only from these: a level can hand a key to a robot
		if (!c) {
			c = e.def.contains;
			if (!c || this.rand() * 16 >= c.probability) return;
			n = 1 + Math.floor(this.rand() * c.count);
		}
		for (let i = 0; i < n; i++) {
			const at = _v.copy(e.position).add(_w.set(this.rand() - 0.5, this.rand() - 0.5, this.rand() - 0.5).multiplyScalar(n > 1 ? e.radius : 3));
			if (c.type === 'robot') {
				const r = this.spawn(at, c.id);
				if (r) r.segment = e.segment;
			} else if (c.type === 'powerup' && (authored || powerupKind(c.id)?.kind !== 'key')) this.pickups.spawn(c.id, at, { life: POWERUP_LIFE });
		}
	}

	// The level's reactor (level.reactor): { segment, position, up, forward }.
	spawnReactor(r, id = ++this.lastId) {
		if (!reactorData.template) { console.warn('the reactor has no model; not spawned'); return null; }
		const e = this._add(reactorData.template, reactorData.guns, _v.fromArray(r.position), {
			hp: reactorData.hp, radius: reactorData.radius, mass: ROBOT_BASE.mass, score: 0, sight: Infinity,
			shot: reactorData.shots?.[this.difficulty], burst: 1, deathClip: DEFAULT_DEATH_CLIP, deathSound: DEFAULT_DEATH_SOUND,
		}, id);
		Object.assign(e, { reactor: true, entity: r.key });
		e.segment = r.segment;
		e.onHit = (at, by) => { if (e.safe) this._safeHit(e, at, by); };
		faceAlong(e.mesh.quaternion, _v.fromArray(r.forward), _w.fromArray(r.up));
		e.mesh.updateMatrixWorld(true);
		return (this.reactor = e);
	}

	_reactorThink(e, dt) {
		for (const s of this.ships) this._pushShip(e, s); // (solid: ships can't fly into it)
		const player = this._target(e);
		if (!e.def.shot || !player?.alive) return;
		e.fireTimer -= dt;
		if (e.fireTimer > 0 || player.cloaked || !this.world.lineClear(e.position, player.position)) return;
		// The gun facing the player best (it must face toward the player at all).
		const guns = e.mesh.userData.guns || [];
		let best = -1, bestDot = 0;
		guns.forEach((g, i) => {
			if (!g.userData.direction) return;
			g.getWorldPosition(_a);
			_b.copy(g.userData.direction).transformDirection(g.matrixWorld);
			const dot = _b.dot(_c.subVectors(player.position, _a).normalize());
			if (dot > bestDot) { bestDot = dot; best = i; }
		});
		e.fireTimer = 0.2; // look again soon if no gun can fire
		if (best < 0) return;
		e.gun = best; // (_shoot's active gun)
		if (this._shoot(e, player, e.position.distanceTo(player.position))) e.fireTimer = (5 - this.difficulty) / 4;
	}

	// Enemy most aligned with `dir` from `from`, within range and visible
	// (not cloaked, nor a boss fading out or in). In anarchy, the other ships
	// in play count too, but for `self`.
	bestTarget(from, dir, minDot, range, self = null) {
		let best = null, bestDot = minDot;
		for (const list of [this.list, this.anarchy ? this.ships : []]) for (const e of list) {
			if (e === self || e.dead || e.alive === false || e.def?.cloaked || e.cloak > 0) continue; // (alive: a ship's)
			_w.subVectors(e.position, from);
			const d = _w.length();
			if (d > range || d < 1e-3) continue;
			const dot = _w.dot(dir) / d;
			if (dot > bestDot && this.world.lineClear(from, e.position)) { best = e; bestDot = dot; }
		}
		return best;
	}

	// A noise (gunfire, a wall bump) `ship` made: robots in earshot wake up
	// and know it came from `pos`; it's all they have to go on while the ship
	// is cloaked.
	// `impact`: a ship's shot hitting a wall there: it wakes only robots not
	// yet after a ship (they turn to it and go to look), and a cloaked ship
	// isn't shot at for it.
	noise(pos, radius, ship, impact = false) {
		let seg;
		for (const e of this.list) {
			if (e.dead || (impact && e.alerted) || e.position.distanceTo(pos) >= radius) continue;
			this._alert(e, pos, seg ??= this.level.segmentAt(pos.x, pos.y, pos.z), HEARD_ALERT, ship);
			if (!impact) e.heard = 0;
		}
	}

	// `ships`: the room's ships in play (none: the robots wait).
	update(dt, ships, time) {
		// Path field toward the ships' segments; paths to other segments
		// (_distTo) are worked out again as doors open and close.
		this.time = time;
		this.ships = ships;
		this.flowTimer -= dt;
		if (this.flowTimer <= 0) {
			this.flowTimer = PATH_REFRESH;
			this._paths.clear();
			this.flow = bfs(this.level.segments, ships.map(s => s.segment), this._pass);
		}

		if (ships.length) for (const e of this.list) if (!e.dead) this._think(e, dt);

		// Separation between robots: in order along x, each against those
		// ahead of it near enough along x to touch it (big: the largest radius).
		const live = this._live;
		let big = 0;
		live.length = 0;
		for (const e of this.list) if (!e.dead) { live.push(e); big = Math.max(big, e.radius); }
		live.sort((a, b) => a.position.x - b.position.x);
		for (let i = 0; i < live.length; i++) {
			const a = live[i];
			for (let j = i + 1; j < live.length && live[j].position.x - a.position.x < a.radius + big; j++) {
				const b = live[j];
				_v.subVectors(b.position, a.position);
				const d = _v.length(), min = a.radius + b.radius;
				if (d < min && d > 1e-4) {
					_v.multiplyScalar((min - d) / d * (a.reactor || b.reactor ? 1 : 0.5));
					if (!a.reactor) a.position.sub(_v);
					if (!b.reactor) b.position.add(_v);
				}
			}
		}

		// Deaths.
		for (let i = this.list.length - 1; i >= 0; i--) {
			const e = this.list[i];
			if (!e.dead) continue;
			if (e.dropped) {
				this.list.splice(i, 1);
				this.remove(e, false);
				if (e.reactor) this.reactor = null;
				continue;
			}
			// The model gives way to its death vclip, 2.5 x its radius as in the original.
			this.effects.playClip(e.def.deathClip ?? DEFAULT_DEATH_CLIP, e.position, e.radius * 2.5);
			this.sfx.playFile(e.def.deathSound || DEFAULT_DEATH_SOUND, e.position);
			this._leave(e);
			this.list.splice(i, 1);
			this.remove(e, true);
			if (e.reactor) {
				this.reactor = null;
				this.onReactorDestroyed?.(e.hitBy);
				continue;
			}
			// Its points go to the ship whose shot hit it last (or the one it was
			// after); none in anarchy, where the score is ships destroyed (room.js).
			const by = e.hitBy ?? e.target ?? this.ships[0];
			this.onEvent?.(e, 'destroyed', e.hitBy);
			if (by && !this.anarchy) { by.score += e.def.score; by.robots++; }
			// The last boss destroyed (a boss level has no reactor): as the reactor's destruction.
			if (e.def.boss && !this.reactor && !this.list.some(o => o.def.boss && !o.dead)) this.onReactorDestroyed?.(e.hitBy);
		}
		this._updateDebris(dt);
	}

	// Silent removal (room.js): no explosion, nothing left behind, no handler, no
	// countdown. Dead at once, and out of the list in the next update (this may be
	// one of its handlers running).
	drop(e) { e.dead = e.dropped = true; }

	// Robot `e` (out of the list) off the scene; `destroyed`: it breaks up
	// (the reactor leaves its wreck).
	remove(e, destroyed) {
		this.scene.remove(e.mesh);
		if (!destroyed || this.headless) return;
		if (!e.reactor) { this._breakUp(e); return; }
		if (!reactorData.wreck) return;
		const w = fromTemplate(reactorData.wreck);
		w.position.copy(e.position);
		w.quaternion.copy(e.mesh.quaternion);
		this.scene.add(w);
		this.wrecks.push(w);
	}

	// A destroyed robot breaks into its submodels: its main body (submodel 0)
	// tumbles where it was, the others fly off in random directions (plus
	// DEBRIS_INHERIT of its velocity). All blow up after DEBRIS_LIFE.
	_breakUp(e) {
		cloakModel(e.mesh, 0, 0); // (a cloaked robot's pieces are seen as themselves)
		e.mesh.updateWorldMatrix(false, true); // (not updateMatrixWorld: skipped while hidden)
		const nodes = [];
		e.mesh.traverse(o => { if (/^submodel_\d+$/.test(o.name)) nodes.push(o); });
		for (const node of nodes) {
			const parts = node.children.filter(c => c.isMesh);
			if (!parts.length) continue;
			// Centred on its parts' bounds, so it tumbles about its middle.
			const box = new THREE.Box3();
			for (const m of parts) { m.geometry.boundingBox || m.geometry.computeBoundingBox(); box.union(_box.copy(m.geometry.boundingBox).applyMatrix4(m.matrix)); }
			const mid = box.getCenter(new THREE.Vector3());
			const piece = new THREE.Group(), hull = [];
			node.matrixWorld.decompose(piece.position, piece.quaternion, piece.scale);
			piece.position.copy(node.localToWorld(mid.clone()));
			for (const m of parts) {
				const c = m.clone();
				c.position.sub(mid);
				c.material = trackAnimated(m.material.clone());
				hull.push(c.material);
				piece.add(c);
			}
			const radius = Math.max(0.5, box.getSize(_w).length() / 2 * piece.scale.x);
			// (Only seen: its own random numbers, not the room's.)
			const rnd = (r) => r[0] + Math.random() * (r[1] - r[0]);
			const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
			const body = node.name === 'submodel_0';
			this.scene.add(piece);
			this.debris.push({
				mesh: piece, hull, glow: hull.map(m => m.emissive.clone()), radius, def: e.def, segment: e.segment,
				velocity: body ? new THREE.Vector3() : dir.multiplyScalar(rnd(DEBRIS_SPEED)).addScaledVector(e.velocity, DEBRIS_INHERIT),
				axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
				spin: rnd(DEBRIS_SPIN) * (body ? BODY_SPIN : 1), life: rnd(DEBRIS_LIFE), normals: [], tris: [],
			});
		}
	}

	_updateDebris(dt) {
		for (let i = this.debris.length - 1; i >= 0; i--) {
			const d = this.debris[i], p = d.mesh.position;
			d.life -= dt;
			if (d.life <= 0) {
				this._debrisExplosion(d);
				this._removeDebris(d);
				this.debris.splice(i, 1);
				continue;
			}
			d.velocity.multiplyScalar(Math.exp(-d.def.drag * dt));
			d.normals.length = 0; d.tris.length = 0;
			// Walls: it bounces off, losing some speed.
			if (this.world.moveSphere(p, d.velocity.x * dt, d.velocity.y * dt, d.velocity.z * dt, d.radius * 0.5, d.normals, d.tris)) {
				const n = _u.fromArray(d.normals, 0);
				const into = d.velocity.dot(n);
				if (into < 0) d.velocity.addScaledVector(n, -2 * into).multiplyScalar(DEBRIS_BOUNCE);
			}
			d.mesh.quaternion.premultiply(_q.setFromAxisAngle(d.axis, d.spin * dt));
			this._lightHull(d.hull, d.glow, p, d.segment); // (as a robot is, by the light where it was)
		}
	}

	// A model's materials lit: their own glow, plus the light at `p`, in
	// segment `seg` (the level's lights there, explosions, shots, flares,
	// other robots), one value for the whole model as in the original.
	// Emissive is drawn with the texture (prepModel), so it lights the texture.
	_lightHull(hull, glow, p, seg) {
		const lit = this.lightAt ? this.lightAt(p, _lit, seg) : null;
		if (lit) { lit.r = Math.min(1, lit.r); lit.g = Math.min(1, lit.g); lit.b = Math.min(1, lit.b); }
		hull.forEach((m, k) => {
			m.emissive.copy(glow[k]);
			if (lit) m.emissive.add(m.map ? lit : _tint.copy(lit).multiply(m.color));
		});
	}

	// A piece blowing up: the robot's hit explosion (explosion_vclip), sized
	// to the piece; the usual explosion if it has none. Silent: the robot's
	// own death sound covers it.
	_debrisExplosion(d) {
		const clip = d.def.hitClip ?? DEFAULT_DEATH_CLIP;
		this.effects.playClip(clip, d.mesh.position, d.radius * DEBRIS_BLAST, true);
	}

	_removeDebris(d) {
		this.scene.remove(d.mesh);
		for (const m of d.hull) m.dispose();
	}

	// The ship robot `e` is after: the one it was (e.target), unless that's
	// destroyed, out of the mine or gone, or another it can see is closer;
	// with none, the one it sees nearest (the nearest, if it sees none).
	// Eligibility (this.eligible) gates every new acquisition, never the
	// target it already has; with no one it may target, null (it idles).
	_target(e) {
		const ships = this.ships;
		let best = e.target?.alive && ships.includes(e.target) ? e.target : null;
		let bestD = best ? best.position.distanceTo(e.position) : Infinity;
		for (const s of ships) {
			if (s === best || !s.alive || s.cloaked || !this._ok(e, s)) continue;
			const d = s.position.distanceTo(e.position);
			if (d < bestD && d < e.def.sight && this.world.lineClear(e.position, s.position)) { best = s; bestD = d; }
		}
		if (!best) for (const s of ships) if (s.alive && this._ok(e, s) && (!best || s.position.distanceTo(e.position) < bestD)) { best = s; bestD = s.position.distanceTo(e.position); }
		return (e.target = best ?? null);
	}

	_think(e, dt) {
		const def = e.def;
		e.flash = Math.max(0, e.flash - dt);
		e.contactCooldown -= dt;
		if (e.reactor) { this._reactorThink(e, dt); return; }
		e.segment = this.level.trackSegment(e.segment, e.position.x, e.position.y, e.position.z);
		if (e.homeSeg < 0) e.homeSeg = e.segment;
		if (def.boss && e.hp <= 0) { this._bossDying(e, dt); return; }
		if (e.hold > 0) { e.hold -= dt; for (const s of this.ships) this._pushShip(e, s); return; } // just made by a matcen

		// (No ship it may target: it still drifts, goes home and pushes ships off.)
		const player = this._target(e);
		const toP = player ? _v.subVectors(player.position, e.position) : _v.set(0, 0, 1);
		const dist = player ? toP.length() : Infinity;
		const dir = toP.divideScalar(toP.length() || 1); // _v now = unit direction to player
		let sees = !!player && player.alive && !player.cloaked && dist < def.sight && !!this._clearTo(e.position, player);
		if (sees && !e.alerted && def.fov !== undefined) sees = _u.copy(FWD).applyQuaternion(e.mesh.quaternion).dot(dir) > def.fov;

		if (sees) {
			if (e.alerted && e.sinceSeen > 1.5) e.warmup = 0.6 + this.rand() * 0.5; // reaction time, having lost it a while (_alert: not alerted)
			if ((!e.alerted || e.sinceSeen > SEE_SOUND_AFTER) && def.seeSound) this.sfx.playFile(def.seeSound, e.position);
			this._alert(e, player.position, player.segment, 0);
			// A still melee robot could only watch: it comes after the ship from now on.
			if (def.melee && e.behavior === 'still') e.behavior = 'normal';
		} else {
			e.sinceSeen += dt;
			if (e.alerted && e.sinceSeen > FORGET_TIME) this._forget(e);
		}
		e.warmup -= dt;
		// Cloaked ship heard lately: shoot at where the noise was.
		e.heard = (e.heard ?? Infinity) + dt;
		const blind = !sees && player?.alive && player.cloaked && e.alerted && e.heard < HEARD_FIRE_TIME;

		// A boss's fight / cloak / teleport / decloak cycle.
		if (def.boss && player && (e.alerted || (e.boss && e.boss.state !== 'fight'))) this._boss(e, dt, player);

		// Barely moved since last frame while heading through an opening
		// (something in the way: the reactor, other robots): after STUCK_TIME,
		// another way for AVOID_TIME seconds.
		if (e.via >= 0 && e.position.distanceTo(e._prev) < def.speed * dt * 0.2) e.stuckTime += dt;
		else e.stuckTime = 0;
		if (e.stuckTime > STUCK_TIME) { e.avoidSide = e.via; e.avoidUntil = this.time + AVOID_TIME; e.stuckTime = 0; }
		e._prev.copy(e.position);
		e.via = -1;

		// ---- desired velocity, and what to face
		const desired = _w.set(0, 0, 0);
		let faceTarget;
		if (sees) faceTarget = this._evade(e, desired) ? player.position : this._seenMove(e, dt, dir, dist, desired, player);
		else if (e.alerted && player?.alive) faceTarget = this._unseenMove(e, desired, blind);
		else faceTarget = this._goHome(e, desired) ? this._travelFace(e) : null; // at home

		const k = 1 - Math.exp(-def.drag * dt);
		e.velocity.x += (desired.x - e.velocity.x) * k;
		e.velocity.y += (desired.y - e.velocity.y) * k;
		e.velocity.z += (desired.z - e.velocity.z) * k;

		const n = e._normals; n.length = 0;
		const tris = e._tris; tris.length = 0;
		this.world.moveSphere(e.position, e.velocity.x * dt, e.velocity.y * dt, e.velocity.z * dt, e.radius, n, tris);

		const burn = lavaBurn(this.world, tris, dt, e, this.sfx, e.position);
		if (burn > 0) {
			e.hp -= burn;
			e.flash = Math.max(e.flash, 0.05);
			if (e.hp <= 0 && !def.boss) e.dead = true;
		}
		slide(e.velocity, n);
		e.movedBy = null; // (moving on its own now: a push's attribution ends here)

		// ---- facing
		if (faceTarget) {
			_helper.position.copy(e.position);
			_helper.lookAt(faceTarget);
			e.mesh.quaternion.slerp(_helper.quaternion, 1 - Math.exp(-def.turn * dt));
		}

		// ---- ramming / bumping the ships
		// A melee robot closing to strike.
		if (def.melee && def.attackSound && player?.alive && e.position.distanceTo(player.position) < e.radius + player.radius + ATTACK_SOUND_RANGE && e.contactCooldown <= 0 && !e.attackHeard) {
			e.attackHeard = true;
			this.sfx.playFile(def.attackSound, e.position);
		}
		for (const s of this.ships) {
			const closing = this._pushShip(e, s);
			if (closing === null) continue;
			e.velocity.addScaledVector(_u, -Math.max(closing, 10) * 0.6);
			if (e.contactCooldown > 0) continue;
			e.contactCooldown = 0.7;
			s.damage(def.melee ? def.meleeDamage : 3, true, ROBOT);
			if (def.melee) { e.attackHeard = false; if (def.clawSound) this.sfx.playFile(def.clawSound, e.position); }
			// After a hit, a melee robot backs off (75%) or strafes (25%) before coming again.
			if (def.melee) { e.meleeMode = this.rand() < 0.75 ? 'retreat' : 'strafe'; e.meleeTimer = 1 + this.rand(); }
			this.effects.sparks(_w.copy(e.position).addScaledVector(_u, e.radius), _u, 0xffaa66, 10, 40);
		}

		// ---- shooting
		if (def.shot && (sees || blind) && e.warmup <= 0 && e.cloak === 0) {
			e.fireTimer -= dt;
			// At the ship, or (cloaked) at where it was heard.
			const at = sees ? null : e.lastKnown;
			const aimDir = sees ? dir : _c.subVectors(e.lastKnown, e.position).normalize();
			const facing = _u.copy(FWD).applyQuaternion(e.mesh.quaternion).dot(aimDir);
			if (e.fireTimer <= 0 && facing > 0.92) {
				// (Not fired, the active gun blocked: the next is tried next tick.)
				if (this._shoot(e, player, sees ? dist : e.position.distanceTo(e.lastKnown), at)) {
					if (e.burstLeft <= 0) e.burstLeft = def.burst;
					e.burstLeft--;
					e.fireTimer = e.burstLeft > 0 ? (def.burstGap ?? 0.14) : def.fireDelay[0] + this.rand() * (def.fireDelay[1] - def.fireDelay[0]);
				}
			}
		}
	}

	// The ship touching robot `e` is pushed out of it, and knocked away if
	// they're closing. Returns how fast they were (null: not touching), with
	// _u the way from the robot to the ship.
	_pushShip(e, player) {
		_u.subVectors(player.position, e.position);
		const d = _u.length(), min = e.radius + player.radius;
		if (!player.alive || d >= min || d <= 1e-4) return null;
		_u.divideScalar(d);
		player.position.addScaledVector(_u, min - d);
		const closing = e.velocity.dot(_u) - player.velocity.dot(_u);
		// An elastic knock: the heavier the robot is than the ship, the harder;
		// the ship takes SHIP_KNOCK of it (the robot its own in full).
		const m = e.def.mass;
		if (closing > 0) player.velocity.addScaledVector(_u, closing * 2 * m / (m + player.mass) * SHIP_KNOCK);
		return closing;
	}

	// A destroyed boss dies as in the original: shown as its dying model (if
	// any), it spins faster and faster for BOSS_DEATH_TIME with small explosions
	// going off on it, then blows up as usual.
	_bossDying(e, dt) {
		if (!e.dying) {
			e.dying = { t: 0, sounded: false };
			e.cloak = 0;
			e.velocity.set(0, 0, 0);
			this.showDying(e);
		}
		const D = e.dying;
		D.t += dt;
		const turn = Math.PI * 2 * D.t * dt; // whole turns a second: t/9, t/5, t/7 about x, y, z
		e.mesh.rotateX(turn / 9); e.mesh.rotateY(turn / 5); e.mesh.rotateZ(turn / 7);
		// (The fireballs are only seen: their own random numbers, not the room's.)
		if (D.t > BOSS_DEATH_TIME - BOSS_DYING_SOUND_TIME) {
			if (!D.sounded) {
				D.sounded = true;
				if (e.def.dyingSound !== null) this.sfx.playId(e.def.dyingSound, e.position, 1);
			} else if (Math.random() < BOSS_FIREBALLS * 2 * dt) this._smallFireball(e, 8 + Math.random() * 8, false);
		} else if (Math.random() < BOSS_FIREBALLS * dt) this._smallFireball(e, 4 + Math.random() * 8, true);
		if (D.t >= BOSS_DEATH_TIME) e.dead = true;
	}

	// A dying boss shown as its dying model, if it has one.
	showDying(e) {
		const t = !this.headless && template(dataById.get(e.robotId)?.stats.dyingModel);
		if (!t) return;
		const g = fromTemplate(t);
		e.mesh.remove(...e.mesh.children);
		e.mesh.add(...g.children);
		Object.assign(e.mesh.userData, { hull: g.userData.hull, hullGlow: g.userData.hullGlow });
	}

	// A small explosion (FIREBALL_CLIP, `size` across) somewhere on the robot.
	_smallFireball(e, size, sound) {
		const at = _a.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(e.radius / 2).add(e.position);
		this.effects.playClip(FIREBALL_CLIP, at, size / 2, true);
		if (sound) this.sfx.playId(FIREBALL_SOUND, at);
	}

	// A boss's cycle: fight BOSS_FIGHT_TIME seconds, fade out over
	// BOSS_FADE_TIME, teleport, stay unseen BOSS_HIDDEN_TIME, fade back in.
	_boss(e, dt, player) {
		const B = e.boss ??= { state: 'fight', time: BOSS_FIGHT_TIME, room: null };
		B.time -= dt;
		if (B.state === 'fight') {
			if (B.time <= 0) { B.state = 'cloaking'; B.time = BOSS_FADE_TIME; }
		} else if (B.state === 'cloaking') {
			e.cloak = Math.min(1, 1 - B.time / BOSS_FADE_TIME);
			if (B.time <= 0) { e.cloak = 1; this._teleport(e, player); B.state = 'hidden'; B.time = BOSS_HIDDEN_TIME; }
		} else if (B.state === 'hidden') {
			if (B.time <= 0) { B.state = 'decloaking'; B.time = BOSS_FADE_TIME; }
		} else {
			e.cloak = Math.max(0, B.time / BOSS_FADE_TIME);
			if (B.time <= 0) { e.cloak = 0; B.state = 'fight'; B.time = BOSS_FIGHT_TIME; }
		}
	}

	// To another spot in its room, facing the ship: one at least twice its
	// radius from where it is and BOSS_GAP clear of the ship, from which it
	// can see the ship (in sight range) if there's any such. It stays there
	// (its new home).
	_teleport(e, player) {
		const spots = e.boss.room ??= this._bossRoom(e);
		const far = spots.filter(p => p.distanceTo(e.position) > e.radius * 2 && p.distanceTo(player.position) > e.radius + BOSS_GAP);
		const seen = far.filter(p => p.distanceTo(player.position) < e.def.sight && this.world.lineClear(p, player.position));
		const pool = seen.length ? seen : far;
		if (!pool.length) return;
		const to = pool[Math.floor(this.rand() * pool.length)];
		e.position.copy(to);
		e._prev.copy(to);
		e.velocity.set(0, 0, 0);
		e.segment = this.level.segmentAt(to.x, to.y, to.z);
		e.home.copy(to);
		e.homeSeg = e.segment;
		_helper.position.copy(to);
		_helper.lookAt(player.position);
		e.mesh.quaternion.copy(_helper.quaternion);
	}

	// A boss's room: where it can be within BOSS_ROOM segments of home (by
	// path), at each segment's centre or, where it doesn't fit there, as near
	// as it does fit (a boss is often bigger than one segment).
	_bossRoom(e) {
		const d = this._distTo(e.homeSeg), segs = this.level.segments, spots = [];
		d.forEach((n, s) => {
			if (n < 0 || n > BOSS_ROOM) return;
			const c = new THREE.Vector3().fromArray(segs[s].center), p = c.clone();
			this.world.resolveSphere(p, e.radius);
			if (this.world.resolveSphere(p, e.radius) === 0 && this.world.lineClear(c, p) && this.level.segmentAt(p.x, p.y, p.z) >= 0) spots.push(p);
		});
		return spots;
	}

	// How robots in gamedata.json move while they can see the player, as the
	// original's do. Ranged robots keep to a band around circle_distance (plus
	// the player's size, plus 0-7.5 by slot so a crowd spreads out): closer,
	// they back off; within twice it, they strafe; further, they close in.
	// Melee robots come straight in, then back off or strafe for a moment
	// after each hit.
	_dataMove(e, dt, dir, dist, desired, player) {
		const def = e.def;
		let mode;
		if (def.melee) {
			e.meleeTimer -= dt;
			mode = e.meleeTimer > 0 ? e.meleeMode : 'approach';
		} else {
			const circle = def.keepDist + player.radius + (e.slot & 0xf) / 2;
			mode = dist < circle ? 'retreat' : dist < circle * 2 ? 'strafe' : 'approach';
		}
		if (mode === 'approach') desired.copy(dir).multiplyScalar(def.speed);
		else if (mode === 'retreat') desired.copy(dir).multiplyScalar(-def.speed);
		else {
			_u.crossVectors(dir, e.orbitAxis);
			if (_u.lengthSq() > 1e-4) desired.copy(_u.normalize()).multiplyScalar(def.speed);
		}
	}

	// Dodging: if one of the player's shots will pass close within the next
	// second, slide out of its path, at up to full speed by evade_speed (0-5;
	// 4 and up is full). Overrides the usual movement; false if nothing's coming.
	_evade(e, desired) {
		const ev = e.def.evade;
		if (!(ev > 0) || !this.projectiles?.list) return false;
		let best = null, bestT = Infinity;
		for (const p of this.projectiles.list) {
			if (p.owner !== 'player') continue;
			const speed = p.vel.length();
			if (speed < 1e-3) continue;
			_a.subVectors(e.position, p.pos);
			const t = _a.dot(p.vel) / (speed * speed); // seconds until it's alongside
			if (t <= 0 || t > 1 || t >= bestT) continue;
			_b.copy(p.vel).multiplyScalar(t);
			_a.sub(_b); // from its path to the robot
			if (_a.length() > e.radius + p.radius + 4) continue;
			best = _c.copy(_a); bestT = t;
			if (best.lengthSq() < 1e-6) best.crossVectors(p.vel, e.orbitAxis); // dead on: pick a side
		}
		if (!best || best.lengthSq() < 1e-6) return false;
		desired.copy(best.normalize()).multiplyScalar(e.def.speed * Math.min(1, ev / 4));
		return true;
	}

	// ---- behaviors (see the AI summary). Each sets `desired` and returns
	// what the robot should face (null: as it is).

	// The ship in sight.
	_seenMove(e, dt, dir, dist, desired, player) {
		switch (e.behavior) {
			case 'still':
				this._goHome(e, desired);
				return player.position;
			case 'station': {
				const d = e.segment < 0 ? 0 : this._distTo(e.homeSeg)[e.segment];
				if (d < 0 || d > STATION_LEASH) { this._goHome(e, desired); return player.position; }
				break;
			}
			case 'run': {
				const away = this._fleeStep(e);
				if (away) { this._seek(e, away, desired); return this._travelFace(e); }
				break; // cornered
			}
		}
		this._dataMove(e, dt, dir, dist, desired, player);
		return player.position;
	}

	// Alerted, but the ship's out of sight. `blind`: it's cloaked and was
	// heard lately (the robot fires at the noise).
	_unseenMove(e, desired, blind) {
		switch (e.behavior) {
			case 'still':
				this._goHome(e, desired);
				return e.lastKnown;
			case 'station':
				return this._goHome(e, desired) ? this._travelFace(e) : e.lastKnown;
			case 'run': {
				const away = e.sinceSeen < RUN_CALM && this._fleeStep(e);
				if (away) { this._seek(e, away, desired); return this._travelFace(e); }
				return e.lastKnown;
			}
		}
		// Normal: to where the ship was last seen or heard (a ranged robot
		// firing at a cloaked ship's noise only to its usual distance).
		const target = this._toward(e, e.lastKnownSeg, e.lastKnown);
		if (target) {
			desired.subVectors(target, e.position);
			const l = desired.length();
			const there = target === e.lastKnown && (l < e.radius * 2 || (blind && !e.def.melee && l < (e.def.keepDist || 0)));
			if (l > 1e-3 && !there) desired.multiplyScalar(e.def.speed / l);
			else desired.set(0, 0, 0);
		}
		return blind ? e.lastKnown : this._travelFace(e) || e.lastKnown;
	}

	// Gives up on the ship. A robot that goes after it stays where it is now.
	_forget(e) {
		e.alerted = false;
		if (e.behavior === 'still' || e.behavior === 'station') return;
		e.home.copy(e.position);
		e.homeSeg = e.segment;
	}

	// Home: along the path to its segment (true), or, there, hovering at it.
	_goHome(e, desired) {
		if (e.homeSeg >= 0 && e.segment >= 0 && e.segment !== e.homeSeg) {
			const g = this._toward(e, e.homeSeg, e.home);
			if (g) { this._seek(e, g, desired); return true; }
		}
		desired.subVectors(e.home, e.position).multiplyScalar(0.5).clampLength(0, e.def.speed);
		desired.y += Math.sin(this.time * 1.3 + e.phase) * 2;
		return false;
	}

	// The centre of the next segment away from the ship (further along the
	// path field), or null if there's none: cornered.
	_fleeStep(e) {
		const f = this.flow;
		if (!f || e.segment < 0 || f[e.segment] < 0) return null;
		const k = downhill(this.level.segments, f, e.segment, k => this._canCross(e, k), true);
		return k < 0 ? null : this._through(e, k);
	}

	// Where to head for to reach `pos` in segment `seg`: through the opening
	// to the next segment along the path (_through), or `pos` itself in its
	// segment (or if either segment is unknown). Null if there's no way.
	_toward(e, seg, pos) {
		if (seg < 0 || e.segment < 0 || seg === e.segment) return pos;
		const k = downhill(this.level.segments, this._distTo(seg), e.segment, k => this._canCross(e, k));
		return k < 0 ? null : this._through(e, k);
	}

	// Whether the robot can take side `k` of its segment: passable, and not
	// one it got stuck at lately.
	_canCross(e, k) {
		return this._pass(e.segment, k) && !(e.avoidSide === e.segment * 6 + k && this.time < e.avoidUntil);
	}

	// A point just past the middle of side `k` of the robot's segment, toward
	// the next segment's centre: a clear line from anywhere in the segment,
	// where its centre may be round a bend.
	_through(e, k) {
		e.via = e.segment * 6 + k;
		const s = this.level.segments[e.segment], mid = _goal.fromArray(centroid(s.sideCorners[k]));
		const on = _side.fromArray(this.level.segments[s.neighbors[k]].center).sub(mid);
		const l = on.length();
		return l > 1e-3 ? mid.addScaledVector(on, Math.min(l, e.radius * 2) / l) : mid;
	}

	// Path distances (in segments) to `seg` from every segment, through
	// sides robots can pass; kept until the next PATH_REFRESH.
	_distTo(seg) {
		let d = this._paths.get(seg);
		if (!d) this._paths.set(seg, d = bfs(this.level.segments, seg, this._pass));
		return d;
	}

	// Straight for `target` at its max_speed.
	_seek(e, target, desired) {
		desired.subVectors(target, e.position);
		const l = desired.length();
		if (l > 1e-3) desired.multiplyScalar(e.def.speed / l);
	}

	// Ahead, the way it's moving (null if it's barely moving).
	_travelFace(e) {
		return e.velocity.lengthSq() > 4 ? _face.copy(e.position).add(e.velocity) : null;
	}

	// A point of ship `s` with a clear line from `from`: its centre, else one
	// of its laser guns (round a corner, its centre hidden); null if none.
	_clearTo(from, s) {
		if (this.world.lineClear(from, s.position)) return s.position;
		for (const g of this.shipGuns) {
			_gp.copy(g).applyQuaternion(s.quaternion).add(s.position);
			if (this.world.lineClear(from, _gp)) return _gp;
		}
		return null;
	}

	// Fires one shot; false (nothing fired) if the active gun can't, or
	// holdFire is set (room.js: the countdown's last seconds).
	// `at`: shoot at this point instead (a cloaked ship's last noise).
	_shoot(e, player, dist, at = null) {
		if (this.holdFire) return false;
		const s = e.def.shot;
		const guns = e.mesh.userData.guns;
		const target = at || player.position;
		let muzzle;
		if (guns?.length) {
			// The guns take turns, one tried a tick: the active one (e.gun) fires
			// if it's out of the walls with a clear line to the target, and
			// either way the next is active.
			const g = (e.gun ?? 0) % guns.length;
			e.gun = (g + 1) % guns.length;
			muzzle = guns[g].getWorldPosition(_u);
			if (!this.world.lineClear(e.position, muzzle) || !this.world.lineClear(muzzle, target)) return false;
		} else muzzle = _u.copy(FWD).applyQuaternion(e.mesh.quaternion).multiplyScalar(e.radius + 0.8).add(e.position);
		// Partial lead: robots are good, not perfect.
		const t = dist / s.speed;
		const aim = at ? _w.copy(at) : _w.copy(player.position).addScaledVector(player.velocity, t * 0.55);
		const spread = at ? BLIND_SPREAD : 3;
		aim.x += (this.rand() - 0.5) * spread; aim.y += (this.rand() - 0.5) * spread; aim.z += (this.rand() - 0.5) * spread;
		const vel = aim.sub(muzzle).normalize().multiplyScalar(s.speed);
		this.effects.flash(muzzle, s.color, 220, 0.1);
		// A ship in no-clip (debug) isn't shot at: the gun only flashes, as if it fired.
		if (player.noclip) return true;
		this.projectiles.fire({
			pos: muzzle, vel, owner: 'enemy', weapon: s.id, damage: s.damage, color: s.color, size: s.size, radius: s.radius,
			life: s.life, clip: s.clip, splash: s.splash || 0,
			// Homing shots steer toward the player (Projectiles._steer).
			homing: s.homing ? player : null, maxSpeed: s.speed,
			model: shotModel(s),
			invisible: s.render === 'none', impact: s.impact, light: s.light, children: s.children,
		});
		if (s.sound) this.sfx.playFile(s.sound, e.position);
		return true;
	}

	// Each frame it's drawn (main.js cullRobots).
	_animate(e, time) {
		if (this.headless) return;
		const ud = e.mesh.userData;
		// Hit: lit up white. Otherwise its own glow, plus the light where it is.
		if (e.flash > 0) for (const m of ud.hull) m.emissive.setScalar(1);
		else this._lightHull(ud.hull, ud.hullGlow, e.position, e.segment);
		// A cloaked robot (cloakModel; a hit starts its flicker again); a boss
		// fades in and out of it (e.cloak).
		cloakModel(e.mesh, e.def.cloaked ? 1 : e.cloak, time, e.flash > 0);
	}

	clear() {
		for (const e of this.list) this.scene.remove(e.mesh);
		this.list.length = 0;
		for (const w of this.wrecks) this.scene.remove(w);
		this.wrecks.length = 0;
		for (const d of this.debris) this._removeDebris(d);
		this.debris.length = 0;
		this.reactor = null;
	}
}

// ---------------------------------------------------------------- robot tunables

// Behaviors (see the AI summary). An alerted robot that hasn't seen or heard
// the ship for FORGET_TIME seconds gives up. Paths are worked out again every
// PATH_REFRESH seconds. A station robot fights up to STATION_LEASH segments
// from its station. A running robot stops RUN_CALM seconds after it last saw
// the ship.
const FORGET_TIME = 10, PATH_REFRESH = 0.35, STATION_LEASH = 3, RUN_CALM = 4;
// A robot hit by the ship's shots, or hearing it, knows where the ship is as
// if it had lost sight of it this many seconds before (or as long ago as it
// last saw it, if that's sooner).
const HIT_ALERT = 3, HEARD_ALERT = 4;
const SAFE_TELL_EVERY = 1.5; // seconds (doors.js's MSG_EVERY)
// A robot that barely moves for STUCK_TIME seconds while heading through an
// opening keeps off that opening for AVOID_TIME seconds.
const STUCK_TIME = 1, AVOID_TIME = 4;
// Seconds a robot a matcen just made holds still before it goes after the ship.
const MATCEN_HOLD = 0.5;

// A robot that loses sight of the ship for this many seconds says so again
// (its see_sound) when it next spots it.
const SEE_SOUND_AFTER = 4;
// A melee robot's attack_sound plays as it comes within this distance of striking.
const ATTACK_SOUND_RANGE = 10;
// How much of a robot's knock a ship it bumps into takes.
const SHIP_KNOCK = 0.25;
// A destroyed robot's pieces (_breakUp): speed DEBRIS_SPEED (units/s) plus
// DEBRIS_INHERIT x the robot's velocity, slowed by its drag; DEBRIS_BOUNCE of
// their speed kept off a wall; spin DEBRIS_SPIN (rad/s; the body BODY_SPIN x
// that); they blow up after DEBRIS_LIFE seconds, DEBRIS_BLAST x their radius.
const DEBRIS_SPEED = [15, 40], DEBRIS_INHERIT = 0.25, DEBRIS_BOUNCE = 0.5;
const DEBRIS_SPIN = [6, 20], BODY_SPIN = 0.5, DEBRIS_LIFE = [0.4, 1.4], DEBRIS_BLAST = 1.2;
// A cloaked model is drawn untextured, black, its opacity flickering
// between CLOAK_MIN and CLOAK_MAX (CLOAK_FLICKER radians a second).
const CLOAK_MIN = 0.1, CLOAK_MAX = 0.23, CLOAK_FLICKER = 7;
export const cloakMaterial = () => new THREE.MeshBasicMaterial({ color: 0, transparent: true, depthWrite: false });

// Draws `obj` cloaked `amount` (0-1) of the way. Fading in (0 to 1), it's
// itself, going from solid to CLOAK_MIN opacity; cloaked (1), a black copy
// whose opacity flickers between CLOAK_MIN and CLOAK_MAX, from CLOAK_MAX
// (again when `hit` starts); fading out (1 to 0), itself again, from where
// the flicker was to solid.
export function cloakModel(obj, amount, time, hit = false) {
	const ud = obj.userData;
	let c = ud.cloakLook;
	if (amount > 0 && !c) {
		// (A random start, so cloaked things don't flicker together.)
		c = ud.cloakLook = { black: cloakMaterial(), meshes: [], start: time - Math.random() * 2 * Math.PI / CLOAK_FLICKER, from: CLOAK_MIN, hit: false };
		obj.traverse(o => { if (o.isMesh) c.meshes.push({ o, own: o.material, fade: Object.assign(o.material.clone(), { transparent: true, depthWrite: false }) }); });
	}
	if (!c) return;
	if (!(amount > 0)) {
		for (const m of c.meshes) { m.o.material = m.own; m.fade.dispose(); }
		c.black.dispose();
		ud.cloakLook = null;
		cloaked.delete(obj);
		return;
	}
	cloaked.add(obj); // (distort.js: what's behind it wavers)
	c.amount = amount;
	if (hit && !c.hit) c.start = time;
	c.hit = hit;
	if (amount >= 1) {
		c.black.opacity = c.from = CLOAK_MIN + (CLOAK_MAX - CLOAK_MIN) * (0.5 + 0.5 * Math.cos((time - c.start) * CLOAK_FLICKER));
		for (const m of c.meshes) m.o.material = c.black;
	} else for (const m of c.meshes) {
		m.o.material = m.fade;
		m.fade.opacity = 1 + (c.from - 1) * amount;
		m.fade.emissive?.copy(m.own.emissive); // (lit, and hit flashes, on its own: _animate)
		m.fade.map = m.own.map; // (and animated textures' frames)
		if (m.own.emissiveMap) m.fade.emissiveMap = m.own.emissiveMap;
	}
}
// Bosses: seconds fighting, fading out (and in) and unseen after teleporting;
// how far from home (in segments) their room reaches, and how far they keep
// clear of the ship (beyond their radius) when they teleport.
const BOSS_FIGHT_TIME = 5, BOSS_FADE_TIME = CLOAK_RAMP, BOSS_HIDDEN_TIME = 1.5;
const BOSS_ROOM = 6, BOSS_GAP = 30;
// A destroyed boss: seconds it takes to die, and how long before the end its
// dying sound starts; small explosions a second on it before that (twice as
// many after), their vclip and sound. Its dying sound by boss value (the
// data doesn't say).
const BOSS_DEATH_TIME = 6, BOSS_DYING_SOUND_TIME = 2.68;
const BOSS_FIREBALLS = 16, FIREBALL_SOUND = 31;
export const FIREBALL_CLIP = 2;
const BOSS_DYING_SOUNDS = { 1: 185, 2: 186 };

// A cloaked ship can't be seen, but robots that hear it (gunfire, a fusion
// charging, a wall bump) fire at where the noise came from for
// HEARD_FIRE_TIME seconds, less accurately: their aim wanders within a box
// BLIND_SPREAD units across.
const HEARD_FIRE_TIME = 3;
const BLIND_SPREAD = 8;

// ---------------------------------------------------------------- pickups

// The spark colour and screen flash (Hud.flash) of each kind of pickup; a
// key's flash is its colour's (KEY_FLASH). What taking one does comes from
// the campaign's pickup definitions (inventory.js PICKUPS, or the mission's
// own): a grant is all-or-none, a resource is refused at capacity, and what
// can't be taken stays in the world.
const KEY_FLASH = { blue: 'shield', gold: 'energy', red: 'red' };
const PICKUP = {
	shield: { color: 0x4488ff, flash: 'shield' },
	energy: { color: 0xffdd33, flash: 'energy' },
	primary: { color: 0x66ddff, flash: 'weapon' },
	secondary: { color: 0xff5533, flash: 'weapon' },
	laser: { color: 0x66ddff, flash: 'weapon' },
	quad: { color: 0x66ddff, flash: 'weapon' },
	vulcanAmmo: { color: 0xffaa33, flash: 'weapon' },
	key: { color: 0xffffff },
	hostage: { color: 0x88aaff },
	cloak: { color: 0x8899ff },
	invulnerable: { color: 0xffffff },
};

// Ship `s` takes pickup `p`, if it can: false and it stays. `campaign` may
// be null (the built-in definitions).
function applyPickup(s, p, campaign) {
	if (p.kind === 'hostage') { s.hostages = (s.hostages || 0) + 1; return true; }
	const def = campaign?.pickups?.[p.powerup] ?? PICKUPS[p.powerup];
	if (!def) return false;
	if (def.resource) {
		// Refused at capacity; below it, taken whole, even where some is wasted.
		const key = def.resource === 'energy' ? 'energy' : 'shields';
		const max = (key === 'energy' ? s.caps?.maxEnergy : s.caps?.maxShields) ?? 200;
		if (s[key] >= max) return false;
		s[key] = Math.min(max, s[key] + def.amount);
		return true;
	}
	// A timed effect already running takes a new one only once at most half
	// its duration remains; then it resets to the full duration (never adds).
	if (def.effect) {
		const dur = def.seconds ?? POWER_TIME;
		if (s[def.effect] > dur / 2) return false;
		s[def.effect] = dur;
		return true;
	}
	if (def.grants) {
		if (!grant(s, def.grants, def.quantity ?? 1, campaign)) return false;
		// Rounds riding it (the vulcan cannon's): as many as fit.
		if (def.ammo) topUpAmmo(s, 'vulcan_ammo', p.ammo ?? VULCAN_PICKUP, campaign);
		return true;
	}
	return false;
}

// Seconds a powerup dropped in play (by a robot) lasts before it
// dematerializes (Pickups.goneClip, set by the room). Those a destroyed ship
// spews (room.js) stay for good, and fly: slowed by DROP_DRAG (the original's
// powerup drag), bouncing off walls, at rest below DROP_REST units/s.
const POWERUP_LIFE = 5 * 60;
const DROP_DRAG = dragRate(1 / 128), DROP_REST = 0.1;
const _normals = [];

// A unit square facing +z, for pickups that stand a fixed way up.
const STAND_PLANE = new THREE.PlaneGeometry(1, 1);

// Pickups are drawn as if this much (units) nearer the eye than they are, so
// what sticks out of a wall beside them (decals.js) doesn't cut into them. No
// more than that, or they'd show past the edges of walls they're behind.
const IN_FRONT = 1.5;
function inFront(m) {
	m.onBeforeCompile = shader => {
		shader.vertexShader = shader.vertexShader.replace('#include <fog_vertex>', `#include <fog_vertex>
	vec4 nearer = projectionMatrix * vec4( mvPosition.xy, mvPosition.z + min( ${IN_FRONT.toFixed(1)}, -0.5 * mvPosition.z ), 1.0 );
	gl_Position.z = nearer.z / nearer.w * gl_Position.w; // (only its depth: it's no bigger)`);
	};
	return m;
}

// Pickups draw as billboard sprites: `clips` is a Map of powerup id ->
// { tex, size, light } (room.js loadClips). One with no clip isn't placed.
export class Pickups {
	constructor(scene, effects, sfx, clips) {
		Object.assign(this, { scene, effects, sfx, clips });
		this.spriteMats = new Map();
		this.standMats = new Map(); // (for those standing a fixed way up)
		this.list = [];
		this.lastId = 0;
		this.viewer = null; // the ship whose view it's drawn for (hostages face it; main.js)
		this.campaign = null; // its pickup definitions (set by the room)
	}

	// Powerup `powerup` (the level's powerup id, or 'hostage': levelutil.js
	// powerupKind) placed at `pos`; null if it's none we know, or has no
	// sprite. `size`: its radius, if not its clip's. `up` ([x,y,z]): it faces
	// the ship with its top this way, whatever the ship's roll (hostages);
	// otherwise it's a plain sprite, upright on screen. `life`: seconds before
	// it dematerializes (those dropped in play); for good if not given. `vel`:
	// it flies (drift), from this velocity. `ammo`: vulcan rounds in it, if
	// not the usual. `entity`, `on`: its entity's key and its handlers, if placed. `id`: its own (online, the server's).
	spawn(powerup, pos, { size, up = null, life = Infinity, vel = null, ammo, entity, on, id = ++this.lastId } = {}) {
		// (this.sounds, set by the room: powerup id -> its gamedata.json hit_sound.)
		const item = powerupKind(powerup), clip = this.clips.get(powerup);
		if (!item || !clip) return null;
		if (!this.spriteMats.has(clip.tex)) this.spriteMats.set(clip.tex, trackAnimated(inFront(new THREE.SpriteMaterial({ map: clip.tex, transparent: true, alphaTest: 0.5 }))));
		let s;
		if (up) {
			if (!this.standMats.has(clip.tex)) this.standMats.set(clip.tex, trackAnimated(inFront(new THREE.MeshBasicMaterial({ map: clip.tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, forceSinglePass: true }))));
			s = new THREE.Mesh(STAND_PLANE, this.standMats.get(clip.tex));
		} else s = new THREE.Sprite(this.spriteMats.get(clip.tex));
		const r = size ?? clip.size;
		spriteSize(s, clip.tex, r);
		s.position.copy(pos);
		this.scene.add(s);
		// light: what it gives off (gamedata.json light; main.js lights it).
		const p = { amount: 1, ...item, id, object: s, position: s.position, dead: false, up: up && new THREE.Vector3().fromArray(up).normalize(), size, radius: r, powerup, light: clip.light || 0, life, vel: vel?.clone() ?? null, ammo, entity, on };
		this.list.push(p);
		return p;
	}

	// `ships`: the room's ships in play. onPickup(ship, kind, label, item, flash).
	update(dt, ships, onPickup) {
		for (let i = this.list.length - 1; i >= 0; i--) {
			const p = this.list[i];
			if (p.dead) { this.remove(i); continue; }
			// Its time up: it dematerializes.
			if ((p.life -= dt) <= 0) {
				this.effects.playClip(this.goneClip, p.object.position, p.radius);
				this.remove(i);
				continue;
			}
			if (p.vel) this.drift(p, dt);
			this.face(p);
			// (The first ship touching it that can take it; refused, it stays.)
			const ship = ships.find(s => s.alive && p.object.position.distanceTo(s.position) < s.radius + p.radius && applyPickup(s, p, this.campaign));
			if (!ship) continue;
			const sound = this.sounds?.get(p.powerup); // its hit_sound
			if (sound) this.sfx.playFile(sound, ship.position);
			else this.sfx.play('pickup', ship.position);
			this.effects.sparks(p.object.position, null, PICKUP[p.kind].color, 10, 20);
			const label = (this.campaign?.pickups?.[p.powerup] ?? PICKUPS[p.powerup])?.label ?? p.label;
			onPickup?.(ship, p.kind, label, p, PICKUP[p.kind].flash ?? KEY_FLASH[p.key]);
			this.remove(i);
		}
	}

	// One flying (spewed by a ship), each step (this.world: the room's).
	drift(p, dt) {
		p.vel.multiplyScalar(Math.exp(-DROP_DRAG * dt));
		_normals.length = 0;
		this.world.moveSphere(p.object.position, p.vel.x * dt, p.vel.y * dt, p.vel.z * dt, p.radius, _normals);
		slide(p.vel, _normals, 2); // (off the wall as fast as into it)
		if (p.vel.lengthSq() < DROP_REST * DROP_REST) p.vel = null;
	}

	// One with its own way up faces the viewer, as near upright as it can.
	face(p) {
		if (p.up && this.viewer) faceAlong(p.object.quaternion, _a.subVectors(this.viewer.position, p.object.position), p.up);
	}

	// Silent removal (room.js): out of the list in the next update (this may be one of its handlers running).
	drop(p) { p.dead = true; }

	remove(i) {
		this.scene.remove(this.list[i].object);
		this.list.splice(i, 1);
	}

	clear() {
		for (const p of this.list) this.scene.remove(p.object);
		this.list.length = 0;
	}
}
