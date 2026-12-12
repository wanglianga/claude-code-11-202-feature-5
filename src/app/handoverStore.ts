import { useSyncExternalStore } from 'react';
import type {
  ChecklistItem,
  HandoverDiff,
  HandoverEdition,
  HandoverManifest,
  HandoverShared,
} from '../handoverTypes';
import { now, recordEvent, getEvents } from './instrument';

// 交接页数据基址：与公众看图页同样的 BASE_URL 相对定位，站点在根路径或子路径均可。
const DATA_BASE = `${import.meta.env.BASE_URL}data/`;

export interface RequestLog {
  url: string;
  label: string;
  startedAt: number;
  finishedAt?: number;
  bytes?: number;
  ok?: boolean;
}

/** 一对批次对照的状态机。 */
export type PairPhase =
  | { kind: 'idle' }
  | { kind: 'preparing'; earlier: string; later: string; missing: string[] }
  | { kind: 'ready'; earlier: string; later: string; readyAt: number }
  | { kind: 'error'; earlier: string; later: string; message: string };

export interface HandoverState {
  booted: boolean;
  bootError: string | null;
  manifest: HandoverManifest | null;
  shared: HandoverShared | null;
  editions: Record<string, HandoverEdition>;
  /** 当前选中的较早 / 较晚签发批次 id。 */
  earlierId: string | null;
  laterId: string | null;
  /** 当前选中批次对应的交接清单（较早/较晚到齐后才有）。 */
  diff: HandoverDiff | null;
  phase: PairPhase;
  /** 当前选中的清单条目（用于高亮两侧真实位置）。 */
  selectedItemId: string | null;
  selectedItem: ChecklistItem | null;
  requests: RequestLog[];
  timings: Record<string, number>;
  /** 用于提示“另一对清单尚未到齐”的残留对照 id。 */
  stalePair?: { earlier: string; later: string } | null;
}

const EMPTY: HandoverState = {
  booted: false,
  bootError: null,
  manifest: null,
  shared: null,
  editions: {},
  earlierId: null,
  laterId: null,
  diff: null,
  phase: { kind: 'idle' },
  selectedItemId: null,
  selectedItem: null,
  requests: [],
  timings: {},
  stalePair: null,
};

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function pairKey(a: string, b: string): string {
  return `${a}-${b}`;
}

class HandoverController {
  private state: HandoverState = EMPTY;
  private listeners = new Set<() => void>();
  private editionCache = new Map<string, HandoverEdition>();
  private diffCache = new Map<string, HandoverDiff>();
  private inflight = new Map<string, Promise<unknown>>();
  private sharedPromise: Promise<HandoverShared> | null = null;
  private seq = 0;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): HandoverState => this.state;

  private set(patch: Partial<HandoverState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private timing(key: string, value: number): void {
    this.set({ timings: { ...this.state.timings, [key]: value } });
  }

  private logRequest(url: string, label: string): RequestLog {
    const log: RequestLog = { url, label, startedAt: now() };
    this.set({ requests: [...this.state.requests, log] });
    return log;
  }

  private finishLog(log: RequestLog, bytesLen: number, ok: boolean): void {
    log.finishedAt = now();
    log.bytes = bytesLen;
    log.ok = ok;
    const requests = this.state.requests.slice();
    const idx = requests.indexOf(log);
    if (idx >= 0) {
      requests[idx] = { ...log };
      this.set({ requests });
    }
  }

  private async fetchJson<T>(rel: string, label: string): Promise<T> {
    const url = `${DATA_BASE}${rel}`;
    const existing = this.inflight.get(url);
    if (existing) {
      recordEvent('handover-dedup', { url });
      return existing as Promise<T>;
    }
    const job = (async () => {
      const log = this.logRequest(url, label);
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
        const text = await res.text();
        this.finishLog(log, bytes(text), true);
        return JSON.parse(text) as T;
      } catch (err) {
        this.finishLog(log, 0, false);
        throw err;
      } finally {
        this.inflight.delete(url);
      }
    })();
    this.inflight.set(url, job);
    return job;
  }

  private ensureShared(): Promise<HandoverShared> {
    if (!this.sharedPromise) {
      const rel = this.state.manifest!.shared;
      this.sharedPromise = this.fetchJson<HandoverShared>(rel, 'handover-shared')
        .then((data) => {
          this.timing('shared-arrived', now());
          recordEvent('handover-shared-arrived');
          this.set({ shared: data });
          return data;
        });
    }
    return this.sharedPromise;
  }

  private ensureEdition(id: string): Promise<HandoverEdition> {
    const cached = this.editionCache.get(id);
    if (cached) return Promise.resolve(cached);
    const ref = this.state.manifest!.editions.find((e) => e.id === id);
    if (!ref) return Promise.reject(new Error(`未找到批次 ${id}`));
    return this.fetchJson<HandoverEdition>(ref.map, `handover-edition-${id}`).then((data) => {
      this.editionCache.set(id, data);
      this.set({ editions: { ...this.state.editions, [id]: data } });
      this.timing(`edition-arrived-${id}`, now());
      recordEvent('handover-edition-arrived', { id });
      return data;
    });
  }

  private ensureDiff(earlierId: string, laterId: string): Promise<HandoverDiff> {
    const key = pairKey(earlierId, laterId);
    const cached = this.diffCache.get(key);
    if (cached) return Promise.resolve(cached);
    const a = Number(earlierId.slice(1));
    const b = Number(laterId.slice(1));
    const rel = `handover/pairs/${a}-${b}.json`;
    return this.fetchJson<HandoverDiff>(rel, `handover-pair-${a}-${b}`).then((data) => {
      this.diffCache.set(key, data);
      return data;
    });
  }

  async bootstrap(): Promise<void> {
    recordEvent('handover-bootstrap');
    try {
      const manifest = await this.fetchJson<HandoverManifest>('handover/manifest.json', 'handover-manifest');
      this.set({ booted: true, bootError: null, manifest });
      const first = manifest.editions[0];
      const second = manifest.editions[1] ?? manifest.editions[0];
      // 预取共用图例，但对照本身由 selectPair 决定。
      void this.ensureShared().catch(() => {});
      await this.selectPair(first.id, second.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : '交接数据暂不可用';
      this.set({ booted: false, bootError: message });
      recordEvent('handover-bootstrap-error', { message });
    }
  }

  /**
   * 选中一对批次（较早 < 较晚）。只有两份真实图纸与对应图片段清单都到齐才进入 ready；
   * 任何一侧或清单尚未到齐时进入 preparing，并保留上一对的清单/高亮不得标成当前内容。
   */
  async selectPair(earlierId: string, laterId: string): Promise<void> {
    const token = ++this.seq;
    const manifest = this.state.manifest;
    if (!manifest) return;
    const earlierRef = manifest.editions.find((e) => e.id === earlierId);
    const laterRef = manifest.editions.find((e) => e.id === laterId);
    if (!earlierRef || !laterRef || earlierRef.issue > laterRef.issue) {
      this.set({ phase: { kind: 'error', earlier: earlierId, later: laterId, message: '签发顺序无效' } });
      return;
    }

    recordEvent('handover-pair-selected', { earlier: earlierId, later: laterId });

    // 切到 preparing：清空当前清单/选中项，绝不把上一对标成当前内容。
    this.set({
      earlierId,
      laterId,
      diff: null,
      selectedItemId: null,
      selectedItem: null,
      stalePair: this.state.diff ? { earlier: this.state.earlierId!, later: this.state.laterId! } : this.state.stalePair,
      phase: { kind: 'preparing', earlier: earlierId, later: laterId, missing: ['较早图面', '较晚图面', '交接清单'] },
    });

    const missing = new Set(['较早图面', '较晚图面', '交接清单']);
    const markArrived = (what: string): void => {
      missing.delete(what);
      if (this.seq !== token) return;
      this.set({ phase: { kind: 'preparing', earlier: earlierId, later: laterId, missing: [...missing] } });
    };

    try {
      const [earlierEd, laterEd, diff] = await Promise.all([
        this.ensureEdition(earlierId).then((e) => { markArrived('较早图面'); return e; }),
        this.ensureEdition(laterId).then((e) => { markArrived('较晚图面'); return e; }),
        this.ensureDiff(earlierId, laterId).then((d) => { markArrived('交接清单'); return d; }),
      ]);
      await this.ensureShared().catch(() => {});
      if (this.seq !== token) {
        recordEvent('handover-pair-superseded', { earlier: earlierId, later: laterId });
        return;
      }
      const readyAt = now();
      this.set({
        diff,
        earlierId,
        laterId,
        phase: { kind: 'ready', earlier: earlierId, later: laterId, readyAt },
        stalePair: null,
      });
      this.timing(`pair-ready-${earlierId}-${laterId}`, readyAt);
      recordEvent('handover-pair-ready', { earlier: earlierId, later: laterId, earlierBatch: earlierEd.batch, laterBatch: laterEd.batch, diffBatch: diff.laterBatch });
    } catch (err) {
      if (this.seq !== token) return;
      const message = err instanceof Error ? err.message : '交接资料加载失败';
      this.set({ phase: { kind: 'error', earlier: earlierId, later: laterId, message } });
      recordEvent('handover-pair-error', { message });
    }
  }

  /** 重新选择同一对（用于“回看”场景，仍走缓存且不重复下载）。 */
  async reselectPair(earlierId: string, laterId: string): Promise<void> {
    return this.selectPair(earlierId, laterId);
  }

  selectItem(item: ChecklistItem | null): void {
    this.set({ selectedItemId: item?.id ?? null, selectedItem: item });
    recordEvent('handover-item-selected', { id: item?.id ?? null, kind: item?.kind ?? null });
    this.timing('item-selected', now());
  }

  /** 两份实图 + 清单同屏可用的出画时点（layout 提交后打点，供 250ms 时限核对）。 */
  markReadyPainted(earlier: string, later: string): void {
    this.timing(`pair-painted-${earlier}-${later}`, now());
    recordEvent('handover-pair-painted', { earlier, later });
  }

  /** 点击清单后高亮定位在两侧图面落定的时点（供 250ms 时限核对）。 */
  markHighlightPainted(itemId: string | null): void {
    this.timing(`highlight-painted-${itemId ?? 'none'}`, now());
    recordEvent('handover-highlight-painted', { id: itemId });
  }

  getEditions(): Record<string, HandoverEdition> {
    return { ...this.state.editions };
  }
}

export const handover = new HandoverController();

export function useHandoverState(): HandoverState {
  return useSyncExternalStore(handover.subscribe, handover.getSnapshot, handover.getSnapshot);
}

if (typeof window !== 'undefined') {
  window.__HANDOVER__ = {
    getState: () => handover.getSnapshot(),
    getEvents,
    controller: handover,
  };
}
