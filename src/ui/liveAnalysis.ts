import { useEffect, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import { terminalScore } from '../review/buildReview'
import type { EngineLine, Score } from '../review/types'
import { getEngine } from '../stockfish/shared'

export const LIVE_LINES = 3
/** How deep a live search goes before it stops on its own. */
export const LIVE_DEPTH = 22
/** Shortest gap between two engine updates on screen. */
const MIN_GAP_MS = 100

// Whether a pointer is down anywhere: a drag in progress. Engine updates wait for it.
let held = false
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (held = true), true)
  window.addEventListener('pointerup', () => (held = false), true)
  window.addEventListener('pointercancel', () => (held = false), true)
}

export type Live = {
  fen: string
  /** Depth of the lines shown; null until the first depth arrives (the first call also waits for the network to load) */
  depth: number | null
  lines: EngineLine[]
  /** Checkmate or stalemate: no search runs */
  over: Score | null
  error: string | null
  /** How deep the running search has got, which can be shallower than `depth` while it catches up with a stored result */
  searching?: number | null
  /** The search finished */
  done?: boolean
}

/**
 * Streams Stockfish's top lines for `fen` while `enabled`, the way an
 * analysis board does: anything already known about the position shows at
 * once, then the search deepens in view. Every position change aborts the
 * previous search; the engine answers an abort within milliseconds. Updates
 * reach React at most every MIN_GAP_MS, and not at all while a piece is being
 * dragged, however fast the engine prints.
 * Finished analyses are kept in `memo` so stepping back to a position, or
 * judging a move played from it, doesn't need a new search. `stored` offers
 * an earlier, deeper result for the position (a review's own analysis).
 */
export function useLiveAnalysis(fen: string, enabled: boolean, memo: Map<string, Live>, stored?: (fen: string) => Live | null): Live | null {
  const [live, setLive] = useState<Live | null>(null)
  const storedRef = useRef(stored)
  storedRef.current = stored

  useEffect(() => {
    if (!enabled) return
    const over = terminalScore(fen)
    if (over) {
      setLive({ fen, depth: null, lines: [], over, error: null, done: true })
      return
    }
    const known = memo.get(fen)
    const kept = storedRef.current?.(fen) ?? null
    // Show the deeper of what this screen searched before and what was stored.
    let shown: Live = (known?.depth ?? 0) >= (kept?.depth ?? 0) && known ? known : (kept ?? { fen, depth: null, lines: [], over: null, error: null })
    setLive({ ...shown, searching: 0, done: false })

    let frame = 0
    let pending: Live | null = null
    let shownAt = 0
    const flush = () => {
      frame = 0
      // Hold updates while a piece is being dragged, and space them out otherwise: each one
      // redraws the screen, and a drag or a slide should never wait behind that.
      const wait = held ? 50 : MIN_GAP_MS - (performance.now() - shownAt)
      if (wait > 0) {
        frame = window.setTimeout(flush, wait)
        return
      }
      if (pending) setLive(pending)
      pending = null
      shownAt = performance.now()
    }
    const abort = new AbortController()
    getEngine()
      .analyseLive(fen, {
        multiPv: LIVE_LINES,
        maxDepth: LIVE_DEPTH,
        signal: abort.signal,
        onUpdate: (u) => {
          const prev = memo.get(fen)
          if (!prev?.depth || prev.depth <= u.depth) memo.set(fen, { fen, depth: u.depth, lines: u.lines, over: null, error: null })
          // A deeper result stays on screen until this search catches up; the depth counter climbs either way.
          if (u.depth >= (shown.depth ?? 0)) shown = { fen, depth: u.depth, lines: u.lines, over: null, error: null }
          pending = { ...shown, searching: u.depth, done: false }
          frame ||= window.setTimeout(flush, 0)
        },
      })
      .then(() => {
        clearTimeout(frame)
        setLive((l) => (l?.fen === fen ? { ...(pending ?? l), done: true } : l))
      })
      .catch((e) => {
        if (e instanceof DOMException && e.name === 'AbortError') return
        setLive((l) => ({ ...(l ?? { fen, depth: null, lines: [], over: null }), error: e instanceof Error ? e.message : String(e) }))
      })
    return () => {
      clearTimeout(frame)
      abort.abort()
    }
  }, [fen, enabled, memo])

  return enabled && live?.fen === fen ? live : null
}

// One move from one position, worked out once: a deepening line repeats its
// first moves on every update, and chess.js validates each move it plays.
const stepCache = new Map<string, { san: string; fen: string } | null>()

function stepFrom(fen: string, uci: string): { san: string; fen: string } | null {
  const key = `${fen}|${uci}`
  let hit = stepCache.get(key)
  if (hit === undefined) {
    try {
      const chess = new Chess(fen)
      const san = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san
      hit = { san, fen: chess.fen() }
    } catch {
      hit = null
    }
    if (stepCache.size > 20000) stepCache.clear()
    stepCache.set(key, hit)
  }
  return hit
}

/** "14...Nf6 15.Bg5 h6" style SAN for an engine line, stopping at the first illegal move. */
export function pvToSan(fen: string, pv: string[], max = 12): { san: string; uci: string; label: string }[] {
  const out: { san: string; uci: string; label: string }[] = []
  let at = fen
  for (const uci of pv.slice(0, max)) {
    const [, turn, , , , full] = at.split(' ')
    const step = stepFrom(at, uci)
    if (!step) break
    const label = turn === 'w' ? `${full}.${step.san}` : out.length === 0 ? `${full}...${step.san}` : step.san
    out.push({ san: step.san, uci, label })
    at = step.fen
  }
  return out
}
