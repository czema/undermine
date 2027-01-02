// The editor opens on the demo level: the picture beside its panels, the
// forms' changes made and undone, the panels in a window of their own and
// back, and the level played from there with its variables and events shown.
// Nothing is saved.
export default async function ({ evaluate, shot, sleep, send }) {
	const until = async (expr, s = 120) => { for (let i = 0; i < s && await evaluate(expr) !== true; i++) await sleep(250); return evaluate(expr); };
	const say = async (what, expr) => console.log(what, JSON.stringify(await evaluate(expr)));
	const idle = `game.state === 'edit' && !!game.editor && !game.editor.busy`;
	if (await until(`!!window.game && game.state === 'intro'`) !== true) { console.log('NO INTRO'); return; }
	await evaluate(`location.hash = '#edit&level=undermine/demo01'`);
	await sleep(1000);
	if (await until(idle) !== true) { console.log('NO EDITOR:', await evaluate('game.state')); await shot('ed-fail.png'); return; }
	await evaluate(`window.ed = game.editor; window.q = s => ed.root.querySelector(s); window.change = (s, v) => { const el = typeof s === 'string' ? q(s) : s; if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); return ed.work; }; window.click = s => q(s).click(); 0`);
	await say('problems', `q('#edProblems').textContent.trim()`);
	await say('the picture\'s share', `[game.editor.app.renderer.domElement.clientWidth / innerWidth, ed.root.getBoundingClientRect().width / innerWidth, game.camera.aspect.toFixed(3) === (Math.round(innerWidth * .7) / innerHeight).toFixed(3)]`);
	// The switch: a handler added with the forms, then undone.
	await evaluate(`ed.select({ entity: Number(Object.entries(ed.level.entities).find(([, e]) => e.object?.id === 'gate_switch')[0]) }); ed.show(); ed.flyTo(); 0`);
	await sleep(700);
	await shot('ed-picked.png');
	await say('handlers', `(async () => { const at = 'entities|' + ed.sel.entity + '|on|hit|1|0', sel = q('[data-at="' + at + '"]'), o = [...sel.options].find(o => o.textContent === 'set');
		await change(sel, o.value); const on = JSON.stringify(ed.level.entities[ed.sel.entity].on.hit[1]); await ed.undo(); return [on, ed.level.entities[ed.sel.entity].on.hit.length]; })()`);
	await until(idle);
	// The level's timer: what it does when it runs out (tried below).
	await say('a timer\'s handler', `(async () => { ed.pane = 'level'; ed.layout(); click('[data-arg="variables"]'); click('[data-arg="variables|gate_override"]'); const at = 'variables|gate_override|expired|0|0', sel = q('[data-at="' + at + '"]');
		await change(sel, [...sel.options].find(o => o.textContent === 'set').value); const v = q('[data-at="' + at + '"][data-as="json"]:nth-of-type(2)'); return [ed.level.variables.gate_override.expired, [...sel.options].map(o => o.textContent), ed.problems.length, !!v]; })()`);
	await evaluate(`q('[data-at="variables|gate_override|expired|0|0"]').scrollIntoView({ block: 'center' })`);
	await shot('ed-timer.png');
	await evaluate(`ed.undo()`);
	await until(idle);
	// A segment's hazard, a bad reference, a campaign variable.
	await say('hazard', `(async () => { ed.mode = 'segment'; ed.select({ seg: Number(Object.keys(ed.level.segments)[0]), k: 0 }); ed.show(); const s = ed.cur[0], sel = q('[data-at="segments|' + s + '|hazard"]');
		await change(sel, [...sel.options].find(o => o.textContent === 'heat').value); await change('[data-at="segments|' + s + '|hazard|rate"]', '35'); return ed.level.segments[s].hazard; })()`);
	await say('transport to the pad that comes back', `(async () => { const s = ed.cur[0], sel = q('[data-at="segments|' + s + '|transport"]');
		await change(sel, [...sel.options].find(o => o.textContent === 'undermine/demo02').value); return [ed.level.segments[s].transport, ed.problems.length]; })()`);
	await say('a bad one is a problem', `(async () => { await change('[data-at="segments|' + ed.cur[0] + '|transport|segment"]', '9999'); return ed.problems.map(p => p.text); })()`);
	await say('a new variable', `(async () => { ed.pane = 'campaign'; ed.layout(); click('[data-arg="c:variables"]'); await change('[data-new="c:variables"]', 'alarm'); return [ed.draft.campaign.variables.alarm, ed.draft.campaignDirty, !!q('[data-at="c:variables|alarm|name"]')]; })()`);
	await shot('ed-campaign.png');
	await say('all undone', `(async () => { while (ed.draft.done.length) await ed.undo(); return [ed.draft.campaign.variables.alarm ?? null, ed.problems.length]; })()`);
	// What's half typed survives the panels shown again.
	await say('typing kept', `(() => { ed.pane = 'level'; ed.layout(); const t = q('[data-set="title"]'); t.focus(); t.value = 'Half typ'; ed.show(); const n = q('[data-set="title"]'); return [n !== t, n.value, document.activeElement === n, (n.value = n.defaultValue) && n.blur()]; })()`);
	await shot('ed-level.png');
	// Out, in a window of its own (a user's click), and played from there.
	const clicked = expr => send('Runtime.evaluate', { expression: expr, userGesture: true, awaitPromise: true, returnByValue: true });
	await clicked(`click('[data-act="dock"]')`);
	await sleep(500);
	await say('undocked', `[!!ed.out, ed.root.ownerDocument !== document, ed.app.renderer.domElement.clientWidth / innerWidth, ed.out?.document.title, ed.out?.getComputedStyle(ed.root).width, ed.out?.innerWidth, [...ed.root.querySelectorAll('.tiles img')].slice(0, 3).map(i => i.src)]`);
	await evaluate(`(async () => { ed.draft.set('variables', 'gate_override', { ...ed.level.variables.gate_override, expired: [[{ do: 'set', var: 'reactor_down', value: true }]] }); ed.draft.commit('a handler'); await ed.play(false, true); })()`);
	await until(`game.state === 'playing'`);
	await sleep(1500);
	await say('running', `[q('#edAt').textContent, ed.root.hidden, q('section.on').dataset.pane, q('[data-live="var gate_override"]').value]`);
	await say('changed from the panel', `(async () => { change('[data-live="var gate_override"]', '30'); change('[data-live="inv heat_suit"]', '1'); await new Promise(r => setTimeout(r, 800)); return [game.room.doors.list.find(d => d.def.type === 'forcefield')?.state, game.player.caps.resist.has('heat'), Number(q('[data-live="var gate_override"]').value) > 20]; })()`);
	await evaluate(`(() => { const o = game.room.objects.list.find(o => o.type === 'gate_switch'); o.damage(10, null, null, game.player, 0); })()`);
	await sleep(600);
	await say('events', `q('#edLog').textContent`);
	await evaluate(`change('[data-live="var gate_override"]', '0')`);
	await sleep(600);
	await say('cancelled', `[game.room.gameplay.get('reactor_down'), ed.log.length]`);
	await evaluate(`change('[data-live="var gate_override"]', '0.1')`);
	await sleep(600);
	await say('run out', `[game.room.gameplay.get('reactor_down'), q('#edLog').textContent.split('\\n').slice(0, 2)]`);
	await evaluate(`game.editor.resume()`);
	await until(idle);
	await say('back', `[game.state, q('section.on').dataset.pane, ed.log.length]`);
	// Played again, the campaign starts over; a ride to another level and back leaves the editor on this one.
	await evaluate(`ed.play(false, true)`);
	await until(`game.state === 'playing'`);
	await say('over again', `[game.room.gameplay.get('gate_override'), game.player.inventory.has('heat_suit')]`);
	await evaluate(`(() => { const s = game.room.level.segments.find(s => s.transport), p = game.player; p.position.fromArray(s.center); p.velocity.set(0, 0, 0); p.segment = s.id; })()`);
	await until(`!document.getElementById('transport').hidden`);
	await evaluate(`document.getElementById('transportGo').click()`);
	await until(`game.room.name === 'undermine/demo02' && game.state !== 'loading'`);
	await say('rode to', `[game.room.name, q('#edAt').textContent]`);
	await evaluate(`game.editor.resume()`);
	await until(idle);
	await say('the editor on', `[ed.name, game.room.name, ed.problems.length]`);
	// Its window closed: docked again.
	await evaluate(`ed.out.close()`);
	await sleep(800);
	await say('docked', `[!!ed.out, ed.root.ownerDocument === document, ed.app.renderer.domElement.clientWidth / innerWidth, ed.root.hidden]`);
	await evaluate(`ed.draft.dirty = ed.draft.campaignDirty = false; 0`);
}
