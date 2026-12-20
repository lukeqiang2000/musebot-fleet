#!/usr/bin/env python3
"""Per-bot "screenshot" renders for the MuseBot fleet.

Headless mineflayer bots have no first-person view, so each shot is an
isometric render of the real world blocks around the bot's current
position (read from the server region files after a best-effort
``save-all flush``), with the bot marked.  ``iter_bot_shots`` yields one
finished PNG at a time so callers (Telegram) can send each shot as soon
as it is rendered instead of waiting for the whole fleet.
"""
import json
import math
import os
import struct
import sys
import time
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blueprint_core as _bp  # noqa: E402  (NBT parser + Rcon)

RADIUS = 13            # blocks around the bot shown in each shot
AIR = ("air", "cave_air", "void_air")

COLORS = {
    "sandstone": (219, 207, 163), "smooth_sandstone": (232, 220, 182),
    "cut_sandstone": (219, 207, 163), "chiseled_sandstone": (210, 198, 150),
    "sandstone_slab": (219, 207, 163), "sandstone_stairs": (219, 207, 163),
    "red_terracotta": (152, 76, 58), "terracotta": (152, 94, 67),
    "stone_bricks": (122, 122, 122), "stone_brick_slab": (140, 140, 140),
    "stone_brick_wall": (110, 110, 110), "stone_brick_stairs": (122, 122, 122),
    "stone": (128, 128, 128), "cobblestone": (110, 110, 110),
    "dirt": (134, 96, 67), "grass_block": (106, 170, 64),
    "sand": (219, 207, 163), "gravel": (130, 124, 122),
    "glowstone": (255, 214, 120), "torch": (255, 190, 80),
    "wall_torch": (255, 190, 80), "lantern": (255, 200, 110),
    "water": (52, 95, 218), "lava": (230, 90, 20),
    "oak_log": (106, 84, 50), "oak_planks": (168, 136, 82),
    "spruce_log": (84, 62, 40), "spruce_planks": (114, 84, 48),
    "birch_log": (210, 200, 180), "birch_planks": (200, 180, 130),
    "oak_leaves": (70, 140, 50), "birch_leaves": (110, 170, 80),
    "spruce_leaves": (50, 110, 60), "short_grass": (110, 180, 70),
    "tall_grass": (110, 180, 70), "fern": (90, 160, 70),
    "poppy": (200, 60, 50), "dandelion": (230, 210, 60),
    "andesite": (136, 136, 136), "diorite": (188, 188, 188),
    "granite": (154, 106, 90), "deepslate": (80, 80, 88),
    "bedrock": (60, 60, 60), "glass": (200, 230, 240),
    "white_wool": (235, 235, 235), "red_wool": (170, 50, 45),
    "white_bed": (220, 220, 225), "red_bed": (180, 50, 50),
    "chest": (170, 130, 60), "barrel": (150, 115, 70),
    "crafting_table": (170, 135, 85), "furnace": (115, 115, 115),
    "blast_furnace": (100, 100, 105), "smoker": (105, 95, 90),
    "anvil": (90, 90, 95), "hopper": (90, 90, 90),
    "iron_block": (220, 220, 220), "gold_block": (250, 210, 60),
    "diamond_block": (110, 230, 220), "obsidian": (35, 25, 55),
    "netherrack": (110, 50, 45), "snow": (245, 250, 250),
    "ice": (170, 210, 240), "clay": (160, 165, 180),
    "oak_door": (150, 115, 65), "spruce_door": (100, 75, 45),
    "oak_fence": (168, 136, 82), "spruce_fence": (114, 84, 48),
    "bookshelf": (150, 120, 80), "enchanting_table": (60, 50, 90),
    "tnt": (220, 70, 40), "piston": (180, 160, 110),
    "observer": (110, 110, 110), "redstone_block": (200, 40, 30),
    "rail": (150, 140, 130), "ladder": (170, 140, 90),
}


def _color(name):
    if name in COLORS:
        return COLORS[name]
    h = zlib.crc32(name.encode())
    return (90 + h % 110, 90 + (h >> 8) % 110, 90 + (h >> 16) % 110)


def _shade(c, f):
    return tuple(max(0, min(255, int(v * f))) for v in c)


def _font(size, bold=False):
    from PIL import ImageFont
    cands = [
        r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold
        else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for p in cands:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def region_dirs(mc_bot_dir):
    base = os.path.dirname(os.path.dirname(os.path.abspath(mc_bot_dir)))
    return [
        os.path.join(base, "mcserver", "world", "dimensions",
                     "minecraft", "overworld", "region"),
        os.path.join(base, "mcserver", "world", "region"),
    ]


def flush_world(mc_bot_dir):
    """Best-effort save-all flush so region files hold current blocks."""
    base = os.path.dirname(os.path.dirname(os.path.abspath(mc_bot_dir)))
    props = os.path.join(base, "mcserver", "server.properties")
    rcon = _bp.Rcon(properties_path=props, timeout=30)
    try:
        return rcon.cmd("save-all flush")
    finally:
        rcon.close()


class World:
    """Lazy chunk reader over the overworld region files.

    Only chunks actually needed are parsed, and only blocks inside the
    y band of interest are kept, so a 40-bot round stays light.
    """

    def __init__(self, mc_bot_dir, y_min, y_max):
        self.dirs = [d for d in region_dirs(mc_bot_dir)
                     if os.path.isdir(d)]
        self.y_min, self.y_max = y_min, y_max
        self.chunks = {}      # (cx, cz) -> {(x, y, z): name}
        self._files = {}      # (rx, rz) -> file object

    def close(self):
        for f in self._files.values():
            try:
                f.close()
            except Exception:
                pass
        self._files.clear()

    def _region_file(self, rx, rz):
        key = (rx, rz)
        if key not in self._files:
            self._files[key] = None
            for d in self.dirs:
                p = os.path.join(d, "r.%d.%d.mca" % (rx, rz))
                if os.path.exists(p):
                    self._files[key] = open(p, "rb")
                    break
        return self._files[key]

    def chunk(self, cx, cz):
        key = (cx, cz)
        if key in self.chunks:
            return self.chunks[key]
        blocks = {}
        self.chunks[key] = blocks
        f = self._region_file(cx >> 5, cz >> 5)
        if f is None:
            return blocks
        try:
            idx = (cx & 31) + (cz & 31) * 32
            f.seek(idx * 4)
            head = f.read(4)
            if len(head) < 4:
                return blocks
            off = int.from_bytes(head[:3], "big")
            if off == 0:
                return blocks
            f.seek(off * 4096)
            raw_head = f.read(5)
            if len(raw_head) < 5:
                return blocks
            length = struct.unpack(">I", raw_head[:4])[0]
            comp_type = raw_head[4]
            comp = f.read(length - 1)
            if comp_type == 1:
                import gzip
                raw = gzip.decompress(comp)
            elif comp_type == 2:
                raw = zlib.decompress(comp)
            elif comp_type == 3:
                raw = comp
            else:
                return blocks
            nbt = _bp.parse_nbt(raw)
        except Exception:
            return blocks
        root = nbt.get("Level") if isinstance(nbt.get("Level"), dict) else nbt
        for sec in root.get("sections") or []:
            if not isinstance(sec, dict):
                continue
            y0 = int(sec.get("Y", 0)) * 16
            if y0 + 15 < self.y_min or y0 > self.y_max:
                continue
            bs = sec.get("block_states") or {}
            pal = []
            for p in bs.get("palette") or []:
                name = p.get("Name") if isinstance(p, dict) else str(p)
                pal.append((name or "air").replace("minecraft:", ""))
            if not pal:
                continue
            data = bs.get("data")
            if data is None:
                idxs = [0] * 4096
            else:
                bits = max(4, (len(pal) - 1).bit_length())
                per = 64 // bits
                mask = (1 << bits) - 1
                idxs = []
                for v in data:
                    uv = v & ((1 << 64) - 1)
                    for k in range(per):
                        idxs.append((uv >> (k * bits)) & mask)
                idxs = idxs[:4096]
            for i, pi in enumerate(idxs):
                if pi >= len(pal):
                    continue
                name = pal[pi]
                if name in AIR:
                    continue
                y = y0 + (i >> 8)
                if y < self.y_min or y > self.y_max:
                    continue
                blocks[(cx * 16 + (i & 15), y,
                        cz * 16 + ((i >> 4) & 15))] = name
        return blocks

    def top_block(self, x, z, y_cap, y_floor):
        """Highest non-air block at (x, z) with y_floor <= y <= y_cap."""
        blocks = self.chunk(x >> 4, z >> 4)
        for y in range(y_cap, y_floor - 1, -1):
            name = blocks.get((x, y, z))
            if name:
                return y, name
        return None


def render_bot(world, bot, others, out_path, radius=RADIUS):
    """Render one bot's surroundings; returns out_path."""
    from PIL import Image, ImageDraw
    pos = bot.get("pos") or {}
    bx, by, bz = int(pos["x"]), int(pos["y"]), int(pos["z"])
    y_cap = by + 2          # slice just above the bot so interiors show
    y_floor = by - 18

    cols = []               # (x, z, top_y, name)
    for x in range(bx - radius, bx + radius + 1):
        for z in range(bz - radius, bz + radius + 1):
            if max(abs(x - bx), abs(z - bz)) > radius:
                continue
            top = world.top_block(x, z, y_cap, y_floor)
            if top:
                cols.append((x, z, top[0], top[1]))

    TW, TH = 26, 13         # iso tile width / height, y step = TH
    span = radius * 2 + 1
    width = span * TW + 40
    height = span * TH + 18 * TH + 120
    img = Image.new("RGB", (width, height), (135, 190, 235))
    d = ImageDraw.Draw(img)
    ox = width // 2
    oy = 70 + radius * TH

    def proj(x, y, z):
        dx, dz = x - bx, z - bz
        return (ox + (dx - dz) * TW // 2,
                oy + (dx + dz) * TH // 2 - (y - by) * TH)

    # Painter's order: far (small x+z) first.
    for x, z, y, name in sorted(cols, key=lambda c: (c[0] + c[1], c[2])):
        cx, cy = proj(x, y, z)
        c = _color(name)
        top = [(cx, cy - TH // 2), (cx + TW // 2, cy),
               (cx, cy + TH // 2), (cx - TW // 2, cy)]
        left = [(cx - TW // 2, cy), (cx, cy + TH // 2),
                (cx, cy + TH // 2 + TH), (cx - TW // 2, cy + TH)]
        right = [(cx + TW // 2, cy), (cx, cy + TH // 2),
                 (cx, cy + TH // 2 + TH), (cx + TW // 2, cy + TH)]
        d.polygon(left, fill=_shade(c, 0.72))
        d.polygon(right, fill=_shade(c, 0.55))
        d.polygon(top, fill=_shade(c, 1.0))

    # Other bots in frame: small blue dots; this bot: red pin.
    for o in others or []:
        if o.get("name") == bot.get("name"):
            continue
        p = o.get("pos") or {}
        try:
            ox_, oy_, oz_ = int(p["x"]), int(p["y"]), int(p["z"])
        except Exception:
            continue
        if max(abs(ox_ - bx), abs(oz_ - bz)) > radius:
            continue
        sx, sy = proj(ox_, oy_, oz_)
        d.ellipse([sx - 4, sy - 14, sx + 4, sy - 6],
                  fill=(40, 90, 220), outline=(255, 255, 255))
    sx, sy = proj(bx, by, bz)
    d.line([sx, sy - 6, sx, sy - 34], fill=(220, 30, 30), width=3)
    d.ellipse([sx - 8, sy - 50, sx + 8, sy - 34],
              fill=(220, 30, 30), outline=(255, 255, 255), width=2)
    d.ellipse([sx - 10, sy - 10, sx + 10, sy + 2],
              outline=(220, 30, 30), width=3)

    # Label bar.
    d.rectangle([0, 0, width, 58], fill=(20, 24, 32))
    state = "忙" if bot.get("busy") else "空闲"
    last = str(bot.get("lastCmd") or "")
    line1 = "%s  (%d, %d, %d)" % (bot.get("name"), bx, by, bz)
    line2 = "生命 %s  饥饿 %s  %s%s  %s" % (
        bot.get("health"), bot.get("food"), state,
        ("：" + last) if last else "",
        time.strftime("%H:%M:%S"))
    d.text((14, 6), line1, fill=(255, 255, 255), font=_font(24, bold=True))
    d.text((14, 34), line2, fill=(190, 205, 225), font=_font(19))
    img.save(out_path, "PNG")
    return out_path


def iter_bot_shots(mc_bot_dir, bots, out_dir, flush=True):
    """Yield (bot, path, error) one bot at a time, rendering lazily.

    Bots without a known position yield (bot, None, '无坐标').
    """
    os.makedirs(out_dir, exist_ok=True)
    targets = []
    for b in bots:
        p = b.get("pos") or {}
        if all(isinstance(p.get(k), (int, float)) for k in ("x", "y", "z")):
            targets.append(b)
        else:
            yield b, None, "无坐标（未上线）"
    if not targets:
        return
    if flush:
        try:
            flush_world(mc_bot_dir)
        except Exception:
            pass            # render from last saved state instead
    ys = [int(b["pos"]["y"]) for b in targets]
    world = World(mc_bot_dir, min(ys) - 20, max(ys) + 4)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    try:
        for b in targets:
            path = os.path.join(
                out_dir, "%s-%s.png" % (stamp, b.get("name")))
            try:
                render_bot(world, b, targets, path)
                yield b, path, None
            except Exception as e:
                yield b, None, "渲染失败：%r" % (e,)
    finally:
        world.close()


def _load_bots(mc_bot_dir):
    path = os.path.join(mc_bot_dir, "fleet-status.json")
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return doc.get("bots") or []


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    bots = _load_bots(here)
    only = sys.argv[1] if len(sys.argv) > 1 else ""
    if only:
        bots = [b for b in bots if b.get("name") == only]
    out_dir = os.path.join(here, "bot-shots")
    t0 = time.time()
    n = 0
    for bot, path, err in iter_bot_shots(here, bots, out_dir):
        n += 1
        print(bot.get("name"), path or err,
              os.path.getsize(path) if path else 0)
    print("done", n, "in %.1fs" % (time.time() - t0))
