import * as React from 'react';
import { Space, Typography } from 'antd';
import type { VscodeThemePalette } from '../theme';

const { Text } = Typography;

export type ChartSeries = {
  id: string;
  label: string;
  color: string;
  values: (number | null)[];
};

export interface GatewayUsageChartProps {
  title: string;
  labels: string[];
  series: ChartSeries[];
  palette: VscodeThemePalette;
  height?: number;
  valueFormatter?: (n: number) => string;
}

function seriesDash(id: string): string | undefined {
  if (id === 'output') { return '7 4'; }
  if (id === 'cacheRead') { return '2 4'; }
  if (id === 'cacheCreate') { return '8 3 2 3'; }
  return undefined;
}

function smoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) {
    return '';
  }
  if (points.length === 1) {
    return `M ${points[0].x} ${points[0].y}`;
  }
  return points.slice(1).reduce((path, point, index) => {
    const previous = points[index];
    const midX = (previous.x + point.x) / 2;
    return `${path} C ${midX} ${previous.y}, ${midX} ${point.y}, ${point.x} ${point.y}`;
  }, `M ${points[0].x} ${points[0].y}`);
}

function niceMax(max: number): number {
  if (max <= 0) {
    return 1;
  }
  const magnitude = Math.pow(10, Math.floor(Math.log10(max)));
  const normalized = max / magnitude;
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return nice * magnitude;
}

/** Responsive history with a shared pointer and keyboard readout. */
export function GatewayUsageChart({
  title,
  labels,
  series,
  palette,
  height = 220,
  valueFormatter = (n) => String(Math.round(n)),
}: GatewayUsageChartProps) {
  const chartId = React.useId().replace(/:/g, '');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [width, setWidth] = React.useState(640);
  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) { return; }
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(220, Math.round(entry.contentRect.width)));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const hoverIndex = selected !== null && selected < labels.length ? selected : null;
  const padL = 58;
  const padR = 26;
  const padT = 12;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const bucketCount = Math.max(labels.length, 1);
  const xStep = bucketCount > 1 ? innerW / (bucketCount - 1) : 0;
  const seriesMax = Math.max(...series.flatMap((item) => item.values.filter(value => value !== null)), 0);
  const ymax = niceMax(seriesMax);
  const ticks = series[0]?.id === 'requests' && ymax < 4 ? ymax : 4;
  const labelStep = Math.max(1, Math.ceil((bucketCount - 1) / Math.max(1, Math.floor(innerW / 68))));
  const selectBucket = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!xStep) { return; }
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    setSelected(Math.max(0, Math.min(bucketCount - 1, Math.round((x - padL) / xStep))));
  };

  const lineX =
    hoverIndex !== null && bucketCount > 1
      ? padL + xStep * hoverIndex
      : null;

  return (
    <div>
      <div
        ref={containerRef}
        style={{ minWidth: 0 }}
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%" height={height}
          style={{ display: 'block', cursor: 'crosshair' }}
          role="slider" tabIndex={0}
          aria-label={title}
          aria-valuemin={1} aria-valuemax={bucketCount}
          aria-valuenow={(hoverIndex ?? bucketCount - 1) + 1}
          aria-valuetext={labels[hoverIndex ?? bucketCount - 1]}
          onPointerMove={selectBucket} onPointerDown={selectBucket}
          onPointerLeave={() => setSelected(null)}
          onFocus={() => setSelected(bucketCount - 1)}
          onBlur={() => setSelected(null)}
          onKeyDown={(e) => {
            const index = hoverIndex ?? bucketCount - 1;
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              setSelected(Math.max(0, Math.min(bucketCount - 1, index + (e.key === 'ArrowLeft' ? -1 : 1))));
            }
          }}
        >
          {Array.from({ length: ticks + 1 }, (_, n) => {
            const tick = n / ticks;
            const y = padT + innerH * (1 - tick);
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke={palette.panelBorder}
                  strokeDasharray={tick === 0 ? undefined : '4 5'}
                />
                <text
                  x={padL - 9}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={13}
                  fill={palette.descriptionForeground}
                >
                  {valueFormatter(ymax * tick)}
                </text>
              </g>
            );
          })}
          {labels.map((label, bucketIndex) => {
            const centerX = bucketCount > 1 ? padL + xStep * bucketIndex : padL + innerW / 2;
            return (
              <g key={`${label}-${bucketIndex}`}>
                {(bucketIndex % labelStep === 0 && (bucketCount - 1 - bucketIndex) * xStep >= 55) || bucketIndex === labels.length - 1 ? (
                  <text
                    x={centerX}
                    y={height - 14}
                    textAnchor="middle"
                    fontSize={13}
                    fill={palette.descriptionForeground}
                  >
                    {label}
                  </text>
                ) : null}
              </g>
            );
          })}
          {series.map((item) => {
            // Unknown costs break the line. A reported zero is still a real point.
            const segments: { x: number; y: number; index: number }[][] = [];
            item.values.forEach((value, index) => {
              if (value === null) { return; }
              if (!index || item.values[index - 1] === null) { segments.push([]); }
              segments[segments.length - 1].push({
                index,
                x: bucketCount > 1 ? padL + xStep * index : padL + innerW / 2,
                y: padT + innerH * (1 - value / ymax),
              });
            });
            const paths = segments.map(smoothPath);
            const areaPath = segments.map((points, i) => points.length > 1
              ? `${paths[i]} L ${points[points.length - 1].x} ${padT + innerH} L ${points[0].x} ${padT + innerH} Z`
              : ''
            ).join(' ');
            return (
              <g key={item.id}>
                <defs>
                  <linearGradient id={`${chartId}-${item.id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={item.color} stopOpacity="0.11" />
                    <stop offset="100%" stopColor={item.color} stopOpacity="0" />
                  </linearGradient>
                </defs>
                {areaPath ? <path d={areaPath} fill={`url(#${chartId}-${item.id})`} /> : null}
                <path
                  d={paths.join(' ')}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={2}
                  strokeDasharray={seriesDash(item.id)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {segments.map(points => points.map(point => (
                  <circle
                    key={point.index}
                    cx={point.x}
                    cy={point.y}
                    r={hoverIndex === point.index ? 5 : labels.length <= 12 || points.length === 1 ? 3 : 0}
                    fill={item.color}
                    stroke={palette.editorBackground}
                    strokeWidth={1.5}
                  />
                )))}
              </g>
            );
          })}
          {/* Crosshair */}
          {lineX !== null ? (
            <line
              x1={lineX}
              x2={lineX}
              y1={padT}
              y2={padT + innerH}
              stroke={palette.editorForeground}
              strokeWidth={1}
              strokeDasharray="4 3"
              opacity={0.55}
            />
          ) : null}
        </svg>

        <Space size={[18, 6]} wrap aria-live="polite" style={{ minHeight: 28 }}>
          {hoverIndex !== null && <Text strong>{labels[hoverIndex]}</Text>}
          {series.map((item) => (
            <Space key={item.id} size={6}>
              <svg width="25" height="10" aria-hidden>
                <path d="M1 5H24" stroke={item.color} strokeWidth={2} strokeDasharray={seriesDash(item.id)} strokeLinecap="round" />
              </svg>
              <Text>{item.label}</Text>
              {hoverIndex !== null && <Text strong>{item.values[hoverIndex] === null ? '—' : valueFormatter(item.values[hoverIndex])}</Text>}
            </Space>
          ))}
        </Space>
      </div>
    </div>
  );
}
