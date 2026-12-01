import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChessComGame } from '../chesscom/api'
import { movesFromPgn } from '../review/buildReview'
import { loadReview } from '../review/cache'
import { phaseStarts } from '../review/phases'
import type { Review } from '../review/types'
import { labelAt, type GameSummary } from '../review/summary'
import { EvalGraph } from './EvalGraph'
import { GameBoard } from './GameBoard'
import { clocksFromPgn, parseTimeControl } from './gameInfo'
import { IconFirst, IconLast, IconNext, IconPrev } from './icons'
import { useBoardKeys } from './keys'
import { playMove } from './sound'
import './GameViewer.css'

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

type Props = {
  game: ChessComGame
  orientation: 'white' | 'black'
  /** When the game has been reviewed, each move shows its classification */
  summary?: GameSummary
}

/**
 * A game you can step through with ← and → without opening the full review.
 * A reviewed game is held by its landscape: drag along it to replay, with both
 * clocks under it. One not reviewed yet is held by its clocks. Starts on the
 * final position.
 */
export function GameViewer({ game, orientation, summary }: Props) {
  const moves = useMemo(() => {
    try {
      return movesFromPgn(game.pgn)
    } catch {
      return []
    }
  }, [game.pgn])
  const [ply, setPly] = useState(moves.length)
  const ref = useRef<HTMLDivElement>(null)

  const [review, setReview] = useState<Review | null>(null)
  const depth = summary?.depth
  useEffect(() => {
    if (depth === undefined) return
    let live = true
    loadReview(game.uuid, depth).then((r) => live && setReview(r ?? null))
    return () => {
      live = false
    }
  }, [game.uuid, depth])
  const clocks = useMemo(() => clocksFromPgn(game.pgn), [game.pgn])
  const phases = useMemo(() => (review ? phaseStarts(review) : undefined), [review])
  // A cached review from before a move was added or dropped wouldn't line up with the board.
  const graphed = review?.moves.length === moves.length ? review : null
  const base = parseTimeControl(game.timeControl)?.base ?? null
  // A game not reviewed yet still has its clocks, so it is held by those alone.
  const clocksOnly = !summary && clocks.length > 0 && base !== null
  const held = graphed !== null || clocksOnly

  const go = (p: number) => setPly(Math.max(0, Math.min(moves.length, p)))
  const forward = () => {
    if (ply >= moves.length) return
    playMove(moves[ply].san)
    go(ply + 1)
  }
  useBoardKeys(ref, { back: () => go(ply - 1), forward, first: () => go(0), last: () => go(moves.length) })

  const move = ply > 0 ? moves[ply - 1] : null
  const label = move && summary && ply - 1 < summary.labels.length ? labelAt(summary, ply - 1) : null
  const moveText = move ? `${Math.ceil(ply / 2)}.${ply % 2 === 0 ? '..' : ''} ${move.san}` : 'Start'

  return (
    <div className="viewer" ref={ref}>
      <GameBoard
        fen={move?.after ?? START_FEN}
        orientation={orientation}
        lastMove={move ? [move.from, move.to] : null}
        mark={move && label ? { square: move.to, label } : null}
      />
      {/* The landscape's room is kept while a review loads, so the page doesn't jump when it arrives. */}
      {graphed ? (
        <EvalGraph review={graphed} ply={ply} onPly={go} phases={phases} clocks={clocks} base={base} />
      ) : clocksOnly ? (
        <EvalGraph review={null} count={moves.length} ply={ply} onPly={go} clocks={clocks} base={base} />
      ) : (
        summary && <div className="viewer-graph-wait" />
      )}
      <div className={`viewer-bar ${held ? 'with-graph' : ''}`}>
        <button className="btn nav-step" onClick={() => go(0)} disabled={ply === 0} title="First move (Home)" aria-label="First move">
          <IconFirst size={16} />
        </button>
        <button className="btn nav-step" onClick={() => go(ply - 1)} disabled={ply === 0} title="Previous move (←)" aria-label="Previous move">
          <IconPrev size={16} />
        </button>
        <span className="viewer-move num" aria-live="polite">
          {moveText}
        </span>
        <button className="btn nav-step" onClick={forward} disabled={ply === moves.length} title="Next move (→)" aria-label="Next move">
          <IconNext size={16} />
        </button>
        <button className="btn nav-step" onClick={() => go(moves.length)} disabled={ply === moves.length} title="Last move (End)" aria-label="Last move">
          <IconLast size={16} />
        </button>
      </div>
    </div>
  )
}
