// A level as its designer made it: assets/missions/<mission>/<name>.level.json,
// written by the editor (edit/) and by the converter from .rdl files
// (edit/rdl.js). compile.js makes the level the game runs from it.
//
// Every record has an id that stays its own for good (a number, the key it's
// kept under); `last` is the highest ever given, so none comes back. Right
// handed, y up; a texture is usually 20 units across; UVs run down the image.
//
//   name      its title (the file's first lines hold it: data.js levelTitle)
//   settings  { fog: { color, density, most, regions: [{ entrances: [[segment, side]], color, density, most }] } (fog.js),
//               lamps: the light its glowing textures give off, times this (1 if not given), baked: its sides'
//               light has the lamps' in it already (one made from an .rdl) } (lights.js)
//   vertices  id -> [x, y, z]
//   segments  id -> { v: its 8 corners (vertex ids; SIDE_VERTS says which are each side's),
//               sides: 6 of { layers: [{ m: texture, uv: [[u, v] x 4] }, the overlay's the same],
//                 light: [at each corner: what it has besides its lights' (lights.js)], lamp: its
//                 glowing texture's light, times this (0: it gives none), noise: { amplitude, frequency } instead of
//                 its texture's (null: none) }, or null where nothing is ever drawn (an opening),
//               kind: 'energy' | 'reactor' | 'matcen', robots: [the robot ids a matcen makes],
//               fill: the rock it's full of till it's blasted (its texture: rock.js ROCK),
//               round: its corners rounded, the curve's radius in units (noise.js) }
//   portals   id -> { a: [segment, side], b: [segment, side] }: the two are one opening, or
//               { a, exit: true }: the mine's exit. With barrier: { type: 'door' | 'blastable' |
//               'illusion' | 'closed' (doors.js), clip (gamedata.json wall_anims), hp, auto: it
//               closes again, off: an illusion not shown at first, a, b: as met from that end
//               { locked, keys: ['blue'], hidden: not drawn from there } }. It's drawn with its sides' layers.
//   entities  id -> { at, up, forward, segment (where it goes if `at` is in none), and what it is:
//               start: {} (the first is the ship's) | reactor: {} | hostage: { size } | powerup: { id } |
//               light: { color: '#ffd9a0', power, range: units } (lights.js) |
//               robot: { id, behavior: 'still' | 'normal' | 'run' | 'station', station: segment,
//               contains: { type: 'powerup' | 'robot', id, count } } }
//   events    id -> { on: 'side', side: [segment, side] (a ship flies out through it, or shoots it),
//               once, actions } | { on: 'reactor' (destroyed), actions }; an action is
//               { do: 'open', portals, stay: for good } | { do: 'show' | 'hide', portals (illusions) } |
//               { do: 'matcen', segments } | { do: 'damage' | 'drain', amount } | { do: 'exit' | 'secretExit' }
//   volumes, groups   none yet
//
// Pure JS, so it loads in node.
export const FORMAT = 'undermine-level', VERSION = 1;
export const TABLES = ['vertices', 'segments', 'portals', 'entities', 'events', 'volumes', 'groups'];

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
export const BARRIERS = ['door', 'blastable', 'closed', 'illusion']; // (a door's sides may differ: the first of these any has)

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
