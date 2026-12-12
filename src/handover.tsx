import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { handover, useHandoverState } from './app/handoverStore';
import { buildChecklist, groupChecklist, highlightFor, editionBadge } from './app/handoverDiff';
import { HandoverFigure } from './components/HandoverFigure';
import { HandoverChecklist } from './components/HandoverChecklist';
import type { HandoverEditionRef, ChecklistItem } from './handoverTypes';
import './styles.css';

function PairPicker({
  editions,
  earlierId,
  laterId,
  onChange,
}: {
  editions: HandoverEditionRef[];
  earlierId: string | null;
  laterId: string | null;
  onChange: (earlier: string, later: string) => void;
}) {
  // 用户可自由选择任意两份；若两侧顺序颠倒，自动按签发顺序规范化（较早 ↔ 较晚）。
  const normalize = (a: string, b: string): [string, string] => {
    const ea = editions.find((e) => e.id === a);
    const eb = editions.find((e) => e.id === b);
    if (!ea || !eb) return [a, b];
    return ea.issue <= eb.issue ? [a, b] : [b, a];
  };
  return (
    <div className="ho-picker" role="group" aria-label="选择较早与较晚签发批次">
      <label className="ho-pick">
        <span>较早批次</span>
        <select
          id="earlier"
          value={earlierId ?? ''}
          onChange={(e) => {
            const [a, b] = normalize(e.target.value, laterId ?? '');
            onChange(a, b);
          }}
        >
          {editions.map((e) => (
            <option key={e.id} value={e.id}>{e.batch}（签发 #{e.issue}）</option>
          ))}
        </select>
      </label>
      <span className="ho-arrow" aria-hidden="true">→</span>
      <label className="ho-pick">
        <span>较晚批次</span>
        <select
          id="later"
          value={laterId ?? ''}
          onChange={(e) => {
            const [a, b] = normalize(earlierId ?? '', e.target.value);
            onChange(a, b);
          }}
        >
          {editions.map((e) => (
            <option key={e.id} value={e.id}>{e.batch}（签发 #{e.issue}）</option>
          ))}
        </select>
      </label>
      <div className="ho-presets" aria-label="快速对照">
        {[
          { a: 'e1', b: 'e2', t: '开馆→封闭' },
          { a: 'e2', b: 'e3', t: '封闭→移位' },
          { a: 'e2', b: 'e4', t: '封闭→复展' },
          { a: 'e1', b: 'e4', t: '开馆→复展' },
        ].map((p) => (
          <button
            key={p.t}
            type="button"
            className={earlierId === p.a && laterId === p.b ? 'ho-preset is-active' : 'ho-preset'}
            data-preset={`${p.a}-${p.b}`}
            onClick={() => onChange(p.a, p.b)}
          >
            {p.t}
          </button>
        ))}
      </div>
    </div>
  );
}

function SideStatus({ item, side }: { item: ChecklistItem | null; side: 'earlier' | 'later' }) {
  if (!item) return null;
  const s = item[side];
  return (
    <div
      className={`ho-side-status ${s.present ? 'is-present' : 'is-absent'}`}
      data-side-status={side}
      data-side-present={s.present ? 'true' : 'false'}
    >
      <b>{side === 'earlier' ? '较早图' : '较晚图'}</b>
      <span>{s.status}</span>
    </div>
  );
}

function HandoverApp() {
  const state = useHandoverState();
  const manifest = state.manifest;
  const [selected, setSelected] = useState<ChecklistItem | null>(null);

  useEffect(() => {
    void handover.bootstrap();
  }, []);

  const checklist = useMemo(() => (state.diff ? buildChecklist(state.diff) : []), [state.diff]);
  const groups = useMemo(() => groupChecklist(checklist), [checklist]);
  const highlight = useMemo(() => highlightFor(selected), [selected]);

  // 切换对照或清单未就绪时，清掉本地选中项，保证不残留上一对的高亮。
  useEffect(() => {
    setSelected(null);
  }, [state.earlierId, state.laterId, state.diff]);

  const onPick = (earlier: string, later: string) => {
    if (!earlier || !later) return;
    void handover.selectPair(earlier, later);
  };

  const onSelectItem = (item: ChecklistItem) => {
    setSelected(item);
    handover.selectItem(item);
  };

  // 两份实图 + 清单同屏可用后打点（250ms 时限）。
  const ready = state.phase.kind === 'ready';
  useLayoutEffect(() => {
    if (ready && state.earlierId && state.laterId) {
      handover.markReadyPainted(state.earlierId, state.laterId);
    }
  }, [ready, state.earlierId, state.laterId, state.diff, state.shared]);

  // 高亮在真实图面落定后打点（点击清单后的 250ms 定位时限）。
  useLayoutEffect(() => {
    if (state.selectedItemId) handover.markHighlightPainted(state.selectedItemId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.selectedItemId, highlight]);

  if (!state.booted) {
    return (
      <main className="ho-boot" data-app="handover-booting">
        <span className="spinner spinner-lg" aria-hidden="true" />
        <h1>换图交接页</h1>
        <p>{state.bootError ? `交接数据加载失败：${state.bootError}` : '正在取得交接批次清单…'}</p>
        {state.bootError && (
          <button type="button" className="btn btn-primary" onClick={() => void handover.bootstrap()}>
            重试
          </button>
        )}
      </main>
    );
  }

  const earlierEd = state.earlierId ? state.editions[state.earlierId] : null;
  const laterEd = state.laterId ? state.editions[state.laterId] : null;
  const preparing = state.phase.kind === 'preparing';

  return (
    <main
      className="handover"
      data-app="handover"
      data-pair={state.earlierId && state.laterId ? `${state.earlierId}-${state.laterId}` : ''}
      data-phase={state.phase.kind}
      data-ready={ready ? 'true' : 'false'}
    >
      <header className="ho-topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
          </span>
          <div>
            <h1>二楼换图交接页</h1>
            <p className="brand-sub">按签发顺序任选较早与较晚两份获准公众图 · 同屏对照真实图面与交接清单</p>
          </div>
        </div>
        <div className="ho-phase-badge" data-phase-badge={state.phase.kind}>
          {ready && <span className="badge badge-ok">对照就绪</span>}
          {preparing && <span className="badge badge-warn">准备中</span>}
          {state.phase.kind === 'error' && <span className="badge badge-danger">资料不可用</span>}
          {state.phase.kind === 'idle' && <span className="badge badge-muted">未选择</span>}
        </div>
      </header>

      {manifest && (
        <PairPicker
          editions={manifest.editions}
          earlierId={state.earlierId}
          laterId={state.laterId}
          onChange={onPick}
        />
      )}

      {state.phase.kind === 'error' && (
        <p className="ho-error" role="alert">交接资料加载失败：{state.phase.message}</p>
      )}

      {state.phase.kind === 'preparing' && (
        <div className="ho-preparing" role="status" aria-live="polite" data-preparing>
          <span className="spinner" aria-hidden="true" />
          <div>
            <b>正在准备这一对批次…</b>
            <p>
              尚缺：{state.phase.missing.length ? state.phase.missing.join('、') : '正在收尾'}。
              {state.stalePair && (
                <> 上一对（{editionBadge(manifest, state.stalePair.earlier)} → {editionBadge(manifest, state.stalePair.later)}）的清单与高亮已撤下，不会标记为当前内容。</>
              )}
            </p>
          </div>
        </div>
      )}

      <section className="ho-stage" aria-label="两份真实图面">
        <figure className="ho-figure ho-figure-earlier" data-figure-side="earlier">
          <figcaption>
            <span className="ho-fig-cap">
              <b>较早批次</b>
              <span className="ho-fig-batch" data-batch={earlierEd?.batch ?? ''}>
                {earlierEd ? `${earlierEd.batch}（签发 #${earlierEd.issue}）` : '准备中…'}
              </span>
            </span>
            {selected && <SideStatus item={selected} side="earlier" />}
          </figcaption>
          {earlierEd && state.shared ? (
            <HandoverFigure edition={earlierEd} shared={state.shared} highlight={highlight} side="earlier" />
          ) : (
            <div className="ho-fig-placeholder" data-placeholder="earlier">
              <span className="spinner" aria-hidden="true" />
              <p>较早批次图面准备中…</p>
            </div>
          )}
        </figure>

        <figure className="ho-figure ho-figure-later" data-figure-side="later">
          <figcaption>
            <span className="ho-fig-cap">
              <b>较晚批次</b>
              <span className="ho-fig-batch" data-batch={laterEd?.batch ?? ''}>
                {laterEd ? `${laterEd.batch}（签发 #${laterEd.issue}）` : '准备中…'}
              </span>
            </span>
            {selected && <SideStatus item={selected} side="later" />}
          </figcaption>
          {laterEd && state.shared ? (
            <HandoverFigure edition={laterEd} shared={state.shared} highlight={highlight} side="later" />
          ) : (
            <div className="ho-fig-placeholder" data-placeholder="later">
              <span className="spinner" aria-hidden="true" />
              <p>较晚批次图面准备中…</p>
            </div>
          )}
        </figure>
      </section>

      <section className="ho-checklist-wrap" aria-label="交接清单" data-checklist-phase={state.phase.kind}>
        {ready && state.diff ? (
          <HandoverChecklist
            diff={state.diff}
            groups={groups}
            items={checklist}
            selectedId={state.selectedItemId}
            onSelect={onSelectItem}
          />
        ) : (
          <div className="ho-checklist-preparing" data-checklist-preparing>
            <span className="spinner" aria-hidden="true" />
            <p>交接清单准备中…（两份真实图面与对应清单到齐后才显示，避免把上一对的清单标成当前内容）</p>
          </div>
        )}
      </section>

      <footer className="viewer-footer">
        <p>
          仅显示经审定的公开批次图纸与由其差异推导的交接清单；馆内工作标注、内部图例或未经任何相应批次批准的内容不会出现在图面、清单与本页数据中。
        </p>
        <p className="footer-meta" data-app-meta>venue-handover · 二楼换图交接页 · 图纸坐标 640×300</p>
      </footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<HandoverApp />);
