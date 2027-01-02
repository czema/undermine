// Gameplay state and the event contract (docs/Gameplay-Architecture.md):
// declared variables and timers on one campaign clock, conditions that read
// them, and handlers — flat lists of actions — run for occurrences the
// simulation reports (a side crossed, an object hit, destroyed, collected, a
// terminal option selected, a timer run out). Variables hold data; changing
// one never dispatches an event: a timer's comes from the clock alone.
// Shared state drives the environment declaratively: writes bump a revision,
// and the room reconciles conditional properties (doors held open, alternate
// materials, hazards) when it changes.
//
// Pure JS, no DOM and no three.js: the room owns one of these, so it runs
// the same offline and on the game server.

// A timer variable holds its expiration in campaign seconds; it's active
// exactly while that exceeds the clock. Zero (or any past time) is inactive.
export const timerActive = (value, clock) => value > clock;

// What an action needs from the world (set by the room): see _act.
//   create(type, segmentKey), remove(ref), release(ref), message(player, id),
//   mark(player, ref), end(player, endingId), give/take(player, type, count)
// (remove, release and mark return false if what `ref` names is gone.)
// `player` is the responsible player's id; `ref` an authored entity key or
// the occurrence's own object snapshot.
const NO_HOOKS = {};

export class Gameplay {
	// `campaign`: campaign.js definitions (variables, endings, messages...).
	constructor(campaign) {
		this.campaign = campaign;
		this.clock = 0;
		this.levelVars = new Set(); // the ids that are the level's own (the room says), and
		this.levelClock = 0; // the clock when its timers were last looked at (advance)
		this.shared = new Map();
		this.personal = new Map(); // player id -> Map(var -> value)
		this.sharedRev = 1; // bumped on actual changes to shared variables
		this.hooks = NO_HOOKS;
		this.pendingEnding = null; // { ending, player }: first valid EndGame, committed at tick end
		this.trace = null; // (entry) for the event console; entries also go to log when set
		this.log = text => console.warn(`gameplay: ${text}`);
		for (const [id, v] of Object.entries(campaign.variables)) {
			if (v.scope === 'shared') this.shared.set(id, this.first(v));
		}
	}

	// What a variable starts as: a timer's initial value is how long it runs, from now.
	first(d) { return d.type === 'timer' && d.initial > 0 ? this.clock + d.initial : d.initial; }

	// A player seen for the first time: their personal variables, once.
	join(player) {
		if (this.personal.has(player)) return;
		const vars = new Map();
		for (const [id, v] of Object.entries(this.campaign.variables)) if (v.scope === 'personal') vars.set(id, this.first(v));
		this.personal.set(player, vars);
	}

	def(id) { return this.campaign.variables[id] ?? null; }

	// ---- reads and writes (writes clamp numbers and bump the shared revision on change)

	get(id, player = null) {
		const d = this.def(id);
		if (!d) return undefined;
		if (d.scope === 'shared') return this.shared.get(id);
		return player === null ? undefined : this.personal.get(player)?.get(id);
	}

	_write(id, player, value) {
		const d = this.def(id);
		if (!d) return this.log(`no variable ${id}`);
		if (d.scope === 'shared') {
			if (this.shared.get(id) !== value) {
				this.shared.set(id, value);
				this.sharedRev++;
			}
		} else {
			if (player === null || player === undefined) return this.log(`${id} is personal: no player to write it for`);
			this.join(player);
			this.personal.get(player).set(id, value);
		}
	}

	set(id, value, player = null) {
		const d = this.def(id);
		if (!d) return this.log(`no variable ${id}`);
		if (d.type === 'timer') return this.log(`${id} is a timer: use SetTimer`);
		if (d.type === 'number') {
			if (typeof value !== 'number' || !Number.isFinite(value)) return this.log(`${id}: not a number`);
			value = clampVar(d, value);
		} else if (d.type === 'boolean') { if (typeof value !== 'boolean') return this.log(`${id}: not true or false`); }
		else if (d.type === 'enum' && !d.values.includes(value)) return this.log(`${id}: ${value} isn't one of its values`);
		this._write(id, player, value);
	}

	adjust(id, by, player = null) {
		const d = this.def(id);
		if (!d) return this.log(`no variable ${id}`);
		if (d.type !== 'number') return this.log(`${id} isn't a number`);
		const was = this.get(id, player);
		this._write(id, player, clampVar(d, (was ?? 0) + by));
	}

	// SetTimer replaces the remaining duration; zero cancels it: it's inactive
	// at once, and hasn't run out (advance), so its handlers don't run.
	setTimer(id, seconds, player = null) {
		const d = this.def(id);
		if (!d || d.type !== 'timer') return this.log(`${id} isn't a timer`);
		if (!(seconds >= 0)) return this.log(`${id}: a timer takes a duration of zero or more`);
		this._write(id, player, seconds > 0 ? this.clock + seconds : 0);
	}

	// ---- the clock. Each tick: advance, and catch the timers it has passed
	// since the last one: each once. A level's own were last looked at when
	// it was last played (levelClock), so one that ran out while the player was
	// elsewhere is caught on their return. By its value a timer is: running (past
	// the clock), run out with its handlers still to run (past levelClock), or
	// over. They go in the order they ran out (at the same moment, in the order
	// declared), each looked at again first: one before it may have cancelled it
	// or started it again. `expired` (id, its definition, whose it is: null for a
	// shared one) is told of those with handlers. One that ran out counts as a
	// shared change, so the environment reconciles even in ticks without writes.
	advance(dt, expired = null) {
		const was = this.clock, now = this.clock += dt, vars = this.campaign.variables, due = [];
		for (const id in vars) {
			const d = vars[id], since = this.levelVars.has(id) ? this.levelClock : was;
			if (d.type !== 'timer') continue;
			const look = (at, player) => { if (at > since && at <= now) due.push({ id, d, player, at }); };
			if (d.scope === 'shared') look(this.shared.get(id), null);
			else for (const [player, own] of this.personal) look(own.get(id), player);
		}
		this.levelClock = now;
		for (const { id, d, player, at } of due.sort((a, b) => a.at - b.at)) {
			if (this.get(id, player) !== at) continue;
			if (player === null) this.sharedRev++;
			if (d.expired) expired?.(id, d, player);
		}
	}

	// ---- conditions. A list is a conjunction, stopped at the first failure.
	// ctx: { player: id|null, ship, occ } — ship for inventory and intrinsic
	// properties, occ for event context. Missing required context fails the
	// comparison, even for inequality.
	eval(conds, ctx = {}) {
		for (const c of conds ?? []) if (!this._one(c, ctx)) return false;
		return true;
	}

	_one(c, ctx) {
		if (c.timer !== undefined) {
			const d = this.def(c.timer);
			if (!d || d.type !== 'timer') return false;
			const v = this.get(c.timer, ctx.player);
			if (v === undefined) return false;
			return timerActive(v, this.clock) === (c.active !== false);
		}
		let left;
		if (c.var !== undefined) {
			left = this.get(c.var, ctx.player);
			if (left === undefined) return false; // (a personal variable with no player)
		} else if (c.inv !== undefined) {
			if (!ctx.ship?.inventory) return false;
			left = ctx.ship.inventory.get(c.inv) ?? 0; // zero for absent entries
		} else if (c.ship !== undefined) {
			const s = ctx.ship;
			if (!s) return false;
			left = c.ship === 'energy' ? s.energy : c.ship === 'shields' ? s.shields
				: c.ship === 'cloaked' ? s.cloak > 0 : c.ship === 'invulnerable' ? s.invulnerable > 0 : undefined;
		} else if (c.ctx !== undefined) {
			left = ctx.occ?.[c.ctx === 'type' ? 'objectType' : c.ctx];
			// (the responsible player can be compared to "the player here")
			if (c.ctx === 'player' && c.value === 'me') return left !== null && left !== undefined && left === ctx.player;
		} else return false;
		if (left === undefined || left === null) return false;
		return compare(left, c.is ?? '==', c.value);
	}

	// ---- occurrences. Handlers run in authored order; each is an ordered
	// list of actions; a failed require ends its handler only, keeping
	// earlier changes. Actions can't dispatch events. occ is the immutable
	// snapshot: { event, level, segment, side, category ('ship', 'robot',
	// 'object', 'powerup', 'projectile', 'reactor'), objectType (a campaign object's
	// type, a robot's or powerup's id), instance, player, weapon (its id), damage,
	// timer (its id), ship (the responsible player's live ship, for conditions and inventory) }.
	run(handlers, occ) {
		if (!handlers?.length) return;
		const t = this.trace && { event: occ.event, occ: { ...occ, ship: undefined }, handlers: [] };
		handlers.forEach((actions, i) => {
			const ht = t && { handler: i, actions: [] };
			if (t) t.handlers.push(ht);
			for (const a of actions) {
				const r = this._act(a, occ);
				ht?.actions.push({ do: a.do, ...r.note ? { note: r.note } : {} });
				if (!r.on) { if (ht) ht.stopped = a.do; break; }
			}
		});
		if (t) this.trace(t);
	}

	// One action. Returns { on: keep going, note: a diagnostic }.
	// Player-dependent actions without a responsible player are skipped with
	// a diagnostic: never a substitute player, never broadcast.
	_act(a, occ) {
		const ctx = { player: occ.player, ship: occ.ship, occ };
		const h = this.hooks, player = occ.player ?? null;
		const skip = what => { const note = `${a.do}: ${what}`; this.log(note); return { on: true, note }; };
		const needs = () => player === null || player === undefined;
		const now = () => `${a.var} is ${this.get(a.var, player)}`;
		const done = ok => ok === false ? skip(`${a.object === 'it' ? 'it' : `entity ${a.object}`} is gone`) : { on: true };
		switch (a.do) {
			case 'require': return { on: this.eval(a.if, ctx) };
			case 'set': this.set(a.var, a.value, player); return { on: true, note: now() };
			case 'inc': this.adjust(a.var, Math.abs(a.by ?? 1), player); return { on: true, note: now() };
			case 'dec': this.adjust(a.var, -Math.abs(a.by ?? 1), player); return { on: true, note: now() };
			case 'timer': this.setTimer(a.var, a.seconds, player); return { on: true, note: a.seconds > 0 ? `${a.var} for ${a.seconds} s` : `${a.var} cancelled` };
			case 'give': case 'take': {
				if (needs()) return skip('no responsible player');
				// All or none; a grant that doesn't fit still continues execution.
				const ok = h[a.do]?.(player, a.type, a.count ?? 1);
				return { on: true, ...ok === false ? { note: `${a.do} ${a.count ?? 1} ${a.type}: didn't fit, inventory unchanged` } : {} };
			}
			case 'energy': case 'shields':
				if (needs()) return skip('no responsible player');
				h.resource?.(player, a.do, a.by ?? 0);
				return { on: true };
			case 'message':
				if (needs()) return skip('no responsible player');
				if (!this.campaign.messages[a.id]?.ship) return skip(`${a.id} isn't a ship message`);
				h.message?.(player, a.id);
				return { on: true };
			case 'mark':
				if (needs()) return skip('no responsible player');
				return done(h.mark?.(player, ref(a, occ)));
			case 'create': h.create?.(a.type, a.segment); return { on: true };
			case 'release': return done(h.release?.(ref(a, occ)));
			case 'remove': return done(h.remove?.(ref(a, occ)));
			case 'end': {
				if (needs()) return skip('no responsible player: cannot win'); // (missing attribution cannot win)
				if (!this.campaign.endings[a.ending]) return skip(`no ending ${a.ending}`);
				// First valid request wins; the rest of the tick still runs.
				this.pendingEnding ??= { ending: a.ending, player };
				return { on: true };
			}
			default: return skip('not an action');
		}
	}

	// ---- saving (the campaign's share of a solo session save)
	save() {
		return {
			clock: this.clock, levelClock: this.levelClock,
			shared: [...this.shared],
			personal: [...this.personal].map(([p, vars]) => [p, [...vars]]),
			ending: this.pendingEnding,
		};
	}
	restore(s) {
		this.clock = s.clock;
		this.levelClock = s.levelClock ?? s.regionClock ?? s.clock;
		this.shared = new Map(s.shared);
		this.personal = new Map(s.personal.map(([p, vars]) => [p, new Map(vars)]));
		this.pendingEnding = s.ending ?? null;
		this.sharedRev++; // whoever watches must reevaluate
	}
}

// 'it' names the occurrence's own object; a number an authored entity key.
const ref = (a, occ) => a.object === 'it' ? occ : a.object;

const clampVar = (d, n) => Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, n));

function compare(left, op, right) {
	switch (op) {
		case '==': return left === right;
		case '!=': return left !== right;
		case '<': return typeof left === 'number' && left < right;
		case '<=': return typeof left === 'number' && left <= right;
		case '>': return typeof left === 'number' && left > right;
		case '>=': return typeof left === 'number' && left >= right;
		default: return false;
	}
}

// ---- validation (authoring time: the converter, the loader and the editor)

const OPS = ['==', '!=', '<', '<=', '>', '>='];
const CTX = ['instance', 'type', 'category', 'player', 'weapon', 'damage'];

// Warnings for a condition list. scope 'shared': only shared state may
// appear (environmental conditions); 'interaction': player context allowed.
export function checkConds(conds, campaign, scope, where) {
	const out = [];
	if (conds === undefined) return out;
	if (!Array.isArray(conds)) return [`${where}: conditions aren't a list`];
	conds.forEach((c, i) => {
		const at = `${where}[${i}]`;
		if (c.is !== undefined && !OPS.includes(c.is)) out.push(`${at}: no comparison ${c.is}`);
		if (c.var !== undefined || c.timer !== undefined) {
			const id = c.var ?? c.timer, d = campaign.variables[id];
			if (!d) return out.push(`${at}: no variable ${id}`);
			if (scope === 'shared' && d.scope !== 'shared') out.push(`${at}: ${id} is personal, in a shared condition`);
			if (c.timer !== undefined && d.type !== 'timer') out.push(`${at}: ${id} isn't a timer`);
			if (c.var !== undefined && d.type === 'timer') out.push(`${at}: ${id} is a timer: test active/inactive`);
			if (c.var !== undefined && d.type === 'enum' && !d.values.includes(c.value)) out.push(`${at}: ${c.value} isn't a value of ${id}`);
			if (c.var !== undefined && ['<', '<=', '>', '>='].includes(c.is) && d.type !== 'number') out.push(`${at}: ordering is for numbers`);
		} else if (c.inv !== undefined || c.ship !== undefined || c.ctx !== undefined) {
			if (scope === 'shared') out.push(`${at}: ${c.inv !== undefined ? 'inventory' : c.ship !== undefined ? 'ship properties' : 'event context'} can't drive shared state`);
			if (c.ship !== undefined && !['energy', 'shields', 'cloaked', 'invulnerable'].includes(c.ship)) out.push(`${at}: no ship property ${c.ship}`);
			if (c.ctx !== undefined && !CTX.includes(c.ctx)) out.push(`${at}: no event context ${c.ctx}`);
		} else out.push(`${at}: tests nothing known`);
	});
	return out;
}

// Warnings for a slot's handlers (`scope`: of their conditions).
export function checkHandlers(handlers, campaign, where, scope = 'interaction') {
	const out = [];
	if (handlers === undefined) return out;
	if (!Array.isArray(handlers) || handlers.some(h => !Array.isArray(h))) return [`${where}: not a list of handlers (each an action list)`];
	handlers.forEach((actions, i) => actions.forEach((a, j) => {
		const at = `${where}[${i}].${j}`;
		switch (a.do) {
			case 'require': out.push(...checkConds(a.if, campaign, scope, at)); break;
			case 'set': case 'inc': case 'dec': case 'timer': {
				const d = campaign.variables[a.var];
				if (!d) { out.push(`${at}: no variable ${a.var}`); break; }
				if (a.do === 'set' && d.type === 'timer') out.push(`${at}: ${a.var} is a timer: use SetTimer`);
				if (a.do === 'set' && d.type === 'enum' && !d.values.includes(a.value)) out.push(`${at}: ${a.value} isn't a value of ${a.var}`);
				if (a.do === 'set' && d.type === 'number' && typeof a.value !== 'number') out.push(`${at}: ${a.var} takes a number`);
				if (a.do === 'set' && d.type === 'boolean' && typeof a.value !== 'boolean') out.push(`${at}: ${a.var} takes true or false`);
				if ((a.do === 'inc' || a.do === 'dec') && d.type !== 'number') out.push(`${at}: ${a.var} isn't a number`);
				if (a.do === 'timer' && d.type !== 'timer') out.push(`${at}: ${a.var} isn't a timer`);
				if (a.do === 'timer' && !(a.seconds >= 0)) out.push(`${at}: a timer takes a duration of zero or more`);
				break;
			}
			case 'give': case 'take':
				if (!campaign.inventory[a.type]) out.push(`${at}: no inventory type ${a.type}`);
				if (a.count !== undefined && !(a.count > 0)) out.push(`${at}: a positive quantity`);
				break;
			case 'energy': case 'shields':
				if (typeof (a.by ?? 0) !== 'number') out.push(`${at}: by takes a number`);
				break;
			case 'message':
				if (!campaign.messages[a.id]) out.push(`${at}: no message ${a.id}`);
				else if (!campaign.messages[a.id].ship) out.push(`${at}: ${a.id} isn't a ship message`);
				break;
			case 'mark': case 'release': case 'remove':
				if (a.object !== 'it' && typeof a.object !== 'number') out.push(`${at}: object takes an entity or 'it'`);
				break;
			case 'create':
				if (!campaign.objects?.[a.type]) out.push(`${at}: no object type ${a.type}`);
				break;
			case 'end':
				if (!campaign.endings[a.ending]) out.push(`${at}: no ending ${a.ending}`);
				break;
			default: out.push(`${at}: no action ${a.do}`);
		}
	}));
	return out;
}

// Actions that need a responsible player, and those that name a level's own things.
export const FOR_PLAYER = ['give', 'take', 'energy', 'shields', 'message', 'mark', 'end'], IN_LEVEL = ['mark', 'create', 'release', 'remove'];

// Warnings for timer `d`'s `expired` handlers. A shared timer is no player's,
// nothing happened to any object ('it'), and a campaign's own (`anywhere`)
// runs out whatever level the player is in.
export function checkExpired(d, campaign, where, anywhere) {
	const shared = d.scope === 'shared', out = checkHandlers(d.expired, campaign, where, shared ? 'shared' : 'interaction');
	for (const a of Array.isArray(d.expired) ? d.expired.flat() : []) {
		if (shared && (FOR_PLAYER.includes(a.do) || campaign.variables[a.var]?.scope === 'personal')) out.push(`${where}: ${a.do}${a.var ? ` ${a.var}` : ''} needs a player, and a shared timer is nobody's`);
		if (anywhere && IN_LEVEL.includes(a.do)) out.push(`${where}: ${a.do} is for a level's own things, and this timer can run out in any level`);
		else if (a.object === 'it') out.push(`${where}: ${a.do}: a timer running out happens to no object`);
	}
	return out;
}
