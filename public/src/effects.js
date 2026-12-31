// Explosions and sparks (particles.js), the vclips that stay sprites, played
// once, and the dynamic lights of explosions and shots. The lights are only
// data, { position, color, intensity, distance, decay } (dynamicLights()):
// dynlight.js lights the level with them, per pixel. And the shocks of the
// larger blasts, data too: distort.js bends the view by them.
import * as THREE from 'three';
import { glows } from './bloom.js';
import { BURSTS, Particles } from './particles.js';

const FLASH_RANGE = 70;
const BOLT_RANGE = 60;
// Flares light a wide area: linear falloff and a long reach, not a hot spot
// (weapons.js turns their power down to match: FLARE_LIGHT_SCALE).
const FLARE_RANGE = 180, FLARE_DECAY = 1;
// A lit explosion this big or bigger (its radius) sends out a shock: a shell
// that grows to SHOCK_REACH[0] + SHOCK_REACH[1] x its size, at SHOCK_SPEED units a second.
const SHOCK_SIZE = 6, SHOCK_REACH = [6, 2], SHOCK_SPEED = 70;

// Sprite `s` (or a plane) sized to radius `r` for texture `tex`: the longer
// side of the image spans 2r.
export function spriteSize(s, tex, r) {
	const a = tex?.aspect || 1;
	s.scale.set(2 * r * Math.min(1, a), 2 * r / Math.max(1, a), 1);
}

export class Effects {
	constructor(scene) {
		this.scene = scene;
		this.particles = new Particles(scene);
		// One-shot vclips (robot explosions): `clips` is a Map of vclip id ->
		// { frames: [texture], frameTime, light }, filled by the room (room.js loadClips).
		this.clips = new Map();
		this.playing = [];
		this.flashes = []; // lights that die away: { ...light, power, life, max }
		this.tracked = new Set(); // lights that follow something: { ...light, follow }
		this.shocks = []; // blasts' shells: { position, reach, power, age, life }
	}

	// Every dynamic light now on.
	*dynamicLights() {
		yield* this.flashes;
		yield* this.tracked;
	}

	// A light that follows `obj` (anything with a position) until untrack().
	// flare: a flare's wide, soft light.
	track(obj, color, power, flare = false) {
		const l = {
			follow: obj, position: obj.position.clone(), color: new THREE.Color(color), intensity: power,
			distance: flare ? FLARE_RANGE : BOLT_RANGE, decay: flare ? FLARE_DECAY : 2,
		};
		this.tracked.add(l);
		return l;
	}

	untrack(light) {
		if (light) this.tracked.delete(light);
	}

	// A light at `pos` that dies away over `life` seconds.
	flash(pos, color, power, life) {
		this.flashes.push({
			position: pos.clone(), color: new THREE.Color(color), intensity: power, distance: FLASH_RANGE, decay: 2,
			power, life, max: life,
		});
	}

	sparks(pos, normal, color, count = 8, speed = 40) {
		this.particles.sparks(pos, normal, color, count, speed / 5, 0.25, 0.5);
	}

	// Plays vclip `id` once at `pos`, with its sound and light; `size` is its
	// radius (spriteSize). `silent`: without
	// its sound. False if the clip isn't loaded.
	playClip(id, pos, size, silent = false) {
		const c = this.clips.get(id);
		if (!c) return false;
		const life = c.frames.length * c.frameTime;
		if (id in BURSTS) this.particles.burst(id, pos, size, life);
		else {
			const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: c.frames[0], transparent: true, depthWrite: false, fog: true }));
			if (c.light > 0) glows(s.material, 0.7);
			spriteSize(s, c.frames[0], size);
			s.position.copy(pos);
			this.scene.add(s);
			this.playing.push({ sprite: s, clip: c, t: 0 });
		}
		// Its sound (gamedata.json vclips' sound), as the original's explosions.
		if (c.sound && !silent) this.sfx?.playFile(c.sound, pos);
		if (c.light > 0) this.flash(pos, 0xffbb77, 250 * c.light * Math.max(1, size / 8), life);
		if (c.light > 0 && size >= SHOCK_SIZE) {
			const reach = SHOCK_REACH[0] + SHOCK_REACH[1] * size;
			this.shocks.push({ position: pos.clone(), reach, power: Math.min(1.5, size / 10), age: 0, life: reach / SHOCK_SPEED });
		}
		return true;
	}

	// eye: where the camera is. world: the level's collision.
	update(dt, eye, world) {
		this.particles.update(dt, eye, world);
		for (let i = this.playing.length - 1; i >= 0; i--) {
			const p = this.playing[i];
			p.t += dt;
			const f = Math.floor(p.t / p.clip.frameTime);
			if (f >= p.clip.frames.length) {
				this.scene.remove(p.sprite);
				p.sprite.material.dispose();
				this.playing.splice(i, 1);
			} else p.sprite.material.map = p.clip.frames[f];
		}
		for (const l of this.tracked) l.position.copy(l.follow.position);
		for (let i = this.flashes.length - 1; i >= 0; i--) {
			const l = this.flashes[i];
			l.life -= dt;
			if (l.life <= 0) { this.flashes.splice(i, 1); continue; }
			const k = l.life / l.max;
			l.intensity = l.power * k * k;
		}
		for (const s of this.shocks) s.age += dt;
		if (this.shocks.length) this.shocks = this.shocks.filter(s => s.age < s.life);
	}

	clear() {
		this.particles.clear();
		for (const p of this.playing) { this.scene.remove(p.sprite); p.sprite.material.dispose(); }
		this.playing.length = 0;
		this.flashes.length = 0;
		this.shocks.length = 0;
		this.tracked.clear();
	}
}
