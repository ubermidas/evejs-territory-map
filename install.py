#!/usr/bin/env python3
"""Install, update or remove the Territory Map add-on in a Docker EveJS folder.

    python install.py C:\\EVE\\evejs            # install or update, then start the map
    python install.py C:\\EVE\\evejs --remove   # stop the map and remove its files
    python install.py C:\\EVE\\evejs --check    # report only

Needs the Playerbots add-on (the map reads its private API) and Docker
Compose. The map runs in its own container, territory-map, at
http://127.0.0.1:8090. It changes no EveJS or Playerbots file: its files go to
<evejs>/addons/territory-map/ and nothing else is edited.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import addon_common as common  # noqa: E402

VERSION = (HERE / "VERSION").read_text(encoding="utf-8").strip()
TARGET = "addons/territory-map"
FILES = ["server.js", "compose.yaml", "VERSION"]
FOLDERS = ["public"]
COMPOSE = f"{TARGET}/compose.yaml"


def compose(root: Path, *arguments: str) -> None:
    settings = common.compose_settings(root, extra_files=[COMPOSE])
    subprocess.run(common.compose_command(settings, *arguments), cwd=root, check=True)


def copy_files(root: Path) -> None:
    target = root / TARGET
    target.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        shutil.copyfile(HERE / name, target / name)
    for name in FOLDERS:
        if (target / name).exists():
            shutil.rmtree(target / name)
        shutil.copytree(HERE / name, target / name)


def installed_version(root: Path) -> str:
    version = root / TARGET / "VERSION"
    return version.read_text(encoding="utf-8").strip() if version.is_file() else ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("target", type=Path, help="EveJS folder (the one with compose.yaml)")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--remove", action="store_true", help="stop the map and remove its files")
    group.add_argument("--check", action="store_true", help="report the current state only")
    parser.add_argument("--no-start", action="store_true", help="copy the files but do not start the container")
    args = parser.parse_args(argv)
    root = args.target.expanduser().resolve()
    if not (root / "compose.yaml").is_file():
        raise SystemExit(f"{root} does not look like a Docker EveJS folder (no compose.yaml).")
    if not (root / common.PLAYERBOTS_OVERRIDE).is_file():
        raise SystemExit("The Territory Map needs the Playerbots add-on installed in this folder. Nothing was changed.")
    if args.check:
        print(f"installed: {installed_version(root) or 'no'}")
        print(f"package: {VERSION}")
        return 0
    if args.remove:
        if (root / COMPOSE).is_file():
            compose(root, "rm", "--stop", "--force", "territory-map")
        shutil.rmtree(root / TARGET, ignore_errors=True)
        print("Territory Map removed.")
        return 0
    copy_files(root)
    print(f"Installed Territory Map {VERSION} to {root / TARGET}.")
    if args.no_start:
        return 0
    compose(root, "up", "-d", "--no-deps", "--force-recreate", "territory-map")
    print("Territory Map is running: http://127.0.0.1:8090")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as error:
        print(f"A Docker command failed (exit {error.returncode}); its messages are above.")
        sys.exit(1)
