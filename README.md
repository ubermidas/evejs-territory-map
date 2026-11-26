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
- **Same look as the Playerbots dashboard**, using its stylesheet.
- **Its own container** (`territory-map`), so it never slows the game server.

Version 0.1.0 is phase 1. Corporation territory claims (up to five
adjacent systems per corporation), contested systems and the wars bots
fight over them come next.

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
| Security / Sovereignty / Bots | What the system colours show |

Wormhole and abyssal systems are left out, as on the in-game starmap.

## Development

```
node --test tests/*.test.cjs
```

three.js r170 is vendored in `public/vendor/` (MIT, see `THREE-LICENSE`).
