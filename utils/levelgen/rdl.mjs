// Raw RDL (D1 "LVLP") reader and writer: keeps every record so levels can be
// cut apart and spliced together.
import fs from 'node:fs';

export const PUBLIC = new URL('../../public/', import.meta.url);
export const original = n => new URL(`assets/missions/descent/level${String(n).padStart(2, '0')}.rdl`, PUBLIC);
// The corners of each of a segment's six sides.
export const SIDE_VERTS = [[7, 6, 2, 3], [0, 4, 7, 3], [0, 1, 5, 4], [2, 6, 5, 1], [4, 5, 6, 7], [3, 2, 1, 0]];

const FIX = 65536;

export function readRdl(file) {
	const buf = fs.readFileSync(file);
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const mineOffset = dv.getInt32(8, true), gameOffset = dv.getInt32(12, true);
	let p = mineOffset;
	const u8 = () => dv.getUint8(p++);
	const s16 = () => { const v = dv.getInt16(p, true); p += 2; return v; };
	const u16 = () => { const v = dv.getUint16(p, true); p += 2; return v; };
	const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
	u8();
	const nv = u16(), ns = u16();
	const verts = [];
	for (let i = 0; i < nv; i++) verts.push([i32() / FIX, i32() / FIX, i32() / FIX]);
	const segs = [];
	for (let si = 0; si < ns; si++) {
		const mask = u8();
		const children = [];
		for (let k = 0; k < 6; k++) children.push(mask & (1 << k) ? s16() : -1);
		const v = [];
		for (let k = 0; k < 8; k++) v.push(u16());
		let special = 0, matcen = -1, value = 0;
		const hasSpecial = !!(mask & 64);
		if (hasSpecial) { special = u8(); matcen = dv.getInt8(p++); value = s16(); }
		const light = u16();
		const wmask = u8();
		const wallNums = [];
		for (let k = 0; k < 6; k++) wallNums.push(wmask & (1 << k) ? u8() : 255);
		const sides = [];
		for (let k = 0; k < 6; k++) {
			const side = { wall: wallNums[k] === 255 ? -1 : wallNums[k] };
			if (children[k] === -1 || side.wall >= 0) {
				const t = u16();
				side.tmap = t & 0x7fff;
				side.tmap2 = 0;
				if (t & 0x8000) side.tmap2 = u16();
				side.uvl = [];
				for (let c = 0; c < 4; c++) side.uvl.push([s16(), s16(), u16()]);
			}
			sides.push(side);
		}
		segs.push({ children, v, special, hasSpecial, matcen, value, light, sides });
	}
	if (p !== gameOffset) throw new Error(`${file}: mine ended at ${p}, game at ${gameOffset}`);

	// Game data.
	p = gameOffset;
	const g = { header: buf.subarray(gameOffset, gameOffset + 119) };
	p = gameOffset + 2; const version = u16(); const hsize = i32();
	p = gameOffset + 27;
	const f = []; for (let i = 0; i < 23; i++) f.push(i32());
	const [, , objOff, objCount, , wallOff, wallCount, wallSize, , , , trigOff, trigCount, trigSize, , , , ctrlOff, ctrlCount, ctrlSize, mcOff, mcCount, mcSize] = f;
	// Level name and pof names follow the header.
	p = gameOffset + hsize;
	let name = '';
	while (dv.getUint8(p)) name += String.fromCharCode(dv.getUint8(p++));
	p++;
	g.extra = buf.subarray(p, objOff); // pof names
	g.name = name; g.version = version;
	// Objects: raw bytes each.
	p = objOff;
	g.objects = [];
	for (let i = 0; i < objCount; i++) {
		const start = p;
		const type = u8(), id = u8(), control = u8(), movement = u8(), render = u8();
		p += 1 + 2 + 12 + 36 + 4 + 4 + 12 + 3;
		if (movement === 1) p += 64; else if (movement === 3) p += 12;
		let aiAt = -1;
		if (control === 1) { aiAt = p - start; p += 20 + (version <= 25 ? 4 : 0); }
		else if (control === 2) p += 10;
		else if (control === 9) p += 8;
		else if (control === 14) p += 4;
		else if (control === 13 && version >= 25) p += 4;
		if (render === 1 || render === 6) p += 72;
		else if (render === 2 || render === 4 || render === 5 || render === 7) p += 9;
		const raw = Buffer.from(buf.subarray(start, p));
		g.objects.push({ type, id, control, aiAt, raw });
	}
	if (p !== wallOff) throw new Error(`${file}: objects end ${p}, walls ${wallOff}`);
	g.walls = [];
	for (let i = 0; i < wallCount; i++) g.walls.push(Buffer.from(buf.subarray(wallOff + i * wallSize, wallOff + (i + 1) * wallSize)));
	g.triggers = [];
	for (let i = 0; i < trigCount; i++) g.triggers.push(Buffer.from(buf.subarray(trigOff + i * trigSize, trigOff + (i + 1) * trigSize)));
	g.control = ctrlCount > 0 ? Buffer.from(buf.subarray(ctrlOff, ctrlOff + ctrlSize)) : null;
	g.matcens = [];
	for (let i = 0; i < mcCount; i++) g.matcens.push(Buffer.from(buf.subarray(mcOff + i * mcSize, mcOff + (i + 1) * mcSize)));
	g.sizes = { wallSize, trigSize, ctrlSize, mcSize };
	return { verts, segs, game: g };
}

// Object fields.
export const objSeg = o => o.raw.readInt16LE(6);
export const objPos = o => [0, 1, 2].map(i => o.raw.readInt32LE(8 + i * 4) / FIX);
export const objOrient = o => [...Array(9)].map((_, i) => o.raw.readInt32LE(20 + i * 4) / FIX);
export function setObj(o, seg, pos, orient) {
	o.raw.writeInt16LE(seg, 6);
	pos.forEach((v, i) => { o.raw.writeInt32LE(Math.round(v * FIX), 8 + i * 4); o.raw.writeInt32LE(Math.round(v * FIX), 64 + i * 4); });
	if (orient) orient.forEach((v, i) => o.raw.writeInt32LE(Math.round(v * FIX), 20 + i * 4));
}
// Walls: segment i32, side i32, hp fix, linked i32, type, flags, state, trigger, clip, keys.
export const wall = b => ({ seg: b.readInt32LE(0), side: b.readInt32LE(4), type: b[16], flags: b[17], trigger: b.readInt8(19), clip: b.readInt8(20), keys: b[21] });
// Triggers: type u8, flags i16, value, time, link_num, num_links i16, segs[10], sides[10].
export const trig = b => {
	const n = b.readInt16LE(12), links = [];
	for (let k = 0; k < n; k++) links.push([b.readInt16LE(14 + k * 2), b.readInt16LE(34 + k * 2)]);
	return { flags: b.readInt16LE(1), links };
};
export function setTrigLinks(b, links) {
	b.writeInt16LE(links.length, 12);
	for (let k = 0; k < 10; k++) { b.writeInt16LE(k < links.length ? links[k][0] : 0, 14 + k * 2); b.writeInt16LE(k < links.length ? links[k][1] : 0, 34 + k * 2); }
}

// Writes a level: { verts, segs, game } as readRdl gives (indices already
// consistent). `template` supplies the game header bytes and pof names.
export function writeRdl(file, lvl, template) {
	const out = [];
	const b = n => { const x = Buffer.alloc(n); out.push(x); return x; };
	const u8 = v => { b(1)[0] = v & 255; };
	const s16 = v => b(2).writeInt16LE(v);
	const u16 = v => b(2).writeUInt16LE(v);
	const i32 = v => b(4).writeInt32LE(v);
	const size = () => out.reduce((s, x) => s + x.length, 0);
	const head = b(20);
	head.write('LVLP', 0, 'latin1'); head.writeInt32LE(1, 4); head.writeInt32LE(20, 8);
	u8(0); u16(lvl.verts.length); u16(lvl.segs.length);
	for (const v of lvl.verts) for (const c of v) i32(Math.round(c * FIX));
	for (const s of lvl.segs) {
		let mask = 0;
		s.children.forEach((c, k) => { if (c !== -1) mask |= 1 << k; });
		if (s.special || s.hasSpecial) mask |= 64;
		u8(mask);
		s.children.forEach(c => { if (c !== -1) s16(c); });
		s.v.forEach(u16);
		if (s.special || s.hasSpecial) { u8(s.special); u8(s.matcen); s16(s.value); }
		u16(s.light);
		let wm = 0;
		s.sides.forEach((x, k) => { if (x.wall >= 0) wm |= 1 << k; });
		u8(wm);
		s.sides.forEach(x => { if (x.wall >= 0) u8(x.wall); });
		s.sides.forEach((x, k) => {
			if (!(s.children[k] === -1 || x.wall >= 0)) return;
			u16(x.tmap | (x.tmap2 ? 0x8000 : 0));
			if (x.tmap2) u16(x.tmap2);
			for (const [u, v, l] of x.uvl) { s16(u); s16(v); u16(l); }
		});
	}
	const gameOffset = size();
	head.writeInt32LE(gameOffset, 12);
	const g = lvl.game;
	const hdr = Buffer.from(template.game.header); out.push(hdr);
	const nameBuf = Buffer.from(g.name + '\0', 'latin1'); out.push(nameBuf);
	out.push(Buffer.from(template.game.extra));
	const objOff = size(); // (header offsets are absolute in the file)
	for (const o of g.objects) out.push(o.raw);
	const wallOff = size();
	for (const w of g.walls) out.push(w);
	const trigOff = size();
	for (const t of g.triggers) out.push(t);
	const ctrlOff = size();
	if (g.control) out.push(g.control);
	const mcOff = size();
	for (const m of g.matcens) out.push(m);
	const end = size();
	head.writeInt32LE(end, 16);
	const { wallSize, trigSize, ctrlSize, mcSize } = template.game.sizes;
	const set = (i, v) => hdr.writeInt32LE(v, 27 + i * 4);
	set(2, objOff); set(3, g.objects.length);
	set(5, wallOff); set(6, g.walls.length); set(7, wallSize);
	set(11, trigOff); set(12, g.triggers.length); set(13, trigSize);
	set(17, ctrlOff); set(18, g.control ? 1 : 0); set(19, ctrlSize);
	set(20, mcOff); set(21, g.matcens.length); set(22, mcSize);
	fs.writeFileSync(file, Buffer.concat(out));
}
