// Run with: node test/demo.test.mjs
// The demo campaign (undermine/demo01, demo02; utils/make-demo.mjs):
// the worked scenarios of docs/Gameplay-Architecture.md §9 run in a Room.
import '../server/env.js';
const { Room, TICK } = await import('../public/src/room.js');
const { grant } = await import('../public/src/inventory.js');

const effects = { clips: new Map(), playClip: () => false, flash() {}, sparks() {}, track: () => ({}), untrack() {} };
const sfx = { play() {}, playFile() {}, playId() {} };
const env = { headless: true, effects, sfx, hud: { message() {}, flash() {} }, notice() {} };
const assert = (ok, what) => { if (!ok) { console.error('FAIL: ' + what); process.exit(1); } console.log('ok: ' + what); };

const room = new Room(env, { seed: 5, solo: true });
const pilot = room.join(1);
const inbox = [];
room.onShipMessage = (ship, id) => inbox.push(id);
await room.load('undermine/demo01', 1);
const s = pilot.ship, g = room.gameplay;
assert(room.campaign.id === 'undermine' && !room.campaign.warnings.length, `campaign loads clean (${room.campaign.warnings.join('; ')})`);
room.step();

// Scenario 1: the switch holds the forcefield open for 30 seconds, and the
// indicator wall goes with it.
const field = room.doors.list.find(d => d.def.type === 'forcefield');
const sw = room.objects.list.find(o => o.type === 'gate_switch');
const indicator = room._altWalls[0];
assert(field && sw && indicator, 'the gate, its switch and its indicator exist');
assert(field.solid !== false && field.state === 'closed', 'the field starts up');
assert(room.projectiles.targets().includes(sw), 'the switch is a shot target');
sw.damage(10, null, null, s);
room.step();
assert(field.state === 'open' || field.state === 'opening', 'a hit drops the field');
assert(indicator.shownTexture === indicator.alt.m, 'the indicator changes while the override runs');
g.clock += 31; // (31 seconds pass)
room.step();
assert(field.state === 'closed' || field.state === 'closing', 'expiry raises the field again');
assert(indicator.shownTexture === indicator.texture, 'the indicator is back');

// Scenario 4, first half: the public terminal's offer, accepted.
const offerMsg = room.campaign.messages.job_offer;
assert(g.eval(offerMsg.when, { player: 1, ship: s }), 'the offer is available');
g.run(offerMsg.options[0].selected, { event: 'OptionSelected', player: 1, ship: s });
assert(g.get('offer', 1) === 'accepted' && g.get('security_job', 1) === true, 'accepting takes the job');
assert(!g.eval(offerMsg.when, { player: 1, ship: s }), 'the offer is gone once taken');
const claim = room.campaign.messages.claim_pay;
assert(!g.eval(claim.when, { player: 1, ship: s }), 'no payment before the generator falls');

// The heat corridor burns until the generator is down; the suit shrugs it off.
const heatSeg = room.level.segments.findIndex(x => x.hazard);
assert(heatSeg >= 0, 'the heat corridor exists');
s.segment = heatSeg; s.invuln = 0;
let had = s.shields;
room._environment([s], TICK);
assert(s.shields < had, 'the heat burns');
grant(s, 'heat_suit', 1, room.campaign);
had = s.shields;
room._environment([s], TICK);
assert(s.shields === had, 'the thermal suit suppresses it');

// Scenario 2: the generator's destruction, its consequences by the job taken.
const generator = room.objects.list.find(o => o.type === 'generator');
assert(generator?.hp === 60, 'the generator stands');
generator.damage(60, null, null, s);
assert(g.get('reactor_down') === true, 'the generator is down');
assert(g.get('security_rep', 1) === 25, 'security pays its respects');
assert(g.get('research_rep', 1) === 50, 'research rep untouched (job declined for them)');
assert(inbox.includes('security_thanks') && !inbox.includes('research_loss'), 'only the security pager came');
assert(g.eval(claim.when, { player: 1, ship: s }), 'the payment message is eligible now');
g.run(claim.options[0].selected, { event: 'OptionSelected', player: 1, ship: s });
assert(g.get('security_rep', 1) === 50 && g.get('offer', 1) === 'paid', 'the claim pays');
assert(!g.eval(claim.when, { player: 1, ship: s }), 'and only once');
// The suitless corridor is safe now.
const bare = room.join(2).ship;
bare.segment = heatSeg; bare.invuln = 0;
had = bare.shields;
room._environment([bare], TICK);
assert(bare.shields === had, 'the vents are off');

// Scenario 3: the core pushed (or towed) into the dock installs itself; the
// vault door opens on it.
const core = room.objects.list.find(o => o.type === 'core');
const [dockSide] = [...room.level.sides.entries()].find(([, sd]) => sd.others);
const dockSeg = Math.floor(dockSide / 6), dockK = dockSide % 6;
const vaultDoor = room.doors.list.find(d => d.def.hold?.some(c => c.var === 'core_installed'));
assert(core && vaultDoor && vaultDoor.state === 'closed', 'the core and the held vault door exist');
core.lastSeg = dockSeg;
core.segment = room.level.segments[dockSeg].neighbors[dockK];
core.movedBy = s;
room._crossings([s]);
assert(g.get('core_installed') === true, 'the delivery installs the core');
assert(!room.objects.list.includes(core), 'and takes it away');
room.step();
assert(vaultDoor.state === 'open' || vaultDoor.state === 'opening', 'the vault opens');

// The ending: the vault switch commits at tick end, attributed.
const endSwitch = room.objects.list.find(o => o.type === 'end_switch');
endSwitch.damage(1, null, null, s);
room.step();
assert(room.ended === 'ending' && room.ending.ending === 'delivered' && room.ending.player === 1, 'the delivered ending commits');

// The transports point at each other.
const pad = room.level.segments.find(x => x.transport);
assert(pad?.transport.to === 'undermine/demo02', 'the pad rides to the cave');

// demo02: the arrival pad home, the checkpoint side, and robot eligibility:
// robot 4 hunts only while the generator runs; a provoked one hunts anyway.
const room2 = new Room(env, { seed: 6, solo: true });
const p2 = room2.join(1);
await room2.load('undermine/demo02', 1);
const s2 = p2.ship;
room2.step();
const pad2 = room2.level.segments.find(x => x.transport);
assert(pad2?.transport.to === 'undermine/demo01', 'the cave rides home');
assert([...room2.level.sides.values()].some(sd => sd.checkpoint), 'the cave has a checkpoint');
const hunter = room2.enemies.list.find(e => e.robotId === 4), tame = room2.enemies.list.find(e => e.robotId === 3);
assert(hunter && tame, 'both robots spawned');
assert(room2.enemies._ok(hunter, s2), 'robot 4 hunts while the generator runs');
room2.gameplay.set('reactor_down', true);
assert(!room2.enemies._ok(hunter, s2), 'robot 4 stands down once it falls');
hunter.provoked.add(s2.id);
assert(room2.enemies._ok(hunter, s2), 'unless provoked');
assert(room2.campaign.robots[3].towable && room2.objects.list.some(o => o.type === 'ammo_cache'), 'the cave has its tow demo and supplies');

console.log('all passed');
process.exit(0);
