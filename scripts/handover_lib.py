"""换图交接数据构建：从制图交接原件生成“仅含审定公开内容”的交接页数据。

题目场景（二楼四份独立批准的公众图，按开馆、封闭、移位、复展签发）：

- 同一楼层、逐批次比较（较早 E 与较晚 L），分别核对普通通道 / 无阶通道的有向路段；
- 路段按真实图纸坐标与行走方向比较：
    * 同一直线只增减中间取点 —— 保持原样（不算变更）；
    * 局部重合 —— 保留同向重合段（不算变更）；
    * 方向相反 —— 撤旧、添新；
- 公开地点按同层公开编号识别，比较两端的公开状态：
    * 两端都公开且身份、名称相同 —— 不计变化；
    * 同一编号两端都存在但名称不同 —— 更名；
    * 只在较早批次出现 —— 停止公布；
    * 只在较晚批次出现 —— 若在所选较早批次之前曾获准公布则为“恢复公布”，否则“新增”；
- 产物只包含经审定可公开的路线/出口/地点/标记线稿，不写入任何馆内工作信息。

仅使用 Python 标准库。build_data.py 在构建期调用；交接页按需取用。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

SCHEMA_MANIFEST = "venue-handover/1"
SCHEMA_SHARED = "venue-handover-shared/1"
SCHEMA_EDITION = "venue-handover-edition/1"
SCHEMA_DIFF = "venue-handover-diff/1"

# 交接页产物中绝不允许出现的馆内工作 / 未审批标记。
LEAK_TOKENS = [
    "馆内", "值班", "馆内值班", "馆内交接点", "馆内交班门", "馆内测绘参考",
    "staff-passage", "staff-mark", "aa1b69", '"internal"', "data-approval",
]

ALLOWED_ROOM_FIELDS = {"key", "name", "x", "y"}
ALLOWED_PATH_FIELDS = {"id", "kind", "points"}
ALLOWED_EXIT_FIELDS = {"name", "x", "y", "color"}


# --------------------------------------------------------------------------- #
# 线段比较（普通 / 无阶分别进行）
# --------------------------------------------------------------------------- #
def _unit(dx: int, dy: int) -> tuple[int, int]:
    g = math.gcd(abs(dx), abs(dy)) or 1
    return dx // g, dy // g


def _runs(points: list[list[int]]) -> list[tuple[tuple[int, int], tuple[int, int]]]:
    """把折线合并为“极大同向共线直线段”。

    仅当相邻两条边既共线又同向时才合并，因此：
      - 同一直线上仅增减中间取点 → 合并后完全不产生差异；
      - 折返（反向）→ 不合并，保留为独立方向段，后续按方向相反处理。
    """
    runs: list[tuple[tuple[int, int], tuple[int, int]]] = []
    for i in range(len(points) - 1):
        a = (int(points[i][0]), int(points[i][1]))
        b = (int(points[i + 1][0]), int(points[i + 1][1]))
        if a == b:
            continue
        if runs:
            pa, pb = runs[-1]
            pdx, pdy = pb[0] - pa[0], pb[1] - pa[1]
            dx, dy = b[0] - a[0], b[1] - a[1]
            cross = pdx * dy - pdy * dx
            dot = pdx * dx + pdy * dy
            if cross == 0 and dot > 0:
                runs[-1] = (pa, b)
                continue
        runs.append((a, b))
    return runs


def _dir(run: tuple[tuple[int, int], tuple[int, int]]) -> tuple[int, int]:
    a, b = run
    return _unit(b[0] - a[0], b[1] - a[1])


def _proj(p: tuple[int, int], d: tuple[int, int], origin: tuple[int, int]) -> int:
    return (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1]


def _collinear(r1, r2) -> bool:
    a, b = r1
    c, d = r2
    abx, aby = b[0] - a[0], b[1] - a[1]
    return abx * (c[1] - a[1]) - aby * (c[0] - a[0]) == 0 and \
        abx * (d[1] - a[1]) - aby * (d[0] - a[0]) == 0


def _subtract(intervals, cut):
    cs, ce = cut
    out = []
    for s, e in intervals:
        if ce <= s or cs >= e:
            out.append((s, e))
            continue
        if s < cs:
            out.append((s, cs))
        if ce < e:
            out.append((ce, e))
    return out


def _seg_points(run, start_proj, end_proj):
    a, _b = run
    d = _dir(run)
    return [
        [a[0] + d[0] * start_proj, a[1] + d[1] * start_proj],
        [a[0] + d[0] * end_proj, a[1] + d[1] * end_proj],
    ]


def _kind_runs(edition: dict, kind: str) -> list:
    out = []
    for p in edition["paths"]:
        if p["kind"] == kind:
            out.extend(_runs(p["points"]))
    return out


def _diff_kind(old: dict, new: dict, kind: str) -> dict:
    old_runs = _kind_runs(old, kind)
    new_runs = _kind_runs(new, kind)
    old_left = {i: [(0, _proj(r[1], _dir(r), r[0]))] for i, r in enumerate(old_runs)}
    new_left = {i: [(0, _proj(r[1], _dir(r), r[0]))] for i, r in enumerate(new_runs)}
    shared = []

    for i, ro in enumerate(old_runs):
        do = _dir(ro)
        lo = _proj(ro[1], do, ro[0])
        for j, rn in enumerate(new_runs):
            if _dir(rn) != do or not _collinear(ro, rn):
                continue
            s = max(0, _proj(rn[0], do, ro[0]))
            e = min(lo, _proj(rn[1], do, ro[0]))
            if e <= s:
                continue
            shared.append(_seg_points(ro, s, e))
            old_left[i] = _subtract(old_left[i], (s, e))
            # 在新段自身坐标系里减去同一重合区间
            s2 = max(0, _proj(ro[0], do, rn[0]))
            e2 = min(_proj(rn[1], do, rn[0]), _proj(ro[1], do, rn[0]))
            if e2 > s2:
                new_left[j] = _subtract(new_left[j], (s2, e2))

    remove = []
    for i, r in enumerate(old_runs):
        for s, e in sorted(old_left[i]):
            if e > s:
                remove.append(_seg_points(r, s, e))
    add = []
    for j, r in enumerate(new_runs):
        for s, e in sorted(new_left[j]):
            if e > s:
                add.append(_seg_points(r, s, e))
    return {"remove": remove, "add": add, "shared": shared}


# --------------------------------------------------------------------------- #
# 地点比较
# --------------------------------------------------------------------------- #
def _room_map(edition: dict) -> dict[str, dict]:
    return {r["key"]: r for r in edition["rooms"]}


def _place_diff(earlier: dict, later: dict, editions: list[dict]) -> dict:
    em = _room_map(earlier)
    lm = _room_map(later)
    earlier_release = earlier["release"]
    stop, new, restore, rename = [], [], [], []

    for key in sorted(set(em) | set(lm), key=lambda k: int(str(k).split("-")[-1])):
        in_e, in_l = key in em, key in lm
        if in_e and in_l:
            if em[key]["name"] != lm[key]["name"]:
                rename.append({
                    "key": key, "old": em[key]["name"], "new": lm[key]["name"],
                    "x": lm[key]["x"], "y": lm[key]["y"],
                })
            # 名称相同 → 不计变化（身份、名称均相同）
        elif in_e and not in_l:
            stop.append({"key": key, "name": em[key]["name"], "x": em[key]["x"], "y": em[key]["y"]})
        else:  # in_l and not in_e
            existed_before = any(
                ed["release"] < earlier_release and key in _room_map(ed)
                for ed in editions
            )
            item = {"key": key, "name": lm[key]["name"], "x": lm[key]["x"], "y": lm[key]["y"]}
            (restore if existed_before else new).append(item)

    return {"stop": stop, "new": new, "restore": restore, "rename": rename}


# --------------------------------------------------------------------------- #
# 清理 / 校验
# --------------------------------------------------------------------------- #
def _clean_routes(edition: dict) -> list[dict]:
    routes = []
    for p in edition["paths"]:
        routes.append({
            "id": str(p["id"]),
            "kind": str(p["kind"]),
            "points": [[int(x), int(y)] for x, y in p["points"]],
        })
    return routes


def _clean_exits(edition: dict) -> list[list]:
    return [[str(e["name"]), int(e["x"]), int(e["y"]), str(e["color"])] for e in edition["exits"]]


def _clean_rooms(edition: dict) -> list[list]:
    rooms = []
    for r in edition["rooms"]:
        extra = set(r) - ALLOWED_ROOM_FIELDS
        if extra:
            raise ValueError(f"地点 {r.get('key')} 含非公开字段：{sorted(extra)}")
        name = str(r["name"])
        for token in ("馆内", "值班", "交接"):
            if token in name:
                raise ValueError(f"地点 {r.get('key')} 名称含馆内工作信息：{name}")
        rooms.append([str(r["key"]), name, int(r["x"]), int(r["y"])])
    return rooms


def _load_source(materials: Path) -> dict:
    src = json.loads((materials / "handover-editions.json").read_text(encoding="utf-8"))
    maps = list(src["maps"])
    maps.sort(key=lambda m: int(m["release"]))
    return src


def _edition_id(release: int) -> str:
    return f"e{int(release)}"


# --------------------------------------------------------------------------- #
# 对外：构建全部交接数据文件
# --------------------------------------------------------------------------- #
def build_handover(materials: Path) -> dict:
    """返回 {"files": {相对路径: 对象}, "sizes": {相对路径: 字节}, "audit": {...}}。"""
    src = _load_source(materials)
    editions_src = src["maps"]
    floor = int(src.get("floor", 2))

    # 共用图例命名空间：各图同名编号只在本图解释，交接页把公共线稿一次性下发。
    marks0 = editions_src[0]["marks"]
    shapes0 = editions_src[0]["shapes"]
    # 所有版次共用同一套公共标记 / 线稿；若某版不同则各取本版（本题数据一致）。
    for ed in editions_src:
        if ed["marks"] != marks0 or ed["shapes"] != shapes0:
            raise ValueError("各批次的公共标记/线稿不一致，需按批次分别下发")

    marks = [[int(x), int(y), str(k)] for x, y, k in marks0]
    shapes = {str(k): [[int(x), int(y)] for x, y in pts] for k, pts in shapes0.items()}
    referenced = sorted({m[2] for m in marks}, key=lambda s: int(s))
    missing = [k for k in referenced if k not in shapes]
    if missing:
        raise ValueError(f"公开标记引用了未定义的公共线稿：{missing}")

    shared = {
        "schema": SCHEMA_SHARED,
        "floor": floor,
        "source": "materials/handover-editions.json",
        "marks": marks,
        "shapes": {k: shapes[k] for k in referenced},
    }

    files: dict[str, object] = {}
    files["handover/shared.json"] = shared

    edition_objs: dict[int, dict] = {}
    manifest_editions = []
    for ed in editions_src:
        release = int(ed["release"])
        eid = _edition_id(release)
        edition = {
            "schema": SCHEMA_EDITION,
            "id": eid,
            "floor": floor,
            "batch": str(ed["revision"]),
            "issue": release,
            "routes": _clean_routes(ed),
            "exits": _clean_exits(ed),
            "rooms": _clean_rooms(ed),
        }
        files[f"handover/ed/{eid}.json"] = edition
        edition_objs[release] = {"release": release, "revision": str(ed["revision"]),
                                 "paths": ed["paths"], "rooms": ed["rooms"],
                                 "exits": ed["exits"]}
        manifest_editions.append({
            "id": eid,
            "batch": str(ed["revision"]),
            "issue": release,
            "map": f"handover/ed/{eid}.json",
        })

    releases = sorted(edition_objs)
    manifest = {
        "schema": SCHEMA_MANIFEST,
        "floor": floor,
        "shared": "handover/shared.json",
        "editions": manifest_editions,
        "order": [ed["batch"] for ed in manifest_editions],
    }
    files["handover/manifest.json"] = manifest

    # 所有有序对（较早 release < 较晚 release）的预置交接清单。
    diffs = []
    for i, a in enumerate(releases):
        for b in releases[i + 1:]:
            earlier = edition_objs[a]
            later = edition_objs[b]
            seg = {kind: _diff_kind(earlier, later, kind) for kind in ("walk", "step-free")}
            places = _place_diff(earlier, later, [edition_objs[r] for r in releases])
            diff = {
                "schema": SCHEMA_DIFF,
                "floor": floor,
                "earlier": _edition_id(a),
                "later": _edition_id(b),
                "earlierBatch": earlier["revision"],
                "laterBatch": later["revision"],
                "segments": {
                    "remove": seg["walk"]["remove"] + seg["step-free"]["remove"],
                    "add": seg["walk"]["add"] + seg["step-free"]["add"],
                    "shared": seg["walk"]["shared"] + seg["step-free"]["shared"],
                },
                "places": places,
            }
            # 记录每段的通道类别（walk / step-free 分别核对，合并后仍带 kind）。
            for bucket in ("remove", "add", "shared"):
                annotated = []
                for kind in ("walk", "step-free"):
                    for pts in seg[kind][bucket]:
                        annotated.append({"kind": kind, "points": pts})
                diff["segments"][bucket] = annotated
            rel = f"handover/pairs/{a}-{b}.json"
            files[rel] = diff
            diffs.append({
                "pair": f"{a}-{b}",
                "earlier": earlier["revision"], "later": later["revision"],
                "remove": len(diff["segments"]["remove"]),
                "add": len(diff["segments"]["add"]),
                "shared": len(diff["segments"]["shared"]),
                "places": {k: len(v) for k, v in places.items()},
            })

    sizes = {rel: len(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
             for rel, obj in files.items()}

    # 新增第五批时需要重新交付的文件与字节估计（按现有批次的同类文件规模推算）：
    #   1 份新批次图（edition） + 与既有 N 批各一对的新清单（pair） + 更新后的 manifest。
    edition_sizes = [sizes[r] for r in sizes if r.startswith("handover/ed/")]
    pair_sizes = [sizes[r] for r in sizes if r.startswith("handover/pairs/")]
    n_existing = len(manifest_editions)
    fifth = {
        "newEditionFiles": 1,
        "newEditionBytes": max(edition_sizes) if edition_sizes else 0,
        "newPairFiles": n_existing,
        "newPairBytesEach": max(pair_sizes) if pair_sizes else 0,
        "newPairBytes": n_existing * (max(pair_sizes) if pair_sizes else 0),
        "manifestRewriteBytes": sizes.get("handover/manifest.json", 0),
        "manifestGrowthBytes": 80,
        "totalFiles": 1 + n_existing + 1,
        "totalBytes": (max(edition_sizes) if edition_sizes else 0)
        + n_existing * (max(pair_sizes) if pair_sizes else 0) + 80,
    }

    # 零泄露自检。
    leaks = []
    for rel, obj in files.items():
        text = json.dumps(obj, ensure_ascii=False)
        for token in LEAK_TOKENS:
            if token in text:
                leaks.append((rel, token))
    if leaks:
        raise ValueError(f"交接数据泄露检查失败：{leaks}")

    audit = {
        "source": "materials/handover-editions.json",
        "floor": floor,
        "editions": manifest_editions,
        "pairs": diffs,
        "bytes": sizes,
        "totalBytes": sum(sizes.values()),
        "fifthBatch": fifth,
        "leaks": leaks,
    }
    return {"files": files, "sizes": sizes, "audit": audit}


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
