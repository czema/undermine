import * as THREE from 'three';
import { toExit, downhill, centroid, faceNormal, clock } from './levelutil.js';
import { buildWorld } from './world.js';
import { buildDecals } from './decals.js';
import { LevelFog } from './fog.js';
import { loadGlowTexture, loadNamedTextures, updateAnimatedTextures, setCritical, trackAnimatedIn, animationFrames } from './textures.js';
import { gameData, levelData, missionList, missionData, levelTitle } from './data.js';
import { Input } from './input.js';
import { Sfx, SOUND_COUNTDOWN_0 } from './audio.js';
import { Effects } from './effects.js';
import { Trails } from './trails.js';
import { TowCone } from './towcone.js';
import { Bloom } from './bloom.js';
import { Lighting, mapLight } from './lights.js';
import { Player, thrustInput, boosting, faceAlong } from './player.js';
import { PRIMARIES, SECONDARIES } from './weapons.js';
import { robotShots, shotModel, modelCopy, paintShip, cloakMaterial } from './enemies.js';
import { DIFFICULTIES, DEFAULT_DIFFICULTY } from './robots.js';
import { Room, RULES, TICK, MINE_GRACE, HOSTAGE_SCORE, RESPAWN, SHIP_DYING, instanceOf } from './room.js';
import { Online } from './net/online.js';
import { cleanName, NAME_MAX } from './net/protocol.js';
import { Hud } from './hud.js';
import { Hitboxes } from './hitboxes.js';
import { Automap } from './automap.js';
import { MATCEN_LIGHT } from './matcens.js';
import { rockKinds } from './rock.js';
import { saveRoom, restoreRoom, toJSON, fromJSON } from './savegame.js';

const params = new URLSearchParams(location.search);
// The player's settings, kept in the browser: the mission and level picked
// on the setup screen, and the menus' checkboxes (data-setting). debug (or
// ?debug, which checks it): the H, N and L keys and the console logs.
// The player's name and guid (made once: the same player, next time; online
// it lets a player back into a game it was in) are kept with them.
const settings = { mission: 'descent', level: 0, difficulty: DEFAULT_DIFFICULTY, invertY: false, debug: false, name: 'Material Defender', ...JSON.parse(localStorage.getItem('undermine') || '{}') };
if (settings.name === 'Anonymous') settings.name = 'Material Defender'; // (the old default, kept in players' browsers)
if (params.has('debug')) settings.debug = true;
settings.guid ||= crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
// Where the page is: its address after the # (setRoute). #online: in a game
// on the game server (server/main.js), at /play beside the page; the page is
// either online or not from when it loads. ?lag=150&jitter=20 tries online
// as if the server were further away.
const route = new URLSearchParams(location.hash.slice(1));
const SERVER = new URL('play', location.href).href.replace(/^http/, 'ws');
const net = route.has('online') ? new Online(SERVER, { lag: Number(params.get('lag')) || 0, jitter: Number(params.get('jitter')) || 0 }) : null;
document.body.classList.toggle('online', !!net); // (no settings: offline's are kept)
// #edit&level=undermine/level01: the level editor (edit/editor.js; startEditor), loaded only then.
let editor = null;
let otherShip = null; // player_ship's model: the other ships online, and the page's own destroyed (the death view)
let wreck = null;     // (that, for the page's own)

// ---------------------------------------------------------------- renderer
// (No antialiasing, here or in bloom.js: it halved the frame rate on integrated graphics.)
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: !net && settings.debug });
renderer.setPixelRatio(Number(params.get('px')) || Math.min(devicePixelRatio, 1.5)); // ?px=1: force a pixel ratio
renderer.setSize(innerWidth, innerHeight);
document.getElementById('container').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x020306);
const levelFog = new LevelFog(); // the mine's haze
scene.fog = levelFog.fog;

// Vertical field of view, in degrees: 90 degrees across on a 16:9 screen.
const FOV = 58.72;
const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.1, 1200);
scene.add(camera);

// Ambient for robots/pickups; walls also get their baked light on top.
scene.add(new THREE.AmbientLight(0x8899aa, 0.35));
// The headlight: a soft beam where the ship looks, brightest in the middle
// and gone `angle` degrees off it. It starts HEADLIGHT.back units behind the
// camera, so a wall right in front isn't washed out. `dead`: its power once
// the ship is destroyed.
const HEADLIGHT = { power: 700, dead: 220, back: 10, range: 200, angle: 36 };
const headlight = new THREE.SpotLight(0xfff1dd, HEADLIGHT.power, HEADLIGHT.range, THREE.MathUtils.degToRad(HEADLIGHT.angle), 1, 2);
headlight.position.set(0, 0.5, HEADLIGHT.back);
headlight.target.position.set(0, 0.5, 0);
camera.add(headlight.target);
camera.add(headlight);
// The other lights light the level in its own shaders (lights.js): its own from a light map, the moving ones per pixel.
const lighting = new Lighting();
let glowing = []; // robots and powerups giving off light, this frame (step)

let viewShare = 1; // of the page's width (the editor's panels have the rest)
function fitView() {
	const w = Math.round(innerWidth * viewShare);
	camera.aspect = w / innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(w, innerHeight);
}
addEventListener('resize', fitView);

// ---------------------------------------------------------------- systems
const glow = loadGlowTexture();
const input = new Input(renderer.domElement);
const sfx = new Sfx();
const effects = new Effects(scene);
const trails = new Trails(scene, effects.particles);
const towCone = new TowCone(camera);
const bloom = new Bloom(renderer);
const draw = () => bloom.render(scene, camera);
effects.sfx = sfx; // explosion clips play their sounds
const player = new Player();
const hud = new Hud();
const hitboxes = new Hitboxes(scene);
let noclip = false; // debug (N, with ?debug): through walls, in each command
let god = false; // (and I: nothing hurts the ship)
if (net) net.onClose = () => hud.message('CONNECTION LOST<small>Reloading when the server is back</small>');

const game = {
	depth: 1,
	secret: 0, // offline: in the mission's Nth secret level (from sector depth's secret exit), or 0
	seed: Number(params.get('seed')) || (Math.random() * 1e9) | 0,
	state: 'intro', // intro | setup | title (online) | playing | paused | dead | exiting | mineBlast | loading | complete | edit
	player, camera, arsenal: null, enemies: null,
};

// The game: offline it runs here, the page's ship flown in it by its pilot;
// online it runs on the server, and this room holds what's drawn of it
// (net/mirror.js).
const room = new Room({ scene, effects, sfx, hud, glow, lightOn: (seg, p, n) => lighting.on(seg, p, n) }, { seed: game.seed, mirror: !!net, solo: !net });
game.room = room; // (the HUD's clock and countdown)
const pilot = net ? null : room.join(0, player);
if (net) {
	player.predicted = true;
	net.attach(room, { fx: effects, sfx, hud });
}

// ---------------------------------------------------------------- campaign (solo)
// The campaign session: what the player keeps across a mission's levels
// (docs/Gameplay-Architecture.md). A level left keeps its state (robots,
// doors, drops, its own variables) in `levels`, put back on return; the
// campaign-wide state lives in the room's Gameplay and never leaves. The
// checkpoint is where a replacement ship appears, whatever level it's in.
const session = { levels: new Map(), checkpoint: null, inbox: [], markers: new Map(), links: [] };
const markersOf = name => { let m = session.markers.get(name); if (!m) session.markers.set(name, m = []); return m; };
let travelName = null;          // what loadSector loads next (a transport, a cross-level respawn), instead of the mission order
let transportPromptAt = -1;     // the transport segment already prompted (not again until reentry)
let terminalClosed = null;      // a terminal closed while still touching it (not again until contact ends)
let stationSavedAt = -Infinity; // a save station bumps every second or so: one save per visit

// One sheet at a time over the running game: the inbox (M), a bumped
// terminal, the inventory (V) or the transport prompt (solo; the panels and
// what fills them: the sheets section below). The simulation runs on beneath
// them; the mouse is freed to click; Esc, a click outside (or the key again) closes.
const SHEETS = { inbox: document.getElementById('inbox'), terminal: document.getElementById('terminal'), inventory: document.getElementById('invPanel'), transport: document.getElementById('transport') };
let sheetOpen = null;
let terminalAt = null;  // the object whose terminal is up
let transportTo = null; // { name, segment, side } while the prompt is up
function openSheet(name) {
	if (sheetOpen) SHEETS[sheetOpen].hidden = true;
	sheetOpen = name;
	SHEETS[name].hidden = false;
	document.exitPointerLock?.();
}
// `relock`: the mouse taken again at once (Esc's close waits for the key to
// come up: the browser lets a mouse just taken go again while Esc is down,
// which would pause).
function closeSheet(relock = true) {
	if (!sheetOpen) return;
	if (sheetOpen === 'terminal') terminalClosed = terminalAt; // (not again until the ship moves off it)
	SHEETS[sheetOpen].hidden = true;
	sheetOpen = null;
	terminalAt = null;
	transportTo = null;
	if (relock) lockAgain();
}
let escClosed = false; // Esc closed a sheet, and is still down
const lockAgain = () => { if (!sheetOpen && (game.state === 'playing' || game.state === 'dead')) input.requestLock(); };
addEventListener('keyup', e => { if (e.code === 'Escape' && escClosed) { escClosed = false; lockAgain(); } });
addEventListener('click', e => { if (sheetOpen && !e.composedPath().includes(SHEETS[sheetOpen])) closeSheet(); }); // (a button may be gone from the page by now: the path still has its sheet)

if (!net) {
	room.onShipMessage = (ship, id) => { // DeliverMessage: a pager note into the inbox
		if (ship !== player) return;
		const m = room.campaign.messages[id];
		if (!m) { console.warn(`no message ${id}`); return; }
		session.inbox.push({ id, at: Math.floor(room.gameplay.clock), read: false });
		hud.say(`${m.sender ?? 'UNKNOWN'} - ${m.text ?? ''}`);
		sfx.play('switch2');
		if (sheetOpen === 'inbox') renderInbox();
	};
	room.onMark = (ship, o) => { // AutomapShowObject: where it is now, kept as last observed
		if (ship !== player) return;
		const marks = markersOf(room.name), instance = instanceOf(o), was = marks.findIndex(m => m.instance === instance);
		if (was >= 0) marks.splice(was, 1); // (marked again, it may have moved)
		marks.push({ at: o.position.toArray(), instance });
	};
	room.onCheckpoint = ship => { if (ship === player && pilot.checkpoint) session.checkpoint = { level: room.name, ...pilot.checkpoint }; };
	room.onTerminal = (ship, o) => { if (ship === player) openTerminal(o); };
	room.onSaveStation = ship => {
		if (ship !== player || time - stationSavedAt < 5) return;
		stationSavedAt = time;
		saveGame();
	};
	// Walls with an alternate material show it while its condition holds.
	room.onReconcile = () => {
		for (const w of room._altWalls) if (w.mesh) w.mesh.material = (w.shownTexture ?? w.texture) === w.alt.m ? w.altMaterial : w.primaryMaterial;
	};
}

let segLabels = null; // debug: segment numbers at their centres, shown in no-clip (segmentLabels)
// The room's, for the level now (loadSector).
let level, world, projectiles, pickups, enemies, doors, wallEffects, matcens;
let levelMeshes, automap;
let loading = true;
const fadeEl = document.getElementById('fade'); // black cover: the exit's fade-out, the mine's destruction
const redEl = document.getElementById('redout'); // red cover: the mine blowing, after the countdown (under the black)

// The mission played offline (data.js missionData), from the level picked
// (newRun): sector N is its Nth level, and the run ends after its last.
let mission = null;
const levelName = depth => mission?.levels[depth - 1] ?? null;

// Whether there's a level at this depth. One that fails to load counts as
// there (loadSector then says why), so it isn't mistaken for the last.
const hasLevel = depth => levelName(depth) ? levelData(levelName(depth)).then(Boolean, err => { console.error(err); return true; }) : Promise.resolve(false);

// Shaders are compiled while the sector loads, not on first draw (which
// stalls a frame or more, often mid-fight): everything in the scene, hidden
// things too, and a stand-in for each material made only when needed (shots'
// glows, sprites and models, explosion frames, cloaked things' black
// and see-through copies).
let warmClipMat = null; // (kept: disposing it would let its shader go)
let warmCloak = null; // (kept, as warmClipMat)
const warmSeeThrough = new Map(); // material with a map or not -> its see-through copy (a cloak fading; kept, as warmClipMat)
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
	extras.add(new THREE.Mesh(new THREE.BoxGeometry(), warmCloak ??= cloakMaterial()));
	extras.add(new THREE.Sprite(projectiles._spriteMat(0xffffff)));
	const clip = projectiles.clips.keys().next();
	if (!clip.done) extras.add(new THREE.Sprite(projectiles._clipMat(clip.value)));
	const frame = [...effects.clips.values()].map(c => c.frames[0]).find(f => f.isTexture);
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
		// use, which waits for it too. (Bloom's off-screen picture uses the same shaders as the screen.)
		scene.traverse(o => { if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
		draw();
	} finally {
		for (const o of culled) o.frustumCulled = true;
		scene.remove(extras);
		for (const o of hidden) o.visible = false;
	}
	if (debugOn()) console.log(`shaders: ${renderer.info.programs.length} compiled in ${(performance.now() - t0).toFixed(0)} ms`);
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
	if (debugOn()) console.log(`textures: ${texs.size} sent in ${(performance.now() - t0).toFixed(0)} ms`);
}

// Level `name` loaded into the room, and its walls into the scene with
// every texture, in place of the last level's.
async function buildSector(name) {
	sfx.stopAll(); // the last sector's sounds end with it
	mapLight.value = 1; // and its countdown's dimming (dimLights)
	trails.clear();
	if (levelMeshes) {
		scene.remove(levelMeshes);
		levelMeshes.traverse(o => { if (o.geometry) o.geometry.dispose(); });
		levelMeshes = null;
	}
	if (segLabels) { scene.remove(segLabels); segLabels.children.forEach(s => { s.material.map.dispose(); s.material.dispose(); }); segLabels = null; }
	await room.load(name, game.depth, async lvl => {
		const named = await loadNamedTextures([
			...lvl.walls.flatMap(w => [w.texture, w.overlay, w.alt?.m]),
			...lvl.doors.flatMap(d => d.sides.flatMap(s => [s.texture, s.overlay])),
			...[...rockKinds(lvl).values()].map(k => k.texture),
		].filter(Boolean));
		if (debugOn() && named.size) console.info('level texture files:', [...named.keys()].join(', '));
		lighting.load(lvl, named);
		const built = buildWorld(lvl, named);
		levelMeshes = built.meshes;
		levelMeshes.add(await buildDecals(lvl));
		levelFog.load(lvl);
		bloom.distort.load(lvl);
		return { world: built.collision, named };
	});
	({ level, world, projectiles, pickups, enemies, doors, wallEffects, matcens } = room);
	enemies.lightAt = (p, out, seg) => lighting.lightAt(p, out, seg);
	lighting.blocked = (s, k) => doors.blocksSight(s, k) || !!room.rocks?.blocksSight(s, k);
	pickups.viewer = player;
	if (automap) { setAutomap(false); automap.dispose(); }
	automap = new Automap(level, doors, glow);
	levelMeshes.add(doors.group);
	if (room.rocks) {
		levelMeshes.add(room.rocks.group);
		room.rocks.onOpen = () => { automap.changed = true; };
	}
	scene.add(levelMeshes);
	game.enemies = enemies;
	game.arsenal = net ? net.arsenal : pilot.arsenal;
}
const warm = () => warmShaders([...room.weapons.weapons.values(), ...robotShots().map(s => ({ model: shotModel(s) })), { model: otherShip }]);

async function loadSector(levelOverride = null) {
	loading = true;
	levelMusic = null;
	// Offline it starts as soon as it's loaded (the ready screen if the
	// mouse isn't held by then). Online the waiting room shows while it
	// loads; then the ship waits at its start for the room's countdown (launch).
	if (net) { setState('room'); document.exitPointerLock?.(); } else setState('loading');
	goAt = Infinity;
	hud.message('LOADING');
	const t0 = performance.now();
	const gd = await gameData();
	sfx.sounds = gd.sounds ?? null;
	const shipLoaded = modelCopy(gd.player_ship?.model);
	// The room loads the level; its walls are drawn here.
	try {
		const name = net ? net.level : levelOverride ?? travelName ?? (game.secret ? mission.secrets[game.secret - 1].level : levelName(game.depth));
		if (!name) throw new Error(`no level for sector ${game.depth}`);
		if (!net && !editor) setRoute(`#offline&level=${name}`, game.depth > 1 || game.secret > 0 || !!travelName);
		await buildSector(name);
		// A level visited before gets its state back (robots, doors, drops,
		// its own variables); the checkpoint applies only in its own level.
		if (!net) {
			closeSheet();
			transportPromptAt = -1;
			terminalClosed = null;
			const back = session.levels.get(name);
			if (back) {
				restoreRoom(room, pilot, back.room, { ship: false, gameplay: false });
				automap.see(back.seen);
			}
			const at = mission?.levels.indexOf(name) ?? -1;
			if (at >= 0) game.depth = at + 1; // (a level in the mission order shows as its sector)
			const cp = session.checkpoint;
			pilot.checkpoint = cp?.level === name ? { position: cp.position, quaternion: cp.quaternion, segment: cp.segment } : null;
			// The event console: with ?debug, every occurrence that ran handlers,
			// with each action's outcome, in the browser console (and the editor's RUNNING panel).
			if (debugOn() || editor) room.gameplay.trace = t => { if (debugOn()) console.log(`gameplay ${t.event}`, t); editor?.traced(t); };
		}
	} catch (err) {
		console.error('could not load the level:', err);
		hud.message(`SECTOR ${game.depth} FAILED TO LOAD<small>${err.message}</small>`);
		if (net) toFoyer(`SECTOR ${game.depth} FAILED TO LOAD`);
		// Offline, back to the setup screen to pick another.
		if (!net) { document.exitPointerLock?.(); setState('setup'); errorEl.textContent = `SECTOR ${game.depth} FAILED TO LOAD: ${err.message}`; }
		return;
	}
	wasCounting = false;
	lastCountdown = 0;
	// Online the server says where the ship starts (its first snapshot).
	if (net) {
		player.setShip(room.gd);
		player.level = level;
		player.powerSounds = room.powerSounds;
		await net.ready();
	}
	otherShip = await shipLoaded;
	if (!wreck && otherShip) { wreck = otherShip.clone(); paintShip(wreck, net?.player ?? 0, gd); scene.add(wreck); }
	if (wreck) wreck.visible = false; // (not left shown by a game aborted while it blew up)
	shipWas.copy(player.position); // (the camera doesn't sweep over from where the last sector ended)
	placeCamera();

	trackAnimatedIn(scene); // (animated textures switch these materials between frames)
	await warm();

	if (debugOn()) console.log(`sector ${game.depth} (${level.name}): ${level.segments.length} segments, ${level.walls.length} walls, ` +
		`${level.spawns.length} robots, built in ${(performance.now() - t0).toFixed(0)} ms`);
	const bossLevel = enemies.list.some(e => e.def.boss);
	// A level with nothing to destroy (a campaign place) announces its name.
	sectorText = !bossLevel && !level.reactor
		? `${(level.title || level.name).toUpperCase()}${net ? `<small>Online ${RULE_NAMES[net.rules]}</small>` : ''}`
		: `${game.secret ? `SECRET SECTOR ${game.secret}` : `SECTOR ${game.depth}`}<small>${net ? `Online ${RULE_NAMES[net.rules]} · ` : ''}Destroy the ${bossLevel ? 'boss' : 'reactor'}</small>`;
	if (!net) hud.message(sectorText, 3);
	// Out of the black (the exit, the mine's end) at once: seen behind the title screen.
	fadeEl.style.opacity = 0;
	redEl.style.opacity = 0;
	hud.update(0, game); // the new ship's readings, behind the title screen
	musicOf(room.name);
	loading = false;
	setState(net ? 'title' : input.locked || testing ? 'playing' : 'paused');
}

// The editor: the page in state 'edit', where nothing runs and the editor
// has the camera (editFrame) and the level, loaded into the room again after
// each change it makes (build). play(name, from, test): its level played, as
// the editor has it (data.js setLevelData), from the level's start or from
// `from` ({ position, quaternion }; test: without the mouse); the game going
// to any screen but the one it may start on ends that (setState): Esc, the
// ship destroyed, the level over.
async function startEditor() {
	setState('loading');
	hud.message('LOADING');
	const { Editor } = await import('./edit/editor.js');
	let warmed = false;
	editor = new Editor({
		scene, camera, renderer, input, room, game, sfx, lighting, headlight, setRoute, setState,
		share(part) { if (viewShare !== part) { viewShare = part; fitView(); } },
		async build(name) {
			loading = true;
			game.depth = 1;
			freshCampaign();
			fadeEl.style.opacity = redEl.style.opacity = 0;
			hud.message('');
			if (automap?.active) setAutomap(false);
			exitRun = mineRun = null;
			dead.active = false;
			if (wreck) wreck.visible = false;
			await buildSector(name);
			trackAnimatedIn(scene);
			if (!warmed) { warmed = true; await warm(); }
			loading = false;
		},
		async play(name, from, test) {
			mission = { id: name.split('/')[0], name: '', levels: [name], secrets: [] };
			Object.assign(game, { depth: 1, secret: 0 });
			room.difficulty = settings.difficulty;
			Object.assign(player, { alive: false, score: 0 });
			freshCampaign();
			testing = !!test;
			if (!test) input.requestLock();
			await loadSector();
			if (!from || game.state === 'edit') return;
			const seg = level.segmentAt(from.position.x, from.position.y, from.position.z);
			if (seg < 0) return; // (the camera's outside the mine: from the level's start)
			player.position.copy(from.position);
			player.quaternion.copy(from.quaternion);
			player.segment = seg;
			shipWas.copy(player.position);
		},
	});
	await editor.open(route.get('level'));
}
function editFrame(dt) {
	time += dt;
	if (editor.frame(dt) && !loading) { // (false: its level isn't there yet: the last picture stays)
		levelFog.update(camera.position);
		effects.update(dt, camera.position, room.world);
		cullRobots(null);
		doors.cull(null);
		bloom.haze.update(dt, effects.dynamicLights(), null, level, camera, levelFog.at);
		bloom.distort.update(dt, null, camera);
		updateAnimatedTextures(time);
		lighting.update(effects.dynamicLights(), [], OBJECT_LIGHT_RANGE, camera);
		draw();
	}
	input.endTick();
	input.endFrame();
}

// Music (assets/music, uploaded with server/files.js), each frame as the
// page is: intro.ogg on the foyer, the setup screen and an online game's
// waiting room before it starts; end.ogg in the waiting room after that, and
// at the end; exit.ogg through the exit (the ride out of the mine: 5 to 13
// seconds, by its shaft, its last 2 the music fading: MUSIC_FADE);
// otherwise the level's, levelNN.ogg (levelMusic), NN its number in its
// mission (01, 02, ...; the secret levels after the last). As it was while
// a sector loads offline. A file that isn't there is silence.
const MUSIC_FADE = 2; // seconds the music fades out over, before the next sector (the exit, the mine destroyed)
let levelMusic = null;
function music() {
	const s = game.state;
	if (s === 'loading') return;
	const file = s === 'intro' || s === 'setup' || s === 'room' && roomNow?.forming ? 'intro'
		: s === 'room' || s === 'complete' ? 'end'
		: s === 'exiting' ? 'exit'
		: levelMusic;
	sfx.music(file && `music/${file}.ogg`);
}
// The level's music (levelMusic) for level `name`.
async function musicOf(name) {
	const m = await missionData(name.split('/')[0]).catch(() => null);
	if (!m || room.name !== name) return; // (another level since)
	const i = m.levels.indexOf(name), secret = m.secrets.findIndex(s => s.level === name);
	const n = i >= 0 ? i + 1 : secret >= 0 ? m.levels.length + secret + 1 : 0;
	levelMusic = n ? `level${String(n).padStart(2, '0')}` : null;
}

// Online, the level loaded (the title state): the ship waits at its start,
// safe, till the room runs (goAt: net.onGo), counting down; then launches,
// once the mouse is held (a click).
let goAt = Infinity, sectorText = '', shownLeft = null;
function launch() {
	const left = Math.ceil((goAt - performance.now()) / 1000);
	if (left <= 0 && input.locked) { setState('playing'); hud.message(sectorText, 3); shownLeft = null; }
	else {
		// (the click's prompt below till the mouse is held: the countdown's time to take it)
		const text = (left > 99 ? 'WAITING FOR THE OTHERS TO LOAD' : left > 0 ? `STARTING IN ${left}` : 'CLICK TO LAUNCH')
			+ (left > 0 && !input.locked ? '<small>Click to capture the mouse</small>' : '');
		if (text !== shownLeft) hud.message(shownLeft = text);
	}
}

// ---------------------------------------------------------------- menus
// One overlay for every screen; each part of it shows on the states its
// data-on names. The foyer (intro: play offline, create an online game, or
// join one), the setup screen (offline: the mission and level, then PLAY),
// the ready screen (paused, or offline the ship destroyed: PLAY carries on),
// and online the waiting room (room: showRoom). ABORT goes back a screen
// (in a game, once confirmed); Enter is PLAY; Esc is PLAY on the ready
// screen, and back to the foyer from the setup screen (in the waiting room
// it's chat: see chat). Online, the game's
// host also has NEXT LEVEL on the ready screen (#admin).
const overlay = document.getElementById('overlay');
const confirmEl = document.getElementById('confirm'), errorEl = document.getElementById('error');
const playEl = overlay.querySelector('[data-do="play"]'), adminEl = document.getElementById('admin');
const MENUS = ['intro', 'setup', 'room', 'paused'];
let testing = false; // (game.start: no pointer lock)
let pausedAt = 0;
function setState(s) {
	// The editor's level being played: any screen but the one it starts on ends it.
	if (editor && (['setup', 'intro', 'complete'].includes(s) || s === 'paused' && game.state !== 'loading')) { editor.resume(); return; }
	game.state = s;
	if (s === 'paused') pausedAt = performance.now();
	if (s === 'setup') pick(settings.mission, settings.level).then(() => picked(levelEl.selectedIndex));
	if (!net && (s === 'intro' || s === 'setup')) setRoute(s === 'setup' ? '#offline' : '');
	if (s === 'room' && roomNow) showRoom(roomNow);
	else Object.assign(playEl, { textContent: 'PLAY', disabled: false });
	if (MENUS.includes(s) || s === 'loading' || s === 'complete') closeSheet();
	overlay.style.display = MENUS.includes(s) ? 'flex' : 'none';
	for (const el of overlay.querySelectorAll('[data-on]')) el.hidden = !el.dataset.on.split(' ').includes(s);
	confirmEl.hidden = true;
	if (s === 'paused') {
		adminEl.hidden = !(net && roomNow?.host === net.id);
		adminEl.querySelector('button').disabled = room.counting || !!room.ended; // (the level already ending)
	}
	document.body.classList.toggle('menu', MENUS.includes(s) || s === 'edit'); // (no HUD)
	document.body.classList.remove('letterbox'); // (placeCamera's)
	document.body.classList.toggle('launching', s === 'title'); // (the view dimmed, as the pause screen dims it)
}

// Where the page is, in its address (to copy, and come back to): nothing
// for the foyer, #offline for the setup screen, #offline&level=
// descent/level05 for a game on that level (kept up to date as the game goes
// on; opened, the game starts there, with the settings kept), #edit&level=
// undermine/level01 for that level in the editor, and
// #online&game=482915 for online game 482915 (opened, the page joins it;
// #online&new makes a new one: see join). One changed by hand (or Back,
// Forward) reloads the page, which goes there.
function setRoute(hash, replace = false) {
	if (location.hash !== hash) history[replace ? 'replaceState' : 'pushState'](null, '', location.pathname + location.search + hash);
}
addEventListener('hashchange', () => location.reload());

// The settings' checkboxes, and the mission and level picked (the setup
// screen's, and the waiting room's): every mission in list.txt, read when
// they first show, and each level by its title (data.js levelTitle).
// The player's name, top right on the foyer: the pencil turns it into a
// box to type a new one in (Enter or leaving it keeps it; Esc doesn't).
const nameEl = document.getElementById('name'), nameBox = document.getElementById('nameBox');
nameEl.textContent = settings.name;
nameBox.maxLength = NAME_MAX * 2; // (code units: an emoji is two; cleanName counts it one)
function editName(on) {
	nameEl.hidden = on;
	nameBox.hidden = !on;
	if (on) { nameBox.value = settings.name; nameBox.focus(); nameBox.select(); }
}
function nameDone(keep) {
	if (nameBox.hidden) return;
	if (keep) { settings.name = cleanName(nameBox.value) || settings.name; saveSettings(); }
	nameEl.textContent = settings.name;
	editName(false);
}
document.getElementById('nameEdit').onclick = () => nameBox.hidden ? editName(true) : nameDone(true);
nameBox.onkeydown = e => {
	if (e.code === 'Enter' || e.code === 'NumpadEnter') nameDone(true);
	if (e.code === 'Escape') nameDone(false);
};
nameBox.onblur = () => nameDone(true);

function saveSettings() {
	localStorage.setItem('undermine', JSON.stringify(settings));
	player.invertY = settings.invertY;
	if (!net) document.body.classList.toggle('debug', settings.debug); // (online, the game's: showRoom)
}
// Debug, the keys (H, N, L) and the console's timings and whereabouts:
// offline, with DEBUG checked; online, in a debug game (its host's pick).
const debugOn = () => net ? !!roomNow?.debugNow : settings.debug;
for (const box of overlay.querySelectorAll('[data-setting]')) {
	box.checked = settings[box.dataset.setting];
	box.onchange = () => { settings[box.dataset.setting] = box.checked; saveSettings(); };
}
saveSettings();
const missionEl = document.getElementById('mission'), levelEl = document.getElementById('level');
let missions = null;
const fillPicks = async () => missions ??= missionList().then(ids => Promise.all(ids.map(id => missionData(id).catch(err => { console.error(err); return null; }))))
	.then(list => { list = list.filter(Boolean); missionEl.replaceChildren(...list.map(m => new Option(m.name, m.id))); return list; });
// The picks showing mission `id` (or the first), and its level `at`: its
// place, or its name.
async function pick(id, at) {
	const list = await fillPicks();
	missionEl.value = id;
	if (missionEl.selectedIndex < 0) missionEl.selectedIndex = 0;
	const m = list[missionEl.selectedIndex];
	if (levelEl.dataset.mission !== m.id) {
		levelEl.dataset.mission = m.id;
		levelEl.replaceChildren(...m.levels.map((l, i) => new Option(`${i + 1}`)));
		m.levels.forEach((l, i) => levelTitle(l).then(t => { if (levelEl.dataset.mission === m.id) levelEl.options[i].text = `${i + 1}. ${t}`; }));
	}
	levelEl.selectedIndex = typeof at === 'string' ? m.levels.indexOf(at) : Math.min(at, m.levels.length - 1);
}
// One picked: kept (offline), or the host's pick for the game's next level.
async function picked(at) {
	const m = (await fillPicks())[missionEl.selectedIndex];
	await pick(m.id, at);
	if (net) net.send({ set: { level: m.levels[levelEl.selectedIndex] } });
	else { Object.assign(settings, { mission: m.id, level: levelEl.selectedIndex }); saveSettings(); }
}
missionEl.onchange = () => picked(0);
levelEl.onchange = () => picked(levelEl.selectedIndex);
// The difficulty (robots.js): offline the player's, kept; online a co-op game's (its host's pick).
const difficultyEl = document.getElementById('difficulty');
difficultyEl.replaceChildren(...DIFFICULTIES.map((name, i) => new Option(name, i)));
difficultyEl.value = settings.difficulty;
difficultyEl.onchange = () => {
	if (net) net.send({ set: { difficulty: Number(difficultyEl.value) } });
	else { settings.difficulty = Number(difficultyEl.value); saveSettings(); }
};

// Nothing of the last campaign carries over.
function freshCampaign() {
	session.levels.clear();
	session.checkpoint = null;
	session.inbox.length = 0;
	session.markers.clear();
	session.links.length = 0;
	if (pilot) Object.assign(pilot, { life: 0, retained: null, checkpoint: null, tow: null });
	room._campaignId = null; // (its variables and clock start over)
}
// A new run, with a fresh ship: from the level picked, or level `name`
// (descent/level05: its mission's then, from there on).
async function newRun(name) {
	mission = await missionData(name ? name.split('/')[0] : settings.mission).catch(() => null);
	const start = name ? mission?.levels.indexOf(name) ?? -1 : settings.level;
	if (start >= 0 && mission) { Object.assign(settings, { mission: mission.id, level: start }); saveSettings(); }
	// (A secret level's sector is the one whose secret exit leads there.)
	const secret = name && start < 0 ? mission?.secrets.findIndex(s => s.level === name) ?? -1 : -1;
	game.secret = secret + 1;
	game.depth = Math.max(1, secret >= 0 ? mission.secrets[secret].from : start + 1); // (its place in the mission)
	room.difficulty = settings.difficulty;
	player.alive = false; // (no carry-over)
	player.score = 0;
	freshCampaign();
	// A level its mission's list doesn't carry (a demo, a transport-only
	// level) is still playable by name.
	loadSector(name && start < 0 && !game.secret ? name : null);
}

// PLAY: from the setup screen, the level picked; on the ready screen, on
// with the game (after the ship was destroyed: another, or the next sector).
function play() {
	if (game.state === 'room') { // (the host's: START, NEXT LEVEL)
		// START: the game's picks kept for the next game this player creates (join),
		// but who may join and the password (always restricted, with a made-up one).
		if (roomNow?.forming) {
			const { rules, next: level, max, debug, difficulty, reactorSafe, timeLimit, killLimit } = roomNow;
			settings.hosted = { rules, level, max, debug, difficulty, reactorSafe, timeLimit, killLimit };
			saveSettings();
		}
		net.send({ start: true });
		return;
	}
	if (!['setup', 'paused', 'title'].includes(game.state)) return;
	sfx.unlock();
	if (game.state === 'setup') { errorEl.textContent = ''; setState('loading'); newRun(); }
	else if (!net && !player.alive && dead.said) {
		if (dead.lost) nextSector();
		// The checkpoint is in another level: the replacement ship appears there.
		else if (session.checkpoint && session.checkpoint.level !== room.name) { respawnAt(session.checkpoint); return; }
		else dead.back = true;
	}
	input.requestLock();
}

// ABORT, in a game: nothing of it is drawn, heard or kept; back to the
// setup screen (online: out of the room, to the foyer).
function quit() {
	if (net) { toFoyer(); return; }
	loading = true;
	sfx.stopAll();
	if (automap?.active) setAutomap(false);
	fadeEl.style.opacity = redEl.style.opacity = 0;
	hud.message('');
	setState('setup');
}

overlay.addEventListener('click', e => {
	sfx.unlock(); // audio can unlock on any click, loaded or not
	const act = e.target.closest('[data-do]')?.dataset.do;
	if (act === 'setup') setState('setup');
	else if (act === 'create') location.hash = '#online&new';
	else if (act === 'play') play();
	else if (act === 'edit') fillPicks().then(list => { location.hash = `#edit&level=${list[missionEl.selectedIndex].levels[levelEl.selectedIndex]}`; });
	else if (act === 'abort') abort();
	else if (act === 'yes') quit();
	else if (act === 'no') confirmEl.hidden = true;
	else if (act === 'kick') net.send({ kick: Number(e.target.dataset.ship) });
	else if (act === 'endLevel') { net.send({ endLevel: true }); play(); } // (back in, to see it go)
});
// ABORT: from the setup screen, back to the intro; in a game, asked first
// (then the setup screen).
function abort() {
	if (game.state === 'setup') setState('intro');
	else if (game.state === 'paused' || game.state === 'room') confirmEl.hidden = false;
}
addEventListener('keydown', e => {
	// The end (all sectors clear): offline Enter plays again; online Esc leaves (Enter is chat).
	if (game.state === 'complete' && e.code === (net ? 'Escape' : 'Enter')) { if (net) toFoyer(); else { setState('loading'); newRun(); } return; }
	// Pause: in a game, as Esc (the ready screen); there, again, as PLAY.
	if (e.code === 'Pause') {
		if ((game.state === 'paused' || game.state === 'title') && confirmEl.hidden) play();
		else if (input.locked) document.exitPointerLock();
		return;
	}
	if (!net && sheetOpen && e.code === 'Escape') { // (a campaign sheet: the prompt declined, the panel away)
		closeSheet(false);
		escClosed = true;
		return;
	}
	if (!MENUS.includes(game.state) || e.target.type === 'text') return;
	// (Not the Esc that paused: the browser may pass it on as it lets the mouse go.)
	if (e.code === 'Escape' && performance.now() - pausedAt > 300) {
		if (!confirmEl.hidden) confirmEl.hidden = true;
		else if (game.state === 'setup') setState('intro');
		else if (game.state === 'paused') play();
	}
	if (e.code !== 'Enter' || !confirmEl.hidden || game.state === 'room') return;
	e.preventDefault(); // (not a focused button's click too)
	play();
});

// Offline, F2 saves the game in the browser (one save, over the last) and F3
// puts it back, from any screen (savegame.js).
const SAVE_KEY = 'undermine-save';
addEventListener('keydown', e => {
	if (net || editor || !['F2', 'F3'].includes(e.code) || e.target.type === 'text') return;
	e.preventDefault(); // (F3 is the browser's find)
	if (e.repeat) return;
	if (e.code === 'F2') saveGame(); else restoreGame();
});
function saveGame() {
	if (loading || !['playing', 'paused'].includes(game.state) || !player.alive) return;
	const text = toJSON({
		mission: mission.id, depth: game.depth, secret: game.secret, difficulty: room.difficulty, level: room.name,
		room: saveRoom(room, pilot), seen: [...automap.seen],
		// The campaign session: the other levels as they were left, the
		// checkpoint, the inbox, the map's markers and known routes.
		session: { levels: [...session.levels].filter(([n]) => n !== room.name), checkpoint: session.checkpoint, inbox: session.inbox, markers: [...session.markers], links: session.links },
	});
	localStorage.setItem(SAVE_KEY, text);
	say('GAME SAVED');
	// To paste into another browser's console: it's saved there and put back.
	gzip(text).then(b64 => console.log(`game.paste('${b64}')`));
}
game.paste = async b64 => {
	if (net) return;
	localStorage.setItem(SAVE_KEY, await gunzip(b64));
	restoreGame();
};
async function gzip(text) {
	const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}
const gunzip = b64 => new Response(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
async function restoreGame() {
	const text = localStorage.getItem(SAVE_KEY);
	if (!text || game.state === 'loading') return;
	const save = fromJSON(text);
	setState('loading');
	mission = await missionData(save.mission).catch(() => null);
	Object.assign(game, { depth: save.depth, secret: save.secret });
	room.difficulty = save.difficulty;
	exitRun = mineRun = null;
	dead.active = false;
	// The campaign session back first: loadSector reads it.
	session.levels = new Map(save.session?.levels ?? save.session?.regions ?? []); // (regions, region: the names in saves until 2027-01-02)
	const cp = save.session?.checkpoint;
	session.checkpoint = cp ? { ...cp, level: cp.level ?? cp.region } : null;
	session.inbox = save.session?.inbox ?? [];
	session.markers = new Map(save.session?.markers ?? []);
	session.links = save.session?.links ?? [];
	travelName = save.level; // (a level off the mission order can be where it was saved)
	await loadSector();
	travelName = null;
	if (!room.level || room.name !== save.level) return; // (loadSector has said why)
	restoreRoom(room, pilot, save.room);
	automap.see(save.seen ?? []); // (the automap's segments seen: none in an older save)
	wasCounting = room.counting; // (the reactor's destruction isn't played again)
	lastCountdown = room.countdown;
	game.mineBlasts = 0;
	shipWas.copy(player.position);
	placeCamera();
	say('GAME RESTORED');
}

// Chat (online): Enter opens the box under the feed, in the waiting room too
// (not on the pause screen, where Enter is PLAY); Enter sends the line, Esc
// drops it. While it's open the keys type (input.js), the mouse still flies.
const chatEl = document.getElementById('chatBox'), feedEl = document.getElementById('feed');
const CHAT_ON = ['room', 'title', 'playing', 'dead', 'exiting', 'mineBlast', 'complete'];
function chat(on) {
	chatEl.hidden = !on;
	feedEl.classList.toggle('typing', on);
	if (on) chatEl.focus();
	else { chatEl.value = ''; chatEl.blur(); }
}
addEventListener('keydown', e => { // (before the other keys' handlers: Enter isn't PLAY or a button's click)
	if (e.code !== 'Enter' || net?.id === undefined || !chatEl.hidden || !CHAT_ON.includes(game.state) || ['text', 'select-one'].includes(e.target.type)) return;
	e.preventDefault();
	e.stopPropagation();
	chat(true);
}, true);
chatEl.onkeydown = e => {
	if (e.code === 'Enter' || e.code === 'NumpadEnter') { if (chatEl.value.trim()) net.send({ say: chatEl.value }); chat(false); }
	else if (e.code === 'Escape') chat(false);
	else return;
	e.preventDefault();
	e.stopPropagation();
};
renderer.domElement.addEventListener('mousedown', e => { if (!chatEl.hidden) e.preventDefault(); }); // (firing leaves the box focused)

// Online, while ` is held: the scoreboard (the game's players as the waiting room has them).
const scoresEl = document.querySelector('#scores tbody');
let scoresOf = null;
function scoreboard() {
	const on = !!net && !!roomNow && !MENUS.includes(game.state) && input.down('Backquote');
	document.body.classList.toggle('scores', on);
	if (!on) { scoresOf = null; return; }
	if (scoresOf === roomNow) return;
	scoresOf = roomNow;
	scoresEl.replaceChildren();
	for (const p of roomNow.players) {
		const tr = scoresEl.insertRow(), kd = (k, d) => p.stats ? `${p.stats[k]} / ${p.stats[d]}` : '';
		for (const text of [p.id === net.id ? `${p.name} (YOU)` : p.name, p.status, kd(0, 1), kd(2, 3)]) tr.insertCell().textContent = text;
	}
}

// Online: the other ship in the crosshair (in sight, within AIM_RANGE, and
// within AIM_CONE of the line or about its own size off it), its pilot's
// name just above the crosshair; the nearest, if more.
const aimEl = document.getElementById('aimName'), AIM_RANGE = 400, AIM_CONE = Math.tan(THREE.MathUtils.degToRad(2));
const _aim = new THREE.Vector3(), _toShip = new THREE.Vector3();
let aimShown = '';
function aimName() {
	let name = '', best = Infinity;
	if (net && roomNow && game.state === 'playing') {
		player.forward(_aim);
		for (const [id, mesh] of net.mirror.meshes) {
			if (!mesh.visible || mesh.userData.cloak > 0) continue; // (destroyed and gone, or cloaked)
			const along = _toShip.subVectors(mesh.position, camera.position).dot(_aim);
			if (along <= 0 || along > AIM_RANGE || along >= best) continue;
			if (_toShip.addScaledVector(_aim, -along).length() > Math.max(player.radius * 1.5, along * AIM_CONE) || !world.lineClear(camera.position, mesh.position)) continue;
			best = along;
			name = roomNow.players.find(p => p.id === id)?.name ?? '';
		}
	}
	if (name !== aimShown) aimEl.textContent = aimShown = name;
}
document.addEventListener('pointerlockchange', () => {
	if (document.pointerLockElement === renderer.domElement) {
		if (!loading && game.state === 'paused') setState('playing'); // (online, from the title state: launch)
	} else if ((game.state === 'playing' || game.state === 'dead') && !sheetOpen) setState('paused'); // (a sheet frees the mouse; the game runs on)
});
renderer.domElement.addEventListener('click', () => { if (!loading && !input.locked && game.state !== 'edit' && !sheetOpen) input.requestLock(); });

// The foyer: the games on the game server, listed every 2 s while it shows
// (a list-only connection), each by its host, mode, status, mission, level,
// ships and join policy (server/main.js JOIN). One picked: the page reloads
// into it (#online&game=482915; a restricted one asks for its password first).
// A note left by toFoyer shows once.
const RULE_NAMES = { coop: 'CO-OP', anarchy: 'ANARCHY' };
const gamesEl = document.querySelector('#games tbody'), noteEl = document.getElementById('note');
const named = new Map(); // missions and level titles, as they're read
const nameOf = (key, read) => { if (!named.has(key)) named.set(key, read()); return named.get(key); };
let lister = null, note = sessionStorage.getItem('undermine-note') ?? '';
sessionStorage.removeItem('undermine-note');
async function listGames() {
	if (game.state === 'intro') {
		lister ??= new Online(SERVER);
		try {
			const rows = await Promise.all((await lister.list()).map(async g => {
				const id = g.level.split('/')[0], m = await nameOf(id, () => missionData(id).catch(() => ({ name: id, levels: [] })));
				const tr = document.createElement('tr');
				for (const text of [g.host, RULE_NAMES[g.rules], g.forming ? 'FORMING' : g.over ? 'ENDING' : g.between ? 'BETWEEN LEVELS' : 'IN GAME',
					m.name, `${m.levels.indexOf(g.level) + 1}. ${await nameOf(g.level, () => levelTitle(g.level).catch(() => g.level))}`,
					`${g.ships} / ${g.max}`, g.policy.toUpperCase()]) tr.insertCell().textContent = text;
				Object.assign(tr.dataset, { game: g.id, policy: g.policy });
				if (g.over || g.ships >= g.max) tr.className = 'off';
				return tr;
			}));
			gamesEl.replaceChildren(...rows);
			noteEl.textContent = note || (rows.length ? '' : 'NO GAMES YET');
		} catch {
			gamesEl.replaceChildren();
			noteEl.textContent = note || "CAN'T REACH THE GAME SERVER";
		}
	}
	setTimeout(listGames, 2000);
}
gamesEl.onclick = e => {
	const tr = e.target.closest('tr');
	if (!tr || tr.classList.contains('off')) return;
	const password = tr.dataset.policy === 'restricted' ? prompt('PASSWORD') : '';
	if (password !== null) location.hash = `#online&game=${tr.dataset.game}${password ? `&password=${encodeURIComponent(password)}` : ''}`;
};
// To the foyer, out of online play (a reload), with `text` to show there.
function toFoyer(text = '') {
	if (text) sessionStorage.setItem('undermine-note', text);
	location.href = location.pathname + location.search;
}

// Online: into the game the address names (#online&game=482915), or a new one
// (#online&new: forming, with the picks of the last game this player
// started, or on the mission and level picked offline), as this player; then the address names the game. The game
// says which level to load (null: there are no more), and when it runs.
async function join() {
	const { rules, level, ...hosted } = settings.hosted ?? {}; // (the last game hosted's picks)
	const options = route.has('new')
		? { new: true, rules, level: level ?? (await missionData(settings.mission).catch(() => null))?.levels[settings.level] }
		: { game: Number(route.get('game')) };
	net.onRoom = showRoom;
	net.onGo = secs => { goAt = performance.now() + secs * 1000; };
	net.onSay = text => hud.say(text);
	net.onKilledBy = text => hud.killedBy(text);
	net.onLevel = (name, depth) => {
		if (name === null) { allClear(player.score); return; }
		document.getElementById('scoreName').textContent = net.rules === 'anarchy' ? 'KILLS' : 'SCORE';
		Object.assign(room, { rules: net.rules, difficulty: net.difficulty }); // (its countdown's length, its robots' shots)
		game.depth = depth;
		loadSector();
	};
	net.join({ ...options, password: route.get('password') ?? '', name: settings.name, guid: settings.guid })
		.then(() => { if (options.new && Object.keys(hosted).length) net.send({ set: hosted }); })
		.catch(err => toFoyer(`CAN'T JOIN: ${err.message.toUpperCase()}`));
}

// The waiting room: the game's players, each with what it's doing (server/
// rooms.js status) and its kills and deaths (the last level's, all the
// game's), and the next level's mode, mission and level, who may
// join (and the password) and how many, and whether it's a debug game, and
// the mode's own: co-op's difficulty, anarchy's rules (room.js); its
// host picks them (the others see them; the mode and how many only
// before the game starts; debug from the next level; only the host sees DEBUG, everyone DEBUG ROOM), may remove a player, and starts it (PLAY: START, or NEXT LEVEL
// once the room says it's ready). The countdown shows while ships are still
// in the mine. The page's address is the game's, with its password: copied,
// an invite.
const playersEl = document.querySelector('#players tbody'), mineEl = document.getElementById('mine');
const setEls = [...overlay.querySelectorAll('[data-set]')], maxEl = overlay.querySelector('[data-set="max"]');
const box = el => el.type === 'checkbox' ? 'checked' : 'value';
for (const el of setEls) el.onchange = () => net.send({ set: { [el.dataset.set]: el[box(el)] } });
let roomNow = null;
function showRoom(r) {
	roomNow = r;
	showFinal(r);
	document.body.classList.toggle('debug', r.debugNow); // (the HUD's DEBUG, and the debug keys' help: the level playing's)
	document.body.classList.toggle('debugNext', r.debug); // (DEBUG ROOM: the host's pick, from the next level)
	// The address: an invite (#online&game=482915&password=ABC123).
	setRoute(`#online&game=${net.game}${r.policy === 'restricted' ? `&password=${encodeURIComponent(r.password)}` : ''}`, true);
	if (game.state !== 'room') return;
	const hosting = r.host === net.id;
	playersEl.replaceChildren();
	for (const p of r.players) {
		const tr = playersEl.insertRow();
		const kd = (k, d) => p.stats ? `${p.stats[k]} / ${p.stats[d]}` : '';
		for (const text of [p.id === net.id ? `${p.name} (YOU)` : p.name, p.id === r.host ? 'HOST' : '', p.status, kd(0, 1), kd(2, 3)]) tr.insertCell().textContent = text;
		tr.cells[0].insertAdjacentHTML('afterbegin', `<i class="paint" style="background-image: url(assets/textures/ship${p.player + 1}-4.png)"></i>`); // (its ship's paint)
		if (hosting && p.id !== net.id) tr.insertCell().innerHTML = `<button data-do="kick" data-ship="${p.id}">KICK</button>`;
	}
	mineEl.textContent = r.countdown === null ? '' : `MINE DESTROYED IN ${r.countdown}`;
	if (maxEl.length !== RULES[r.rules].ships) maxEl.replaceChildren(...Array.from({ length: RULES[r.rules].ships }, (_, i) => new Option(i + 1)));
	for (const el of setEls) if (document.activeElement !== el) el[box(el)] = r[el.dataset.set];
	for (const el of [...setEls, missionEl, levelEl]) el.disabled = !hosting || !r.forming && ['rules', 'max'].includes(el.dataset.set);
	setEls.find(el => el.dataset.set === 'debug').parentElement.hidden = !hosting;
	setEls.find(el => el.dataset.set === 'password').parentElement.hidden = r.policy !== 'restricted';
	document.getElementById('anarchy').hidden = r.rules !== 'anarchy';
	difficultyEl.parentElement.hidden = r.rules !== 'coop';
	difficultyEl.disabled = !hosting;
	if (document.activeElement !== difficultyEl) difficultyEl.value = r.difficulty;
	if (![missionEl, levelEl].includes(document.activeElement)) pick(r.next.split('/')[0], r.next);
	Object.assign(playEl, { textContent: !hosting ? 'WAITING FOR THE HOST' : r.forming ? 'START' : 'NEXT LEVEL', disabled: !hosting || !r.ready });
}
if (net) { setState('room'); join(); }
else if (route.has('edit')) startEditor();
else if (route.get('level')) { setState('loading'); newRun(route.get('level')); }
else setState(route.has('offline') ? 'setup' : 'intro');
listGames();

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

// Nothing is run or drawn on a screen with no game to see (STILL: the foyer,
// the setup screen, the waiting room, the end): the view is cleared once.
const STILL = ['intro', 'setup', 'room', 'complete'];
let still = false;
function frame(now) {
	requestAnimationFrame(frame);
	timer.update(now); // (the frame's own time: steadier than the time now)
	music();
	if (STILL.includes(game.state)) {
		if (!still) renderer.clear();
		still = true;
		input.endTick(); // (no presses kept for later)
		input.endFrame();
		return;
	}
	still = false;
	let dt = THREE.MathUtils.clamp(timer.getDelta(), 0, 1 / 30);
	// A frame within a millisecond of a step counts as exactly one, so a 60 Hz
	// display runs one step every frame: robots and shots, drawn where their
	// last step left them, don't hitch as its frames drift across the steps.
	// (Online the steps keep to the clock, as the server's do.)
	if (!net && Math.abs(dt - TICK) < 0.001) dt = TICK;
	if (game.state === 'edit') { editFrame(dt); return; }
	if (net && !loading) net.receive(player, world, shipWas, ownFlight());

	// Tab: the automap, while flying. The game runs on beneath it (the ship
	// coasts), online and off: maps, messages and terminals leave the
	// campaign clock running; only the pause screen stops it.
	if (!loading && automap && input.hit('Tab') && !sheetOpen && (automap.active || (game.state === 'playing' && player.alive))) setAutomap(!automap.active);
	// The campaign sheets and the map marker (solo).
	if (!net && !loading && (game.state === 'playing' || game.state === 'dead')) {
		if (input.hit('KeyM') && !automap?.active && (!sheetOpen || sheetOpen === 'inbox')) toggleInbox();
		if (input.hit('KeyV') && !automap?.active && (!sheetOpen || sheetOpen === 'inventory') && game.state === 'playing') toggleInventory();
		if (input.hit('KeyX') && automap?.active) toggleMarker();
		// A closed terminal stays closed until the ship moves off it.
		if (terminalClosed && (!room.objects.list.includes(terminalClosed) || player.position.distanceTo(terminalClosed.position) > terminalClosed.radius + player.radius + 2)) terminalClosed = null;
	}
	const flying = !loading && game.state !== 'title' && !MENUS.includes(game.state) && !automap?.active && !sheetOpen; // (the controls work)
	const running = flying || (!!net && !loading)
		|| (!net && !loading && (automap?.active || !!sheetOpen) && (game.state === 'playing' || game.state === 'dead')); // (a map or sheet up: the world runs on)
	if (running) {
		if (flying) controls(dt);
		for (tickTime += dt; tickTime >= TICK && !loading; tickTime -= TICK) {
			shipWas.copy(player.position);
			time += TICK;
			const cmd = flying ? readCommand() : { ...IDLE, noclip, god: god && debugOn(), waiting: game.state === 'title' };
			// Online the step is the ship's flight and its guns, sent as
			// they're flown; the server's room does the rest. None on the ride
			// out or in the blast (the page moves the ship then; the room doesn't).
			if (net) {
				if (ownFlight()) { net.command(cmd, player.quaternion); player.update(TICK, cmd, world, sfx); net.fire(cmd, player, room.enemies); }
			} else {
				cmd.seq = ++seq;
				room.command(pilot, cmd);
				room.step();
			}
			watch(TICK);
		}
		net?.flush();
	}
	if (!flying) {
		if (!loading && automap?.active && game.state !== 'title' && game.state !== 'paused') automap.update(dt, input, player);
		input.endTick(); // (presses while the game waits don't count)
	}
	if (net && !loading) net.frame(dt, otherShip, time);
	if (!loading) placeCamera();
	if (!loading) { scoreboard(); aimName(); }
	if (running && !loading) view(dt);
	if (debugOn() && input.hit('KeyH')) hitboxes.visible = !hitboxes.visible;
	if (!loading) hitboxes.update({ enemies, pickups, projectiles });
	if (!loading) wallEffects?.updateSounds(player.position, running);
	setCritical(room.counting); // the countdown's monitor frames
	updateAnimatedTextures(time);
	// Nothing is drawn while a sector loads: the level is in the scene before
	// the ship has been moved to its start, so it would be seen from wherever
	// the camera was.
	if (loading) renderer.clear();
	else if (automap?.active) automap.render(renderer);
	else {
		lighting.update(effects.dynamicLights(), glowing, OBJECT_LIGHT_RANGE, camera);
		draw();
	}
	input.endFrame();
}

const say = text => hud.message(text, 1.5);

function setAutomap(on) {
	if (on) automap.open(player, pickups, net ? [] : markersOf(room.name)); else automap.close();
	document.body.classList.toggle('automap', on);
}

// X on the automap: a personal marker in the ship's segment, or the one
// there taken away.
function toggleMarker() {
	if (net || player.segment < 0) return;
	const marks = markersOf(room.name);
	const i = marks.findIndex(m => m.personal && m.segment === player.segment);
	if (i >= 0) marks.splice(i, 1);
	else marks.push({ personal: true, segment: player.segment, at: [...level.segments[player.segment].center] });
	automap.placeMarkers(marks);
}

// ---------------------------------------------------------------- sheets (solo)
// What fills the campaign sheets (openSheet and closeSheet: the session
// block above, where the page's state machine can reach them from the start).
const sheetDiv = (parent, cls, text = '') => { const div = document.createElement('div'); div.className = cls; div.textContent = text; parent.append(div); return div; };
// A message's optional picture, from the mission's folder.
const sheetGraphic = (parent, g) => {
	if (!g) return;
	const img = document.createElement('img');
	img.src = `assets/missions/${g.includes('/') ? g : `${room.campaign.id}/${g}`}`;
	parent.append(img);
};

function toggleInbox() {
	if (sheetOpen === 'inbox') return closeSheet();
	renderInbox();
	openSheet('inbox');
}
function renderInbox() {
	const list = document.getElementById('inboxList');
	list.replaceChildren();
	if (!session.inbox.length) { sheetDiv(list, 'empty', 'No messages.'); return; }
	for (const e of [...session.inbox].reverse()) {
		const m = room.campaign.messages[e.id] ?? { sender: 'UNKNOWN', text: e.id };
		const msg = sheetDiv(list, 'msg');
		const from = sheetDiv(msg, 'from', m.sender ?? 'UNKNOWN');
		const when = document.createElement('span');
		when.className = 'when';
		when.textContent = clock(e.at);
		from.append(when);
		sheetDiv(msg, 'body', m.text ?? '');
		sheetGraphic(msg, m.graphic);
		e.read = true;
	}
}

// A terminal bumped (the room's onTerminal): the eligible messages on its
// channels. Eligibility is rechecked when an option is picked — time and the
// world moved on while the menu was up — and a stale offer only refreshes.
function openTerminal(o) {
	if (game.state !== 'playing' || automap?.active) return;
	if (sheetOpen === 'terminal' && terminalAt === o) return;
	if (sheetOpen || terminalClosed === o) return;
	terminalAt = o;
	renderTerminal();
	openSheet('terminal');
}
const eligibleMessages = o => Object.entries(room.campaign.messages).filter(([, m]) =>
	!m.ship && (o.def.channels ?? []).includes(m.channel) && room.gameplay.eval(m.when, { player: player.id, ship: player }));
function renderTerminal() {
	const list = document.getElementById('terminalList');
	list.replaceChildren();
	const msgs = eligibleMessages(terminalAt);
	if (!msgs.length) { sheetDiv(list, 'empty', 'No messages.'); return; }
	for (const [id, m] of msgs) {
		const msg = sheetDiv(list, 'msg');
		sheetDiv(msg, 'from', m.sender ?? 'UNKNOWN');
		if (m.subject) sheetDiv(msg, 'subject', m.subject);
		sheetDiv(msg, 'body', m.text ?? '');
		sheetGraphic(msg, m.graphic);
		if (m.options?.length) {
			const row = sheetDiv(msg, 'options');
			m.options.forEach((opt, i) => {
				const b = document.createElement('button');
				b.textContent = opt.label ?? `OPTION ${i + 1}`;
				b.onclick = () => selectOption(id, i);
				row.append(b);
			});
		}
	}
}
function selectOption(id, i) {
	if (!terminalAt) return;
	const m = room.campaign.messages[id], opt = m?.options?.[i];
	if (!opt || !(terminalAt.def.channels ?? []).includes(m.channel) || !room.gameplay.eval(m.when, { player: player.id, ship: player })) say('NO LONGER AVAILABLE');
	else room.gameplay.run(opt.selected ?? [], { event: 'OptionSelected', level: room.name, message: id, option: opt.label, player: player.id, ship: player });
	renderTerminal(); // (either way, what's eligible may have changed)
}

function toggleInventory() {
	if (sheetOpen === 'inventory') return closeSheet();
	if (!player.alive) return;
	renderInventory();
	openSheet('inventory');
}
function renderInventory() {
	const list = document.getElementById('invList');
	list.replaceChildren();
	const items = [...player.inventory].filter(([, n]) => n > 0);
	if (!items.length) { sheetDiv(list, 'empty', 'Nothing aboard.'); return; }
	for (const [type, n] of items) {
		const row = sheetDiv(list, 'item');
		const name = room.campaign.inventory[type]?.name ?? type.toUpperCase();
		row.append(Object.assign(document.createElement('span'), { textContent: name }),
			Object.assign(document.createElement('span'), { className: 'n', textContent: String(n) }));
		row.onclick = () => { // one click, one item: the smallest pickup it can come out as
			const d = room.dropItem(player, type);
			say(d ? `DROPPED ${name}${d.quantity > 1 ? ` (${d.quantity})` : ''}` : `CAN'T DROP ${name}`);
			renderInventory();
		};
	}
}

// Entering a transport segment offers the ride once per entry; the offer
// names the destination, which the map remembers even if declined.
function checkTransport() {
	if (net || loading || game.state !== 'playing' || !player.alive || automap?.active) return;
	const seg = level.segments[player.segment], t = seg?.transport;
	if (!t) { transportPromptAt = -1; return; }
	if (player.segment === transportPromptAt || sheetOpen) return;
	transportPromptAt = player.segment;
	const name = t.to.includes('/') ? t.to : `${mission.id}/${t.to}`;
	transportTo = { name, segment: t.segment, side: t.side };
	if (!session.links.some(l => l.from === room.name && l.to === name)) session.links.push({ from: room.name, fromSegment: seg.key, to: name, segment: t.segment });
	const text = document.getElementById('transportText');
	text.textContent = `TRANSPORT TO ${name.split('/').pop().toUpperCase()}`;
	levelTitle(name).then(title => { if (transportTo?.name === name) text.textContent = `TRANSPORT TO ${title.toUpperCase()}`; }).catch(() => {});
	openSheet('transport');
}
document.getElementById('transportGo').onclick = () => { const t = transportTo; closeSheet(); if (t) travel(t.name, t.segment, t.side); };
document.getElementById('transportNo').onclick = () => closeSheet();

// The state this level is left in, kept for a return (savegame.js; the
// ship and the campaign-wide gameplay state travel with the player instead).
function snapshotLevel() {
	if (net || !room.level) return;
	session.levels.set(room.name, { room: saveRoom(room, pilot), seen: [...automap?.seen ?? []] });
}

// Level `name`, the ship arriving at segment `segKey`'s centre, facing out
// of side `side` of it (if not given, the way into the level: an opening,
// one with no door if there is one): a transport ride. What's towed stays
// behind; arrival sets the checkpoint.
async function travel(name, segKey, side) {
	if (pilot.tow) room._releaseTow(pilot);
	snapshotLevel();
	setState('loading');
	travelName = name;
	await loadSector();
	travelName = null;
	if (room.name !== name) return; // (loadSector said why)
	const i = level.segmentIndex.get(segKey);
	if (i !== undefined) {
		const { center, neighbors } = level.segments[i];
		const k = side ?? [0, 1, 2, 3, 4, 5].sort((a, b) => level.doorAt.has(i * 6 + a) - level.doorAt.has(i * 6 + b)).find(k => neighbors[k] >= 0);
		player.position.fromArray(center);
		if (k !== undefined) {
			// (up: the level's, or in a shaft, the ship's own)
			const back = new THREE.Vector3(...center).sub(new THREE.Vector3(...centroid(level.segments[i].sideCorners[k]))).normalize();
			const up = Math.abs(back.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
			faceAlong(player.quaternion, back, up);
		}
		player.segment = player.lastSeg = i;
		player.velocity.set(0, 0, 0);
		shipWas.copy(player.position);
		placeCamera();
	}
	pilot.checkpoint = { position: player.position.toArray(), quaternion: player.quaternion.toArray(), segment: player.segment };
	session.checkpoint = { level: room.name, ...pilot.checkpoint };
	transportPromptAt = player.segment; // (no prompt for standing on the arrival pad)
}

// Destroyed with the checkpoint in another level: the replacement ship
// appears there (the room gave it the respawn loadout at load).
async function respawnAt(cp) {
	snapshotLevel();
	setState('loading');
	dead.active = false;
	travelName = cp.level;
	await loadSector();
	travelName = null;
	if (room.name !== cp.level) return;
	player.position.fromArray(cp.position);
	player.quaternion.fromArray(cp.quaternion);
	player.segment = player.lastSeg = cp.segment;
	player.velocity.set(0, 0, 0);
	shipWas.copy(player.position);
	placeCamera();
	transportPromptAt = player.segment; // (a checkpoint can sit on a pad)
	if (wreck) wreck.visible = false;
}

// An authored EndGame committed (room.ending): everyone finishes together.
function endCampaign(e) {
	const def = room.campaign.endings[e.ending] ?? { title: String(e.ending).toUpperCase(), text: '' };
	if (automap?.active) setAutomap(false);
	document.exitPointerLock?.();
	setState('complete');
	fadeEl.style.opacity = 0;
	redEl.style.opacity = 0;
	const img = def.graphic ? `<img src="assets/missions/${def.graphic.includes('/') ? def.graphic : `${room.campaign.id}/${def.graphic}`}" style="display:block;max-height:40vh;margin:14px auto 0">` : '';
	hud.message(`${def.title ?? 'THE END'}<small>${def.text ?? ''}</small>${img}<small>Final score ${player.score} · Press ENTER to play again</small>`);
}

// Light given off by robots and powerups: this much power per unit of the
// data's lighting (as shots': BOLT_LIGHT in weapons.js), in these colours.
const OBJECT_LIGHT = 160, OBJECT_LIGHT_RANGE = 60, ROBOT_LIGHT_COLOR = 0xffeedd, POWERUP_LIGHT_COLOR = 0xffffff;
// An active matcen's light (matcens.js's MATCEN_LIGHT) is this colour.
const MATCEN_LIGHT_COLOR = 0xffffff;

// ---------------------------------------------------------------- the room, seen
// Each step, what the room did (online, as the server last had it), shown
// and played here: the reactor's destruction and the countdown; the ship
// destroyed, out through the exit, or lost with the mine.
function watch(dt) {
	if (game.state === 'title') launch();
	// An authored ending committed at tick end wins over everything else.
	if (!net && room.ended === 'ending' && room.ending && !['complete', 'loading'].includes(game.state)) { endCampaign(room.ending); return; }
	checkTransport();
	if (room.counting && !wasCounting) reactorDestroyed();
	tickCountdown(dt);
	if (room.mineBlown && (game.state === 'playing' || game.state === 'dead')) {
		// The mine is destroyed: the fade to black.
		game.state = 'mineBlast';
		mineRun = { t: MINE_GRACE }; // seconds since zero
		hud.message('MINE DESTROYED', 3);
	} else if (player.exited && game.state === 'playing') startExit();
	else if (!player.alive && game.state === 'playing') {
		game.state = 'dead';
		if (!dead.active) { Object.assign(dead, { active: true, at: time, said: false, back: false, lost: room.counting }); deathView(); } // (not again after a pause)
		hud.message(dead.said && net ? deadPrompt : 'SHIP DESTROYED');
	} else if (player.alive && game.state === 'dead') { // (a new ship)
		game.state = 'playing';
		if (wreck) wreck.visible = false;
		shipWas.copy(player.position);
		hud.message('');
	}
	// Online, lost: from LOST_FADE seconds, to black, then (at RESPAWN) the waiting room.
	if (net && dead.lost && game.state === 'dead') fadeEl.style.opacity = THREE.MathUtils.clamp((time - dead.at - LOST_FADE) / (RESPAWN - LOST_FADE), 0, 1);
	if (game.state === 'dead' && !dead.said && time - dead.at >= RESPAWN) {
		dead.said = true;
		if (net && dead.lost) toRoom();
		else if (net) hud.message(deadPrompt);
		else { setState('paused'); document.exitPointerLock?.(); } // offline: the ready screen
	}
	if (player.alive) dead.active = false;
	document.body.classList.toggle('dead', game.state === 'dead'); // (no crosshair in the death view)
	if (game.state === 'exiting' && exitRun) flyExit(dt);
	else if (game.state === 'mineBlast' && mineRun) tickMineBlast(dt); // the ship can't move or fire
}

// The ship destroyed: the camera watches it from outside, from where it was
// destroyed, the clearest way (behind it first; DEATH_VIEW_MARGIN short of a
// wall): from DEATH_VIEW_NEAR plus the ship's radius away, moving out to
// DEATH_VIEW plus its radius as it tumbles (SHIP_DYING), then holding there.
// Once the room lets it (RESPAWN), the pilot's click or key asks for another
// ship; destroyed in the countdown, it's out of the sector (lost): offline
// the click or key goes on to the next; online, from LOST_FADE seconds the
// view fades to black, then it's the waiting room.
const DEATH_VIEW = 20, DEATH_VIEW_NEAR = 10, DEATH_VIEW_MARGIN = 1, LOST_FADE = 3;
const VIEW_DIRS = [[0, 0, 1], [0, 1, 1], [1, 0, 1], [-1, 0, 1], [0, -1, 1], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
const TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI); // (the model's front is its +z)
const dead = { active: false, at: 0, said: false, back: false, lost: false, from: new THREE.Vector3(), dir: new THREE.Vector3(), far: 0 }, _dir = new THREE.Vector3();
// (Online: offline it's the ready screen's PLAY.)
const deadPrompt = 'SHIP DESTROYED<small>Click or press a key for another ship</small>';
// Online, out of the sector (out, lost, or the mine blown): the waiting room.
const toRoom = () => { document.exitPointerLock?.(); setState('room'); };
function deathView() {
	const p = player.position, want = DEATH_VIEW + player.radius;
	dead.from.copy(p);
	dead.far = -Infinity;
	for (const d of VIEW_DIRS) {
		_dir.fromArray(d).normalize().applyQuaternion(player.quaternion);
		const hit = world.raycast(p.x, p.y, p.z, _dir.x, _dir.y, _dir.z, want);
		const t = hit ? hit.t - DEATH_VIEW_MARGIN : want;
		if (t > dead.far) { dead.far = t; dead.dir.copy(_dir); }
		if (t >= want) break;
	}
	dead.far = Math.max(0, dead.far);
}

// Whether the page flies its ship (online, ahead of the server): not while
// the exit's autopilot has it, nor once the mine is gone.
const ownFlight = () => game.state !== 'exiting' && game.state !== 'mineBlast';

// ---------------------------------------------------------------- reactor
// The reactor's destruction (room.js starts the countdown), seen and heard.
function reactorDestroyed() {
	game.mineBlasts = 0;
	effects.flash(player.position, 0xffaa66, 3000, 1);
	sfx.play('bigExplode');
	sfx.playId(SOUND_SELF_DESTRUCT);
	hud.message(`${room.byHost ? 'THE HOST ENDED THE LEVEL' : 'REACTOR DESTROYED'}<small>Self-destruct in ${room.countdownTime} seconds · Get to the exit</small>`, 4);
}

// The countdown (room.js) shown and played. From RED_FROM seconds before zero
// the screen fades to red; from zero, explosions go off on screen
// (MINE_BLAST_*), and the ship has MINE_GRACE seconds more to make the exit.
// Then the mine is destroyed: the ship can't move, the screen fades to black
// (MINE_FADE from zero), held MINE_HOLD seconds, and the next sector loads
// with a fresh ship (only the score carried over).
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
let mineRun = null;
// The room's countdown as of the last step (watch: what's changed since).
let wasCounting = false, lastCountdown = 0;
// The ship shakes while the countdown runs: every SHAKE_EVERY seconds a
// random kick to its spin (rad/s about each axis, up to), SHAKE_SLIGHT
// until SHAKE_RAMP seconds are left, then growing evenly to SHAKE_HARD at
// zero, and held there through the grace.
const SHAKE_EVERY = 1 / 20, SHAKE_SLIGHT = 0.06, SHAKE_HARD = 0.5, SHAKE_RAMP = 10;
let shakeClock = 0;
// The mine's lights failing while the countdown runs: the level's light
// (world.js mapLight) fades to DIM_HIGH over DIM_FADE seconds, then sinks
// to DIM_LOW and back, once every DIM_PERIOD seconds.
const DIM_HIGH = 0.4, DIM_LOW = 0.05, DIM_FADE = 1, DIM_PERIOD = 2;
function dimLights() {
	const t = room.countdownTime - room.countdown;
	mapLight.value = t < DIM_FADE ? 1 + (DIM_HIGH - 1) * (t / DIM_FADE)
		: DIM_HIGH - (DIM_HIGH - DIM_LOW) * (1 - Math.cos(2 * Math.PI * (t - DIM_FADE) / DIM_PERIOD)) / 2;
}
// "Mine destroyed" (nuke01, 10 s long) starts this many seconds before zero.
const MINE_BLOWN_AT = 3;
function shakeShip(dt) {
	const t = Math.min(1, Math.max(0, (SHAKE_RAMP - room.countdown) / SHAKE_RAMP));
	const amp = SHAKE_SLIGHT + (SHAKE_HARD - SHAKE_SLIGHT) * t;
	for (shakeClock += dt; shakeClock >= SHAKE_EVERY; shakeClock -= SHAKE_EVERY) player.jolt(amp);
}

function tickCountdown(dt) {
	const before = lastCountdown, left = room.countdown; // (below zero: the grace seconds)
	wasCounting = room.counting;
	lastCountdown = left;
	if (!room.counting) return;
	dimLights();
	if (!player.alive || game.state !== 'playing') return;
	shakeShip(dt);
	if (left < RED_FROM) redEl.style.opacity = RED_MAX * Math.min(1, (RED_FROM - left) / RED_FROM);
	if (left < 0) fadeEl.style.opacity = Math.min(1, -left / MINE_FADE);
	const sirens = t => Math.floor((room.countdownTime - t) / SIREN_EVERY);
	if (room.countdownTime - left > SIREN_AFTER && sirens(left) !== sirens(before)) sfx.play('siren');
	if (before > SAY_TEN_AT && left <= SAY_TEN_AT) sfx.playId(SOUND_SELF_DESTRUCT_IN_10);
	if (before > MINE_BLOWN_AT && left <= MINE_BLOWN_AT) sfx.play('mineBlown');
	// Each number as the display shows it ("zero" as the grace second starts).
	const secs = Math.ceil(left);
	if (secs !== Math.ceil(before) && secs >= 0 && secs < 10) sfx.playId(SOUND_COUNTDOWN_0 + secs);
	mineBlasts(-left);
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
	quieten(run, run.t, MINE_FADE + MINE_HOLD);
	if (run.t < MINE_FADE + MINE_HOLD) return;
	// Black: on to the next sector, with a fresh ship (the room lost this
	// one); online, the waiting room.
	mineRun = null;
	(net ? toRoom : nextSector)();
}

// Offline. `secret`: out through the secret exit, so this sector's secret
// level is next (if it has one), and after it the sector after this one.
function nextSector(secret = false) {
	setState('loading');
	snapshotLevel(); // (a level left keeps its state: a transport may come back)
	// A campaign may say where this level's exit leads (null: the campaign is
	// done); without a word, the mission's order decides.
	const reg = room.campaign?.levels?.[room.name], to = secret ? reg?.secret : reg?.next;
	if (to !== undefined) {
		if (to === null) { allClear(player.score); return; }
		travelName = to.includes('/') ? to : `${mission.id}/${to}`;
		loadSector().then(() => { travelName = null; });
		return;
	}
	const s = secret && !game.secret ? mission?.secrets.findIndex(x => x.from === game.depth) ?? -1 : -1;
	game.secret = s + 1;
	if (game.secret) { loadSector(); return; }
	hasLevel(game.depth + 1).then(more => {
		if (!more) { allClear(player.score); return; }
		game.depth++;
		loadSector();
	});
}

function allClear(score) {
	setState('complete');
	fadeEl.style.opacity = 0; // out of the black
	redEl.style.opacity = 0;
	hud.message(net ? 'ALL SECTORS CLEAR<small>Press ESC to leave</small>' : `ALL SECTORS CLEAR<small>Final score ${score} · Press ENTER to play again</small>`);
	if (net) showFinal(roomNow);
}

// Online, the game over: everyone who played in it, gone or not, with their
// overall stats (server/main.js final), best first. The game stays open a
// while for chat (the server closes it).
const finalEl = document.querySelector('#final table');
function showFinal(r) {
	if (game.state !== 'complete' || !r?.final) return;
	const coop = r.rules === 'coop', rows = r.final.map(({ name, stats: [kills, deaths, score, robots, rescued] }) =>
		coop ? [name, score, robots, rescued, kills, deaths] : [name, kills, deaths]);
	document.body.classList.add('final');
	finalEl.tHead.rows[0].replaceChildren(...(coop ? ['PLAYER', 'SCORE', 'ROBOTS', 'HOSTAGES', 'KILLS', 'DEATHS'] : ['PLAYER', 'KILLS', 'DEATHS'])
		.map(text => Object.assign(document.createElement('th'), { textContent: text })));
	finalEl.tBodies[0].replaceChildren();
	for (const row of rows.sort((a, b) => b[1] - a[1])) {
		const tr = finalEl.tBodies[0].insertRow();
		for (const text of row) tr.insertCell().textContent = text;
	}
}

// ---------------------------------------------------------------- exit
// Flying through the exit door (its exit trigger) hands the ship to the
// autopilot, which flies a smooth curve through the corridor's openings to
// the mine's exit side, with explosions following it round the walls. A third
// of the segments along, the view goes outside: a camera flies ahead of the
// ship, looking back at it (exitCamera), and stops at the last segment's
// opening. The ship closes in on it, and the sector ends, the screen faded to
// black, as the ship gets there.
const EXIT_SPEED = 50;    // units/s, the ship and (after EYE_FAST) the camera
const EYE_AHEAD = 7;      // the camera starts this far ahead of the ship (units)
const EYE_FAST = 2, EYE_FAST_SPEED = 62.5; // and draws ahead for this many seconds, at this speed
const EYE_OFFSET = 0.25;  // it passes openings this much of their width right of centre
const EXIT_BLAST_BACK = 10; // the explosions go off once the ship is this far past them (units)
const EXIT_BLAST_SIZE = 8, EXIT_BLAST_OUT = 4; // their size, and how far off the wall they are
const EXIT_BLAST_REACH = 25; // where there's no wall this near (a side tunnel's opening), this far out instead
const EXIT_FADE = 0.75;   // seconds to fade to black
const EXIT_HOLD = 4;     // seconds held black before the next level loads
const EXIT_OFFSET = 0.15; // openings passed off-centre by up to this much of their size
const EXIT_LOOK = 20;     // the ship faces the curve this far ahead (units)
const EXIT_LEVEL = 3;     // seconds to roll level with the floor (about)
let exitRun = null;

// Segments from `from` to the one with the exit side, by fewest segments.
function exitPath(from) {
	const segs = level.segments, d = toExit(segs);
	if (from < 0 || d[from] < 0) return null;
	const path = [from];
	for (let s = from; d[s] > 0;) path.push(s = segs[s].neighbors[downhill(segs, d, s)]);
	return path;
}

const sideCenter = (seg, k) => new THREE.Vector3().fromArray(centroid(level.segments[seg].sideCorners[k]));

// The ship is out (room.js): the ride, while the room waits for the rest.
function startExit() {
	game.state = 'exiting';
	hud.message(`EXITING MINE${player.hostages ? `<small>${player.hostages} hostage${player.hostages > 1 ? 's' : ''} rescued · ${player.hostages * HOSTAGE_SCORE} points</small>` : ''}`, 3);
	// (The secret exit has no ride: the screen just fades. Online it's the exit.)
	if (player.secretExit) { exitRun = { fade: 0 }; return; }
	const path = exitPath(player.segment);
	if (!path) { (net ? toRoom : nextSector)(); return; }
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
	// How far along the ship enters the last segment (its opening is the last point but one).
	const lengths = curve.getLengths((points.length - 1) * 20), lastAt = lengths[(points.length - 2) * 20];
	// The explosions: how far along each is, two a segment (entering it and half-way),
	// from the second on (the first, by the exit door, is often very short).
	const blasts = [];
	for (let i = 1; i + 2 < points.length; i++) blasts.push(lengths[i * 20], (lengths[i * 20] + lengths[(i + 1) * 20]) / 2);
	exitRun = { curve, length: curve.getLength(), lastAt, blasts, blown: 0, s: 0, path, reached: -1, fade: -1, up: new THREE.Vector3(0, 1, 0).applyQuaternion(player.quaternion) };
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

// The camera outside: its curve from just ahead of the ship to the last
// segment's opening. None if it's there already.
function exitCamera(run) {
	const start = run.curve.getPointAt(Math.min(1, (run.s + EYE_AHEAD) / run.length));
	const points = [start], from = start.clone(), turn = new THREE.Quaternion();
	const fwd = player.forward(new THREE.Vector3()), right = new THREE.Vector3(1, 0, 0).applyQuaternion(player.quaternion);
	for (let i = Math.max(run.reached, run.path.indexOf(level.trackSegment(player.segment, start.x, start.y, start.z))); i + 1 < run.path.length; i++) {
		const seg = level.segments[run.path[i]], k = seg.neighbors.indexOf(run.path[i + 1]);
		const at = sideCenter(run.path[i], k), dir = at.clone().sub(from).normalize();
		right.applyQuaternion(turn.setFromUnitVectors(fwd, dir)); // (turning with the corridor, never rolling)
		fwd.copy(dir);
		from.copy(at);
		const across = seg.sideCorners[k].map(c => right.x * c[0] + right.y * c[1] + right.z * c[2]);
		points.push(at.addScaledVector(right, (Math.max(...across) - Math.min(...across)) * EYE_OFFSET));
	}
	if (points.length < 2) return;
	const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
	run.eye = { curve, length: curve.getLength(), s: 0, t: 0, position: start.clone(), was: start.clone() };
}

// Where the ride's explosion number `i` goes: on a wall of the corridor,
// each a quarter turn on from the last (top, left, bottom, right, as the ship
// flies), so they spiral along behind it.
function exitBlastAt(run, i) {
	const u = run.blasts[i] / run.length, at = run.curve.getPointAt(u), fwd = run.curve.getTangentAt(u);
	const out = run.up.clone().addScaledVector(fwd, -run.up.dot(fwd)).normalize().applyAxisAngle(fwd, -i * Math.PI / 2);
	const hit = world.raycast(at.x, at.y, at.z, out.x, out.y, out.z, EXIT_BLAST_REACH);
	return at.addScaledVector(out, Math.max(0, (hit ? hit.t : EXIT_BLAST_REACH) - EXIT_BLAST_OUT));
}

const _exitM = new THREE.Matrix4(), _exitQ = new THREE.Quaternion(), _exitUp = new THREE.Vector3(), _exitAt = new THREE.Vector3();
function flyExit(dt) {
	const run = exitRun;
	if (!run.curve) { player.velocity.set(0, 0, 0); return fadeExit(run, dt); }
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
	if (at > run.reached) run.reached = at;
	// The explosions, on the walls just behind the ship.
	for (; run.s - EXIT_BLAST_BACK >= run.blasts[run.blown]; run.blown++) {
		const blast = exitBlastAt(run, run.blown);
		effects.playClip(0, blast, EXIT_BLAST_SIZE);
		effects.flash(blast, 0xffaa66, 6000, 0.6);
		if (run.blown % 2 === 0) sfx.play('bigExplode'); // (once a segment: both is too much)
	}
	const eye = run.eye;
	if (eye) {
		eye.was.copy(eye.position);
		eye.s = Math.min(eye.length, eye.s + (eye.t < EYE_FAST ? EYE_FAST_SPEED : EXIT_SPEED) * dt);
		eye.t += dt;
		eye.curve.getPointAt(eye.s / eye.length, eye.position);
	} else if (run.fade < 0 && run.reached >= Math.floor(n / 3)) exitCamera(run);
	// Black as the ship gets to the last segment.
	if (run.fade < 0 && run.lastAt - run.s <= EXIT_FADE * EXIT_SPEED) run.fade = 0;
	if (run.fade >= 0) fadeExit(run, dt);
}

// The music fading out (once, on `run`) over the last MUSIC_FADE seconds to `end`.
function quieten(run, t, end) {
	if (run.quiet || t < end - MUSIC_FADE) return;
	run.quiet = true;
	sfx.fadeMusic(MUSIC_FADE);
}

// To black, then the next sector (online, the waiting room).
function fadeExit(run, dt) {
	run.fade += dt;
	fadeEl.style.opacity = Math.min(1, run.fade / EXIT_FADE);
	quieten(run, run.fade, EXIT_FADE + EXIT_HOLD);
	if (run.fade >= EXIT_FADE + EXIT_HOLD) { exitRun = null; net ? toRoom() : nextSector(player.secretExit); }
}

// The walk both of the next two make: out from segment `from` through
// openings that don't block sight (Doors.blocksSight, Rocks.blocksSight), into neighbour `n`
// (through side `k` of `s`) wherever enter(s, k, n) says to. enter keeps
// its own record of where it's been, and may enter a segment again.
function walkSegments(from, enter) {
	const queue = [from];
	for (let steps = 0; queue.length && steps < 20000; steps++) {
		const s = queue.shift();
		walkOnce(s, (n, k) => { if (enter(s, k, n)) queue.push(n); });
	}
}
function walkOnce(s, enter) {
	level.segments[s].neighbors.forEach((n, k) => {
		if (n >= 0 && !doors.blocksSight(s, k) && !room.rocks?.blocksSight(s, k)) enter(n, k);
	});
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
// any of the screen, and so may one the camera is passing through (its
// corners all within the near distance, or just behind: segments are
// tracked with a little slack).
function openingOnScreen(corners) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = 0, close = false;
	for (const c of corners) {
		_pv.set(c[0], c[1], c[2]).applyMatrix4(camera.matrixWorldInverse);
		if (_pv.z > -camera.near) { behind++; close ||= _pv.z < camera.near; continue; }
		_pv.applyMatrix4(camera.projectionMatrix);
		x0 = Math.min(x0, _pv.x); y0 = Math.min(y0, _pv.y); x1 = Math.max(x1, _pv.x); y1 = Math.max(y1, _pv.y);
	}
	if (behind === corners.length) return close ? [-1, -1, 1, 1] : null;
	if (behind) return [-1, -1, 1, 1];
	if (x0 > 1 || y0 > 1 || x1 < -1 || y1 < -1) return null;
	return [x0, y0, x1, y1];
}
// Robots are drawn only in (or next to: they reach across) segments the
// camera can see into. Most of a level's robots are behind walls, and each
// is many parts, each drawn on its own; only those drawn are lit and
// flashed (Enemies._animate). `vis`: visibleSegments(), or null to draw
// them all.
function cullRobots(vis) {
	for (const e of enemies.list) {
		if (!e.mesh) continue;
		const seg = e.segment;
		e.mesh.visible = !vis || seg < 0 || vis.has(seg) || level.segments[seg].neighbors.some(n => n >= 0 && vis.has(n));
		if (e.mesh.visible) enemies._animate(e, time);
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
	console.log(`segment ${level.segments[player.segment]?.key} at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}) rotation (${deg(r.x)}, ${deg(r.y)}, ${deg(r.z)})`);
}

// Debug: each segment's number, a sprite at its centre, and smaller, in red,
// segment/side by each of its walls and doors (built the first time no-clip
// is on in a level).
function segmentLabels() {
	const g = new THREE.Group();
	const label = (text, color, at, height) => {
		const c = document.createElement('canvas');
		c.width = 128; c.height = 64;
		const x = c.getContext('2d');
		x.font = 'bold 40px monospace'; x.textAlign = 'center'; x.textBaseline = 'middle';
		x.lineWidth = 6; x.strokeStyle = '#000'; x.strokeText(text, 64, 32);
		x.fillStyle = color; x.fillText(text, 64, 32);
		const map = new THREE.CanvasTexture(c);
		map.colorSpace = THREE.SRGBColorSpace;
		const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, fog: false }));
		sp.position.set(...at);
		sp.scale.set(height * 2, height, 1);
		g.add(sp);
	};
	for (const s of level.segments) label(s.key, '#ff0', s.center, 3);
	for (const w of [...level.walls, ...level.doors.flatMap(d => d.sides)]) {
		const n = faceNormal(w.corners); // (a little out from the wall)
		label(`${level.segments[w.segment].key}/${w.dir}`, '#f00', centroid(w.corners).map((x, i) => x + n[i] * 1.2), 1.6);
	}
	scene.add(g);
	return g;
}

// Each frame while the game runs: the ship's turning (its own, between
// steps), and the keys that aren't the ship's controls.
function controls(dt) {
	if (game.state !== 'exiting' && game.state !== 'mineBlast' && player.alive) player.turn(dt, input);
	if (debugOn() && input.hit('KeyN')) { noclip = !noclip; say(noclip ? 'NO-CLIP ON' : 'NO-CLIP OFF'); }
	if (debugOn() && input.hit('KeyI')) { god = !god; say(god ? 'INVULNERABLE ON' : 'INVULNERABLE OFF'); }
	if (noclip && level && !segLabels) segLabels = segmentLabels();
	if (segLabels) segLabels.visible = noclip;
	// Destroyed, online: any click or key (but Esc and Tab) asks for another
	// ship, once the room lets it (deathView).
	if (net && game.state === 'dead' && time - dead.at >= RESPAWN && (input.clicked || [...input.pressed].some(k => k !== 'Escape' && k !== 'Tab' && k !== 'Pause'))) dead.back = true;
}

// A step's controls, from the keys and mouse (what each does: Player.update,
// Arsenal.update, and for debugging the room: Room._fly). A press counts
// once, at the next step.
const WEAPON_KEYS = [...PRIMARIES, ...SECONDARIES].map(w => w.key);
const _thrust = new THREE.Vector3();
// A step with nothing pressed (online, while the controls don't work: the
// room runs on; waiting: on the title screen, where the ship is safe until
// it launches). seq: the commands offline, counted.
const IDLE = { thrust: [0, 0, 0], boost: false, fire: false, firePress: false, missile: false, missilePress: false, flare: 0, bomb: false, select: -1, noclip: false, loadout: false, god: false, waiting: false, rear: false };
let seq = 0;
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
		noclip, god: god && debugOn(), loadout: debugOn() && hit('KeyL'),
		rear: input.down('KeyR') && !automap?.active, // (the rear view: a tractor's trigger fires there)
		respawn: game.state === 'dead' && dead.back,
	};
	input.endTick();
	return cmd;
}

// Each frame while the game runs, from where things are: effects, lights,
// what's drawn, the HUD.
function view(dt) {
	sfx.listener = player.position;
	levelFog.update(camera.position);
	effects.update(dt, camera.position, room.world);
	trails.update(dt, effects.tracked, camera);
	// Light given off by robots (lighting) and powerups (light), from the data.
	glowing = [];
	// Only those in segments open to the ship's light anything: reached through
	// openings nothing blocks (closed doors and the like), whichever way the
	// ship faces, out to LIGHT_REACH.
	const open = openSegments(player.segment, LIGHT_REACH);
	const inView = seg => open.has(seg);
	for (const m of matcens.active()) glowing.push({ position: m.center, power: OBJECT_LIGHT * MATCEN_LIGHT, color: MATCEN_LIGHT_COLOR, visible: inView(m.segment), segment: m.segment });
	for (const e of enemies.list) if (!e.dead && e.def.lighting > 0) glowing.push({ position: e.position, power: OBJECT_LIGHT * e.def.lighting * (1 - e.cloak), color: ROBOT_LIGHT_COLOR, visible: inView(e.segment), segment: e.segment });
	for (const p of pickups.list) {
		if (!(p.light > 0)) continue;
		const at = p.object.position;
		p.segment ??= level.segmentAt(at.x, at.y, at.z);
		glowing.push({ position: at, power: OBJECT_LIGHT * p.light, color: POWERUP_LIGHT_COLOR, visible: inView(p.segment), segment: p.segment });
	}
	if (debugOn()) logWhere();
	// One portal walk a frame: what the camera sees goes on the map, and
	// only robots and door sides there are drawn.
	const vis = game.state === 'playing' || game.state === 'dead' || game.state === 'exiting' || game.state === 'mineBlast' ? visibleSegments() : null;
	if (vis) automap.see(vis);
	cullRobots(vis);
	doors.cull(vis);
	// Lights just out of sight still light the haze: around a corner, not behind a door.
	const lit = vis && new Set(vis);
	if (vis) for (const s of vis) walkOnce(s, n => lit.add(n));
	bloom.haze.update(dt, effects.dynamicLights(), lit, level, camera, levelFog.at);
	bloom.distort.update(dt, lit, camera, effects.shocks);

	headlight.intensity = player.alive && !exitRun?.eye ? HEADLIGHT.power : HEADLIGHT.dead; // dimmed in the views from outside: destroyed, or on the way out
	towIndicator(dt);
	hud.update(dt, game);
}

// The tractor beam's ring, in the rear view: dashed on what firing would
// take, solid green on what's in tow, with the zone it searches shimmering
// (towcone.js) till it has something; TOWING stays up in the forward view.
const towEl = document.getElementById('tow'), towingEl = document.getElementById('towing');
const _towP = new THREE.Vector3();
function towIndicator(dt) {
	const towing = !net && !!pilot?.tow && game.state === 'playing';
	towingEl.style.display = towing ? 'block' : 'none';
	const rear = document.body.classList.contains('rear');
	const beam = !net && rear && game.state === 'playing' && player.alive && !!player.caps?.tractor;
	towCone.update(dt, beam && !pilot.tow);
	const t = beam ? pilot.tow ?? room.towTarget(player) : null;
	if (!t) { towEl.style.display = 'none'; return; }
	_towP.copy(t.position).project(camera);
	if (_towP.z > 1) { towEl.style.display = 'none'; return; }
	towEl.style.display = 'block';
	towEl.style.left = (_towP.x + 1) / 2 * innerWidth + 'px';
	towEl.style.top = (1 - _towP.y) / 2 * innerHeight + 'px';
	towEl.classList.toggle('held', t === pilot.tow);
}

// The camera is the ship, drawn between its last two steps, turned as it is
// now (its turning is each frame: controls). Online, less what the server
// corrected lately (easing out: Online.receive).
// Destroyed, it's seen from outside instead (deathView): drawn there until
// it blows up. So it is on the way out (exitCamera), between black bars.
function placeCamera() {
	camera.position.lerpVectors(shipWas, player.position, tickTime / TICK);
	if (net) camera.position.add(net.correction);
	if (game.state === 'dead' && wreck) {
		wreck.position.copy(camera.position);
		wreck.quaternion.copy(player.quaternion).multiply(TURN);
		wreck.visible = time - dead.at < SHIP_DYING;
		const near = Math.min(DEATH_VIEW_NEAR + player.radius, dead.far), out = Math.min(1, (time - dead.at) / SHIP_DYING);
		camera.position.copy(dead.from).addScaledVector(dead.dir, near + (dead.far - near) * out);
		camera.lookAt(wreck.position);
		return;
	}
	const eye = game.state === 'exiting' && wreck ? exitRun?.eye : null;
	document.body.classList.toggle('letterbox', !!eye);
	if (eye) {
		wreck.position.copy(camera.position);
		wreck.quaternion.copy(player.quaternion).multiply(TURN);
		wreck.visible = true;
		camera.position.lerpVectors(eye.was, eye.position, tickTime / TICK);
		camera.up.copy(exitRun.up);
		camera.lookAt(wreck.position);
		camera.up.set(0, 1, 0);
		return;
	}
	// Holding R looks back (and hides the HUD: body.rear) while flying.
	const rear = game.state === 'playing' && player.alive && !automap?.active && input.down('KeyR');
	camera.quaternion.copy(player.quaternion);
	if (rear) camera.quaternion.multiply(TURN);
	document.body.classList.toggle('rear', rear);
}

frame();

// Handy for poking at things from the dev console.
Object.defineProperties(game, {
	level: { get: () => level }, world: { get: () => world }, doors: { get: () => doors },
	scene: { value: scene }, renderer: { value: renderer }, bloom: { value: bloom }, haze: { value: bloom.haze }, distort: { value: bloom.distort }, headlight: { value: Object.assign(HEADLIGHT, { light: headlight }) }, hitboxes: { value: hitboxes }, automap: { get: () => automap },
	setAutomap: { value: setAutomap }, sfx: { value: sfx }, wallEffects: { get: () => wallEffects }, pickups: { get: () => pickups }, matcens: { get: () => matcens }, lighting: { value: lighting },
	settings: { value: settings },
	start: { value: name => { testing = true; setState('loading'); newRun(name); } }, // offline, the level picked (settings) or `name`, with no pointer lock (automated tests)
	net: { value: net }, room: { value: room }, editor: { get: () => editor },
	noclip: { get: () => noclip, set: on => { noclip = !!on; } }, // (the ship's own noclip is each command's)
});
window.game = game;
