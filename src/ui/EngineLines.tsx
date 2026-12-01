import { memo, useMemo } from 'react'
import { formatScore } from '../review/format'
import { winPercent } from '../review/accuracy'
import { LIVE_DEPTH, LIVE_LINES, pvToSan, type Live } from './liveAnalysis'
import { San } from './notation'
import './EngineLines.css'

type Props = {
  live: Live | null
  /** The lines are kept out of sight: a move is being asked for, and they would answer it */
  covered?: boolean
  enabled: boolean
  onToggle: (on: boolean) => void
  /** Plays the line up to and including move `upTo` (0-based) */
  onPlayLine: (uciMoves: string[]) => void
}

// Memoised, and the lines are turned into notation once per engine update rather than on every render.
export const EngineLines = memo(function EngineLines({ live: latest, covered, enabled, onToggle, onPlayLine }: Props) {
  const live = covered ? null : latest
  const sans = useMemo(() => (live ? live.lines.map((line) => pvToSan(live.fen, line.pv)) : []), [live])
  const status = !enabled
    ? 'Off'
    : covered
      ? 'Covered until the answer'
      : live?.over
        ? live.over.kind === 'over' && live.over.result === '1/2-1/2'
          ? 'Stalemate'
          : 'Checkmate'
        : live?.error
          ? 'Engine stopped'
          : live?.depth
            ? live.done
              ? `Depth ${live.depth}`
              : `Depth ${live.depth} of ${LIVE_DEPTH}`
            : 'Starting'

  return (
    <section className="engine" aria-label="Engine lines">
      <header className="engine-head">
        <label className="switch">
          <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
          <span className="switch-track" aria-hidden />
          Stockfish
        </label>
        <span className="engine-status num">{status}</span>
        {/* How far the running search has got; it empties once the search is done. */}
        {enabled && live && !live.over && !live.done && (
          <span className="engine-progress" aria-hidden>
            <span style={{ width: `${((live.searching ?? 0) / LIVE_DEPTH) * 100}%` }} />
          </span>
        )}
      </header>
      {/* A finished game keeps the lines' room, so the moves under them don't jump. */}
      {enabled && live?.over && <p className="engine-lines engine-over">{live.over.kind === 'over' && live.over.result !== '1/2-1/2' ? `${live.over.result === '1-0' ? 'White' : 'Black'} has won.` : 'The game is drawn.'}</p>}
      {enabled && !live?.over && (
        <ol className="engine-lines">
          {Array.from({ length: LIVE_LINES }, (_, i) => {
            const line = live?.lines[i]
            if (!line) return <li key={i} className="engine-line pending" aria-hidden />
            const moves = sans[i]
            const ahead = winPercent(line.score) >= 50 ? 'white' : 'black'
            return (
              <li key={i} className="engine-line">
                <span className={`engine-eval num ${ahead}`}>{formatScore(line.score)}</span>
                <span className="engine-pv">
                  {moves.map((m, j) => (
                    <button
                      key={j}
                      className="pv-move"
                      onClick={() => onPlayLine(moves.slice(0, j + 1).map((x) => x.uci))}
                      title="Play this line to here"
                    >
                      <San san={m.label} />
                    </button>
                  ))}
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
})
