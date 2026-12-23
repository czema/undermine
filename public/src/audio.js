// Sound effects: sound files from gamedata.json, nothing generated.

// The game's own sounds (play(name)), by the original's sound numbers:
// files from gamedata.json's sounds table (Sfx.sounds). A name not here, or
// with no file, is silent.
export const SOUND_IDS = {
	hurt: 71,        // the ship is hit
	scrape: 70,      // the ship hits a wall
	refuel: 62,      // an energy center filling the ship up
	pickup: 80,      // a powerup with no hit_sound of its own
	empty: 156,      // a bad selection: no ammo, no such weapon
	doorHit: 27,     // a locked door shot or bumped (doorhit.wav)
	switch: 153,     // a primary weapon selected
	switch2: 154,    // a secondary weapon selected
	hit: 20,         // a robot hit
	explode: 11,     // an explosion
	wallExplode: 31, // a blastable wall blown
	bigExplode: 31,  // the reactor, the ship, the mine going up
	mineBlown: 33,   // the mine's end
	lava: 151,       // touching lava
	siren: 32,       // the self-destruct siren
	homing: 122,     // a homing missile after the ship (faster as it nears; weapons.js)
};
export const SOUND_COUNTDOWN_0 = 100; // the countdown's last seconds, 100 + seconds left (0-9)
const MAX_COPIES = 2; // of one sound file playing at once (playFile)
const MUSIC_VOLUME = 0.3; // (the sounds' master is 0.5)

export class Sfx {
	constructor() {
		this.ctx = null;
		this.listener = null; // {x,y,z}, set by the game
		this.sounds = null;   // gamedata.json's sounds table (number -> file), set by the game
	}

	// Must be called from a user gesture.
	unlock() {
		this.ctx ??= new AudioContext();
		if (!this.master) {
			this.master = this.ctx.createGain();
			this.master.gain.value = 0.5;
			this.master.connect(this.ctx.destination);
		}
		if (this.ctx.state === 'suspended') this.ctx.resume();
	}

	// Silences everything playing (a level's sounds, as the next loads):
	// they're cut off with the master they play through.
	stopAll() {
		if (!this.ctx) return;
		this.master.disconnect();
		this.master = null;
		this.playing?.clear();
		this.unlock();
	}

	_vol(pos) {
		if (!pos || !this.listener) return 1;
		const d = Math.hypot(pos.x - this.listener.x, pos.y - this.listener.y, pos.z - this.listener.z);
		return 1 / (1 + d / 35);
	}

	// A sound file's decoded audio (null if it won't load); fetched once.
	_buffer(file) {
		this.buffers ??= new Map();
		if (!this.buffers.has(file)) this.buffers.set(file, fetch('assets/' + file)
			.then(res => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
			.then(b => this.ctx.decodeAudioData(b))
			.catch(err => { console.warn(`assets/${file}: ${err.message}`); return null; }));
		return this.buffers.get(file);
	}

	// A sound by its number in gamedata.json's sounds table; false if it has none.
	playId(id, pos, vol) {
		const file = this.sounds?.[id];
		if (!file) return false;
		this.playFile(file, pos, vol);
		return true;
	}

	// A sound file looping, silent until its volume is set:
	// handle.gain.gain.value. handle.stop() ends it. Null before audio is
	// unlocked.
	loop(file) {
		if (!this.ctx || !file) return null;
		const gain = this.ctx.createGain();
		gain.gain.value = 0;
		gain.connect(this.master);
		const h = {
			gain, src: null, stopped: false,
			stop: () => { h.stopped = true; h.src?.stop(); gain.disconnect(); },
		};
		this._buffer(file).then(buf => {
			if (!buf || h.stopped) return;
			const s = this.ctx.createBufferSource();
			s.buffer = buf;
			s.loop = true;
			s.connect(gain);
			s.start(0, Math.random() * buf.duration); // loops side by side don't play in step
			h.src = s;
		});
		return h;
	}

	// Music: sound file `file` looping from its start, in place of the one
	// before (null: none; the same: it plays on). It has its own volume
	// (MUSIC_VOLUME), not the master's, so stopAll leaves it playing. Nothing
	// before audio is unlocked; a file that won't load is silence.
	music(file) {
		if (!this.ctx || file === (this.track?.file ?? null)) return;
		this.track?.stop();
		this.track = null;
		if (!file) return;
		const gain = this.ctx.createGain();
		gain.gain.value = MUSIC_VOLUME;
		gain.connect(this._musicOut());
		const h = this.track = { file, gain, src: null, stopped: false, stop: () => { h.stopped = true; h.src?.stop(); gain.disconnect(); } };
		this._buffer(file).then(buf => {
			if (!buf || h.stopped) return;
			const s = h.src = this.ctx.createBufferSource();
			s.buffer = buf;
			s.loop = true;
			s.connect(gain);
			s.start();
		});
	}

	// Where the music goes: muted while the window doesn't have the focus
	// (it plays on, unheard; the sounds don't).
	_musicOut() {
		if (this.musicOut) return this.musicOut;
		const out = this.musicOut = this.ctx.createGain();
		out.gain.value = document.hasFocus() ? 1 : 0;
		out.connect(this.ctx.destination);
		const to = v => () => out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
		addEventListener('focus', to(1));
		addEventListener('blur', to(0));
		return out;
	}

	// The music fading out over `seconds` (it's still the one playing).
	fadeMusic(seconds) {
		const g = this.track?.gain.gain, now = this.ctx?.currentTime;
		if (!g) return;
		g.setValueAtTime(g.value, now);
		g.linearRampToValueAtTime(0, now + seconds);
	}

	// A sound file (path relative to assets/), quieter with distance. At most
	// MAX_COPIES of one file play at once: another cuts off the oldest (stacked
	// copies sound like an echo).
	playFile(file, pos, vol = 0.7) {
		if (!this.ctx || !file) return;
		const v = this._vol(pos) * vol;
		if (v < 0.03) return;
		this._buffer(file).then(buf => {
			if (!buf) return;
			this.playing ??= new Map();
			const copies = this.playing.get(file) ?? [];
			this.playing.set(file, copies);
			const now = this.ctx.currentTime;
			while (copies.length >= MAX_COPIES) {
				const old = copies.shift();
				old.g.gain.setTargetAtTime(0, now, 0.005); // (faded, not clicked off)
				old.s.stop(now + 0.03);
			}
			const s = this.ctx.createBufferSource();
			s.buffer = buf;
			const g = this.ctx.createGain();
			g.gain.value = v;
			s.connect(g); g.connect(this.master);
			const copy = { s, g };
			copies.push(copy);
			s.onended = () => { const i = copies.indexOf(copy); if (i >= 0) copies.splice(i, 1); g.disconnect(); };
			s.start();
		});
	}

	// One of the game's own sounds (SOUND_IDS).
	play(name, pos) {
		if (this.ctx && name in SOUND_IDS) this.playId(SOUND_IDS[name], pos);
	}
}
