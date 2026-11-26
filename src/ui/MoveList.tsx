import { memo, useEffect, useMemo, useRef } from 'react'
import type { ReviewedMove } from '../review/types'
import { Badge } from './Badge'
import { GLYPH } from './labels'
import { San } from './notation'

type Props = { moves: ReviewedMove[]; ply: number; onPly: (ply: number) => void }

// Memoised: a live engine update or a clock tick shouldn't redraw eighty moves.
export const MoveList = memo(function MoveList({ moves, ply, onPly }: Props) {
  const ref = useRef<HTMLOListElement>(null)

  useEffect(() => {
    // Measured on the next frame, when layout is already done, rather than forcing it mid-update.
    const frame = requestAnimationFrame(() => scrollToCurrent(ref.current))
    return () => cancelAnimationFrame(frame)
  }, [ply])

  // A think counts as long when it is several times the player's usual move.
  const long = useMemo(() => longThink(moves), [moves])

  const rows: [ReviewedMove, ReviewedMove | undefined][] = []
  for (let i = 0; i < moves.length; i += 2) rows.push([moves[i], moves[i + 1]])

  return (
    <ol className="moves" ref={ref}>
      {rows.map(([w, b], i) => (
        // Only the rows holding the old and the new current move get a changed `current`, so only they redraw.
        <Row key={i} no={i + 1} w={w} b={b} current={ply === w.ply || ply === b?.ply ? ply : 0} long={long} onPly={onPly} />
      ))}
    </ol>
  )
})

/**
 * Brings the current move into view inside the list only. scrollIntoView
 * would scroll the window too, which on a phone drags the board off screen.
 */
export function scrollToCurrent(list: HTMLElement | null) {
  const current = list?.querySelector('.current')
  if (!list || !current) return
  const outer = list.getBoundingClientRect()
  const inner = current.getBoundingClientRect()
  if (inner.top < outer.top) list.scrollTop -= outer.top - inner.top
  else if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom
}

type RowProps = { no: number; w: ReviewedMove; b: ReviewedMove | undefined; current: number; long: number; onPly: (ply: number) => void }

const Row = memo(function Row({ no, w, b, current, long, onPly }: RowProps) {
  const cell = (m: ReviewedMove | undefined) => {
    if (!m) return <span />
    return (
      <button className={`move ${m.ply === current ? 'current' : ''}`} onClick={() => onPly(m.ply)}>
        <span className="move-san">
          <San san={m.san} />
        </span>
        {GLYPH[m.label] && <Badge label={m.label} size={15} />}
        {m.spent != null && <span className={`move-time num ${m.spent >= long ? 'long' : ''}`}>{formatTime(m.spent)}</span>}
      </button>
    )
  }
  return (
    <li>
      <span className="move-no num">{no}</span>
      {cell(w)}
      {cell(b)}
    </li>
  )
})

function formatTime(s: number): string {
  if (s < 10) return `${s.toFixed(1)}s`
  if (s < 60) return `${Math.round(s)}s`
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
}

function longThink(moves: ReviewedMove[]): number {
  const times = moves.map((m) => m.spent).filter((t): t is number => t != null).sort((a, b) => a - b)
  if (times.length < 6) return Infinity
  return Math.max(10, times[Math.floor(times.length / 2)] * 4)
}
