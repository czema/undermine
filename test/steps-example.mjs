// Example steps for cdp.mjs: wait for the intro screen, start the level picked
// (game.settings: descent level 1 in a fresh browser), report where the ship is.
export default async function ({ evaluate, shot, sleep }) {
	const until = async expr => { for (let i = 0; i < 120 && await evaluate(expr) !== true; i++) await sleep(500); };
	await until(`!!window.game && game.state === 'intro'`);
	await evaluate('game.start()');
	await until(`game.state === 'playing'`);
	await sleep(1000);
	console.log('ship at', await evaluate('game.player.position.toArray().map(v => v.toFixed(1)).join(", ")'));
	await shot('example.png');
}
