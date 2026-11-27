# Territory Map for EveJS

A 3D starmap of New Eden in your web browser, for EveJS servers running the
[Playerbots add-on](https://github.com/kroryan/evejs-playerbots-addon).

- **New Eden 1:1.** Every known-space system at its real position, from
  EveJS's own static data, with the stargate links between them.
- **Bots per system.** Hover a system for its pilot count; click it for the
  list of Playerbots pilots there, their corporations and whether they are
  docked or in space.
- **Live sovereignty.** Colour the map by sovereignty holder, by security, or
  by how many pilots are in each system.
- **Territory in null-sec.** A corporation claims territory around an
  Upwell station (a citadel, engineering complex or refinery) it has
  anchored in null-sec: that system first, then up to five systems in all,
  each a stargate jump from one it already holds. Bot corporations claim on
  their own, one system every 30 minutes, preferring systems nobody claims.
  The operator can claim and unclaim for any corporation, bot or player,
  from the system panel. Systems claimed by more than one corporation are
  contested and show in red. A corporation that loses its last Upwell
  station in its territory loses its claims.
- **Wars over contested systems.** When a bot corporation contests a system,
  it declares a normal EveJS war on its rival, with the usual war bill,
  24-hour start timer and Crimewatch rules. Its war pilots hunt rival pilots
  in the contested systems first and patrol them when no rival is online.
- **Same look as the Playerbots dashboard**, using its stylesheet.
- **Its own container** (`territory-map`), so it never slows the game server.

Claims are kept by Playerbots inside EveJS, so they survive restarts.

## Requirements

- EveJS in Docker with the Playerbots add-on installed. The map reads two
  read-only routes from Playerbots' private API (`/v1/map/static` and
  `/v1/map/live`), added in the Playerbots branch `territory-map-api`.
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
| Security / Sovereignty / Bots / Territory | What the system colours show |
| Territory section of the panel | Claim the system for a corporation, or remove a claim |

Wormhole and abyssal systems are left out, as on the in-game starmap.

Only the operator manages claims. The map listens on 127.0.0.1 by default,
so only someone at the server can open it; keep it that way unless you put
it behind your own access control. Removing a corporation's first claim (its
station system) removes all its claims, and removing any other claim also removes the
ones no longer linked to the station system. Bot corporations claim
again on their own; set `EVEJS_PLAYER_BOTS_TERRITORY_AUTOCLAIM=0` on the
server to stop that.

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
