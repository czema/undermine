// The level editor (#edit&level=undermine/level01): the game's own picture
// of a level (main.js's 'edit' state: the room loaded, nothing running),
// with a camera that flies anywhere, what's picked drawn over it, and the
// panels beside it (30% of the page) or in a window of their own (UNDOCK:
// dock), on another screen say. Changes are ops.js's, made to the level as it's kept
// (level.js); after each, the room loads the level again, so what shows is
// always what the game makes of it. P plays it, there and then; Esc comes back.
//
//   right mouse held  look            W A S D, Space / C, Q / E   fly, slide, roll (Shift: fast)
//   click             pick (Shift: more; Alt: an opening, not the wall behind)
//   1 2 3 4           what a click picks: sides, segments, points; or paints
//   drag an arrow     move what's picked, by the grid (Alt: turn it about the arrow; Ctrl: stretch it along the arrow)
//   X  extrude        B  bridge two walls     J  join two walls (Shift: all that touch)     U  close an opening
//   T  texture it     G  take its texture     Del  delete           F  fly to it
//   Ctrl+Z / Y        undo / redo             Ctrl+S  save          P  play (Shift: from here)
//   Ctrl+A            pick everything (of what a click picks)
import * as THREE from 'three';
import { levelData, setLevelData, gameData, textureTable, missionData, readAsset } from '../data.js';
import { openCampaign, withLevelVariables, setCampaignData, stringifyCampaign, FORMAT } from '../campaign.js';
import { stringify, SIDE_VERTS, SIDE_NAMES, portalsBySide, BARRIERS } from '../level.js';
import { powerupKind, clock } from '../levelutil.js';
import { recompute } from '../inventory.js';
import { PRIMARIES, SECONDARIES } from '../weapons.js';
import { ROCK } from '../rock.js';
import * as ops from './ops.js';
import { Forms, put, lift, esc, kindOf } from './forms.js';

const KEY_AT = 'undermine-editor-key', DRAFT_AT = 'undermine-draft:', OUT_AT = 'undermine-editor-out';
const VIEW = 0.7; // the picture's share of the page, with the panels docked
const PANES = ['picked', 'textures', 'level', 'campaign', 'run'];
const LINES = 300; // kept of the event log
// The lasers by level, then the rest, by weapon id (conditions on what hit).
const WEAPONS = [...[0, 1, 2, 3].map(i => [i, `laser ${i + 1}`]), ...[...PRIMARIES.slice(1), ...SECONDARIES].map(w => [w.weapon, w.name.toLowerCase()])];
// What a record has for play only: a change of these alone needs no new picture.
const UNSEEN = new Set(['on', 'contactOthers', 'hazard', 'resource', 'limit', 'transport', 'active', 'hold', 'access', 'mech', 'shownWhen', 'contains']);
const looks = r => JSON.stringify(r, (k, v) => UNSEEN.has(k) ? undefined : v);
const unseen = ([table, , was, is]) => /^(sides|variables|c:.*)$/.test(table) || looks(was) === looks(is);
const SPEED = 50, FAST = 4, LOOK = 0.0025, ROLL = 1.5;
const GRIDS = [0, 1, 2.5, 5, 10, 20];
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], AXIS_COLORS = [0xff5050, 0x50ff50, 0x5c9cff];
const GRAB = 12; // pixels from an arrow that still take hold of it
const MODES = ['side', 'segment', 'point', 'paint'];
const STYLE = `
body.edOut { margin: 0; height: 100vh; background: #040e16; }
#ed { position: fixed; top: 0; right: 0; bottom: 0; width: ${100 - VIEW * 100}%; display: flex; flex-direction: column; container-type: inline-size; box-sizing: border-box; background: #040e16; border-left: 1px solid rgba(120,220,255,.25); font: 12px/1.5 ui-monospace, Consolas, monospace; color: #9fe8ff; user-select: none; color-scheme: dark; }
.edOut #ed { width: 100%; border: 0; }
#ed[hidden], #ed [hidden] { display: none !important; }
#ed .strip { display: flex; flex-wrap: wrap; align-items: center; padding: 4px 10px; border-bottom: 1px solid rgba(120,220,255,.25); }
#ed .top { flex-wrap: nowrap; align-items: flex-start; }
#ed .top button:last-child { margin-left: auto; }
#ed .panes { flex: 1; min-height: 0; }
#ed section { display: none; box-sizing: border-box; height: 100%; overflow-y: auto; padding: 2px 10px 20px; }
#ed section.on { display: block; }
#ed h3 { margin: 12px 0 4px; font-size: 11px; letter-spacing: .15em; color: #6fb6cc; }
#ed section > h2 { display: none; margin: 8px 0 0; font-size: 12px; letter-spacing: .3em; color: #fff; }
#ed button, #ed select, #ed input[type=text], #ed textarea { font: inherit; color: inherit; background: #143246; border: 1px solid rgba(120,220,255,.35); padding: 2px 6px; margin: 1px; max-width: 100%; box-sizing: border-box; }
#ed button, #ed .fold { cursor: pointer; }
#ed button:hover, #ed button.on { background: #286482; }
#ed .fold:hover { color: #fff; }
#ed input[type=text] { width: 5em; }
#ed input[data-set^="gen."] { width: 2.6em; }
#ed input.wide { width: 18em; }
#ed textarea { width: 100%; resize: vertical; }
#ed label { display: block; }
#ed .line { display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; }
#ed .line > label { margin-right: 8px; }
#ed .line > .box { flex-basis: 85%; }
#ed .line select { max-width: 14em; }
#ed .box { flex: 1; margin: 3px 0; padding: 3px 6px; border-left: 2px solid rgba(120,220,255,.3); background: rgba(120,220,255,.05); }
#ed .slot { margin: 6px 0; }
#ed .slot > b { font-size: 11px; letter-spacing: .08em; color: #ffd27a; font-weight: 600; }
#ed .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 2px; margin-top: 4px; }
#ed .tiles img { width: 100%; aspect-ratio: 1; object-fit: cover; cursor: pointer; border: 2px solid transparent; box-sizing: border-box; background: #000; }
#ed .tiles img.on { border-color: #ff0; }
#ed .problem { cursor: pointer; color: #ffb060; }
#ed .log { user-select: text; white-space: pre-wrap; color: #bfefff; }
#ed .log b { color: #ffd27a; font-weight: 600; }
#ed small { opacity: .7; }
@container (min-width: 1150px) {
	#ed .tabs { display: none; }
	#ed .panes { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
	#ed section { display: block; border-right: 1px solid rgba(120,220,255,.25); }
	#ed section > h2 { display: block; }
}
#edStatus { position: fixed; left: 10px; bottom: 8px; right: 10px; font: 12px/1.5 ui-monospace, Consolas, monospace; color: #cfe6ff; text-shadow: 0 0 3px #000, 0 0 3px #000; pointer-events: none; }
#edStatus b { color: #ff0; }
`;

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => mul(a, 1 / (Math.hypot(...a) || 1)), mean = list => mul(list.reduce(add, [0, 0, 0]), 1 / list.length);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const _v = new THREE.Vector3(), _c = new THREE.Color();

// Where a ray (from `o` along `d`) meets triangle a b c: how far along, or -1.
function meets(o, d, a, b, c) {
	const e1 = sub(b, a), e2 = sub(c, a), p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = dot(e1, p);
	if (Math.abs(det) < 1e-9) return -1;
	const t = sub(o, a), u = dot(t, p) / det, q = [t[1] * e1[2] - t[2] * e1[1], t[2] * e1[0] - t[0] * e1[2], t[0] * e1[1] - t[1] * e1[0]], w = dot(d, q) / det;
	return u < 0 || w < 0 || u + w > 1 ? -1 : dot(e2, q) / det;
}

// Lines drawn over everything: [[from, to, colour]].
function lines(group) {
	const o = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, fog: false }));
	o.frustumCulled = false;
	o.renderOrder = 10;
	group.add(o);
	return o;
}
function setLines(o, list) {
	const pos = [], col = [];
	for (const [a, b, c] of list) { _c.set(c); pos.push(...a, ...b); col.push(_c.r, _c.g, _c.b, _c.r, _c.g, _c.b); }
	o.geometry.dispose();
	o.geometry = new THREE.BufferGeometry();
	o.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	o.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
}
const edges = (c, color) => c.map((p, i) => [p, c[(i + 1) % c.length], color]);
const star = (p, r, color) => AXES.map(a => [add(p, mul(a, -r)), add(p, mul(a, r)), color]);

export class Editor {
	constructor(app) {
		this.app = app;
		this.mode = 'side';
		this.sel = { sides: [], points: [], entity: null }; // sides: [segment, side]; points: vertex ids
		this.grid = 5;
		this.length = 20; // an extruded segment's
		this.gen = { n: 6, yaw: 15, pitch: 0, roll: 0, scale: 1, w: 3, h: 1, d: 3 }; // a tunnel's segments, each one's turn (degrees) and size; a room's cells across, up and out
		this.texture = 'rock001';
		this.layer = 0; // what T and a picked texture change: a side's own (0), or its overlay (1)
		this.local = false; // the arrows go along the picked side, not the world
		this.rock = true; // blastable segments show their rock
		this.beam = app.headlight.intensity; // the ship's headlight, which the camera has here too: off, the level's own light shows
		this.headlight = true;
		this.busy = true;
		this.pane = 'picked';
		this.unfolded = new Set(); // what's unfolded in the panels
		this.find = '';
		this.what = 'start'; // what PLACE places
		this.log = []; // the last play's events, the newest first
		this.out = null; // the panels' own window, when they're in it
		this.work = Promise.resolve(); // the fields' changes, one after another
		this.drag = null;
		this.hover = null;
		this.group = new THREE.Group();
		app.scene.add(this.group);
		this.marks = lines(this.group); // what's picked, and the things only the editor shows (starts, lights)
		this.over = lines(this.group); // what a click would pick
		this.arrows = lines(this.group);
		document.head.appendChild(document.createElement('style')).textContent = STYLE;
		this.root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'ed', hidden: true }));
		this.status = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'edStatus', hidden: true }));
		this._listen();
		if (localStorage.getItem(OUT_AT)) this.dock(false, true);
	}

	get level() { return this.draft.level; }
	get cur() { return this.sel.sides.at(-1) ?? null; } // the side picked last
	get editing() { return this.app.game.state === 'edit' && !this.busy; }

	// ---------------------------------------------------------------- the level
	async open(name) {
		this.name = name || 'undermine/level01';
		[this.gd, this.textures] = await Promise.all([gameData(), textureTable()]);
		const [mission, file] = this.name.split('/');
		let level = await levelData(this.name).catch(() => null);
		let campaign = await readAsset(`missions/${mission}/campaign.json`, 'json').catch(() => null) ?? (mission === 'undermine' ? { format: FORMAT, name: 'Undermine' } : null);
		// (Changes never saved are kept in the browser, step by step: done.)
		const kept = (name, text) => {
			const was = localStorage.getItem(DRAFT_AT + name);
			if (was && was !== text && confirm(`There are changes to ${name} kept in this browser that were never saved. Carry on with them?`)) return JSON.parse(was);
			localStorage.removeItem(DRAFT_AT + name);
			return null;
		};
		const carried = kept(this.name, level && stringify(level)), carriedToo = campaign && kept(`${mission}/campaign.json`, stringifyCampaign(campaign));
		level = carried ?? level;
		const fresh = !level;
		this.draft = new ops.Draft(level ?? ops.newLevel(file), carriedToo ?? campaign);
		this.draft.dirty = fresh || !!carried;
		this.draft.campaignDirty = !!carriedToo;
		this.levels = await this._names();
		this._panel();
		this.app.setState('edit');
		this.app.setRoute(`#edit&level=${this.name}`, true);
		await this.rebuild();
		this.home();
		this.layout();
		this._running();
		this.say(fresh ? `${this.name}: a new level` : `${this.name}: ${Object.keys(this.level.segments).length} segments`);
	}

	// The campaign as it is now, for the next play and for what's wrong.
	_campaign() {
		const mission = this.name.split('/')[0];
		this.campaign = openCampaign(this.draft.campaign, mission);
		setCampaignData(mission, this.campaign);
	}
	async _check() {
		this.problems = [...ops.check(this.level, this.compiled, this.campaign), ...this.campaign.warnings.map(text => ({ text: `campaign: ${text}` }))];
		for (const [id, { transport: t }] of Object.entries(this.level.segments)) {
			if (!t?.to) continue;
			const there = await levelData(this._fullName(t.to)).catch(() => null);
			if (!there?.segments[t.segment]) this.problems.push({ text: `segment ${id}: its transport goes to ${there ? `no segment of ${t.to}` : `${t.to}, which isn't there`}`, segment: Number(id) });
		}
	}
	_fullName(name) { return name.includes('/') ? name : `${this.name.split('/')[0]}/${name}`; }

	// The room loads the level as it is now. A change that leaves it unloadable is taken back.
	async rebuild() {
		this.busy = true;
		for (;;) {
			setLevelData(this.name, this.level);
			this._campaign();
			try { await this.app.build(this.name); break; } catch (err) {
				console.error(err);
				const undone = this.draft.undo();
				if (!undone) { this.say(`this level can't be shown: ${err.message}`); return; }
				this.say(`"${undone}" left a level that can't be shown (${err.message}): taken back`);
			}
		}
		this.compiled = this.app.game.level;
		if (this.app.room.rocks) this.app.room.rocks.group.visible = this.rock;
		const L = this.level, at = portalsBySide(L);
		// Every side, for picking: solid ones are what the picture shows.
		this.faces = [];
		for (const [id, S] of Object.entries(L.segments)) {
			const c8 = S.v.map(v => L.vertices[v]), mid = mean(c8);
			for (let k = 0; k < 6; k++) {
				const portal = at.get(`${id}/${k}`), p = L.portals[portal], other = p?.b && (p.a[0] === Number(id) && p.a[1] === k ? p.b : p.a);
				const solid = !p || !!p.barrier || !!p.exit || this.rock && !S.fill && !!L.segments[other[0]].fill;
				const c = SIDE_VERTS[k].map(i => c8[i]);
				this.faces.push({ seg: Number(id), k, c, out: sub(mean(c), mid), solid });
			}
		}
		const s = this.sel;
		s.sides = s.sides.filter(([seg]) => L.segments[seg]);
		s.points = s.points.filter(v => L.vertices[v]);
		if (!L.entities[s.entity]) s.entity = null;
		await this._check();
		setLines(this.over, []);
		this.hover = null;
		this.busy = false;
		this.show();
	}

	// A change made (ops.js, on this.draft): kept as a step, and shown.
	async done(label) {
		if (!this.draft.commit(label)) return this.show();
		this._keep();
		if (!this.draft.done.at(-1).changes.every(unseen)) return this.rebuild();
		this._campaign();
		await this._check();
		await new Promise(r => setTimeout(r)); // (Tab gets to the next field first)
		this.show();
	}
	_keep() {
		try {
			if (this.draft.dirty) localStorage.setItem(DRAFT_AT + this.name, stringify(this.level));
			if (this.draft.campaignDirty) localStorage.setItem(`${DRAFT_AT}${this.name.split('/')[0]}/campaign.json`, stringifyCampaign(this.draft.campaign));
		} catch { this.say('too big to keep a copy in this browser: save often'); }
	}
	async undo(redo) {
		if (!this.editing) return;
		const label = redo ? this.draft.redo() : this.draft.undo();
		this.say(label ? `${redo ? 'again' : 'taken back'}: ${label}` : `nothing to ${redo ? 'redo' : 'undo'}`);
		if (label) { this._keep(); await this.rebuild(); }
	}

	async save() {
		if (!this.editing) return;
		let [mission, file] = this.name.split('/');
		const moved = mission !== 'undermine';
		if (moved) {
			file = this.win.prompt('Levels are saved in the undermine mission. Save this one there as:', `${mission}-${file}`)?.trim().toLowerCase();
			if (!file) return;
		}
		const d = this.draft, saved = [];
		if (await this._send(`save?name=${encodeURIComponent(file)}`, stringify(this.level), `${file}.level.json`)) {
			d.dirty = false;
			localStorage.removeItem(DRAFT_AT + this.name);
			saved.push(`undermine/${file}`);
		}
		if (!moved && d.campaignDirty && await this._send('campaign', stringifyCampaign(d.campaign), 'campaign.json')) {
			d.campaignDirty = false;
			localStorage.removeItem(`${DRAFT_AT}undermine/campaign.json`);
			saved.push('the campaign');
		}
		if (saved.length) this.say(`saved: ${saved.join(' and ')}`);
		if (moved && !d.dirty) location.hash = `#edit&level=undermine/${file}`; // (on with that one)
		this.show();
	}
	// `text` to the file store (server/levels.js). Refused, or no answer: the file itself is downloaded, to put there by hand.
	async _send(what, text, file) {
		const send = () => fetch(`levels/${what}`, { method: 'POST', headers: { 'X-Editor-Key': localStorage.getItem(KEY_AT) ?? '' }, body: text }).catch(() => null);
		let res = await send();
		if (res?.status === 403) {
			const key = this.win.prompt('The editor\'s key (the text in server/editor.key, on the server):')?.trim();
			if (key) { localStorage.setItem(KEY_AT, key); res = await send(); }
		}
		if (res?.ok) return true;
		const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: file });
		a.click();
		URL.revokeObjectURL(a.href);
		this.say(`not saved on the server (${res ? `${res.status} ${(await res.text()).slice(0, 60)}` : 'no answer'}): downloaded instead`);
		return false;
	}

	// A .rdl file read in, in place of the level here.
	async importRdl(file) {
		const { parseRdl, rdlToLevel } = await import('./rdl.js');
		const { level, warnings } = rdlToLevel(parseRdl(await file.arrayBuffer()), { nameFor: id => this.textures.byId.get(id) ?? `#${id}`, rocks: new Set(Object.keys(ROCK)) });
		for (const w of warnings) console.warn(`${file.name}: ${w}`);
		this.draft = Object.assign(new ops.Draft(level, this.draft.campaign), { dirty: true, campaignDirty: this.draft.campaignDirty });
		this.sel = { sides: [], points: [], entity: null };
		await this.rebuild();
		this.home();
		this.say(`${file.name} read in: ${Object.keys(level.segments).length} segments${warnings.length ? `, ${warnings.length} note(s) in the console` : ''}`);
	}

	// ---------------------------------------------------------------- play
	// The level played as it is here: from its start, or (`here`) from where the camera is.
	async play(here = false, test = false) {
		if (!this.editing) return;
		this.playing = true;
		this.log.length = 0;
		this.group.visible = false;
		this.app.share(1);
		window.focus(); // (from the panels' window)
		if (this.app.room.rocks) this.app.room.rocks.group.visible = true;
		const cam = this.app.camera;
		const playing = this.app.play(this.name, here ? { position: cam.position.clone(), quaternion: cam.quaternion.clone() } : null, test);
		this.layout();
		this.ticking = setInterval(() => this._running(), 250);
		await playing;
	}
	// Back from it (main.js setState), the camera where the ship got to.
	resume() {
		const { camera, game } = this.app;
		clearInterval(this.ticking);
		if (this.playing && game.level?.name === this.name) { camera.position.copy(game.player.position); camera.quaternion.copy(game.player.quaternion); }
		this.playing = false;
		document.exitPointerLock?.();
		this.app.setState('edit');
		this.app.headlight.intensity = this.headlight ? this.beam : 0;
		this.group.visible = true;
		this.layout();
		this._running();
		this.rebuild();
	}

	// ---------------------------------------------------------------- the panels' place
	get win() { return this.out ?? window; } // (a question is asked where the panels are)
	// The picture's share of the page, and what shows: docked panels make way for the game played.
	layout() {
		const editing = this.app.game.state === 'edit';
		this.root.hidden = !editing && !this.out;
		this.status.hidden = !editing;
		this.app.share(editing && !this.out ? VIEW : 1);
		for (const b of this.root.querySelectorAll('[data-act="dock"]')) b.textContent = this.out ? 'DOCK' : 'UNDOCK';
		const pane = this.out && !editing ? 'run' : this.pane;
		for (const el of this.root.querySelectorAll('section')) el.classList.toggle('on', el.dataset.pane === pane);
		for (const b of this.root.querySelectorAll('[data-act="pane"]')) b.classList.toggle('on', b.dataset.arg === pane);
	}
	// The panels beside the picture, or (`here` false) in a window of their
	// own. They're the same elements, moved. Where they were is kept: a page
	// loaded again finds that window by its name (`quiet`: it's fine if it can't).
	dock(here, quiet = false) {
		const out = here ? null : window.open('', 'undermine-editor', 'popup,width=900,height=1000');
		if (!here && !out) { if (!quiet) this.say('the browser blocked the window: allow pop-ups for this page'); return; }
		const was = this.out;
		this.out = out;
		if (out) {
			out.document.open(); // (what a page before this one left in it, its listeners too)
			out.document.write(`<!DOCTYPE html><title>Undermine editor</title><style>${STYLE}</style><body class="edOut">`);
			out.document.close();
			out.document.body.appendChild(this.root);
			out.addEventListener('keydown', e => this._key(e));
			out.addEventListener('pagehide', () => setTimeout(() => { if (this.out === out) this.dock(true); })); // (closed)
			localStorage.setItem(OUT_AT, 1);
		} else {
			document.body.appendChild(this.root);
			localStorage.removeItem(OUT_AT);
			was?.close();
		}
		this.layout();
	}

	// ---------------------------------------------------------------- the camera
	// Each frame (main.js editFrame). False while there's nothing to draw.
	frame(dt) {
		if (this.busy) return false;
		const { input, camera } = this.app, ctrl = input.down('ControlLeft') || input.down('ControlRight');
		if (!ctrl) {
			const fast = input.down('ShiftLeft') || input.down('ShiftRight') ? FAST : 1;
			_v.set(input.axis('KeyA', 'KeyD'), input.axis('KeyC', 'Space'), input.axis('KeyW', 'KeyS'));
			if (_v.lengthSq()) camera.position.add(_v.normalize().multiplyScalar(SPEED * fast * dt).applyQuaternion(camera.quaternion));
			camera.rotateZ(input.axis('KeyE', 'KeyQ') * ROLL * dt);
		}
		this._arrows();
		return true;
	}
	// To the ship's start, looking the way it will.
	home() {
		const { camera } = this.app, s = this.compiled?.start;
		if (!s) return;
		camera.position.fromArray(s.position);
		const f = s.facing;
		camera.up.fromArray(f?.up ?? [0, 1, 0]);
		camera.lookAt(_v.fromArray(f?.forward ?? [0, 0, 1]).add(camera.position));
		camera.up.set(0, 1, 0);
	}
	// To look at what's picked, from where the camera is.
	flyTo() {
		const p = this._pivot();
		if (!p) return;
		const { camera } = this.app, away = camera.position.clone().sub(_v.fromArray(p));
		camera.position.fromArray(p).add(away.setLength(Math.min(Math.max(away.length(), 30), 60)));
		camera.lookAt(_v.fromArray(p));
	}

	// ---------------------------------------------------------------- picking
	_ray(e) {
		const { camera, renderer } = this.app, r = renderer.domElement.getBoundingClientRect();
		camera.updateMatrixWorld();
		_v.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2, 0.5).unproject(camera).sub(camera.position).normalize();
		return { o: camera.position.toArray(), d: _v.toArray() };
	}
	_screen(p) {
		const { camera, renderer } = this.app, r = renderer.domElement.getBoundingClientRect();
		_v.fromArray(p).project(camera);
		return _v.z > 1 ? null : [r.left + (_v.x + 1) / 2 * r.width, r.top + (1 - _v.y) / 2 * r.height];
	}
	// What's under the pointer: { entity } or { seg, k, point: its corner nearest the pointer } or null.
	// `openings`: an opening counts, not just what's drawn.
	pick(e, openings = false) {
		const { o, d } = this._ray(e), L = this.level;
		let best = Infinity, hit = null;
		for (const f of this.faces) {
			if (!f.solid && !openings || dot(d, f.out) <= 0) continue; // (seen from inside its segment)
			for (const t of [meets(o, d, f.c[0], f.c[1], f.c[2]), meets(o, d, f.c[0], f.c[2], f.c[3])]) if (t > 0 && t < best) { best = t; hit = f; }
		}
		let entity = null;
		for (const [id, x] of Object.entries(L.entities)) {
			const to = sub(x.at, o), along = dot(to, d), off = Math.hypot(...sub(to, mul(d, along)));
			if (along > 0 && along < best && off < this._size(x)) { best = along; entity = Number(id); }
		}
		if (entity !== null) return { entity };
		if (!hit) return null;
		const near = hit.c.map(p => { const s = this._screen(p); return s ? Math.hypot(s[0] - e.clientX, s[1] - e.clientY) : Infinity; });
		return { seg: hit.seg, k: hit.k, point: L.segments[hit.seg].v[SIDE_VERTS[hit.k][near.indexOf(Math.min(...near))]] };
	}
	_size(x) { return x.robot ? 4 : x.reactor ? 6 : x.hostage ? x.hostage.size : 3; }

	// The vertices a move takes along: id -> where it is.
	_moving() {
		const L = this.level, s = this.sel, ids = this.mode === 'point' ? s.points
			: s.sides.flatMap(([seg, k]) => this.mode === 'segment' ? L.segments[seg].v : ops.sideVerts(L, seg, k));
		return new Map(ids.map(v => [v, L.vertices[v]]));
	}
	// The middle of what's picked (where the arrows are), or null.
	_pivot() {
		const e = this.level.entities[this.sel.entity], m = this._moving();
		return e ? e.at : m.size ? mean([...m.values()]) : null;
	}
	_axes() {
		const c = this.cur;
		if (!this.local || !c || this.sel.entity !== null) return AXES;
		const p = ops.sidePoints(this.level, ...c);
		return [unit(sub(p[3], p[0])), unit(sub(p[1], p[0])), ops.outward(this.level, ...c)];
	}
	// The arrows, the same size on screen wherever they are.
	_arrows() {
		const p = this.drag?.pivot ?? this._pivot();
		if (!p || this.mode === 'paint') { this.arrows.visible = false; return; }
		const size = this.app.camera.position.distanceTo(_v.fromArray(p)) * 0.16;
		this.tips = this._axes().map(a => add(p, mul(a, size)));
		setLines(this.arrows, this.tips.flatMap((t, i) => [[p, t, AXIS_COLORS[i]], ...star(t, size * 0.07, AXIS_COLORS[i])]));
		this.arrows.visible = true;
	}
	// The arrow under the pointer (its number), or -1.
	_grab(e) {
		const p = this._pivot(), a = p && this._screen(p);
		if (!a || !this.tips || this.mode === 'paint') return -1;
		let best = GRAB, axis = -1;
		this.tips.forEach((t, i) => {
			const b = this._screen(t);
			if (!b) return;
			const ab = [b[0] - a[0], b[1] - a[1]], k = Math.min(1, Math.max(0, ((e.clientX - a[0]) * ab[0] + (e.clientY - a[1]) * ab[1]) / (ab[0] ** 2 + ab[1] ** 2 || 1)));
			const far = Math.hypot(e.clientX - a[0] - ab[0] * k, e.clientY - a[1] - ab[1] * k);
			if (far < best) { best = far; axis = i; }
		});
		return axis;
	}
	// How far along the line through `p` along `a` the pointer's ray comes nearest.
	_along(e, p, a) {
		const { o, d } = this._ray(e), w = sub(p, o), b = dot(a, d), den = 1 - b * b;
		return den < 1e-4 ? null : (b * dot(d, w) - dot(a, w)) / den;
	}

	// ---------------------------------------------------------------- the mouse and keys
	_listen() {
		const el = this.app.renderer.domElement;
		el.addEventListener('mousedown', e => {
			if (!this.editing) return;
			this.win.document.activeElement?.blur?.(); // (the keys are the editor's again)
			if (e.button === 2) { this.looking = true; el.requestPointerLock?.()?.catch?.(() => {}); return; }
			if (e.button !== 0) return;
			const axis = this._grab(e);
			if (axis >= 0) {
				const pivot = this._pivot(), a = this._axes()[axis], from = this._along(e, pivot, a);
				const entity = this.level.entities[this.sel.entity], how = entity ? 'move' : e.altKey ? 'turn' : e.ctrlKey ? 'stretch' : 'move';
				// (inside: what's in the picked segments goes with them when they're moved)
				const inside = this.mode === 'segment' && !entity ? Object.entries(this.level.entities).filter(([, x]) => this.sel.sides.some(s => s[0] === x.segment)) : [];
				if (from !== null) this.drag = { pivot, a, from, by: 0, verts: this._moving(), entity, inside, how, long: Math.hypot(...sub(this.tips[axis], pivot)) };
				return;
			}
			this._click(this.pick(e, e.altKey), e);
		});
		addEventListener('mouseup', e => {
			if (e.button === 2 && this.looking) { this.looking = false; document.exitPointerLock?.(); }
			if (e.button === 0 && this.drag) {
				const { by, how } = this.drag;
				this.drag = null;
				if (by) this.done(how === 'turn' ? `turn ${by} degrees` : how === 'stretch' ? `stretch x${1 + by}` : `move ${by}`); else { this.draft.cancel(); this.show(); }
			}
		});
		addEventListener('mousemove', e => {
			if (!this.editing) return;
			if (this.looking) { const cam = this.app.camera; cam.rotateY(-e.movementX * LOOK); cam.rotateX(-e.movementY * LOOK); return; }
			if (this.drag) return this._drag(e);
			if (e.target !== el) return;
			const h = this.pick(e, e.altKey);
			this.hover = h;
			setLines(this.over, h?.seg !== undefined ? edges(ops.sidePoints(this.level, h.seg, h.k), 0x40c0ff) : []);
			this._say();
		});
		addEventListener('keydown', e => this._key(e));
		addEventListener('beforeunload', e => { if (this.draft?.dirty || this.draft?.campaignDirty) e.preventDefault(); });
		addEventListener('pagehide', () => { if (this.out) this.out.document.body.textContent = 'The editor is closed.'; });
		this.root.addEventListener('click', e => {
			const b = e.target.closest('[data-act]');
			if (b && (this.editing || b.dataset.act === 'dock' || b.dataset.act === 'pane')) this._act(b.dataset.act, b.dataset.arg, b);
		});
		this.root.addEventListener('change', e => {
			const el = e.target, { set, at, live } = el.dataset;
			if (this.drawing) return; // (a field taken away by show)
			if (live) return this._poke(live, el.value);
			if (el.id === 'edWhat') this.what = el.value;
			// (One made while the last is still being shown waits for it.)
			if (set || at || el.dataset.new) this.work = this.work.then(() => this.app.game.state === 'edit' && (set ? this._set(set, el.type === 'checkbox' ? el.checked : el.value, el) : this._put(el))).catch(err => this.say(err.message));
			if (el.tagName === 'SELECT') el.blur();
		});
		this.root.addEventListener('input', e => {
			if (e.target.dataset.filter !== undefined) this._filter(e.target.value);
			if (e.target.dataset.find !== undefined) { this.find = e.target.value.trim().toLowerCase(); this.show(); }
		});
	}
	_key(e) {
		const ctrl = e.ctrlKey || e.metaKey, key = e.code;
		if (this.editing && ctrl && key === 'KeyS') { // (with what's half typed)
			e.preventDefault();
			this.win.document.activeElement?.blur?.();
			this.work.then(() => this.save());
		}
		if (!this.editing || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
		if (ctrl) this.app.input.keys.delete(key); // (Ctrl+S's S, let go after Ctrl, doesn't fly)
		if (key === 'Escape') { if (this.drag) { this.draft.cancel(); this.drag = null; } else this.select(null); this.show(); return; }
		if (ctrl && key === 'KeyZ') { e.preventDefault(); this.undo(e.shiftKey); return; }
		if (ctrl && key === 'KeyY') { e.preventDefault(); this.undo(true); return; }
		if (ctrl && key === 'KeyA') { e.preventDefault(); this.all(); return; }
		if (ctrl || e.repeat || this.drag) return;
		const n = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(key);
		if (n >= 0) { this.mode = MODES[n]; this.show(); }
		else if (key === 'KeyX') this.extrude();
		else if (key === 'KeyB') this.link(ops.bridge, 'bridge');
		else if (key === 'KeyJ') { if (e.shiftKey) this.joinAll(); else this.link(ops.join, 'join'); }
		else if (key === 'KeyU') this.close();
		else if (key === 'KeyT') this.paint(this.texture);
		else if (key === 'KeyG') this.take();
		else if (key === 'Delete' || key === 'Backspace') this.remove();
		else if (key === 'KeyF') this.flyTo();
		else if (key === 'KeyH') this.home();
		else if (key === 'KeyP') this.play(e.shiftKey);
		else if (key === 'KeyL') { this.local = !this.local; this.show(); }
		else if (key === 'KeyR') this.face();
	}

	// What's picked from now on: `hit` (pick's), added to what was if `more`.
	select(hit, more = false) {
		const s = this.sel;
		if (!more) { s.sides = []; s.points = []; s.entity = null; }
		if (hit?.entity !== undefined) Object.assign(s, { sides: [], points: [], entity: hit.entity });
		else if (hit) {
			s.entity = null;
			if (this.mode === 'point') { const i = s.points.indexOf(hit.point); if (i < 0) s.points.push(hit.point); else s.points.splice(i, 1); }
			else {
				const a = [hit.seg, hit.k], on = (this.mode === 'segment' ? s.sides.filter(x => x[0] === a[0]) : s.sides.filter(x => same(x, a)));
				s.sides = on.length && more ? s.sides.filter(x => !on.includes(x)) : [...s.sides.filter(x => !on.includes(x)), a];
			}
		}
	}
	// Everything of the kind a click picks: every wall, segment or point.
	all() {
		const L = this.level, s = this.sel;
		s.entity = null;
		if (this.mode === 'point') s.points = Object.keys(L.vertices).map(Number);
		else s.sides = this.mode === 'segment' ? Object.keys(L.segments).map(id => [Number(id), 0]) : this.faces.filter(f => f.solid).map(f => [f.seg, f.k]);
		this.show();
	}
	_click(hit, e) {
		if (this.mode === 'paint' && hit?.seg !== undefined) {
			this.select(hit);
			return e.altKey ? this.take() : this.paint(this.texture);
		}
		this.select(hit, e.shiftKey);
		this.show();
	}
	_drag(e) {
		const g = this.drag, to = this._along(e, g.pivot, g.a);
		if (to === null) return;
		// A turn goes a quarter round for the arrow's length (15 degrees at a time; 1 with the grid off); a stretch doubles for it (by tenths; hundredths).
		const far = (to - g.from) / g.long, snap = (x, step) => Math.round(Math.round(x / step) * step * 100) / 100;
		const by = g.how === 'turn' ? snap(far * 90, this.grid ? 15 : 1) : g.how === 'stretch' ? Math.max(-0.9, snap(far, this.grid ? 0.1 : 0.01))
			: this.grid ? Math.round((to - g.from) / this.grid) * this.grid : Math.round((to - g.from) * 100) / 100;
		if (by === g.by || Math.abs(by) > 5000) return;
		g.by = by;
		const delta = mul(g.a, by);
		if (g.how === 'turn') ops.turnVertices(this.draft, g.verts, g.pivot, g.a, by);
		else if (g.how === 'stretch') ops.stretchVertices(this.draft, g.verts, g.pivot, g.a, 1 + by);
		else if (g.entity) {
			const at = add(g.entity.at, delta), seg = this.compiled.segmentAt(...at);
			this.draft.set('entities', this.sel.entity, { ...g.entity, at, segment: seg < 0 ? g.entity.segment : this.compiled.segments[seg].key });
		} else {
			ops.moveVertices(this.draft, g.verts, delta);
			for (const [id, x] of g.inside) this.draft.set('entities', id, { ...x, at: add(x.at, delta) });
		}
		this.show(false);
	}

	// ---------------------------------------------------------------- what the keys do
	_sides(walls) {
		const at = portalsBySide(this.level);
		return this.sel.sides.filter(a => !walls || !at.has(a.join('/')));
	}
	extrude() {
		const made = this._sides(true).map(a => [ops.extrude(this.draft, a, this.length), a[1]]);
		if (!made.length) return this.say('pick a wall to extrude (not an opening)');
		this.sel.sides = made;
		this.mode = 'side';
		this.done('extrude');
	}
	link(how, label) {
		const s = this.sel.sides, made = s.length === 2 ? how(this.draft, s[0], s[1]) : null;
		if (made === null) return this.say(`${label}: pick two walls, of two segments (Shift+click the second)`);
		this.sel.sides = [];
		this.done(label);
	}
	// A tunnel, or a room, on from the picked wall (this.gen says what like).
	build(what) {
		const walls = this._sides(true), g = this.gen, whole = (x, most) => Math.min(most, Math.max(1, Math.round(x) || 1));
		if (walls.length !== 1) return this.say(`pick one wall to start the ${what} from (not an opening)`);
		const made = what === 'tunnel' ? ops.tunnel(this.draft, walls[0], whole(g.n, 60), this.length, g) : ops.room(this.draft, walls[0], whole(g.w, 12), whole(g.h, 12), whole(g.d, 12), this.length);
		this.sel.sides = what === 'tunnel' ? [[made.at(-1), walls[0][1]]] : [];
		this.done(`${what} of ${made.length}`);
	}
	joinAll() {
		const made = ops.joinTouching(this.draft);
		if (!made) return this.say('no two walls touch, corner on corner');
		this.sel.sides = [];
		this.done(`join ${made} touching`);
	}
	close() {
		const at = portalsBySide(this.level), ids = new Set(this.sel.sides.map(a => at.get(a.join('/'))).filter(id => id !== undefined));
		if (!ids.size) return this.say('pick an opening to close (Alt+click one)');
		for (const id of ids) ops.disconnect(this.draft, id);
		this.done('close an opening');
	}
	remove() {
		const s = this.sel, L = this.level;
		if (s.entity !== null) { this.draft.del('entities', s.entity); return this.done('delete an entity'); }
		const segs = [...new Set(s.sides.map(a => a[0]))];
		if (!segs.length || this.mode === 'point') return this.say('pick a segment or an entity to delete');
		if (segs.length >= Object.keys(L.segments).length) return this.say('a level needs a segment');
		ops.deleteSegments(this.draft, segs);
		this.done(`delete ${segs.length > 1 ? `${segs.length} segments` : `segment ${segs[0]}`}`);
	}
	paint(m, layer = this.layer) {
		if (!this.sel.sides.length) return this.say('pick the sides to texture');
		ops.paint(this.draft, this.sel.sides, m, layer);
		this.done(m === null ? 'overlay off' : `texture ${m}`);
	}
	// The picked side's texture is the one to paint with.
	take() {
		const c = this.cur, m = c && this.level.segments[c[0]].sides[c[1]]?.layers[this.layer]?.m;
		if (m) { this.texture = m; this.show(); }
	}
	// The picked entity faces the way the camera does.
	face() {
		const id = this.sel.entity, e = this.level.entities[id];
		if (!e) return;
		const q = this.app.camera.quaternion, r = v => v.applyQuaternion(q).toArray().map(x => Math.round(x * 1e4) / 1e4);
		this.draft.set('entities', id, { ...e, forward: r(new THREE.Vector3(0, 0, -1)), up: r(new THREE.Vector3(0, 1, 0)) });
		this.done('turn an entity');
	}
	// A new entity (`what`: 'robot:3', 'start'...) in the picked segment, or before the camera.
	place(what) {
		const L = this.level, { camera } = this.app, [kind, id] = what.split(':'), c = this.cur;
		let at, seg;
		if (c) { seg = c[0]; at = ops.segmentCenter(L, seg); } else {
			at = camera.position.clone().add(_v.set(0, 0, -15).applyQuaternion(camera.quaternion)).toArray();
			const i = this.compiled.segmentAt(...at);
			if (i < 0) return this.say('pick a segment to put it in (or fly into one)');
			seg = this.compiled.segments[i].key;
		}
		const data = { start: {}, reactor: {}, hostage: { size: 5 }, light: { color: '#ffd9a0', power: 600, range: 80 }, robot: { id: Number(id), behavior: 'normal' }, powerup: { id: Number(id) }, object: { id } }[kind];
		const made = ops.addEntity(this.draft, { [kind]: data }, at, seg, { up: [0, 1, 0], forward: [0, 0, 1] });
		this.select({ entity: made });
		this.done(`place a ${kind}`);
	}

	// ---------------------------------------------------------------- the panel
	say(text) {
		this.said = text;
		clearTimeout(this.saidFor);
		this.saidFor = setTimeout(() => { this.said = ''; this._say(); }, 6000);
		this._say();
	}
	_say() {
		const h = this.hover, s = this.sel;
		const picked = s.entity !== null ? `entity ${s.entity}` : this.mode === 'point' ? `${s.points.length} point(s)` : s.sides.length ? `${this.cur.join('/')}${s.sides.length > 1 ? ` +${s.sides.length - 1}` : ''}` : 'nothing picked';
		this.status.innerHTML = `${this.said ? `<b>${esc(this.said)}</b><br>` : ''}${this.mode.toUpperCase()} · ${picked}${h ? ` · over ${h.entity !== undefined ? `entity ${h.entity}` : `${h.seg}/${h.k}`}` : ''} · grid ${this.grid || 'off'}${this.local ? ' · side\'s axes' : ''}${this.draft?.dirty || this.draft?.campaignDirty ? ' · unsaved' : ''}`;
	}

	// What's picked, drawn; and (unless `panel` is false: mid-drag) the panel's forms for it.
	show(panel = true) {
		const L = this.level, s = this.sel, list = [];
		for (const [seg, k] of s.sides) {
			if (!L.segments[seg]) continue;
			for (let j = 0; j < 6; j++) if (j !== k) list.push(...edges(ops.sidePoints(L, seg, j), this.mode === 'segment' ? 0xffe040 : 0x5f7f9f));
			if (this.mode !== 'segment') list.push(...edges(ops.sidePoints(L, seg, k), 0xffe040));
		}
		for (const v of s.points) if (L.vertices[v]) list.push(...star(L.vertices[v], 1.5, 0xffffff));
		for (const [id, e] of Object.entries(L.entities)) {
			const on = Number(id) === s.entity;
			if (on) list.push(...star(e.at, this._size(e), 0xff60ff));
			if (on || e.start) list.push([e.at, add(e.at, mul(e.forward ?? [0, 0, 1], 8)), on ? 0xff60ff : 0x60ff90]);
			if (e.start && !on) list.push(...star(e.at, 2, 0x60ff90));
			if (e.light) list.push(...star(e.at, 1.5, e.light.color));
		}
		for (const l of this.app.lighting.lights) if (l.wall) list.push(...star(l.at, 1, _c.setRGB(...l.color.map(x => x / Math.max(...l.color))).getHex())); // (the lights its glowing walls make)
		setLines(this.marks, list);
		this._say();
		if (panel) this._forms();
	}

	_panel() {
		const tiles = [...this.textures.byName].map(([name, t]) => `<img loading="lazy" src="assets/${esc(t.files[0])}" title="${esc(name)}" data-act="texture" data-arg="${esc(name)}">`);
		const act = (name, text, title = '') => `<button data-act="${name}" title="${title}">${text}</button>`;
		this.root.innerHTML = `
<div class="strip top"><div>${act('save', 'SAVE', 'Ctrl+S')}${act('play', 'PLAY', 'P')}${act('playHere', 'PLAY FROM HERE', 'Shift+P')}${act('undo', 'UNDO', 'Ctrl+Z')}${act('redo', 'REDO', 'Ctrl+Y')}${act('home', 'TO START', 'H')}</div><button data-act="dock" title="The panels in a window of their own, or back here"></button></div>
<div class="strip">${MODES.map((m, i) => `<button data-act="mode" data-arg="${m}" title="${i + 1}">${m.toUpperCase()}</button>`).join('')}&nbsp; Grid&nbsp;<select data-set="grid">${GRIDS.map(g => `<option value="${g}">${g || 'off'}</option>`).join('')}</select>&nbsp; Extrude by&nbsp;<input type="text" data-set="length"></div>
<div class="strip tabs">${PANES.map(p => `<button data-act="pane" data-arg="${p}">${p.toUpperCase()}</button>`).join('')}</div>
<div class="panes">
<section data-pane="picked"><h2>PICKED</h2><div id="edForms"></div></section>
<section data-pane="textures"><h2>TEXTURES</h2><input type="text" class="wide" placeholder="find" data-filter><br><button data-act="layer" data-arg="0">AS THE SIDE'S</button><button data-act="layer" data-arg="1">LAID OVER IT</button> <small>T puts it on, G takes it</small>
<div class="tiles">${tiles.join('')}</div></section>
<section data-pane="level"><h2>LEVEL</h2><div id="edLevel"></div><h3>PROBLEMS</h3><div id="edProblems"></div></section>
<section data-pane="campaign"><h2>CAMPAIGN</h2><input type="text" class="wide" placeholder="find, by id or name" data-find><div id="edCampaign"></div></section>
<section data-pane="run"><h2>RUN</h2><div id="edLive"></div><h3>EVENTS <small>of the last play, the newest first</small></h3><div id="edLog" class="log"></div></section>
</div>`;
	}
	_filter(text) {
		for (const img of this.root.querySelectorAll('.tiles img')) img.hidden = !img.title.includes(text.trim().toLowerCase());
	}

	// The forms for what's picked, the level and the campaign: each field's
	// data-set names what _set changes, or its data-at what forms.js's put does.
	_forms() {
		const L = this.level, s = this.sel, q = sel => this.root.querySelector(sel), out = [];
		const pickOf = (set, options, now) => `<select data-set="${set}">${options.map(([v, text]) => `<option value="${esc(v)}"${String(v) === String(now ?? '') ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>`;
		const box = (set, text, on) => `<label><input type="checkbox" data-set="${set}"${on ? ' checked' : ''}> ${text}</label>`;
		const num = (set, value) => `<input type="text" data-set="${set}" value="${esc(value ?? '')}">`;
		const e = L.entities[s.entity], c = this.cur;
		const forms = new Forms({ level: L, doc: this.draft.campaign, campaign: withLevelVariables(this.campaign, L.variables), gd: this.gd, levels: this.levels, weapons: WEAPONS, texture: this.texture, open: this.unfolded, find: this.find, here: c?.[0] ?? e?.segment });
		if (e) {
			const kind = kindOf(e);
			out.push(`<h3>ENTITY ${s.entity}: ${kind.toUpperCase()}</h3>`, `<div>At ${e.at.map((x, i) => num(`at${i}`, x)).join('')}</div>`);
			if (e.robot) out.push(`<label>Robot ${pickOf('robot', Object.keys(this.gd.robots).map(id => [id, id]), e.robot.id)} ${pickOf('behavior', ['still', 'normal', 'run', 'station'].map(b => [b, b]), e.robot.behavior ?? 'normal')}</label>`);
			if (e.powerup) out.push(`<label>Powerup ${pickOf('powerup', Object.keys(this.gd.powerups).filter(id => powerupKind(id)).map(id => [id, powerupKind(id).label ?? powerupKind(id).kind]), e.powerup.id)}</label>`);
			if (e.light) out.push(`<label>Colour ${num('lightColor', e.light.color)} power ${num('lightPower', e.light.power)} reach ${num('lightRange', e.light.range)}</label>`);
			out.push('<div><button data-act="face" title="R">FACE AS THE CAMERA</button><button data-act="remove" title="Del">DELETE</button></div>', forms.entity(s.entity, e));
		} else if (this.mode === 'point' && s.points.length) {
			const v = s.points.at(-1);
			out.push(`<h3>POINT ${v}${s.points.length > 1 ? ` <small>and ${s.points.length - 1} more</small>` : ''}</h3>`, `<div>At ${L.vertices[v].map((x, i) => num(`v${i}`, x)).join('')}</div>`);
		} else if (c) {
			const [seg, k] = c, S = L.segments[seg], side = S.sides[k], id = portalsBySide(L).get(c.join('/')), p = L.portals[id], b = p?.barrier;
			out.push(`<h3>SEGMENT ${seg}${s.sides.length > 1 ? ` <small>and ${s.sides.length - 1} more picked</small>` : ''}</h3>`,
				`<label>Kind ${pickOf('kind', [['', 'plain'], ['energy', 'energy centre'], ['reactor', 'reactor'], ['matcen', 'robot maker']], S.kind)}${S.kind === 'matcen' ? ` robots ${num('robots', (S.robots ?? []).join(' '))}` : ''}</label>`,
				`<label>Full of ${pickOf('fill', [['', 'nothing'], ...Object.keys(ROCK).map(r => [r, r])], S.fill)}</label>`,
				`<label>Corners rounded ${num('round', S.round ?? 0)} <small>the curve's radius, units (0: square)</small></label>`,
				'<div><button data-act="extrude" title="X">EXTRUDE</button><button data-act="bridge" title="B">BRIDGE</button><button data-act="join" title="J">JOIN</button><button data-act="joinAll" title="Shift+J: every two walls that touch">JOIN ALL</button><button data-act="remove" title="Del">DELETE</button></div>',
				`<div><button data-act="tunnel">TUNNEL</button> of ${num('gen.n', this.gen.n)} turning ${num('gen.yaw', this.gen.yaw)} up ${num('gen.pitch', this.gen.pitch)} rolling ${num('gen.roll', this.gen.roll)} <small>degrees each</small>, each x ${num('gen.scale', this.gen.scale)} <small>the size</small></div>`,
				`<div><button data-act="room">ROOM</button> ${num('gen.w', this.gen.w)} by ${num('gen.h', this.gen.h)} <small>cells across,</small> ${num('gen.d', this.gen.d)} <small>out</small></div>`,
				forms.segment(seg, S),
				`<h3>SIDE ${k} <small>${SIDE_NAMES[k]}</small></h3>`);
			if (side) out.push(`<div>${esc(side.layers[0].m)}${side.layers[1] ? ` + ${esc(side.layers[1].m)} <button data-act="overlayOff">OFF</button>` : ''}</div>`,
				`<label>Light ${num('light', Math.round(side.light.reduce((a, x) => a + x) / 4 * 100) / 100)} <small>0 to 1, ${L.settings.baked ? 'less' : 'besides'} the ${this.app.lighting.lists[this.compiled.segmentIndex.get(seg)]?.length ?? 0} lights that fall here</small></label>`,
				...side.layers.some(l => this.textures.byName.get(l?.m)?.lighting > 0) ? [`<label>Its texture's light x ${num('lamp', side.lamp ?? 1)}</label>`] : [],
				`<div>${[['fit', 'FIT'], ['whole', 'WHOLE'], ['turn', 'TURN'], ['flip', 'FLIP'], ['half', '&times;2'], ['double', '&divide;2'], ['left', '&larr;'], ['right', '&rarr;'], ['up', '&uarr;'], ['down', '&darr;']].map(([a, t]) => `<button data-act="uv" data-arg="${a}">${t}</button>`).join('')}</div>`);
			if (!p || p.exit) out.push(box('exit', 'The mine\'s exit (drawn black)', !!p?.exit));
			if (p && !p.exit) {
				const other = same(p.a, c) ? p.b : p.a;
				// The variables the reactor's destruction sets true: a door whose
				// hold watches one opens with it.
				const reactorSets = new Set([...Object.values(L.entities).find(x => x.reactor)?.on?.destroyed ?? [], ...L.settings.onReactorDown ?? []]
					.flat().filter(a => a.do === 'set' && a.value === true).map(a => a.var));
				out.push(`<h3>OPENING ${id} <small>to segment ${other[0]}</small></h3>`,
					`<label>${pickOf('barrier', [['', 'open'], ...BARRIERS.map(t => [t, t])], b?.type)}${b?.type === 'door' || b?.type === 'blastable' ? ` ${pickOf('clip', Object.entries(this.gd.wall_anims).map(([n, a]) => [n, a.name]), b.clip)}` : ''}</label>`);
				if (b?.type === 'door') out.push(box('auto', 'Closes again', b.auto), box('reactorOpens', 'Opens when the reactor is destroyed', !!b.hold?.some(x => reactorSets.has(x.var))));
				if (b?.type === 'blastable') out.push(`<label>Strength ${num('hp', b.hp)}</label>`);
				out.push('<div><button data-act="close" title="U">CLOSE IT UP</button></div>');
			}
			out.push(forms.side(c.join('/'), id, p));
		} else out.push('<h3>NOTHING PICKED</h3><small>Click a wall, a thing, or with 2 or 3 a segment or a point.</small>');
		const option = (v, text) => `<option value="${esc(v)}"${v === this.what ? ' selected' : ''}>${esc(text)}</option>`;
		out.push(`<h3>PLACE <small>in the picked segment, or before the camera</small></h3><div><select id="edWhat">${[['start', 'Ship\'s start'], ['reactor', 'Reactor'], ['hostage', 'Hostage'], ['light', 'Light']].map(x => option(...x)).join('')}<optgroup label="The campaign's objects">${forms.objects.map(id => option(`object:${id}`, id)).join('')}</optgroup><optgroup label="Robots">${forms.robots.map(id => option(`robot:${id}`, `Robot ${id}`)).join('')}</optgroup><optgroup label="Powerups">${Object.keys(this.gd.powerups ?? {}).filter(id => powerupKind(id)).map(id => option(`powerup:${id}`, powerupKind(id).label ?? powerupKind(id).kind.toUpperCase())).join('')}</optgroup></select><button data-act="place">PLACE</button></div>`);
		const level = [`<label>Title <input type="text" class="wide" data-set="title" value="${esc(L.name ?? '')}"></label>`, '<div><button data-act="open">OPEN...</button><button data-act="rdl">READ .RDL...</button></div>',
			box('rock', 'Rock shown in blastable segments', this.rock), box('headlight', 'Headlight', this.headlight), `<label>Glowing textures' light x ${num('lamps', L.settings.lamps ?? 1)}</label>`,
			box('baked', 'Sides\' light is an old level\'s <small>(its lights\' share comes off)</small>', L.settings.baked), forms.ownThings()];
		// What's being typed in, and how far it's got, carries on in the field's new self.
		const was = this.root.ownerDocument.activeElement, now = was && this.root.contains(was) ? { ...was.dataset } : null, by = ['at', 'set', 'new'].find(k => now?.[k]);
		const typed = by && /^text/.test(was.type) ? { value: was.value, changed: was.value !== was.defaultValue, from: was.selectionStart, to: was.selectionEnd } : null;
		this.drawing = true;
		q('#edForms').innerHTML = out.join('');
		q('#edLevel').innerHTML = level.join('');
		q('#edCampaign').innerHTML = forms.tables();
		if (by && !was.isConnected) {
			const field = q(`[data-${by}="${CSS.escape(now[by])}"]`);
			field?.focus();
			if (field && typed) { if (typed.changed) field.value = typed.value; field.setSelectionRange(typed.from, typed.to); }
		}
		this.drawing = false;
		if (was !== q('[data-set="grid"]')) q('[data-set="grid"]').value = this.grid;
		if (was !== q('[data-set="length"]')) q('[data-set="length"]').value = this.length;
		q('[data-act="pane"][data-arg="level"]').textContent = `LEVEL${this.problems?.length ? ` (${this.problems.length}!)` : ''}`;
		for (const b of this.root.querySelectorAll('[data-act="mode"]')) b.classList.toggle('on', b.dataset.arg === this.mode);
		for (const b of this.root.querySelectorAll('[data-act="layer"]')) b.classList.toggle('on', Number(b.dataset.arg) === this.layer);
		for (const img of this.root.querySelectorAll('.tiles img.on')) img.classList.remove('on');
		this.root.querySelector(`.tiles img[title="${CSS.escape(this.texture)}"]`)?.classList.add('on');
		q('#edProblems').innerHTML = this.problems?.length ? this.problems.map((p, i) => `<div class="problem" data-act="problem" data-arg="${i}">${esc(p.text)}</div>`).join('') : '<small>none</small>';
	}

	_act(act, arg, el) {
		const uv = { fit: ops.UV.fit, whole: ops.UV.whole, turn: ops.UV.turn, flip: ops.UV.flip, half: ops.UV.scale(0.5), double: ops.UV.scale(2),
			left: ops.UV.shift(0.125, 0), right: ops.UV.shift(-0.125, 0), up: ops.UV.shift(0, 0.125), down: ops.UV.shift(0, -0.125) };
		if (act === 'save') this.save();
		else if (act === 'play' || act === 'playHere') this.play(act === 'playHere');
		else if (act === 'undo' || act === 'redo') this.undo(act === 'redo');
		else if (act === 'home') this.home();
		else if (act === 'mode') { this.mode = arg; this.show(); }
		else if (act === 'layer') { this.layer = Number(arg); this.show(); }
		else if (act === 'texture') { this.texture = arg; if (this.sel.sides.length) this.paint(arg); else this.show(); }
		else if (act === 'overlayOff') this.paint(null, 1);
		else if (act === 'uv') { ops.mapUv(this.draft, this.sel.sides, uv[arg], this.layer === 1 ? 1 : null); this.done(`texture ${arg}`); }
		else if (act === 'extrude') this.extrude();
		else if (act === 'bridge') this.link(ops.bridge, 'bridge');
		else if (act === 'join') this.link(ops.join, 'join');
		else if (act === 'joinAll') this.joinAll();
		else if (act === 'tunnel' || act === 'room') this.build(act);
		else if (act === 'close') this.close();
		else if (act === 'remove') this.remove();
		else if (act === 'face') this.face();
		else if (act === 'place') this.place(this.what);
		else if (act === 'dock') this.dock(!!this.out);
		else if (act === 'pane') { this.pane = arg; this.layout(); }
		else if (act === 'fold') { if (!this.unfolded.delete(arg)) this.unfolded.add(arg); this.show(); }
		else if (act === 'goto') { this.select({ entity: Number(arg) }); this.show(); this.flyTo(); }
		else if (act === 'cut' || act === 'put') { const at = el.dataset.at; put(this.draft, at, act === 'put' ? JSON.parse(el.dataset.value) : undefined, this._also(at)); this.done(`change ${at.split('|').slice(0, 3).join(' ')}`); }
		else if (act === 'lift') { lift(this.draft, el.dataset.at, this._also(el.dataset.at)); this.done('reorder'); }
		else if (act === 'rdl') { const f = Object.assign(this.win.document.createElement('input'), { type: 'file', accept: '.rdl' }); f.onchange = () => { if (f.files[0] && (!this.draft.dirty || this.win.confirm('Read it in over the changes here?'))) this.importRdl(f.files[0]); }; f.click(); }
		else if (act === 'open') this._open();
		else if (act === 'problem') { const p = this.problems[Number(arg)]; if (p.segment !== undefined) { this.mode = 'segment'; this.sel = { sides: [[p.segment, 0]], points: [], entity: null }; this.show(); this.flyTo(); } }
	}
	// Another level: one of the undermine mission's (or a new one, by a name that isn't there yet).
	async _open() {
		const names = (await this._names()).map(n => n.split('/')[1]);
		const name = this.win.prompt(`Open which level of the undermine mission? A new name starts a new level.\n${names.join(', ')}`, names[0] ?? 'level01')?.trim().toLowerCase();
		if (name && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) location.hash = `#edit&level=undermine/${name}`;
		else if (name) this.say('a level\'s name: letters, digits, - and _');
	}
	// The undermine mission's levels: those saved, if the key's known here, and those its files name.
	async _names() {
		const listed = localStorage.getItem(KEY_AT) ? await fetch('levels/list', { headers: { 'X-Editor-Key': localStorage.getItem(KEY_AT) } }).then(r => r.ok ? r.json() : []).catch(() => []) : [];
		const m = await missionData('undermine').catch(() => ({ levels: [] }));
		return [...new Set([...listed.map(l => `undermine/${l.name}`), ...m.levels, ...Object.keys(this.draft?.campaign?.levels ?? {}), this.name.startsWith('undermine/') ? this.name : []].flat())].sort();
	}

	// A field of forms.js's changed: its value, as what its data-as says it is, goes where its data-at says.
	async _put(el) {
		const { at, as, on, off, make } = el.dataset, table = el.dataset.new, v = el.value.trim();
		if (table) {
			if (!v) return;
			if (!/^[\w:./-]{1,60}$/.test(v)) return this.say('an id: letters, digits, _ - . : and /');
			if (this.draft._table(table)[v]) return this.say(`there's a ${v} already`);
			this.unfolded.add(`${table}|${v}`);
			put(this.draft, `${table}|${v}`, JSON.parse(make));
			el.value = '';
			return this.done(`add ${v}`);
		}
		const json = x => x ? JSON.parse(x) : undefined;
		let value = as === 'tick' ? json(el.checked ? on : off) : as === 'json' ? json(el.value) : as === 'list' ? v.split(',').map(x => x.trim()).filter(Boolean) : as === 'num' && v ? Number(v) : v || undefined;
		if (as === 'num' && Number.isNaN(value)) { this.say(`${v} isn't a number`); el.value = el.defaultValue; return; }
		// A transport starts out going to the pad that comes back here, or to that level's start.
		if (at.endsWith('|transport') && value && value.segment === undefined) {
			const there = await levelData(this._fullName(value.to)).catch(() => null);
			const pad = Object.entries(there?.segments ?? {}).find(([, S]) => S.transport && this._fullName(S.transport.to) === this.name)?.[0] ?? Object.values(there?.entities ?? {}).find(x => x.start)?.segment;
			if (pad !== undefined) value = { ...value, segment: Number(pad) };
		}
		put(this.draft, at, value, this._also(at));
		return this.done(`set ${at.split('|').filter(k => !/^\d+$/.test(k)).pop()}`);
	}
	// The rest of what's picked, which a change to one of them is for too.
	_also(at) {
		const table = at.split('|')[0], sides = this.sel.sides;
		return table === 'segments' ? [...new Set(sides.map(a => a[0]))] : table === 'sides' ? sides.map(a => a.join('/')) : [];
	}

	// ---------------------------------------------------------------- the level running
	// While it's played, four times a second: the gameplay's variables and the
	// ship's things, there to be changed. (A field's left alone while it's typed in.)
	_running() {
		const q = sel => this.root.querySelector(sel), { room, game } = this.app, g = room.gameplay, s = game.player;
		q('#edLog').innerHTML = this.log.join('\n');
		if (this.app.game.state === 'edit') { q('#edLive').innerHTML = '<small>While the level is played, with these panels undocked: its variables and what the ship has.</small>'; this.livesIn = null; return; }
		if (!g || !room.level) return;
		const vars = Object.entries(g.campaign.variables), items = Object.entries(g.campaign.inventory), me = s.id;
		if (this.livesIn !== g.campaign) {
			this.livesIn = g.campaign;
			const field = (at, d) => d.type === 'boolean' || d.type === 'enum' ? `<select data-live="${esc(at)}">${(d.values ?? [true, false]).map(v => `<option>${esc(v)}</option>`).join('')}</select>` : `<input type="text" data-live="${esc(at)}">`;
			q('#edLive').innerHTML = `<div id="edAt"></div><h3>VARIABLES</h3>${vars.map(([id, d]) => `<div class="line">${field(`var ${id}`, d)} ${esc(id)}${d.type === 'timer' ? ' <small>seconds left</small>' : ''}</div>`).join('')}<h3>THE SHIP HAS</h3>${items.map(([id, t]) => `<div class="line">${field(`inv ${id}`, t)} ${esc((t.name ?? id).toLowerCase())}</div>`).join('')}`;
		}
		q('#edAt').textContent = `${room.name}, segment ${room.level.segments[s.segment]?.key ?? 'none'}, ${clock(Math.floor(g.clock))}`;
		for (const el of q('#edLive').querySelectorAll('[data-live]')) {
			if (el === el.ownerDocument.activeElement) continue;
			const [what, id] = el.dataset.live.split(' '), v = what === 'inv' ? s.inventory.get(id) ?? 0 : g.get(id, me);
			el.value = what === 'var' && g.def(id).type === 'timer' ? Math.max(0, Math.ceil(v - g.clock)) : v;
		}
	}
	_poke(live, text) {
		const [what, id] = live.split(' '), { room, game } = this.app, g = room.gameplay, s = game.player, n = Number(text);
		if (what === 'inv') { if (n > 0) s.inventory.set(id, n); else s.inventory.delete(id); recompute(s, g.campaign); }
		else if (g.def(id).type === 'timer') g.setTimer(id, n, s.id);
		else g.set(id, { boolean: text === 'true', number: n }[g.def(id).type] ?? text, s.id);
	}
	// An event that ran handlers (gameplay.js trace): what it was, who did it, and how far each handler got.
	traced({ event, occ, handlers }) {
		const where = occ.instance != null ? ` ${esc(occ.objectType ?? '')} (${occ.instance})` : occ.side !== undefined ? ` ${occ.segment}/${occ.side}` : occ.message ? ` ${esc(occ.message)}: ${esc(occ.option)}` : occ.timer ? ` ${esc(occ.timer)}` : '';
		const did = handlers.map(h => `   ${h.actions.map(a => esc(a.note ?? a.do)).join(', ')}${h.stopped ? ' <small>(no further)</small>' : ''}`);
		this.log.unshift(`<b>${clock(Math.floor(this.app.room.gameplay.clock))} ${event}</b>${where}${occ.player == null ? ' <small>nobody\'s doing</small>' : ''}\n${did.join('\n')}`);
		this.log.length = Math.min(this.log.length, LINES);
	}

	// A form's field changed.
	_set(field, value) {
		const L = this.level, d = this.draft, s = this.sel, c = this.cur, n = Number(value);
		const segs = [...new Set(s.sides.map(a => a[0]))], e = L.entities[s.entity];
		const id = c && portalsBySide(L).get(c.join('/')), p = L.portals[id];
		const tidy = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== false && !(v && typeof v === 'object' && !Object.keys(v).length)));
		// The opening's barrier with `change` made.
		const barrier = change => {
			const b = tidy({ ...p.barrier, ...change });
			if (!b.type) return ops.setBarrier(d, id, null);
			if (b.type === 'door' || b.type === 'blastable') b.clip ??= b.type === 'door' ? 1 : 0; else delete b.clip;
			if (b.type === 'blastable') b.hp ??= 100;
			ops.setBarrier(d, id, b);
		};
		if (field.startsWith('gen.')) { if (Number.isFinite(n) && value !== '') this.gen[field.slice(4)] = n; return this.show(); }
		if (field === 'title') d.set('', 'name', value.trim());
		else if (field === 'grid') { this.grid = n; return this.show(); }
		else if (field === 'length') { if (n > 0) this.length = n; return this.show(); }
		else if (field === 'rock') { this.rock = value; return this.rebuild(); }
		else if (field === 'headlight') { this.headlight = value; this.app.headlight.intensity = value ? this.beam : 0; return; }
		else if (field === 'lamps') { if (n >= 0) d.set('settings', 'lamps', n); }
		else if (field === 'baked') d.set('settings', 'baked', value || undefined);
		else if (field === 'kind' || field === 'fill') for (const seg of segs) d.set('segments', seg, tidy({ ...L.segments[seg], [field]: value }));
		else if (field === 'round') { if (n >= 0) for (const seg of segs) d.set('segments', seg, tidy({ ...L.segments[seg], round: n || undefined })); }
		else if (field === 'robots') for (const seg of segs) d.set('segments', seg, { ...L.segments[seg], robots: value.split(/[ ,]+/).filter(Boolean).map(Number).filter(Number.isInteger) });
		else if (field === 'light') { if (n >= 0 && n <= 1) ops.setLight(d, s.sides, n); }
		else if (field === 'lamp') { if (n >= 0) ops.setLamp(d, s.sides, n); }
		else if (field === 'exit') ops.setExit(d, c, value);
		else if (field === 'barrier') barrier({ type: value });
		else if (field === 'clip' || field === 'hp') barrier({ [field]: n });
		else if (field === 'auto') barrier({ auto: value });
		else if (field === 'reactorOpens') {
			// Held open by reactorDown, a variable the reactor's destruction sets.
			const hold = (p.barrier?.hold ?? []).filter(x => x.var !== 'reactorDown').concat(value ? [{ var: 'reactorDown', is: '==', value: true }] : []);
			barrier({ hold: hold.length ? hold : undefined });
			if (value) {
				if (!this.campaign.variables.reactorDown && !L.variables.reactorDown) d.set('variables', 'reactorDown', { type: 'boolean' });
				const sets = h => h.some(a => a.do === 'set' && a.var === 'reactorDown');
				const [rid, r] = Object.entries(L.entities).find(([, x]) => x.reactor) ?? [];
				if (rid !== undefined && !(r.on?.destroyed ?? []).some(sets)) d.set('entities', rid, { ...r, on: { ...r.on, destroyed: [...r.on?.destroyed ?? [], [{ do: 'set', var: 'reactorDown', value: true }]] } });
				else if (rid === undefined && !(L.settings.onReactorDown ?? []).some(sets)) d.set('settings', 'onReactorDown', [...L.settings.onReactorDown ?? [], [{ do: 'set', var: 'reactorDown', value: true }]]);
			}
		}
		else if (/^v[012]$/.test(field) && Number.isFinite(n)) { const v = s.points.at(-1); d.set('vertices', v, L.vertices[v].map((x, i) => i === Number(field[1]) ? n : x)); }
		else if (/^at[012]$/.test(field) && Number.isFinite(n)) d.set('entities', s.entity, { ...e, at: e.at.map((x, i) => i === Number(field[2]) ? n : x) });
		else if (field === 'robot') d.set('entities', s.entity, { ...e, robot: { ...e.robot, id: n } });
		else if (field === 'behavior') d.set('entities', s.entity, { ...e, robot: { ...e.robot, behavior: value } });
		else if (field === 'powerup') d.set('entities', s.entity, { ...e, powerup: { id: n } });
		else if (field.startsWith('light') && e?.light) d.set('entities', s.entity, { ...e, light: { ...e.light, [field.slice(5).toLowerCase()]: field === 'lightColor' ? value.trim() : n } });
		return this.done(`set ${field}`);
	}
}
