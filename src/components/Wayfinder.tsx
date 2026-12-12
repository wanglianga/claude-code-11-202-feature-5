import { useMemo, useState } from 'react';
import type { Notice, Plan, RoomTuple } from '../types';
import { controller, useVenueState } from '../app/releaseStore';
import { accessSide, FLOOR_LABELS } from '../app/views';

type Mode = 'walk' | 'step-free';

/** 随题 README 指定的五份标准问路单（顺序即验收顺序）。 */
const STANDARD_SHEETS: Array<{ sheet: string; floor: number; roomKey: string; mode: Mode }> = [
  { sheet: '2-1:walk', floor: 2, roomKey: '2-1', mode: 'walk' },
  { sheet: '2-8:step-free', floor: 2, roomKey: '2-8', mode: 'step-free' },
  { sheet: '1-1:walk', floor: 1, roomKey: '1-1', mode: 'walk' },
  { sheet: '2-36:step-free', floor: 2, roomKey: '2-36', mode: 'step-free' },
  { sheet: '3-71:step-free', floor: 3, roomKey: '3-71', mode: 'step-free' },
];

const MODE_LABEL: Record<Mode, string> = { walk: '普通通道', 'step-free': '全程无台阶通道' };

function compose(plan: Plan | null, room: RoomTuple | undefined, mode: Mode, notice: Notice | null, closedActive: boolean): string {
  if (!room) return '请先选择您当前所在的公开地点。';
  const [key, name, , y] = room;
  const side = accessSide(y);
  let routeText: string;
  if (closedActive && notice && notice.floor === Number(key.split('-')[0])) {
    // 二楼封闭等待期：路线步骤只采用通告中获准公开的文字。
    routeText = (mode === 'walk' ? notice.ordinary : notice.stepFree).replace(/。$/, '');
  } else if (plan) {
    const steps = plan.guide[mode] ?? [];
    routeText = steps.join('，');
  } else {
    return `已记录位置 ${key} ${name}，但该层图面资料尚未到达，请稍后再试。`;
  }
  return `您当前在${FLOOR_LABELS[Number(key.split('-')[0])] ?? ''}「${name}」（编号 ${key}）：${side}，沿${MODE_LABEL[mode]}——${routeText}。`;
}

export function Wayfinder() {
  const state = useVenueState();
  const [floor, setFloor] = useState<number>(1);
  const [roomKey, setRoomKey] = useState<string>('1-1');
  const [mode, setMode] = useState<Mode>('walk');
  const [result, setResult] = useState<string>('');

  // 问路需要该层公开地点表；优先当前生效图，其次本会话已缓存的任一批次图。
  const plan: Plan | null = useMemo(() => controller.getCachedPlanForFloor(floor), [floor, state]);
  const rooms: RoomTuple[] = plan?.rooms ?? [];
  const room = rooms.find((r) => r[0] === roomKey);
  const closedActive = state.pointer?.batch === 'closed';

  function changeFloor(next: number) {
    setFloor(next);
    controller.ensureFloor(next);
    const first = controller.getCachedPlanForFloor(next)?.rooms[0]?.[0] ?? `${next}-1`;
    setRoomKey(first);
    setResult('');
  }

  async function ask(nextFloor = floor, nextRoomKey = roomKey, nextMode: Mode = mode) {
    setFloor(nextFloor);
    setRoomKey(nextRoomKey);
    setMode(nextMode);
    setResult('正在取得该层图面与地点表…');
    // 标准问路单可能指向本会话尚未打开的楼层：先确保资料到达（缓存命中则立即返回）。
    await controller.ensureFloor(nextFloor);
    const p = controller.getCachedPlanForFloor(nextFloor);
    const r = p?.rooms.find((item) => item[0] === nextRoomKey);
    setResult(compose(p ?? null, r, nextMode, state.notice, state.pointer?.batch === 'closed'));
  }

  return (
    <section className="wayfinder" aria-labelledby="wayfinder-title">
      <h2 id="wayfinder-title">问路指引（按当前生效批次）</h2>
      <p className="wf-hint">选择您当前所在的公开地点与通道类型；位置接入侧按图纸坐标自动判定，之后接本层公布的路线步骤。</p>

      <div className="wf-controls">
        <label>
          楼层
          <select id="way-floor" value={floor} onChange={(e) => changeFloor(Number(e.target.value))}>
            {[1, 2, 3].map((n) => <option key={n} value={n}>{FLOOR_LABELS[n]}</option>)}
          </select>
        </label>
        <label className="wf-room-label">
          当前位置
          <select id="way-room" value={roomKey} onChange={(e) => { setRoomKey(e.target.value); setResult(''); }}>
            {rooms.length === 0 && <option value={roomKey}>{roomKey}（地点表加载中）</option>}
            {rooms.map(([key, name]) => (
              <option key={key} value={key}>{key} · {name}</option>
            ))}
          </select>
        </label>
        <label>
          通道类型
          <select id="way-mode" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="walk">普通通道</option>
            <option value="step-free">全程无台阶</option>
          </select>
        </label>
        <button id="way-describe" type="button" className="btn btn-primary" onClick={() => ask()}>生成离场指引</button>
      </div>

      <div className="wf-sheets" role="group" aria-label="标准问路单">
        <span className="wf-sheets-label">标准问路单：</span>
        {STANDARD_SHEETS.map((s) => (
          <button
            key={s.sheet}
            type="button"
            className="btn btn-ghost btn-sheet"
            data-sheet={s.sheet}
            onClick={() => ask(s.floor, s.roomKey, s.mode)}
          >
            {FLOOR_LABELS[s.floor]} {s.roomKey} · {s.mode === 'walk' ? '普通' : '无阶'}
          </button>
        ))}
      </div>

      <output id="way-result" className="wf-result" role="status" aria-live="polite" data-has-result={result ? 'true' : 'false'}>
        {result || '选择起点后点击「生成离场指引」，或直接点击上方标准问路单。'}
      </output>
    </section>
  );
}
