// 换图交接页数据契约（与 scripts/handover_lib.py 生成的 JSON 对应）。

export type Point = [number, number];

export interface HandoverEditionRef {
  id: string;
  batch: string;
  issue: number; // 签发顺序（1 起）
  map: string; // 相对 data/ 的资源路径
}

export interface HandoverManifest {
  schema: 'venue-handover/1';
  floor: number;
  shared: string;
  editions: HandoverEditionRef[];
  order: string[];
}

export interface HandoverShared {
  schema: 'venue-handover-shared/1';
  floor: number;
  marks: [number, number, string][];
  shapes: Record<string, Point[]>;
}

export interface EditionRoute {
  id: string;
  kind: 'walk' | 'step-free' | string;
  points: Point[];
}

export interface HandoverEdition {
  schema: 'venue-handover-edition/1';
  id: string;
  floor: number;
  batch: string;
  issue: number;
  routes: EditionRoute[];
  exits: [name: string, x: number, y: number, color: string][];
  rooms: [key: string, name: string, x: number, y: number][];
}

export interface SegmentItem {
  kind: 'walk' | 'step-free' | string;
  points: [Point, Point];
}

export interface PlaceStop {
  key: string;
  name: string;
  x: number;
  y: number;
}
export interface PlaceNew {
  key: string;
  name: string;
  x: number;
  y: number;
}
export interface PlaceRestore {
  key: string;
  name: string;
  x: number;
  y: number;
}
export interface PlaceRename {
  key: string;
  old: string;
  new: string;
  x: number;
  y: number;
}

export interface HandoverPlaces {
  stop: PlaceStop[];
  new: PlaceNew[];
  restore: PlaceRestore[];
  rename: PlaceRename[];
}

export interface HandoverDiff {
  schema: 'venue-handover-diff/1';
  floor: number;
  earlier: string;
  later: string;
  earlierBatch: string;
  laterBatch: string;
  segments: {
    remove: SegmentItem[];
    add: SegmentItem[];
    shared: SegmentItem[];
  };
  places: HandoverPlaces;
}

/** 清单条目的统一视图（供渲染与高亮定位）。 */
export type ChecklistKind =
  | 'seg-remove'
  | 'seg-add'
  | 'place-stop'
  | 'place-new'
  | 'place-restore'
  | 'place-rename';

export interface ChecklistItem {
  id: string;
  kind: ChecklistKind;
  group: 'segments' | 'places';
  /** 有向路段（仅 seg-*）。 */
  seg?: { kind: string; points: [Point, Point] };
  /** 地点（仅 place-*）。 */
  place?: { key: string; name: string; old?: string; new?: string; x: number; y: number };
  /** 该条目在较早 / 较晚图上的存在与状态。 */
  earlier: { present: boolean; status: string };
  later: { present: boolean; status: string };
  label: string;
}
