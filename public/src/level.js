// A level as its designer made it: assets/missions/<mission>/<name>.level.json,
// written by the editor (edit/) and by the converter from .rdl files
// (edit/rdl.js). compile.js makes the level the game runs from it. A level is
// one region of its mission's campaign (campaign.js).
//
// Every record has an id that stays its own for good (a number, the key it's
// kept under); `last` is the highest ever given, so none comes back. Right
// handed, y up; a texture is usually 20 units across; UVs run down the image.
//
//   name      its title (the file's first lines hold it: data.js levelTitle)
//   settings  { fog: { color, density, most, regions: [{ entrances: [[segment, side]], color, density, most }] } (fog.js),
//               lamps: the light its glowing textures give off, times this (1 if not given), baked: its sides'
//               light has the lamps' in it already (one made from an .rdl) } (lights.js);
//               onReactorDown: handlers for a boss level with no reactor entity (from an old file)
//   vertices  id -> [x, y, z]
//   segments  id -> { v: its 8 corners (vertex ids; SIDE_VERTS says which are each side's),
//               sides: 6 of { layers: [{ m: texture, uv: [[u, v] x 4] }, the overlay's the same],
//                 light: [at each corner: what it has besides its lights' (lights.js)], lamp: its
//                 glowing texture's light, times this (0: it gives none), noise: { amplitude, frequency } instead of
//                 its texture's (null: none) }, or null where nothing is ever drawn (an opening),
//               kind: 'energy' | 'reactor' | 'matcen', robots: [the robot ids a matcen makes],
//               active: a matcen's shared condition (false: never; absent: on),
//               fill: the rock it's full of till it's blasted (its texture: rock.js ROCK),
//               round: its corners rounded, the curve's radius in units (noise.js),
//               hazard: { type: a campaign damage type, rate: shield damage per second,
//                 when: shared conditions (absent: always on) },
//               resource: { type: 'energy' | 'shields', rate: units per second, + or - },
//               limit: ships in it fly at most this fast (units/s),
//               transport: { to: 'mission/level', segment: the arrival segment's id there,
//                 side: of that segment, the way to face on arrival (absent: into the region) } }
//   portals   id -> { a: [segment, side], b: [segment, side] }: the two are one opening, or
//               { a, exit: true }: the mine's exit. With barrier: { type: 'door' | 'blastable' |
//               'illusion' | 'closed' | 'forcefield' (doors.js), clip (gamedata.json wall_anims), hp, auto: it
//               closes again, off: an illusion not shown at first,
//               access: conditions on who may open it (absent: anyone),
//               hold: shared conditions that force it open while true,
//               mech: { bump, shot }: its ordinary activations (absent: both),
//               shownWhen: an illusion's shared visibility condition,
//               a, b: as met from that end { hidden: not drawn from there } }. It's drawn with its sides' layers.
//               A forcefield blocks everything while closed, has no mechanisms, and follows `hold`.
//   entities  id -> { at, up, forward, segment (where it goes if `at` is in none), and what it is:
//               start: {} (the first is the ship's) | reactor: {} | hostage: { size } | powerup: { id } |
//               light: { color: '#ffd9a0', power, range: units } (lights.js) |
//               robot: { id, behavior: 'still' | 'normal' | 'run' | 'station', station: segment,
//               contains: { type: 'powerup' | 'robot', id, count } } |
//               object: { id: a campaign object type (terminals, cargo, switches...) };
//               on: { hit, contact, destroyed, collected }: each a list of handlers (gameplay.js),
//               contactOthers: OnContact fires for non-player contact too (default player bumps only),
//               automap: whether it ordinarily shows on the automap (per placement) }
//   sides     "segment/side" -> { crossed: handlers for SideCrossed out through it,
//               others: non-player objects cross it too (default false),
//               hit: handlers for a shot hitting it (a wall switch),
//               checkpoint: crossing it sets the player's checkpoint,
//               exit: 'normal' | 'secret': crossing it leaves the region (the classic exit),
//               alt: { m: the wall's other texture, when: shared conditions } }
//   variables region-declared shared variables: id -> { type: 'boolean' | 'number' |
//               'enum' | 'timer', initial, min, max, values, name, expired: a
//               timer's handlers, run when it runs out } — the campaign
//               dictionary's shape, always shared scope (campaign.js owns the rest)
//   volumes, groups   none yet
//
// A handler is an ordered list of actions and a condition list a conjunction
// (gameplay.js has both shapes). Version 1 files (an `events` table, locked
// and keyed doors) are brought up to this in memory when opened.
//
// Pure JS, so it loads in node.
export const FORMAT = 'undermine-level', VERSION = 2;
export const TABLES = ['vertices', 'segments', 'portals', 'entities', 'sides', 'variables', 'volumes', 'groups'];

// Corner indices of each side, in the segment's 8 corners.
export const SIDE_VERTS = [
	[7, 6, 2, 3], // left
	[0, 4, 7, 3], // top
	[0, 1, 5, 4], // right
	[2, 6, 5, 1], // bottom
	[4, 5, 6, 7], // back
	[3, 2, 1, 0], // front
];
export const SIDE_NAMES = ['left', 'top', 'right', 'bottom', 'back', 'front'];
export const OPPOSITE = [2, 3, 0, 1, 5, 4];

// What a segment may be (its kind; SEG_BLAST: one with a fill).
export const SEG_ENERGY = 'energy', SEG_BLAST = 'rock', SEG_REACTOR = 'reactor', SEG_ROBOTMAKER = 'matcen';
export const BARRIERS = ['door', 'blastable', 'closed', 'illusion', 'forcefield']; // (a door's sides may differ: the first of these any has)

export const emptyLevel = (name = 'Untitled') => ({ format: FORMAT, version: VERSION, name, last: 0, settings: {}, ...Object.fromEntries(TABLES.map(t => [t, {}])) });

// A record's id is a number; the tables' keys are strings, in order (as JavaScript keeps whole-number keys).
export const ids = table => Object.keys(table).map(Number);
export const newId = level => ++level.last;

// A level read from a file, as it is now: one of an older version is brought up to date here.
export function opened(level) {
	if (level?.format !== FORMAT) throw new Error('not a level file');
	if (!(level.version <= VERSION)) throw new Error(`a level of version ${level.version}: this game reads up to ${VERSION}`);
	for (const t of TABLES) level[t] ??= {};
	level.settings ??= {};
	if (level.version < 2) upgradeLevel(level);
	return level;
}

// The file's text: a record a line, so a change shows as its own lines.
export function stringify(level) {
	const line = JSON.stringify;
	const head = [`"format": ${line(FORMAT)}`, `"version": ${VERSION}`, `"name": ${line(level.name ?? '')}`, `"last": ${level.last}`, `"settings": ${line(level.settings ?? {})}`];
	const tables = TABLES.map(t => `"${t}": {\n${Object.entries(level[t] ?? {}).map(([id, r]) => `"${id}": ${line(r)}`).join(',\n')}\n}`);
	return `{\n${[...head, ...tables].join(',\n')}\n}\n`;
}

// Side `k` of segment `s` (a record): its four corners' places.
export const sideCorners = (level, s, k) => SIDE_VERTS[k].map(i => level.vertices[s.v[i]]);

// The portal on each side that has one: 'segment/side' -> its id.
export function portalsBySide(level) {
	const at = new Map();
	for (const [id, p] of Object.entries(level.portals)) for (const end of [p.a, p.b]) if (end) at.set(end.join('/'), Number(id));
	return at;
}

// ---------------------------------------------------------------- version 1
// The old gameplay: an `events` table (fired by flying out through a side,
// shooting it, or the reactor's destruction; actions open doors, show and
// hide illusions, start matcens, hurt or drain the ship, or end the level),
// and doors locked outright or by key. It becomes the declarative kind:
// shared variables the handlers write, doors held open by them, matcens
// enabled by them, keys as inventory access conditions, and exits as side
// metadata.
function upgradeLevel(level) {
	level.version = VERSION;
	const events = Object.entries(level.events ?? {});
	delete level.events;
	const vars = level.variables, P = level.portals;
	const side = at => level.sides[at.join('/')] ??= {};
	const conds = v => v.endsWith(':t') ? [{ timer: v, active: true }] : [{ var: v, is: '==', value: true }];

	// One variable per door: a bool holds it open for good; only a door that
	// closes again (auto), never opened "to stay", takes a 5-second timer, so
	// the trigger's opening closes behind the ship as it used to.
	const doorNeeds = new Map(); // portal id -> 'bool' | 'timer'
	for (const [, e] of events) for (const a of e.actions ?? []) {
		if (a.do !== 'open') continue;
		for (const pid of a.portals ?? []) {
			if (P[pid]?.barrier?.type !== 'door') continue;
			const want = P[pid].barrier.auto && !a.stay ? 'timer' : 'bool';
			if (want === 'bool' || !doorNeeds.has(pid)) doorNeeds.set(pid, doorNeeds.get(pid) === 'bool' ? 'bool' : want);
		}
	}
	const doorVar = pid => {
		const timer = doorNeeds.get(pid) === 'timer', id = `door${pid}${timer ? ':t' : ''}`;
		if (!vars[id]) {
			vars[id] = timer ? { type: 'timer' } : { type: 'boolean' };
			const b = P[pid].barrier;
			b.hold = [...b.hold ?? [], ...conds(id)];
		}
		return id;
	};
	const illusionVar = pid => {
		const id = `ill${pid}`, b = P[pid].barrier;
		if (!vars[id]) {
			vars[id] = { type: 'boolean', initial: !b.off };
			b.shownWhen = conds(id);
			delete b.off;
		}
		return id;
	};
	const matcenVar = seg => {
		const id = `mc${seg}`;
		if (!vars[id]) {
			vars[id] = { type: 'boolean' };
			level.segments[seg].active = conds(id);
		}
		return id;
	};

	for (const [key, e] of events) {
		const actions = [];
		if (e.once) {
			vars[`ev${key}done`] = { type: 'boolean' };
			actions.push({ do: 'require', if: [{ var: `ev${key}done`, is: '==', value: false }] }, { do: 'set', var: `ev${key}done`, value: true });
		}
		let exit = null;
		for (const a of e.actions ?? []) {
			if (a.do === 'open') for (const pid of a.portals ?? []) {
				if (P[pid]?.barrier?.type !== 'door') continue;
				const v = doorVar(pid);
				actions.push(doorNeeds.get(pid) === 'timer' ? { do: 'timer', var: v, seconds: 5 } : { do: 'set', var: v, value: true });
			}
			else if (a.do === 'show' || a.do === 'hide') for (const pid of a.portals ?? []) {
				if (P[pid]?.barrier?.type !== 'illusion') continue;
				actions.push({ do: 'set', var: illusionVar(pid), value: a.do === 'show' });
			}
			else if (a.do === 'matcen') for (const seg of a.segments ?? []) {
				if (level.segments[seg]?.kind !== 'matcen') continue;
				actions.push({ do: 'set', var: matcenVar(seg), value: true });
			}
			else if (a.do === 'damage') actions.push({ do: 'shields', by: -Math.abs(a.amount || 0) });
			else if (a.do === 'drain') actions.push({ do: 'energy', by: -Math.abs(a.amount || 0) });
			else if (a.do === 'exit') exit = 'normal';
			else if (a.do === 'secretExit') exit = 'secret';
		}
		const real = actions.length > (e.once ? 2 : 0) ? [actions] : [];
		if (e.on === 'side' && Array.isArray(e.side)) {
			const s = side(e.side);
			if (exit) s.exit = exit;
			if (!real.length) continue;
			// An opening's event fired on flying out through it; a wall's on a shot.
			const opening = [...Object.values(P)].some(p => [p.a, p.b].some(end => end && end[0] === e.side[0] && end[1] === e.side[1] && !p.exit));
			const slot = opening ? 'crossed' : 'hit';
			s[slot] = [...s[slot] ?? [], ...real];
		} else if (e.on === 'reactor' && real.length) {
			// Onto the reactor's own OnDestroyed; a boss level keeps them in
			// settings (its last boss counts as the reactor).
			const [rid] = Object.entries(level.entities).find(([, x]) => x.reactor) ?? [];
			if (rid !== undefined) {
				const r = level.entities[rid];
				r.on = { ...r.on, destroyed: [...r.on?.destroyed ?? [], ...real] };
			} else level.settings.onReactorDown = [...level.settings.onReactorDown ?? [], ...real];
		}
	}

	// A matcen no trigger ever started never runs.
	for (const s of Object.values(level.segments)) if (s.kind === 'matcen' && s.active === undefined) s.active = false;

	// Locked doors could only be opened by their trigger; keys become what the
	// opener must hold. Either end's rule now covers the whole door. Another
	// barrier kind never opened by itself, so its lock meant nothing.
	const KEY_TYPES = { blue: 'key_blue', red: 'key_red', gold: 'key_gold' };
	for (const p of Object.values(P)) {
		const b = p.barrier;
		if (!b) continue;
		const ends = [b.a, b.b].filter(Boolean);
		if (b.type === 'door') {
			const keys = [...new Set(ends.flatMap(end => end.keys ?? []))];
			if (keys.length) b.access = [...b.access ?? [], ...keys.map(k => ({ inv: KEY_TYPES[k] ?? k, is: '>=', value: 1 }))];
			if (ends.some(end => end.locked)) b.mech = { bump: false, shot: false };
		}
		for (const end of ends) { delete end.locked; delete end.keys; }
		for (const k of ['a', 'b']) if (b[k] && !Object.keys(b[k]).length) delete b[k];
	}
}
