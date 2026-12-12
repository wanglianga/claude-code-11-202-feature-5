#!/usr/bin/env bash
# 交班人员一键重建两个发布批次目录：
#   release-open/    开展原批次（current 指针 = open，含三层 open 图）
#   release-closed/ 二楼封闭批次（current 指针 = closed，含通告与 2.closed 改图）
# 两个目录都是完整可静态托管的站点（HTML+JS+CSS+data），可分别交给静态服务器/测试代理
# 在同一地址切换提供，复现题目中的批次到达时序。
set -euo pipefail
cd "$(dirname "$0")/.."

NPM_BIN="${NPM:-npm}"

echo "==> [1/4] 构建原批次 open（数据 current 指向 open）"
"$NPM_BIN" run build

echo "==> [2/4] 导出 release-open/"
rm -rf release-open
cp -r dist release-open

echo "==> [3/4] 构建封闭批次 closed（MAPS_RELEASE=closed，current 指向 closed）"
MAPS_RELEASE=closed "$NPM_BIN" run build

echo "==> [4/4] 导出 release-closed/，并把 dist 默认指针恢复为 open"
rm -rf release-closed
cp -r dist release-closed
"$NPM_BIN" run build

echo
echo "完成："
echo "  release-open/    $(du -sh release-open | cut -f1)  （原批次）"
echo "  release-closed/   $(du -sh release-closed | cut -f1)  （封闭批次）"
echo "本地预览任一目录：python3 -m http.server 8081 --directory release-open"
echo "验收三时序：npm run verify（自动启动带延迟/挂起控制的测试代理）"
