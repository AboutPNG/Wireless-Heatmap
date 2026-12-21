// Small D3-backed charts (scales/paths from D3, rendered as React SVG).
import * as d3 from "d3";

export function Histogram({ data, unit, width = 300 }: { data: { label: string; value: number; color: string }[]; unit: string; width?: number }) {
  const rowH = 18;
  const max = Math.max(1e-9, ...data.map((d) => d.value));
  const x = d3.scaleLinear().domain([0, max]).range([0, width - 150]);
  return (
    <svg className="chart" width="100%" viewBox={`0 0 ${width} ${data.length * rowH + 4}`} role="img" aria-label="histogram">
      {data.map((d, i) => (
        <g key={d.label} transform={`translate(0,${i * rowH + 2})`}>
          <text x={0} y={12} className="axis-label">{d.label}</text>
          <rect x={96} y={2} width={Math.max(0, x(d.value))} height={rowH - 6} fill={d.color} rx={2} />
          <text x={100 + x(d.value)} y={12} className="axis-label">{d.value.toFixed(unit === "%" ? 1 : 0)}{unit}</text>
        </g>
      ))}
    </svg>
  );
}

export function LineChart({ series, markers = [], yLabel, xLabel, refY, width = 320, height = 170 }: {
  series: { name: string; color: string; points: [number, number][] }[]; markers?: { x: number; label: string }[];
  yLabel?: string; xLabel?: string; refY?: number; width?: number; height?: number;
}) {
  const m = { l: 34, r: 8, t: 8, b: 22 };
  const all = series.flatMap((s) => s.points);
  if (!all.length) return null;
  const x = d3.scaleLinear().domain(d3.extent(all, (p) => p[0]) as [number, number]).range([m.l, width - m.r]);
  const ylo = Math.min(d3.min(all, (p) => p[1])!, refY ?? Infinity) - 3;
  const yhi = Math.max(d3.max(all, (p) => p[1])!, refY ?? -Infinity) + 3;
  const y = d3.scaleLinear().domain([ylo, yhi]).nice().range([height - m.b, m.t]);
  const line = d3.line<[number, number]>().x((p) => x(p[0])).y((p) => y(p[1]));
  return (
    <svg className="chart" width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="line chart">
      {y.ticks(5).map((t) => (
        <g key={t}><line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} className="gridline" /><text x={m.l - 4} y={y(t) + 3} textAnchor="end" className="axis-label">{t}</text></g>
      ))}
      {x.ticks(6).map((t) => <text key={t} x={x(t)} y={height - 6} textAnchor="middle" className="axis-label">{t}</text>)}
      {refY !== undefined && <line x1={m.l} x2={width - m.r} y1={y(refY)} y2={y(refY)} stroke="#dc2626" strokeDasharray="4 3" />}
      {markers.map((mk, i) => <line key={i} x1={x(mk.x)} x2={x(mk.x)} y1={m.t} y2={height - m.b} stroke="#f59e0b" strokeDasharray="2 2" />)}
      {series.map((s) => <path key={s.name} d={line(s.points) ?? ""} fill="none" stroke={s.color} strokeWidth={1.6} />)}
      {yLabel && <text x={4} y={m.t + 8} className="axis-label">{yLabel}</text>}
      {xLabel && <text x={width - m.r} y={height - 6} textAnchor="end" className="axis-label">{xLabel}</text>}
      <g transform={`translate(${m.l + 6},${m.t + 4})`}>
        {series.map((s, i) => <g key={s.name} transform={`translate(${i * 110},0)`}><rect width={10} height={3} y={4} fill={s.color} /><text x={14} y={9} className="axis-label">{s.name}</text></g>)}
      </g>
    </svg>
  );
}

export function PolarPattern({ values, title, size = 200, mode }: { values: number[]; title: string; size?: number; mode: "h" | "v" }) {
  const r = size / 2 - 18;
  const maxAtt = 30;
  const rr = d3.scaleLinear().domain([maxAtt, 0]).range([0, r]).clamp(true);
  // h: index = azimuth clockwise from boresight (drawn with 0° to the right).
  // v: index = elevation + 90 (0 = nadir); drawn as a side view with the horizon horizontal.
  const pts = values.map((att, i) => {
    const ang = mode === "h" ? (i * Math.PI) / 180 : ((i - 90) * Math.PI) / 180;
    const rad = rr(att);
    return [size / 2 + rad * Math.cos(ang), size / 2 + (mode === "h" ? rad * Math.sin(ang) : -rad * Math.sin(ang))] as [number, number];
  });
  const mirrored = mode === "v" ? values.map((att, i) => {
    const ang = ((i - 90) * Math.PI) / 180;
    const rad = rr(att);
    return [size / 2 - rad * Math.cos(ang), size / 2 - rad * Math.sin(ang)] as [number, number];
  }).reverse() : [];
  const path = d3.line().curve(d3.curveLinearClosed)([...pts, ...mirrored]) ?? "";
  return (
    <figure className="polar">
      <svg width={size} height={size} role="img" aria-label={title}>
        {[0, 10, 20, 30].map((a) => <circle key={a} cx={size / 2} cy={size / 2} r={rr(a)} className="gridline" fill="none" />)}
        <line x1={size / 2 - r} x2={size / 2 + r} y1={size / 2} y2={size / 2} className="gridline" />
        <line y1={size / 2 - r} y2={size / 2 + r} x1={size / 2} x2={size / 2} className="gridline" />
        <path d={path} fill="rgba(255,106,0,0.25)" stroke="#ff6a00" strokeWidth={1.5} />
        {[0, 10, 20].map((a) => <text key={a} x={size / 2 + 2} y={size / 2 - rr(a) + 10} className="axis-label">-{a}</text>)}
        <text x={size - 14} y={size / 2 - 3} className="axis-label">{mode === "h" ? "0°" : "horizon"}</text>
        {mode === "v" && <text x={size / 2 + 3} y={size - 4} className="axis-label">nadir</text>}
      </svg>
      <figcaption>{title}</figcaption>
    </figure>
  );
}

export function Bars({ data, unit = "", height = 160, width = 420, threshold }: { data: { label: string; value: number; color?: string }[]; unit?: string; height?: number; width?: number; threshold?: number }) {
  const m = { l: 30, r: 6, t: 6, b: 46 };
  if (!data.length) return <p className="muted small">No data</p>;
  const x = d3.scaleBand().domain(data.map((d) => d.label)).range([m.l, width - m.r]).padding(0.2);
  const y = d3.scaleLinear().domain([0, Math.max(threshold ?? 0, d3.max(data, (d) => d.value) ?? 1)]).nice().range([height - m.b, m.t]);
  return (
    <svg className="chart" width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="bar chart">
      {y.ticks(4).map((t) => <g key={t}><line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} className="gridline" /><text x={m.l - 3} y={y(t) + 3} textAnchor="end" className="axis-label">{t}{unit}</text></g>)}
      {threshold !== undefined && <line x1={m.l} x2={width - m.r} y1={y(threshold)} y2={y(threshold)} stroke="#dc2626" strokeDasharray="4 3" />}
      {data.map((d) => (
        <g key={d.label}>
          <rect x={x(d.label)} y={y(d.value)} width={x.bandwidth()} height={height - m.b - y(d.value)} fill={d.color ?? "#ff6a00"} rx={2}>
            <title>{`${d.label}: ${d.value.toFixed(1)}${unit}`}</title>
          </rect>
          <text transform={`translate(${(x(d.label) ?? 0) + x.bandwidth() / 2},${height - m.b + 6}) rotate(45)`} className="axis-label">{d.label}</text>
        </g>
      ))}
    </svg>
  );
}
