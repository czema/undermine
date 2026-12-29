// Pooled additive sprites (sparks), vclips played once (explosions) and the
// dynamic lights of explosions and shots. The lights are only data,
// { position, color, intensity, distance, decay } (dynamicLights()):
// dynlight.js lights the level with them, per pixel.
import * as THREE from 'three';
import { glows } from './bloom.js';

const POOL = 400;
const FLASH_RANGE = 70;
const BOLT_RANGE = 60;
// Flares light a wide area: linear falloff and a long reach, not a hot spot
// (weapons.js turns their power down to match: FLARE_LIGHT_SCALE).
const FLARE_RANGE = 180, FLARE_DECAY = 1;

// Sprite `s` (or a plane) sized to radius `r` for texture `tex`: the longer
// side of the image spans 2r.
export function spriteSize(s, tex, r) {
	const a = tex?.aspect || 1;
	s.scale.set(2 * r * Math.min(1, a), 2 * r / Math.max(1, a), 1);
}

export class Effects {
	constructor(scene, glowTexture) {
		this.scene = scene;
		this.particles = [];
		this.free = [];
		for (let i = 0; i < POOL; i++) {
			const mat = new THREE.SpriteMaterial({
				map: glowTexture, blending: THREE.AdditiveBlending,
				depthWrite: false, transparent: true, fog: true,
			});
			const s = new THREE.Sprite(mat);
			s.visible = false;
			scene.add(s);
			this.free.push({ sprite: s, vel: new THREE.Vector3(), life: 0, max: 1, s0: 1, s1: 1, drag: 0, color: new THREE.Color() });
		}
		// One-shot vclips (robot explosions): `clips` is a Map of vclip id ->
		// { frames: [texture], frameTime, light }, filled by the room (room.js loadClips).
		this.clips = new Map();
		this.playing = [];
		this.flashes = []; // lights that die away: { ...light, power, life, max }
		this.tracked = new Set(); // lights that follow something: { ...light, follow }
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

	spawn(pos, vel, color, life, s0, s1, drag = 0) {
		const p = this.free.pop() || this.particles.shift();
		if (!p) return;
		p.sprite.position.copy(pos);
		p.vel.copy(vel);
		p.color.set(color);
		p.sprite.material.color.copy(p.color);
		p.sprite.material.opacity = 1;
		p.sprite.scale.setScalar(s0);
		p.sprite.visible = true;
		p.life = p.max = life;
		p.s0 = s0; p.s1 = s1; p.drag = drag;
		this.particles.push(p);
	}

	// A light at `pos` that dies away over `life` seconds.
	flash(pos, color, power, life) {
		this.flashes.push({
			position: pos.clone(), color: new THREE.Color(color), intensity: power, distance: FLASH_RANGE, decay: 2,
			power, life, max: life,
		});
	}

	sparks(pos, normal, color, count = 8, speed = 40) {
		const v = new THREE.Vector3();
		for (let i = 0; i < count; i++) {
			v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
			if (normal && v.dot(normal) < 0) v.reflect(normal);
			v.multiplyScalar(speed * (0.3 + Math.random() * 0.7));
			this.spawn(pos, v, color, 0.25 + Math.random() * 0.25, 0.9, 0.1, 3);
		}
		this.spawn(pos, v.set(0, 0, 0), color, 0.12, 3, 5);
	}

	// Plays vclip `id` once at `pos`, with its sound and light; `size` is its
	// radius (spriteSize). `silent`: without
	// its sound. False if the clip isn't loaded.
	playClip(id, pos, size, silent = false) {
		const c = this.clips.get(id);
		if (!c) return false;
		const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: c.frames[0], transparent: true, depthWrite: false, fog: true }));
		if (c.light > 0) glows(s.material, 0.7);
		spriteSize(s, c.frames[0], size);
		s.position.copy(pos);
		this.scene.add(s);
		this.playing.push({ sprite: s, clip: c, t: 0 });
		// Its sound (gamedata.json vclips' sound), as the original's explosions.
		if (c.sound && !silent) this.sfx?.playFile(c.sound, pos);
		if (c.light > 0) this.flash(pos, 0xffbb77, 250 * c.light * Math.max(1, size / 8), c.frames.length * c.frameTime);
		return true;
	}

	update(dt) {
		for (let i = this.particles.length - 1; i >= 0; i--) {
			const p = this.particles[i];
			p.life -= dt;
			if (p.life <= 0) {
				p.sprite.visible = false;
				this.particles.splice(i, 1);
				this.free.push(p);
				continue;
			}
			const k = 1 - p.life / p.max;
			p.vel.multiplyScalar(Math.exp(-p.drag * dt));
			p.sprite.position.addScaledVector(p.vel, dt);
			p.sprite.scale.setScalar(p.s0 + (p.s1 - p.s0) * k);
			p.sprite.material.opacity = 1 - k * k;
		}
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
	}

	clear() {
		for (const p of this.particles) { p.sprite.visible = false; this.free.push(p); }
		this.particles.length = 0;
		for (const p of this.playing) { this.scene.remove(p.sprite); p.sprite.material.dispose(); }
		this.playing.length = 0;
		this.flashes.length = 0;
		this.tracked.clear();
	}
}
