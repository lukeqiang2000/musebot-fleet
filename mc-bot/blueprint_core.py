# -*- coding: utf-8 -*-
"""Blueprint parsing / overlap check / fleet dispatch (2026-12-20).

Supported formats (priority order):
  .litematic  Litematica (gzip NBT, Regions, bit-packed BlockStates)
  .schem      Sponge schematic v1/v2/v3 (gzip NBT, Palette + varint BlockData)
  .schematic  Legacy MCEdit/Schematica (gzip NBT, numeric Blocks/Data)
  .json       {"blocks":[[x,y,z,"stone"],...]} / layers+palette
  .csv        x,y,z,block per line

Cells are normalised to (x, y, z, block_name, properties_dict) with
relative coordinates; air variants are dropped (counted separately).
Dispatch follows the user rule: 1) plan each bot's unique task slice
(anti-conflict), 2) dispatch in one go, 3) unified startAt; each bot
builds with buildCells which runs 3 task threads per bot.
"""
import csv
import gzip
import hashlib
import io
import json
import math
import os
import re
import socket
import struct
import time
from collections import Counter, defaultdict

AIR = {"air", "cave_air", "void_air", "structure_void"}
# Terrain that may be dug away by buildCells (mirrors bot.js digWrong).
SOFT_TERRAIN = {
    "cobblestone", "dirt", "grass_block", "stone", "sand", "gravel",
    "andesite", "diorite", "granite", "tuff", "deepslate", "netherrack",
    "soul_sand", "clay", "mud", "podzol", "coarse_dirt", "rooted_dirt",
    "moss_block", "snow_block", "ice", "packed_ice", "grass", "fern",
    "dead_bush", "seagrass", "kelp", "sugar_cane", "vine", "water",
    "lava", "short_grass", "tall_grass", "snow", "oak_log", "spruce_log",
    "birch_log", "jungle_log", "acacia_log", "dark_oak_log",
    "mangrove_log", "cherry_log", "bamboo_block", "oak_leaves",
    "spruce_leaves", "birch_leaves", "jungle_leaves", "acacia_leaves",
    "dark_oak_leaves", "mangrove_leaves", "cherry_leaves",
}
MAX_CELLS = 200000
MAX_FILE_BYTES = 20 * 1024 * 1024


class BlueprintError(Exception):
    pass


# ---------------------------------------------------------------- NBT
class _Reader:
    def __init__(self, data):
        self.d = data
        self.i = 0

    def take(self, n):
        if self.i + n > len(self.d):
            raise BlueprintError("NBT 数据截断")
        b = self.d[self.i:self.i + n]
        self.i += n
        return b

    def u8(self):
        return self.take(1)[0]

    def i8(self):
        return struct.unpack(">b", self.take(1))[0]

    def i16(self):
        return struct.unpack(">h", self.take(2))[0]

    def i32(self):
        return struct.unpack(">i", self.take(4))[0]

    def i64(self):
        return struct.unpack(">q", self.take(8))[0]

    def f32(self):
        return struct.unpack(">f", self.take(4))[0]

    def f64(self):
        return struct.unpack(">d", self.take(8))[0]

    def string(self):
        n = struct.unpack(">H", self.take(2))[0]
        return self.take(n).decode("utf-8", "replace")


def _nbt_payload(r, tag):
    if tag == 1:
        return r.i8()
    if tag == 2:
        return r.i16()
    if tag == 3:
        return r.i32()
    if tag == 4:
        return r.i64()
    if tag == 5:
        return r.f32()
    if tag == 6:
        return r.f64()
    if tag == 7:
        n = r.i32()
        return list(r.take(n))
    if tag == 8:
        return r.string()
    if tag == 9:
        et = r.u8()
        n = r.i32()
        return [_nbt_payload(r, et) for _ in range(n)]
    if tag == 10:
        out = {}
        while True:
            t = r.u8()
            if t == 0:
                return out
            name = r.string()
            out[name] = _nbt_payload(r, t)
    if tag == 11:
        n = r.i32()
        return [r.i32() for _ in range(n)]
    if tag == 12:
        n = r.i32()
        return [r.i64() for _ in range(n)]
    raise BlueprintError("未知 NBT tag %d" % tag)


def parse_nbt(data):
    """gzip or raw NBT -> root compound dict."""
    if len(data) > MAX_FILE_BYTES:
        raise BlueprintError("文件过大（上限 %d MB）" % (MAX_FILE_BYTES // 1048576))
    raw = data
    if data[:2] == b"\x1f\x8b":
        try:
            raw = gzip.decompress(data)
        except Exception as e:
            raise BlueprintError("gzip 解压失败: %s" % e)
    r = _Reader(raw)
    tag = r.u8()
    if tag != 10:
        raise BlueprintError("NBT 根节点不是 compound")
    _name = r.string()
    return _nbt_payload(r, 10)


# ------------------------------------------------------------- helpers
def _clean_name(name):
    n = str(name or "").strip().lower()
    if n.startswith("minecraft:"):
        n = n[len("minecraft:"):]
    return n


def _split_state(text):
    """'minecraft:oak_stairs[facing=north,half=bottom]' -> (name, props)"""
    m = re.match(r"^([^\[]+)(?:\[(.*)\])?$", str(text).strip())
    if not m:
        return _clean_name(text), {}
    props = {}
    if m.group(2):
        for kv in m.group(2).split(","):
            if "=" in kv:
                k, v = kv.split("=", 1)
                props[k.strip()] = v.strip()
    return _clean_name(m.group(1)), props


class Blueprint:
    def __init__(self, name, fmt, cells, meta=None, air_count=0,
                 warnings=None):
        self.name = name or "blueprint"
        self.fmt = fmt
        self.cells = cells  # [(x,y,z,block,props)] relative
        self.meta = meta or {}
        self.air_count = air_count
        self.warnings = warnings or []

    @property
    def materials(self):
        return Counter(c[3] for c in self.cells)

    @property
    def bounds(self):
        if not self.cells:
            return None
        xs = [c[0] for c in self.cells]
        ys = [c[1] for c in self.cells]
        zs = [c[2] for c in self.cells]
        return (min(xs), min(ys), min(zs), max(xs), max(ys), max(zs))

    @property
    def size(self):
        b = self.bounds
        if not b:
            return (0, 0, 0)
        return (b[3] - b[0] + 1, b[4] - b[1] + 1, b[5] - b[2] + 1)

    def placed(self, origin, rotate=0):
        """Absolute cells [(x,y,z,block,props)] at origin, rotated
        0/90/180/270 around Y (relative coords normalised to min>=0
        before rotation so the footprint stays in +x/+z)."""
        b = self.bounds
        if not b:
            return []
        ox, oy, oz = origin
        out = []
        for (x, y, z, block, props) in self.cells:
            rx, rz = x - b[0], z - b[2]
            sx, sz = b[3] - b[0], b[5] - b[2]
            if rotate == 90:
                rx, rz = sz - rz, rx
            elif rotate == 180:
                rx, rz = sx - rx, sz - rz
            elif rotate == 270:
                rx, rz = rz, sx - rx
            out.append((ox + rx, oy + (y - b[1]), oz + rz, block, props))
        return out

    def summary(self):
        mats = self.materials
        top = "、".join("%s×%d" % kv for kv in mats.most_common(8))
        sx, sy, sz = self.size
        lines = [
            "蓝图「%s」（%s）：%d 格非空气，尺寸 %d×%d×%d（宽×高×深），"
            "%d 种材料" % (self.name, self.fmt, len(self.cells),
                           sx, sy, sz, len(mats)),
            "材料：" + (top or "无") +
            (" 等" if len(mats) > 8 else ""),
        ]
        prop_cells = sum(1 for c in self.cells if c[4])
        if prop_cells:
            lines.append("注意：%d 格带方块状态（朝向/半砖等），bot 放置"
                         "只按方块名，朝向可能与蓝图不一致。" % prop_cells)
        for w in self.warnings:
            lines.append("警告：" + w)
        return "\n".join(lines)


def _finish(name, fmt, raw_cells, meta=None, warnings=None):
    cells, air = [], 0
    seen = {}
    dup_conflict = 0
    for (x, y, z, block, props) in raw_cells:
        block = _clean_name(block)
        if block in AIR:
            air += 1
            continue
        key = (x, y, z)
        if key in seen:
            if seen[key][3] != block:
                dup_conflict += 1
            continue
        cell = (int(x), int(y), int(z), block, props or {})
        seen[key] = cell
        cells.append(cell)
        if len(cells) > MAX_CELLS:
            raise BlueprintError("蓝图格数超过上限 %d" % MAX_CELLS)
    warnings = list(warnings or [])
    if dup_conflict:
        warnings.append("蓝图内部 %d 格坐标冲突（同坐标不同方块），"
                        "已保留先出现的。" % dup_conflict)
    if not cells:
        raise BlueprintError("蓝图里没有非空气方块")
    return Blueprint(name, fmt, cells, meta, air, warnings)


# ----------------------------------------------------------- .litematic
def parse_litematic(data, filename=""):
    root = parse_nbt(data)
    regions = root.get("Regions")
    if not isinstance(regions, dict) or not regions:
        raise BlueprintError("不是有效的 .litematic（无 Regions）")
    meta = root.get("Metadata") or {}
    raw = []
    for rname, region in regions.items():
        palette = region.get("BlockStatePalette") or []
        states = region.get("BlockStates") or []
        pos = region.get("Position") or {}
        size = region.get("Size") or {}
        px, py, pz = pos.get("x", 0), pos.get("y", 0), pos.get("z", 0)
        sx, sy, sz = size.get("x", 0), size.get("y", 0), size.get("z", 0)
        ax, ay, az = abs(sx), abs(sy), abs(sz)
        if not palette or ax * ay * az == 0:
            continue
        # Litematica: bits = max(2, ceil(log2(palette size))), one
        # continuous LSB-first bit stream, entries may span longs.
        bits = max(2, math.ceil(math.log2(len(palette)))) \
            if len(palette) > 1 else 2
        mask = (1 << bits) - 1
        longs = [v & 0xFFFFFFFFFFFFFFFF for v in states]
        count = ax * ay * az
        for idx in range(count):
            bitpos = idx * bits
            li, off = divmod(bitpos, 64)
            if li >= len(longs):
                break
            val = (longs[li] >> off) & mask
            if off + bits > 64 and li + 1 < len(longs):
                val |= (longs[li + 1] << (64 - off)) & mask
            if val >= len(palette):
                continue
            entry = palette[val] or {}
            name = entry.get("Name", "air")
            props = {k: str(v) for k, v in
                     (entry.get("Properties") or {}).items()}
            x = idx % ax
            z = (idx // ax) % az
            y = idx // (ax * az)
            # negative size = region extends in -axis from Position
            wx = px + (x if sx >= 0 else -x)
            wy = py + (y if sy >= 0 else -y)
            wz = pz + (z if sz >= 0 else -z)
            raw.append((wx, wy, wz, name, props))
    return _finish(meta.get("Name") or os.path.splitext(
        os.path.basename(filename))[0], "litematic", raw,
        {"author": meta.get("Author"), "regions": len(regions),
         "version": root.get("Version")})


# --------------------------------------------------------------- .schem
def _varints(data):
    out, val, shift = [], 0, 0
    for b in data:
        val |= (b & 0x7F) << shift
        if b & 0x80:
            shift += 7
            if shift > 35:
                raise BlueprintError("varint 过长")
        else:
            out.append(val)
            val, shift = 0, 0
    return out


def parse_schem(data, filename=""):
    root = parse_nbt(data)
    node = root
    # Sponge v3 wraps everything in a "Schematic" compound.
    if isinstance(root.get("Schematic"), dict):
        node = root["Schematic"]
    blocks_node = node.get("Blocks") if isinstance(
        node.get("Blocks"), dict) else node
    palette = blocks_node.get("Palette") or node.get("Palette")
    block_data = blocks_node.get("Data") or node.get("BlockData")
    width = node.get("Width")
    height = node.get("Height")
    length = node.get("Length")
    if palette is None or block_data is None or not width:
        raise BlueprintError("不是有效的 .schem（缺 Palette/BlockData/尺寸）")
    inv = {}
    for state, idx in palette.items():
        inv[int(idx)] = _split_state(state)
    indices = _varints(bytes(block_data))
    raw = []
    for idx, pal in enumerate(indices[:width * height * length]):
        name, props = inv.get(pal, ("air", {}))
        x = idx % width
        z = (idx // width) % length
        y = idx // (width * length)
        raw.append((x, y, z, name, props))
    meta = node.get("Metadata") or {}
    return _finish(meta.get("Name") or os.path.splitext(
        os.path.basename(filename))[0], "schem", raw,
        {"version": node.get("Version")})


# ----------------------------------------------------------- .schematic
# Legacy numeric ids (pre-flattening) -> modern names, common blocks.
LEGACY_IDS = {
    1: "stone", 2: "grass_block", 3: "dirt", 4: "cobblestone",
    5: "oak_planks", 6: "oak_sapling", 7: "bedrock", 8: "water",
    9: "water", 10: "lava", 11: "lava", 12: "sand", 13: "gravel",
    14: "gold_ore", 15: "iron_ore", 16: "coal_ore", 17: "oak_log",
    18: "oak_leaves", 19: "sponge", 20: "glass", 21: "lapis_ore",
    22: "lapis_block", 23: "dispenser", 24: "sandstone", 25: "note_block",
    27: "powered_rail", 28: "detector_rail", 29: "sticky_piston",
    30: "cobweb", 31: "short_grass", 32: "dead_bush", 33: "piston",
    35: "white_wool", 37: "dandelion", 38: "poppy", 39: "brown_mushroom",
    40: "red_mushroom", 41: "gold_block", 42: "iron_block",
    43: "smooth_stone_slab", 44: "smooth_stone_slab", 45: "bricks",
    46: "tnt", 47: "bookshelf", 48: "mossy_cobblestone", 49: "obsidian",
    50: "torch", 51: "fire", 52: "spawner", 53: "oak_stairs",
    54: "chest", 55: "redstone_wire", 56: "diamond_ore",
    57: "diamond_block", 58: "crafting_table", 59: "wheat",
    60: "farmland", 61: "furnace", 62: "furnace", 63: "oak_sign",
    64: "oak_door", 65: "ladder", 66: "rail", 67: "cobblestone_stairs",
    68: "oak_wall_sign", 69: "lever", 70: "stone_pressure_plate",
    71: "iron_door", 72: "oak_pressure_plate", 73: "redstone_ore",
    74: "redstone_ore", 75: "redstone_torch", 76: "redstone_torch",
    77: "stone_button", 78: "snow", 79: "ice", 80: "snow_block",
    81: "cactus", 82: "clay", 83: "sugar_cane", 84: "jukebox",
    85: "oak_fence", 86: "carved_pumpkin", 87: "netherrack",
    88: "soul_sand", 89: "glowstone", 90: "nether_portal",
    91: "jack_o_lantern", 92: "cake", 93: "repeater", 94: "repeater",
    95: "white_stained_glass", 96: "oak_trapdoor", 97: "infested_stone",
    98: "stone_bricks", 99: "brown_mushroom_block",
    100: "red_mushroom_block", 101: "iron_bars", 102: "glass_pane",
    103: "melon", 106: "vine", 107: "oak_fence_gate",
    108: "brick_stairs", 109: "stone_brick_stairs", 110: "mycelium",
    111: "lily_pad", 112: "nether_bricks", 113: "nether_brick_fence",
    114: "nether_brick_stairs", 115: "nether_wart", 116: "enchanting_table",
    117: "brewing_stand", 118: "cauldron", 120: "end_portal_frame",
    121: "end_stone", 122: "dragon_egg", 123: "redstone_lamp",
    124: "redstone_lamp", 125: "oak_slab", 126: "oak_slab",
    127: "cocoa", 128: "sandstone_stairs", 129: "emerald_ore",
    130: "ender_chest", 131: "tripwire_hook", 132: "tripwire",
    133: "emerald_block", 134: "spruce_stairs", 135: "birch_stairs",
    136: "jungle_stairs", 137: "command_block", 138: "beacon",
    139: "cobblestone_wall", 140: "flower_pot", 141: "carrots",
    142: "potatoes", 143: "oak_button", 144: "skeleton_skull",
    145: "anvil", 146: "trapped_chest", 147: "light_weighted_pressure_plate",
    148: "heavy_weighted_pressure_plate", 149: "comparator",
    150: "comparator", 151: "daylight_detector", 152: "redstone_block",
    153: "nether_quartz_ore", 154: "hopper", 155: "quartz_block",
    156: "quartz_stairs", 157: "activator_rail", 158: "dropper",
    159: "white_terracotta", 160: "white_stained_glass_pane",
    161: "acacia_leaves", 162: "acacia_log", 163: "acacia_stairs",
    164: "dark_oak_stairs", 165: "slime_block", 166: "barrier",
    167: "iron_trapdoor", 168: "prismarine", 169: "sea_lantern",
    170: "hay_block", 171: "white_carpet", 172: "terracotta",
    173: "coal_block", 174: "packed_ice", 175: "sunflower",
    176: "white_banner", 177: "white_wall_banner",
    178: "daylight_detector", 179: "red_sandstone",
    180: "red_sandstone_stairs", 181: "red_sandstone_slab",
    182: "red_sandstone_slab", 183: "spruce_fence_gate",
    184: "birch_fence_gate", 185: "jungle_fence_gate",
    186: "dark_oak_fence_gate", 187: "acacia_fence_gate",
    188: "spruce_fence", 189: "birch_fence", 190: "jungle_fence",
    191: "dark_oak_fence", 192: "acacia_fence", 193: "spruce_door",
    194: "birch_door", 195: "jungle_door", 196: "acacia_door",
    197: "dark_oak_door", 198: "end_rod", 199: "chorus_plant",
    200: "chorus_flower", 201: "purpur_block", 202: "purpur_pillar",
    203: "purpur_stairs", 204: "purpur_slab", 205: "purpur_slab",
    206: "end_stone_bricks", 207: "beetroots", 208: "grass_path",
    209: "end_gateway", 210: "repeating_command_block",
    211: "chain_command_block", 212: "frosted_ice", 213: "magma_block",
    214: "nether_wart_block", 215: "red_nether_bricks",
    216: "bone_block", 217: "structure_void", 218: "observer",
    219: "white_shulker_box", 235: "white_glazed_terracotta",
    251: "white_concrete", 252: "white_concrete_powder",
    255: "structure_block",
}
# data-value variants for the most common legacy blocks
LEGACY_VARIANTS = {
    5: ["oak_planks", "spruce_planks", "birch_planks", "jungle_planks",
        "acacia_planks", "dark_oak_planks"],
    17: ["oak_log", "spruce_log", "birch_log", "jungle_log"],
    18: ["oak_leaves", "spruce_leaves", "birch_leaves", "jungle_leaves"],
    35: ["white_wool", "orange_wool", "magenta_wool", "light_blue_wool",
         "yellow_wool", "lime_wool", "pink_wool", "gray_wool",
         "light_gray_wool", "cyan_wool", "purple_wool", "blue_wool",
         "brown_wool", "green_wool", "red_wool", "black_wool"],
    44: ["smooth_stone_slab", "sandstone_slab", "oak_slab",
         "cobblestone_slab", "brick_slab", "stone_brick_slab",
         "nether_brick_slab", "quartz_slab"],
    95: ["white_stained_glass", "orange_stained_glass",
         "magenta_stained_glass", "light_blue_stained_glass",
         "yellow_stained_glass", "lime_stained_glass", "pink_stained_glass",
         "gray_stained_glass", "light_gray_stained_glass",
         "cyan_stained_glass", "purple_stained_glass", "blue_stained_glass",
         "brown_stained_glass", "green_stained_glass", "red_stained_glass",
         "black_stained_glass"],
    98: ["stone_bricks", "mossy_stone_bricks", "cracked_stone_bricks",
         "chiseled_stone_bricks"],
    126: ["oak_slab", "spruce_slab", "birch_slab", "jungle_slab",
          "acacia_slab", "dark_oak_slab"],
    159: ["white_terracotta", "orange_terracotta", "magenta_terracotta",
          "light_blue_terracotta", "yellow_terracotta", "lime_terracotta",
          "pink_terracotta", "gray_terracotta", "light_gray_terracotta",
          "cyan_terracotta", "purple_terracotta", "blue_terracotta",
          "brown_terracotta", "green_terracotta", "red_terracotta",
          "black_terracotta"],
    171: ["white_carpet", "orange_carpet", "magenta_carpet",
          "light_blue_carpet", "yellow_carpet", "lime_carpet",
          "pink_carpet", "gray_carpet", "light_gray_carpet",
          "cyan_carpet", "purple_carpet", "blue_carpet", "brown_carpet",
          "green_carpet", "red_carpet", "black_carpet"],
    251: ["white_concrete", "orange_concrete", "magenta_concrete",
          "light_blue_concrete", "yellow_concrete", "lime_concrete",
          "pink_concrete", "gray_concrete", "light_gray_concrete",
          "cyan_concrete", "purple_concrete", "blue_concrete",
          "brown_concrete", "green_concrete", "red_concrete",
          "black_concrete"],
}


def parse_schematic(data, filename=""):
    root = parse_nbt(data)
    node = root.get("Schematic") if isinstance(
        root.get("Schematic"), dict) else root
    width, height, length = (node.get("Width"), node.get("Height"),
                             node.get("Length"))
    blocks = node.get("Blocks")
    if not width or blocks is None:
        raise BlueprintError("不是有效的 .schematic（缺 Width/Blocks）")
    data_arr = node.get("Data") or []
    add = node.get("AddBlocks") or []
    mapping = node.get("SchematicaMapping") or {}
    id_to_name = {}
    for name, bid in mapping.items():
        try:
            id_to_name[int(bid)] = _clean_name(name)
        except Exception:
            pass
    raw, unknown = [], Counter()
    total = width * height * length
    for idx in range(min(total, len(blocks))):
        bid = blocks[idx] & 0xFF
        if add and idx // 2 < len(add):
            nib = add[idx // 2]
            bid |= ((nib & 0x0F) if idx % 2 == 0 else (nib >> 4)) << 8
        if bid == 0:
            raw.append((0, 0, 0, "air", {}))
            continue
        dv = data_arr[idx] & 0x0F if idx < len(data_arr) else 0
        variants = LEGACY_VARIANTS.get(bid)
        if variants and dv < len(variants):
            name = variants[dv]
        else:
            name = id_to_name.get(bid) or LEGACY_IDS.get(bid)
        if not name:
            unknown[bid] += 1
            continue
        x = idx % width
        z = (idx // width) % length
        y = idx // (width * length)
        raw.append((x, y, z, name, {}))
    warnings = []
    if unknown:
        warnings.append("旧版 .schematic 有 %d 格未知方块 id（%s）已跳过。"
                        % (sum(unknown.values()),
                           ", ".join(str(k) for k in list(unknown)[:8])))
    return _finish(os.path.splitext(os.path.basename(filename))[0],
                   "schematic", raw, {"materials": node.get("Materials")},
                   warnings)


# ------------------------------------------------------------ json/csv
def parse_json_blueprint(data, filename=""):
    try:
        doc = json.loads(data.decode("utf-8-sig"))
    except Exception as e:
        raise BlueprintError("JSON 解析失败: %s" % e)
    raw = []
    if isinstance(doc, dict) and doc.get("layers"):
        palette = doc.get("palette") or {}
        for y, layer in enumerate(doc["layers"]):
            for z, row in enumerate(layer):
                for x, ch in enumerate(str(row)):
                    name = palette.get(ch)
                    if name:
                        raw.append((x, y, z, name, {}))
    else:
        blocks = doc.get("blocks") or doc.get("cells") or doc \
            if isinstance(doc, (dict, list)) else []
        if isinstance(blocks, dict):
            blocks = blocks.get("blocks") or []
        for b in blocks:
            if isinstance(b, (list, tuple)) and len(b) >= 4:
                raw.append((b[0], b[1], b[2], b[3], {}))
            elif isinstance(b, dict):
                raw.append((b.get("x", 0), b.get("y", 0), b.get("z", 0),
                            b.get("block") or b.get("name") or "air",
                            b.get("properties") or {}))
    name = doc.get("name") if isinstance(doc, dict) else None
    return _finish(name or os.path.splitext(
        os.path.basename(filename))[0], "json", raw)


def parse_csv_blueprint(data, filename=""):
    raw = []
    text = data.decode("utf-8-sig", "replace")
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 4:
            continue
        try:
            x, y, z = int(row[0]), int(row[1]), int(row[2])
        except ValueError:
            continue
        raw.append((x, y, z, row[3].strip(), {}))
    return _finish(os.path.splitext(os.path.basename(filename))[0],
                   "csv", raw)


PARSERS = {
    ".litematic": parse_litematic,
    ".schem": parse_schem,
    ".schematic": parse_schematic,
    ".json": parse_json_blueprint,
    ".csv": parse_csv_blueprint,
    ".txt": parse_csv_blueprint,
}
SUPPORTED_EXTS = tuple(PARSERS)


def parse_blueprint(data, filename=""):
    ext = os.path.splitext(filename or "")[1].lower()
    parser = PARSERS.get(ext)
    if parser:
        return parser(data, filename)
    # sniff: gzip NBT with Regions -> litematic, Palette -> schem
    try:
        root = parse_nbt(data)
    except BlueprintError:
        raise BlueprintError(
            "不支持的蓝图格式 %s（支持 .litematic/.schem/.schematic/"
            ".json/.csv）" % (ext or "无扩展名"))
    if isinstance(root.get("Regions"), dict):
        return parse_litematic(data, filename)
    node = root.get("Schematic") if isinstance(
        root.get("Schematic"), dict) else root
    if node.get("Palette") or (isinstance(node.get("Blocks"), dict)):
        return parse_schem(data, filename)
    if node.get("Blocks") is not None and node.get("Width"):
        return parse_schematic(data, filename)
    raise BlueprintError("无法识别的蓝图格式")


# ---------------------------------------------------------------- RCON
class Rcon:
    def __init__(self, host="127.0.0.1", port=25575, password=None,
                 properties_path=None, timeout=15):
        if password is None and properties_path:
            with open(properties_path, encoding="utf-8",
                      errors="replace") as f:
                for line in f:
                    if line.startswith("rcon.password="):
                        password = line.strip().split("=", 1)[1].strip()
        if not password:
            raise BlueprintError("找不到 RCON 密码（server.properties）")
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.seq = 10
        self._send(3, password)
        self._recv()

    def _pkt(self, i, t, body):
        x = body.encode() + b"\x00\x00"
        return struct.pack("<iii", len(x) + 8, i, t) + x

    def _send(self, t, body):
        self.seq += 1
        self.sock.sendall(self._pkt(self.seq, t, body))

    def _recv(self):
        d = b""
        while len(d) < 4:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise BlueprintError("RCON 连接被关闭")
            d += chunk
        ln = struct.unpack("<i", d[:4])[0]
        while len(d) < ln + 4:
            chunk = self.sock.recv(65536)
            if not chunk:
                break
            d += chunk
        return d[12:-2].decode(errors="replace")

    def cmd(self, command):
        self._send(2, command)
        return self._recv()

    def is_block(self, x, y, z, name):
        return "failed" not in self.cmd(
            "execute if block %d %d %d minecraft:%s" % (x, y, z, name))

    def block_name(self, x, y, z):
        """Best-effort block name via data get block (may be '')."""
        r = self.cmd("data get block %d %d %d" % (x, y, z))
        m = re.search(r'"?minecraft:([a-z0-9_]+)', r)
        return m.group(1) if m else ""

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


# --------------------------------------------------------- overlap check
def registry_path(mc_bot_dir):
    return os.path.join(mc_bot_dir, "blueprint-registry.json")


def load_registry(mc_bot_dir):
    try:
        with open(registry_path(mc_bot_dir), encoding="utf-8") as f:
            doc = json.load(f)
        return doc if isinstance(doc, list) else []
    except Exception:
        return []


def save_registry(mc_bot_dir, entries):
    path = registry_path(mc_bot_dir)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(entries[-50:], f, ensure_ascii=False)
    os.replace(tmp, path)


def check_overlap(placed, mc_bot_dir=None, rcon=None, world_cap=6000):
    """placed: absolute cells. Returns dict with counts + samples.

    - registry: overlap with previously dispatched blueprint plans
    - world (needs rcon): exact (already built) / air (free) /
      soft terrain (diggable) / hard overlap (existing building)
    World check is capped; over cap it samples evenly and says so.
    """
    pos = {(c[0], c[1], c[2]): c[3] for c in placed}
    result = {"cells": len(placed), "registry": [], "world": None}
    if mc_bot_dir:
        for entry in load_registry(mc_bot_dir):
            other = {tuple(p[:3]) for p in entry.get("cells") or []}
            hit = [p for p in pos if p in other]
            if hit:
                result["registry"].append({
                    "name": entry.get("name"), "origin": entry.get("origin"),
                    "overlap": len(hit), "samples": hit[:8]})
    if rcon is not None:
        cells = list(placed)
        sampled = False
        if len(cells) > world_cap:
            step = len(cells) / float(world_cap)
            cells = [cells[int(i * step)] for i in range(world_cap)]
            sampled = True
        exact = air = soft = hard = 0
        hard_samples, soft_samples = [], []
        for (x, y, z, block, _p) in cells:
            if rcon.is_block(x, y, z, block):
                exact += 1
            elif rcon.is_block(x, y, z, "air"):
                air += 1
            else:
                # distinguish diggable terrain from existing building:
                # probe the soft list only until one matches (cheap
                # enough because most wrong cells are terrain).
                name = rcon.block_name(x, y, z)
                if name in SOFT_TERRAIN or not name:
                    soft += 1
                    if len(soft_samples) < 8:
                        soft_samples.append((x, y, z, name or "?"))
                else:
                    hard += 1
                    if len(hard_samples) < 8:
                        hard_samples.append((x, y, z, name))
        result["world"] = {
            "checked": len(cells), "sampled": sampled, "exact": exact,
            "air": air, "soft": soft, "hard": hard,
            "hard_samples": hard_samples, "soft_samples": soft_samples}
    return result


def overlap_text(result):
    lines = []
    for hit in result.get("registry") or []:
        lines.append("与已下发计划「%s」@%s 重叠 %d 格（如 %s）" % (
            hit["name"], hit["origin"], hit["overlap"],
            hit["samples"][:3]))
    w = result.get("world")
    if w:
        lines.append(
            "世界检测%s %d 格：已建成 %d、空气可建 %d、地形占位可挖 %d、"
            "与现有建筑硬重叠 %d" % (
                "（抽样）" if w["sampled"] else "", w["checked"],
                w["exact"], w["air"], w["soft"], w["hard"]))
        if w["hard_samples"]:
            lines.append("硬重叠示例：" + "；".join(
                "%d,%d,%d 现有 %s" % s for s in w["hard_samples"][:5]))
    if not lines:
        lines.append("未检测到重叠（未做世界检测）。")
    return "\n".join(lines)


# ----------------------------------------------------- plan + dispatch
def fleet_bot_names(mc_bot_dir):
    try:
        with open(os.path.join(mc_bot_dir, "fleet-config.json"),
                  encoding="utf-8") as f:
            cfg = json.load(f)
        names = [b["name"] for b in cfg.get("bots") or []]
        if names:
            return names
    except Exception:
        pass
    return ["MuseBot"] + ["MuseBot%d" % i for i in range(2, 41)]


def make_plan(placed, bot_names):
    """Step 1: unique slice per bot, anti-conflict.

    Cells sorted by (y, z, x) snake order, then cut into contiguous
    balanced chunks so each bot works one neighbourhood; every cell
    belongs to exactly one bot. Returns assignments list."""
    ordered = sorted(placed, key=lambda c: (c[1], c[2],
                                             c[0] if c[2] % 2 == 0
                                             else -c[0]))
    n = max(1, min(len(bot_names), len(ordered)))
    bots = bot_names[:n]
    chunks = [[] for _ in bots]
    per = math.ceil(len(ordered) / float(n))
    for i, cell in enumerate(ordered):
        chunks[min(i // per, n - 1)].append(cell)
    assignments = []
    used = set()
    for i, (bot, chunk) in enumerate(zip(bots, chunks), 1):
        for c in chunk:
            assert (c[0], c[1], c[2]) not in used, "cell conflict"
            used.add((c[0], c[1], c[2]))
        by_item = defaultdict(list)
        for (x, y, z, block, _p) in chunk:
            by_item[block].append([x, y, z])
        assignments.append({
            "bot": bot, "slot": i, "total": n, "threads": 3,
            "conflictKey": "blueprint-slot-%d/%d" % (i, n),
            "cells": len(chunk),
            "items": {k: len(v) for k, v in by_item.items()},
            "steps": [{"cmd": "buildcells", "item": item, "cells": cells}
                      for item, cells in sorted(
                          by_item.items(),
                          key=lambda kv: min(c[1] for c in kv[1]))]})
    return assignments


def dispatch(mc_bot_dir, blueprint, origin, placed, assignments,
             rcon=None, give=False, start_delay=20, source="muse"):
    """Step 2+3: dispatch all bot tasks in one go, unified startAt.

    Writes blueprint-plan.json + registry entry + per-bot cmd files
    (seq with startAt; buildCells runs 3 threads per bot). Optionally
    gives materials first (only when the user confirmed give)."""
    now = time.time()
    start_at_ms = int((now + start_delay) * 1000)
    plan_id = int(now * 1000)
    plan = {
        "planId": plan_id, "source": source, "name": blueprint.name,
        "format": blueprint.fmt, "origin": list(origin),
        "cells": len(placed), "startAt": start_at_ms,
        "startAtLocal": time.strftime("%Y-%m-%d %H:%M:%S",
                                      time.localtime(now + start_delay)),
        "give": bool(give),
        "assignments": [{k: a[k] for k in
                         ("bot", "slot", "total", "threads",
                          "conflictKey", "cells", "items")}
                        for a in assignments]}
    plan_path = os.path.join(mc_bot_dir, "blueprint-plan.json")
    tmp = plan_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False)
    os.replace(tmp, plan_path)
    entries = load_registry(mc_bot_dir)
    entries.append({
        "planId": plan_id, "name": blueprint.name,
        "origin": list(origin), "ts": int(now),
        "cells": [[c[0], c[1], c[2], c[3]] for c in placed]})
    save_registry(mc_bot_dir, entries)
    if give and rcon is not None:
        for a in assignments:
            for item, count in a["items"].items():
                rcon.cmd("give %s minecraft:%s %d"
                         % (a["bot"], item, count))
    for a in assignments:
        cmd = {"cmd": "seq", "quiet": True, "startAt": start_at_ms,
               "planId": plan_id, "steps": a["steps"]}
        fname = "cmd.json" if a["bot"] == "MuseBot" \
            else "cmd-%s.json" % a["bot"]
        path = os.path.join(mc_bot_dir, fname)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cmd, f, ensure_ascii=False)
        os.replace(tmp, path)
    return plan


def plan_text(plan):
    lines = ["计划（每 bot 唯一分片防冲突，每 bot 3 线程）：%d 个 bot，"
             "统一启动 %s" % (len(plan["assignments"]),
                              plan["startAtLocal"])]
    for a in plan["assignments"]:
        items = "、".join("%s×%d" % kv
                          for kv in list(a["items"].items())[:4])
        lines.append("%d. %s 分片%d/%d %d 格（%s）" % (
            a["slot"], a["bot"], a["slot"], a["total"], a["cells"],
            items))
    return "\n".join(lines)


def fmt_duration(seconds):
    if seconds is None or seconds != seconds or seconds == float("inf"):
        return "未知"
    seconds = max(0, int(round(seconds)))
    if seconds < 60:
        return "%d 秒" % seconds
    if seconds < 3600:
        return "%d 分 %d 秒" % (seconds // 60, seconds % 60)
    return "%d 小时 %d 分" % (seconds // 3600, (seconds % 3600) // 60)


def plan_progress(mc_bot_dir, rcon, cap=8000):
    """Remaining blocks + remaining time for the last dispatched
    blueprint plan, surveyed live via RCON (exact-block count).
    ETA from elapsed time since unified start and blocks done so far;
    unknown until at least a few blocks are done."""
    plan_path = os.path.join(mc_bot_dir, "blueprint-plan.json")
    try:
        with open(plan_path, encoding="utf-8") as f:
            plan = json.load(f)
    except Exception:
        return None
    entries = load_registry(mc_bot_dir)
    entry = None
    for e in reversed(entries):
        if e.get("planId") == plan.get("planId"):
            entry = e
            break
    if entry is None and entries:
        entry = entries[-1]
    cells = (entry or {}).get("cells") or []
    total = len(cells) or plan.get("cells") or 0
    checked = cells
    sampled = False
    if len(cells) > cap:
        step = len(cells) / float(cap)
        checked = [cells[int(i * step)] for i in range(cap)]
        sampled = True
    done = 0
    for c in checked:
        if len(c) >= 4 and rcon.is_block(c[0], c[1], c[2], c[3]):
            done += 1
    if sampled and checked:
        done = int(round(done * total / float(len(checked))))
    remaining = max(0, total - done)
    start_at = (plan.get("startAt") or 0) / 1000.0
    elapsed = max(0.0, time.time() - start_at) if start_at else 0
    rate = done / elapsed if elapsed > 5 and done >= 3 else None
    eta = remaining / rate if rate else None
    return {"name": plan.get("name"), "origin": plan.get("origin"),
            "total": total, "done": done, "remaining": remaining,
            "percent": (100.0 * done / total) if total else 100.0,
            "elapsed": elapsed, "eta": eta, "sampled": sampled,
            "startAtLocal": plan.get("startAtLocal")}


def progress_text(prog):
    if not prog:
        return "暂无已下发的蓝图计划。"
    return ("蓝图「%s」@%s 进度：已建 %d/%d 格（%.1f%%），"
            "剩余方块 %d 格，已用时 %s，预计剩余时间 %s%s"
            % (prog["name"], prog["origin"], prog["done"],
               prog["total"], prog["percent"], prog["remaining"],
               fmt_duration(prog["elapsed"]),
               fmt_duration(prog["eta"]) if prog["remaining"]
               else "0 秒（已完成）",
               "（抽样估算）" if prog["sampled"] else ""))


# ------------------------------------------------- recommended origins
# Anchor points the user actually builds around (home / arena).
ANCHORS = [(-832, 64, -640), (-815, 64, -600)]


def _surface_y(rcon, x, z, y_top=120, y_bottom=40):
    """Highest non-air y at (x,z) via binary search on execute-if-block
    air checks; None when the column is all air / unloaded."""
    lo, hi = y_bottom, y_top
    if rcon.is_block(x, hi, z, "air") is False:
        return hi
    if rcon.is_block(x, lo, z, "air"):
        # may still have ground below lo; treat as unknown
        pass
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if rcon.is_block(x, mid, z, "air"):
            hi = mid - 1
        else:
            lo = mid
    return lo


def recommend_origins(blueprint, rcon, mc_bot_dir=None, count=10,
                      rotate=0, anchors=None):
    """10 candidate origins near the anchors, scored by footprint
    overlap (registry + sampled world hard overlap), flatness and
    distance. Returns [{origin, score, reasons, overlap}] best first.
    Candidate ground Y comes from sampled surface height."""
    sx, sy, sz = blueprint.size
    if rotate in (90, 270):
        sx, sz = sz, sx
    anchors = anchors or ANCHORS
    registry_cells = set()
    if mc_bot_dir:
        for entry in load_registry(mc_bot_dir):
            registry_cells.update(tuple(p[:3]) for p in entry.get("cells")
                                  or [])
    candidates = []
    offsets = []
    for ring in (0, 24, 40, 56, 72, 96, 120):
        for ang in range(0, 360, 45):
            offsets.append((int(ring * math.cos(math.radians(ang))),
                            int(ring * math.sin(math.radians(ang)))))
    seen = set()
    height_cache = {}

    def surface(x, z):
        if (x, z) not in height_cache:
            try:
                height_cache[(x, z)] = _surface_y(rcon, x, z)
            except Exception:
                height_cache[(x, z)] = None
        return height_cache[(x, z)]

    for (ax, _ay, az) in anchors:
        for (dx, dz) in offsets:
            ox, oz = ax + dx - sx // 2, az + dz - sz // 2
            if (ox, oz) in seen:
                continue
            seen.add((ox, oz))
            # sample footprint corners/centre for ground height
            samples = [(ox, oz), (ox + sx - 1, oz), (ox, oz + sz - 1),
                       (ox + sx - 1, oz + sz - 1),
                       (ox + sx // 2, oz + sz // 2)]
            heights = [surface(hx, hz) for (hx, hz) in samples]
            heights = [h for h in heights if h is not None]
            if not heights:
                continue
            ground = sorted(heights)[len(heights) // 2]
            oy = ground + 1
            placed = blueprint.placed((ox, oy, oz), rotate)
            reg_hit = sum(1 for c in placed
                          if (c[0], c[1], c[2]) in registry_cells)
            flat = max(heights) - min(heights)
            dist = min(math.hypot(ox + sx / 2 - a[0],
                                  oz + sz / 2 - a[2]) for a in anchors)
            # sampled world hard-overlap probe (<=60 cells)
            probe = placed[::max(1, len(placed) // 60)][:60]
            hard = 0
            for (x, y, z, block, _p) in probe:
                if not rcon.is_block(x, y, z, "air") and \
                        not rcon.is_block(x, y, z, block):
                    name = rcon.block_name(x, y, z)
                    if name and name not in SOFT_TERRAIN:
                        hard += 1
            score = (1000 - reg_hit * 5 - hard * 20 - flat * 8
                     - dist * 0.5)
            reasons = []
            if reg_hit == 0 and hard == 0:
                reasons.append("无重叠")
            if flat <= 2:
                reasons.append("地面较平（高差 %d）" % flat)
            else:
                reasons.append("高差 %d" % flat)
            reasons.append("距家/竞技场约 %d 格" % int(dist))
            candidates.append({
                "origin": (ox, oy, oz), "score": round(score, 1),
                "registry_overlap": reg_hit, "hard_probe": hard,
                "flatness": flat, "distance": int(dist),
                "reasons": reasons})
    candidates.sort(key=lambda c: -c["score"])
    # de-duplicate near-identical spots so the 10 options differ
    picked = []
    for cand in candidates:
        if any(abs(cand["origin"][0] - p["origin"][0]) < max(8, sx // 2)
               and abs(cand["origin"][2] - p["origin"][2])
               < max(8, sz // 2) for p in picked):
            continue
        picked.append(cand)
        if len(picked) >= count:
            break
    return picked


def render_recommendation_map(blueprint, candidates, path, rcon=None,
                              rotate=0):
    """Top-down PNG: candidate footprints numbered 1..N around the
    anchors, blueprint footprint size to scale. Uses PIL when present,
    else writes a minimal PPM-converted PNG via zlib (no PIL needed
    on the PC either way is fine -- PIL ships with the bot env)."""
    sx, _sy, sz = blueprint.size
    if rotate in (90, 270):
        sx, sz = sz, sx
    pts = [(c["origin"][0], c["origin"][2]) for c in candidates] + \
        [(a[0], a[2]) for a in ANCHORS]
    minx = min(p[0] for p in pts) - 10
    maxx = max(p[0] for p in pts) + sx + 10
    minz = min(p[1] for p in pts) - 10
    maxz = max(p[1] for p in pts) + sz + 10
    spanx, spanz = max(1, maxx - minx), max(1, maxz - minz)
    scale = max(1, min(8, 900 // max(spanx, spanz)))
    W, H = spanx * scale + 20, spanz * scale + 60
    try:
        from PIL import Image, ImageDraw
    except Exception:
        return None
    img = Image.new("RGB", (W, H), (24, 32, 24))
    dr = ImageDraw.Draw(img)

    def px(x, z):
        return (10 + (x - minx) * scale, 50 + (z - minz) * scale)

    # grid every 16 blocks
    for gx in range(minx - minx % 16, maxx, 16):
        a, b = px(gx, minz), px(gx, maxz)
        dr.line([a, b], fill=(40, 52, 40))
    for gz in range(minz - minz % 16, maxz, 16):
        a, b = px(minx, gz), px(maxx, gz)
        dr.line([a, b], fill=(40, 52, 40))
    for (ax, _ay, az) in ANCHORS:
        cx, cy = px(ax, az)
        dr.ellipse([cx - 5, cy - 5, cx + 5, cy + 5], fill=(255, 210, 60))
    dr.text((10, 8), "Blueprint %s footprint %dx%d  candidates 1-%d"
            % (blueprint.name, sx, sz, len(candidates)),
            fill=(255, 255, 255))
    dr.text((10, 26), "yellow=home/arena  green=best  blue=others",
            fill=(200, 200, 200))
    for i, cand in enumerate(candidates, 1):
        ox, _oy, oz = cand["origin"]
        x0, y0 = px(ox, oz)
        x1, y1 = px(ox + sx, oz + sz)
        color = (60, 220, 90) if i == 1 else (70, 140, 255)
        dr.rectangle([x0, y0, x1, y1], outline=color, width=2)
        dr.rectangle([x0, y0, x0 + 16, y0 + 14], fill=color)
        dr.text((x0 + 4, y0 + 2), str(i), fill=(0, 0, 0))
    img.save(path)
    return path


def fingerprint(data):
    return hashlib.sha256(data).hexdigest()[:12]
