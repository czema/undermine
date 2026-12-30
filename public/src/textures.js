// Textures, loaded from image files in assets/textures/.
import * as THREE from 'three';
import { ASSETS, gameData, textureTable } from './data.js';

// Images flagged "supertransparent" in gamedata.json have three alpha
// values: 255 opaque, 0 transparent (shows the texture underneath) and 1, a
// hole through the texture underneath too (see levelMaterial in world.js).
// They skip mipmaps and smoothing, which would blend those values together.
function toTexture(img, holes = false) {
	const t = new THREE.Texture(img);
	t.colorSpace = THREE.SRGBColorSpace;
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	// Crunchy, retro-looking texels for the original art; smooth for HD
	// replacements (square and over 64: no original image is both).
	t.magFilter = img.width === img.height && img.width > 64 && !holes ? THREE.LinearFilter : THREE.NearestFilter;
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

// Image files with hole pixels (supertransparent in gamedata.json): a Set,
// once the data is in.
let holeFiles;
const holesIn = () => holeFiles ??= gameData().then(data => {
	const files = new Set();
	for (const t of Object.values(data.textures ?? {}))
		if (t?.supertransparent) for (const f of [t.file, ...(t.frames || [])]) if (f) files.add(f);
	return files;
});

const ANIM_FPS = 8; // (an animation whose data gives no rate)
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
		for (const k of ['flipY', 'colorSpace', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'generateMipmaps', 'anisotropy', 'aspect']) t[k] = a.tex[k];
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

// Level textures with a normal map, <name>_n.png beside them (green is up the
// image; alpha is how matte it is, 255 with none: at least 2, see bleed).
// levelMaterial (world.js) finds it in the texture's userData.
const NORMAL_MAPS = new Set(['rock001', 'ceil015']);
async function loadNormalMap(name) {
	const img = await loadImage(`${ASSETS}textures/${name}_n.png`).catch(err => { console.warn(err.message); return null; });
	return img && Object.assign(toTexture(img), { colorSpace: THREE.NoColorSpace, magFilter: THREE.LinearFilter }); // (directions, not colours)
}

async function loadNamed(name) {
	const entry = (await textureTable()).byName.get(name);
	if (entry) {
		const frames = await loadFrames(name, entry.files);
		if (!frames.length) return null;
		const holes = await holesIn();
		const tex = toTexture(frames[0], entry.files.some(f => holes.has(f)));
		if (NORMAL_MAPS.has(name)) tex.userData.normalMap = await loadNormalMap(name);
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

// A model's texture `tex` (its first frame) animated, if gamedata.json has an
// effect starting with its file (eye01_0.png: robots' eyes).
export async function animateModelTexture(tex, file) {
	const ef = Object.values((await gameData()).effects ?? {}).find(e => e.frames?.length > 1 && e.frames[0] === file);
	if (!ef || animatedByTex.has(tex)) return;
	const frames = await loadFrames(file, ef.frames);
	if (frames.length > 1) addAnimated({ tex, frames, fps: ef.frame_time > 0 ? 1 / ef.frame_time : ANIM_FPS });
}

// One animation frame as its own texture (door and wall frames, which are
// switched by the game rather than by time). Null if it can't be loaded.
const frameCache = new Map();
export function loadFrameTexture(file) {
	if (!frameCache.has(file)) frameCache.set(file, holesIn()
		.then(holes => loadImage(ASSETS + file).then(img => toTexture(img, holes.has(file))))
		.catch(err => { console.warn(err.message); return null; }));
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
	if (material.emissiveMap) take(material, 'emissiveMap');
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

// Level textures by name, from gamedata.json's textures table (data.js
// textureTable): a name with no entry falls back to
// assets/textures/<name>.png. Results (including misses) are cached, so each
// file is requested once.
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

let loadImage = url => new Promise((resolve, reject) => {
	const img = new Image();
	img.onload = () => resolve(bleed(img));
	img.onerror = () => reject(new Error(`could not load ${url}`));
	img.src = url;
});
// An image with see-through pixels comes back as ImageData with each of
// those pixels given its nearest solid neighbours' colour (its alpha kept).
// Their stored colour (white, in our PNGs) would otherwise blur into the
// solid pixels' edges in mipmaps, outlining grates and overlays far off.
function bleed(img) {
	const w = img.width, h = img.height, c = document.createElement('canvas');
	c.width = w; c.height = h;
	const g = c.getContext('2d', { willReadFrequently: true });
	g.drawImage(img, 0, 0);
	const id = g.getImageData(0, 0, w, h), d = id.data;
	let done = new Uint8Array(w * h), todo = 0;
	for (let i = 0; i < w * h; i++) if (d[i * 4 + 3] > 1) done[i] = 1; else todo++; // (1 is a hole code)
	if (!todo) return img;
	for (let changed = true; todo && changed;) {
		changed = false;
		const next = done.slice();
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const i = y * w + x;
			if (done[i]) continue;
			let r = 0, gg = 0, b = 0, n = 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const j = ((y + dy + h) % h) * w + (x + dx + w) % w; // (textures repeat)
				if (done[j]) { r += d[j * 4]; gg += d[j * 4 + 1]; b += d[j * 4 + 2]; n++; }
			}
			if (n) { d[i * 4] = r / n; d[i * 4 + 1] = gg / n; d[i * 4 + 2] = b / n; next[i] = 1; todo--; changed = true; }
		}
		done = next;
	}
	return id;
}
// Where there's no Image (a server): `load(url)` resolves to { width,
// height, data } (RGBA bytes), which alphaAt reads.
export function setImageLoader(load) { loadImage = load; }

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
