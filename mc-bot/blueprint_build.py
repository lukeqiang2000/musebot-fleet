# -*- coding: utf-8 -*-
"""Muse-side blueprint interface (2026-12-20).

Usage (on PC, in mc-bot dir; also works in the VM for parse-only):
  python blueprint_build.py info <file.litematic|.schem|.schematic>
  python blueprint_build.py recommend <file> [--rotate 90] [--map out.png]
  python blueprint_build.py check <file> <x> <y> <z> [--rotate 90]
  python blueprint_build.py progress   # 剩余方块 + 预计剩余时间
  python blueprint_build.py build <file> <x> <y> <z> [--rotate 90]
                                    [--give] [--yes]

build = plan each bot's unique slice (anti-conflict) -> dispatch ->
unified start; each bot builds with 3 threads (buildCells).
Without --yes it only prints plan + overlap and does not dispatch.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blueprint_core as bp

MC_BOT_DIR = os.path.dirname(os.path.abspath(__file__))
PROPERTIES = os.path.join(
    os.path.dirname(os.path.dirname(MC_BOT_DIR)),
    "mcserver", "server.properties")


def _rcon():
    return bp.Rcon(properties_path=PROPERTIES)


def _load(path):
    with open(path, "rb") as f:
        data = f.read()
    return bp.parse_blueprint(data, os.path.basename(path))


def main(argv=None):
    ap = argparse.ArgumentParser(description="蓝图建造（Muse 接口）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("progress")
    for name in ("info", "recommend", "check", "build"):
        p = sub.add_parser(name)
        p.add_argument("file")
        if name in ("check", "build"):
            p.add_argument("x", type=int)
            p.add_argument("y", type=int)
            p.add_argument("z", type=int)
        p.add_argument("--rotate", type=int, default=0,
                       choices=(0, 90, 180, 270))
        if name == "recommend":
            p.add_argument("--map", default="blueprint-recommend.png")
            p.add_argument("--count", type=int, default=10)
        if name == "build":
            p.add_argument("--give", action="store_true",
                           help="下发前 give 材料（需用户确认）")
            p.add_argument("--yes", action="store_true",
                           help="确认下发（不带只出计划）")
            p.add_argument("--delay", type=int, default=20)
    args = ap.parse_args(argv)
    if args.cmd == "progress":
        rcon = _rcon()
        try:
            print(bp.progress_text(bp.plan_progress(MC_BOT_DIR, rcon)))
        finally:
            rcon.close()
        return 0
    try:
        blueprint = _load(args.file)
    except bp.BlueprintError as e:
        print("解析失败:", e)
        return 2
    print(blueprint.summary())
    if args.cmd == "info":
        return 0
    if args.cmd == "recommend":
        rcon = _rcon()
        try:
            cands = bp.recommend_origins(
                blueprint, rcon, MC_BOT_DIR, count=args.count,
                rotate=args.rotate)
        finally:
            rcon.close()
        for i, c in enumerate(cands, 1):
            print("%d. 坐标 %d %d %d（%s）" % (
                i, c["origin"][0], c["origin"][1], c["origin"][2],
                "；".join(c["reasons"])))
        out = bp.render_recommendation_map(
            blueprint, cands, args.map, rotate=args.rotate)
        print("推荐图:", out or "（无 PIL，未生成）")
        return 0
    origin = (args.x, args.y, args.z)
    placed = blueprint.placed(origin, args.rotate)
    rcon = _rcon()
    try:
        result = bp.check_overlap(placed, MC_BOT_DIR, rcon)
        print(bp.overlap_text(result))
        if args.cmd == "check":
            return 0
        assignments = bp.make_plan(placed, bp.fleet_bot_names(MC_BOT_DIR))
        preview = {"assignments": [
            {k: a[k] for k in ("bot", "slot", "total", "cells", "items")}
            for a in assignments],
            "startAtLocal": "(确认后 +%d 秒)" % args.delay}
        print(bp.plan_text(preview))
        hard = (result.get("world") or {}).get("hard", 0)
        if hard and not args.yes:
            print("有硬重叠，未下发。确认要建请加 --yes"
                  "（bot 只挖地形占位，不拆现有建筑，硬重叠格会失败）。")
            return 1
        if not args.yes:
            print("未下发（加 --yes 确认下发并统一启动）。")
            return 0
        plan = bp.dispatch(MC_BOT_DIR, blueprint, origin, placed,
                           assignments, rcon=rcon, give=args.give,
                           start_delay=args.delay, source="muse")
        print("已下发 planId=%d，%s 统一启动，%d 个 bot。"
              % (plan["planId"], plan["startAtLocal"],
                 len(plan["assignments"])))
        return 0
    finally:
        rcon.close()


if __name__ == "__main__":
    sys.exit(main())
