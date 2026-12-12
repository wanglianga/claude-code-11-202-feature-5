import type {
  ChecklistItem,
  HandoverDiff,
  HandoverEdition,
  HandoverManifest,
  HandoverPlaces,
  Point,
  SegmentItem,
} from '../handoverTypes';

const ROOM_PREFIX = '2';

function fmtPoint(p: Point): string {
  return `(${p[0]},${p[1]})`;
}

function segLabel(kind: string): string {
  return kind === 'step-free' ? '无阶通道' : '普通通道';
}

function roomLabel(key: string): string {
  return key.startsWith(`${ROOM_PREFIX}-`) ? `同层公开编号 ${key}` : `编号 ${key}`;
}

/** 将一对批次的差异展开为统一、可点击定位的交接清单条目。 */
export function buildChecklist(diff: HandoverDiff): ChecklistItem[] {
  const items: ChecklistItem[] = [];

  diff.segments.remove.forEach((seg, i) => {
    items.push({
      id: `seg-remove-${i}`,
      kind: 'seg-remove',
      group: 'segments',
      seg,
      earlier: { present: true, status: '较早批次实画该有向路段' },
      later: { present: false, status: '较晚批次不再绘制该有向路段' },
      label: `${segLabel(seg.kind)} ${fmtPoint(seg.points[0])}→${fmtPoint(seg.points[1])}`,
    });
  });
  diff.segments.add.forEach((seg, i) => {
    items.push({
      id: `seg-add-${i}`,
      kind: 'seg-add',
      group: 'segments',
      seg,
      earlier: { present: false, status: '较早批次无该有向路段' },
      later: { present: true, status: '较晚批次新增该有向路段' },
      label: `${segLabel(seg.kind)} ${fmtPoint(seg.points[0])}→${fmtPoint(seg.points[1])}`,
    });
  });

  diff.places.stop.forEach((p, i) => {
    items.push({
      id: `place-stop-${i}`,
      kind: 'place-stop',
      group: 'places',
      place: { key: p.key, name: p.name, x: p.x, y: p.y },
      earlier: { present: true, status: `较早批次公开「${p.name}」` },
      later: { present: false, status: '较晚批次停止公布该地点' },
      label: `${p.key} ${p.name}`,
    });
  });
  diff.places.new.forEach((p, i) => {
    items.push({
      id: `place-new-${i}`,
      kind: 'place-new',
      group: 'places',
      place: { key: p.key, name: p.name, x: p.x, y: p.y },
      earlier: { present: false, status: '较早批次未公布该编号' },
      later: { present: true, status: `较晚批次新增公布「${p.name}」` },
      label: `${p.key} ${p.name}`,
    });
  });
  diff.places.restore.forEach((p, i) => {
    items.push({
      id: `place-restore-${i}`,
      kind: 'place-restore',
      group: 'places',
      place: { key: p.key, name: p.name, x: p.x, y: p.y },
      earlier: { present: false, status: '所选较早批次未公布该编号' },
      later: { present: true, status: `较晚批次恢复公布「${p.name}」（此前曾获准公布）` },
      label: `${p.key} ${p.name}`,
    });
  });
  diff.places.rename.forEach((p, i) => {
    items.push({
      id: `place-rename-${i}`,
      kind: 'place-rename',
      group: 'places',
      place: { key: p.key, name: p.new, old: p.old, new: p.new, x: p.x, y: p.y },
      earlier: { present: true, status: `较早批次名称「${p.old}」` },
      later: { present: true, status: `较晚批次更名「${p.new}」` },
      label: `${p.key} 「${p.old}」→「${p.new}」`,
    });
  });

  return items;
}

/** 对某条有向路段，判断它是否落在某版图的真实路线几何上（用于两侧高亮核对）。 */
export function segmentOnEdition(edition: HandoverEdition, seg: SegmentItem): boolean {
  const [a, b] = seg.points;
  const route = edition.routes.find((r) => r.kind === seg.kind);
  if (!route) return false;
  // 端点须在折线取点集合（共线即可）上，且中间点一致。
  return route.points.some((p) => p[0] === a[0] && p[1] === a[1]) &&
    route.points.some((p) => p[0] === b[0] && p[1] === b[1]);
}

export interface HighlightAnchor {
  /** 条目在较早 / 较晚图面是否要画高亮。 */
  earlier: boolean;
  later: boolean;
  seg?: { kind: string; points: [Point, Point] };
  place?: { x: number; y: number };
}

/** 依据选中条目计算两侧高亮锚点（两图在各自存在的一侧高亮实际位置）。 */
export function highlightFor(item: ChecklistItem | null): HighlightAnchor | null {
  if (!item) return null;
  if (item.seg) {
    return {
      earlier: item.later.present === false,
      later: item.later.present === true,
      seg: item.seg,
    };
  }
  if (item.place) {
    return { earlier: item.earlier.present, later: item.later.present, place: { x: item.place.x, y: item.place.y } };
  }
  return null;
}

/** 清单分组标题与顺序（撤、加在前，地点状态在后）。 */
export function groupChecklist(items: ChecklistItem[]): {
  segmentsRemove: ChecklistItem[];
  segmentsAdd: ChecklistItem[];
  placeStop: ChecklistItem[];
  placeNew: ChecklistItem[];
  placeRestore: ChecklistItem[];
  placeRename: ChecklistItem[];
} {
  return {
    segmentsRemove: items.filter((i) => i.kind === 'seg-remove'),
    segmentsAdd: items.filter((i) => i.kind === 'seg-add'),
    placeStop: items.filter((i) => i.kind === 'place-stop'),
    placeNew: items.filter((i) => i.kind === 'place-new'),
    placeRestore: items.filter((i) => i.kind === 'place-restore'),
    placeRename: items.filter((i) => i.kind === 'place-rename'),
  };
}

export function placesOf(diff: HandoverDiff): HandoverPlaces {
  return diff.places;
}

export function editionBadge(manifest: HandoverManifest | null, id: string | null): string {
  if (!manifest || !id) return '';
  const e = manifest.editions.find((x) => x.id === id);
  return e ? `${e.batch}（签发 #${e.issue}）` : id;
}

export { roomLabel, segLabel, fmtPoint };
