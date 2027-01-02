# Gameplay architecture

**6DOF campaign engine · Developer specification · Revision 1**

This document defines the gameplay runtime, its authoring contract and acceptance criteria. It adds to the existing engine architecture. Rendering, network transport and asset formats remain outside its scope. Names below describe semantics. Examples use pseudocode and do not prescribe a serialization format.

**Terms.** A *level* is a loadable component of a campaign, kept in a file of its own and loaded and simulated as a unit. *Region* has no technical meaning: informally, it is some part of a level.

**Core rule.** Players share one physical world. Each player owns their progress, knowledge and possessions. Gameplay occurrences execute finite lists of actions. Variables hold data. Conditions read data. Changing a variable never dispatches an event.

**Reading guide**

- [World and time](#1-world-and-time) covers initialization, persistence, variables and evaluation.
- [Event contract](#2-event-contract) defines bindings, context, control flow and all actions.
- [Environment](#3-environment) covers doors, materials, hazards and resources.
- [Possessions and ships](#4-possessions-and-ships) covers pickups, weapons, effects and towing.
- [Combat](#5-combat) covers targeting and attribution.
- [Communications and navigation](#6-communications-and-navigation) covers player knowledge and travel.
- [Death and restoration](#7-death-and-restoration) defines recovery boundaries.
- [Authoring and diagnostics](#8-authoring-and-diagnostics) specifies the editor and test tools.
- [Worked scenarios](#9-worked-scenarios) and [acceptance tests](#10-acceptance-tests) exercise the contracts together.
- [Appendix A](#appendix-a-defaults-reference) consolidates every default the engine applies when the author writes nothing.

## 1. World and time

### Campaign initialization

Load the campaign manifest, variable dictionary, level references and global transforms, object and pickup definitions, environmental damage identifiers, materials, channels, messages, endings and resource references. Resolve IDs before simulation. Use stable authored instance IDs within each level and collision-free runtime IDs for created objects. Preserve runtime identity through unloading and restoration.

The campaign specifies `start_level`, ship defaults and separate initial and respawn loadouts including energy, shields and item quantities. Initialize shared variables once and personal variables once per participant. Assign placed `player_start` objects in stable order by player index modulo start count. Require at least one start. Use its transform for the first checkpoint. Warn about potential overlap when the intended player count exceeds the available starts.

Solo, competitive campaign and anarchy use the same simulation. Anarchy uses purpose-built levels and can use a minimal campaign definition. Players may cooperate voluntarily. There are no shared parties, helper ships or automatic compensation for resources acquired or destroyed by another player. The designer controls alternative routes and duplicate equipment placements.

### Ownership and persistence

- **Campaign** owns the clock, shared variables, each level's state, active levels and pending ending.
- **Player** owns personal variables, inbox and read status, automap knowledge and markers, checkpoint and association with a ship. Preserve these across ordinary death.
- **Ship** owns position, motion, energy, shields, inventory, temporary effects and active equipment interactions.
- **Level** owns physical instances, robot health, position and provocation, dropped items, consumed or removed placements, structural changes and resumable machinery state. Store enough motion and AI state to resume consistently. Derived values can be recomputed.

Initialize geometry and placements from the level once. On subsequent loads restore the persisted state, including removals, before evaluating shared environmental conditions. Initialize driven surfaces and doors to the correct state before releasing the player. Never reintroduce consumed pickups or destroyed robots by reapplying original placements.

Simulate a level while at least one player occupies it. The server may simulate several concurrently. Suspend physical simulation when the last player leaves. Do not integrate missed physics, replenish unattended resources or run background AI. An active destination retains its current simulation when another player arrives.

There is one campaign simulation clock. In-game maps, messages and terminals leave it running. Explicit solo pause conceals the play view and suspends simulation. Multiplayer play continues. Save the clock with the world. Offline wall-clock time does not consume saved durations.

### Variable dictionary

Each entry declares a stable ID, display name, description, scope, type and initial value. Types are Boolean, number, enumerated string and timer. Enumerated strings require a declared set. Numeric bounds are optional and inclusive. Clamp every numeric write to declared bounds, including increments and decrements. Validate initial values. Use ordinary variables for reputation and historical accomplishments. Reputation qualifies players for privileges without being spent.

A timer stores an expiration relative to campaign time. Initialize from a duration, normally zero. A timer is active exactly while its expiration exceeds the current clock. SetTimer replaces the remaining duration. Zero immediately deactivates it. Reject negative durations. Both scopes are supported. Conditions test only active or inactive.

A timer's definition can carry OnExpired handlers, run when the clock passes its expiration. This is a world event, as a side crossing is, unconnected to whatever started the timer. SetTimer with zero cancels: the timer is inactive at once and OnExpired does not fire, even if the timer had run out with its handlers still to run. An action so never causes an event. To make a timer run out now, set it to a small duration such as 0.1.

### Conditions and evaluation

A condition list is a conjunction. Stop at the first failed comparison. Support equality and inequality for compatible values, ordering for numbers, and active/inactive for timers. Expose these operands through typed editor selectors.

- Declared variables in the applicable scope.
- Inventory count by type, with zero for absent entries.
- Intrinsic ship properties including current energy, shields, cloaking and invulnerability.
- Available event context, including object instance, type, category, player identity and applicable weapon or damage data.

No scripts, nested expressions or OR blocks. Separate handlers can express independent alternative consequences. Both run when both qualify. Missing required context fails a comparison even for inequality.

Evaluate requirements at execution, robot eligibility at acquisition, access on an opening attempt and messages on terminal use. Recheck message eligibility on selection because time and other participants continue advancing. Refresh after a selection. An expired offer cannot be redeemed through a stale menu.

### Environmental revision

Keep one shared revision and one last-evaluated revision per active level. Increment the shared revision on actual changes to shared variables. Detect shared timer expiration once per active-to-inactive transition, even in ticks without writes. Scanning active timers is sufficient. A restarted timer must invalidate its former expiration. Personal timer checks can read the clock directly.

On load, force a complete evaluation of the level's conditional properties. During play compare revisions each simulation tick and reevaluate the level's conditional properties only on mismatch. Multiple writes can coalesce. Update the recorded revision after evaluation. Personal changes never drive shared geometry.

A practical tick order is to advance the clock and reconcile expirations, resolve gameplay occurrences with their handlers, reconcile any further dirty levels, then commit a pending ending. Ensure expired conditions are current before relevant physics decisions. Handler reads see prior variable writes immediately. Environmental reconciliation only updates desired physical properties. It cannot write variables, dispatch handlers or replay a door animation when the desired state is unchanged.

## 2. Event contract

### Binding sites

Expose compatible event slots on authored instances. Each populated slot holds an ordered list of independent handlers. Each handler holds an ordered list of actions. Omit empty slots from saved data. The editor offers Add Handler and explicit ordering.

- **Placed object** — OnContact on initial contact, OnHit on weapon impact, OnDestroyed after ordinary gameplay destruction and OnCollected after successful physical pickup. Offer only meaningful slots. Terminals respond to player bumps and never to shots. A shootable switch can respond without taking lethal damage.
- **Segment side** — SideCrossed on the outgoing side of the segment being exited. A wall object is unnecessary. The facing side handles the reverse direction independently. A crossing fires once per actual transition. No SegmentEntered or SegmentExited slots.
- **Terminal message option** — OnSelected when that option is selected. Reading, ignoring and closing have no designer event.
- **Timer** — OnExpired when it runs out, on the variable's definition. Cancelled or started again first, it does not fire. A personal timer's responsible player is its owner; a shared timer has none.

Do not expose player lifecycle events. Type definitions supply intrinsic behavior. Only individual authored placements carry object handlers. Spawned and ejected objects inherit intrinsic behavior with no authored bindings.

For SideCrossed, default `allow_non_player_objects` to false. When true, include all physical object types, including players. The handler can narrow by context. Reuse actual physics transitions, including intermediate sides crossed at high speed. Check for a binding and eligible category before allocating context or evaluating conditions. Process checkpoint designation separately for players.

### Execution and context

Capture immutable occurrence data before running handlers. Include the triggering level, segment and side, relevant object IDs and types, source, affected or crossing object, responsible player where available, and applicable weapon and damage information. Present role-specific selectors such as “crossing object” in the editor. Bind the responsible player once for the occurrence. Object identity survives in the snapshot even if its live instance is removed.

1. Dispatch handlers in authored order. Finish one occurrence before processing the next.
2. Evaluate each action against current live state and the immutable occurrence. Earlier changes are visible to later actions and handlers.
3. A failed Require ends only its handler. Keep earlier changes. Continue with the next handler.
4. Skip a player-dependent action without valid context and log a diagnostic. Never choose a substitute player or broadcast the effect. Unavailable live object targets produce a diagnostic and no operation.
5. Actions cannot dispatch events, directly or indirectly. No event invocation, variable-change handlers, loops, branches or delayed event queues. Later simulation occurrences remain valid, a timer running out among them. For example, adding inventory never fires OnCollected. A newly created pickup can be collected on a subsequent physics update.

Direct physical targets must belong to the triggering level. A shared variable can affect other levels through declarative properties. Never load another level solely to run an action.

### Action reference

Parameters below use symbolic IDs. Validate scope, type and applicable target roles at authoring time wherever possible.

**Control and variables**

- `Require(conditions)` continues only if all comparisons pass.
- `Set(variable, value)` assigns a compatible non-timer value.
- `Increment(variable, amount)` and `Decrement(variable, amount)` adjust numeric values and apply bounds.
- `SetTimer(variable, seconds)` sets expiration to current campaign time plus the duration, including zero.

**Player state**

- `AddInventory(type, count)` and `RemoveInventory(type, count)` transfer a positive quantity directly. Apply all or none. Insufficient capacity or quantity leaves inventory unchanged and execution continues. No world pickup, ejection or collection event. No capacity-test condition. A subsequent reward flag can therefore be set even if the player forfeits the item.
- `ModifyEnergy(delta)` and `ModifyShields(delta)` apply signed adjustments bounded by zero and the effective maximum. Zero is the floor for direct adjustment. Keep direct adjustments outside the combat damage and destruction pipeline.
- `DeliverMessage(shipMessageId)` adds the referenced notification to the responsible player's inbox.
- `AutomapShowObject(instance)` records a current-level object's location for that player without revealing geometry.

**Physical objects**

- `CreateObject(type, segment)` places an instance at the local segment center with a new runtime ID. No authored handler, returned variable or creation event.
- `ReleaseTractorBeam(towedObject)` detaches that object from its towing ship.
- `RemoveObject(instance)` removes a live object and clears attachments silently. No explosion, loot, destruction handler or collection behavior. Accept a valid event object reference where applicable.

**Campaign**

- `EndGame(endingId)` requests a campaign-wide ending for the responsible player. Capture the winner and ending together. Continue the remaining actions, handlers and simulation tick. Commit once at tick end for everyone. Use first valid request in authoritative processing order as the tie rule. Missing attribution cannot win. An ending supplies narrative text and an optional graphic.

There are no actions for direct destruction, doors, materials, checkpoints, mission status, faction management, concealment or event dispatch. Checkpoints are side metadata. Shared environmental state follows conditions.

## 3. Environment

### Doors and forcefields

Configure contact and weapon activation independently. With an enabled mechanism and no access condition, ordinary opening is unrestricted. Otherwise evaluate access using the contacting player or the responsible player behind the projectile. Missing context fails a restricted request. Access controls who can initiate opening. Anyone can traverse the resulting opening.

A separate optional shared hold-open condition forces opening and prevents automatic closure while true. On a true-to-false transition request immediate closure, respecting obstructions and retrying when clear. A steady false value leaves normal activation and closing behavior intact. Omitted hold control leaves the ordinary door entirely autonomous. There is no locked flag.

A forcefield is a door that blocks all physical passage when closed, disables both activation mechanisms and uses a hold-open condition. Disable ordinary timed auto-close. Releasing the hold still requests closure. Assign a suitable material for appearance, damage and repulsion. No forcefield-specific simulation.

### Materials and volumes

Every wall has a primary material and may have one alternate selected by a shared condition. Use the primary when the condition is absent or false. Material changes update appearance and contact properties together, without changing structural blastability or solidity. A material may define contact damage, damage type, contact impulse and visual properties such as haze. Apply the outward impulse once on initial contact, along the separating normal. Preserve ordinary contact damage cadence. Contact alone never implies immersion.

A segment may independently apply typed environmental shield damage per second to occupants. Configure a type, magnitude and optional shared activation condition. Omission means continuously enabled. Integrate over occupied simulation time. Material and volume damage may coexist. Keep visual intensity independent of damage.

Register designer-defined environmental identifiers such as heat, cold and radiation. One EnvironmentalResistance equipment mode specifies an identifier. Possession completely suppresses matching typed damage from surfaces and volumes. Other types, physical impulse and untyped resource changes remain effective. Environmental hazards affect player ships. Robots receive no hazard damage or avoidance logic. Unprotected traversal can succeed through speed and sufficient shields.

### Resource modification

Any segment may specify a single `resource_type` of None, Energy or Shields and a signed `resource_rate` in units per second. Apply automatically throughout occupancy, bounded by zero and current capacity. Positive rates replenish indefinitely. Negative rates drain regardless of resistance. There is no separate activation condition. Use door access to restrict entry. Supply ammunition through pickups. Environmental speed limits and weapon suppression are outside this revision.

## 4. Possessions and ships

### Unified inventory

Use a configurable, generous slot limit. One entry per inventory type stores type ID and quantity. Weapons, ammunition, ordinary tools, upgrades and mission cargo share the same slots. Derive weapon selection and capabilities from entries. Immediate resources and timed ship effects do not occupy slots.

Object definitions specify an engine-recognized mode, its relevant parameters, pickup eligibility, quantity and stack maximum as applicable, plus death disposition. Keep physical pickup identity separate from the inventory type and quantity it grants. A single missile and a four-pack both increase one inventory entry. A towable object may explicitly disallow pickup.

Collect on contact only. A pickup succeeds when the entire amount fits under the type maximum and a slot exists if a new entry is needed. A rejected pickup remains physically unchanged. Never substitute energy for a duplicate weapon. Successful collection removes the placement and records the full quantity before processing its collection handler. Retain occurrence identity for that handler.

All ordinary inventory can be voluntarily ejected. Dropping and subsequent physical pickup implement player exchange. No trading or sale interface. Reuse valid pickup denominations for ejection and death. Group definitions by granted inventory type. Emit as many of the largest denomination as fit, then repeat in descending order. Discard any unrepresentable remainder. Five homing missiles produce a four-pack and a single when both exist. Five mines with only four-packs produce one pack. Never round up. For voluntary drops expose representable quantities to avoid accidental waste.

### Modes and consumption

Possession immediately confers the mode's capability. No installation, equipment slots or inventory activation state. A granted tool may still require an ordinary use input.

- Weapons and tools share firing infrastructure. A tool may deal zero damage. Support specialized engine behavior such as charge time through modes. Use projectile properties for physical vulnerability where practical.
- A weapon may consume itself or a referenced inventory type per shot. A homing missile is both usable weapon and expendable quantity. Check cost before firing and remove an exhausted entry. An ammunition entry alone does not confer an unrelated weapon.
- Maximum-shield and maximum-speed upgrades add the mode's amount multiplied by quantity. Sum like contributions. Set maximum quantity to one to prevent duplicate stacking of that type. Recompute from defaults on inventory changes. Raising capacity does not refill it. Lowering capacity clamps the current resource and discards excess without spawning pickups.
- Afterburner possession enables the existing energy-consuming thrust control. Environmental resistance and tractor capability follow possession. Keep specialized effects in engine modes without a general modifier language.
- Energy and shield pickups immediately adjust resources. Cloak and invulnerability pickups set independent ship expiration timestamps. When already active, accept only if remaining time is at most half the incoming duration. Reset to the full incoming duration from now. Never add durations. An ineligible pickup remains in the world. Effects begin on pickup, cannot be dropped and expire with the ship or clock.

### Tractor beam

While the pickup is possessed, rear view indicates the nearest eligible visible target in a short engine-defined range with clear line of sight. Require the towable flag and no existing tow owner. A flagged robot qualifies. Firing in rear view attaches the indicated target or releases the existing one. Give visual feedback while attached. Leaving rear view preserves the tow. No energy cost.

Keep one target per towing ship and one owner per target. Resolve simultaneous claims through authoritative ordering. Aim for a short fixed offset behind the ship, use normal swept collision and sliding, and avoid pulling through walls. Increase drag with mass without a designed maximum mass. Release on excessive separation, ship destruction, equipment loss, target removal or transport. Leave cargo in the origin level on travel.

Ordinary pushing remains available. Route actual side transitions through the same detection regardless of movement source. No sustained pressure-plate simulation or special delivery subsystem.

## 5. Combat

### Robot eligibility

Define an optional target condition on the robot type. Different types may share the same assets. No per-instance allegiance override, faction entity or spatial affiliation zone. At ordinary acquisition evaluate prospective players independently. A player qualifies if permanently recorded as a provocateur, if there is no filter, or if the filter succeeds. Awareness, line of sight and normal target choice still apply. Reputation does not rank targets.

Keep the current target until ordinary disengagement. Changes to variables do not interrupt pursuit. Reevaluate on acquisition. Damage strictly greater than 10 in one attributed occurrence provokes the individual robot against that player permanently for that robot's lifetime, including across player deaths and level reloads. Do not accumulate smaller hits. Splash qualifies. No automatic reputation adjustment or collective response. Robots never deliberately target robots or wage independent faction combat.

### Responsibility

Use a nullable player identity. Preserve causal attribution across damage chains without routing one authored event through another. Keep damage and manipulation provenance distinct in meaning.

- Player shots carry their owner's identity. Damage records the current source, including an unattributed source. On lethal damage snapshot that source for OnDestroyed and any resulting explosion. Each subsequent damaging explosion propagates the same identity.
- A robot's own later firing or autonomous movement does not inherit a previous attacker's identity. Clear stale attribution on unrelated causes. Do not credit a previous player for an unattributed fatal hit.
- Attribute a crossing to the crossing player, projectile owner, current tow owner or player responsible for the physical push as applicable. Preserve responsibility through motion caused by that push. Independent motion must not inherit stale damage attribution. An autonomous crossing can have no player.
- Snapshot responsibility before detachment, removal or downstream handling. A handler may release a tow and still reward the original participant. A playerless crossing can modify shared variables but cannot modify personal state or claim victory.

## 6. Communications and navigation

### Messages

Keep text and optional graphics in campaign resources addressed by stable ID. Definitions may span files. Load definitions independently of level simulation and resolve referenced graphics on demand.

**Ship messages** are short receive-only pager notifications with sender, text and optional graphic. No subject, choices or outbound transmission. Deliver by ID. Persist the individual inbox and read status. Text can name undiscovered places without changing map knowledge.

**Terminal messages** have a sender, subject, text, optional graphic, exactly one channel, optional conditions and zero or more labeled options. A physical terminal subscribes to one or more channel IDs. A player bump presents matching eligible messages. No response to weapons fire. An omitted condition means unconditional availability on a matching channel and generates no warning.

Each option has an OnSelected slot. Accept and Decline are ordinary labels. Options have no individual availability conditions. Closing or ignoring changes nothing. To withdraw an offer, have an option change a variable used by its message condition. Closing the interface never invokes an option. No implicit mission status, conversation tree or completion log.

Represent factions through authored variables, messages, assets and consequences. Political knowledge and reputation changes are explicit. A player may fulfill physical prerequisites before receiving an offer. Store historical accomplishments separately where their meaning survives later world changes.

### Automaps

Keep discovery independent per player. Prefer reusing actual visible segments from the existing visibility traversal, including valid views through grates. Use traversal-based discovery if accurate visibility reuse proves impractical. No scripted tunnel revelation. Record observed map-relevant changes separately from shared geometry. A player returning to an old map sees the last observed wall until rediscovery. Color observed blastable walls distinctly. After observed destruction show the revealed passage and remove the old wall.

Object definitions or placements control ordinary map visibility. Explicit revelation may show a floating marker in unexplored space within the current level. Record location at revelation. Retain the last observation until direct observation corrects it, including discovering a removed object is gone. Do not track other players through carried objects. A hotkey toggles a personal marker in the current segment. No arbitrary point selection or annotations.

A hotkey switches between a view of the current level and a global one. Transform the maps of known levels using campaign position and orientation. Draw discovered directed transportation links from their known endpoints. Permit inspecting any explored level's personal map without loading its simulation. Presenting a route prompt reveals that direction, the destination name and global location even if declined. Never infer a reverse route or reveal unexplored destination geometry.

### Transport

A transport segment has one destination level and segment. Use ordinary doors ahead of the segment for access restrictions. Return paths, alternate exits and hubs are authored independently. Show destination on entry and request confirmation. Declining leaves the ship in place. Avoid repeated prompts until reentry.

On acceptance release any tow, fade to black, activate or load the destination, place the ship at the target segment center and establish the arrival checkpoint. Use the destination's local outward orientation when defined, otherwise a stable segment-relative orientation. Fade back in. Do not affect other players' views. Avoid immediate return prompts caused solely by placement. Detailed capture, launch and arrival choreography is deferred.

## 7. Death and restoration

A designated side sets a player's checkpoint upon directional crossing. Store level, safe position inside the destination and orientation. Prefer forward from the crossed side toward the destination interior and orthogonalize local up against it. If the geometry cannot supply a stable basis, retain the crossing ship's rotation. Do not snapshot ship resources, world state or inventory in a checkpoint.

On ship destruction release tow, expire temporary effects and apply exactly one disposition per inventory type. **Spew** ejects physical pickups using available denominations. **Destroy** discards the quantity. **Retain** transfers it to the replacement ship. Previously dropped objects remain indefinitely until affected by ordinary gameplay. No private recovery rights.

Respawn at the last checkpoint. Merge retained and configured respawn quantities by taking the greater per type, respecting limits. Recompute capabilities before applying respawn energy and shields. Preserve earned personal progress, shared world changes and robot provocation. Ensure configured mandatory and retainable items can fit together when authoring loadouts. Designers control scarcity, potential farming and recovery routes. A checkpoint beyond a thermal barrier can enable equipment recovery after death.

Solo save stations capture the entire restorable session including all levels, player and ship state, variables, checkpoint, map knowledge, inbox, running durations and clock. Saving alone does not move the checkpoint. Restore consistently and rebuild derived state. Disable save stations and session save/restore in multiplayer. Levels without players are still suspended there.

## 8. Authoring and diagnostics

Run gameplay in the main window. Keep manipulation tools, variable inspector, debugger and event console in a companion window. Populate selectors from the dictionary and resource registries. Provide partial-string filtering across variable names. Use disciplined naming without mandatory category hierarchies.

**Validation before play**

- Resolve variable, level, segment, side, placed object, type, material, resistance, message, channel and ending references. Check start locations, destination validity, object quantities, timer durations, numeric bounds and enumeration membership.
- Check slot compatibility, action parameter types, outgoing side bindings, valid context selectors and local physical targets. Reject personal variables, inventory or player properties in shared environmental conditions. Allow player conditions in interaction contexts. Identify potentially missing player context on non-player crossings without forbidding attributed towing.
- Check ship-message IDs in DeliverMessage and channel compatibility in terminal definitions. Accept unconditional messages. Support one-way routes. Do not attempt automatic proof of campaign solvability.

**Debugger**

Inspect and edit all declared variables for the selected scope and player. Change level and segment, inventory and quantities. Use normal state-write paths so revisions and derived capabilities remain correct. Provide one hotkey to store the current test configuration in local storage and another to retrieve and reset from it. Include the selected player's location, inventory, variable values and timer remainders. Keep this distinct from a full save. Validate IDs on restore.

Trace event name, context, responsible player, handler order, each requirement and result, actions executed, old and new state values, skipped actions and failures. A failed requirement should identify where that handler stopped. Include the originating variable or timer in diagnostics for unexpected environmental state. An independent later physical occurrence receives its own trace.

## 9. Worked scenarios

### Timed forcefield and indicator

Declare shared timer `gate_override` initially inactive. Configure a shootable switch and a door with both ordinary activation mechanisms disabled. Configure the indicator as a wall surface.

```text
Switch.OnHit
    SetTimer(gate_override, 30)

Gate.holdOpen        = active(gate_override)
Indicator.primary    = red
Indicator.alternate  = green
Indicator.useAlternateWhen = active(gate_override)
```

A second hit after 20 seconds leaves 30 seconds. Expiration releases the hold and restores red without executing another handler. A ship obstructing closure delays the physical close.

### Remote shutdown with independent consequences

Declare shared Boolean `reactor_down` initially false. Declare personal Booleans `security_job` and `research_job`, and bounded numeric reputation variables. Use separate handlers on the same reactor instance.

```text
Reactor.OnDestroyed [1]
    Set(reactor_down, true)

Reactor.OnDestroyed [2]
    Require(security_job == true)
    Increment(security_rep, 25)
    DeliverMessage(security_thanks)

Reactor.OnDestroyed [3]
    Require(research_job == true)
    Decrement(research_rep, 50)
    DeliverMessage(research_loss)

RemoteHeat.enabledWhen = reactor_down == false
RemoteGate.holdOpen    = reactor_down == true
```

Both personal consequences can apply. If no player can be identified, the shared change still succeeds. An unloaded facility reads the current value on activation. An occupied facility reconciles its revision without waiting for reentry.

### Physical delivery

Place a non-pickup towable core and enable non-player crossings on the receiving side only. Declare shared `core_installed` initially false. A local switch or door can read this variable.

```text
Receiver.SideCrossed
    Require(crossing.instance == core_07)
    Require(core_installed == false)
    ReleaseTractorBeam(crossing.object)
    RemoveObject(crossing.object)
    Set(core_installed, true)
```

Releasing an unattached object has no effect. Both pushing and towing work. A separate handler can inspect the captured instance ID after removal.

### Terminal offer with out-of-order completion

Use personal enum `offer` with values Available, Accepted, Declined and Paid. Start at Available. The public terminal message appears when Available. Its Accept and Decline options each set the corresponding value. Ignoring does nothing. A follow-up message on the security channel requires both Accepted and the shared reactor_down value. Its Claim option increments reputation and sets Paid. A reactor destroyed before acceptance still qualifies. This example rewards knowledge of the result regardless of who caused it. For personal credit, record a player variable on the attributed destruction instead.

## 10. Acceptance tests

Use these cases as implementation checks. They are expected outcomes, not reports of executed engine tests.

1. **Directional crossing.** Fly A to B and back. Only the exited side fires each way. A projectile is ignored by default. Enable non-player crossings and verify the same projectile type now qualifies.
2. **Flat execution.** Write a variable, fail Require, then read that write in a later handler. The write persists. No variable event occurs. Removing a delivered object never fires OnDestroyed.
3. **Shared gate.** A qualified player opens a restricted door by projectile. Another player passes through. An unauthorized shot at the closed door fails. An emergency hold overrides ordinary access. Release it with a ship obstructing closure.
4. **Expiration.** Start a 30-second timer, restart at second 20 and verify release at second 50. Repeat with the level unloaded. SetTimer with zero releases immediately on reconciliation and does not fire OnExpired. Running out fires it once, with the owner as responsible player for a personal timer and no player for a shared one. A level's timer that ran out while the level was unloaded fires once on return, and not again after another save, restore or reload. Of two that run out in one tick, the earlier can cancel the later. Restoring a solo save preserves remaining duration.
5. **Persistence.** Leave a damaged robot, a destroyed robot, a dropped weapon and a blasted tunnel. Unload and reload. Preserve all four outcomes. With another player present the level instead continues running.
6. **Independent knowledge.** One player blasts a wall outside the other's view. Verify stale geometry until observation. Decline transport and verify the destination location appears without geometry or an inferred return link.
7. **Pickup boundaries.** At 18 of 20 missiles reject a four-pack intact. At 16 accept it. Reject a 30-second cloak with 16 seconds remaining and accept it at 15. Drop a shield upgrade and clamp excess without creating pickups.
8. **Death.** Verify five missiles spew as four plus one and five four-pack-only mines spew as four. Retain eight against a respawn minimum of five and keep eight. Retain three and receive five total. Preserve the player's inbox, checkpoint and political consequences.
9. **Attribution.** A missile destroys a robot whose explosion destroys a reactor. Credit the shooter throughout. An independently fired robot projectile carries no prior attacker's identity. A playerless crossing skips personal writes and retains valid shared writes.
10. **Provocation.** Ten damage does not provoke. A single hit above ten does. Keep hostility local to the attacker through level reload and death. A reputation change alone takes effect at the next acquisition.
11. **Concurrent ending.** Two handlers request different endings. Verify later actions run, the first valid winner is preserved and all players finish together at tick end.
12. **Terminal safety.** Withdraw an offer while another player is reading it. Reject stale selection. Verify an unconditional message passes validation and an ignored message remains eligible.
13. **Resources.** Cross a hot chamber with matching protection. Suppress heat damage while retaining a negative energy rate and initial contact impulse. Sustained contact does not repeat the impulse every frame.
14. **Debug reproduction.** Save and reload a test configuration. Verify inventory-derived capabilities, personal scope and environmental conditions. Confirm a failed inventory grant leaves inventory unchanged and the next action runs.

### Integration defaults and boundaries

Use first-valid ending precedence, last-observed object markers and representable voluntary drop quantities as implementation defaults. Exact placement clearance, fallback orientation on irregular geometry, movement attribution during prolonged sliding and stable ordering of simultaneous physical occurrences depend on the physics implementation. Preserve the observable rules above and test those boundaries.

Keep transport cinematics, OR blocks, multiplayer session restoration and specialized campaign scripting outside this revision. The campaign designer owns irreversible choices, recovery opportunities and alternative progression paths. The engine supplies diagnostics and permits an unwinnable world to continue until the player quits or an authored ending executes.

## Appendix A. Defaults reference

What applies when the author writes nothing, consolidated from the sections above. Every default here is what the engine ships with; authored values override them per instance.

### Variables and timers

- Scope defaults to shared for variables declared by a level; a campaign declaration states its scope. Level declarations of a campaign variable ID warn and are ignored.
- Initial values: Boolean false, number 0, timer 0 (inactive), unless declared. Numeric writes clamp to declared inclusive bounds.
- A timer stores its absolute expiration on the campaign clock and is active exactly while that exceeds the clock. SetTimer 0 deactivates immediately. A level's timer keeps expiring while the level is unloaded. A timer's initial value is a duration: it runs from the campaign's start, or for a level's timer from the first time the level is entered.
- OnExpired runs at the start of the tick in which the clock passes the expiration, exactly once for each time the timer runs out, and never for SetTimer 0. Saving, restoring, reloading a level and later ticks do not run it again. Its handler may start the same timer again, which makes it repeat.
- Timers that run out in the same tick run in the order they ran out, and at the same moment in the order they are declared (the campaign's before the level's, and a personal timer's players in the order they joined). Each is checked again before its turn: one that a handler before it cancelled or started again does not run.
- A shared timer's handlers have no responsible player: actions that need one (items, energy, shields, ship messages, map marks, endings, personal variables) are skipped, and the editor neither offers them nor lets them pass unflagged. A personal timer's act for its owner.
- A level's timer is active, inactive, or run out with its handlers still to run. Two stored times tell which: the timer's expiration, and the campaign clock when the level's timers were last checked. One that runs out while the player is elsewhere runs its handlers in the first tick after their return, once, however long ago that was; a timer its handler starts then runs from the return. A campaign's timer runs them on time in any level, so it cannot name a level's objects or segments.
- ModifyShields floors at 1 (zero means dead and is reserved for weapons). ModifyEnergy floors at 0.
- Zero energy is a state of its own: energy no longer trickles back (below 25 it otherwise does, slowly) until a pickup, an action or an energizing segment restores some. Only the mission can put a ship there, through ModifyEnergy or a draining segment. Weapons, flares and the afterburner never take the last unit. A segment draining energy suppresses the trickle while occupied.

### Event bindings

- Side crossings fire on the exited side only, for living players only. `others` (off by default) admits robots, campaign objects and projectiles: robots and objects cross as the player responsible for their motion (tow first, then push or knock), projectiles as their shooter; a robot's own projectile carries no player.
- A failed Require ends its own handler; earlier writes persist and later handlers still run. Handlers in a list are independent.
- OnContact fires for player bumps only unless the instance opts into others. Terminal and save-station use repeats every 1.2 seconds of sustained contact.
- Placed robots take `hit` and `destroyed` handlers, placed powerups `collected`, as campaign objects do. Robots that are made (matcens, the boss) have none.
- AutomapShowObject, RemoveObject and ReleaseTractorBeam take anything in the level: an authored object, a robot, a powerup, a hostage, the reactor. None is special: removing the reactor starts no countdown and opens nothing. A thing already gone is a diagnostic and no operation. Marking a thing again moves its marker. Starts and lights are places, not things, and can't be named.
- RemoveObject never fires OnDestroyed. A failed GiveItem changes nothing and the next action runs.
- Actions that need a responsible player are skipped (with a diagnostic) when the occurrence has none; shared writes still land.

### Doors and barriers

- A door's mechanism defaults to bump and shot both on; `access` conditions gate both and failures show the authored refusal. `hold` overrides access entirely while its conditions stand and suppresses auto-close.
- Auto-close (where enabled) waits five seconds and never closes on an obstructing ship or robot; it waits for the doorway to clear. Forcefields switch instantly with their hold. Reconciliation is idempotent, desired against actual, and runs whenever shared state changes and on load.

### Inventory and pickups

- Grants are all or none: the whole quantity must fit under the type maximum and within ship capacity (32 distinct types unless the campaign says otherwise).
- Resource pickups are refused at capacity and otherwise taken whole, clamped without creating change. Timed-effect pickups are refused while more than half their duration remains, and otherwise reset to full (never add). Duplicate weapons stay in the world.
- Missile and ammo spew groups into the largest authored denominations first and discards the remainder (five missiles spew as four plus one; five of a four-pack-only type spew as four).
- A voluntary drop releases the smallest denomination the player can afford, one per click.
- Ship defaults: 200 maximum energy and shields, 100 at start and respawn, classic loadout (laser 1, concussion 6, afterburner) when the campaign names none. Afterburner and tractor retain through death; everything else spews, keys included (a key is the player's who holds it, and can be dropped as anything else can). Lasers spew one fewer than the ship had: the replacement comes with one. A ship destroyed while cloaked also spews a cloak.
- Respawn merges: for each type the player receives the larger of what they retained and the respawn loadout entry.

### Environment

- Typed hazards damage ships only (robots are exempt) and are suppressed entirely by a matching resistance. Resource rates fill or drain to capacity, shields flooring at 1, energy at 0. Speed limits clamp velocity while inside the segment.
- Typed wall materials deal their damage per second of contact and knock once per new touch; resistance suppresses the damage, not the knock.

### Combat and robots

- Damage attribution follows the projectile's shooter, through splash. A robot's score and its destruction occurrences credit the last attributed hit.
- More than 10 damage in one attributed blow provokes, permanently and per attacker; provocation rides level saves. Eligibility (`targetWhen`) applies at target acquisition; a standing engagement is not re-examined mid-fight.
- Towing: the beam searches a narrow cone straight out the back of the ship (25 units, about 11 degrees either side), shown as a light blue shimmer in the rear view. Rear view indicates the nearest eligible target in it with line of sight; fire takes or releases it. The tow follows behind, slower the heavier, and snaps beyond the break range. Death, removal, exit or losing the beam releases it.

### Progress and travel

- The first valid EndGame wins; the tick still finishes, and everyone ends together at tick end.
- Transports prompt once per entry into the pad segment; declining requires leaving and returning. Arrival sets a checkpoint and never re-prompts in place. The ship arrives facing into the level: toward the arrival segment's opening, one without a door first, or the `side` the transport names.
- A ship message shows in the HUD as it arrives (sender - text) and stays in the inbox (M).
- Checkpoints are marked sides; crossing one stores the ship's own pose just inside. Death restores at the checkpoint, traveling first when it lies in another level.
- Terminals list messages whose channel the object carries and whose conditions hold, and re-check at selection; stale options refuse without running.
- Levels snapshot on leaving: robots (health, provocation), dropped items, objects, doors, machinery, structural changes and the level's own variables come back exactly; the campaign clock and campaign-scope variables never rewind.

### Diagnostics

- The editor validates every gameplay binding against the campaign and the level's variables after each change, in the PROBLEMS panel, and each transport's destination against the level it goes to.
- While a level is played from the editor with its panels undocked, RUN shows every variable and the ship's inventory, each editable through the normal writes, and the log of occurrences: what each action did, with the value it left, and where a Require stopped a handler.
- With debug on, every occurrence that runs handlers logs the occurrence and each action's outcome to the console.
