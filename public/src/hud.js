// DOM overlay HUD.
import * as THREE from 'three';
import { PRIMARIES, SECONDARIES } from './weapons.js';
import { KEYS } from './levelutil.js';
import { clock } from './levelutil.js';

const _p = new THREE.Vector3();
// o[k] = v (o: an element or its style), written only when it changes: each
// write to the page costs it a style or layout pass.
const shown = new WeakMap();
function put(o, k, v) {
	let was = shown.get(o);
	if (!was) shown.set(o, was = {});
	if (was[k] !== v) o[k] = was[k] = v;
}

// Pickup flashes (see Hud.flash): colour, and how long it takes to fade.
const LOW_SHIELDS = 50; // under this, the shields are shown red
const PICKUP_FLASH = { shield: 'rgba(60,130,255,.75)', energy: 'rgba(255,215,50,.75)', weapon: 'rgba(60,240,90,.75)', red: 'rgba(255,50,40,.75)' };
const PICKUP_FLASH_TIME = 0.5;
const POWER_ENDING = 3; // cloak's and invulnerability's glows pulse faster for their last seconds
const FEED_LINES = 8, FEED_SECONDS = 20;

// The fusion charge's screen tint: its strength at FUSION_TINT_SAFE seconds
// (the end of the safe charge), growing to FUSION_TINT_MAX after.
const FUSION_TINT = 0.3, FUSION_TINT_MAX = 0.45, FUSION_TINT_SAFE = 2;

export class Hud {
	constructor() {
		const $ = id => document.getElementById(id);
		this.el = {
			shield: $('shield'), shieldBar: $('shieldBar'), shieldLabel: $('shieldLabel'),
			energy: $('energy'), energyBar: $('energyBar'),
			weapon: $('weapon'), missiles: $('missiles'), secondaryName: $('secondaryName'),
			score: $('score'), sector: $('sector'), hostages: $('hostages'), hostagesLine: $('hostagesLine'),
			message: $('message'), hurt: $('hurt'), pickup: $('pickupFlash'), fusion: $('fusionTint'), cloakGlow: $('cloakGlow'), invulnGlow: $('invulnGlow'), lock: $('lock'),
			fps: $('fps'), countdown: $('countdown'), powers: $('powers'), kills: $('kills'), deaths: $('deaths'), clock: $('clock'),
			crosshair: $('crosshair'), mslL: $('mslL'), mslR: $('mslR'), mslC: $('mslC'),
			keys: KEYS.map(k => [k.name, $(`key-${k.name}`)]),
		};
		this.msgTimer = 0;
		this.frames = 0; this.fpsTime = 0;
	}

	// A line in the feed, top left (chat, and online what happened): as text,
	// never HTML, under the ones before. FEED_LINES at most (one more drops
	// the oldest); each goes after FEED_SECONDS, the rest moving up (gone
	// lines still show in the waiting room, and while a chat line's being
	// typed: index.html).
	say(text) {
		const feed = document.getElementById('feedLines'), line = document.createElement('div');
		line.textContent = text;
		feed.append(line);
		while (feed.children.length > FEED_LINES) feed.firstChild.remove();
		setTimeout(() => line.classList.add('old'), FEED_SECONDS * 1000);
	}

	// What destroyed the ship, big on the death view ('' for nothing said).
	killedBy(text) { document.getElementById('killedBy').textContent = text; }

	message(html, seconds = 0) {
		this.el.message.innerHTML = html;
		this.el.message.style.opacity = html ? 1 : 0;
		this.msgTimer = seconds;
	}

	// A brief coloured flash at the screen's edges for a pickup: 'shield'
	// (blue), 'energy' (yellow), 'weapon' (green) or 'red' (the red key).
	flash(kind) {
		const color = PICKUP_FLASH[kind];
		if (!color) return;
		// A deep glow from the edges, over a faint tint of the whole screen.
		this.el.pickup.style.boxShadow = `inset 0 0 35vmin 12vmin ${color}`;
		this.el.pickup.style.background = color.replace(/[\d.]+\)$/, '.22)');
		this.pickupTimer = PICKUP_FLASH_TIME;
	}

	update(dt, g) {
		const p = g.player, e = this.el;
		this.pickupTimer = Math.max(0, (this.pickupTimer || 0) - dt);
		put(e.pickup.style, 'opacity', this.pickupTimer / PICKUP_FLASH_TIME);
		put(e.shield, 'textContent', Math.ceil(p.shields));
		put(e.shieldBar.style, 'width', Math.min(100, p.shields / 2) + '%');
		for (const el of [e.shield, e.shieldBar, e.shieldLabel]) el.classList.toggle('low', p.shields < LOW_SHIELDS);
		put(e.energy, 'textContent', p.energy > 0 ? Math.max(1, Math.floor(p.energy)) : 0); // (0 only when it's really out: it won't come back by itself)
		put(e.energyBar.style, 'width', Math.min(100, p.energy / 2) + '%');
		const a = g.arsenal, pi = a.primary;
		put(e.weapon, 'textContent', pi === 0 ? `${p.quad ? 'QUAD ' : ''}LASER ${p.laserLevel}`
			: PRIMARIES[pi].ammo ? `${PRIMARIES[pi].name} ${p.vulcanAmmo}`
			: PRIMARIES[pi].name);
		// Charging the fusion cannon tints the screen purple (FUSION_TINT).
		const c = a.charge;
		put(e.fusion.style, 'background', c < 0 ? 'none' : `rgba(170,40,255,${(c < FUSION_TINT_SAFE ? FUSION_TINT * c / FUSION_TINT_SAFE
			: Math.min(FUSION_TINT_MAX, FUSION_TINT + 0.05 * (c - FUSION_TINT_SAFE))).toFixed(3)})`);
		put(e.secondaryName, 'textContent', SECONDARIES[a.secondary].name);
		put(e.missiles, 'textContent', p.secondary[a.secondary]);
		// Under the cross, the secondary's guns: the side it fires from next (thicker), or the centre.
		const sw = SECONDARIES[a.secondary], pair = sw.guns.length > 1, next = sw.guns[a.missileGun % sw.guns.length];
		const right = a.guns[next]?.x > 0;
		put(e.mslC, 'hidden', pair); put(e.mslL, 'hidden', !pair); put(e.mslR, 'hidden', !pair);
		e.mslL.classList.toggle('next', !right); e.mslR.classList.toggle('next', right);
		e.crosshair.classList.toggle('out', !(p.secondary[a.secondary] > 0));
		for (const [k, img] of e.keys) put(img.style, 'display', p.keys?.has(k) ? 'block' : 'none');
		// The score flashes bright when it goes up (#score.flash), fading back.
		if (p.score > this.lastScore) this.scoreFlash = 0.15;
		this.lastScore = p.score;
		this.scoreFlash = Math.max(0, (this.scoreFlash || 0) - dt);
		e.score.classList.toggle('flash', this.scoreFlash > 0);
		put(e.score, 'textContent', p.score);
		put(e.sector, 'textContent', g.secret ? -g.secret : g.depth); // (secret levels as -1, -2, ...)
		put(e.hostagesLine, 'hidden', !p.hostages); // (shown with some on board)
		put(e.hostages, 'textContent', p.hostages);
		// Top right: this level's kills and deaths, and its time.
		put(e.kills, 'textContent', p.kills);
		put(e.deaths, 'textContent', p.deaths);
		put(e.clock, 'textContent', clock(Math.floor(g.room.levelTime ?? 0)));
		put(e.hurt.style, 'opacity', Math.min(1, p.hurtTimer * 2.5));
		// Cloak and invulnerability: seconds left, and a pulsing glow (faster
		// for the last POWER_ENDING seconds).
		for (const [el, t] of [[e.cloakGlow, p.cloak], [e.invulnGlow, p.invulnerable]]) {
			el.classList.toggle('on', t > 0 && p.alive);
			el.classList.toggle('ending', t > 0 && t < POWER_ENDING);
		}
		put(e.powers, 'textContent', [p.invulnerable > 0 && `INVULNERABLE ${Math.ceil(p.invulnerable)}`, p.cloak > 0 && `CLOAKED ${Math.ceil(p.cloak)}`].filter(Boolean).join('   '));
		// Self-destruct countdown, once the reactor is destroyed.
		const live = g.room.counting && g.state === 'playing';
		put(e.countdown.style, 'display', live ? 'block' : 'none');
		if (live) put(e.countdown, 'textContent', `SELF-DESTRUCT ${Math.max(0, Math.ceil(g.room.countdown))}`); // (0 through the grace second)

		const t = g.arsenal.lockTarget;
		if (t && p.alive) {
			_p.copy(t.position).project(g.camera);
			put(e.lock.style, 'display', 'block');
			put(e.lock.style, 'left', ((_p.x + 1) / 2 * innerWidth) + 'px');
			put(e.lock.style, 'top', ((1 - _p.y) / 2 * innerHeight) + 'px');
		} else put(e.lock.style, 'display', 'none');

		if (this.msgTimer > 0) {
			this.msgTimer -= dt;
			if (this.msgTimer <= 0) this.message('');
		}

		this.frames++; this.fpsTime += dt;
		if (this.fpsTime >= 0.5) {
			e.fps.textContent = Math.round(this.frames / this.fpsTime) + ' fps';
			this.frames = 0; this.fpsTime = 0;
		}
	}
}
