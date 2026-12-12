#!/usr/bin/env python3
"""构建公众发布数据到 public/data（Vite 会把 public/ 原样拷进 dist/）。

用法：
  python3 scripts/build_data.py                 # 默认 current.json 指向原批次 open
  MAPS_RELEASE=closed python3 scripts/build_data.py   # current.json 指向封闭批次

两个批次的全部资源始终同时生成：open/ 为开展原批次，closed/ 为二楼封闭批次；
current.json 只是“当前生效指针”，值班端 / 测试代理可切换它来模拟发布。
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from release_lib import build_release_tree, dumps  # noqa: E402
from handover_lib import build_handover  # noqa: E402

DATA_DIR = ROOT / "public" / "data"
REPORTS_DIR = ROOT / "reports"

# 发布件中绝不允许出现的敏感标记（构建后自检）。
FORBIDDEN_TOKENS = [
    "馆内值班", "馆内交接点", "馆内交班门", "馆内测绘参考",
    "staff-passage", "staff-mark", "aa1b69", '"internal"',
    "馆内", "值班",
]


def main() -> int:
    materials = ROOT / "materials"
    tree = build_release_tree(materials)
    files = dict(tree["files"])
    pointers = tree["pointers"]

    # 换图交接数据（四份获准公众图按签发顺序的交接页），同样只含审定公开内容。
    handover = build_handover(materials)
    files.update(handover["files"])

    # 清理旧生成文件，避免残留。
    if DATA_DIR.exists():
        for old in DATA_DIR.rglob("*"):
            if old.is_file():
                old.unlink()
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    sizes: dict[str, int] = {}
    for rel, obj in files.items():
        path = DATA_DIR / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        text = dumps(obj)
        path.write_text(text, encoding="utf-8")
        sizes[rel] = len(text.encode("utf-8"))

    active = os.environ.get("MAPS_RELEASE", "open").strip().lower()
    if active not in pointers:
        print(f"[build_data] 未知 MAPS_RELEASE={active}，回退 open", file=sys.stderr)
        active = "open"
    current_text = dumps(pointers[active])
    (DATA_DIR / "current.json").write_text(current_text, encoding="utf-8")
    sizes["current.json"] = len(current_text.encode("utf-8"))

    # 构建审计（放在 reports/，不属于发布目录，可含交接台账）。
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    audit_path = REPORTS_DIR / "build-audit.json"
    audit_path.write_text(json.dumps(tree["audit"], ensure_ascii=False, indent=2),
                          encoding="utf-8")
    handover_audit_path = REPORTS_DIR / "handover-audit.json"
    handover_audit_path.write_text(json.dumps(handover["audit"], ensure_ascii=False, indent=2),
                                   encoding="utf-8")

    # 发布目录自检：任何敏感标记都不得出现在生成的数据文件里。
    leaked = []
    for rel, size in sizes.items():
        text = (DATA_DIR / rel).read_text(encoding="utf-8")
        for token in FORBIDDEN_TOKENS:
            if token in text:
                leaked.append((rel, token))
    if leaked:
        print("[build_data] 公开数据泄露检查失败：", leaked, file=sys.stderr)
        return 1

    print("[build_data] 生成 public/data 完成（current -> %s）" % active)
    for rel in sorted(sizes):
        print(f"  {sizes[rel]:6d} B  data/{rel}")
    open_session = sizes["current.json"] + sizes["open/floors/1.open.json"] + sizes["open/floors/2.open.json"]
    emergency = sizes["closed/notice.json"] + sizes["closed/floors/2.closed.json"]
    print(f"[build_data] 场景A 首屏数据合计 current+F1+F2 = {open_session} B "
          f"(上限 18 KiB = {18 * 1024} B)")
    print(f"[build_data] 二楼紧急新增 notice+2.closed = {emergency} B "
          f"(上限 12 KiB = {12 * 1024} B)")
    print(f"[build_data] 换图交接数据：{len(handover['files'])} 个文件，"
          f"合计 {handover['audit']['totalBytes']} B（全会话上限 34 KiB = {34 * 1024} B）")
    print(f"[build_data] 审计台账: {audit_path.relative_to(ROOT)}、"
          f"{handover_audit_path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
