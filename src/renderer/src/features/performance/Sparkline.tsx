import { useId } from 'react'
import type { Severity } from './presentation'

interface SparklineProps {
  values: number[]
  level: Severity
  max?: number
}

/**
 * Renders a crisp lightweight SVG sparkline trend chart for recent telemetry readings.
 * @param props Numeric history samples (0-100), severity tone, and optional upper bound.
 * @returns An SVG sparkline or null when fewer than two points exist.
 */
export function Sparkline({ values, level, max = 100 }: SparklineProps) {
  const gradientId = useId()
  if (values.length < 2) return null

  const width = 160
  const height = 28
  const padY = 2
  const ceiling = Math.max(max, ...values, 1)
  const stepX = width / Math.max(1, values.length - 1)
  const points = values.map((val, index) => {
    const x = Number((index * stepX).toFixed(2))
    const clamped = Math.max(0, Math.min(ceiling, val))
    const y = Number((height - padY - (clamped / ceiling) * (height - padY * 2)).toFixed(2))
    return `${x},${y}`
  })
  const linePath = `M ${points.join(' L ')}`
  const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`

  return (
    <svg
      className={`performance-sparkline ${level}`}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradientId})`} />
      <path d={linePath} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
