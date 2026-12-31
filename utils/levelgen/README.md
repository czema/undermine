# Level generator

It makes new levels out of the original ones. Rooms from `level01`–`level20` are cut in half, halves from different levels are bent to fit and welded together, and one half takes the other's textures. The first four levels of the Chet mission were made with it. They are a starting point: play one, then tweak it by hand in a level editor.

It needs Node, `public/assets/gamedata.json` and the levels in `public/assets/missions/descent/`. Nothing else has to be installed.

```
node levelgen.mjs search c1 600      # tries 600 seeds, lists the ten best (about half a minute, six processes)
node levelgen.mjs make c1 254 300    # writes out/c1_254.rdl and out/c1_300.rdl, and checks them
node levelgen.mjs all                # makes every level in cfg.mjs with its picked seed
node levelgen.mjs check FILE.rdl     # checks any level, one edited by hand too
```

The same seed and settings always give the same level: `all` makes chet01–chet04 exactly as first installed.

**To make another level:**

1. Add an entry to `cfg.mjs`. Its settings are explained at the top of the file. `after: 'c4'` keeps it from using rooms the levels before it used.
2. `search` it, then `make` the best few seeds, and play them.
3. Put the picked seed in `cfg.mjs`.
4. Copy the `.rdl` to `public/assets/missions/chet/`, make the game's level from it (`node utils/rdl2level.mjs public/assets/missions/chet/NAME.rdl`), and add it to `CHET.MSN` (and to `num_levels`).

Any change to the code or to a level's settings changes what its seed gives. So once a level is edited by hand, the edited file is the only copy: don't copy a generated one over it.

## In search's list

- `score`: higher is better: a long way round, many fused rooms, many looks.
- `live`: segments. `rs`: segments in the reactor's room.
- `slices`: joints through the middle of a room (`big`: the large ones). `sealed`: cuts nothing fitted, closed with a wall.
- `lv`: levels it has parts from. `looks`: sets of textures.
- `sizes`: segments before the first lock, behind each, and in the reactor's part.

## What it checks

How the original levels do things, by measurement and by playtest (`rules.mjs`):

- The player starts with a locked round door behind them.
- A segment has one powerup at most.
- Hostages stand in a room right behind a blastable hostage door, and every such door has some behind it.
- A power center is whole: no doors on it, no other segment in the middle.
- Textures of robot makers, power centers and doors are only found there.
- A key's colour strips are against its door.
- The reactor's room has two doors: a red one, and the exit's, which the reactor opens.

The originals themselves break some of these here and there. `check` also flies a ship-sized ball from the start to the exit, keys in order, and runs `test/level.test.mjs` on the file. Segments it lists as sealed off are fine if they're empty: grates, windows, and the closet behind the start.

## Files

- `levelgen.mjs`: the commands. `cfg.mjs`: the levels' settings.
- `rdl.mjs`: reads and writes `.rdl` files, every record kept.
- `sheets.mjs`, `parts.mjs`: the library of about 17,000 parts, cut anew on each run (3 seconds).
- `fuse.mjs`: joins two parts: fits, bends, welds, retextures.
- `grow.mjs`: grows a mine from the reactor's room out, then places locks, keys, the start and hostages.
- `dress.mjs`: secrets, ambushes, robots, powerups and key colours, and writes the file.
- `out/`: what it makes (not in git). `out/old/` has the Chet levels from before they were rebuilt on 2026-12-26.
