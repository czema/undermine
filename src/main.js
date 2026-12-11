import * as THREE from 'three';
import { mulberry32, powerupKind, bfs, downhill, centroid } from './levelutil.js';
import { buildWorld, mapLight } from './world.js';
import { loadGlowTexture, loadNamedTextures, updateAnimatedTextures, setCritical, loadSpriteClip, loadClipFrames, loadFrameTexture, trackAnimatedIn, animationFrames } from './textures.js';
import { gameData, levelData, playableLevel } from './data.js';
import { Input } from './input.js';
import { Sfx, SOUND_COUNTDOWN_0 } from './audio.js';
import { Effects } from './effects.js';
import { DynamicLighting } from './dynlight.js';
import { Player, thrustInput, boosting } from './player.js';
import { Projectiles, Arsenal, playerWeaponIds, weaponStats, PRIMARIES, SECONDARIES, LASER_LEVELS, VULCAN_MAX, VOLATILE_CLIP } from './weapons.js';
import { Enemies, Pickups, robotShots, dropPowerups, explosionClips, loadRobotModels, weaponModel, modelCopy } from './enemies.js';
import { TICK } from './room.js';
import { Online } from './net/online.js';
import { placeOwn } from './net/protocol.js';
import { DIFFICULTY } from './robots.js';
import { Hud } from './hud.js';
import { Doors } from './doors.js';
import { Hitboxes } from './hitboxes.js';
import { Automap } from './automap.js';
import { WallEffects } from './walleffects.js';
import { Matcens, MORPH_CLIP, PLAYER_HIT_CLIP, MATCEN_LIGHT } from './matcens.js';

const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug'); // ?debug: the H, N and L keys and the console logs
// ?online: play in a room on the game server (server/main.js), at /play
// beside the page; ?lag=150&jitter=20 tries it as if further away. For now
// a room has only ships.
const net = params.has('online') ? new Online(new URL('play', location.href).href.replace(/^http/, 'ws'),
	{ lag: Number(params.get('lag')) || 0, jitter: Number(params.get('jitter')) || 0 }) : null;
let otherShip = null; // online: the model the other ships are drawn with (player_ship's)

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: DEBUG });
renderer.setPixelRatio(Number(params.get('px')) || Math.min(devicePixelRatio, 1.5)); // ?px=1: force a pixel ratio
renderer.setSize(innerWidth, innerHeight);
document.getElementById('container').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x020306);

// Vertical field of view, in degrees: 90 degrees across on a 16:9 screen.
const FOV = 58.72;
const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.1, 1200);
scene.add(camera);

// Ambient for robots/pickups; walls also get their baked light on top.
scene.add(new THREE.AmbientLight(0x8899aa, 0.35));
// The headlight: a point light HEADLIGHT.back units behind the camera, so
// it spreads wide and a wall right in front isn't washed out. `dead`: its
// power once the ship is destroyed.
const HEADLIGHT = { power: 1100, dead: 340, back: 10, range: 200 };
const headlight = new THREE.PointLight(0xfff1dd, HEADLIGHT.power, HEADLIGHT.range, 2);
headlight.position.set(0, 0.5, HEADLIGHT.back);
camera.add(headlight);
// The other dynamic lights light the level per pixel, in its own shaders (dynlight.js).
const dynamicLighting = new DynamicLighting();
let glowing = []; // robots and powerups giving off light, this frame (step)

addEventListener('resize', () => {
	camera.aspect = innerWidth / innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- systems
const glow = loadGlowTexture();
const input = new Input(renderer.domElement);
const sfx = new Sfx();
const effects = new Effects(scene, glow);
effects.sfx = sfx; // explosion clips play their sounds
const player = new Player();
const hud = new Hud();
const hitboxes = new Hitboxes(scene);
hitboxes.visible = params.has('hitbox'); // H toggles
player.noclip = params.has('noclip') && !net; // N toggles
if (net) net.onClose = () => hud.message('CONNECTION LOST<small>Reloading when the server is back</small>');

const game = {
	depth: Number(params.get('sector')) || 1,
	seed: Number(params.get('seed')) || (Math.random() * 1e9) | 0,
	state: 'title', // title | playing | paused | dead | exiting | loading | complete
	player, camera, arsenal: null, enemies: null,
};

let segLabels = null; // debug: segment numbers at their centres, shown in no-clip (segmentLabels)
let level, world, levelMeshes, projectiles, pickups, enemies, arsenal, doors, automap, wallEffects, matcens;
let loading = true;
const fadeEl = document.getElementById('fade'); // black cover: the exit's fade-out, the mine's destruction
const redEl = document.getElementById('redout'); // red cover: the mine blowing, after the countdown (under the black)

// Levels are played in order: sector N is assets/levels/levelNN.rdl; the run
// ends at the first number with no file. `?level=levelNN` starts there and
// carries on; any other `?level=name` plays just assets/levels/name.rdl.
const ONLY = params.get('level');
const ONLY_NUM = /^level(\d+)$/.exec(ONLY || '')?.[1];
const levelName = depth => ONLY && !ONLY_NUM ? (depth === 1 ? ONLY : null)
	: `level${String((ONLY_NUM ? Number(ONLY_NUM) - 1 : 0) + depth).padStart(2, '0')}`;

// Whether there's a level at this depth. One that fails to load counts as
// there (loadSector then says why), so it isn't mistaken for the last.
const hasLevel = depth => levelName(depth) ? levelData(levelName(depth)).then(Boolean, err => { console.error(err); return true; }) : Promise.resolve(false);

async function makeLevel() {
	const name = levelName(game.depth);
	const data = name && await levelData(name);
	if (!data) throw new Error(`no level for sector ${game.depth}` + (name ? ` (assets/levels/${name}.rdl)` : ''));
	const l = await playableLevel(data);
	for (const w of l.warnings) console.warn(`${name}: ${w}`);
	return l;
}

// gamedata.json's vclips, loaded three ways:
//   vclipSprite  one looping texture (shots, powerups)
//   vclipFrames  its frames played once (explosions; Effects.clips)
// Both null if the clip has no frames, or none load.
const vclipSprite = (gd, id) => {
	const vc = gd.vclips?.[id];
	return vc?.frames?.length ? loadSpriteClip(vc.frames, vc.frame_time) : Promise.resolve(null);
};
async function vclipFrames(gd, id) {
	const vc = gd.vclips?.[id];
	const frames = vc?.frames?.length && await loadClipFrames(vc.frames);
	return frames ? { frames, frameTime: vc.frame_time > 0 ? vc.frame_time : 1 / 15, light: vc.light || 0, sound: vc.sound || null } : null;
}

// A shot's sprite (weaponStats' clip: a vclip, or a still bitmap,
// 'blob:<id>'), into Projectiles.clips.
async function loadShotSprite(gd, s) {
	if (s.clip === null || projectiles.clips.has(s.clip)) return;
	const tex = typeof s.clip === 'number' ? await vclipSprite(gd, s.clip) : await loadFrameTexture(s.bitmap);
	if (tex) projectiles.clips.set(s.clip, tex);
	else console.warn(`weapon ${s.id}'s sprite ${s.clip}: no frames; drawn as a glow`);
}

// Shaders are compiled while the sector loads, not on first draw (which
// stalls a frame or more, often mid-fight): everything in the scene, hidden
// things too, and a stand-in for each material made only when needed (shots'
// glows, sprites and models, explosion frames, cloaked robots' see-through
// copies).
let warmClipMat = null; // (kept: disposing it would let its shader go)
const warmSeeThrough = new Map(); // robot material with a map or not -> its see-through copy (kept, as warmClipMat)
async function warmShaders(shots) {
	const hidden = [];
	scene.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } });
	const extras = new THREE.Group();
	scene.traverse(o => {
		const m = o.material;
		if (!o.isMesh || !m?.isMeshLambertMaterial || m.vertexColors || m.transparent || warmSeeThrough.has(!!m.map)) return;
		warmSeeThrough.set(!!m.map, Object.assign(m.clone(), { transparent: true, depthWrite: false }));
	});
	for (const m of warmSeeThrough.values()) extras.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
	extras.add(new THREE.Sprite(projectiles._spriteMat(0xffffff)));
	const clip = projectiles.clips.keys().next();
	if (!clip.done) extras.add(new THREE.Sprite(projectiles._clipMat(clip.value)));
	const frame = effects.clips.values().next().value?.frames[0];
	if (frame) {
		warmClipMat ??= new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: true });
		warmClipMat.map = frame;
		extras.add(new THREE.Sprite(warmClipMat));
	}
	for (const s of shots) if (s.model) extras.add(s.model.clone());
	// (behind the camera, where the warm-up draw doesn't show them)
	camera.updateMatrixWorld();
	extras.position.set(0, 0, 50).applyMatrix4(camera.matrixWorld);
	scene.add(extras);
	const t0 = performance.now(), culled = [];
	try {
		await renderer.compileAsync(scene, camera);
		// And drawn once, nothing culled: three.js checks each shader on its first
		// use, which waits for it too. (To the screen: off screen uses other shaders.)
		scene.traverse(o => { if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
		renderer.render(scene, camera);
	} finally {
		for (const o of culled) o.frustumCulled = true;
		scene.remove(extras);
		for (const o of hidden) o.visible = false;
	}
	if (DEBUG) console.log(`shaders: ${renderer.info.programs.length} compiled in ${(performance.now() - t0).toFixed(0)} ms`);
	warmTextures();
}

// Textures go to the GPU the first time they're drawn, which stalls that
// frame: all of them are sent while the sector loads instead (materials,
// doors' overlays and frames, explosions', shots' and powerups' frames).
function warmTextures() {
	const t0 = performance.now(), texs = new Set();
	const take = t => { if (t?.isTexture) texs.add(t); };
	scene.traverse(o => {
		for (const m of [o.material].flat()) {
			if (!m) continue;
			for (const v of Object.values(m)) take(v);
			for (const u of Object.values(m.userData?.u || {})) take(u?.value);
		}
	});
	for (const d of doors.list) d.frames?.forEach(take);
	for (const c of effects.clips.values()) c.frames.forEach(take);
	for (const t of projectiles.clips.values()) take(t);
	for (const c of pickups.clips.values()) take(c.tex);
	for (const t of animationFrames()) take(t);
	for (const t of texs) renderer.initTexture(t);
	if (DEBUG) console.log(`textures: ${texs.size} sent in ${(performance.now() - t0).toFixed(0)} ms`);
}

// Sprite clips for powerup ids: Map(id -> { tex, size, light }). Ids with no
// clip (unused slots, or frames that failed to load) are left out.
async function loadPowerupClips(gd, ids) {
	const clips = new Map();
	await Promise.all([...new Set(ids)].map(async id => {
		const pu = gd.powerups?.[id];
		if (!pu || !(pu.size > 0)) return;
		const tex = await vclipSprite(gd, pu.vclip);
		if (tex) clips.set(id, { tex, size: pu.size, light: pu.light > 0 ? pu.light : 0 });
	}));
	return clips;
}

async function loadSector() {
	loading = true;
	sfx.stopAll(); // the last sector's sounds end with it
	mapLight.value = 1; // and its countdown's dimming (dimLights)
	// Every sector starts from the title screen: click to launch.
	setState('title');
	document.exitPointerLock?.();
	if (levelMeshes) {
		scene.remove(levelMeshes);
		levelMeshes.traverse(o => { if (o.geometry) o.geometry.dispose(); });
		projectiles.clear(); pickups.clear(); enemies.clear(); effects.clear(); wallEffects?.dispose();
		levelMeshes = null;
	}
	if (segLabels) { scene.remove(segLabels); segLabels.children.forEach(s => { s.material.map.dispose(); s.material.dispose(); }); segLabels = null; }
	const t0 = performance.now();
	const gd = await gameData();
	player.setShip(gd);
	try {
		level = await makeLevel();
	} catch (err) {
		console.error('could not load the level:', err);
		hud.message(`SECTOR ${game.depth} FAILED TO LOAD<small>${err.message}</small>`);
		overlayGo.textContent = 'FAILED TO LOAD';
		return;
	}
	if (net) Object.assign(level, { spawns: [], powerups: [], hostages: [], matcens: [], reactor: null }); // (online: ships only, for now)
	// The robots' and player's models are started now, so they download
	// alongside the level's textures (awaited below).
	const carried = level.spawns.map(s => s.contains).filter(Boolean); // what placed robots carry (see Enemies._leave)
	const robotsLoaded = loadRobotModels([...level.spawns.map(s => s.id), ...carried.filter(c => c.type === 'robot').map(c => c.id), ...level.matcens.flatMap(m => m.robots)]);
	const weaponsLoaded = loadPlayerWeapons(gd);
	const shipLoaded = net && modelCopy(gd.player_ship?.model);
	sfx.sounds = gd.sounds ?? null;
	const named = await loadNamedTextures([
		...level.walls.flatMap(w => [w.texture, w.overlay]),
		...level.doors.flatMap(d => d.sides.flatMap(s => [s.texture, s.overlay])),
	].filter(Boolean));
	if (DEBUG && named.size) console.info('level texture files:', [...named.keys()].join(', '));
	const built = buildWorld(level, named);
	world = built.collision;
	levelMeshes = built.meshes;
	[doors, wallEffects] = await Promise.all([
		Doors.create(level, world, named, gd, sfx, effects),
		WallEffects.create(level, world, effects, sfx),
	]);
	doors.onExit = startExit;
	if (net) doors.openAll();
	if (automap) { setAutomap(false); automap.dispose(); }
	automap = new Automap(level, doors, glow);
	levelMeshes.add(doors.group);
	scene.add(levelMeshes);

	const rand = mulberry32(game.seed + game.depth);
	projectiles = new Projectiles(scene, world, effects, sfx, glow);
	projectiles.onWallHit = (tri, p, at) => {
		const door = doors.shot(tri, p, at, player, say);
		if (!door) wallEffects.shot(tri, at); // monitors and the like
		return door;
	};
	await robotsLoaded;
	const pw = await weaponsLoaded;
	// The sprites below all load at once: shots', explosions', powerups' and
	// the hostage's.
	// Explosions: robots', shots' (where they hit), lava's, shot-out walls',
	// and the matcens' (materializing, the ship hit by one).
	const wallClips = level.walls.filter(w => w.destroy).map(w => w.destroy.vclip);
	const explosionIds = [...new Set([...explosionClips(), 0, VOLATILE_CLIP, POWERUP_GONE_CLIP, ...wallClips, MORPH_CLIP, PLAYER_HIT_CLIP, player.deathClip, ...[...pw.weapons.values()].flatMap(s => [s.impact.wallClip, s.impact.robotClip])].filter(c => c !== null))]
		.filter(id => !effects.clips.has(id));
	const [, explosions, clips, hostageTex] = await Promise.all([
		// Shot sprites, the player's and the robots'.
		Promise.all([...pw.weapons.values(), ...robotShots()].map(s => loadShotSprite(gd, s))),
		Promise.all(explosionIds.map(id => vclipFrames(gd, id))),
		loadPowerupClips(gd, [...level.powerups.map(p => p.id), ...dropPowerups(), ...carried.filter(c => c.type === 'powerup').map(c => c.id)]),
		level.hostages.length ? vclipSprite(gd, HOSTAGE_CLIP) : null,
	]);
	explosionIds.forEach((id, i) => {
		if (explosions[i]) effects.clips.set(id, explosions[i]);
		else console.warn(`explosion vclip ${id}: no frames`);
	});
	// Hostages are picked up like powerups: their clip goes in as 'hostage'.
	if (level.hostages.length) {
		if (hostageTex) clips.set('hostage', { tex: hostageTex, size: 5, light: 0 });
		else console.warn(`hostage vclip ${HOSTAGE_CLIP}: no frames; hostages not placed`);
	}
	pickups = new Pickups(scene, effects, sfx, clips);
	pickups.goneClip = POWERUP_GONE_CLIP;
	// Powerup pickup sounds and the cloak/invulnerability end sounds, from the data.
	pickups.sounds = new Map(Object.entries(gd.powerups || {}).map(([id, pu]) => [Number(id), pu.hit_sound]));
	pickups.sounds.set('hostage', gd.sounds?.[SOUND_HOSTAGE]);
	player.powerSounds = { cloakOff: gd.sounds?.[SOUND_CLOAK_OFF], invulnerableOff: gd.sounds?.[SOUND_INVULNERABLE_OFF] };
	enemies = new Enemies(scene, world, level, projectiles, effects, sfx, pickups, rand);
	enemies.lightAt = (p, out) => dynamicLighting.lightAt(p, out);
	enemies.passable = (seg, side) => !doors.blocksPassage(seg, side);
	matcens = new Matcens(level, enemies, effects, sfx, rand);
	doors.onMatcen = seg => matcens.trigger(seg);
	arsenal = arsenal || new Arsenal(projectiles, effects, sfx);
	arsenal.projectiles = projectiles;
	arsenal.reset();
	arsenal.setData(pw.weapons, pw.guns);
	arsenal.onMessage = say;
	game.enemies = enemies; game.arsenal = arsenal;

	const v = new THREE.Vector3();
	for (const s of level.spawns) enemies.spawn(v.set(s.position[0], s.position[1], s.position[2]), s.id, s);
	// The reactor: destroying it opens the reactor doors and starts the
	// self-destruct countdown; the exit is the way out. In a level with a
	// boss (gamedata.json's boss) there's no reactor, as in the original:
	// destroying the boss does that instead (Enemies.update).
	game.countdown = 0;
	game.counting = false;
	const bossLevel = enemies.list.some(e => e.def.boss);
	if (level.reactor && !bossLevel) enemies.spawnReactor(level.reactor);
	enemies.onReactorDestroyed = reactorDestroyed;
	// Powerups where the level places them.
	let skipped = 0;
	for (const p of level.powerups) {
		const k = powerupKind(p.id);
		if (!k || !clips.has(p.id)) { skipped++; continue; }
		pickups.spawn(k.kind, v.set(p.position[0], p.position[1], p.position[2]), { ...k, powerup: p.id });
	}
	if (skipped) console.warn(`${level.name}: ${skipped} powerup(s) with no known id or no sprite; skipped`);
	// Hostages, where the level places them, at their size.
	if (clips.has('hostage')) for (const h of level.hostages) {
		pickups.spawn('hostage', v.set(h.position[0], h.position[1], h.position[2]), { powerup: 'hostage', size: h.size > 0 ? h.size : undefined, up: h.up, label: 'HOSTAGE RESCUED' });
	}

	// Keep shields, energy and weapons between sectors unless dead.
	const carry = player.alive && game.depth > 1 ? {
		s: player.shields, e: player.energy, primaries: [...player.primaries], secondary: [...player.secondary],
		laserLevel: player.laserLevel, quad: player.quad, vulcanAmmo: player.vulcanAmmo,
	} : null;
	player.level = level;
	player.startAt(level.start);
	player.keys = new Set(); // keys are per sector
	player.hostages = 0;     // hostages on board, this sector
	if (carry) {
		player.shields = Math.max(100, carry.s); player.energy = Math.max(100, carry.e);
		Object.assign(player, { primaries: carry.primaries, secondary: carry.secondary, laserLevel: carry.laserLevel, quad: carry.quad, vulcanAmmo: carry.vulcanAmmo });
	}
	// Online the server gives the ship its start; nothing hurts it yet.
	if (net) try {
		const w = await net.join(level.name);
		placeOwn(player, w.you);
		player.quaternion.fromArray(w.q);
		player.invuln = Infinity;
		otherShip = await shipLoaded;
	} catch (err) {
		hud.message(`CAN'T PLAY ONLINE<small>${err.message}</small>`);
		overlayGo.textContent = 'OFFLINE';
		return;
	}
	shipWas.copy(player.position); // (the camera doesn't sweep over from where the last sector ended)
	placeCamera();

	trackAnimatedIn(scene); // (animated textures switch these materials between frames)
	await warmShaders([...pw.weapons.values(), ...robotShots(), { model: otherShip }]);

	if (DEBUG) console.log(`sector ${game.depth} (${level.name}): ${level.segments.length} segments, ${level.walls.length} walls, ` +
		`${level.spawns.length} robots, built in ${(performance.now() - t0).toFixed(0)} ms`);
	hud.message(`SECTOR ${game.depth}<small>${net ? 'Online: just ships, for now' : `Destroy the ${bossLevel ? 'boss' : 'reactor'}`}</small>`, 3);
	// Out of the black (the exit, the mine's end) at once: seen behind the title screen.
	fadeEl.style.opacity = 0;
	redEl.style.opacity = 0;
	hud.update(0, game); // the new ship's readings, behind the title screen
	loading = false;
	updateOverlay();
}

// ---------------------------------------------------------------- flow
const overlay = document.getElementById('overlay');
const overlayGo = overlay.querySelector('.go');
function setState(s) {
	game.state = s;
	overlay.style.display = (s === 'title' || s === 'paused') ? 'flex' : 'none';
	if (s === 'paused' || s === 'title') overlay.querySelector('h1').textContent = s === 'paused' ? 'PAUSED' : 'UNDERMINE';
	updateOverlay();
}
// The title/pause screen stays readable while a sector loads, but can't be
// clicked through until everything has loaded.
function updateOverlay() {
	overlayGo.textContent = loading ? 'LOADING ASSETS' : 'CLICK TO LAUNCH';
	overlay.style.cursor = loading ? 'wait' : 'pointer';
}

overlay.addEventListener('click', () => {
	sfx.unlock(); // audio can unlock on any click, loaded or not
	if (!loading) input.requestLock();
});
document.addEventListener('pointerlockchange', () => {
	if (document.pointerLockElement === renderer.domElement) {
		if (loading && (game.state === 'title' || game.state === 'paused')) document.exitPointerLock();
		else if (game.state === 'title' || game.state === 'paused') setState('playing');
	} else if (game.state === 'playing') setState('paused');
});
renderer.domElement.addEventListener('click', () => { if (!loading && !input.locked && game.state !== 'title') input.requestLock(); });

loadSector();

// ---------------------------------------------------------------- loop
// The game runs in fixed steps of TICK seconds (step), as a server will run
// it; the rest runs each frame (controls, view). The camera is drawn between
// the ship's last two steps (placeCamera), so it moves smoothly at any frame
// rate. Slower than 30 frames a second, the game slows down.
const timer = new THREE.Timer();
timer.connect(document);
let time = 0;     // game time
let tickTime = 0; // play not stepped yet, seconds (under TICK)
const shipWas = new THREE.Vector3(); // the ship's position a step ago

function frame(now) {
	requestAnimationFrame(frame);
	timer.update(now); // (the frame's own time: steadier than the time now)
	let dt = THREE.MathUtils.clamp(timer.getDelta(), 0, 1 / 30);
	// A frame within a millisecond of a step counts as exactly one, so a 60 Hz
	// display runs one step every frame: robots and shots, drawn where their
	// last step left them, don't hitch as its frames drift across the steps.
	// (Online the steps keep to the clock, as the server's do.)
	if (!net && Math.abs(dt - TICK) < 0.001) dt = TICK;
	if (net && !loading) net.receive(player, world, shipWas);

	// Tab: the automap, while flying. The game waits while it's up (online,
	// just the ship).
	if (!loading && automap && input.hit('Tab') && (automap.active || (game.state === 'playing' && player.alive))) setAutomap(!automap.active);
	const running = !loading && game.state !== 'title' && game.state !== 'paused' && !automap?.active;
	if (running) {
		controls(dt);
		for (tickTime += dt; tickTime >= TICK && !loading; tickTime -= TICK) {
			shipWas.copy(player.position);
			time += TICK;
			const cmd = readCommand();
			// Online a step is the ship's flight alone, sent as it's flown.
			if (net) { net.command(cmd, player.quaternion); player.update(TICK, cmd, world, sfx); }
			else step(TICK, cmd);
		}
		net?.flush();
	} else {
		if (!loading && automap?.active && game.state !== 'title' && game.state !== 'paused') automap.update(dt, input, player);
		input.endTick(); // (presses while the game waits don't count)
	}
	if (net && !loading) net.frame(dt, scene, otherShip);
	if (!loading) placeCamera();
	if (running && !loading) view(dt);
	if (DEBUG && input.hit('KeyH')) hitboxes.visible = !hitboxes.visible;
	if (!loading) hitboxes.update({ enemies, pickups, projectiles });
	if (!loading) wallEffects?.updateSounds(player.position, running);
	setCritical(game.counting); // the countdown's monitor frames
	updateAnimatedTextures(time);
	// Nothing is drawn while a sector loads: the level is in the scene before
	// the ship has been moved to its start, so it would be seen from wherever
	// the camera was.
	if (loading) renderer.clear();
	else if (automap?.active) automap.render(renderer);
	else {
		dynamicLighting.update(effects.dynamicLights(), glowing, OBJECT_LIGHT_RANGE, camera);
		renderer.render(scene, camera);
	}
	input.endFrame();
}

const say = text => hud.message(text, 1.5);

function setAutomap(on) {
	if (on) automap.open(player, pickups); else automap.close();
	document.body.classList.toggle('automap', on);
}

// gamedata.json sounds played when a cloak or invulnerability runs out (the
// original's sound numbers).
const SOUND_CLOAK_OFF = 161, SOUND_INVULNERABLE_OFF = 163;
// The ship blowing up: the usual explosion (vclip 0), this big.
const SHIP_BLAST_SIZE = 12;
// Hostages: the original's hostage vclip and rescue sound (gamedata.json).
const HOSTAGE_CLIP = 33, SOUND_HOSTAGE = 91;
// Points for each hostage on board when the ship exits the mine.
const HOSTAGE_SCORE = 20000;
// Powerups dropped in play dematerialize after a while (enemies.js's
// POWERUP_LIFE) as this vclip: the original's powerup disappearance.
const POWERUP_GONE_CLIP = 62;
// Light given off by robots and powerups: this much power per unit of the
// data's lighting (as shots': BOLT_LIGHT in weapons.js), in these colours.
const OBJECT_LIGHT = 160, OBJECT_LIGHT_RANGE = 60, ROBOT_LIGHT_COLOR = 0xffeedd, POWERUP_LIGHT_COLOR = 0xffffff;
// An active matcen's light (matcens.js's MATCEN_LIGHT) is this colour.
const MATCEN_LIGHT_COLOR = 0xffffff;
// Robots within this distance hear the ship fire or hit a wall.
const FIRE_NOISE = 90, BUMP_NOISE = 60;

// The player's weapons from gamedata.json (weaponStats, with their models),
// and the ship's gun points. Loaded once.
let playerWeapons = null;
function loadPlayerWeapons(gd) {
	playerWeapons ??= (async () => {
		// Their models load at once; the map keeps playerWeaponIds' order.
		const ids = [...playerWeaponIds()].filter(id => gd.weapons?.[id] || void console.warn(`player weapon ${id} isn't in gamedata.json`));
		const weapons = new Map(await Promise.all(ids.map(async id => {
			const s = weaponStats(id, gd.weapons[id]);
			if (s.render === 'polymodel') s.model = await weaponModel(id);
			return [id, s];
		})));
		return { weapons, guns: gd.player_ship?.gun_points || [] };
	})();
	return playerWeapons;
}

// ---------------------------------------------------------------- reactor
// Seconds from the reactor's destruction until the mine blows, as the
// original: 30 + 15 per difficulty step below Insane (Rookie: 75).
const COUNTDOWN = 30 + 30 * (5 - 1 - DIFFICULTY) / 2;

function reactorDestroyed() {
	doors.openReactorDoors();
	game.countdown = COUNTDOWN;
	game.counting = true;
	game.mineBlasts = 0;
	effects.flash(player.position, 0xffaa66, 3000, 1);
	sfx.play('bigExplode');
	sfx.playId(SOUND_SELF_DESTRUCT);
	hud.message(`REACTOR DESTROYED<small>Self-destruct in ${COUNTDOWN} seconds · Get to the exit</small>`, 4);
}

// The countdown runs until the ship is in the exit corridor. From RED_FROM
// seconds before zero the screen fades to red; from zero, explosions go off
// on screen (MINE_BLAST_*), and the ship has MINE_GRACE seconds more to make
// the exit. Then the mine is destroyed: the ship can't move, the screen fades
// to black (MINE_FADE from zero), held MINE_HOLD seconds, and the next sector
// loads with a fresh ship (nothing carried over, score 0).
const MINE_FADE = 3;       // seconds to fade to black, from zero
const MINE_HOLD = 4;       // seconds held black before the next sector
const MINE_BLAST_FOR = 3, MINE_BLAST_EVERY = 1 / 3; // the explosions: 3 a second for 3 seconds
const RED_MAX = 0.95;      // the red cover's opacity at zero
const RED_FROM = 1;        // seconds before zero the fade to red begins
// The countdown's sounds, as the original's: the siren every SIREN_EVERY
// seconds from SIREN_AFTER seconds in, and the last 10 seconds counted aloud.
const SIREN_EVERY = 0.65, SIREN_AFTER = 5;
// The voice: "self destruct sequence activated" as the reactor goes,
// "self destruct in ten" at SAY_TEN_AT seconds left (it's long: that ends it
// in time for "nine"), then nine, eight...
const SOUND_SELF_DESTRUCT = 114, SOUND_SELF_DESTRUCT_IN_10 = 113, SAY_TEN_AT = 13;
// At zero the ship has this many seconds more to make the exit before the
// mine goes.
const MINE_GRACE = 1;
let mineRun = null;
// The ship shakes while the countdown runs: every SHAKE_EVERY seconds a
// random kick to its spin (rad/s about each axis, up to), SHAKE_SLIGHT
// until SHAKE_RAMP seconds are left, then growing evenly to SHAKE_HARD at
// zero, and held there through the grace.
const SHAKE_EVERY = 1 / 20, SHAKE_SLIGHT = 0.06, SHAKE_HARD = 0.5, SHAKE_RAMP = 10;
let shakeClock = 0;
// The mine's lights failing while the countdown runs: the level's light
// (world.js mapLight) fades to DIM_HIGH over DIM_FADE seconds, then sinks
// to DIM_LOW and back, once every DIM_PERIOD seconds.
const DIM_HIGH = 0.4, DIM_LOW = 0.0, DIM_FADE = 1, DIM_PERIOD = 2;
function dimLights() {
	const t = COUNTDOWN - game.countdown;
	mapLight.value = t < DIM_FADE ? 1 + (DIM_HIGH - 1) * (t / DIM_FADE)
		: DIM_HIGH - (DIM_HIGH - DIM_LOW) * (1 - Math.cos(2 * Math.PI * (t - DIM_FADE) / DIM_PERIOD)) / 2;
}
// "Mine destroyed" (nuke01, 10 s long) starts this many seconds before zero.
const MINE_BLOWN_AT = 3;
// Robots and the reactor stop shooting this many seconds before zero.
const HOLD_FIRE_AT = 3;
function shakeShip(dt) {
	const t = Math.min(1, Math.max(0, (SHAKE_RAMP - game.countdown) / SHAKE_RAMP));
	const amp = SHAKE_SLIGHT + (SHAKE_HARD - SHAKE_SLIGHT) * t;
	for (shakeClock += dt; shakeClock >= SHAKE_EVERY; shakeClock -= SHAKE_EVERY) player.jolt(amp);
}

function tickCountdown(dt) {
	if (!game.counting || game.state !== 'playing') return;
	const before = game.countdown;
	game.countdown = Math.max(-MINE_GRACE, game.countdown - dt); // (below zero: the grace seconds)
	dimLights();
	enemies.holdFire = game.countdown <= HOLD_FIRE_AT; // (a new sector's robots shoot again)
	if (!player.alive) return;
	shakeShip(dt);
	if (game.countdown < RED_FROM) redEl.style.opacity = RED_MAX * Math.min(1, (RED_FROM - game.countdown) / RED_FROM);
	if (game.countdown < 0) fadeEl.style.opacity = Math.min(1, -game.countdown / MINE_FADE);
	const sirens = left => Math.floor((COUNTDOWN - left) / SIREN_EVERY);
	if (COUNTDOWN - game.countdown > SIREN_AFTER && sirens(game.countdown) !== sirens(before)) sfx.play('siren');
	if (before > SAY_TEN_AT && game.countdown <= SAY_TEN_AT) sfx.playId(SOUND_SELF_DESTRUCT_IN_10);
	if (before > MINE_BLOWN_AT && game.countdown <= MINE_BLOWN_AT) sfx.play('mineBlown');
	// Each number as the display shows it ("zero" as the grace second starts).
	const secs = Math.ceil(game.countdown);
	if (secs !== Math.ceil(before) && secs >= 0 && secs < 10) sfx.playId(SOUND_COUNTDOWN_0 + secs);
	mineBlasts(-game.countdown);
	if (game.countdown > -MINE_GRACE) return;
	// The mine is destroyed: the fade to black.
	game.counting = false;
	game.state = 'mineBlast';
	player.invuln = Infinity; // nothing hurts the ship in the fade
	mineRun = { t: MINE_GRACE }; // seconds since zero
	hud.message('MINE DESTROYED', 3);
}

// The explosions due by `t` seconds after zero (game.mineBlasts: those so far).
function mineBlasts(t) {
	for (let at; (at = game.mineBlasts * MINE_BLAST_EVERY) < MINE_BLAST_FOR && t >= at; game.mineBlasts++) mineBlast();
}

const _blastDir = new THREE.Vector3(), _blastAt = new THREE.Vector3(), _camAt = new THREE.Vector3();
// One explosion at a random spot on screen, short of any wall in the way.
function mineBlast() {
	camera.getWorldPosition(_camAt);
	_blastDir.set((Math.random() * 2 - 1) * 0.8, (Math.random() * 2 - 1) * 0.7, 0.5).unproject(camera).sub(_camAt).normalize();
	let dist = 7 + Math.random() * 8;
	const hit = world.raycast(_camAt.x, _camAt.y, _camAt.z, _blastDir.x, _blastDir.y, _blastDir.z, dist + 2);
	if (hit) dist = Math.max(2, Math.min(dist, hit.t - 2));
	_blastAt.copy(_camAt).addScaledVector(_blastDir, dist);
	effects.playClip(0, _blastAt, 10 + Math.random() * 6);
	effects.flash(_blastAt, 0xffaa66, 5000, 0.5);
	sfx.play('bigExplode');
}

function tickMineBlast(dt) {
	const run = mineRun;
	run.t += dt;
	fadeEl.style.opacity = Math.min(1, run.t / MINE_FADE);
	mineBlasts(run.t);
	if (run.t < MINE_FADE + MINE_HOLD) return;
	// Black: on to the next sector, with a fresh ship.
	mineRun = null;
	player.alive = false; // no carry-over
	nextSector();
}

// On to the next sector, with the score so far (none if the ship was lost:
// the mine blew).
function nextSector() {
	const score = player.alive ? enemies.score : 0;
	game.state = 'loading';
	hasLevel(game.depth + 1).then(more => {
		if (!more) {
			game.state = 'complete';
			fadeEl.style.opacity = 0; // out of the black
			redEl.style.opacity = 0;
			hud.message(`ALL SECTORS CLEAR<small>Final score ${score} · Press ENTER to play again</small>`);
			return;
		}
		game.depth++;
		game.state = 'playing';
		loadSector().then(() => { enemies.score = score; hud.update(0, game); });
	});
}

// ---------------------------------------------------------------- exit
// Flying through the exit door (its exit trigger) hands the ship to the
// autopilot, which flies a smooth curve through the corridor's openings to
// the mine's exit side, while the last segments explode and the screen fades.
const EXIT_SPEED = 55;    // autopilot speed, units per second
const EXIT_BLASTS = 7;    // the last this many segments each explode
const EXIT_FADE_AT = 4;   // the fade to black starts on entering this segment from the end
const EXIT_FADE = 1.2;    // seconds to fade to black
const EXIT_HOLD = 4;     // seconds held black before the next level loads
const EXIT_OFFSET = 0.25; // openings passed off-centre by up to this much of their size
const EXIT_LOOK = 18;     // the ship faces the curve this far ahead (units)
const EXIT_LEVEL = 2;     // seconds to roll level with the floor (about)
let exitRun = null;

// Segments from `from` to the one with the exit side, by fewest segments.
function exitPath(from) {
	const segs = level.segments, d = bfs(segs, segs.findIndex(s => s.exit >= 0));
	if (from < 0 || d[from] < 0) return null;
	const path = [from];
	for (let s = from; d[s] > 0;) path.push(s = segs[s].neighbors[downhill(segs, d, s)]);
	return path;
}

const sideCenter = (seg, k) => new THREE.Vector3().fromArray(centroid(level.segments[seg].sideCorners[k]));

function startExit() {
	if (game.state === 'exiting' || game.state === 'loading' || !player.alive) return;
	const path = exitPath(player.segment);
	if (!path) { nextSector(); return; }
	// Through each opening between the path's segments, off-centre by a
	// random amount within the opening (toward one of its corners).
	const points = [player.position.clone()];
	for (let i = 0; i + 1 < path.length; i++) {
		const k = level.segments[path[i]].neighbors.indexOf(path[i + 1]);
		const c = sideCenter(path[i], k);
		const corners = level.segments[path[i]].sideCorners[k];
		const a = new THREE.Vector3(...corners[Math.floor(Math.random() * corners.length)]);
		const b = new THREE.Vector3(...corners[Math.floor(Math.random() * corners.length)]);
		const toward = a.lerp(b, Math.random()).sub(c);
		points.push(c.addScaledVector(toward, Math.random() * EXIT_OFFSET));
	}
	// Ending short of the exit side, in the last segment.
	const last = path[path.length - 1];
	const end = sideCenter(last, level.segments[last].exit);
	const mid = new THREE.Vector3(...level.segments[last].center);
	points.push(end.lerp(mid, 0.4));
	const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
	exitRun = { curve, length: curve.getLength(), s: 0, path, reached: -1, fade: -1, up: new THREE.Vector3(0, 1, 0).applyQuaternion(player.quaternion) };
	game.state = 'exiting';
	enemies.holdFire = true; // robots left behind stop shooting
	player.invuln = Infinity;
	enemies.score += player.hostages * HOSTAGE_SCORE;
	hud.message(`EXITING MINE${player.hostages ? `<small>${player.hostages} hostage${player.hostages > 1 ? 's' : ''} rescued · ${player.hostages * HOSTAGE_SCORE} points</small>` : ''}`, 3);
}

// The floor's up under the ship: the inward normal of its segment's side
// nearest the ship's up (sides ahead and behind left out); `out` if none.
const _side = new THREE.Vector3(), _shipUp = new THREE.Vector3(), _shipFwd = new THREE.Vector3();
function floorUp(out) {
	const planes = level.segments[player.segment]?.planes;
	if (!planes) return out.copy(exitRun.up);
	_shipUp.set(0, 1, 0).applyQuaternion(player.quaternion);
	player.forward(_shipFwd);
	let best = -Infinity;
	for (let k = 0; k < 6; k++) {
		const a = planes[2 * k], b = planes[2 * k + 1];
		_side.set(a[0] + b[0], a[1] + b[1], a[2] + b[2]).normalize();
		if (Math.abs(_side.dot(_shipFwd)) > 0.8 || _side.dot(_shipUp) <= best) continue;
		best = _side.dot(_shipUp);
		out.copy(_side);
	}
	return best > -Infinity ? out : out.copy(exitRun.up);
}

const _exitM = new THREE.Matrix4(), _exitQ = new THREE.Quaternion(), _exitUp = new THREE.Vector3(), _exitAt = new THREE.Vector3();
function flyExit(dt) {
	const run = exitRun;
	// Along the curve, facing a point a little further on.
	run.s = Math.min(run.length, run.s + EXIT_SPEED * dt);
	// Out in the grace seconds: the red goes.
	if (Number(redEl.style.opacity) > 0) redEl.style.opacity = Math.max(0, Number(redEl.style.opacity) - dt / EXIT_FADE);
	run.curve.getPointAt(run.s / run.length, player.position);
	run.curve.getPointAt(Math.min(1, (run.s + EXIT_LOOK) / run.length), _exitAt);
	if (player.position.distanceToSquared(_exitAt) > 1e-4) {
		// Its up eases to the floor's, so it rolls level over about EXIT_LEVEL seconds.
		run.up.lerp(floorUp(_exitUp), 1 - Math.exp(-3 / EXIT_LEVEL * dt)).normalize();
		_exitQ.setFromRotationMatrix(_exitM.lookAt(player.position, _exitAt, run.up));
		player.quaternion.slerp(_exitQ, 1 - Math.exp(-4 * dt));
	}
	player.segment = level.trackSegment(player.segment, player.position.x, player.position.y, player.position.z);
	player.velocity.set(0, 0, 0);

	// How far along the path the ship has got.
	const n = run.path.length;
	const at = run.path.indexOf(player.segment, Math.max(0, run.reached));
	while (at > run.reached) {
		run.reached++;
		// One explosion in each of the last EXIT_BLASTS segments, ahead of the ship.
		if (run.reached >= n - EXIT_BLASTS) {
			const fwd = player.forward(new THREE.Vector3());
			effects.playClip(0, player.position.clone().addScaledVector(fwd, 10), 14);
			effects.flash(player.position, 0xffaa66, 6000, 0.6);
			sfx.play('bigExplode');
		}
	}
	// Fade from the EXIT_FADE_AT-from-last segment (or the end of the ride).
	if (run.fade < 0 && (run.reached >= n - EXIT_FADE_AT || run.s >= run.length)) run.fade = 0;
	if (run.fade >= 0) {
		run.fade += dt;
		fadeEl.style.opacity = Math.min(1, run.fade / EXIT_FADE);
		if (run.fade >= EXIT_FADE + EXIT_HOLD) { exitRun = null; nextSector(); }
	}
}

// The walk both of the next two make: out from segment `from` through
// openings that don't block sight (Doors.blocksSight), into neighbour `n`
// (through side `k` of `s`) wherever enter(s, k, n) says to. enter keeps
// its own record of where it's been, and may enter a segment again.
function walkSegments(from, enter) {
	const segs = level.segments, queue = [from];
	for (let steps = 0; queue.length && steps < 20000; steps++) {
		const s = queue.shift();
		segs[s].neighbors.forEach((n, k) => {
			if (n >= 0 && !doors.blocksSight(s, k) && enter(s, k, n)) queue.push(n);
		});
	}
}

// Segments open to `from` (the walk), whose centres are within `reach` of
// its centre.
const LIGHT_REACH = 180;
function openSegments(from, reach) {
	const segs = level.segments, out = new Set();
	if (from < 0) return out;
	const c0 = segs[from].center;
	out.add(from);
	walkSegments(from, (s, k, n) => {
		if (out.has(n)) return false;
		const c = segs[n].center;
		if (Math.hypot(c[0] - c0[0], c[1] - c0[1], c[2] - c0[2]) > reach) return false;
		out.add(n);
		return true;
	});
	return out;
}

// The segments the camera can see into, the way the original drew the mine:
// the walk from the camera's segment, through each opening that's on
// screen, within the part of the screen the openings before it leave (each
// segment's window: a rectangle in normalized screen coordinates, -1 to 1).
const _visible = new Set(), _windows = new Map(), _pv = new THREE.Vector3();
function visibleSegments() {
	// (From the camera's segment: it's drawn a little behind the ship.)
	const segs = level.segments, start = level.trackSegment(player.segment, camera.position.x, camera.position.y, camera.position.z);
	_visible.clear(); _windows.clear();
	if (start < 0) return null; // (outside the mine: no-clip)
	camera.updateMatrixWorld();
	_windows.set(start, [-1, -1, 1, 1]);
	walkSegments(start, (s, k, n) => {
		const r = openingOnScreen(segs[s].sideCorners[k]);
		if (!r) return false;
		const win = _windows.get(s);
		const x0 = Math.max(win[0], r[0]), y0 = Math.max(win[1], r[1]), x1 = Math.min(win[2], r[2]), y1 = Math.min(win[3], r[3]);
		if (x0 >= x1 || y0 >= y1) return false;
		const old = _windows.get(n);
		if (old && old[0] <= x0 && old[1] <= y0 && old[2] >= x1 && old[3] >= y1) return false; // (seen through that much already)
		_windows.set(n, old ? [Math.min(old[0], x0), Math.min(old[1], y0), Math.max(old[2], x1), Math.max(old[3], y1)] : [x0, y0, x1, y1]);
		return true;
	});
	for (const s of _windows.keys()) _visible.add(s);
	return _visible;
}
// An opening's rectangle on screen (normalized), or null if it's off
// screen or behind the camera. One reaching behind the camera may cover
// any of the screen.
function openingOnScreen(corners) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = 0;
	for (const c of corners) {
		_pv.set(c[0], c[1], c[2]).applyMatrix4(camera.matrixWorldInverse);
		if (_pv.z > -camera.near) { behind++; continue; }
		_pv.applyMatrix4(camera.projectionMatrix);
		x0 = Math.min(x0, _pv.x); y0 = Math.min(y0, _pv.y); x1 = Math.max(x1, _pv.x); y1 = Math.max(y1, _pv.y);
	}
	if (behind === corners.length) return null;
	if (behind) return [-1, -1, 1, 1];
	if (x0 > 1 || y0 > 1 || x1 < -1 || y1 < -1) return null;
	return [x0, y0, x1, y1];
}
// Robots are drawn only in (or next to: they reach across) segments the
// camera can see into. Most of a level's robots are behind walls, and each
// is many parts, each drawn on its own. `vis`: visibleSegments(), or null
// to draw them all.
function cullRobots(vis) {
	for (const e of enemies.list) {
		if (!e.mesh) continue;
		const seg = e.segment;
		e.mesh.visible = !vis || seg < 0 || vis.has(seg) || level.segments[seg].neighbors.some(n => n >= 0 && vis.has(n));
	}
}

// Debug: a console line each time the ship enters another segment: the
// segment, where the ship is, and its rotation (pitch, yaw, roll in degrees).
let lastLoggedSeg = -1;
const _logRot = new THREE.Euler();
function logWhere() {
	if (player.segment === lastLoggedSeg || game.state !== 'playing') return;
	lastLoggedSeg = player.segment;
	const p = player.position, r = _logRot.setFromQuaternion(player.quaternion, 'YXZ');
	const deg = a => THREE.MathUtils.radToDeg(a).toFixed(0);
	console.log(`segment ${player.segment} at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}) rotation (${deg(r.x)}, ${deg(r.y)}, ${deg(r.z)})`);
}

// Debug: each segment's number, a sprite at its centre (built the first
// time no-clip is on in a level).
function segmentLabels() {
	const g = new THREE.Group();
	for (const s of level.segments) {
		const c = document.createElement('canvas');
		c.width = 128; c.height = 64;
		const x = c.getContext('2d');
		x.font = 'bold 44px monospace'; x.textAlign = 'center'; x.textBaseline = 'middle';
		x.lineWidth = 6; x.strokeStyle = '#000'; x.strokeText(s.id, 64, 32);
		x.fillStyle = '#ff0'; x.fillText(s.id, 64, 32);
		const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, fog: false }));
		sp.position.set(...s.center);
		sp.scale.set(6, 3, 1);
		g.add(sp);
	}
	scene.add(g);
	return g;
}

// Each frame while the game runs: the ship's turning (its own, between
// steps), and the keys that aren't the ship's controls.
function controls(dt) {
	if (game.state !== 'exiting' && game.state !== 'mineBlast' && player.alive) player.turn(dt, input);
	if (input.hit('KeyY')) player.invertY = !player.invertY;
	if (DEBUG && !net && input.hit('KeyN')) { player.noclip = !player.noclip; say(player.noclip ? 'NO-CLIP ON' : 'NO-CLIP OFF'); }
	if (player.noclip && level && !segLabels) segLabels = segmentLabels();
	if (segLabels) segLabels.visible = player.noclip;
	if (DEBUG && input.hit('KeyL') && player.alive) {
		// Debug: every weapon, and all the ammo, energy and shields the ship can carry.
		Object.assign(player, {
			primaries: PRIMARIES.map(() => true), laserLevel: LASER_LEVELS, quad: true, vulcanAmmo: VULCAN_MAX,
			secondary: SECONDARIES.map(w => w.max), energy: Math.max(player.energy, 200),
			shields: Math.max(player.shields, 200),
		});
		say('FULL LOADOUT');
		sfx.play('switch'); // the weapon-switch sound
	}
	// Enter: the sector again (dead), or the whole run (all clear), with a
	// fresh ship.
	if ((game.state === 'dead' || game.state === 'complete') && input.hit('Enter')) {
		if (game.state === 'complete') game.depth = 1;
		player.alive = false; // (no carry-over)
		game.state = 'playing';
		loadSector();
	}
}

// A step's controls, from the keys and mouse (what each does: Player.update
// and Arsenal.update). A press counts once, at the next step.
const WEAPON_KEYS = [...PRIMARIES, ...SECONDARIES].map(w => w.key);
const _thrust = new THREE.Vector3();
function readCommand() {
	const hit = code => input.tickPressed.has(code), clicked = input.tickClicked;
	const cmd = {
		thrust: thrustInput(input, _thrust).toArray(), boost: boosting(input),
		fire: !!(input.buttons & 1) || input.down('ControlLeft') || input.down('KeyJ'),
		firePress: !!(clicked & 1),
		missile: !!(input.buttons & 4) || input.down('KeyK'),
		missilePress: !!(clicked & 4) || hit('KeyK'),
		flare: clicked & 2 ? 2 : hit('KeyG') || hit('Numpad5') ? 1 : 0,
		bomb: hit('NumLock'),
		select: WEAPON_KEYS.findLastIndex(hit),
	};
	input.endTick();
	return cmd;
}

// One fixed step of the game (TICK seconds), with the ship's controls `cmd`.
function step(dt, cmd) {
	if (game.state === 'exiting') flyExit(dt);
	else if (game.state === 'mineBlast') tickMineBlast(dt); // the ship can't move or fire
	else {
		player.update(dt, cmd, world, sfx);
		arsenal.update(dt, cmd, player, enemies);
		if (arsenal.firedThisFrame) enemies.noise(player.position, FIRE_NOISE);
		if (player.bumped) enemies.noise(player.position, BUMP_NOISE);
	}
	enemies.update(dt, player, time);
	matcens.update(dt, player);
	projectiles.update(dt, player, enemies);
	doors.update(dt, player, enemies, say);
	pickups.update(dt, player, (kind, label, item, flash) => {
		if (flash) hud.flash(flash);
		// A weapon already on board, taken as energy.
		if (kind !== 'energy' && flash === 'energy') { hud.message(`${label}<small>+ENERGY</small>`, 1); return; }
		hud.message(label ?? { shield: '+SHIELD', energy: '+ENERGY' }[kind], 1);
		// A better primary is switched to as it's picked up.
		if (kind === 'primary' && item.slot > arsenal.primary) arsenal.select('primary', item.slot, player);
	});
	tickCountdown(dt);
	if (game.state === 'playing' && !player.alive) {
		game.state = 'dead';
		game.countdown = 0;
		game.counting = false;
		effects.playClip(player.deathClip, player.position, SHIP_BLAST_SIZE);
		sfx.play('bigExplode');
		hud.message('SHIP DESTROYED<small>Press ENTER to retry the sector</small>');
	}
}

// Each frame while the game runs, from where things are: effects, lights,
// what's drawn, the HUD.
function view(dt) {
	sfx.listener = player.position;
	effects.update(dt);
	// Light given off by robots (lighting) and powerups (light), from the data.
	glowing = [];
	// Only those in segments open to the ship's light anything: reached through
	// openings nothing blocks (closed doors and the like), whichever way the
	// ship faces, out to LIGHT_REACH.
	const open = openSegments(player.segment, LIGHT_REACH);
	const inView = seg => open.has(seg);
	for (const m of matcens.active()) glowing.push({ position: m.center, power: OBJECT_LIGHT * MATCEN_LIGHT, color: MATCEN_LIGHT_COLOR, visible: inView(m.segment) });
	for (const e of enemies.list) if (!e.dead && e.def.lighting > 0) glowing.push({ position: e.position, power: OBJECT_LIGHT * e.def.lighting * (1 - e.cloak), color: ROBOT_LIGHT_COLOR, visible: inView(e.segment) });
	for (const p of pickups.list) {
		if (!(p.light > 0)) continue;
		const at = p.object.position;
		p.segment ??= level.segmentAt(at.x, at.y, at.z);
		glowing.push({ position: at, power: OBJECT_LIGHT * p.light, color: POWERUP_LIGHT_COLOR, visible: inView(p.segment) });
	}
	if (DEBUG) logWhere();
	// One portal walk a frame: what the camera sees goes on the map, and
	// only robots and door sides there are drawn.
	const vis = game.state === 'playing' || game.state === 'exiting' || game.state === 'mineBlast' ? visibleSegments() : null;
	if (vis) automap.see(vis);
	cullRobots(vis);
	doors.cull(vis);

	headlight.intensity = player.alive ? HEADLIGHT.power : HEADLIGHT.dead; // dims only once the ship is destroyed
	hud.update(dt, game);
}

// The camera is the ship, drawn between its last two steps, turned as it is
// now (its turning is each frame: controls). Online, less what the server
// corrected lately (easing out: Online.receive).
function placeCamera() {
	camera.position.lerpVectors(shipWas, player.position, tickTime / TICK);
	if (net) camera.position.add(net.correction);
	camera.quaternion.copy(player.quaternion);
}

frame();

// Handy for poking at things from the dev console.
Object.defineProperties(game, {
	level: { get: () => level }, world: { get: () => world }, doors: { get: () => doors },
	scene: { value: scene }, renderer: { value: renderer }, headlight: { value: Object.assign(HEADLIGHT, { light: headlight }) }, hitboxes: { value: hitboxes }, automap: { get: () => automap },
	setAutomap: { value: setAutomap }, sfx: { value: sfx }, wallEffects: { get: () => wallEffects }, pickups: { get: () => pickups }, matcens: { get: () => matcens }, dynamicLighting: { value: dynamicLighting },
	start: { value: () => setState('playing') }, // lets automated tests skip pointer lock
	net: { value: net },
});
window.game = game;
