// The tractor beam live (demo01): its cone in the rear view, what's in it
// ringed and what isn't not, and a ship message in the HUD.
export default async function ({ evaluate, shot, sleep }) {
	const until = async (expr, s = 120) => { for (let i = 0; i < s && await evaluate(expr) !== true; i++) await sleep(500); return evaluate(expr); };
	if (await until(`!!window.game && game.state === 'intro'`) !== true) { console.log('NO INTRO'); return; }
	await evaluate(`game.start('undermine/demo01')`);
	if (await until(`game.state === 'playing'`) !== true) { console.log('NOT PLAYING'); return; }
	await sleep(500);
	await evaluate(`(game.room.gameplay.hooks.give(game.player.id, 'tractor', 1), game.room.gameplay.hooks.message(game.player.id, 'security_thanks'), true)`);
	console.log('message:', await evaluate(`document.getElementById('feedLines').lastChild?.textContent`));
	// The ship where the gate room opens, and the core put behind it, then ahead.
	await evaluate(`(() => { const p = game.player, r = game.room, core = r.objects.list.find(o => o.type === 'core'), i = r.level.segments.findIndex(s => s.neighbors.includes(p.segment));
		p.position.set(...r.level.segments[i].center); p.quaternion.identity(); window.put = z => { p.velocity.set(0, 0, 0); core.velocity.set(0, 0, 0); core.position.copy(p.position); core.position.z += z; core.object.position.copy(core.position); }; })()`);
	await evaluate(`dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' }))`);
	const ring = () => evaluate(`document.getElementById('tow').style.display`);
	await evaluate('put(15)'); await sleep(700);
	console.log('behind: cone', await evaluate(`game.camera.children.some(c => c.material?.uniforms?.time && c.visible)`), 'ring', await ring());
	await shot('tow-behind.png');
	await evaluate('put(-15)'); await sleep(700); // (the empty cone to be seen, too)
	console.log('ahead: ring', await ring());
	await shot('tow-ahead.png');
	await evaluate('game.player.quaternion.set(0, 1, 0, 0), put(-15)'); await sleep(700); // (turned round: the start room, dark, behind, and the core)
	await shot('tow-dark.png');
	await evaluate(`dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR' }))`); await sleep(400);
	console.log('looking ahead: cone', await evaluate(`game.camera.children.some(c => c.material?.uniforms?.time && c.visible)`));
	await shot('tow-message.png');
}
