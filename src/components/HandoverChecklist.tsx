import type { ChecklistItem, HandoverDiff } from '../handoverTypes';
import { editionBadge } from '../app/handoverDiff';
import { useHandoverState } from '../app/handoverStore';

interface Props {
  diff: HandoverDiff;
  groups: ReturnType<typeof import('../app/handoverDiff').groupChecklist>;
  items: ChecklistItem[];
  selectedId: string | null;
  onSelect: (item: ChecklistItem) => void;
}

function Section({
  title,
  hint,
  items,
  selectedId,
  onSelect,
  testId,
}: {
  title: string;
  hint?: string;
  items: ChecklistItem[];
  selectedId: string | null;
  onSelect: (item: ChecklistItem) => void;
  testId: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className="ho-cl-group" data-cl-group={testId}>
      <h3>
        {title} <span className="ho-cl-count">{items.length}</span>
        {hint && <em className="ho-cl-hint">{hint}</em>}
      </h3>
      <ul className="ho-cl-list">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={selectedId === item.id ? 'ho-cl-item is-selected' : 'ho-cl-item'}
              data-cl-item={item.id}
              data-cl-kind={item.kind}
              aria-pressed={selectedId === item.id}
              onClick={() => onSelect(item)}
            >
              <span className={`ho-tag ho-tag-${item.kind}`}>
                {item.kind === 'seg-remove' && '撤'}
                {item.kind === 'seg-add' && '加'}
                {item.kind === 'place-stop' && '停'}
                {item.kind === 'place-new' && '新'}
                {item.kind === 'place-restore' && '复'}
                {item.kind === 'place-rename' && '更'}
              </span>
              <span className="ho-cl-label">{item.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HandoverChecklist({ diff, groups, items, selectedId, onSelect }: Props) {
  const state = useHandoverState();
  const manifest = state.manifest;
  const totalSegments = groups.segmentsRemove.length + groups.segmentsAdd.length;
  const totalPlaces =
    groups.placeStop.length + groups.placeNew.length + groups.placeRestore.length + groups.placeRename.length;

  return (
    <div className="ho-checklist" data-checklist data-earlier={diff.earlier} data-later={diff.later}>
      <header className="ho-cl-head">
        <h2>换图交接清单</h2>
        <p className="ho-cl-pair">
          对照：<b>{editionBadge(manifest, diff.earlier)}</b> → <b>{editionBadge(manifest, diff.later)}</b>
          <span className="ho-cl-sum">
            路段撤 {groups.segmentsRemove.length} / 加 {groups.segmentsAdd.length}；地点停 {groups.placeStop.length} / 新 {groups.placeNew.length} / 复 {groups.placeRestore.length} / 更 {groups.placeRename.length}
          </span>
        </p>
      </header>

      <div className="ho-cl-body">
        <div className="ho-cl-col">
          <h2 className="ho-cl-sub">有向路段</h2>
          {totalSegments === 0 ? (
            <p className="ho-cl-empty">两批次的路段走向与取点一致，无撤、无加。</p>
          ) : (
            <>
              <Section title="要撤下的有向路段" items={groups.segmentsRemove} selectedId={selectedId} onSelect={onSelect} testId="segments-remove" hint="普通 / 无阶分别核对" />
              <Section title="要补上的有向路段" items={groups.segmentsAdd} selectedId={selectedId} onSelect={onSelect} testId="segments-add" hint="普通 / 无阶分别核对" />
            </>
          )}
        </div>
        <div className="ho-cl-col">
          <h2 className="ho-cl-sub">公开地点（同层公开编号）</h2>
          {totalPlaces === 0 ? (
            <p className="ho-cl-empty">两批次两端都公开且编号、名称相同，无地点变化。</p>
          ) : (
            <>
              <Section title="停止公布" items={groups.placeStop} selectedId={selectedId} onSelect={onSelect} testId="places-stop" />
              <Section title="新增公布" items={groups.placeNew} selectedId={selectedId} onSelect={onSelect} testId="places-new" />
              <Section title="恢复公布" items={groups.placeRestore} selectedId={selectedId} onSelect={onSelect} testId="places-restore" hint="此前曾获准公布" />
              <Section title="更名" items={groups.placeRename} selectedId={selectedId} onSelect={onSelect} testId="places-rename" />
            </>
          )}
        </div>
      </div>

      {items.length > 0 && (
        <p className="ho-cl-foot">
          点任一条目：在该条目实际存在的图面一侧高亮真实位置，并明确另一侧的对应状态（共计 {items.length} 项）。
        </p>
      )}
    </div>
  );
}
