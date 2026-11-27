# Territory Map for EveJS

An empire dashboard for EveJS servers running the
[Playerbots add-on](https://github.com/kroryan/evejs-playerbots-addon): a 3D
starmap of New Eden with territory, live intel on what every corporation is
doing, and orders for your own corporation's bots.

- **New Eden 1:1.** Every known-space system at its real position, from
  EveJS's own static data, with the stargate links between them.
- **Bots per system.** Hover a system for its pilot count; click it for the
  list of Playerbots pilots there, their corporations and whether they are
  docked or in space.
- **Live sovereignty.** Colour the map by sovereignty holder, by security, or
  by how many pilots are in each system.
- **Territory in null-sec.** Territory starts at an Upwell station (a
  citadel, engineering complex or refinery) anchored in null-sec. A
  corporation has up to five open claims at a time, each its station system
  or a stargate jump from a system it claims or holds. Each claimed system
  gets a neutral Sovereignty Hub; when the corporation's sovereignty pilots
  capture it by Entosis, the system is held, the claim is spent and the slot
  is free for the next claim. Bot corporations claim on their own, one
  system every 30 minutes, preferring systems nobody claims or holds; the
  operator can claim and unclaim for any corporation from the system panel.
  A system claimed by two corporations, or claimed by one and held by
  another, is contested and shows in red.
- **3D territory bubbles.** Held and claimed systems glow inside soft
  bubbles in their corporation's colour; neighbouring bubbles merge into one
  territory with a bright border, and contested systems turn red.
- **Wars over contested systems.** When a bot corporation contests a system,
  it declares a normal EveJS war on its rival, with the usual war bill,
  24-hour start timer and Crimewatch rules. Its war pilots hunt rival pilots
  in the contested systems first and patrol them when no rival is online.
- **Intel sidebar for your corporation.** Pick your corporation once (the
  map suggests the one you are logged in with). Tabs:
  - *My corp*: members online and where, what its bots are doing, its
    territory with expansion options, structures and wars.
  - *Threats*: war targets, kills in the last hour and contested claims in
    or one jump from your space.
  - *Trade*: the cargo runs bots are making now, drawable on the map.
  - *Mining*: where bots mine and fight.
  - *Conflict*: open wars, kill hot spots and the latest kills.
  - *Structures*: the biggest owners and busiest systems.
- **Map overlays.** Colour by security, sovereignty, bots, territory, mining
  or kills, and draw the live trade routes.
- **Orders.** From a system's panel, send your corporation's bots to mine
  or defend it, and claim or unclaim it.
- **Same look as the Playerbots dashboard**, using its stylesheet.
- **Its own container** (`territory-map`), so it never slows the game server.

Claims are kept by Playerbots inside EveJS, so they survive restarts.

## Requirements

- EveJS in Docker with the Playerbots add-on installed, with the map API
  (`/v1/map/*` on Playerbots' private API; in Playerbots from the
  `territory-map-api` branch until it is released).
- Python 3.9+ for `install.py`.

## Install, update, remove

```
python install.py C:\EVE\evejs            # install or update, then start
python install.py C:\EVE\evejs --check    # report only
python install.py C:\EVE\evejs --remove   # stop and remove
```

Then open http://127.0.0.1:8090. Set `EVEJS_TERRITORY_MAP_PORT` or
`EVEJS_TERRITORY_MAP_BIND` in the EveJS `.env` to change the address.

The installer copies its files to `<evejs>/addons/territory-map/` and starts
the container with the same Compose files as Playerbots. It changes no EveJS
or Playerbots file.

## Using it

| | |
| --- | --- |
| Drag | Rotate |
| Right-drag | Pan |
| Scroll | Zoom |
| Click a system | System details and pilots |
| Search box | Find a system by name and fly to it |
| Security / Sovereignty / Bots / Territory / Mining / Kills | What the system colours show |
| Territory section of the panel | Claim the system for a corporation, or remove a claim |
| Orders section of the panel | Send your corporation's bots to mine or defend the system |
| Intel sidebar | Your corporation's report and New Eden at large; Hide/Intel toggles it |
| Trade routes | Draw the cargo runs bots are making now |

Wormhole and abyssal systems are left out, as on the in-game starmap.

Anyone who can open the map can manage claims and send orders. It listens
on 127.0.0.1 by default, so only someone at the server can open it; keep it
that way unless you put it behind your own access control. Removing a claim
also removes claims no longer linked to the station or held systems. Bot
corporations claim again on their own; set
`EVEJS_PLAYER_BOTS_TERRITORY_AUTOCLAIM=0` on the server to stop that.
Capturing sovereignty needs the corporation to be in an alliance (the World
seed in Playerbots founds one where needed).

A war needs a bot corporation that owns a structure (its war headquarters),
has a pilot who can declare war, and can pay the 100M ISK war bill. When no
side qualifies, for example two player corporations, the system stays
contested without a war, and the panel says why. Set
`EVEJS_PLAYER_BOTS_TERRITORY_WARS=0` on the server to turn territory wars off.

Needs Playerbots with the map API (the `territory-map-api` branch, until it
is released).

## Development

```
node --test tests/*.test.cjs
```

three.js r170 is vendored in `public/vendor/` (MIT, see `THREE-LICENSE`).
