import { memo, useRef, useState } from 'react'
import { formatScore } from '../review/format'
import type { Review } from '../review/types'
import { Badge } from './Badge'
import { LABEL_TEXT, toneOf } from './labels'
import { San } from './notation'

type Props = {
  review: Review
  ply: number
  onPly: (ply: number) => void
  /** Move indexes where the middlegame and endgame start, drawn as dividers */
  phases?: { middlegame: number | null; endgame: number | null }
}

const H = 120
const PAD_Y = 6

/**
 * The game as ground held: White's winning chances rise from the bottom in
 * boxwood, Black's hang from the top in ebony, the woods a Staunton set is
 * made of. Press and drag anywhere to replay; the key moves sit on the line
 * as their annotation marks.
 */
export const EvalGraph = memo(function EvalGraph({ review, ply, onPly, phases }: Props) {
  const ref = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const dragging = useRef(false)
  const n = review.moves.length
  const W = 1000
  const values = [review.initialWinPercent, ...review.moves.map((m) => m.winPercentAfter)]
  const x = (i: number) => (n === 0 ? 0 : (i / n) * W)
  const y = (wp: number) => PAD_Y + (1 - wp / 100) * (H - 2 * PAD_Y)
  const pct = (i: number) => `${(x(i) / W) * 100}%`

  const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const area = `${line}L${W},${H}L0,${H}Z`

  const plyAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect()
    return Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * n)
  }

  const shown = hover ?? null
  const move = shown !== null && shown > 0 ? review.moves[shown - 1] : null
  const current = ply > 0 ? review.moves[ply - 1] : null

  // Full-move numbers along the bottom, every 5 or 10 depending on length.
  const every = n > 120 ? 20 : n > 60 ? 10 : 5
  const ticks: number[] = []
  for (let m = every; m * 2 <= n; m += every) ticks.push(m)

  const phaseList = [
    { name: 'Opening', from: 0 },
    ...(phases?.middlegame ? [{ name: 'Middlegame', from: phases.middlegame }] : []),
    ...(phases?.endgame ? [{ name: 'Endgame', from: phases.endgame }] : []),
  ]

  return (
    <div className="graph">
      <div className="graph-plot">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="White's winning chances by move. Press and drag to replay the game."
          onPointerDown={(e) => {
            // Press and drag scrubs through the game.
            e.currentTarget.setPointerCapture(e.pointerId)
            dragging.current = true
            onPly(plyAt(e.clientX))
          }}
          onPointerMove={(e) => {
            const p = plyAt(e.clientX)
            setHover(p)
            if (dragging.current) onPly(p)
          }}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
          onPointerLeave={() => !dragging.current && setHover(null)}
        >
          <rect width={W} height={H} fill="var(--graph-black)" />
          <path d={area} fill="var(--graph-white)" />
          <path d={line} fill="none" stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={W} y1={y(50)} y2={y(50)} stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="2 4" />
          {phaseList.slice(1).map((p) => (
            <line key={p.name} x1={x(p.from)} x2={x(p.from)} y1={0} y2={H} stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {shown !== null && shown !== ply && (
            <line x1={x(shown)} x2={x(shown)} y1={0} y2={H} stroke="#fff" strokeOpacity={0.6} strokeWidth={1} vectorEffect="non-scaling-stroke" style={{ mixBlendMode: 'difference' }} />
          )}
        </svg>
        <div className="graph-phases" aria-hidden>
          {phaseList.map((p, i) => (
            // Each name stays inside its own phase; a short phase shows as much as fits.
            <span key={p.name} className="graph-phase" style={{ left: pct(p.from), maxWidth: `${((phaseList[i + 1]?.from ?? n) - p.from) / Math.max(1, n) * 100}%` }}>
              {p.name}
            </span>
          ))}
        </div>
        {/* Marks live outside the stretched SVG so they stay round. */}
        <div className="graph-marks" aria-hidden>
          {review.moves.map((m, i) => {
            if (!toneOf(m.label)) return null
            return (
              <span
                key={m.ply}
                className={`graph-mark ${m.ply === ply ? 'on' : ''}`}
                style={{ left: pct(i + 1), top: `${(y(m.winPercentAfter) / H) * 100}%` }}
              >
                <Badge label={m.label} size={m.ply === ply ? 24 : 17} />
              </span>
            )
          })}
        </div>
        <div className="graph-now" style={{ left: pct(ply) }} aria-hidden />
        {move && (
          <div className="graph-tip" style={{ left: pct(shown!) }}>
            <span className="num">
              {Math.ceil(move.ply / 2)}
              {move.color === 'w' ? '.' : '...'}
            </span>
            <San san={move.san} /> <span className="num">{formatScore(move.scoreAfter)}</span> <span className="dim">{LABEL_TEXT[move.label].name}</span>
          </div>
        )}
      </div>
      <div className="graph-axis" aria-hidden>
        {ticks.map((m) => (
          <span key={m} style={{ left: pct(m * 2 - 1) }}>
            {m}
          </span>
        ))}
        {current && (
          // Kept inside the plot at either end of the game.
          <span className="graph-axis-now" style={{ left: pct(ply), transform: `translateX(${ply / n > 0.9 ? -100 : ply / n < 0.1 ? 0 : -50}%)` }}>
            {Math.ceil(current.ply / 2)}
            {current.color === 'w' ? '.' : '...'}
            <San san={current.san} />
          </span>
        )}
      </div>
    </div>
  )
})
