// Game data and levels, read the same way in the browser and on a server:
// files under assets/, by fetch here; a server sets its own reader
// (setAssetReader). No DOM and no three.js, so it loads anywhere.
import { parseRdl, rdlToLevel } from './rdl.js';
import { importLevel } from './levelimport.js';

export const ASSETS = 'assets/';

// reader(path, as): the file at `path` under assets/, as parsed JSON (as
// 'json') or an ArrayBuffer (as 'bytes'); null if there's no such file.
let reader = async (path, as) => {
	const res = await fetch(ASSETS + path);
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`${ASSETS}${path}: HTTP ${res.status}`);
	return as === 'json' ? res.json() : res.arrayBuffer();
};
export function setAssetReader(read) { reader = read; }
export const readAsset = (path, as) => reader(path, as);

// Game data (assets/gamedata.json): every table from the PIG, keyed by the
// ids RDL files use. File paths in it are relative to assets/.
let gameDataPromise;
export function gameData() {
	gameDataPromise ??= reader('gamedata.json', 'json')
		.then(data => data ?? Promise.reject(new Error('not found')))
		.catch(err => { console.warn(`${ASSETS}gamedata.json:`, err.message); return {}; });
	return gameDataPromise;
}

// Level textures come from gamedata.json's textures table, keyed by id:
//   "13":  { "file": "textures/rock014.png", "lighting": 0, "damage": 0 }
//   "327": { "file": "textures/arw01_0.png", ..., "effect": 0 }   animated
// An animated texture plays its effect (gamedata.json effects[effect]):
// the effect's frames, looping, frame_time seconds each (the texture's own
// frames and frame_time if the effect has none). From the effect, too:
//   crit_effect   frames shown instead while the mine counts down
//   destroyed_*   shooting it out (see walleffects.js)
//   sound         a sound looping where it is on a wall (walleffects.js)
// From the texture: lighting (the light it gives off; world.js draws it at
// least that bright), damage, and volatile (or flags bit 1).
// Each entry also gets a name: its file without folder, ".png" or a trailing
// "_0" (rock014, arw01). Levels refer to textures by these names.
const has = x => x !== undefined && x !== null;

function entryFiles(v, data) {
	if (!v || typeof v !== 'object') return null;
	const effects = data.effects ?? {};
	const ef = has(v.effect) ? effects[v.effect] : null;
	const anim = ef?.frames?.length ? ef : v;
	const files = Array.isArray(anim.frames) && anim.frames.length ? anim.frames : v.file ? [v.file] : [];
	const crit = ef && has(ef.crit_effect) ? effects[ef.crit_effect] : null;
	return {
		files, fps: anim.frame_time > 0 ? 1 / anim.frame_time : 0,
		lighting: v.lighting ?? 0, damage: v.damage ?? 0, volatile: !!v.volatile || !!(v.flags & 1),
		crit: crit?.frames?.length ? { files: crit.frames, fps: crit.frame_time > 0 ? 1 / crit.frame_time : 0 } : null,
		sound: ef?.sound || null,
		// Shot out: the explosion (a vclip, this big), then the destroyed
		// texture (`texture`: its name, filled in by textureTable).
		destroy: ef && has(ef.destroyed_texture) ? {
			textureId: ef.destroyed_texture, texture: null, vclip: has(ef.destroyed_vclip) ? ef.destroyed_vclip : null, size: ef.destroyed_size || 0,
		} : null,
	};
}

const nameOf = file => file.replace(/^.*\//, '').replace(/\.[^.]*$/, '').replace(/_0$/, '');

let table;
// { byId: Map(id -> name), byName: Map(name -> { files, fps, lighting, damage, volatile }) }
export function textureTable() {
	table ??= gameData().then(data => {
		const byId = new Map(), byName = new Map();
		for (const [id, v] of Object.entries(data.textures ?? {})) {
			const e = entryFiles(v, data);
			if (!e || !e.files.length) { console.warn(`gamedata.json: texture ${id} has no file`); continue; }
			const name = nameOf(e.files[0]);
			byId.set(Number(id), name);
			if (!byName.has(name) || e.files.length > byName.get(name).files.length) byName.set(name, e);
		}
		for (const e of byName.values()) if (e.destroy) e.destroy.texture = byId.get(e.destroy.textureId) ?? null;
		return { byId, byName };
	});
	return table;
}

// Level `name`'s data (assets/levels/<name>.rdl, as rdl.js's rdlToLevel
// gives it), or null if there's no such file. Read once; a read that fails
// is tried again next time.
const levels = new Map();
export function levelData(name) {
	if (!levels.has(name)) {
		levels.set(name, (async () => {
			const bytes = await reader(`levels/${name}.rdl`, 'bytes');
			if (!bytes) return null;
			const { byId } = await textureTable();
			return rdlToLevel(parseRdl(bytes), name, id => byId.get(id) ?? `#${id}`);
		})());
		levels.get(name).catch(() => levels.delete(name));
	}
	return levels.get(name);
}

// A playable level from `data` (levelData): imported (levelimport.js), its
// walls and door sides given their textures' data: glow and overlayGlow
// (the light the texture and overlay give off), sound (effect sounds),
// damage (lava), volatile, and destroy (an overlay that can be shot out);
// each door, the first of its sides' sounds.
export async function playableLevel(data) {
	const level = importLevel(data);
	const { byName } = await textureTable();
	for (const w of [...level.walls, ...level.doors.flatMap(d => d.sides)]) {
		const t = (w.texture && byName.get(w.texture)) || null, o = (w.overlay && byName.get(w.overlay)) || null;
		w.glow = t?.lighting || 0;
		w.overlayGlow = o?.lighting || 0;
		w.sound = o?.sound || t?.sound || null;
		w.damage = Math.max(t?.damage || 0, o?.damage || 0);
		w.volatile = !!(t?.volatile || o?.volatile);
		if (o?.destroy) w.destroy = o.destroy;
	}
	for (const d of level.doors) d.sound = d.sides.map(s => s.sound).find(Boolean) || null;
	return level;
}
