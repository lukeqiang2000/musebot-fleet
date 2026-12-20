#!/usr/bin/env python3
"""Delete one MuseBot by name (user 2026-12-20 13:39).

Usage:
  python delete-bot.py <BotName> [--yes] [--dir <mc-bot dir>]

- Refuses if the name is not in fleet-config.json (no accidental deletes).
- Deleting the leader MuseBot itself requires --yes (second confirmation).
- Stops just that bot: writes {"cmd":"quit"} to its cmd file; fleet.js
  also quits workers removed from the config. Other bots/shards untouched.
- Removes it from fleet-config.json (atomic write, backup kept).
- Archives memory/<name>.md to memory-archive/<name>-<timestamp>.md
  (never permanently deleted; restorable by moving it back).
- Appends one deletion record line to memory/SHARED.md.
"""
import argparse
import json
import os
import shutil
import sys
import time
from datetime import datetime


def main():
    ap = argparse.ArgumentParser(description='Delete one MuseBot by name')
    ap.add_argument('name', help='bot name, e.g. MuseBot99')
    ap.add_argument('--yes', action='store_true',
                    help='second confirmation (required to delete MuseBot itself)')
    ap.add_argument('--dir', default=os.path.dirname(os.path.abspath(__file__)),
                    help='mc-bot directory (default: script dir)')
    ap.add_argument('--wait', type=float, default=3.0,
                    help='seconds to wait after quit cmd before config removal')
    args = ap.parse_args()
    name = args.name.strip()
    base = args.dir
    cfg_path = os.path.join(base, 'fleet-config.json')
    try:
        with open(cfg_path, encoding='utf-8') as f:
            cfg = json.load(f)
    except Exception as e:
        print(f'ERROR cannot read fleet-config.json: {e}')
        return 2
    bots = cfg.get('bots', [])
    names = [b.get('name') for b in bots]
    if name not in names:
        print(f'ERROR bot {name} not in fleet-config (have {len(names)} bots); nothing deleted')
        return 2
    if name == 'MuseBot' and not args.yes:
        print('REFUSED deleting MuseBot itself needs second confirmation: re-run with --yes')
        return 3
    # 1) stop just this bot via its cmd file
    cmd_file = os.path.join(base, 'cmd.json' if name == 'MuseBot' else f'cmd-{name}.json')
    try:
        with open(cmd_file, 'w', encoding='utf-8') as f:
            json.dump({'cmd': 'quit', 'id': int(time.time() * 1000)}, f)
        print(f'quit cmd written: {cmd_file}')
    except Exception as e:
        print(f'WARN quit cmd failed: {e}')
    if args.wait > 0:
        time.sleep(args.wait)
    # 2) remove from fleet-config (backup + atomic replace)
    backup = cfg_path + '.bak-delete-' + datetime.now().strftime('%Y%m%d%H%M%S')
    shutil.copyfile(cfg_path, backup)
    cfg['bots'] = [b for b in bots if b.get('name') != name]
    tmp = cfg_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False)
    os.replace(tmp, cfg_path)
    print(f'removed {name} from fleet-config: {len(names)} -> {len(cfg["bots"])} bots (backup {os.path.basename(backup)})')
    # 3) archive its memory file (recoverable, never permanent delete)
    mem = os.path.join(base, 'memory', name + '.md')
    archived = None
    if os.path.exists(mem):
        arch_dir = os.path.join(base, 'memory-archive')
        os.makedirs(arch_dir, exist_ok=True)
        archived = os.path.join(arch_dir, f"{name}-{datetime.now().strftime('%Y%m%d%H%M%S')}.md")
        shutil.move(mem, archived)
        print(f'memory archived: {archived}')
    else:
        print('memory file not present, nothing to archive')
    # 4) shared pool record
    shared = os.path.join(base, 'memory', 'SHARED.md')
    try:
        os.makedirs(os.path.dirname(shared), exist_ok=True)
        with open(shared, 'a', encoding='utf-8') as f:
            f.write(f"- {datetime.now().isoformat(timespec='seconds')} [delete-bot] bot {name} deleted: "
                    f"removed from fleet-config, memory archived to "
                    f"{os.path.basename(archived) if archived else 'none'} (recoverable)\n")
        print('shared memory record appended')
    except Exception as e:
        print(f'WARN shared record failed: {e}')
    print(f'DELETED {name}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
