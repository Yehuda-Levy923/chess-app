import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatScore } from '../review/format'
import type { Label, Review } from '../review/types'
import { Badge } from './Badge'
import { clockSeries, formatClock, LOW_CLOCK } from './gameInfo'
import { LABEL_TEXT, toneOf } from './labels'
import { San } from './notation'
import './EvalGraph.css'

type Props = {
  /** Null for a game that hasn't been reviewed: only its clocks are drawn */
  review: Review | null
  ply: number
  /** How many plies the game has, for a game with no review to count them from */
  count?: number
  /** Leave out for a landscape that only shows the game */
  onPly?: (ply: number) => void
  /** Move indexes where the middlegame and endgame start, drawn as dividers */
  phases?: { middlegame: number | null; endgame: number | null }
  /** The clock after each ply and the starting time: draws both clocks under the landscape */
  clocks?: number[]
  base?: number | null
  /** A ply to mark besides the current one, e.g. the position a drill was taken from */
  pin?: number | null
  /** Results written onto the game where they were earned: a drill solved (1) or missed (0) at that ply */
  stamps?: { ply: number; score: 0 | 1 }[]
  /** Everything after this ply is covered: a move is being asked for, and the game's own course would answer it */
  cover?: number | null
}

const H = 120
const PAD_Y = 6
const CLOCK_H = 56
const CLOCK_PAD = 5
/** Marks closer than this would sit on top of each other. */
const MARK_GAP_PX = 21
const MARK_RANK: Partial<Record<Label, number>> = { blunder: 5, brilliant: 4, mistake: 3, miss: 3, great: 2 }

/**
 * The game as ground held: White's winning chances rise from the bottom in
 * boxwood, Black's hang from the top in ebony, the woods a Staunton set is
 * made of. Under it, on the same moves, the two clocks run down as two lines
 * with the reading at the current move printed on each. Press and drag
 * anywhere to replay; the key moves sit on the line as their annotation marks.
 */
export const EvalGraph = memo(function EvalGraph({ review, ply, count, onPly, phases, clocks, base, pin = null, stamps, cover = null }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [width, setWidth] = useState(0)
  const dragging = useRef(false)
  const n = review ? review.moves.length : (count ?? clocks?.length ?? 0)
  const W = 1000
  const x = (i: number) => (n === 0 ? 0 : (i / n) * W)
  const y = (wp: number) => PAD_Y + (1 - wp / 100) * (H - 2 * PAD_Y)
  const pct = (i: number) => `${(x(i) / W) * 100}%`

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const ground = useMemo(() => {
    if (!review) return null
    const values = [review.initialWinPercent, ...review.moves.map((m) => m.winPercentAfter)]
    const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    return { line, area: `${line}L${W},${H}L0,${H}Z` }
  }, [review, n])

  // The marks that fit: where two would overlap, the weightier one stays, and the move on the board always does.
  const marks = useMemo(() => {
    if (!review) return []
    const gap = width ? (MARK_GAP_PX / width) * n : 0
    const wanted = review.moves.filter((m) => toneOf(m.label))
    const rank = (p: number, label: Label) => (p === ply ? 9 : (MARK_RANK[label] ?? 1))
    const kept: typeof wanted = []
    for (const m of [...wanted].sort((a, b) => rank(b.ply, b.label) - rank(a.ply, a.label))) {
      if (kept.every((k) => Math.abs(k.ply - m.ply) >= gap)) kept.push(m)
    }
    return kept
  }, [review, ply, width, n])

  const time = useMemo(() => {
    if (!clocks?.length || !base) return null
    const series = clockSeries(clocks.slice(0, n), base)
    // An increment can lift a clock past its start.
    const top = Math.max(base, ...series.white, ...series.black)
    const cy = (seconds: number) => CLOCK_PAD + (1 - seconds / top) * (CLOCK_H - 2 * CLOCK_PAD)
    // A clock only runs on its own side's move, so each line is a run of steps.
    const path = (seconds: number[]) => seconds.map((s, i) => (i === 0 ? `M0,${cy(s).toFixed(1)}` : `H${x(i).toFixed(1)}V${cy(s).toFixed(1)}`)).join('')
    return { series, cy, white: path(series.white), black: path(series.black), low: cy(base * LOW_CLOCK), base }
  }, [clocks, base, n])

  const plyAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect()
    return Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * n)
  }

  const shown = hover ?? null
  const move = review && shown !== null && shown > 0 ? review.moves[shown - 1] : null
  const current = review && ply > 0 ? review.moves[ply - 1] : null
  const moveNo = (p: number) => `${Math.ceil(p / 2)}${p % 2 === 1 ? '.' : '...'}`

  // Full-move numbers along the bottom, every 5 or 10 depending on length.
  const every = n > 120 ? 20 : n > 60 ? 10 : 5
  const ticks: number[] = []
  for (let m = every; m * 2 <= n; m += every) ticks.push(m)

  const phaseList = [
    { name: 'Opening', from: 0 },
    ...(phases?.middlegame ? [{ name: 'Middlegame', from: phases.middlegame }] : []),
    ...(phases?.endgame ? [{ name: 'Endgame', from: phases.endgame }] : []),
  ]

  // The two readings at the current move, kept a line's height apart where the clocks are close.
  const readings = (() => {
    if (!time) return null
    const at = Math.min(ply, time.series.white.length - 1)
    const white = time.series.white[at]
    const black = time.series.black[at]
    let wy = (time.cy(white) / CLOCK_H) * 100
    let by = (time.cy(black) / CLOCK_H) * 100
    const gap = 32
    if (Math.abs(wy - by) < gap) {
      const mid = Math.min(100 - 14 - gap / 2, Math.max(14 + gap / 2, (wy + by) / 2))
      const whiteAbove = white >= black
      wy = mid + (whiteAbove ? -gap / 2 : gap / 2)
      by = mid + (whiteAbove ? gap / 2 : -gap / 2)
    }
    const clampY = (v: number) => Math.min(86, Math.max(14, v))
    return { white, black, wy: clampY(wy), by: clampY(by), left: n > 0 && ply / n > 0.82 }
  })()

  return (
    <div className={`graph ${onPly ? '' : 'still'}`}>
      {review && (
        <div className="graph-phases" aria-hidden>
          {phaseList.map((p, i) => (
            // Each name stays inside its own phase; a short phase shows as much as fits.
            <span key={p.name} className="graph-phase" style={{ left: pct(p.from), maxWidth: `${((phaseList[i + 1]?.from ?? n) - p.from) / Math.max(1, n) * 100}%` }}>
              {p.name}
            </span>
          ))}
        </div>
      )}
      <div
        className={`graph-plot ${time ? 'timed' : ''} ${ground ? '' : 'clocks-only'}`}
        ref={ref}
        role="img"
        aria-label={`${ground ? "White's winning chances by move" : 'Both clocks by move'}${ground && time ? ', with both clocks under them' : ''}.${onPly ? ' Press and drag to replay the game.' : ''}`}
        onPointerDown={(e) => {
          if (!onPly) return
          // Press and drag scrubs through the game.
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          onPly(plyAt(e.clientX))
        }}
        onPointerMove={(e) => {
          const p = plyAt(e.clientX)
          setHover(p)
          if (dragging.current) onPly?.(p)
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onPointerLeave={() => !dragging.current && setHover(null)}
      >
        {ground && review && (
          <div className="graph-eval">
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
              <rect width={W} height={H} fill="var(--graph-black)" />
              <path d={ground.area} fill="var(--graph-white)" />
              <path d={ground.line} fill="none" stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <line x1={0} x2={W} y1={y(50)} y2={y(50)} stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="2 4" />
              {phaseList.slice(1).map((p) => (
                <line key={p.name} x1={x(p.from)} x2={x(p.from)} y1={0} y2={H} stroke="var(--graph-mid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            {/* Marks live outside the stretched SVG so they stay round. */}
            <div className="graph-marks" aria-hidden>
              {marks.map((m) => (
                <span key={m.ply} className={`graph-mark ${m.ply === ply ? 'on' : ''}`} style={{ left: `clamp(10px, ${pct(m.ply)}, calc(100% - 10px))`, top: `${(y(m.winPercentAfter) / H) * 100}%` }}>
                  <Badge label={m.label} size={m.ply === ply ? 24 : 19} />
                </span>
              ))}
              {stamps?.map((s) => (
                <span key={`s${s.ply}`} className={`graph-stamp ${s.score ? 'won' : 'lost'}`} style={{ left: `clamp(10px, ${pct(s.ply)}, calc(100% - 10px))` }}>
                  {s.score}
                </span>
              ))}
            </div>
          </div>
        )}
        {time && readings && (
          <div className="graph-clocks">
            <svg viewBox={`0 0 ${W} ${CLOCK_H}`} preserveAspectRatio="none" aria-hidden>
              {/* Under this line a clock is nearly out. */}
              <rect x={0} width={W} y={time.low} height={CLOCK_H - time.low} className="graph-clock-zone" />
              <line x1={0} x2={W} y1={time.low} y2={time.low} className="graph-clock-low" vectorEffect="non-scaling-stroke" />
              <path d={time.black} className="graph-clock-line black" vectorEffect="non-scaling-stroke" />
              <path d={time.white} className="graph-clock-line white" vectorEffect="non-scaling-stroke" />
            </svg>
            <span className={`graph-reading white ${readings.left ? 'left' : ''} ${readings.white / time.base < LOW_CLOCK ? 'low' : ''}`} style={{ left: pct(ply), top: `${readings.wy}%` }}>
              <i aria-hidden />
              <span className="num">{formatClock(readings.white)}</span>
            </span>
            <span className={`graph-reading black ${readings.left ? 'left' : ''} ${readings.black / time.base < LOW_CLOCK ? 'low' : ''}`} style={{ left: pct(ply), top: `${readings.by}%` }}>
              <i aria-hidden />
              <span className="num">{formatClock(readings.black)}</span>
            </span>
          </div>
        )}
        {cover !== null && <div className="graph-cover" style={{ left: pct(cover) }} aria-hidden />}
        {shown !== null && shown !== ply && <div className="graph-hover" style={{ left: pct(shown) }} aria-hidden />}
        {pin !== null && pin !== ply && <div className="graph-pin" style={{ left: pct(pin) }} aria-hidden />}
        <div className="graph-now" style={{ left: pct(ply) }} aria-hidden />
        {shown !== null && shown > 0 && shown !== ply && (
          <div className="graph-tip" style={{ left: `clamp(90px, ${pct(shown)}, calc(100% - 90px))` }}>
            <span className="num">{moveNo(shown)}</span>
            {move && (
              <>
                <San san={move.san} /> <span className="num">{formatScore(move.scoreAfter)}</span> <span className="dim">{LABEL_TEXT[move.label].name}</span>
              </>
            )}
            {time && (
              <span className="graph-tip-clocks num">
                <i className="white" aria-hidden />
                {formatClock(time.series.white[shown])}
                <i className="black" aria-hidden />
                {formatClock(time.series.black[shown])}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="graph-axis" aria-hidden>
        {ticks.map((m) => (
          <span key={m} style={{ left: pct(m * 2 - 1) }}>
            {m}
          </span>
        ))}
        {ply > 0 && (
          // Kept inside the plot at either end of the game.
          <span className="graph-axis-now" style={{ left: pct(ply), transform: `translateX(${ply / n > 0.9 ? -100 : ply / n < 0.1 ? 0 : -50}%)` }}>
            {moveNo(ply)}
            {current && <San san={current.san} />}
          </span>
        )}
      </div>
    </div>
  )
})
