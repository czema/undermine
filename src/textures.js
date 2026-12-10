// Textures, loaded from image files in assets/textures/.
import * as THREE from 'three';

// Images flagged "supertransparent" in gamedata.json have three alpha
// values: 255 opaque, 0 transparent (shows the texture underneath) and 1, a
// hole through the texture underneath too (see doorMaterial in doors.js).
// They skip mipmaps and smoothing, which would blend those values together.
function toTexture(img, holes = false) {
	const t = new THREE.Texture(img);
	t.colorSpace = THREE.SRGBColorSpace;
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	t.magFilter = THREE.NearestFilter; // crunchy, retro-looking texels
	if (holes) { t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; }
	else { t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4; }
	t.needsUpdate = true;
	return t;
}

// Soft round sprite used for glows, bolts and explosions: white, with the
// shape in its alpha channel. Drawn on a canvas, so it is ready at once.
export function loadGlowTexture() {
	const size = 64, c = document.createElement('canvas');
	c.width = c.height = size;
	const g = c.getContext('2d'), r = size / 2;
	const grad = g.createRadialGradient(r, r, 0, r, r, r);
	grad.addColorStop(0, 'rgba(255,255,255,1)');
	grad.addColorStop(0.25, 'rgba(255,255,255,0.8)');
	grad.addColorStop(0.6, 'rgba(255,255,255,0.25)');
	grad.addColorStop(1, 'rgba(255,255,255,0)');
	g.fillStyle = grad;
	g.fillRect(0, 0, size, size);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

// Game data (assets/gamedata.json): every table from the PIG, keyed by the
// ids RDL files use. File paths in it are relative to assets/.
export const ASSETS = 'assets/';
let gameDataPromise;
const holeFiles = new Set(); // image files with hole pixels (supertransparent)
export function gameData() {
	gameDataPromise ??= fetch(`${ASSETS}gamedata.json`)
		.then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
		.catch(err => { console.warn(`${ASSETS}gamedata.json:`, err.message); return {}; })
		.then(data => {
			for (const t of Object.values(data.textures ?? {}))
				if (t?.supertransparent) for (const f of [t.file, ...(t.frames || [])]) if (f) holeFiles.add(f);
			return data;
		});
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
// "_0" (rock014, arw01). Levels refer to textures by these names; a name
// with no entry falls back to assets/textures/<name>.png.
// Results (including misses) are cached, so each file is requested once.
export const ANIM_FPS = 8;
// Animated textures. `tex` is the one handed out (materials are made with
// it); each frame is its own texture (texs, critTexs), sent to the GPU once,
// and the materials showing the animation (users: { holder, key }: a
// material's map or a uniform's value) are switched between them. `tex`'s
// image follows along, for reading pixels (alphaAt), but it isn't sent again.
const animated = []; // { tex, frames, fps, crit, critFps, texs, critTexs, users, shown }
const animatedByTex = new Map();
function addAnimated(a) {
	const like = img => {
		const t = new THREE.Texture(img);
		for (const k of ['colorSpace', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'generateMipmaps', 'anisotropy', 'aspect']) t[k] = a.tex[k];
		t.needsUpdate = true;
		return t;
	};
	a.texs = a.frames.map(like);
	a.critTexs = a.crit ? a.crit.map(like) : null;
	a.users = [];
	a.shown = a.texs[0];
	animated.push(a);
	for (const t of [a.tex, ...a.texs, ...(a.critTexs || [])]) animatedByTex.set(t, a); // (a material may show any of them)
}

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

async function loadFrames(name, files) {
	const imgs = await Promise.all(files.map(f => loadImage(ASSETS + f).catch(() => {
		console.warn(`${name}: could not load ${ASSETS}${f}; skipping that frame`);
		return null;
	})));
	const frames = [];
	files.forEach((f, i) => {
		const img = imgs[i], first = frames[0];
		if (!img) return;
		if (first && (img.width !== first.width || img.height !== first.height)) {
			console.warn(`${name}: ${ASSETS}${f} is ${img.width}x${img.height}, but the first frame is ${first.width}x${first.height}; skipping that frame`);
			return;
		}
		frames.push(img);
	});
	return frames;
}

async function loadNamed(name) {
	const entry = (await textureTable()).byName.get(name);
	if (entry) {
		const frames = await loadFrames(name, entry.files);
		if (!frames.length) return null;
		const tex = toTexture(frames[0], entry.files.some(f => holeFiles.has(f)));
		// Its countdown frames, if they match its size.
		let crit = entry.crit && await loadFrames(name, entry.crit.files);
		if (crit && !(crit.length && crit[0].width === frames[0].width && crit[0].height === frames[0].height)) {
			if (crit.length) console.warn(`${name}: its countdown frames aren't its size; not used`);
			crit = null;
		}
		if (frames.length > 1 || crit) addAnimated({ tex, frames, fps: entry.fps > 0 ? entry.fps : ANIM_FPS, crit, critFps: entry.crit?.fps > 0 ? entry.crit.fps : ANIM_FPS });
		return tex;
	}
	const img = await loadImage(`${ASSETS}textures/${name}.png`).catch(() => null);
	return img ? toTexture(img) : null;
}

// An animation clip for sprites (vclips in gamedata.json): `frames` are paths
// relative to assets/, looping at `frameTime` seconds each. Returns the
// texture (animated with the level textures), or null if nothing loaded.
// Cached by frame list.
const clipCache = new Map();
export function loadSpriteClip(frames, frameTime) {
	const key = frames.join('|');
	if (!clipCache.has(key)) clipCache.set(key, (async () => {
		const imgs = await loadFrames(frames[0], frames);
		if (!imgs.length) return null;
		const tex = toTexture(imgs[0]);
		tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.aspect = imgs[0].width / imgs[0].height;
		if (imgs.length > 1) addAnimated({ tex, frames: imgs, fps: frameTime > 0 ? 1 / frameTime : ANIM_FPS });
		return tex;
	})());
	return clipCache.get(key);
}

// One animation frame as its own texture (door and wall frames, which are
// switched by the game rather than by time). Null if it can't be loaded.
const frameCache = new Map();
export function loadFrameTexture(file) {
	if (!frameCache.has(file)) frameCache.set(file, gameData()
		.then(() => loadImage(ASSETS + file))
		.then(img => toTexture(img, holeFiles.has(file)), err => { console.warn(err.message); return null; }));
	return frameCache.get(file);
}

// A vclip's frames as one texture each, for clips played once from their
// first frame (explosions). Null if no frame loads.
export async function loadClipFrames(frames) {
	const texs = (await Promise.all(frames.map(f => loadFrameTexture(f)))).filter(Boolean);
	for (const t of texs) t.aspect = t.image.width / t.image.height;
	return texs.length ? texs : null;
}

// While the mine counts down, textures with countdown frames show those.
let critical = false;
export function setCritical(on) { critical = !!on; }

// Call once per rendered frame with the time in seconds. A user showing
// something else now (a door's frame, a shot-out wall) is left alone.
export function updateAnimatedTextures(seconds) {
	for (const a of animated) {
		const [texs, fps] = critical && a.critTexs ? [a.critTexs, a.critFps] : [a.texs, a.fps];
		const t = texs[Math.floor(seconds * fps) % texs.length];
		if (t === a.shown) continue;
		for (const u of a.users) if (u.holder[u.key] === a.shown) u.holder[u.key] = t;
		a.shown = t;
		a.tex.image = t.image;
	}
}

// Materials showing an animated texture: `material` (its map, and the
// uniforms in userData.u) is animated from now on. Call for each material
// made with one of these textures (trackAnimatedIn does a whole scene).
// Returns the material.
export function trackAnimated(material) {
	const take = (holder, key) => {
		const a = animatedByTex.get(holder[key]);
		if (!a || a.users.some(u => u.holder === holder && u.key === key)) return;
		a.users.push({ holder, key });
		holder[key] = a.shown;
	};
	if (material.map) take(material, 'map');
	for (const u of Object.values(material.userData?.u || {})) if (u?.value) take(u, 'value');
	return material;
}
// The materials of everything in `root`, for a new level (those of the last
// one are let go).
export function trackAnimatedIn(root) {
	for (const a of animated) a.users.length = 0;
	const seen = new Set();
	root.traverse(o => { for (const m of [o.material].flat()) if (m && !seen.has(m)) { seen.add(m); trackAnimated(m); } });
}
// Every animation frame's texture (to send to the GPU ahead of time).
export function* animationFrames() {
	for (const a of animated) { yield* a.texs; if (a.critTexs) yield* a.critTexs; }
}

const namedCache = new Map();
export async function loadNamedTextures(names) {
	const unique = [...new Set(names)].filter(name => /^[A-Za-z0-9_-]+$/.test(name));
	for (const name of unique) {
		if (!namedCache.has(name)) namedCache.set(name, loadNamed(name));
	}
	const out = new Map();
	for (const name of unique) {
		const tex = await namedCache.get(name);
		if (tex) out.set(name, tex);
	}
	return out;
}

function loadImage(url) {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error(`could not load ${url}`));
		img.src = url;
	});
}

// Alpha (0-255) of a texture's current image at level UV (u, v), where v
// runs down the image; for hit tests against see-through texels (doors,
// monitors). Each image's pixels are read once. Opaque if they can't be read.
const pixelCache = new WeakMap();
export function alphaAt(tex, u, v) {
	const img = tex?.image;
	if (!img || !img.width) return 255;
	let px = pixelCache.get(img);
	if (px === undefined) {
		px = null;
		try {
			if (img.data) {
				if (img.data.length === img.width * img.height * 4) px = { w: img.width, h: img.height, data: img.data };
			} else {
				const c = document.createElement('canvas');
				c.width = img.width; c.height = img.height;
				const g = c.getContext('2d', { willReadFrequently: true });
				g.drawImage(img, 0, 0);
				px = { w: img.width, h: img.height, data: g.getImageData(0, 0, img.width, img.height).data };
			}
		} catch (err) { console.warn('could not read texture pixels:', err.message); }
		pixelCache.set(img, px);
	}
	if (!px) return 255;
	const x = Math.min(px.w - 1, Math.floor((u - Math.floor(u)) * px.w));
	const y = Math.min(px.h - 1, Math.floor((v - Math.floor(v)) * px.h));
	return px.data[(y * px.w + x) * 4 + 3];
}
