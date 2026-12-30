// Game data and levels, read the same way in the browser and on a server:
// files under assets/, by fetch here; a server sets its own reader
// (setAssetReader). No DOM and no three.js, so it loads anywhere.
import { parseRdl, rdlToLevel } from './rdl.js';
import { importLevel } from './levelimport.js';
import { deform } from './noise.js';

export const ASSETS = 'assets/';

// reader(path, as): the file at `path` under assets/, as parsed JSON (as
// 'json'), a string (as 'text') or an ArrayBuffer (as 'bytes'); null if
// there's no such file.
let reader = async (path, as) => {
	const res = await fetch(ASSETS + path);
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`${ASSETS}${path}: HTTP ${res.status}`);
	return as === 'json' ? res.json() : as === 'text' ? res.text() : res.arrayBuffer();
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
// least that bright), damage, volatile (or flags bit 1), and noise, which
// deforms its walls ({ amplitude, frequency }: noise.js), and decal, a model
// drawn on walls instead of this texture as their overlay ({ file, scale }:
// decals.js).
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
		lighting: v.lighting ?? 0, damage: v.damage ?? 0, volatile: !!v.volatile || !!(v.flags & 1), noise: v.noise ?? null, decal: v.decal ?? null,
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

// Missions: assets/missions/list.txt names their folders, one a line.
export async function missionList() {
	const text = await reader('missions/list.txt', 'text');
	return (text ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

// Mission `id` (assets/missions/<id>/<id>.msn): { id, name: its title,
// levels: its levels' names, sector 1 first, secrets: [{ level, from }]: a
// secret level, and the sector whose secret exit leads there }. A level's
// name is its file's path under assets/missions without ".rdl"
// (descent/level01). The .msn has "key = value" lines; num_levels and
// num_secrets are followed by that many files (a secret's as "file,sector");
// ";" starts a comment.
export async function missionData(id) {
	const text = await reader(`missions/${id}/${id}.msn`, 'text');
	if (text === null) throw new Error(`no mission ${id}`);
	const lines = text.split(/\r?\n/).map(l => l.replace(/;.*/, '').trim());
	const levelOf = file => `${id}/${file.replace(/\.rdl$/i, '')}`;
	const m = { id, name: id, levels: [], secrets: [] };
	for (let i = 0; i < lines.length; i++) {
		const [, key, value] = /^(\w+)\s*=\s*(.*)$/.exec(lines[i]) ?? [];
		const files = () => { const f = lines.slice(i + 1, i + 1 + Number(value)); i += f.length; return f; };
		if (key === 'name') m.name = value;
		else if (key === 'num_levels') m.levels = files().map(levelOf);
		else if (key === 'num_secrets') m.secrets = files().map(f => ({ level: levelOf(f.split(',')[0]), from: Number(f.split(',')[1]) }));
	}
	return m;
}

// Level `name`'s title (the level name its file's game info ends with), or
// its name if it has none. In the browser only: it reads just those bytes of
// the file (HTTP ranges: the header's game info offset, then the game info).
export async function levelTitle(name) {
	const bytes = async (from, n) => {
		const res = await fetch(`${ASSETS}missions/${name}.rdl`, { headers: { Range: `bytes=${from}-${from + n - 1}` } });
		if (!res.ok) throw new Error(`${ASSETS}missions/${name}.rdl: HTTP ${res.status}`);
		const b = new Uint8Array(await res.arrayBuffer());
		return res.status === 206 ? b : b.slice(from, from + n); // (a server that sends the whole file)
	};
	const info = new DataView((await bytes(12, 4)).buffer).getInt32(0, true);
	const game = await bytes(info, 192), dv = new DataView(game.buffer), at = dv.getInt32(4, true);
	if (dv.getUint16(2, true) < 14 || at >= game.length) return name;
	const end = game.indexOf(0, at);
	return new TextDecoder('latin1').decode(game.subarray(at, end < 0 ? game.length : end)).trim() || name;
}

// Level `name`'s sector: its place in its mission (1: the first, or not in one).
export async function sectorOf(name) {
	const m = await missionData(name.split('/')[0]).catch(() => null);
	return Math.max(1, (m?.levels.indexOf(name) ?? -1) + 1);
}

// The level after `name` in its mission, or null: the last, or not in one.
export async function nextLevel(name) {
	const m = await missionData(name.split('/')[0]).catch(() => null);
	const i = m ? m.levels.indexOf(name) : -1;
	return i < 0 ? null : m.levels[i + 1] ?? null;
}

// Level `name`'s data (assets/missions/<name>.rdl, as rdl.js's rdlToLevel
// gives it), or null if there's no such file. Read once; a read that fails
// is tried again next time.
const levels = new Map();
export function levelData(name) {
	if (!levels.has(name)) {
		levels.set(name, (async () => {
			const bytes = await reader(`missions/${name}.rdl`, 'bytes');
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
// damage (lava), volatile, destroy (an overlay that can be shot out), and
// decal (walls only; the overlay that marks it isn't drawn);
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
	for (const w of level.walls) if ((w.decal = byName.get(w.overlay)?.decal ?? null)) w.overlay = null;
	// (A side's own noise, from the level, goes before its texture's: null for none.)
	for (const w of level.walls) if (w.noise === undefined) w.noise = byName.get(w.texture)?.noise ?? null;
	deform(level);
	for (const d of level.doors) d.sound = d.sides.map(s => s.sound).find(Boolean) || null;
	return level;
}
