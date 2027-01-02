// Levels in the old .rdl format (the "LVLP" files DEVIL and similar editors
// wrote), made into this game's own (level.js): the editor's import, and
// utils/rdl2level.mjs. The game itself doesn't read them.
//
// Pure JS (takes an ArrayBuffer) so it runs in node.
import { SIDE_VERTS, BARRIERS, emptyLevel, opened } from '../level.js';
import { KEYS } from '../levelutil.js';

const FIX = 65536;

// Object types in the objects table.
export const OBJ_ROBOT = 2, OBJ_HOSTAGE = 3, OBJ_PLAYER = 4, OBJ_POWERUP = 7, OBJ_REACTOR = 9;

// An object's contains, if it carries powerups or robots.
const carried = c => (c && c.count > 0 && (c.type === OBJ_POWERUP || c.type === OBJ_ROBOT)
	? { type: c.type === OBJ_ROBOT ? 'robot' : 'powerup', id: c.id, count: c.count } : null);

export function parseRdl(buffer) {
	const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
	const sig = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
	if (sig !== 'LVLP') throw new Error(`not an RDL file (signature "${sig}")`);
	const mineOffset = dv.getInt32(8, true);
	const gameOffset = dv.getInt32(12, true);

	let p = mineOffset;
	const u8 = () => dv.getUint8(p++);
	const s16 = () => { const v = dv.getInt16(p, true); p += 2; return v; };
	const u16 = () => { const v = dv.getUint16(p, true); p += 2; return v; };
	const fix = () => { const v = dv.getInt32(p, true); p += 4; return v / FIX; };

	u8(); // version: usually 0, but some editors wrote 7; the layout is the same
	const numVerts = u16();
	const numSegs = u16();

	const verts = [];
	for (let i = 0; i < numVerts; i++) verts.push([fix(), fix(), fix()]);

	const segments = [];
	for (let si = 0; si < numSegs; si++) {
		const childMask = u8();
		const children = [];
		for (let k = 0; k < 6; k++) children.push(childMask & (1 << k) ? s16() : -1);
		const sv = [];
		for (let k = 0; k < 8; k++) sv.push(u16());
		let special = null;
		if (childMask & (1 << 6)) special = { type: u8(), matcen: u8(), value: s16() };
		u16();                                       // static light
		const wallMask = u8();
		const wallNums = [];
		for (let k = 0; k < 6; k++) wallNums.push(wallMask & (1 << k) ? u8() : 255);

		const sides = [];
		for (let k = 0; k < 6; k++) {
			const hasWall = wallNums[k] !== 255;
			const side = {
				open: children[k] >= 0,
				exit: children[k] === -2, // the level's exit; no geometry behind it
				texture: null,
				corners: SIDE_VERTS[k].map(i => verts[sv[i]]),
			};
			// Texture data is stored for sides with no child (-1) or with a wall.
			if (children[k] === -1 || hasWall) {
				const t = u16();
				side.tmap = t & 0x7fff;
				if (t & 0x8000) {
					const t2 = u16();
					side.tmap2 = t2 & 0x3fff;     // overlay texture id
					side.tmap2Rot = t2 >> 14;     // overlay rotation, quarter turns
				}
				const uvs = [], light = [];
				for (let c = 0; c < 4; c++) {
					uvs.push([s16() * 32 / FIX, s16() * 32 / FIX]);
					light.push(u16() * 2 / FIX);
				}
				side.uvs = uvs;
				side.light = light;
				side.texture = String(side.tmap);
			}
			sides.push(side);
		}
		segments.push({ sides, children, special, v: sv });
	}
	if (p !== gameOffset) throw new Error(`mine data ended at ${p}, expected game data at ${gameOffset}`);

	// Game data: file info header, then tables at absolute offsets.
	const game = { start: null, walls: [], objects: [], triggers: [], reactorLinks: [], matcens: [], title: '' };
	p = gameOffset;
	if (u16() === 0x6705) {
		const gameVersion = u16();
		// The level's name follows the file info (from version 14), ending with a 0.
		for (let at = gameOffset + dv.getInt32(gameOffset + 4, true); gameVersion >= 14 && at < dv.byteLength && dv.getUint8(at); at++) game.title += String.fromCharCode(dv.getUint8(at));
		p = gameOffset + 27; // signature, version, size, mine filename[15], level
		const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
		i32(); i32();                                  // player info offset, size
		const objOffset = i32(), objCount = i32(); i32();
		const wallOffset = i32(), wallCount = i32(), wallSize = i32();
		i32(); i32(); i32();                           // doors (unused by D1 levels)
		const trigOffset = i32(), trigCount = i32(), trigSize = i32();
		i32(); i32(); i32();                           // links
		const ctrlOffset = i32(), ctrlCount = i32(); i32();
		const matcenOffset = i32(), matcenCount = i32(), matcenSize = i32();
		p = objOffset;
		for (let i = 0; i < objCount; i++) game.objects.push(readObject(gameVersion));
		game.objectsEnd = p;
		game.wallOffset = wallOffset;
		const player = game.objects.find(o => o.type === OBJ_PLAYER);
		if (player) game.start = { segment: player.segment, position: player.position, orient: player.orient };
		// Walls: segment, side, hit points, linked wall, type, flags, state,
		// trigger, animation (wall_anims in gamedata.json), keys.
		for (let i = 0; i < wallCount; i++) {
			p = wallOffset + i * wallSize;
			game.walls.push({
				segment: dv.getInt32(p, true), side: dv.getInt32(p + 4, true),
				hp: dv.getInt32(p + 8, true) / FIX,
				type: dv.getUint8(p + 16), flags: dv.getUint8(p + 17),
				trigger: dv.getInt8(p + 19), clip: dv.getInt8(p + 20), keys: dv.getUint8(p + 21),
			});
		}
		// Triggers: type, flags, value, time, link count, then up to 10
		// segments and 10 sides.
		for (let i = 0; i < trigCount; i++) {
			p = trigOffset + i * trigSize;
			const n = dv.getInt16(p + 12, true), links = [];
			for (let k = 0; k < n && k < 10; k++) links.push([dv.getInt16(p + 14 + k * 2, true), dv.getInt16(p + 34 + k * 2, true)]);
			game.triggers.push({ flags: dv.getInt16(p + 1, true), value: dv.getInt32(p + 3, true) / FIX, links });
		}
		// Reactor triggers: sides opened when the reactor is destroyed.
		if (ctrlCount > 0) {
			p = ctrlOffset;
			const n = dv.getInt16(p, true);
			for (let k = 0; k < n && k < 10; k++) game.reactorLinks.push([dv.getInt16(p + 2 + k * 2, true), dv.getInt16(p + 22 + k * 2, true)]);
		}
		// Materialization centres: the robot ids each makes (a bit per robot
		// id; a 20-byte record has a second word for ids 32-63).
		for (let i = 0; i < matcenCount; i++) {
			p = matcenOffset + i * matcenSize;
			const words = matcenSize >= 20 ? 2 : 1, robots = [];
			for (let w = 0; w < words; w++) {
				const bits = dv.getUint32(p + w * 4, true);
				for (let b = 0; b < 32; b++) if (bits & (1 << b)) robots.push(w * 32 + b);
			}
			game.matcens.push({ robots });
		}
	}

	// One object record. Records vary in size with their movement, control
	// and render types, so every field is stepped over even when unused.
	function readObject(gameVersion) {
		const type = u8(), id = u8(), control = u8(), movement = u8(), render = u8();
		u8();                                          // flags
		const segment = s16();
		const position = [fix(), fix(), fix()];
		const orient = [];
		for (let k = 0; k < 9; k++) orient.push(fix());
		const size = fix();
		p += 4 + 12;                                   // shields, last position
		const contains = { type: u8(), id: u8(), count: u8() };
		if (movement === 1) p += 64;                   // physics
		else if (movement === 3) p += 12;              // spinning
		// AI: behavior (BEHAVIORS), 11 flag bytes, then the hide segment
		// (a station robot's station), hide index, path length, path index
		// and, before version 26, the path's start and end segments.
		let behavior = null, hideSegment = -1;
		if (control === 1) {
			behavior = dv.getUint8(p);
			hideSegment = dv.getInt16(p + 12, true);
			p += 20 + (gameVersion <= 25 ? 4 : 0);
		}
		else if (control === 2) p += 10;               // explosion
		else if (control === 9) p += 8;                // weapon
		else if (control === 14) p += 4;               // light
		else if (control === 13 && gameVersion >= 25) p += 4; // powerup count
		if (render === 1 || render === 6) p += 72;     // polygon model
		else if (render === 2 || render === 4 || render === 5 || render === 7) p += 9; // vclip
		return { type, id, segment, position, orient, size, contains, behavior, hideSegment };
	}

	return { verts, segments, title: game.title.trim(), start: game.start, walls: game.walls, objects: game.objects, objectsEnd: game.objectsEnd, wallOffset: game.wallOffset,
		triggers: game.triggers, reactorLinks: game.reactorLinks, matcens: game.matcens };
}

// What the file's numbers mean. Robot behaviors, by the AI's behavior byte:
// any other is normal (0: not set; hide, 0x82, and path, 0x84, which no level uses).
const BEHAVIORS = { 0x80: 'still', 0x83: 'run', 0x85: 'station' };
const OBJ_COOP = 14;
const WALL_TYPES = ['none', 'blastable', 'door', 'illusion', 'open', 'closed'];
const WALL_LOCKED = 8, WALL_AUTO = 16, WALL_ILLUSION_OFF = 32;
const KEY_BITS = { blue: 2, red: 4, gold: 8 };
// Segment types. (2, a repair centre, was never used by the original or any
// level of its: ours, a blastable segment, marked for what opens it by an
// illusion wall of that rock's texture on one of its openings.)
export const SEG_ENERGY = 1, SEG_BLAST = 2, SEG_REACTOR = 3, SEG_ROBOTMAKER = 4;
const KINDS = { [SEG_ENERGY]: 'energy', [SEG_REACTOR]: 'reactor', [SEG_ROBOTMAKER]: 'matcen' };
const TRIG_DOORS = 1, TRIG_SHIELD_DAMAGE = 2, TRIG_ENERGY_DRAIN = 4, TRIG_EXIT = 8, TRIG_ON = 16,
	TRIG_ONE_SHOT = 32, TRIG_MATCEN = 64, TRIG_ILLUSION_OFF = 128, TRIG_SECRET_EXIT = 256, TRIG_ILLUSION_ON = 512;

// An overlay's UVs: the wall's, the image turned by `rot` quarter turns (V down the image), as the old editors laid it.
function turned([u, v], rot) {
	switch (rot & 3) {
		case 1: return [-v, u];
		case 2: return [-u, -v];
		case 3: return [v, -u];
		default: return [u, v];
	}
}

// The level (level.js) a parsed file makes, and what didn't carry over:
// { level, warnings }. Records keep the file's numbers as their ids (segment
// 7 is segment 7). The file's coordinates are left-handed: X is mirrored.
// nameFor(id): a texture's name (data.js textureTable); rocks: the textures
// that are blastable rock (rock.js ROCK).
export function rdlToLevel(rdl, { nameFor = id => String(id), rocks = new Set() } = {}) {
	const level = emptyLevel(rdl.title || 'Untitled'), warnings = [];
	// The conversion writes the version 1 vocabulary (triggers as events,
	// locked and keyed doors); opened() below brings it up to date.
	level.version = 1;
	level.events = {};
	level.settings.baked = true; // (its corners' light has its lamps' in it: lights.js)
	const mirror = c => [-c[0], c[1], c[2]], round = x => Math.round(x * 1e4) / 1e4;
	rdl.segments.forEach((seg, si) => {
		for (const i of seg.v) level.vertices[i] ??= mirror(rdl.verts[i]);
		const s = level.segments[si] = {
			v: seg.v,
			sides: seg.sides.map(side => side.tmap == null ? null : {
				layers: [{ m: nameFor(side.tmap), uv: side.uvs }, ...side.tmap2 ? [{ m: nameFor(side.tmap2), uv: side.uvs.map(t => turned(t, side.tmap2Rot)) }] : []],
				light: side.light.map(round),
			}),
		};
		const type = seg.special?.type || 0;
		if (KINDS[type]) s.kind = KINDS[type];
		else if (type && type !== SEG_BLAST) warnings.push(`segment ${si}: type ${type} isn't known; an ordinary segment`);
		if (type === SEG_ROBOTMAKER) s.robots = rdl.matcens?.[seg.special.matcen]?.robots ?? [];
	});

	// One portal for each two open sides with the same corners; the exit's.
	const sideKey = side => side.corners.map(c => c.map(v => Math.round(v * 100)).join(',')).sort().join('|');
	const open = new Map(), portalAt = new Map(); // 'segment/side' -> its portal's id
	let last = 0;
	rdl.segments.forEach((seg, si) => seg.sides.forEach((side, k) => {
		if (side.exit) level.portals[++last] = { a: [si, k], exit: true };
		if (side.open) open.set(sideKey(side), [...open.get(sideKey(side)) ?? [], [si, k]]);
	}));
	for (const list of open.values()) {
		if (list.length !== 2) { warnings.push(`open side(s) ${list.map(e => e.join('/')).join(' ')} matched ${list.length - 1} other(s); made a wall`); continue; }
		level.portals[++last] = { a: list[0], b: list[1] };
		for (const e of list) portalAt.set(e.join('/'), last);
	}

	// Wall records: doors and the like, a record for each side of an opening,
	// become its portal's barrier. A "none" (normal) record on an opening is
	// solid and drawn, as in the original: a closed wall.
	const recs = new Map(rdl.walls.map(w => [`${w.segment}/${w.side}`, { ...w, type: (WALL_TYPES[w.type] || 'none').replace('none', 'closed') }]));
	const marks = new Map(); // blastable segment -> the textures on its openings' illusions
	for (const [at, id] of portalAt) {
		const p = level.portals[id], [si, k] = p.a, ends = [p.a, p.b].map(e => recs.get(e.join('/')));
		if (at !== p.a.join('/') || !ends.some(Boolean)) continue;
		const blast = [p.a[0], p.b[0]].filter(s => rdl.segments[s].special?.type === SEG_BLAST);
		// Drawn from an end: one with a record of a barrier's type, and textures.
		const shown = ends.map((r, i) => {
			const [s, side] = [p.a, p.b][i], textured = level.segments[s].sides[side];
			if (r && blast.length && ['illusion', 'open'].includes(r.type)) { for (const b of blast) marks.set(b, [...marks.get(b) ?? [], textured?.layers[0].m]); return false; }
			return !!r && BARRIERS.includes(r.type) && !!textured;
		});
		if (!shown.some(Boolean)) continue;
		const drawn = ends.filter((r, i) => shown[i]), type = BARRIERS.find(t => drawn.some(r => r.type === t));
		const barrier = p.barrier = { type };
		const clip = drawn.map(r => r.clip).find(c => c >= 0), hp = Math.max(...drawn.map(r => r.hp));
		if (clip !== undefined && (type === 'door' || type === 'blastable')) barrier.clip = clip;
		if (type === 'blastable' && hp > 0) barrier.hp = hp;
		if (drawn.some(r => r.flags & WALL_AUTO)) barrier.auto = true;
		if (type === 'illusion' && drawn.some(r => r.flags & WALL_ILLUSION_OFF)) barrier.off = true;
		ends.forEach((r, i) => {
			const end = {}, keys = Object.keys(KEY_BITS).filter(name => r && r.keys & KEY_BITS[name]);
			if (!shown[i]) end.hidden = true;
			else { if (r.flags & WALL_LOCKED) end.locked = true; if (keys.length) end.keys = keys; }
			if (Object.keys(end).length) barrier['ab'[i]] = end;
		});
	}
	// Blastable segments: the rock each is full of, from the mark on it or on the nearest that has one.
	for (const [si, textures] of marks) { const rock = textures.find(t => rocks.has(t)); if (rock) level.segments[si].fill = rock; }
	const spread = Object.keys(level.segments).filter(si => level.segments[si].fill);
	for (const si of spread) for (const n of rdl.segments[si].children) if (rdl.segments[n]?.special?.type === SEG_BLAST && !level.segments[n].fill) { level.segments[n].fill = level.segments[si].fill; spread.push(n); }
	const unmarked = rdl.segments.flatMap((seg, si) => seg.special?.type === SEG_BLAST && !level.segments[si].fill ? [si] : []);
	if (unmarked.length) warnings.push(`blastable, but nothing says with what (no illusion with a rock texture on an opening), so left open: segments ${unmarked.join(', ')}`);

	// Triggers, each on the side its wall record is on, and the reactor's:
	// the doors they name become their portals.
	const doorOf = ([s, k], what) => {
		const id = portalAt.get(`${s}/${k}`), b = id && level.portals[id].barrier, end = b && level.portals[id].a.join('/') === `${s}/${k}` ? b.a : b?.b;
		if (b && !end?.hidden) return [id];
		warnings.push(`${what}: no door on ${s}/${k}; left out`);
		return [];
	};
	rdl.triggers.forEach((t, i) => {
		const sides = rdl.walls.filter(w => w.trigger === i).map(w => [w.segment, w.side]), what = `trigger ${i}`, actions = [];
		const portals = on => t.flags & on ? t.links.flatMap(l => doorOf(l, what)) : [];
		if (t.flags & TRIG_DOORS) actions.push({ do: 'open', portals: portals(TRIG_DOORS) });
		if (t.flags & TRIG_ILLUSION_OFF) actions.push({ do: 'hide', portals: portals(TRIG_ILLUSION_OFF) });
		if (t.flags & TRIG_ILLUSION_ON) actions.push({ do: 'show', portals: portals(TRIG_ILLUSION_ON) });
		if (t.flags & TRIG_MATCEN) actions.push({ do: 'matcen', segments: t.links.map(l => l[0]).filter(s => level.segments[s]) });
		if (t.flags & TRIG_SHIELD_DAMAGE) actions.push({ do: 'damage', amount: t.value });
		if (t.flags & TRIG_ENERGY_DRAIN) actions.push({ do: 'drain', amount: t.value });
		if (t.flags & TRIG_EXIT) actions.push({ do: 'exit' });
		else if (t.flags & TRIG_SECRET_EXIT) actions.push({ do: 'secretExit' });
		const unknown = t.flags & ~(TRIG_DOORS | TRIG_SHIELD_DAMAGE | TRIG_ENERGY_DRAIN | TRIG_EXIT | TRIG_ON | TRIG_ONE_SHOT | TRIG_MATCEN | TRIG_ILLUSION_OFF | TRIG_SECRET_EXIT | TRIG_ILLUSION_ON);
		if (unknown) warnings.push(`${what}: flags ${unknown} aren't known; left out`);
		if (!sides.length) warnings.push(`${what} is on no wall; left out`);
		if (sides.length > 1 && t.flags & TRIG_ONE_SHOT) warnings.push(`${what} is on ${sides.length} walls: each now goes off once`);
		for (const side of sides) level.events[++last] = { on: 'side', side, ...t.flags & TRIG_ONE_SHOT ? { once: true } : {}, actions };
	});
	const reactorDoors = rdl.reactorLinks.flatMap(l => doorOf(l, 'the reactor'));
	if (reactorDoors.length) level.events[++last] = { on: 'reactor', actions: [{ do: 'open', portals: reactorDoors, stay: true }] };

	// Objects: an entity each, with the file's number.
	let reactor = false, coop = 0;
	rdl.objects.forEach((o, i) => {
		const at = { at: mirror(o.position), up: mirror(o.orient.slice(3, 6)), forward: mirror(o.orient.slice(6, 9)), segment: o.segment };
		let e;
		if (o.type === OBJ_PLAYER) e = { start: {}, ...at };
		else if (o.type === OBJ_ROBOT) {
			e = { robot: { id: o.id }, ...at };
			if (BEHAVIORS[o.behavior]) e.robot.behavior = BEHAVIORS[o.behavior];
			if (o.behavior === 0x85 && rdl.segments[o.hideSegment]) e.robot.station = o.hideSegment;
			if (carried(o.contains)) e.robot.contains = carried(o.contains);
		} else if (o.type === OBJ_HOSTAGE) e = { hostage: { size: o.size }, at: at.at, up: at.up, segment: o.segment };
		else if (o.type === OBJ_POWERUP) e = { powerup: { id: o.id }, at: at.at, segment: o.segment };
		else if (o.type === OBJ_REACTOR && !reactor) { reactor = true; e = { reactor: {}, ...at }; }
		else {
			if (o.type === OBJ_COOP) coop++;
			else warnings.push(o.type === OBJ_REACTOR ? `object ${i}: a second reactor; left out` : `object ${i}: type ${o.type} isn't known; left out`);
			return;
		}
		level.entities[i] = e;
	});
	if (coop) warnings.push(`${coop} co-op start(s) left out`);
	level.last = Math.max(last, ...['vertices', 'segments', 'entities'].map(t => Math.max(-1, ...Object.keys(level[t]).map(Number))));
	return { level: opened(level), warnings };
}
