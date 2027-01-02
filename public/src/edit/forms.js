// The editor's forms for gameplay (docs/Gameplay-Architecture.md): what's
// picked's handlers, conditions and environment, a region's variables, and
// the campaign's tables. They're HTML text made from the records; each field
// names what it changes in its data-at, 'table|id|path...' (the level's, or
// the campaign's 'c:' tables: ops.js Draft), and put() makes the change. So
// a new property needs a field here and nothing else.
// Pure JS, so it's tested in node (test/forms.test.mjs).
import { CLASSIC_INVENTORY } from '../campaign.js';
import { powerupKind } from '../levelutil.js';
import { SIDE_NAMES } from '../level.js';
import { FOR_PLAYER, IN_LEVEL } from '../gameplay.js';
import { inPlay } from './ops.js';

const J = JSON.stringify;
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------- changes
// What an emptied record means by being empty isn't the default: these stay.
const KEEP = new Set(['initial', 'respawn']);
const empty = v => typeof v === 'object' && v !== null && !Object.keys(v).length;

// `o` with `value` at a path in it (undefined takes what's there out; lists
// and records left empty by it go too). A copy: nothing in `o` changes.
function withAt(o, [key, ...rest], value) {
	const c = Array.isArray(o) ? o.slice() : { ...o };
	const v = rest.length ? withAt(c[key] ?? (/^\d+$/.test(rest[0]) ? [] : {}), rest, value) : value;
	if (v !== undefined && !(empty(v) && !KEEP.has(key))) c[key] = v;
	else if (Array.isArray(c)) c.splice(key, 1);
	else delete c[key];
	return c;
}
export const get = (draft, at) => {
	const [table, id, ...path] = at.split('|');
	return path.reduce((o, k) => o?.[k], draft._table(table)[id]);
};
// The value at `at` is `value`. `others`: more ids of the same table (picked
// along with this one), which get the whole property it's in as it is here now.
export function put(draft, at, value, others = []) {
	const [table, id, ...path] = at.split('|'), t = draft._table(table);
	const keep = r => empty(r) && !table.startsWith('c:') ? undefined : r;
	draft.set(table, id, keep(path.length ? withAt(t[id] ?? {}, path, value) : value));
	if (path.length) for (const other of others) if (String(other) !== id) draft.set(table, other, keep(withAt(t[other] ?? {}, [path[0]], t[id]?.[path[0]])));
}
// A list's item, one place nearer its start.
export function lift(draft, at, others) {
	const path = at.split('|'), i = Number(path.pop()), list = get(draft, path.join('|')).slice();
	if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; put(draft, path.join('|'), list, others); }
}

// ---------------------------------------------------------------- fields
const field = (at, as, rest) => `data-at="${esc(at)}" data-as="${as}" ${rest}`;
const num = (at, v) => `<input type="text" class="num" ${field(at, 'num', `value="${esc(v ?? '')}"`)}>`;
const text = (at, v, hint = '') => `<input type="text" class="wide" placeholder="${esc(hint)}" ${field(at, 'text', `value="${esc(v ?? '')}"`)}>`;
const long = (at, v) => `<textarea rows="3" ${field(at, 'text', '')}>${esc(v ?? '')}</textarea>`;
const list = (at, v, hint = '') => `<input type="text" class="wide" placeholder="${esc(hint)}" ${field(at, 'list', `value="${esc((v ?? []).join(', '))}"`)}>`;
// Checked or not, the value is `on` or `off` (undefined: nothing's written).
const tick = (at, label, checked, on = true, off) => `<label><input type="checkbox" ${field(at, 'tick', `data-on="${esc(J(on) ?? '')}" data-off="${J(off) ?? ''}"`)}${checked ? ' checked' : ''}> ${label}</label>`;
const cut = (at, title = 'remove') => `<button data-act="cut" data-at="${esc(at)}" title="${title}">&times;</button>`;
const up = at => at.endsWith('|0') ? '' : `<button data-act="lift" data-at="${esc(at)}" title="earlier">&uarr;</button>`;
const row = (...parts) => `<div class="line">${parts.join(' ')}</div>`;
const named = v => typeof v === 'object' && v ? v.var ?? v.timer ?? v.inv ?? v.ship ?? v.ctx ?? v.do ?? J(v) : String(v);

// A choice: `options` are [value, its text, is it the one now (if not by being equal)] or { group, options }.
// What's there now and isn't one of them stays, marked: nothing is changed by being shown.
function pick(at, options, now, none = '...') {
	let found = false;
	const one = ([v, label, is = J(v) === J(now)]) => {
		if (is) found = true;
		return `<option value="${v === undefined ? '' : esc(J(v))}"${is ? ' selected' : ''}>${esc(label)}</option>`;
	};
	const all = options.map(o => Array.isArray(o) ? one(o) : o.options.length ? `<optgroup label="${esc(o.group)}">${o.options.map(one).join('')}</optgroup>` : '').join('');
	return `<select ${field(at, 'json', '')}>${found ? '' : `<option value="${now === undefined ? '' : esc(J(now))}" selected>${now === undefined ? none : `${esc(named(now))} (not found)`}</option>`}${all}</select>`;
}
const plain = values => values.map(v => [v, String(v)]);

const COMPARE = [['==', 'is'], ['!=', 'is not']], ORDER = [['==', '='], ['!=', 'not'], ['<', '<'], ['<=', 'up to'], ['>', '>'], ['>=', 'at least']];
const CATEGORIES = ['ship', 'robot', 'object', 'projectile'];
const SLOTS = { hit: 'WHEN SHOT', contact: 'WHEN A SHIP TOUCHES IT', destroyed: 'WHEN DESTROYED', collected: 'WHEN PICKED UP' };

// A kind of entity, its records by their property.
export const KINDS = ['start', 'reactor', 'hostage', 'light', 'robot', 'powerup', 'object'];
export const kindOf = e => KINDS.find(k => e[k]);
export const entityName = (id, e) => {
	const k = kindOf(e);
	return `${id} ${k === 'object' ? e.object.id : k === 'robot' ? `robot ${e.robot.id}` : k === 'powerup' ? (powerupKind(e.powerup.id)?.label ?? powerupKind(e.powerup.id)?.kind ?? 'powerup').toLowerCase() : k}`;
};

export class Forms {
	// of: { level, doc: the campaign's file (null: it has none), campaign: it opened, with the level's own
	// variables in it, gd: gamedata.json, regions: [level names], weapons: [[id, name]], texture: the one to paint with,
	// open: a Set of what's unfolded, find: only records with this in their id or name, here: the picked segment }
	constructor(of) {
		Object.assign(this, of);
		this.vars = Object.entries(this.campaign.variables);
		this.types = Object.entries(this.campaign.inventory).map(([id, t]) => [id, (t.name ?? id).toLowerCase()]);
		this.things = Object.entries(this.level.entities).map(([id, e]) => [Number(id), entityName(id, e)]);
		this.inPlay = this.things.filter(([id]) => inPlay(this.level.entities[id])); // (what conditions and actions can name)
		this.robots = Object.keys(this.gd.robots ?? {}).map(Number);
		this.objects = Object.keys(this.campaign.objects);
	}

	// ---- conditions (gameplay.js eval): all of a list must hold. `shared`: only
	// what's the same for every player may be tested (the mine itself follows them).
	// `event`: whether what happened can be, too.
	conds(at, conds, label, shared = false, event = !shared) {
		const n = conds?.length ?? 0;
		return `<div class="box">${label}${(conds ?? []).map((c, i) => row(this._cond(`${at}|${i}`, c, shared, event), cut(`${at}|${i}`))).join('')}${row(this._subject(`${at}|${n}`, undefined, shared, event, n ? '+ and...' : '+ if...'))}</div>`;
	}
	_subject(at, c, shared, event, none) {
		const is = (k, id) => c?.[k] === id, of = (k, id, fresh, label = id) => [is(k, id) ? c : { [k]: id, ...fresh }, label, is(k, id)];
		const byVar = vars => vars.map(([id, d]) => d.type === 'timer' ? of('timer', id, { active: true }) : of('var', id, d.type === 'number' ? { is: '>=', value: 1 } : { is: '==', value: d.type === 'enum' ? d.values[0] : true }));
		const groups = [{ group: 'Shared variables', options: byVar(this.vars.filter(([, d]) => d.scope === 'shared')) }];
		if (!shared) groups.push({ group: 'The player\'s variables', options: byVar(this.vars.filter(([, d]) => d.scope === 'personal')) },
			{ group: 'The ship', options: [of('ship', 'energy', { is: '>', value: 0 }), of('ship', 'shields', { is: '>', value: 0 }), of('ship', 'cloaked', { is: '==', value: true }), of('ship', 'invulnerable', { is: '==', value: true })] },
			{ group: 'This event', options: !event ? [] : [of('ctx', 'instance', { is: '==', value: this.inPlay[0]?.[0] }, 'the thing'), of('ctx', 'category', { is: '==', value: 'object' }, 'its kind'), of('ctx', 'type', { is: '==', value: this.objects[0] ?? 0 }, 'its type'),
				of('ctx', 'weapon', { is: '==', value: this.weapons[0]?.[0] }, 'the weapon'), of('ctx', 'damage', { is: '>=', value: 10 }, 'the damage'), of('ctx', 'player', { value: 'me' }, 'a player did it')] },
			{ group: 'The ship\'s inventory', options: this.types.map(([id, name]) => of('inv', id, { is: '>=', value: 1 }, name)) });
		return pick(at, groups, c, none);
	}
	_cond(at, c, shared, event) {
		const head = this._subject(at, c, shared, event);
		if (c.timer !== undefined) return `${head} ${pick(`${at}|active`, [[true, 'is running', c.active !== false], [false, 'isn\'t running']], c.active)}`;
		if (c.ctx === 'player' && c.value === 'me') return head;
		const d = c.var !== undefined ? this.campaign.variables[c.var] : null;
		const type = d?.type ?? (c.ship === 'cloaked' || c.ship === 'invulnerable' ? 'boolean' : ['instance', 'type', 'category', 'weapon'].includes(c.ctx) ? c.ctx : 'number');
		const options = type === 'instance' ? this.inPlay : type === 'category' ? plain(CATEGORIES) : type === 'weapon' ? this.weapons
			: type === 'type' ? [{ group: 'Objects', options: plain(this.objects) }, { group: 'Robots', options: this.robots.map(r => [r, `robot ${r}`]) }] : null;
		return `${head} ${pick(`${at}|is`, type === 'number' ? ORDER : COMPARE, c.is ?? '==')} ${options ? pick(`${at}|value`, options, c.value) : this._value(`${at}|value`, type, d, c.value)}`;
	}
	_value(at, type, d, v) {
		return type === 'boolean' ? pick(at, [[true, 'true'], [false, 'false']], v) : type === 'enum' ? pick(at, plain(d.values), v) : num(at, v);
	}

	// ---- handlers (gameplay.js run): each a list of actions, done in order until a Require fails.
	// `timer`: whose they are, if a timer's ({ shared, anywhere }: gameplay.js checkExpired).
	handlers(at, handlers, label, timer) {
		const n = handlers?.length ?? 0;
		return `<div class="slot"><b>${label}</b>${(handlers ?? []).map((h, i) => `<div class="box">${h.map((a, j) => `<div class="line">${this._action(`${at}|${i}|${j}`, a, '', timer)} ${up(`${at}|${i}|${j}`)}${cut(`${at}|${i}|${j}`)}</div>`).join('')}${row(this._action(`${at}|${i}|${h.length}`, undefined, '+ then...', timer), i ? up(`${at}|${i}`) : '', cut(`${at}|${i}`, 'remove all of this'))}</div>`).join('')}${row(this._action(`${at}|${n}|0`, undefined, n ? '+ also...' : '+ do...', timer))}</div>`;
	}
	_action(at, a, none, timer) {
		const of = kind => this.vars.filter(([, d]) => (kind === 'set' ? d.type !== 'timer' : d.type === kind) && !(timer?.shared && d.scope === 'personal'));
		const it = timer ? this.inPlay[0]?.[0] : 'it';
		const first = kind => of(kind)[0]?.[0] ?? '', fresh = d => d?.type === 'number' ? 0 : d?.type === 'enum' ? d.values[0] : true;
		const messages = Object.entries(this.campaign.messages).filter(([, m]) => m.ship).map(([id]) => id), endings = Object.keys(this.campaign.endings);
		const kinds = [
			['require', 'only if', {}], ['set', 'set', { var: first('set'), value: fresh(of('set')[0]?.[1]) }], ['inc', 'add to', { var: first('number'), by: 1 }], ['dec', 'take from', { var: first('number'), by: 1 }],
			['timer', 'start timer', { var: first('timer'), seconds: 30 }], ['message', 'send ship message', { id: messages[0] ?? '' }], ['give', 'give item', { type: 'homing', count: 1 }], ['take', 'take item', { type: 'homing', count: 1 }],
			['energy', 'change energy', { by: 10 }], ['shields', 'change shields', { by: 10 }], ['mark', 'mark on the map', { object: this.inPlay[0]?.[0] ?? 'it' }], ['create', 'create object', { type: this.objects[0] ?? '', segment: this.here }],
			['release', 'release from tow', { object: it }], ['remove', 'remove object', { object: it }], ['end', 'end the game', { ending: endings[0] }],
		].filter(([k]) => !(timer?.shared && FOR_PLAYER.includes(k)) && !(timer?.anywhere && IN_LEVEL.includes(k)));
		const head = pick(at, kinds.map(([k, label, rest]) => [k === a?.do ? a : { do: k, ...rest }, label, k === a?.do]), a, none);
		if (!a) return head;
		const variable = kind => pick(`${at}|var`, plain(of(kind).map(([id]) => id)), a.var), thing = () => pick(`${at}|object`, [...timer ? [] : [['it', 'it (what this happened to)']], ...this.inPlay], a.object);
		const d = this.campaign.variables[a.var];
		switch (a.do) {
			case 'require': return `${head}${this.conds(`${at}|if`, a.if, '', timer?.shared, !timer)}`;
			// (Another variable: with a value of its own kind.)
			case 'set': return `${head} ${pick(at, of('set').map(([id, v]) => [id === a.var ? a : { do: 'set', var: id, value: fresh(v) }, id, id === a.var]), a)} to ${this._value(`${at}|value`, d?.type ?? 'boolean', d, a.value)}`;
			case 'inc': case 'dec': return `${head} ${variable('number')} ${num(`${at}|by`, a.by ?? 1)}`;
			case 'timer': return `${head} ${variable('timer')} for ${num(`${at}|seconds`, a.seconds)} s${a.seconds === 0 ? ' <small>(0: cancelled)</small>' : ''}`;
			case 'give': case 'take': return `${head} ${num(`${at}|count`, a.count ?? 1)} ${pick(`${at}|type`, this.types, a.type)}`;
			case 'energy': case 'shields': return `${head} by ${num(`${at}|by`, a.by)}`;
			case 'message': return `${head} ${pick(`${at}|id`, plain(messages), a.id)}`;
			case 'mark': case 'release': case 'remove': return `${head} ${thing()}`;
			case 'create': return `${head} ${pick(`${at}|type`, plain(this.objects), a.type)} in segment ${num(`${at}|segment`, a.segment)}`;
			case 'end': return `${head} ${pick(`${at}|ending`, plain(endings), a.ending)}`;
			default: return head;
		}
	}

	// ---------------------------------------------------------------- what's picked
	entity(id, e) {
		const at = `entities|${id}`, k = kindOf(e), def = k === 'object' ? this.campaign.objects[e.object.id] : null;
		const slots = { object: ['hit', 'contact', ...def?.hp > 0 ? ['destroyed'] : [], ...def?.pickup ? ['collected'] : []], robot: ['hit', 'destroyed'], reactor: ['destroyed'], powerup: ['collected'] }[k] ?? [];
		const out = [];
		if (k === 'object') out.push(row('Type', pick(`${at}|object|id`, plain(this.objects), e.object.id)));
		if (k === 'robot') {
			const c = e.robot.contains, powerups = Object.keys(this.gd.powerups ?? {}).filter(p => powerupKind(p)).map(p => [{ type: 'powerup', id: Number(p), count: c?.count ?? 1 }, (powerupKind(p).label ?? powerupKind(p).kind).toLowerCase(), c?.type === 'powerup' && c.id === Number(p)]);
			out.push(row('Carries', pick(`${at}|robot|contains`, [[undefined, 'what its kind does'], ...powerups], c), c ? `x ${num(`${at}|robot|contains|count`, c.count)}` : ''));
		}
		for (const slot of Object.keys(SLOTS)) if (slots.includes(slot) || e.on?.[slot]) out.push(this.handlers(`${at}|on|${slot}`, e.on?.[slot], SLOTS[slot]));
		return out.join('');
	}

	segment(seg, S) {
		const at = `segments|${seg}`, h = S.hazard, r = S.resource, t = S.transport;
		const out = ['<h3>ENVIRONMENT</h3>', row('Hazard', pick(`${at}|hazard`, [[undefined, 'none'], ...this.campaign.damageTypes.map(d => [{ rate: 10, ...h, type: d }, d, h?.type === d])], h), h ? `${num(`${at}|hazard|rate`, h.rate)} shields a second` : '')];
		if (h) out.push(this.conds(`${at}|hazard|when`, h.when, '<small>always, or only</small>', true));
		out.push(row('Refills or drains', pick(`${at}|resource`, [[undefined, 'nothing'], ...['energy', 'shields'].map(x => [{ rate: 10, ...r, type: x }, x, r?.type === x])], r), r ? `${num(`${at}|resource|rate`, r.rate)} a second <small>(- drains)</small>` : ''),
			row('Speed limit', num(`${at}|limit`, S.limit), '<small>units a second (none: empty)</small>'),
			row('Transport to', pick(`${at}|transport`, [[undefined, 'nowhere'], ...this.regions.map(x => [{ to: x }, x, t?.to === x])], t), t ? `segment ${num(`${at}|transport|segment`, t.segment)} facing ${pick(`${at}|transport|side`, [[undefined, 'into it'], ...SIDE_NAMES.map((n, k) => [k, `side ${k} (${n})`])], t.side)}` : ''));
		if (S.kind === 'matcen') out.push(S.active === false ? row('<small>Never makes any.</small>', cut(`${at}|active`, 'let it')) : this.conds(`${at}|active`, S.active, '<small>makes robots always, or only</small>', true));
		return out.join('');
	}

	// Side `at` ('segment/side'). `portal`: the opening there, if it is one; `id`, its id.
	side(at, id, portal) {
		const s = this.level.sides[at] ?? {}, a = `sides|${at}`, b = portal?.barrier, p = `portals|${id}|barrier`, out = [];
		if (b?.type === 'door') out.push('<h3>WHAT OPENS IT</h3>', row(...[['bump', 'a ship touching it'], ['shot', 'a shot']].map(([k, label]) => tick(`${p}|mech|${k}`, label, b.mech?.[k] !== false, true, false))), this.conds(`${p}|access`, b.access, '<small>for anyone, or only</small>'));
		if (b?.type === 'door' || b?.type === 'forcefield') out.push(this.conds(`${p}|hold`, b.hold, '<small>held open while</small>', true));
		if (b?.type === 'illusion') out.push(this.conds(`${p}|shownWhen`, b.shownWhen, '<small>there always, or only while</small>', true));
		out.push('<h3>EVENTS</h3>');
		if (portal && !portal.exit) out.push(row(tick(`${a}|checkpoint`, 'A checkpoint, flying out through it', s.checkpoint)),
			row('Flying out through it ends the level', pick(`${a}|exit`, [[undefined, 'no'], ['normal', 'yes'], ['secret', 'yes, for the secret level']], s.exit)));
		if (portal && !portal.exit || s.crossed) out.push(this.handlers(`${a}|crossed`, s.crossed, 'WHEN FLOWN OUT THROUGH'), row(tick(`${a}|others`, 'by robots, objects and shots too', s.others)));
		if (!portal || s.hit) out.push(this.handlers(`${a}|hit`, s.hit, SLOTS.hit));
		if (!portal) out.push(row('Other texture', s.alt ? `${esc(s.alt.m)} ${cut(`${a}|alt`)}` : `<button data-act="put" data-at="${esc(`${a}|alt|m`)}" data-value="${esc(J(this.texture))}">USE ${esc(this.texture)}</button>`),
			...s.alt ? [this.conds(`${a}|alt|when`, s.alt.when, '<small>shown while</small>', true)] : []);
		return out.join('');
	}

	// ---------------------------------------------------------------- the level, the campaign
	fold(key, title, body) {
		const on = this.open.has(key);
		return `<h3 class="fold" data-act="fold" data-arg="${esc(key)}">${on ? '&#9662;' : '&#9656;'} ${title}</h3>${on ? `<div class="in">${body()}</div>` : ''}`;
	}
	// Table `table`'s records: one line each, unfolded to form(at, record); `make`: what a new one starts as,
	// and `from`: the ids it may have, if not any.
	_records(table, title, records, form, make, from = null) {
		const all = Object.entries(records ?? {}), shown = all.filter(([id, r]) => !this.find || `${id} ${r.name ?? ''} ${r.subject ?? ''}`.toLowerCase().includes(this.find));
		const fresh = from ? `<select data-new="${table}" data-make="${esc(J(make))}"><option value="">+ add...</option>${from.filter(x => !records?.[x]).map(x => `<option>${esc(x)}</option>`).join('')}</select>`
			: `<input type="text" class="wide" data-new="${table}" data-make="${esc(J(make))}" placeholder="+ a new one's id">`;
		return this.fold(table, `${title} <small>${all.length}</small>`, () => shown.map(([id, r]) => {
			const key = `${table}|${id}`, on = this.open.has(key);
			return `<div class="record"><span class="fold" data-act="fold" data-arg="${esc(key)}">${on ? '&#9662;' : '&#9656;'} ${esc(id)}</span> ${cut(key, 'delete it')}${on ? `<div class="box">${form(key, r)}</div>` : ''}</div>`;
		}).join('') + row(fresh));
	}
	variables(table, title, records) {
		const own = table === 'variables';
		return this._records(table, title, records, (at, v) => {
			const same = Object.fromEntries(['name', 'description', 'scope'].filter(k => v[k] !== undefined).map(k => [k, v[k]])), type = v.type;
			return [row('Name', text(`${at}|name`, v.name)), row('For', text(`${at}|description`, v.description, 'what it says')),
				row('Kind', pick(at, [['boolean', 'true or false'], ['number', 'a number'], ['enum', 'one of a list'], ['timer', 'a timer']].map(([t, label]) => [t === type ? v : { ...same, type: t, ...t === 'enum' ? { values: ['first', 'second'] } : {} }, label, t === type]), v),
					own ? '' : pick(`${at}|scope`, [['shared', 'shared by everyone'], ['personal', 'each player\'s own']], v.scope ?? 'shared')),
				type === 'enum' ? row('Values', list(`${at}|values`, v.values)) : '',
				type === 'number' ? row('From', num(`${at}|min`, v.min), 'to', num(`${at}|max`, v.max), '<small>(empty: no limit)</small>') : '',
				row('Starts as', type === 'number' || type === 'timer' ? `${num(`${at}|initial`, v.initial ?? 0)}${type === 'timer' ? ' s' : ''}` : this._value(`${at}|initial`, type, v, v.initial ?? (type === 'enum' ? v.values?.[0] : false))),
				type === 'timer' ? this.handlers(`${at}|expired`, v.expired, 'WHEN IT RUNS OUT', { shared: own || v.scope !== 'personal', anywhere: !own }) : ''].join('');
		}, own ? { type: 'boolean' } : { scope: 'shared', type: 'boolean' });
	}
	// What the level has of its own, past its looks.
	region() {
		const { level } = this, reactor = Object.values(level.entities).some(e => e.reactor);
		return this.variables('variables', 'THIS LEVEL\'S VARIABLES', level.variables)
			+ (reactor && !level.settings.onReactorDown ? '' : this.fold('down', 'THE LAST BOSS DESTROYED', () => this.handlers('settings|onReactorDown', level.settings.onReactorDown, 'THEN')))
			+ this.fold('placed', `PLACED <small>${this.things.length}</small>`, () => this.things.filter(([, name]) => !this.find || name.toLowerCase().includes(this.find)).map(([id, name]) => `<div class="fold" data-act="goto" data-arg="${id}">${esc(name)}</div>`).join(''));
	}

	tables() {
		const { doc, campaign } = this;
		if (!doc) return '<small>Only the undermine mission has a campaign to edit.</small>';
		const graphic = (at, r) => row('Picture', text(`${at}|graphic`, r.graphic, 'a file in the mission\'s folder'));
		const levels = [[undefined, 'the mission\'s next'], [null, 'the end of the campaign'], ...plain(this.regions)];
		return [
			this.variables('c:variables', 'VARIABLES', doc.variables),
			this._records('c:messages', 'MESSAGES', doc.messages, (at, m) => [
				row('Kind', pick(at, [[m.ship ? m : { ship: true, sender: m.sender, text: m.text, graphic: m.graphic }, 'sent to the ship', !!m.ship], [m.ship ? { channel: campaign.channels[0], sender: m.sender, text: m.text, graphic: m.graphic } : m, 'on terminals', !m.ship]], m),
					m.ship ? '' : `channel ${pick(`${at}|channel`, plain(campaign.channels), m.channel)}`),
				row('From', text(`${at}|sender`, m.sender)), m.ship ? '' : row('Subject', text(`${at}|subject`, m.subject)), long(`${at}|text`, m.text), graphic(at, m),
				...m.ship ? [] : [this.conds(`${at}|when`, m.when, '<small>there always, or only</small>'),
					...(m.options ?? []).map((o, i) => `<div class="box">${row('Button', text(`${at}|options|${i}|label`, o.label), up(`${at}|options|${i}`), cut(`${at}|options|${i}`))}${this.handlers(`${at}|options|${i}|selected`, o.selected, 'WHEN PICKED')}</div>`),
					`<button data-act="put" data-at="${esc(`${at}|options|${m.options?.length ?? 0}`)}" data-value="${esc(J({ label: 'OK' }))}">+ BUTTON</button>`],
			].join(''), { ship: true, sender: 'SENDER', text: '...' }),
			this._records('c:objects', 'OBJECTS', doc.objects, (at, o) => [
				row('Sprite', 'clip', num(`${at}|sprite|vclip`, o.sprite?.vclip), 'or', text(`${at}|sprite|texture`, o.sprite?.texture, 'textures/....png')),
				row('Radius', num(`${at}|radius`, o.radius), 'strength', num(`${at}|hp`, o.hp), '<small>(empty: shots don\'t hurt it)</small>'),
				row(tick(`${at}|solid`, 'solid', o.solid), tick(`${at}|towable`, 'can be towed', o.towable), o.towable ? `weighs ${num(`${at}|mass`, o.mass)}` : ''),
				row('Touched, it\'s', pick(`${at}|mode`, [[undefined, 'nothing more'], ['terminal', 'a terminal'], ['save', 'a save station']], o.mode), o.mode === 'terminal' ? `of channels ${list(`${at}|channels`, o.channels)}` : ''),
				row('Picked up, it gives', pick(`${at}|pickup`, [[undefined, 'nothing'], ...this.types.map(([id, name]) => [{ quantity: 1, ...o.pickup, type: id }, name, o.pickup?.type === id])], o.pickup), o.pickup ? `x ${num(`${at}|pickup|quantity`, o.pickup.quantity ?? 1)}` : ''),
			].join(''), { sprite: { vclip: 36 }, radius: 3 }),
			this._records('c:inventory', 'ITEMS', doc.inventory, (at, t) => {
				const m = t.mode ?? {}, key = ['maxShields', 'maxEnergy', 'maxSpeed'].find(k => m[k] !== undefined);
				return [row('Name', text(`${at}|name`, t.name)), row('At most', num(`${at}|max`, t.max)),
					row('Having it', pick(`${at}|mode`, [[undefined, 'does nothing'], ...campaign.damageTypes.map(d => [{ resist: d }, `protects from ${d}`]), ...[['maxShields', 'raises the most shields', 50], ['maxEnergy', 'raises the most energy', 50], ['maxSpeed', 'raises the top speed', 10]].map(([k, label, n]) => [{ [k]: m[k] ?? n }, label])], t.mode), key ? `by ${num(`${at}|mode|${key}`, m[key])} each` : ''),
					row('When the ship\'s destroyed', pick(`${at}|disposition`, [['spew', 'it\'s left there'], ['destroy', 'it\'s lost'], ['retain', 'it\'s kept']], t.disposition ?? 'spew'))].join('');
			}, { name: 'NEW ITEM', max: 1, disposition: 'retain' }),
			this._records('c:endings', 'ENDINGS', doc.endings, (at, e) => row('Title', text(`${at}|title`, e.title)) + long(`${at}|text`, e.text) + graphic(at, e), { title: 'THE END', text: '...' }),
			this._records('c:robots', 'ROBOTS', doc.robots, (at, r) => row(tick(`${at}|towable`, 'can be towed', r.towable)) + this.conds(`${at}|targetWhen`, r.targetWhen, '<small>goes after everyone, or only</small>'), {}, this.robots.map(String)),
			this._records('c:materials', 'TEXTURES THAT HURT', doc.materials, (at, m) => row('Kind', pick(`${at}|type`, plain(campaign.damageTypes), m.type), num(`${at}|damage`, m.damage), 'shields a second, pushes', num(`${at}|impulse`, m.impulse)), { type: campaign.damageTypes[0] }),
			this._records('c:regions', 'WHERE EXITS LEAD', doc.regions, (at, r) => row('Exit', pick(`${at}|next`, levels, r.next)) + row('Secret exit', pick(`${at}|secret`, levels, r.secret)), { next: null }, this.regions),
			this.fold('ship', 'THE SHIP', () => this._ship(doc.ship ?? {})),
			this.fold('names', 'NAMES', () => row('Campaign', text('c:|name', doc.name)) + row('Channels', list('c:|channels', doc.channels, 'public, security')) + row('Damage', list('c:|damageTypes', doc.damageTypes, 'heat, cold'))),
		].join('');
	}
	_ship(s) {
		const n = (k, label) => `${label} ${num(`c:|ship|${k}`, this.campaign.ship[k])}`;
		const loadout = (k, label) => {
			const at = `c:|ship|${k}`, has = s[k];
			return `<div class="box">${label}${!has ? row('<small>the usual</small>', `<button data-act="put" data-at="${at}" data-value="${esc(J(CLASSIC_INVENTORY))}">CHANGE</button>`)
				: Object.entries(has).map(([t, x]) => row(num(`${at}|${t}`, x), esc(this.types.find(y => y[0] === t)?.[1] ?? `${t} (not found)`), cut(`${at}|${t}`))).join('')
					+ row(pick(at, this.types.filter(([t]) => !(t in has)).map(([t, name]) => [{ ...has, [t]: 1 }, name]), undefined, '+ add...'))}</div>`;
		};
		return row(n('maxEnergy', 'Most energy'), n('maxShields', 'shields')) + row(n('initialEnergy', 'Starts with energy'), n('initialShields', 'shields')) + row(n('respawnEnergy', 'A new ship has energy'), n('respawnShields', 'shields'))
			+ row(n('capacity', 'Kinds of things it can carry')) + loadout('initial', 'Starts with') + loadout('respawn', 'A new ship has');
	}
}
