import type { ReactNode } from 'react'
import { formatClock } from './gameInfo'
import './ChessClock.css'

type Side = 'white' | 'black'

type Face = {
  /** Seconds left on this side's clock, or null when the game has no clock */
  seconds: number | null
  /** Seconds this side spent on its last move so far, if the PGN records it */
  spent: number | null
  /** This side lost on time */
  flagged: boolean
  /** The player's name and rating */
  name: ReactNode
  /** Accuracy and the like */
  info: ReactNode
}

type Props = {
  white: Face
  black: Face
  /** The time control's starting time in seconds */
  base: number | null
  toMove: Side
}

/**
 * Both players at the move on the board: accuracy, the clock as it stood,
 * how much of the starting time was left, and what the last move cost.
 * The side to move reads at full strength.
 */
export function ChessClock({ white, black, base, toMove }: Props) {
  return (
    <div className="clock">
      {(['white', 'black'] as const).map((side) => {
        const face = side === 'white' ? white : black
        const left = face.seconds !== null && base ? Math.min(1, Math.max(0, face.seconds / base)) : null
        return (
          <div key={side} className={`clock-half ${side} ${side === toMove ? 'running' : ''}`}>
            <div className="clock-name">{face.name}</div>
            <div className="clock-info">{face.info}</div>
            <div className="clock-row">
              <span className={`clock-time num ${face.flagged || (left !== null && left < 0.1) ? 'low' : ''}`}>
                {face.seconds === null ? '–:––' : formatClock(face.flagged ? 0 : face.seconds)}
              </span>
              {face.flagged ? (
                <span className="clock-spent">lost on time</span>
              ) : (
                face.spent !== null && <span className="clock-spent num">last move {formatSpent(face.spent)}</span>
              )}
            </div>
            {left !== null && (
              <span className="clock-left" role="img" aria-label={`${Math.round(left * 100)}% of the starting time left`}>
                <span style={{ width: `${(face.flagged ? 0 : left) * 100}%` }} />
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function formatSpent(s: number): string {
  return s < 10 ? `${s.toFixed(1)}s` : s < 60 ? `${Math.round(s)}s` : formatClock(s)
}
