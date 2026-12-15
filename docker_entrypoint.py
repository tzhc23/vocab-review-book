"""Container entrypoint: make a mounted /data volume writable, then drop root privileges."""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_UID = 10001
APP_GID = 10001


def main() -> None:
    db_path = Path(os.environ.get("DB_PATH") or "/data/vocab.db").expanduser().resolve()
    data_dir = db_path.parent

    if os.geteuid() == 0:
        data_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chown(data_dir, APP_UID, APP_GID)
            for child in data_dir.iterdir():
                if child.is_file() or child.is_dir():
                    os.chown(child, APP_UID, APP_GID)
        except OSError as exc:
            print(f"[entrypoint] warning: could not adjust data directory ownership: {exc}", file=sys.stderr)
        os.setgroups([])
        os.setgid(APP_GID)
        os.setuid(APP_UID)

    os.chdir(Path(__file__).resolve().parent)
    os.execv(sys.executable, [sys.executable, "app.py"])


if __name__ == "__main__":
    main()
