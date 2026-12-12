import type { HandoverEdition, HandoverShared, Point } from '../handoverTypes';
import type { HighlightAnchor } from '../app/handoverDiff';

function pointsAttr(pts: Point[]): string {
  return pts.map((p) => p.join(',')).join(' ');
}

const KIND_COLOR: Record<string, string> = {
  walk: '#178658',
  'step-free': '#2a69b2',
};

interface FigureProps {
  edition: HandoverEdition;
  shared: HandoverShared | null;
  highlight: HighlightAnchor | null;
  side: 'earlier' | 'later';
}

/**
 * 真实绘制某批次的二楼公众图：普通/无阶路线、出口、公开标记（本图命名空间内的公共线稿）、
 * 公开地点点位。选中清单条目时，在该条目实际存在的这一侧高亮真实位置：
 *  - 有向路段：沿真实线段画高亮并加方向箭头；
 *  - 地点：在真实坐标画高亮环。
 */
export function HandoverFigure({ edition, shared, highlight, side }: FigureProps) {
  const showSeg = !!highlight && highlight.seg && highlight[side];
  const showPlace = !!highlight && highlight.place && highlight[side];

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={`二楼 ${edition.batch} 批公众图`}
      className="handover-svg"
      viewBox="0 0 640 300"
      preserveAspectRatio="xMidYMid meet"
      data-handover-edition={edition.id}
      data-handover-batch={edition.batch}
      data-issue={edition.issue}
    >
      <rect x="0" y="0" width="640" height="300" fill="#fbfcf9" />
      <rect x="0.5" y="0.5" width="639" height="299" fill="none" stroke="#d7ded6" strokeWidth="1" />

      {/* 真实路线几何 */}
      {edition.routes.map((r) => (
        <polyline
          key={`route-${r.id}`}
          data-route={r.id}
          data-kind={r.kind}
          points={pointsAttr(r.points)}
          fill="none"
          stroke={KIND_COLOR[r.kind] ?? '#178658'}
          strokeWidth={4.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.95}
        />
      ))}

      {/* 路线末端箭头（指向当批出口） */}
      {edition.routes.map((r) => {
        const [a, b] = r.points.slice(-2);
        const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        return (
          <path
            key={`arrow-${r.id}`}
            data-arrow={r.id}
            d="M0 0 -15 -7 -15 7 Z"
            transform={`translate(${b[0]} ${b[1]}) rotate(${angle})`}
            fill={KIND_COLOR[r.kind] ?? '#178658'}
            stroke="#fbfcf9"
            strokeWidth={0.8}
          />
        );
      })}

      {/* 出口 / 出入口 */}
      {edition.exits.map(([name, x, y, color], i) => (
        <g key={`exit-${i}-${name}`} data-exit={name} transform={`translate(${x} ${y})`}>
          <circle r={11} fill="#ffffff" opacity={0.92} />
          <circle r={8} fill={color} stroke="#ffffff" strokeWidth={1.6} />
          <text x={-12} y={-13} fontSize={13} fontWeight={700} fill="#1f2d2a" stroke="#fbfcf9" strokeWidth={3.2} paintOrder="stroke">
            {name}
          </text>
        </g>
      ))}

      {/* 公开标记：各自引用本图内图例（公共线稿） */}
      {shared &&
        shared.marks.map(([x, y, key], i) => {
          const shape = shared.shapes[key];
          if (!shape) return null;
          return (
            <polyline
              key={`mark-${i}`}
              data-mark={i}
              data-legend-key={key}
              points={pointsAttr(shape)}
              transform={`translate(${x} ${y})`}
              fill="none"
              stroke="#71817b"
              strokeWidth={1.1}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.8}
            />
          );
        })}

      {/* 公开地点点位（同层公开编号） */}
      {edition.rooms.map(([key, name, x, y]) => (
        <g key={`room-${key}`} data-room={key}>
          <circle cx={x} cy={y} r={2.4} fill="#41394a" opacity={0.5} />
          <title>{`${key} ${name}`}</title>
        </g>
      ))}

      {/* 选中条目：有向路段高亮 */}
      {showSeg && highlight?.seg && (() => {
        const [a, b] = highlight.seg.points;
        const color = highlight.seg.kind === 'step-free' ? '#2a69b2' : '#178658';
        const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        return (
          <g data-highlight="segment" data-highlight-side={side} data-kind-of={highlight.seg.kind}>
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#ffd400" strokeWidth={11} strokeLinecap="round" opacity={0.7} />
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color} strokeWidth={4.5} strokeLinecap="round" />
            <circle cx={a[0]} cy={a[1]} r={5} fill={color} stroke="#fff" strokeWidth={1.4} />
            <path d="M0 0 -16 -8 -16 8 Z" transform={`translate(${b[0]} ${b[1]}) rotate(${angle})`} fill={color} stroke="#fff" strokeWidth={1.2} />
          </g>
        );
      })()}

      {/* 选中条目：地点高亮 */}
      {showPlace && highlight?.place && (
        <g data-highlight="place" data-highlight-side={side}>
          <circle cx={highlight.place.x} cy={highlight.place.y} r={13} fill="#ffd400" opacity={0.35} />
          <circle cx={highlight.place.x} cy={highlight.place.y} r={13} fill="none" stroke="#b3261e" strokeWidth={2.4} strokeDasharray="4 3" />
        </g>
      )}
    </svg>
  );
}
