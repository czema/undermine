// Wall effects from gamedata.json's effects table, beyond their animation
// (textures.js plays that):
//   - overlays that can be shot out (monitors): a shot hitting the wall sets
//     off the effect's explosion (destroyed_vclip, of destroyed_size) and
//     leaves the destroyed texture. As the original, only overlays, and any
//     shot does it.
//   - effect sounds (fans): each wall (or door-drawn side) showing an effect
//     with a sound has it looping there, fading out with distance.
import { loadNamedTextures, trackAnimated } from './textures.js';
import { faceNormal, centroid } from './levelutil.js';

const LOOP_VOLUME = 0.35; // effect sounds at their wall (the original's: half volume)
const LOOP_RANGE = 120;   // ...fading to nothing this far away
const BLAST_OUT = 3;      // a shot-out overlay's explosion is this far out from its wall

export class WallEffects {
	// `level.walls` carry destroy (the texture table's entry) and mesh (the
	// wall's own, world.js), and sound (a file) where they have them.
	static async create(level, world, effects, sfx) {
		const fx = new WallEffects(level, world, effects, sfx);
		await fx._load();
		return fx;
	}

	constructor(level, world, effects, sfx) {
		this.level = level; this.world = world; this.effects = effects; this.sfx = sfx;
		this.loops = [
			...level.walls.filter(w => w.sound).map(w => ({ file: w.sound, at: centroid(w.corners), handle: null })),
			// Sides doors.js draws (a fan on a closed wall): data.js sets their sound.
			...level.doors.filter(d => d.sound).map(d => ({ file: d.sound, at: d.center, handle: null })),
		];
	}

	async _load() {
		const walls = this.level.walls.filter(w => w.destroy && w.mesh);
		this.destroyed = await loadNamedTextures([...new Set(walls.map(w => w.destroy.texture).filter(Boolean))]);
	}

	// A shot hit collision triangle `tri` at `at`; true if it shot something out.
	shot(tri, at) {
		const w = this.world.wallOfTri?.(tri);
		if (!w?.destroy || w.destroyed) return false;
		const d = w.destroy;
		// The explosion, a little out from the wall so it isn't half inside it.
		if (d.vclip !== null) {
			const n = faceNormal(w.corners);
			this.effects.playClip(d.vclip, at.clone().set(at.x + n[0] * BLAST_OUT, at.y + n[1] * BLAST_OUT, at.z + n[2] * BLAST_OUT), d.size);
		}
		this.destroy(w);
		return true;
	}

	// Wall `w` (one of level.walls with destroy) shot out, and drawn so (if
	// it's drawn: the page's walls have meshes, world.js).
	destroy(w) {
		w.destroyed = true;
		if (!w.mesh) return;
		const m = w.mesh.material, u = m.userData.u, tex = this.destroyed.get(w.destroy.texture);
		if (tex) { u.ovlMap.value = tex; u.ovlGlow.value = 0; trackAnimated(m); }
		else u.hasOvl.value = false;
	}

	// Effect sounds: each loop at the volume for the listener's distance;
	// started when in range, stopped when out of it. `on` false: all silent
	// (the game is paused).
	updateSounds(listener, on = true) {
		for (const l of this.loops) {
			const d = listener ? Math.hypot(l.at[0] - listener.x, l.at[1] - listener.y, l.at[2] - listener.z) : Infinity;
			const v = on ? LOOP_VOLUME * Math.max(0, 1 - d / LOOP_RANGE) : 0;
			if (v > 0 && !l.handle) l.handle = this.sfx.loop(l.file);
			else if (d > LOOP_RANGE * 1.2 && l.handle) { l.handle.stop(); l.handle = null; }
			if (l.handle) l.handle.gain.gain.value = v;
		}
	}

	dispose() {
		for (const l of this.loops) l.handle?.stop();
		this.loops = [];
	}
}
