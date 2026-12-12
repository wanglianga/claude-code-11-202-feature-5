# 场馆公众疏散图 · 公布工具与公众看图页

用随题的 **React 19 + TypeScript + Vite 6** 实现的展览馆三层疏散图发布系统，对应题目场景：

- 展览馆开门前临时封闭二楼一段楼梯；值班员在**值班发布端**确认封闭并签发通告/批次；
- 入口公众屏不重启，观众在**公众看图页**点击「检查最新指引」即可取得当前通告（不刷新整页）；
- 通告到达后 250 ms 内撤去二楼旧路线/箭头/旧东口，改为通告中获准公开的**临时指引**并标注「图纸正在更新」；
- 新二楼改图（主线、出口、本图图例全部符合本批通告）资料到齐后 350 ms 内自动恢复完整图面，无需再次点击；
- 迟到的旧二楼资料（被代理暂缓的旧响应）按批次代次守卫丢弃，不能覆盖临时指引或已恢复的新图；
- 观众可任选两层并排查阅（默认一楼，可并看二/三楼；支持 `?floor=2&side=3` 深链）；
- 一层更正/换版不触发其他楼层大图重传：楼层资源按版本化稳定 URL 组织，会话内内存缓存 + 在途去重，换版只拉二楼新增件。
- 另配**二楼换图交接页**（`handover.html`）：随题 `materials/handover-editions.json` 提供四份独立批准、按 **开馆 → 封闭 → 移位 → 复展** 签发的二楼公众图。夜班可在同屏任选较早/较晚两份真实图面，配一份交接清单：分别列出要撤/要加的有向路段，以及停止公布、新增、恢复公布、更名的公开地点；点任一条目在该条目实际存在的一侧高亮真实位置，并明确另一侧的对应状态。

成品是**纯静态站点**（`dist/`），可直接发布到任意静态托管；另附仅用 Python 标准库的 `server.py`（静态托管 + 模拟发布 API + 鉴权交接台账）与 Docker/Compose 一键启动。

> 题目复现附件解包在任务环境 `/task-input/fixture.zip`；本工程已把其中 `materials/`（制图交接资料与四个 SVG 底图、两份批次约定）复制到仓库 `materials/`，交班人可仅凭随包源码重建两个发布批次。

---

## 1. 快速开始

### 1.1 本地开发（需要 Node 22 / npm 10；数据构建用 Python 3.10+ 标准库）

```bash
npm install            # 已配置 npmmirror 源也可直接用默认源
npm run dev            # http://127.0.0.1:5173/  公众看图页
                       # http://127.0.0.1:5173/publisher.html  值班发布端
                       # http://127.0.0.1:5173/handover.html   二楼换图交接页
```

### 1.2 构建静态发布件

```bash
npm run build          # 生成 public/data（默认 current=open）并 vite build 到 dist/
npm run preview        # 本地预览 dist（http://127.0.0.1:4173）
```

`npm run build` 会先执行 `python3 scripts/build_data.py`，从 `materials/` 生成**仅含审定公开内容**的 `dist/data/`（Vite 把 `public/` 拷入 `dist/`），随后构建三个 HTML 入口（公众看图页 / 值班发布端 / 换图交接页）。

### 1.3 一键启动（含值班发布 API，推荐验收/演示）

```bash
npm run server         # 等价于 python3 server.py，默认 http://127.0.0.1:8080
```

- 公众看图页：<http://127.0.0.1:8080/>
- 值班发布端：<http://127.0.0.1:8080/publisher.html>
- 二楼换图交接页：<http://127.0.0.1:8080/handover.html>

### 1.4 Docker / Compose（交付要求的一键启动）

```bash
docker compose up --build        # 构建并启动，宿主机 http://localhost:8080
# 或
docker build -t venue-evacuation . && docker run --rm -p 8080:8080 venue-evacuation-publication:1.0.0
```

镜像为两阶段构建：`node:22-bookworm-slim` 内装 `python3` 跑数据生成与 Vite 构建；运行阶段用 `python:3.12-slim` 运行 `server.py`（仅标准库）。Compose 带健康检查。容器内通过发布端「确认二楼封闭 · 签发封闭批次」会改写容器内 `dist/data/current.json`；重启容器回到构建默认的 open 批次。

---

## 2. 测试账号

值班发布端为**模拟站点**登录（无真实场馆账号/外部接口）：

| 账号 | 口令 | 说明 |
| --- | --- | --- |
| `duty` | `Duty@2026` | 值班员；`server.py`/Docker 模式走 `POST /api/login` 换取模拟令牌，`/api/publish` 与 `/api/handover` 需 `Authorization: Bearer venue-duty-sim-token-2026`；纯静态托管下为同口令的本地演示登录 |

公众看图页**无需登录**。

---

## 3. 两个发布批次与数据契约

### 3.1 目录（构建产物 `dist/data/`）

```
data/
  current.json                    # 当前生效指针（构建默认 open；发布端/代理可切换）
  open/
    pointer.json                  # 原批次指针 seq=1
    floors/1.open.json            # 一楼完整自包含图纸（路线/出口/公开地点/标记/本图图例/问路步骤）
    floors/2.open.json            # 二楼原批次
    floors/3.open.json            # 三楼
  closed/
    pointer.json                  # 封闭批次指针 seq=2（F1/F3 仍指向 open/ 同一文件，F2 替换为 closed）
    notice.json                   # 封闭通告（标题 + 普通/无阶临时指引原文，来自 release-closed.json）
    floors/2.closed.json          # 二楼修订完整图（detour 普通路线 + 改走东口@568,110 + backup 无阶路线）
```

指针示例（`current.json`）：

```json
{
  "schema": "venue-release/2", "seq": 2, "batch": "closed",
  "issuedAt": "2026-12-12T09:06:00+08:00",
  "notice": "closed/notice.json",
  "floors": {
    "1": { "rev": "open",  "map": "open/floors/1.open.json" },
    "2": { "rev": "closed","map": "closed/floors/2.closed.json" },
    "3": { "rev": "open",  "map": "open/floors/3.open.json" }
  }
}
```

图纸 JSON 为自包含契约（`schema: venue-map/1`）：`routes`（`walk` 普通通道 / `step-free` 无阶通道，均实画并在末端生成指向当批出口的箭头）、`exits`（出口坐标/名称/颜色/引用图例）、`rooms`（仅 `visible=true` 的公开地点元组 `[key,name,x,y]`，已剥离 `internal` 工作字段）、`marks`（104 个公开标记 `[x,y,legendKey]`）、`legend`（**本图内**图例定义：出口圆形图例 + 该层标记引用的共用线稿编号；两个楼层的同名编号各自只在本图命名空间解释）、`guide`（公布的路线步骤）。

### 3.2 发布治理（零泄露）

`scripts/release_lib.py` 按随题 SVG 的审定标记过滤：

- 仅采纳 `data-approval="public"` 的路线；封闭二楼 SVG 中被改判为 staff 的旧 `main` 路线、`staff-passage` 馆内路线一律剔除；
- `<use>` 出口/标记本身须为 public，且其 `href` 指向的图例定义也必须是 public —— 因此「公开 use 却引用 staff-mark」的 `馆内测绘参考` 标记与 `馆内交班门` 一并剔除；
- 交接单中 `visible=false` 的 8 个「馆内交接点」房间（含封闭批次中改判的 2-5）不进入公开件，所有房间的 `internal`（`馆内值班-*`）字段不落盘；
- 构建后 `scripts/build_data.py` 对 `public/data` 做敏感词自检；`verify/run-acceptance.cjs` 再对整个 `dist/`、全部数据响应体与最终 DOM 做词表扫描。

完整审定/驳回台账生成在仓库 `reports/build-audit.json`（**不在**发布目录）；运行 `server.py` 后，值班端登录还可经鉴权的 `GET /api/handover` 查看逐图纳入/驳回明细（该接口读仓库 `materials/`，匿名返回 401）。

### 3.3 运行时状态机（`src/app/releaseStore.ts`）

`检查最新指引` → 拉 `current.json`（`cache:no-store`）→ 若指针带 `notice`：先取通告，同一轮提交把通告楼层切到 `temporary`（旧 SVG 卸载），并立即并行加载该楼层新全图；新图经**版次/楼层/必填通道/全部图例引用**校验后原子切换为 `map(closed)`。每个楼层有请求代次令牌 + 指针 URL 双重守卫与同 URL 在途去重：被代理暂缓的旧 `2.open.json` 晚到后判为 `stale-token`/`pointer-superseded` 丢弃；面板卸载重挂不会重复发起被延迟的请求。所有数据经会话内 `planCache` 复用，已看楼层换版不重新下载。

### 3.4 换图交接页与四份签发批次（`handover.html`）

随题 `materials/handover-editions.json` 提供四份**独立批准**的二楼公众图，按签发顺序 **开馆(1) → 封闭(2) → 移位(3) → 复展(4)** 各成一批。`scripts/handover_lib.py` 在构建期把它们转成交接页数据（同样只含审定公开内容），写入 `dist/data/handover/`：

```
handover/
  manifest.json          # 四份批次（id/名称/签发顺序/图文件）、共用图例入口
  shared.json            # 公共标记与共用线稿（本图命名空间内的图例，一次性下发）
  ed/e1..e4.json         # 每份获批公众图的路线/出口/公开地点（真实几何）
  pairs/1-2.json … 3-4.json   # 每对较早→较晚的预置交接清单（6 对全备）
```

**交接清单的比较规则**（`handover_lib.py`，普通通道与无阶通道分别核对）：

- **有向路段按真实坐标与行走方向比较**：同一直线仅增减中间取点 → 合并为同一线段，保持原样、不记变更；局部重合 → 只保留同向重合段（不计变更）；方向相反 → 撤旧段、添新段；同向但延伸/收缩 → 仅差集部分撤/添。
- **公开地点按同层公开编号识别**，比较两端公开状态：两端都存在且名称相同 → 不计变化；同编号两端都存在但名称不同 → **更名**；只在较早批次 → **停止公布**；只在较晚批次 → 若在所选较早批次**之前**曾获准公布则为 **恢复公布**，否则 **新增**。

**页面行为**：任选较早/较晚两份（顺序会自动按签发顺序规范化），同屏画出**两份真实图面**并标出各自签发批次；下方交接清单分列「要撤/要加的有向路段」与「停止公布/新增/恢复公布/更名」的公开地点。点任一条目，在条目**实际存在的一侧**高亮真实位置（路段沿真实线段并带方向箭头，地点在真实坐标画环），并在两侧各给出明确状态（存在 / 不存在及原因）。任一侧图纸或对应清单尚未到齐时，页面显示「准备中」并**不显示任何清单或高亮**，绝不会把上一对的清单/高亮标成当前内容；资料到齐后自动切到当前对照。

`scripts/handover_lib.py` 同时把「新增第五批时需要重新交付的文件及字节估计」写进 `reports/handover-audit.json` 的 `fifthBatch` 字段（见 5.4）。

---

## 4. 重建两个发布批次（交班流程）

```bash
npm run build-batches
# 生成 release-open/   （完整站点，data/current.json 指向 open，原批次）
# 生成 release-closed/ （完整站点，data/current.json 指向 closed，封闭批次）
```

也可手动分别构建：

```bash
npm run build:open-dir      # = npm run build 后复制 dist -> release-open
npm run build:closed-dir   # = MAPS_RELEASE=closed npm run build 后复制 dist -> release-closed
```

按题目复现说明，可用两个目录 + 任意静态服务器/浏览器测试代理，在**同一地址**先提供 `release-open/`、再切换到 `release-closed/` 来复现发布；本工程的验收代理 `verify/test-proxy.cjs` 直接在同一 `dist` 上虚拟切换 `current.json` 并注入延迟/挂起，等价且更精确。

---

## 5. 验证方式与实测结果

### 5.1 自动化三时序验收（Chromium 1000×740）

```bash
npm run verify
```

脚本会自动启动 `verify/test-proxy.cjs`（127.0.0.1:8099，支持批次切换、按 URL 延迟、挂起/放行、字节与请求记录），用 Playwright Chromium 跑三个空白会话场景，产出：

- `verify/acceptance-results.json`（全部断言与原始计时/网络记录）
- `verify/report.md`（人读记录，含每场景等待资料、公共图例重复获取、出画时点）
- `verify/shots/*.png`（各关键帧截图）

> 本机已预装全局 Playwright 与 Chromium（`~/.cache/ms-playwright/chromium-1255`），脚本会优先用项目内 `playwright`，找不到时回退 `/opt/node-22/lib/node_modules/playwright`。在其他机器上可 `npm i -D playwright && npx playwright install chromium`。

另含发布端/API/问路单验收：

```bash
npm run verify:publisher   # 自启 server.py:8090，19 项断言（登录/鉴权边界/签发/公众页联动/观察窗/五份问路单）
```

### 5.2 本次实际执行结果（2026-12-12，容器内普通本地连接，连续多轮稳定）

**`npm run verify`：29/29 断言通过，三场景全部 ✅**（连续两轮）。关键实测：

| 核对项 | 上限 | 实测 | 结论 |
| --- | --- | --- | --- |
| S1 空白会话 一楼→并看二楼，实收 current+F1+F2 数据 | 18 KiB（18432 B） | **13655 B**（268+6689+6698） | ✅ 余量 4777 B |
| S2 二楼紧急新增 notice+2.closed 文件 | 12 KiB（12288 B） | **6930 B**（225+6705，按文件实际字节） | ✅ 余量 5358 B |
| 通告到达→临时指引出画（应用内 performance 计时） | 250 ms | **1.2 ms**（S2/S3 均 ~1–5 ms 量级） | ✅ |
| 最后新资料到达→新版全图可查阅 | 350 ms | **1.9 ms**（S2）/ **8.5 ms**（S3） | ✅ |
| 换版后一楼/三楼已看几何/图例重复下载 | 0 | `refetch13=[]`；`2.closed` 仅请求 1 次 | ✅ |
| S3 迟到旧 `2.open` 放行后覆盖新图 | 不得覆盖 | 仍为 `closed`，旧响应记 `stale-response-discarded` | ✅ |
| dist / 两批次目录 / 运行时数据 / 最终 DOM 敏感内容 | 0 | 词表扫描全部 clean | ✅ |
| 页面 JS 错误 | 0 | 三场景均无 | ✅ |

**`npm run verify:publisher`：19/19 通过**，含五份标准问路单（`2-1 普通`、`2-8 无阶`、`1-1 普通`、`2-36 无阶`、`3-71 无阶`）按 README 规则拼出的接入侧（y<120 展厅侧 / 120≤y<215 服务台侧 / y≥215 休息区侧）与对应楼层公布步骤全部正确；观察窗 0–6 裁切（窗 1=`70,45,290,140`）正确。

### 5.3 手动复现题目三时序

1. **时序 A**：`npm run server`（或 `npm run preview`），空白 Chromium 1000×740 打开 `http://127.0.0.1:8080/`，确认默认一楼完整图；在「并排楼层」选「2 层 · 二楼」，确认二楼原批次图（main/backup、东口@568,62）。DevTools Network 中 `current.json + 1.open.json + 2.open.json` 合计 13655 B。
2. **时序 B**：另开空白会话，先选并排「3 层」看完一楼+三楼，再改并看「2 层」；在发布端（另一标签 `/publisher.html`，`duty/Duty@2026`）点「确认二楼封闭 · 签发封闭批次」（server 模式即写指针），或用 `verify/test-proxy.cjs` 的 `/__ctrl/delay`（匹配 `closed/floors/2.closed.json`，2000 ms）+ `/__ctrl/switch {mode:'closed'}` 模拟通告先到、新图迟到 2 秒；回到公众页点「检查最新指引」：250 ms 内二楼变为临时指引+「图纸正在更新」，旧 main/箭头/旧东口消失；等待期间切换并看一楼/三楼，图面与缓存不变；约 2 秒后二楼自动出 `closed` 新图（detour→改走东口）。
3. **时序 C**：用代理 `/__ctrl/hold`（匹配 `open/floors/2.open.json`）挂起旧二楼，打开 `/?floor=2` 看到加载态；切 closed 后点检查，先收通告显临时指引、新图正常出画；再 `POST /__ctrl/release` 放行旧响应，确认二楼仍是 closed 新图（旧资料被丢弃）。

### 5.4 换图交接页手动复现

`npm run server` 后打开 <http://127.0.0.1:8080/handover.html>（无需登录）：

1. **首次对照**：默认「开馆（签发 #1）→ 封闭（签发 #2）」，同屏两份真实图面：左侧开馆 main/backup + 东口，右侧封闭 detour + 改走东口；清单显示撤 3 段、加 4 段、停止公布 `2-5 展厅 05`、更名 `2-7`。点「撤」的任一段：黄色高亮落在较早图真实线段上并带方向箭头，右侧明确标注「较晚批次不再绘制该有向路段」。
2. **撤旧添新**：点快速对照「封闭→移位」，清单出现普通通道与无阶通道各有撤、有加（无阶为反向 → 撤旧添新）。
3. **恢复公布**：点「封闭→复展」，清单出现「恢复公布 2-5 展厅 05」——只在复展图高亮、封闭图标注「未公布」。
4. **净变化 / 回看**：点「开馆→复展」，路段无撤无加（走向与取点一致），仅更名 2-7、停止公布 2-8；再点回「开馆→封闭」，结果与第一次一致（复用缓存，不重下载）。
5. **准备中**：用 `verify/handover-proxy.cjs` 对某侧图或清单注入延迟（`POST /__ctrl/delay {match:'handover/ed/e4.json', ms:1500}`），切到含该文件的批次：页面显示「准备中」且无任何清单/高亮；在资料到齐前快速再切别的批次，绝不把上一对的清单/高亮标成当前内容，资料到齐后自动显示当前对照。

更完整的逐帧记录见 [`docs/验收记录.md`](docs/验收记录.md) 与自动生成的 [`verify/report.md`](verify/report.md)、[`verify/handover-report.md`](verify/handover-report.md)（含截图）。

### 5.4 换图交接页验收（Chromium 1000×740，空缓存，1× 与 4× CPU 降速）

```bash
npm run verify:handover
```

脚本自启 `verify/handover-proxy.cjs`（127.0.0.1:8101，支持按 URL 子串延迟/放行并记录实际字节），用 Playwright Chromium 以**普通与四倍 CPU 降速两种速度**跑四个场景，产出 `verify/handover-results.json`、`verify/handover-report.md`、`verify/handover-shots/*.png`。

**本次实际执行结果（容器内，`36/36` 断言通过，4/4 场景）：**

| 核对项 | 上限 | 实测 | 结论 |
| --- | --- | --- | --- |
| dist 零泄露（馆内标注/内部图例/未批准字段） | 0 | 0 | ✅ |
| A 普通速度逐对核对（首次开馆→封闭、撤旧添新封闭→移位、跳查复展恢复、开馆→复展净变化、回看） | 全对 | 全对 | ✅ |
| A 全会话实收图纸/图例/交接数据（含重复响应） | 34 KiB（34816 B） | **17410 B** | ✅ |
| B 快速切批：准备中不残留上一对清单/高亮 | 无残留 | 无残留 | ✅ |
| B 全会话实收数据 | 34 KiB | **14139 B** | ✅ |
| C 1× 最后资料到齐→两份实图+清单可用 | 250 ms | **7.0 ms** | ✅ |
| C 1× 点击清单→定位 | 250 ms | **1.1 ms** | ✅ |
| C 4× CPU 降速 最后资料到齐→可用 | 250 ms | **23.3 ms** | ✅ |
| C 4× CPU 降速 点击清单→定位 | 250 ms | **6.5 ms** | ✅ |
| C 全会话实收数据（两速度） | 34 KiB | **13344 B** | ✅ |
| 两种速度实际看到的批次/清单/高亮逐一比对 | 完全一致 | 完全一致 | ✅ |

各速度实测中：A 场景里每对的实际批次（开馆/封闭/移位/复展）、清单条目与高亮侧完全符合规则；B 场景在一侧图纸或清单延迟到达时只显示「准备中」且不显示任何清单/高亮，切批期间不把上一对标成当前内容，资料到齐后自动切到当前对照；C 场景点击清单后高亮在正确一侧落定。

**新增第五批时的交付估计**（`reports/handover-audit.json` 的 `fifthBatch` 字段自动生成）：需新增 1 份批次图（约 2.4 KB）+ 与既有 4 批各一对的新清单（4 × 约 1.2 KB）+ 更新 manifest（约 +80 B），合计约 **6 个文件、约 7.3 KB**；公共标记与共用线稿（`shared.json`）不重发。若改用「等选定批次后在浏览器比对」的取法，则未来新增批次只需提供当时的图（1 份），不需要预先生成全部配对清单——两种取向都能用，完整画面、清单和公开边界采用相同验收。

---

## 6. 代码结构

```
index.html / publisher.html / handover.html   三个 Vite 入口（公众页 / 发布端 / 换图交接页）
src/
  viewer.tsx                     公众看图页（楼层选择、检查最新指引、布局）
  publisher.tsx                  值班发布端（登录、批次签发、生效表、交接台账、重建说明）
  handover.tsx                   换图交接页（任选较早/较晚批次、双真实图面、交接清单、准备中不残留）
  handoverTypes.ts               交接页数据契约
  styles.css                     三个入口共用样式
  types.ts                       数据契约与控制器接口（含 __HANDOVER__ 调试面）
  app/releaseStore.ts            发布指针/缓存/状态机/时限里程碑（useSyncExternalStore）
  app/handoverStore.ts           交接页双图/清单加载、准备中相位、去重与时限打点
  app/handoverDiff.ts            交接清单展开、条目高亮侧判定、分组
  app/views.ts                   640×300 坐标、观察窗 0-6、接入侧判定
  app/instrument.ts              事件环与 performance 计时
  components/MapFigure.tsx       SVG 实画（路线/箭头/出口/标记/地点，保留 data-* 验收钩子）
  components/HandoverFigure.tsx  交接页真实图面（路线/出口/标记/地点 + 路段/地点高亮）
  components/HandoverChecklist.tsx  交接清单（撤/加路段、停止/新增/恢复/更名地点）
  components/MapPanel.tsx        楼层面板（loading/temporary/map 三相位、观察窗、图例）
  components/TemporaryGuide.tsx  通告临时指引
  components/Wayfinder.tsx       问路指引 + 五份标准问路单
scripts/release_lib.py           审定过滤/数据组装/交接台账（构建与 server 共用）
scripts/handover_lib.py          四份签发批次交接数据、按方向/取点比较、地点状态、第五批估计
scripts/build_data.py            生成 public/data（含 handover/）+ 泄露自检 + 字节核算
scripts/build-batches.sh         重建 release-open / release-closed
server.py                        静态服务 + /api/login|state|publish|handover（标准库）
verify/test-proxy.cjs            发布时序/延迟/挂起/字节代理
verify/run-acceptance.cjs       三场景 Chromium 发布验收与报告
verify/run-publisher-flow.cjs   发布端/API/问路单验收
verify/handover-proxy.cjs       换图交接页延迟/放行/字节代理
verify/run-handover.cjs         交接页 Chromium 验收（普通 + 4× CPU、准备中、时限、字节、零泄露）
materials/                       随题交接原件（plans.json、handover-editions.json、release-*.json、4 个 SVG）
Dockerfile / docker-compose.yml / .dockerignore
```

## 7. 运行时与边界说明

- 仅使用题目指定的 React/TypeScript/Vite 栈与 Python 标准库构建脚本；不依赖外部地图/字体/接口，所有媒体与数据均为本地合成样本。
- 公众页与发布端均为静态构建；`server.py` 的发布 API 是「模拟站点」的一部分，用于让值班员动作在本机/容器内真实改写当前指针并供验收联动；静态托管（如对象存储 + CDN）下，发布动作由 `npm run build-batches` 产出的批次目录/部署流程完成，发布端会明确给出降级指引。
- 本任务交付的是带业务操作页面的前端/全栈工程，按约束不要求 OpenAPI/Swagger；`server.py` 的四个 JSON 接口已在上方与代码中说明。
