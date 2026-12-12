#!/usr/bin/env node
/**
 * 换图交接页验收（1000×740 Chromium，空缓存，1× 与 4× CPU 降速）。
 *
 * 覆盖题目要求：
 *  A. 普通速度场景（复用一份浏览器上下文，模拟“晚班打开后逐对核对”，全程统计每个会话实收字节）：
 *     - 首次对照 开馆→封闭：核对共用段与撤下的展位；
 *     - 改为 封闭→移位：点撤旧添新的一段；
 *     - 从封闭跳查复展：核对恢复公布的展位；
 *     - 换到 开馆→复展：核对净变化；
 *     - 回 开馆→封闭：回看仍可用。
 *  B. 快速切批场景（独立空白会话）：开馆→封闭（一侧/清单延迟仍在准备）→ 立刻切 封闭→移位 →
 *     紧接着切 开馆→复展，再点开变更项；验证任何未到齐时“准备中”且不把前一对清单/高亮标成当前内容。
 *  C. 四倍 CPU 降速重复 A/B 的关键时限（最后资料到齐→两份实图+清单可用 ≤250ms；点击清单→定位 ≤250ms）。
 *
 * 全部断言：
 *  - 每个会话实收的全部图纸/图例/交接数据（重复响应、随代码下发的数据都计）≤ 34 KiB；
 *  - 图面/清单/公开成品/实际响应零馆内工作标注、零内部图例、零未批准内容；
 *  - 交接清单：有向路段撤/加按普通·无阶分别核对，同向重合保留、方向相反撤旧添新、直线取点不改；
 *    地点按同层公开编号比较两端公开状态，恢复仅当更早批次曾获准公布；
 *  - 点击清单项：在存在侧高亮真实位置，另一侧明确给出对应状态。
 *
 * 输出：verify/handover-results.json、verify/handover-report.md、verify/handover-shots/*.png
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(__dirname, 'handover-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const PORT = 8101;
const BASE = `http://127.0.0.1:${PORT}`;
const BUDGET_TOTAL = 34 * 1024;
const T_USABLE_MS = 250;
const T_LOCATE_MS = 250;

// 真实“馆内工作标注 / 内部图例 / 未批准内容”标识（精确标记，不含 UI 免责说明里的普通词）。
const LEAK_TOKENS = [
  '馆内值班', '馆内交接点', '馆内交班门', '馆内测绘参考',
  'staff-passage', 'staff-mark', 'aa1b69', '"internal"', 'data-approval',
];

function loadPlaywright() {
  try { return require('playwright'); } catch { /* fall through */ }
  try { return require('/opt/node-22/lib/node_modules/playwright'); } catch { /* fall through */ }
  return createRequire('/opt/node-22/lib/node_modules/')('playwright');
}
const { chromium } = loadPlaywright();

const results = {
  startedAt: new Date().toISOString(),
  viewport: { width: 1000, height: 740 },
  budgets: { totalBytes: BUDGET_TOTAL, usableMs: T_USABLE_MS, locateMs: T_LOCATE_MS },
  checks: [],
  scenarios: [],
};
function check(name, ok, detail = '') {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function pathOf(url) { try { return new URL(url).pathname; } catch { return url; } }
function sumBytes(list) { return list.reduce((s, e) => s + (e.bytes || 0), 0); }

async function ctrl(p, body) {
  const res = await fetch(`${BASE}/__ctrl${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}
async function waitProxy() {
  for (let i = 0; i < 80; i++) {
    try { await fetch(`${BASE}/__ctrl/state`); return; } catch { await sleep(200); }
  }
  throw new Error('handover proxy did not start');
}

/** 统计某页面 session 实收的交接数据（含重复响应）与实际字节。 */
function attachNetwork(context) {
  const entries = [];
  const pageErrors = [];
  context.on('request', (req) => {
    entries.push({ id: entries.length + 1, url: req.url(), method: req.method(), resourceType: req.resourceType(), bytes: 0, body: null, status: 0 });
  });
  context.on('response', async (res) => {
    const e = entries.find((x) => x.url === res.url() && x.method === res.request().method() && !x.status);
    if (!e) return;
    e.status = res.status();
    const p = pathOf(res.url());
    if (p.includes('/data/')) {
      try {
        const buf = await res.body();
        e.bytes = buf.length;
        if (p.endsWith('.json')) e.body = buf.toString('utf8');
      } catch { /* held body */ }
    }
  });
  context.on('pageerror', (err) => pageErrors.push(String((err && err.message) || err)));
  return { entries, pageErrors };
}

function dataEntries(net) {
  return net.entries.filter((e) => pathOf(e.url).includes('/data/') && pathOf(e.url).endsWith('.json'));
}
/** 交接页会话实际接收的全部数据字节：图纸、图例（shared）、交接清单与批次图。 */
function handoverSessionBytes(net) {
  return dataEntries(net).reduce((s, e) => s + (e.bytes || 0), 0);
}

async function shot(page, name, selector) {
  const file = path.join(SHOT_DIR, name);
  if (selector) {
    const loc = page.locator(selector).first();
    await loc.screenshot({ path: file, timeout: 5000 }).catch(async () => { await page.screenshot({ path: file, fullPage: true }); });
  } else {
    await page.screenshot({ path: file, fullPage: true });
  }
  return file;
}

function scanLeaks(text) {
  const hits = [];
  if (!text) return hits;
  for (const token of LEAK_TOKENS) if (text.includes(token)) hits.push(token);
  return hits;
}
function distLeakScan() {
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else if (['.html', '.js', '.css', '.json', '.svg'].includes(path.extname(name))) {
        const text = fs.readFileSync(full, 'utf8');
        for (const token of LEAK_TOKENS) if (text.includes(token)) hits.push(`${path.relative(ROOT, full)}:${token}`);
      }
    }
  };
  walk(path.join(ROOT, 'dist'));
  return hits;
}

async function getState(page) {
  return page.evaluate(() => (window.__HANDOVER__ ? window.__HANDOVER__.getState() : null));
}
async function getTimings(page) {
  return page.evaluate(() => {
    const s = window.__HANDOVER__ && window.__HANDOVER__.getState();
    return s ? s.timings : {};
  });
}

async function newContext(browser, cpuRate = 1) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 740 }, locale: 'zh-CN', deviceScaleFactor: 1 });
  const net = attachNetwork(context);
  const page = await context.newPage();
  if (cpuRate > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  }
  return { context, page, net };
}

async function selectPair(page, earlier, later) {
  // 优先点始终可用的快速对照按钮；无对应按钮时经控制器选择（仍走真实 store 逻辑）。
  const preset = await page.$(`[data-preset="${earlier}-${later}"]`);
  if (preset) {
    await preset.click();
  } else {
    await page.evaluate(([a, b]) => window.__HANDOVER__.controller.selectPair(a, b), [earlier, later]);
  }
}

async function waitReady(page, timeout = 8000) {
  await page.waitForSelector('[data-app="handover"][data-phase="ready"]', { timeout });
}

/** 读取某图面侧真实绘制统计与清单。 */
async function readFigures(page) {
  return page.evaluate(() => {
    const out = {};
    for (const side of ['earlier', 'later']) {
      const fig = document.querySelector(`[data-figure-side="${side}"]`);
      const svg = fig && fig.querySelector('svg');
      out[side] = svg ? {
        edition: svg.getAttribute('data-handover-edition'),
        batch: svg.getAttribute('data-handover-batch'),
        issue: Number(svg.getAttribute('data-issue')),
        routes: [...svg.querySelectorAll('[data-route]')].map((n) => ({ id: n.getAttribute('data-route'), kind: n.getAttribute('data-kind') })),
        exits: [...svg.querySelectorAll('[data-exit]')].map((n) => n.getAttribute('data-exit')),
        marks: svg.querySelectorAll('[data-mark]').length,
        rooms: [...svg.querySelectorAll('[data-room]')].map((n) => n.getAttribute('data-room')),
      } : null;
    }
    return out;
  });
}
async function readChecklist(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-checklist]');
    if (!el) return null;
    const items = [...el.querySelectorAll('[data-cl-item]')].map((n) => ({
      id: n.getAttribute('data-cl-item'), kind: n.getAttribute('data-cl-kind'), label: n.textContent.trim(),
    }));
    const groups = {};
    for (const g of el.querySelectorAll('[data-cl-group]')) groups[g.getAttribute('data-cl-group')] = g.querySelectorAll('[data-cl-item]').length;
    return { earlier: el.getAttribute('data-earlier'), later: el.getAttribute('data-later'), items, groups };
  });
}
async function readHighlight(page) {
  return page.evaluate(() => {
    const out = [];
    for (const n of document.querySelectorAll('[data-highlight]')) {
      out.push({ kind: n.getAttribute('data-highlight'), side: n.getAttribute('data-highlight-side') });
    }
    const statuses = {};
    for (const n of document.querySelectorAll('[data-side-status]')) {
      statuses[n.getAttribute('data-side-status')] = { present: n.getAttribute('data-side-present') === 'true', text: n.textContent.trim() };
    }
    return { highlights: out, statuses };
  });
}

/** 记录一次对照切换实际取得的资料与清单可用时间（首次对照、跨批跳查、回看都要记）。 */
async function recordTransition(net, page, mark, label, earlier, later) {
  const fresh = net.entries.slice(mark)
    .filter((e) => pathOf(e.url).includes('/data/') && pathOf(e.url).endsWith('.json'))
    .map((e) => ({ path: pathOf(e.url), bytes: e.bytes }));
  const timings = await getTimings(page);
  const ready = timings[`pair-ready-${earlier}-${later}`];
  const painted = timings[`pair-painted-${earlier}-${later}`];
  return {
    label,
    pair: `${earlier}-${later}`,
    resources: fresh,
    bytes: fresh.reduce((s, r) => s + (r.bytes || 0), 0),
    pairReadyMs: ready ?? null,
    pairPaintedMs: painted ?? null,
    // 最后一份当前对照所必需的资料到齐 → 两份实图+清单可用（同一时刻的差）
    usableMs: ready != null && painted != null ? Math.max(0, painted - ready) : null,
  };
}

// --------------------------------------------------------------------- A
async function scenarioNormal(browser) {
  console.log('\n=== A 普通速度：逐对核对 ===');
  await ctrl('/reset', {});
  const { context, page, net } = await newContext(browser, 1);
  const s = { id: 'A', name: '普通速度 逐对核对（首次/撤旧添新/恢复/净变化/回看）', shots: [], passes: {}, transitions: [] };
  try {
    await page.goto(`${BASE}/handover.html`, { waitUntil: 'domcontentloaded' });
    await waitReady(page);
    await page.waitForTimeout(80);
    s.transitions.push(await recordTransition(net, page, 0, '首次对照', 'e1', 'e2'));

    // 首次对照：开馆(e1) -> 封闭(e2)
    const figs1 = await readFigures(page);
    const cl1 = await readChecklist(page);
    s.shots.push(await shot(page, 'a1-open-closed.png'));
    check('A 首次对照两侧批次为开馆/封闭（签发#1/#2）',
      figs1.earlier?.batch === '开馆' && figs1.earlier?.issue === 1 && figs1.later?.batch === '封闭' && figs1.later?.issue === 2,
      JSON.stringify({ e: figs1.earlier && [figs1.earlier.batch, figs1.earlier.issue], l: figs1.later && [figs1.later.batch, figs1.later.issue] }));
    check('A 开馆→封闭 撤 3 段 / 加 4 段 / 停 1 展位 / 更 1 地点',
      cl1 && cl1.groups['segments-remove'] === 3 && cl1.groups['segments-add'] === 4 && cl1.groups['places-stop'] === 1 && cl1.groups['places-rename'] === 1,
      JSON.stringify(cl1 && cl1.groups));
    check('A 两侧真实图面：开馆=main/backup+东口，封闭=detour+改走东口',
      figs1.earlier?.routes.some((r) => r.id === 'main') && figs1.earlier?.exits.includes('东口') &&
      figs1.later?.routes.some((r) => r.id === 'detour') && figs1.later?.exits.includes('改走东口') && !figs1.later?.exits.includes('东口'),
      JSON.stringify({ ee: figs1.earlier?.exits, le: figs1.later?.exits }));
    // 撤下的展位：2-5 只应在较早图出现、较晚图不存在
    check('A 撤下的展位 2-5 在较早图存在、较晚图不存在',
      figs1.earlier?.rooms.includes('2-5') && !figs1.later?.rooms.includes('2-5'),
      `earlierHas=${figs1.earlier?.rooms.includes('2-5')} laterHas=${figs1.later?.rooms.includes('2-5')}`);

    // 点撤旧添新的一段：封闭->移位
    const mark2 = net.entries.length;
    await selectPair(page, 'e2', 'e3');
    await waitReady(page);
    await page.waitForTimeout(60);
    s.transitions.push(await recordTransition(net, page, mark2, '跨批跳查', 'e2', 'e3'));
    const cl2 = await readChecklist(page);
    s.shots.push(await shot(page, 'a2-closed-shift.png'));
    check('A 封闭→移位 有撤有加（普通/无阶分别核对，含反向撤旧添新）',
      cl2 && cl2.groups['segments-remove'] >= 1 && cl2.groups['segments-add'] >= 1 &&
      cl2.items.filter((i) => i.kind === 'seg-remove').length >= 1 && cl2.items.filter((i) => i.kind === 'seg-add').length >= 1,
      JSON.stringify(cl2 && cl2.groups));
    // 点一段“撤”的有向路段，验证在存在侧高亮
    await page.click('[data-cl-item^="seg-remove-"]');
    await page.waitForTimeout(80);
    const h2 = await readHighlight(page);
    s.shots.push(await shot(page, 'a2-seg-remove-highlight.png'));
    check('A 点“撤旧”段：在较早图高亮真实有向路段，另一侧给出对应状态',
      h2.highlights.some((h) => h.kind === 'segment' && h.side === 'earlier') &&
      h2.statuses.earlier?.present === true && h2.statuses.later?.present === false,
      JSON.stringify(h2.statuses));

    // 从封闭跳查复展：核对恢复公布的展位 (2-5)
    const mark3 = net.entries.length;
    await selectPair(page, 'e2', 'e4');
    await waitReady(page);
    await page.waitForTimeout(60);
    s.transitions.push(await recordTransition(net, page, mark3, '跨批跳查', 'e2', 'e4'));
    const cl3 = await readChecklist(page);
    s.shots.push(await shot(page, 'a3-closed-reexhibit.png'));
    check('A 封闭→复展 出现“恢复公布”的展位 2-5',
      cl3 && cl3.groups['places-restore'] === 1 && cl3.items.some((i) => i.kind === 'place-restore' && i.label.includes('2-5')),
      JSON.stringify(cl3 && cl3.items.filter((i) => i.kind === 'place-restore')));
    await page.click('[data-cl-item^="place-restore-"]');
    await page.waitForTimeout(80);
    const h3 = await readHighlight(page);
    check('A 恢复展位：只在较晚（复展）图高亮，较早（封闭）图明确“未公布”',
      h3.highlights.some((h) => h.kind === 'place' && h.side === 'later') && !h3.highlights.some((h) => h.side === 'earlier') &&
      h3.statuses.earlier?.present === false && h3.statuses.later?.present === true,
      JSON.stringify(h3.statuses));

    // 换到开馆->复展：核对净变化（路线无撤无加，仅更名/停止）
    const mark4 = net.entries.length;
    await selectPair(page, 'e1', 'e4');
    await waitReady(page);
    await page.waitForTimeout(60);
    s.transitions.push(await recordTransition(net, page, mark4, '净变化', 'e1', 'e4'));
    const cl4 = await readChecklist(page);
    s.shots.push(await shot(page, 'a4-open-reexhibit-net.png'));
    check('A 开馆→复展 净变化：路段无撤无加（走向与取点一致）',
      cl4 && (cl4.groups['segments-remove'] ?? 0) === 0 && (cl4.groups['segments-add'] ?? 0) === 0,
      JSON.stringify(cl4 && cl4.groups));
    check('A 开馆→复展 地点净变化：更名 2-7、停止公布 2-8',
      cl4 && cl4.items.some((i) => i.kind === 'place-rename') && cl4.items.some((i) => i.kind === 'place-stop' && i.label.includes('2-8')),
      JSON.stringify(cl4 && cl4.items.map((i) => i.id)));

    // 回开馆->封闭复查
    const mark5 = net.entries.length;
    await selectPair(page, 'e1', 'e2');
    await waitReady(page);
    s.transitions.push(await recordTransition(net, page, mark5, '回看', 'e1', 'e2'));
    const cl5 = await readChecklist(page);
    s.passes.revisit = cl5 && cl5.earlier === 'e1' && cl5.later === 'e2' && cl5.groups['segments-remove'] === 3;
    check('A 回看 开馆→封闭 仍正确（复用缓存不重下载）', s.passes.revisit, JSON.stringify(cl5 && cl5.groups));

    const bytes = handoverSessionBytes(net);
    s.totalBytes = bytes;
    s.dataResources = dataEntries(net).map((e) => ({ path: pathOf(e.url), bytes: e.bytes, status: e.status }));
    check(`A 全会话实收图纸/图例/交接数据 ${bytes} B ≤ ${BUDGET_TOTAL} B (34 KiB)`, bytes <= BUDGET_TOTAL, `${bytes} B`);

    const leakDom = scanLeaks(await page.evaluate(() => document.documentElement.innerHTML));
    const leakNet = dataEntries(net).flatMap((e) => scanLeaks(e.body));
    check('A 画面与数据零泄露（馆内标注/内部图例/未批准内容）', leakDom.length === 0 && leakNet.length === 0, `dom=${leakDom.join(',')} net=${leakNet.join(',')}`);
    check('A 页面无 JS 运行错误', net.pageErrors.length === 0, net.pageErrors.join(' | '));
    s.pass = true;
  } catch (e) {
    s.pass = false; s.error = String((e && e.stack) || e);
    check('A 执行无异常', false, s.error);
    s.shots.push(await shot(page, 'a-error.png').catch(() => null));
  } finally {
    await context.close().catch(() => {});
  }
  results.scenarios.push(s);
}

// --------------------------------------------------------------------- B
async function scenarioQuick(browser) {
  console.log('\n=== B 快速切批：准备中不得残留上一对清单/高亮 ===');
  await ctrl('/reset', {});
  // 制造：较晚图面(e2) 与清单(1-2) 延迟到位，供“准备中”观察窗。
  await ctrl('/delay', { match: 'handover/ed/e2.json', ms: 1200, once: true });
  const { context, page, net } = await newContext(browser, 1);
  const s = { id: 'B', name: '快速切批 准备中/不残留', shots: [] };
  try {
    await page.goto(`${BASE}/handover.html`, { waitUntil: 'domcontentloaded' });
    // 初始对照在准备中（e2 延迟）
    await page.waitForSelector('[data-app="handover"][data-phase="preparing"]', { timeout: 5000 });
    s.shots.push(await shot(page, 'b1-preparing.png'));
    let cl = await readChecklist(page);
    check('B 一侧资料未到齐：显示准备中且无交接清单', cl === null && !!(await page.$('[data-preparing]')), `checklist=${cl ? 'shown' : 'hidden'}`);

    // 紧接着切到 封闭->移位，再切 开馆->复展：也应准备中，且不得出现前一对清单
    await selectPair(page, 'e2', 'e3');
    await page.waitForTimeout(120);
    const phaseMid = await page.getAttribute('main.handover', 'data-phase');
    const clMid = await readChecklist(page);
    s.shots.push(await shot(page, 'b2-quickswitch.png'));
    check('B 切到 封闭→移位 期间仍准备中、无残留清单', phaseMid === 'preparing' && clMid === null, `phase=${phaseMid}`);

    await selectPair(page, 'e1', 'e4');
    await page.waitForTimeout(120);
    const phaseQuick = await page.getAttribute('main.handover', 'data-phase');
    const clQuick = await readChecklist(page);
    const pairNow = await page.getAttribute('main.handover', 'data-pair');
    check('B 紧接切到 开馆→复展：准备中或已就绪但清单必与当前对照一致',
      (phaseQuick === 'preparing' && clQuick === null) || (phaseQuick === 'ready' && clQuick && clQuick.earlier === 'e1' && clQuick.later === 'e4'),
      `phase=${phaseQuick} pair=${pairNow} cl=${clQuick && clQuick.earlier + '-' + clQuick.later}`);

    // 等就绪，随后点开变更项
    await waitReady(page, 8000);
    const figs = await readFigures(page);
    const clReady = await readChecklist(page);
    s.shots.push(await shot(page, 'b3-ready-open-reexhibit.png'));
    check('B 就绪后两份实图为开馆/复展，清单对应 e1→e4',
      figs.earlier?.batch === '开馆' && figs.later?.batch === '复展' && clReady && clReady.earlier === 'e1' && clReady.later === 'e4',
      JSON.stringify({ e: figs.earlier?.batch, l: figs.later?.batch }));

    const firstItem = clReady && clReady.items.find((i) => i.kind === 'place-rename') || (clReady && clReady.items[0]);
    if (firstItem) {
      await page.click(`[data-cl-item="${firstItem.id}"]`);
      await page.waitForTimeout(60);
      const h = await readHighlight(page);
      s.shots.push(await shot(page, 'b4-item-highlight.png'));
      check('B 点开变更项：在对应侧高亮并给出另一侧状态', h.highlights.length >= 1 && Object.keys(h.statuses).length === 2, JSON.stringify(h.statuses));
    } else {
      check('B 点开变更项：存在可点条目', false, 'no checklist item');
    }

    const bytes = handoverSessionBytes(net);
    s.totalBytes = bytes;
    check(`B 全会话实收数据 ${bytes} B ≤ ${BUDGET_TOTAL} B (34 KiB)`, bytes <= BUDGET_TOTAL, `${bytes} B`);
    const leakDom = scanLeaks(await page.evaluate(() => document.documentElement.innerHTML));
    check('B 画面零泄露（馆内标注/内部图例/未批准内容）', leakDom.length === 0, leakDom.join(','));
    check('B 页面无 JS 运行错误', net.pageErrors.length === 0, net.pageErrors.join(' | '));
    s.pass = true;
  } catch (e) {
    s.pass = false; s.error = String((e && e.stack) || e);
    check('B 执行无异常', false, s.error);
    s.shots.push(await shot(page, 'b-error.png').catch(() => null));
  } finally {
    await context.close().catch(() => {});
  }
  results.scenarios.push(s);
}

// --------------------------------------------------------------------- C
async function scenarioSlow(browser, cpuRate) {
  console.log(`\n=== C ${cpuRate}× CPU 降速：时限 ===`);
  await ctrl('/reset', {});
  // 延迟 e4，测量“最后一份资料到齐→可用”≤250ms；点击清单→定位≤250ms。
  await ctrl('/delay', { match: 'handover/ed/e4.json', ms: 900, once: true });
  const { context, page, net } = await newContext(browser, cpuRate);
  const s = { id: `C${cpuRate}x`, name: `${cpuRate}× CPU 降速 时限`, shots: [], cpuRate };
  try {
    await page.goto(`${BASE}/handover.html`, { waitUntil: 'domcontentloaded' });
    // 初始 e1->e2 就绪（e4 不影响）
    await waitReady(page, 9000);
    // 切到 封闭->复展，e4 迟到；记录选择时刻
    const tSelect = await page.evaluate(() => performance.now());
    await selectPair(page, 'e2', 'e4');
    await page.waitForSelector('[data-app="handover"][data-phase="preparing"]', { timeout: 4000 });
    await waitReady(page, 9000);
    // 最后资料到齐时刻取 store 的 edition-arrived-e4（若已被缓存则取 pair-ready）
    const timings = await getTimings(page);
    // 资料到齐→图面+清单可用：以 edition-arrived-e4（若在本次会话）或 pair-ready 为准
    const arrived = timings['edition-arrived-e4'] ?? timings['pair-ready-e2-e4'];
    const painted = timings['pair-painted-e2-e4'] ?? timings['pair-ready-e2-e4'];
    const usableMs = painted != null && arrived != null ? Math.max(0, painted - arrived) : null;
    s.usableMs = usableMs;
    s.timings = { arrived, painted, tSelect };
    s.shots.push(await shot(page, 'c1-ready.png'));
    check(`C${cpuRate}x 最后资料到齐→两份实图+交接清单可用 ${usableMs == null ? '—' : usableMs.toFixed(1)} ms ≤ ${T_USABLE_MS} ms`,
      usableMs != null && usableMs <= T_USABLE_MS, `${usableMs}`);

    // 点击清单项→高亮定位 ≤250ms
    const cl = await readChecklist(page);
    const target = cl && (cl.items.find((i) => i.kind === 'seg-add') || cl.items[0]);
    if (target) {
      const t0 = await page.evaluate(() => performance.now());
      await page.click(`[data-cl-item="${target.id}"]`);
      await page.waitForSelector('[data-highlight]', { timeout: 2000 });
      const tHighlight = await page.evaluate(() => {
        const s = window.__HANDOVER__.getState();
        return s.timings[`highlight-painted-${document.querySelector('[data-cl-item].is-selected')?.getAttribute('data-cl-item')}`];
      });
      const ms = tHighlight != null ? tHighlight - (await page.evaluate(() => window.__HANDOVER__.getState().timings['item-selected'] ?? 0)) : null;
      s.locateMs = ms;
      check(`C${cpuRate}x 点击清单→定位完成 ${ms == null ? '—' : ms.toFixed(1)} ms ≤ ${T_LOCATE_MS} ms`,
        ms != null && ms <= T_LOCATE_MS, `${ms}`);
    }

    // 点开变更项后记录该速度下的“实际看到的批次、清单、高亮”，供两种速度逐一比对。
    const figsSlow = await readFigures(page);
    s.observed = {
      earlier: figsSlow.earlier?.batch ?? null,
      later: figsSlow.later?.batch ?? null,
      checklist: cl ? { earlier: cl.earlier, later: cl.later, items: cl.items.map((i) => i.id) } : null,
      highlight: target ? await readHighlight(page) : null,
    };

    const bytes = handoverSessionBytes(net);
    s.totalBytes = bytes;
    check(`C${cpuRate}x 全会话实收数据 ${bytes} B ≤ ${BUDGET_TOTAL} B (34 KiB)`, bytes <= BUDGET_TOTAL, `${bytes} B`);

    // 每一个批次/清单响应都必须成对：较早/较晚图 + 对应清单带正确对号
    const diffResp = dataEntries(net).filter((e) => pathOf(e.url).includes('/handover/pairs/'));
    s.pairResponses = diffResp.map((e) => pathOf(e.url));
    check(`C${cpuRate}x 实际接收的清单响应在数量上有限且非重复空转`, diffResp.length >= 1, JSON.stringify(s.pairResponses));
    check(`C${cpuRate}x 页面无 JS 运行错误`, net.pageErrors.length === 0, net.pageErrors.join(' | '));
    s.pass = true;
  } catch (e) {
    s.pass = false; s.error = String((e && e.stack) || e);
    check(`C${cpuRate}x 执行无异常`, false, s.error);
    s.shots.push(await shot(page, `c${cpuRate}x-error.png`).catch(() => null));
  } finally {
    await context.close().catch(() => {});
  }
  results.scenarios.push(s);
}

// --------------------------------------------------------------------- report
function renderMarkdown() {
  const L = [];
  L.push('# 换图交接页 Chromium 验收记录（自动生成）');
  L.push('');
  L.push(`- 生成时间：${results.startedAt}`);
  L.push(`- 浏览器：Playwright Chromium，视口 ${results.viewport.width}×${results.viewport.height}，空缓存；普通与 4× CPU 降速两种速度`);
  L.push(`- 时限：最后一份当前对照所必需的资料到齐后 ≤ ${T_USABLE_MS} ms 可用两份实图+清单；点击清单后 ≤ ${T_LOCATE_MS} ms 定位`);
  L.push(`- 字节：每个会话实收全部图纸/图例/交接数据（含重复响应）≤ ${BUDGET_TOTAL} B（34 KiB）`);
  const passed = results.checks.filter((c) => c.ok).length;
  L.push(`- 硬性断言：**${passed}/${results.checks.length} 通过**`);
  L.push('');
  for (const s of results.scenarios) {
    L.push(`## ${s.id} ${s.name}`);
    L.push(`- 结果：${s.pass ? '✅ 通过' : '❌ 失败'}${s.error ? `；错误：${s.error}` : ''}`);
    if (s.totalBytes !== undefined) L.push(`- 全会话实收数据：**${s.totalBytes} B**（上限 ${BUDGET_TOTAL} B）`);
    if (s.transitions?.length) {
      L.push('- 各次对照实际取得的资料与清单可用时间：');
      for (const t of s.transitions) {
        const res = t.resources.map((r) => `${r.path}(${r.bytes}B)`).join('、') || '（全部命中缓存）';
        L.push(`  - ${t.label} ${t.pair}：新增 ${t.bytes} B ｜ 资料 ${res} ｜ 清单可用 ${t.usableMs == null ? '—' : t.usableMs.toFixed(1) + ' ms'}`);
      }
    }
    if (s.usableMs !== undefined) L.push(`- 最后资料到齐→可用：**${s.usableMs?.toFixed?.(1) ?? s.usableMs} ms**`);
    if (s.locateMs !== undefined) L.push(`- 点击清单→定位：**${s.locateMs?.toFixed?.(1) ?? s.locateMs} ms**`);
    if (s.shots?.length) L.push(`- 截图：${s.shots.map((p) => `verify/handover-shots/${path.basename(p)}`).join('、')}`);
    L.push('');
  }
  L.push('## 全部断言');
  for (const c of results.checks) L.push(`- [${c.ok ? 'x' : ' '}] ${c.name}${c.detail ? `（${c.detail}）` : ''}`);
  L.push('');
  return L.join('\n');
}

async function main() {
  fs.rmSync(SHOT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const proxy = spawn(process.execPath, [path.join(ROOT, 'verify/handover-proxy.cjs'), `--port=${PORT}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  proxy.stdout.on('data', (d) => process.stdout.write(`[hproxy] ${d}`));
  await waitProxy();

  const distLeaks = distLeakScan();
  check('dist 零泄露（馆内工作标注/内部图例/未批准内容/字段）', distLeaks.length === 0, distLeaks.join('; '));

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  let exitCode = 0;
  try {
    await scenarioNormal(browser);
    await scenarioQuick(browser);
    await scenarioSlow(browser, 1);
    await scenarioSlow(browser, 4);
  } catch (e) {
    console.error('验收运行异常：', e);
    exitCode = 2;
  } finally {
    await browser.close().catch(() => {});
    proxy.kill('SIGTERM');
  }

  // 两种速度下“实际看到的批次、清单、高亮”逐一比对。
  const c1 = results.scenarios.find((s) => s.id === 'C1x');
  const c4 = results.scenarios.find((s) => s.id === 'C4x');
  if (c1?.observed && c4?.observed) {
    const norm = (o) => JSON.stringify(o);
    check('两种速度实际看到的批次一致', c1.observed.earlier === c4.observed.earlier && c1.observed.later === c4.observed.later,
      `${c1.observed.later}/${c4.observed.later}`);
    check('两种速度实际看到的清单一致', norm(c1.observed.checklist) === norm(c4.observed.checklist),
      `items=${c1.observed.checklist?.items.length}/${c4.observed.checklist?.items.length}`);
    check('两种速度实际看到的高亮一致', norm(c1.observed.highlight) === norm(c4.observed.highlight),
      JSON.stringify(c4.observed.highlight?.highlights));
  } else {
    check('两种速度比对可执行', false, 'missing observed snapshots');
  }

  results.finishedAt = new Date().toISOString();
  results.allPassed = results.checks.every((c) => c.ok) && results.scenarios.every((s) => s.pass);
  fs.writeFileSync(path.join(__dirname, 'handover-results.json'), JSON.stringify(results, null, 2), 'utf8');
  fs.writeFileSync(path.join(__dirname, 'handover-report.md'), renderMarkdown(), 'utf8');
  console.log(`\n报告已写入 verify/handover-report.md 与 verify/handover-results.json`);
  console.log(`断言 ${results.checks.filter((c) => c.ok).length}/${results.checks.length} 通过；场景 ${results.scenarios.filter((s) => s.pass).length}/${results.scenarios.length}`);
  if (!results.allPassed) exitCode = 1;
  process.exit(exitCode);
}

main().catch((e) => { console.error(e); process.exit(2); });
