# Undermine

A six-degrees-of-freedom tunnel shooter that runs in the browser. It uses
Three.js r187, which is vendored in `lib/`, so there's no build step and no
install.

The site is `public/`: `index.html`, `web.config`, `src/`, `lib/` and
`assets/` (paths below starting with those are in it). The game server
(`server/`), the tests (`test/`), the asset extractors (`utils/`, see
Assets) and this file sit beside it, and aren't served.

## Run it

ES modules don't load from `file://`, so serve `public/` over HTTP:

```
python -m http.server 8000 -d public
```

Then open <http://localhost:8000>. Any static server works, as does the game
server (below), which serves `public/` too.

The intro screen's PLAY OFFLINE leads to the setup screen: pick a difficulty
(Trainee to Insane: which of the data's per-difficulty values are used), a mission
(each one listed in `assets/missions/list.txt`, by the name in its `.msn`) and
the level to start on (by the title in its file, read with an HTTP range
request), then PLAY (or Enter): the level loads and the game starts, and the
mission's later levels follow in order. Esc (or Pause) pauses: the ready
screen is the setup screen without the picks; PLAY (or Enter, or Pause)
carries on, as does Esc. ABORT goes back a screen: from the setup screen
(or Esc there) to the intro, and from a game (once confirmed) to the setup
screen. Online, the game's host's ready screen also has NEXT LEVEL: the
reactor is destroyed at once (or, in a level with none, its countdown
starts), whatever anarchy's limits, every page says the host ended the
level, and the feed says who did it.
The picks and the settings (invert mouse Y, debug) are kept in the browser's
local storage; the settings show on the setup screen, the ready screen and,
online, the waiting room. Online the debug setting does nothing: the game's
debug (its host's) decides instead.

The address says where you are, so it can be copied to come back:
- no `#`: the intro;
- `#offline`: the setup screen;
- `#offline&level=descent/level05`: a game on that level (kept up to date as
  the game goes on). Opened, it loads that level with the settings kept and
  shows the ready screen (the browser lets the game have the mouse only after
  a click or a key);
- `#edit&level=undermine/level01`: that level in the editor (below).

Changing the `#` part by hand, or Back and Forward, reloads the page there.

URL options:
- `?seed=123` fixes the game's random numbers (robot aim, drops, timing).
- `?px=1` sets the pixel ratio (default: the screen's, at most 1.5).
- `?debug` checks the debug setting: the debug keys (H, N, L, and online B:
  see Controls) and timings in the console. Online, the game's debug (its
  host's) decides both instead.

## A ship destroyed

Offline and online alike, a destroyed ship tumbles for 2 seconds with small
explosions going off on it, then blows up and spews what it carried, flying
out from it and bouncing off the walls. The pilot watches from outside: from
10 units (plus the ship's radius) away, moving out to 20 as it tumbles, where
the walls allow; the game runs on meanwhile. From 4 seconds after the ship
was destroyed, a new ship can start at the pilot's start; the sector carries
on. Offline, the ready screen shows then, and PLAY brings the new ship; the
robot generators switch off and the robots left are mended (those destroyed
stay destroyed). Online, a click or a key (Esc pauses, as ever) brings it.
A ship destroyed in the reactor's countdown is out of the sector: offline,
PLAY goes on to the next one; online, it waits for the others to be out. What a ship spews stays until picked up:

- a shield and an energy, always;
- a laser for each laser level above the first, the quad lasers, and each
  cannon it has. The vulcan cannon carries all the ship's rounds; with no
  cannon, its rounds come out in packs of 200 (a part pack counted whole);
- up to 4 concussion and 6 homing missiles (a pack of 4 if it has that many,
  the rest singles), its proximity bombs in packs of 4 (a part pack counted
  whole), and up to 3 smart and 3 mega missiles;
- a cloak, if it was cloaked. Never invulnerability, nor keys.

## Play online

Online, the game runs on a server, and each page flies its own ship there.
The foyer (the page's first screen) lists the games on the server, every 2
seconds: host, mode, status (forming, in game, between levels, ending),
mission, level, players and the most it takes, and who may join. Pick one to
join it (a restricted one asks for its password), or CREATE ONLINE GAME for
a new one. Either way the page reloads into online play, its address
`#online&game=482915`, with `&password=` when it's restricted: copy it to come
back, or send it as an invite. ABORT leaves the game, back to the foyer.

The waiting room lists the game's players and what each is doing (in the
mine, escaping, out, dead, lost, loading), and the next level's mode,
mission and level, who may join and the most players, and (the host's
alone) DEBUG. The host sets them (the mode and the most players only
before the game starts; debug from the next level on); the others see them. In a debug game everyone's
debug keys work (the server takes no-clip, full loadout and invulnerability from no other),
and DEBUG ROOM shows in the waiting room. A new game forms
there, restricted with a made-up password (shown to everyone in it), with
the picks of the last game this browser hosted (mode, level, most players,
debug, difficulty, anarchy's rules); the first time, anarchy on the mission
and level last picked offline. The host's START starts it (Enter is chat
there, not START). Each level loads on every page, then
counts down 5 seconds once they all have it (or after 10 seconds), the
ships waiting at their starts; then each launches with a click. A ship out
of the mine, lost in the countdown, or blown up with the mine goes back to
the waiting room; the countdown shows there while ships are still in the
mine. The next level is picked already, the one after in the mission; the
host may pick another and starts it with NEXT LEVEL, 7 seconds or more after
the sector's over. After a mission's last level the game is over: ALL
SECTORS CLEAR, and a table of everyone who played in it (those who left
too) with their score, robots destroyed, hostages rescued, kills and deaths
(anarchy: kills and deaths). There's no going on: the players can chat, Esc
leaves, and after 5 minutes (warned at 1 minute and 10 seconds) the game
closes.

- **Players:** each browser keeps a player id (made once) and a name
  (Material Defender at first; changed on the foyer, with the pencil at the top
  right: up to 24 characters, any language's, emoji too; not unique). The first to join a game hosts it; when the host
  leaves, the next to have joined does, and a game with no players left is
  gone. The host can KICK a player, who can't come back (as that player id).
- **Who may join:** OPEN (anyone, any time), CLOSED (anyone until it
  starts, then only players it has had), RESTRICTED (anyone with its
  password, and players it has had). Joining during a level drops you into
  it; between levels, into the waiting room. A player coming back gets a new
  ship, score 0.
- **The feed and chat:** the feed, at the top left in play and in the
  waiting room, shows chat and what happens, alike: who joined, left or was
  kicked, the new host, who killed whom (co-op marks friendly fire; a robot,
  a ship's own blast, or else just died), keys picked up, ships out of the
  mine, and the host's NEXT LEVEL ("remotely destroyed the reactor"). Lines
  fade after 10 seconds, but stay in the waiting room and while typing; a
  player joining doesn't get the earlier ones. Enter opens the chat box
  (not on the ready screen, where it's PLAY): Enter sends, Esc or an empty
  line cancels; up to 120 characters, 5 lines in 5 seconds. While it's open
  the keys type rather than fly; the mouse still flies, and the ship coasts.
  The death view says what destroyed the ship (KILLED BY ...), the pilot of
  another ship in the crosshair is named just above it, and holding ` shows
  the scoreboard: each player's status and kills and deaths, the level's and
  the game's.

- **Co-op:** up to 4 ships play the sectors together against the robots,
  at the host's difficulty (as offline: the data's per-difficulty robot and
  weapon values, matcens, and the countdown, 30 s + 15 s a step below
  Insane).
- **Anarchy:** up to 8 ships, against each other: no robots, matcens or
  hostages, and the score is ships destroyed (the HUD says KILLS). Every
  door's key is had from the start; the level's keys and hostages are
  shields instead.
  The reactor and the exit work as in co-op; the countdown is 60 s. The
  host's rules (in the waiting room for everyone to see, changeable between
  levels): REACTOR SAFE (it can't be hurt for none, 1, 5 (default) or 10
  minutes, or ever), TIME LIMIT (5-30 minutes or unlimited: then the
  reactor blows) and KILL LIMIT (ships destroyed by others, all told: then
  the reactor blows; empty or 0 for none).

Both:

- Doors, keys, triggers, matcens and the reactor's countdown are shared: one
  ship's key opens its doors for all.
- Each ship has its own shields, energy, weapons and score (a robot destroyed
  counts for the ship that shot it). Hostages are lost with the ship carrying
  them.
- A destroyed ship's pilot gets a new one at its start (see above).
- A ship can't be hurt until its pilot launches, nor for a moment after.
- Ships collide, and their shots and blasts hurt each other as they hurt
  robots (in co-op, a ship destroyed by another scores nothing for it).
- A shot hits what its pilot saw: the server tests it against robots and
  ships where they were on that pilot's screen, up to 200 ms back.
- Your guns fire at once on your page (flash, sound, shot, energy, ammo); the
  server's shots take the place of your page's as they come. Shots are drawn
  where they are for your ship, so what's coming at you is where it looks.
- A robot goes after the ship that woke it, then a nearer one it sees, or the
  one that hit it.
- The sector ends when every ship still flying is out of the mine (or lost in
  the countdown), or the mine blows.
- There's no pause, and the automap doesn't stop the game.

To run the server yourself, with Node.js 24:

```
npm install --prefix server
node --watch server/main.js
```

Then open <http://localhost:8080/> in two tabs. The server also
serves the game's files. It restarts when its code changes, and open pages
reload once it's back.

- `#online&new` makes a new game, as CREATE ONLINE GAME does, with the
  picks of the last game this browser started.
- `?lag=150&jitter=20` plays as if the server were further away: each
  message waits half of 150 ms, plus up to 20 ms more, each way.
- `/status` on the server (not through IIS) lists the games, as the foyer
  does.
- `game.net.stats`, in the console, counts the bytes and the corrections
  the server made to the ship.
- The server logs to its console and to `server/server.log` (local time; not in
  git): games made and their passwords, ships joining and leaving, and every
  feed line. The online test writes to it too.

On the web server, the game server runs as a service (`node --watch
server/main.js`, in the project's folder), IIS serves `public/`, and IIS
forwards `/play` to the game server, with the editor's file store (`/levels`) and the music's file manager: the rules are in `public/web.config`. That takes three IIS features: WebSocket Protocol,
URL Rewrite, and Application Request Routing with its proxy turned on.

## Assets

`assets/` holds everything extracted from the PIG, plus the levels:

| Path | Contents |
|---|---|
| `assets/missions/` | Missions: `list.txt`, and a folder each with its `.msn` and levels (`.level.json`: `src/level.js`; the `.rdl` files they were made from stay beside them, unread by the game) |
| `assets/textures/` | Every PIG image as PNG (walls, sprites, HUD, cockpits) |
| `assets/sounds/` | Sounds as WAV |
| `assets/models/` | Models as glTF (`model_NN.gltf`); they load images from `../textures/`, so keep the folders side by side |
| `assets/gamedata.json` | The PIG's game-data tables (`textures`, `wall_anims`, `robots`, `powerups`, `vclips`, `models`, `effects`, `weapons`, ...), keyed by the ids the old `.rdl` levels use. File paths in it are relative to `assets/`. |

Positions in `gamedata.json` and `.rdl` files use the original left-handed
coordinates. The glTF models have Z flipped to make them right-handed, while
levels have X mirrored instead (`src/edit/rdl.js`), so models need a 180° turn
about Y (or the level a Z flip) to line up.

The assets are made from the original data files (DESCENT.PIG, DESCENT.HOG,
mission `.hog` files) by the Python scripts in `utils/`: `extract_pig.py`
(textures, sounds, models, `gamedata.json`), `extract_hog.py` (levels and
other raw files) and `extract_hog_media.py` (screens, music as MIDI, and
`levels.json`: each level's music and briefing). They need only Python 3;
[utils/README.md](utils/README.md) says how to run them, what they write and
what they can't do yet. `gamedata.json` comes from them as it is: don't edit
it by hand.

## Levels

Levels are `.level.json` files, the game's own format (`src/level.js` says
what's in one), grouped into missions.
`assets/missions/list.txt` names each mission's folder, one a line; in the
folder, `<name>.msn` gives the mission's title, its levels in the order they
are played (sector 1 first; the run ends after the last), and its secret
levels with the level whose secret exit leads to each (`levels1.rdl,10`: by
the names of the `.rdl` files they were made from).
A level is named by its path under `assets/missions` without `.level.json`
(`descent/level01`). To add a level, list it in the `.msn` and run the tests
(below), which check every level in `assets/missions/descent/`.

A level keeps its records under ids that stay their own: vertices; segments
(8 corners each, 6 sides with their texture layers, UVs and light); portals
(two sides that are one opening, with a barrier if there's a door or the like;
the exit); entities (the start, robots, powerups, hostages, the reactor,
lights); events (what a side or the reactor sets off) and settings (fog, how
strong the glowing textures' light is).
`src/compile.js` makes the level the game runs from it.

The old levels (`.rdl`, built in DEVIL and the like) are made into these by
`node utils/rdl2level.mjs MISSION` (or `FILE.rdl`), which leaves alone a level
that's there already unless `--force`, and says what didn't carry over. A
segment keeps its number, so segment 7's side 0 is still 7/0.
`src/edit/rdl.js` reads the file: segments, corners, texture ids, overlay
textures and their rotation, UVs, per-vertex light, the objects table (player
start, robots, reactor and hostages), the walls table (doors and similar),
triggers and matcens. Coordinates are mirrored on X to make them right-handed.

Robots spawn where the level places them, as the robot in `gamedata.json`'s
`robots` table with that id: its model, strength, speed, guns and so on (see
`src/robots.js`). Each acts on its behaviour from the level: still, normal,
run or station (hide and path robots act as normal). Matcens make more once a
trigger switches them on (`src/matcens.js`). Destroying the reactor starts the
self-destruct countdown: reach the exit before it ends. Offline, a level's
secret exit leads to its secret level (sector -1, -2, ...: the mission's
`num_secrets` list), and that level's exit to the sector after the one it was
reached from; online the secret exit is just the exit.

Powerups also appear where the level places them, drawn as camera-facing
sprites that play their animation from `gamedata.json` (`powerups[id].vclip`
-> `vclips[n].frames`, sized by `powerups[id].size`). Robot drops use the
same sprites. `powerupKind()` in `src/levelutil.js` maps each powerup id to
what it does here: shield, energy or missiles (weapon pickups give energy,
4-packs count double). Keys open the matching key doors for the rest of the
sector.

Doors and other special walls are the level's portals with a barrier, run
by `src/doors.js`. Each is a quad on each side of an opening, plus two
collision triangles it switches off while open. Their animations come from
`gamedata.json`'s `wall_anims`.

| Wall | Behaviour |
|---|---|
| Door | Opens when you bump or shoot it. Ships and robots can pass once it's over half open; shots only through its open pixels until it's fully open. Auto doors close 5 s after the doorway is clear. Key doors need the key; locked doors open only from a trigger, or (reactor doors) once the reactor is destroyed. |
| Blastable | Shows damage as you shoot it, then explodes and stays open. |
| Illusion | Drawn but never solid; triggers can hide or show it. |
| Closed | Drawn and always solid. |

A side's events go off when you fly out through it, or shoot it
(switches): they open doors, show or hide illusions, switch on matcens, drain
shields or energy, or are the exit. The reactor's go off when it's destroyed.

Images flagged `"supertransparent"` in `gamedata.json` (some door frames,
fans and grates) use three alpha values: 255 opaque, 0 transparent (shows
the texture underneath) and 1, a hole through the texture underneath too.
Doors, illusions and closed walls draw these holes; overlays on ordinary
walls don't, as there is nothing behind them.

The compiler (`src/compile.js`) handles the rest:
- **Neighbors:** it links segments by their portals.
- **Point lookup:** it finds which segment a point is in using the segments'
  side planes, so segments can be any six-sided shape.
- **Lighting and texture coordinates:** it keeps the level's per-corner light
  and UVs (an overlay has its own).
- **Materials:** `brig*` textures are light panels, drawn at their own
  light rather than lit by explosions and shots; the rest are walls.
- **The start:** if your start position is within 3 units of a segment
  boundary, it moves to that segment's center.

A level is lit by its lights (`src/lights.js`): every wall whose texture
gives off light (`lighting` in `gamedata.json`) and every light placed in it,
each falling in the segments it can see into, so a shut door keeps it out
until it opens. A side's own light (0 to 1 at each corner) is what it has
besides. A level made from an `.rdl` has its lamps' light in its sides' light
already (`baked` in its settings), so the game takes off what the lights
account for. `lamps` in the settings makes the glowing textures' light
stronger or weaker for the whole level, `lamp` on a side for that side.

## The level editor

`#edit&level=undermine/level01` opens that level in the editor; the setup
screen's EDIT (shown with DEBUG checked) opens the level picked. The editor
is the game in another state: the level is loaded into the room exactly as
it is for play, nothing runs, and the camera flies anywhere, so what shows
is what the game draws. Its code (`src/edit/`) is loaded only then. A name
with no file yet starts a new level: one segment, with the ship's start.

The picture has 70% of the page and the panels 30%. UNDOCK, at the top right,
puts the panels in a window of their own, for another screen: the picture
then fills the page. Narrow, the panels are tabs; over 1150 pixels wide,
all show side by side. DOCK, or closing the window, brings them back. (The
browser may ask once to allow pop-ups.) The panels:

- PICKED: all that what's picked has, its handlers and conditions too. A
  change goes to everything picked of that kind.
- TEXTURES: found by name or number.
- LEVEL: its settings, its own variables (and what its timers do when they run
  out), and PROBLEMS, what's wrong with it (click one to go there).
- CAMPAIGN: the mission's `campaign.json`: variables, messages, objects,
  items, robots' conditions, hazards' types and walls' materials, endings
  and the ship. Its changes are undone and saved with the level's.
- RUN: with the panels undocked, while the level is played: every variable
  and what the ship carries, which can be changed there and then, and a log
  of what happened and what each handler did about it.

- Right mouse held looks; W A S D, Space and C, Q and E fly as the ship does
  (Shift: fast).
- 1 2 3 4 choose what a click picks: sides, segments, points, or paint (each
  click textures a side; Alt+click takes its texture instead). Shift+click
  picks more, Ctrl+A every wall, segment or point. Alt+click picks an
  opening, not the wall behind it. An entity under the pointer is picked
  before either.
- The arrows at what's picked move it, by the grid (L: along the picked side
  instead of the world's axes). Dragged with Alt, an arrow turns what's
  picked about itself (15 degrees at a time; 1 with the grid off); with Ctrl,
  it stretches or shrinks it along itself. A segment moved takes what's in
  it along. The outline follows the mouse; the picture catches up when it's
  let go.
- X extrudes the picked walls into new segments, their textures carrying on;
  B bridges two picked walls with a new segment; J joins two walls into one
  opening (the second's corners move to the first's), Shift+J every two walls
  that touch, corner on corner (segments extruded side by side become a
  room); U closes an opening up; Del deletes the picked segments, or the
  picked entity.
- TUNNEL builds a run of segments on from the picked wall, each turned,
  tilted, rolled and resized from the last by what its fields say, so it
  bends, climbs, twists and narrows; ROOM builds a block of cells on it, so
  many across, up and out, all open to one another. Each is as long as
  "Extrude by" says.
- "Corners rounded" (in the segment's panel) curves the picked segments'
  corners, as a tube's, by that radius in units: the nearer half the
  tunnel's width, the rounder. What's extruded or built from a rounded
  segment is rounded too. The curve comes to a square corner beside a door,
  a plain wall or a branch.
- T puts the chosen texture on the picked sides (as the side's own, or laid
  over it) and G takes the picked side's. The panel lists the textures (find
  them by name) and has the side's texture coordinates (fit, turn, flip,
  scale, shift), its light and, if its texture glows, how strong that is.
  A small star marks each light the glowing walls make, in its colour.
- PICKED also has the segment's kind, the rock it's full of, its hazard,
  supply, speed limit and transport; an opening's barrier (door, blastable,
  illusion, closed: its animation, how it opens, who it opens for and what
  holds it open); what a side does when it's crossed or shot, and whether
  it's an exit; and what to place (the start, the reactor, hostages, robots,
  powerups, lights, the campaign's objects: R turns the picked one to face
  as the camera does).
- Unchecking Headlight (the ship's, which the camera has here too) shows the
  level by its own light. To light a level made from an `.rdl` anew, uncheck
  "Sides' light is an old level's", pick every wall (Ctrl+A) and give them
  the light they are to have besides their lights'.
- Ctrl+Z and Ctrl+Y undo and redo, a step at a time. F flies to what's
  picked, H to the start.
- P plays the level as it is, from its start (Shift+P: from where the camera
  is), the campaign from its beginning. Esc comes back to the editor, where
  the ship had got to.
- Ctrl+S saves the level, and `campaign.json` if it changed. They're saved in
  the undermine mission, by the game server's file store (`server/levels.js`, at
  `/levels`: IIS forwards it, as `/play`). It wants the key in
  `server/editor.key` (made up when the server first starts; not in git), which
  the editor asks for once and keeps in the browser. Without the key, or the
  server, the file is downloaded instead. The file it replaces is kept beside it
  as `.bak`. Every step is also kept in the browser until it's saved, and
  offered again if the page was closed first.
- READ .RDL reads an `.rdl` file in, in place of the level there.

Each change loads the level again (about a third of a second for 340
segments), so the editor always shows exactly what the game makes of it.

## Controls

| Input | Action |
|---|---|
| Mouse | Pitch / yaw |
| W A S D | Thrust / strafe |
| Space / C | Slide up / down |
| Q / E | Roll |
| Numpad 8 / 2, 4 / 6 | Pitch down / up, yaw left / right |
| Numpad 7 / 9 | Roll left / right |
| Numpad 0 / . | Thrust forward / back |
| Numpad 1 / 3, + / Enter | Slide left / right, up / down |
| Shift | Afterburner |
| Left click (or J, Left Ctrl) | Primary weapon |
| Right click (or K) | Secondary weapon |
| Middle click (or G, numpad 5) | Flare |
| Num Lock | Drop a proximity bomb |
| 1 – 5 | Laser, Vulcan, Spreadfire, Plasma, Fusion (hold to charge) |
| 6 – 0 | Concussion, Homing, Proximity, Smart, Mega |
| Tab | Automap (fly it with the same controls) |
| Any key or click | Online: another ship, once destroyed (after 4 seconds) |
| Esc | Pause (the ready screen); again, resume; online at the end, leave |
| Pause | Pause; again, resume |
| F2 / F3 | Offline: save the game in the browser (one save) / put it back, from any screen |
| Enter | PLAY, on the setup and ready screens; play again after the last sector; online, chat (in the waiting room and at the end too) |
| ` (hold) | Online: the scoreboard |
| H / N / L / I | Debug, with the debug setting checked (online, in a debug game): hitboxes / no-clip / full loadout / invulnerable. DEBUG shows beside the keys. |

The exit autopilot rolls the ship level with the floor as it flies out. A
third of the way along the exit tunnel (in segments) the view goes outside,
to a camera flying ahead of the ship and looking back at it; the sector ends
as the ship gets to the last segment. Explosions follow the ship along the
tunnel, two a segment, spiralling round the walls.
Each hostage on board when the ship exits the mine scores 20,000 points;
hostages are lost with the ship.

## Code map

| File | What it does |
|---|---|
| `src/level.js` | The level format: what a `.level.json` holds, the sides' corners, and how it's written (a record a line). Pure JS. |
| `src/compile.js` | Makes the level the game runs from one as it's kept: neighbour links, point-in-segment lookup, walls, doors, events, player starts, spawns. Pure JS. |
| `src/edit/rdl.js` | Reads `.rdl` level files and makes them levels (`utils/rdl2level.mjs`, and the editor's READ .RDL). Not loaded by the game. Pure JS. |
| `src/edit/ops.js` | The editor's changes to a level, each one a step that can be undone (`Draft`): move, extrude, bridge, join, delete, textures, barriers, entities, and any one value of it or the campaign; and its checks. Pure JS. |
| `src/edit/editor.js` | The level editor (`#edit`): its camera, picking, the arrows, the panels and their window, saving and play. Loaded only there. |
| `src/edit/forms.js` | The fields the editor's panels are made of: handlers, conditions, segments, sides, entities, the campaign's tables. Each says which value of the level it changes. Pure JS. |
| `src/levelutil.js` | Seeded random numbers, segment path distances (BFS) and the step down them, powerup kinds, face geometry. Pure JS. |
| `src/collision.js` | Static-world collision. A spatial hash of triangles, sphere sliding (`moveSphere`), and raycasts (`raycast`, `lineClear`); `levelCollision` builds it for a level. Pure JS. |
| `src/world.js` | Builds the render meshes and collision from a level, with the one material walls and doors share (`levelMaterial`): the level's own light per vertex and from the light map, overlays in the same pass. |
| `src/player.js` | Ship flight: quaternion rotation, inertia, and wall slide/bounce. Turning is per frame (`turn`); flight is per step, from the step's command (`update`). |
| `src/weapons.js` | Projectiles for both sides. Each step tests the swept path against walls and target spheres. Also the player's arsenal, run from the step's command. |
| `src/enemies.js` | Robot models, AI, and pickups. Robots fight when they can see you. Otherwise each acts on its behaviour from the level (still, normal, run or station), finding its way along the segment graph. |
| `src/robots.js`, `src/matcens.js` | What the robot data doesn't say (model facing, glow), and matcens. |
| `src/effects.js` | Plays explosions and sparks, and has the lights of explosions, shots and flares, and the larger blasts' shocks. |
| `src/particles.js` | Explosions, hits and sparks as glowing particles, moved and coloured by their shader. Big blasts also throw embers, whose crackling trails stop at walls. Their smoke, and missiles', is drawn apart, as it doesn't glow. `BURSTS` lists the vclips drawn this way; the others stay sprites. |
| `src/trails.js` | Missiles' trails: a hot streak and smoke (`particles.js`), for every shot drawn as a model that has splash damage. |
| `src/haze.js` | The haze lit by shots, explosions and flares, drawn at a quarter size into bloom's glow. |
| `src/distort.js` | What's seen through hot air (over lava: volatile walls), a blast's shock or a cloaked model wavers: how far bloom's last pass shifts each pixel. |
| `src/fog.js` | A level's own fog, from its settings (levels without have the usual fog): `"fog": { "color": "#131f30", "density": 0.015, "most": 0.5 }` for the whole level (how fast it thickens with distance, and how much it hides far away, 1 being everything), and in it `"regions"`, each with its own colour, density and most, and its `entrances`, as `[segment, side]`: the side to pass through, of the segment before it. The region is everything they lead into, so every way in must be listed (the console says if one is missing). The whole view has the fog of where the camera is, so put entrances where a winding tunnel hides each side from the other. |
| `src/glowmask.js` | Robots' lights (eyes and the like), from a mask beside their texture: `rbot032_e.png`, white where it glows (one for all of an animation's frames: what's dark in a frame doesn't). Those pixels are at full brightness, bloom, and show through most of the fog. `GLOW_MASKS` in `src/robots.js` lists the textures that have one; `utils/make_glow_mask.py` makes a first version. |
| `src/bloom.js` | Bloom: light spilling over from shots, explosions, trails and the level's lights. Each pixel's glow is in the off-screen picture's alpha; `glows()` marks a material. Its last pass tone maps what's brighter than the screen shows. |
| `src/lights.js` | Light on the level (no three.js lights but the headlight). The level's own lights: each wall whose texture glows and each light placed in it, falling in the segments it sees into through openings, not through shut doors. Their light on the walls is in a light map (7 x 7 points a wall) the walls' shader reads, worked out again where a door opens or shuts. The moving ones (explosions, shots, flares, glowing robots and powerups) are added per pixel, on the walls of the segments each reaches. |
| `src/doors.js` | Doors, blastable, illusion and closed walls, and triggers (see Levels). |
| `src/walleffects.js` | Monitors that can be shot out, and effect sounds (fans). |
| `src/decals.js` | Small models on walls (pipes, ladders, panels), only for looks: nothing collides with them. An overlay texture is made a marker by its entry in gamedata.json, `"decal": { "file": "models/pipe.gltf", "scale": 1 }`: a wall with it as its overlay gets the model instead, as many times as the image repeats there, turned as the overlay is (not on doors). On a deformed wall it lies loosely, straight for a few units at a time. Its colours' alpha is how matte they are (1 matte, less is shinier). With `"fit": true` (pipes) it runs from the middle of one edge of the wall to the middle of the opposite one, so pipes on walls side by side meet. In the model +y is the overlay's up, +z out of the wall, and the origin is on the wall. |
| `src/noise.js` | Walls deformed by 3D simplex noise as the level loads, drawn and solid alike. A texture's entry in gamedata.json turns it on: `"noise": { "amplitude": 2, "frequency": 0.055 }` (about the farthest a point moves, mostly in or out, in units; how close the bumps are, about 1 / the units between them). A level side's own `noise` goes before it (`null`: none), for the editor to set. A segment's `round` (a radius, in units) rounds its corners first. |
| `src/rock.js` | Blastable segments (solo only so far): a segment with a `fill` is full of that rock until it's blasted open. The rock (`ROCK`, by its texture) says what opens it: rock187 laser (9 bolts, 6 from a quad) and spreadfire (6), rock177 vulcan (20, a second's fire), rock254 plasma (6), rock131 fusion (2, and as much of the segment beyond). (In a `.rdl`: segments of type 2, the original's unused repair centre, with an illusion wall of the rock's texture on an opening of one of them; the converter gives each segment joined to it that rock.) Its walls can be any texture. A bolt does every such segment it touches. What's inside, a powerup say, shows as the rock wears past it |
| `src/automap.js` | The automap. |
| `src/gltf.js`, `src/hitboxes.js` | The glTF model reader, and the debug hitbox overlay. |
| `src/data.js` | Loads `assets/gamedata.json` and the levels through one reader (`fetch` in the browser; `setAssetReader` swaps it). The `textures` table maps the levels' texture ids to image files, with `frame_time` and `frames` for animations. `playableLevel` adds the wall properties (glow, sound, damage). No DOM or three.js. |
| `src/textures.js` | Loads the level textures from `assets/textures/` and animates them. Also draws the glow sprite. |
| `src/audio.js` | Sound effects, from the sound files `gamedata.json` lists. |
| `src/hud.js`, `src/input.js`, `src/main.js` | HUD (and online the feed), input, and the page: the game loop, drawing, and how a sector looks and sounds (menus, countdown, exit flight, mine blast). The game runs in fixed steps, 60 a second, each from one command (`readCommand`); the camera is drawn between the last two steps. Offline the page runs the room itself; online a step is the ship's flight, sent to the server, and the page joins the game its address names. |
| `src/room.js` | A running level, stepped in fixed ticks: its ships (each flown by its pilot's commands), robots, shots, doors, matcens, pickups, the reactor's countdown and the exit, under co-op or anarchy rules (`RULES`). Its random numbers come from its seed. It runs in the page offline and on the server online, one for each game; there its sounds, effects and HUD messages become events sent to the pages. |
| `src/net/protocol.js` | The messages between a page and the server, all in binary but the lobby's and the feed's: commands up, two to a message; snapshots down: what changed of the ship's own state, what changed in the room since the last one (positions in 16 bits across the level), and the events (sound file names and messages sent once, then by number). Robots over 250 units from the ship are sent an eighth as often. |
| `src/net/mirror.js` | Online, the page's room kept as the server's from its snapshots, in the same lists the room keeps offline, so it's drawn the same way. Robots and the other ships are drawn 100 ms behind, between snapshots; shots fly on to the ship's own time, ahead of the server's: the page's own fired shots give way to the server's, and others' new ones ease in from the gun. |
| `src/net/online.js` | The page's side of online play: the connection, the ship flown and its guns fired at once and corrected from snapshots, and the lag simulator. |
| `server/main.js`, `server/rooms.js`, `server/env.js` | The game server (Node). `main.js`: WebSockets at `/play`, the lobby (the games: who hosts them, who may join), and for local development the game's files. `rooms.js`: the games' rooms, run by the clock in worker threads (one per core but the main one's; `WORKERS=0`: in the main one), each new game on the thread with fewest; their snapshots and the sector's end. `env.js` lets the game's modules run in Node: it maps `three`, and reads assets and PNGs (pngjs) from disk. |
| `server/levels.js` | The editor's file store, on the game server at `/levels`: lists and saves the undermine mission's levels and saves its campaign, for whoever has the key (`server/editor.key`). |

## Tests

```
node test/level.test.mjs
node test/ship.test.mjs
node test/room.test.mjs
node test/rock.test.mjs
node test/noise.test.mjs
node test/edit.test.mjs
node test/forms.test.mjs
node test/lights.test.mjs
node test/online.test.mjs
node test/campaign.test.mjs
node test/gameplay.test.mjs
node test/acceptance.test.mjs
node test/session.test.mjs
node test/demo.test.mjs
node test/levels.test.mjs
node test/levels-run.test.mjs
```

The level test also takes the files to check, to run several at once.

For every `assets/missions/descent/*.level.json`, the tests check that it compiles cleanly (and that its `.rdl`, if it's there, still makes it), every
texture id is in `gamedata.json`, every segment is reachable, the start is
clear, walls face inward, and that 1,000 high-speed collisions never let a
ship escape the level.

The gameplay architecture (docs/Gameplay-Architecture.md): `campaign` tests its
pure parts (definitions, variables, inventory), `gameplay` what they do in a
room, `acceptance` the document's own tests (§10), `session` leaving and coming
back to a region, and `demo` the demo campaign. `levels` checks every shipped
level's handlers and conditions, and `levels-run` runs each for a second.

Live, in a headless browser (test/cdp.mjs): `steps-demo` (the demo campaign),
`steps-sheets` (the panels over the game), `steps-tow` (the tractor beam),
`steps-save` (F2 and F3 across regions) and `steps-editor` (the editor's panels,
their window, and a try with them open; it saves nothing).

The edit test makes a level with the editor's operations (extrude, bridge,
join, doors, textures, entities, delete): each must leave a level that
compiles cleanly, and undo must put everything back. It also names any
segment of any level file that's folded over. The forms test makes
changes as the editor's fields do and undoes them, and shows the fields for
everything in every one of our levels and the campaign: each must offer the
value that's there now.

The lights test makes a level the same way and checks where a light falls:
through openings but not a wall beside it, not round a corner or past its
reach, not through a shut door or rock till it opens, and what the light map
holds.

The ship test flies a ship in Node from fixed commands, the way a server
will: its top speeds, its turning, and the same commands flying the same path.

The room test runs rooms in Node, as the server does. The same seed and
commands must play out the same over 60 seconds: robots, ships and shots. Then
the co-op rules: ships start apart, one ship's key opens a door for another,
which ship a robot goes after, a destroyed ship comes back, what a destroyed
ship spews and when, the sector ends
when all are out, the mine blows with one ship still in it, ships bump apart
and hurt each other, and a shot hits a ship where its pilot saw it 10 ticks
before, not where it has gone since (lag compensation). Offline, a new ship
switches the robot generators off and mends the robots; a ship destroyed in
the countdown is out of the sector. Last, anarchy: no robots or hostages,
every key from the start (the level's keys and hostages shields), 8 ships, and a ship
destroyed scores 1 for the ship that destroyed it.

The online test runs the server (its rooms in the same thread) and two pages'
online code in Node, through 150 ms of simulated lag. The second page
must join the first's game by its number; only the first (the host) can
start it, and it must run only once both pages have the level, after the
countdown. A new game must be another, anarchy and restricted with a made-up password,
closed once empty; the join policies, the host's options, a removed player
kept out, and the host's handover must hold. Each page must have the room as
the server does, and each ship must end exactly where the server has it.
Then, over the network: a robot attacks both ships, one ship's key opens a
door for the other, a destroyed ship comes back, and with both out the host
can start the next level after 7 seconds, not before, and both go on to it.

## Adding things

- **A new robot.** Add it to `gamedata.json`'s `robots` table (and its model
  to `models`) and place it in a level. How it's drawn (glow) goes in
  `MODEL_DEFAULTS` in `src/robots.js` if the default doesn't suit.
- **A new weapon.** Add an entry to `PRIMARIES` in `weapons.js`, with a `key`
  to select it.
