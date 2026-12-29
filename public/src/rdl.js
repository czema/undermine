// Reader for .rdl level files (the "LVLP" format written by DEVIL and
// similar editors). rdlToLevel() turns the result into the level data
// importLevel() builds a playable level from.
//
// Pure JS (takes an ArrayBuffer) so it can be tested in node.

// Corner indices of each side, in the segment's 8 vertices.
export const SIDE_VERTS = [
	[7, 6, 2, 3], // left
	[0, 4, 7, 3], // top
	[0, 1, 5, 4], // right
	[2, 6, 5, 1], // bottom
	[4, 5, 6, 7], // back
	[3, 2, 1, 0], // front
];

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
		segments.push({ sides, children, special });
	}
	if (p !== gameOffset) throw new Error(`mine data ended at ${p}, expected game data at ${gameOffset}`);

	// Game data: file info header, then tables at absolute offsets.
	const game = { start: null, walls: [], objects: [], triggers: [], reactorLinks: [], matcens: [] };
	p = gameOffset;
	if (u16() === 0x6705) {
		const gameVersion = u16();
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

	return { segments, start: game.start, walls: game.walls, objects: game.objects, objectsEnd: game.objectsEnd, wallOffset: game.wallOffset,
		triggers: game.triggers, reactorLinks: game.reactorLinks, matcens: game.matcens };
}

// Robot behaviors, by the AI's behavior byte: how a robot placed in the level
// acts (enemies.js). Any other value is normal: 0 (not set), as in the
// original, and hide (0x82) and path (0x84), which no level uses.
export const BEHAVIORS = { 0x80: 'still', 0x81: 'normal', 0x83: 'run', 0x85: 'station' };

// Wall types in the walls table.
export const WALL_TYPES = ['none', 'blastable', 'door', 'illusion', 'open', 'closed'];
// Wall flags.
export const WALL_LOCKED = 8, WALL_AUTO = 16, WALL_ILLUSION_OFF = 32;
// The keys: their bits in a wall's keys, and their powerup ids.
export const KEYS = [{ name: 'blue', bit: 2, powerup: 4 }, { name: 'red', bit: 4, powerup: 5 }, { name: 'gold', bit: 8, powerup: 6 }];
// Segment special types. (2, a repair centre, was never used by the original
// or any level of its: ours, a blastable segment, rock.js.)
export const SEG_ENERGY = 1, SEG_BLAST = 2, SEG_REACTOR = 3, SEG_ROBOTMAKER = 4;
// Trigger flags.
export const TRIG_DOORS = 1, TRIG_SHIELD_DAMAGE = 2, TRIG_ENERGY_DRAIN = 4, TRIG_EXIT = 8,
	TRIG_ONE_SHOT = 32, TRIG_MATCEN = 64, TRIG_ILLUSION_OFF = 128, TRIG_SECRET_EXIT = 256, TRIG_ILLUSION_ON = 512;

// Converts parsed RDL data to the level structure importLevel() expects.
// The file's coordinates are left-handed; X is mirrored to make them
// right-handed. `nameFor(id)` turns texture ids into texture names (see
// textureTable() in data.js).
export function rdlToLevel(rdl, name, nameFor = id => String(id)) {
	const mirror = c => [-c[0], c[1], c[2]];
	const objects = type => (rdl.objects || []).filter(o => o.type === type);
	// An object's up and forward directions.
	const facing = o => ({ up: mirror(o.orient.slice(3, 6)), forward: mirror(o.orient.slice(6, 9)) });
	return {
		name,
		start: rdl.start ? mirror(rdl.start.position) : null,
		// The ship's start facing: its up and forward directions (null: none in the file).
		startFacing: rdl.start ? facing(rdl.start) : null,
		// Every player start, in the file's order (the first is the start
		// above): position, up and forward. For more ships.
		starts: objects(OBJ_PLAYER).map(o => ({ position: mirror(o.position), ...facing(o) })),
		// Robots placed in the level: robot id (gamedata.json's robots table),
		// segment, position, up and forward, what it carries ({ type: 'powerup' or
		// 'robot', id, count }, set in the editor; null: what its kind carries),
		// behavior (BEHAVIORS) and a station robot's station (the file's hide
		// segment, or null).
		robots: objects(OBJ_ROBOT)
			.map(o => ({
				id: o.id, segment: o.segment, position: mirror(o.position), ...facing(o), contains: carried(o.contains),
				behavior: BEHAVIORS[o.behavior] || 'normal',
				station: o.behavior === 0x85 && o.hideSegment >= 0 && o.hideSegment < rdl.segments.length ? o.hideSegment : null,
			})),
		// The reactor (the first, if a level has more): segment, position, and
		// its up and forward directions.
		reactor: objects(OBJ_REACTOR).slice(0, 1).map(o => ({ segment: o.segment, position: mirror(o.position), ...facing(o) }))[0] || null,
		// Wall records (doors and the like) by segment and side; see parseRdl.
		wallInfo: rdl.walls.map(w => ({ ...w, type: WALL_TYPES[w.type] || 'none' })),
		triggers: rdl.triggers || [],
		reactorLinks: rdl.reactorLinks || [],
		// Materialization centres (robotmaker segments): the segment, and the
		// robot ids it makes, from the matcen table entry the segment names
		// (none if it names none: 255).
		matcens: rdl.segments.map((seg, si) => [si, seg.special]).filter(([, sp]) => sp?.type === SEG_ROBOTMAKER)
			.map(([segment, sp]) => ({ segment, robots: rdl.matcens?.[sp.matcen]?.robots ?? [] })),
		// Hostages placed in the level: segment, position, size (the sprite's
		// radius) and up direction (which way up it stands).
		hostages: objects(OBJ_HOSTAGE).map(o => ({ id: o.id, segment: o.segment, position: mirror(o.position), size: o.size, up: facing(o).up })),
		// Powerups placed in the level: powerup id (gamedata.json's powerups
		// table), segment and position.
		powerups: objects(OBJ_POWERUP).map(o => ({ id: o.id, segment: o.segment, position: mirror(o.position) })),
		segments: rdl.segments.map(seg => ({
			// Segment special (SEG_ENERGY etc.), 0 for none.
			special: seg.special?.type || 0,
			sides: seg.sides.map(side => {
				const out = {
					open: side.open,
					texture: side.tmap == null ? null : nameFor(side.tmap),
					corners: side.corners.map(mirror),
				};
				if (side.exit) out.exit = true;
				if (side.uvs) { out.uvs = side.uvs; out.light = side.light; }
				if (side.tmap2) { out.overlay = nameFor(side.tmap2); out.overlayRot = side.tmap2Rot; }
				return out;
			}),
		})),
	};
}
