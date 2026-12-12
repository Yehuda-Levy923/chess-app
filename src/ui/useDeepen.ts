import { useEffect, useRef, useState } from 'react'
import type { ChessComGame } from '../chesscom/api'
import { saveReview } from '../review/cache'
import { deepenReview } from '../review/deepen'
import type { Label, Review } from '../review/types'
import type { Live } from './liveAnalysis'

// While you sit on a move, the live engine keeps searching past the depth the
// review used. When it gets deeper, the review is rebuilt with that search, so
// labels, notes and accuracy follow the better evaluation. Rebuilding takes a
// few hundred milliseconds on the main thread, so it never runs while you're
// moving around: only once the search has settled for SETTLE_MS, or after you
// leave the move, and then in idle time so it can't stall a key press.

const SETTLE_MS = 2500

/** Runs `fn` when the browser is idle (or within a second at the latest). */
function whenIdle(fn: () => void) {
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  if (ric) ric(fn, { timeout: 1000 })
  else setTimeout(fn, 50)
}

export type LabelChange = { ply: number; san: string; from: Label; to: Label }

/** What the last rebuild changed, shown on the position it came from. */
export type Deepening = { ply: number; depth: number; changes: LabelChange[] }

type Args = {
  game: Pick<ChessComGame, 'uuid' | 'pgn' | 'timeControl'>
  review: Review | null
  setReview: (r: Review) => void
  /** The main-line position on the board */
  ply: number
  /** Live analysis of that position, or null in a variation or retry */
  live: Live | null
  /** Called once on leaving the screen if anything was saved, e.g. to refresh summaries */
  onSaved?: () => void
}

export function useDeepen({ game, review, setReview, ply, live, onSaved }: Args): Deepening | null {
  const [note, setNote] = useState<Deepening | null>(null)
  const reviewRef = useRef(review)
  reviewRef.current = review
  // Deeper searches waiting to be applied, by position.
  const pending = useRef(new Map<number, Live>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idleQueued = useRef(false)
  const saving = useRef<Promise<void> | null>(null)
  const latest = useRef({ game, setReview, onSaved })
  latest.current = { game, setReview, onSaved }

  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    idleQueued.current = false
    const todo = [...pending.current]
    pending.current.clear()
    let current = reviewRef.current
    if (!current || todo.length === 0) return
    let lastNote: Deepening | null = null
    for (const [ply, live] of todo) {
      if (live.depth === null) continue
      const after = deepenReview(latest.current.game, current, ply, { fen: live.fen, depth: live.depth, lines: live.lines })
      if (!after) continue
      // The position decides the move into it and the move out of it.
      const changes: LabelChange[] = []
      for (const i of [ply - 1, ply]) {
        const a = current.moves[i]
        const b = after.moves[i]
        if (a && b && a.label !== b.label) changes.push({ ply: i + 1, san: a.san, from: a.label, to: b.label })
      }
      current = after
      if (changes.length) lastNote = { ply, depth: live.depth, changes }
    }
    if (current === reviewRef.current) return
    const saved = current
    reviewRef.current = saved
    latest.current.setReview(saved)
    saving.current = (saving.current ?? Promise.resolve()).then(() => saveReview(saved)).catch((e) => console.error(e))
    if (lastNote) setNote(lastNote)
  }

  const flushSoon = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (idleQueued.current || pending.current.size === 0) return
    idleQueued.current = true
    whenIdle(flush)
  }

  // A deeper result for the position on the board: apply once the search settles.
  useEffect(() => {
    const stored = review?.analyses?.[ply]
    if (!live || live.depth === null || !stored || live.depth <= stored.depth) return
    pending.current.set(ply, live)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flushSoon, SETTLE_MS)
    // flushSoon reads refs only, so it isn't a dependency.
  }, [live, ply, review])

  // Leaving the move (or a variation starting) applies what's waiting, in idle time.
  useEffect(() => () => flushSoon(), [ply, live === null])

  // Leaving the screen: apply and save, then tell the rest of the app.
  useEffect(
    () => () => {
      whenIdle(() => {
        flush()
        saving.current?.then(() => latest.current.onSaved?.())
      })
    },
    [],
  )

  return note
}
