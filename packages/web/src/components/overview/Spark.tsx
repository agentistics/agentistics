/** The period in one stroke, for a StatCard's control row. One flat tint under the line. */
export function Spark({ data, color }: { data: readonly number[]; color: string }) {
  if (data.length < 2) return null
  const max = Math.max(1, ...data)
  const pts = data.map((v, i) => [(i / (data.length - 1)) * 200, 38 - (v / max) * 34] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
  return (
    <span className="ag-stat-spark">
      <svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden>
        <path d={`${line}L200 40L0 40Z`} fill={color} fillOpacity={0.12} />
        <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  )
}
