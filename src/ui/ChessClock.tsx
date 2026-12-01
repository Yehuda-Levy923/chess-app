import type { ReactNode } from 'react'
import { formatClock, LOW_CLOCK } from './gameInfo'
import './ChessClock.css'

type Side = 'white' | 'black'

export type ClockFace = {
  /** Seconds showing on this side's clock, or null when the game has no clock */
  seconds: number | null
  /** Seconds this side spent on its last move so far, if known */
  spent: number | null
  /** This side lost on time */
  flagged: boolean
  /** Whose face it is, and the figures that go with the player (accuracy and the like) */
  info: ReactNode
}

type Props = {
  white: ClockFace
  black: ClockFace
  /** The time control's starting time in seconds; null for a clock that counts up */
  base: number | null
  /** The side whose clock is running, or null when neither is (the game is over) */
  toMove: Side | null
}

/**
 * A tournament clock: two faces in one case, the time the large figure on
 * each. The running side's face is lit ivory and the other is dark, the way
 * one side of a real clock is live at a time; a fallen flag stays down.
 */
export function ChessClock({ white, black, base, toMove }: Props) {
  return (
    <div className="clock">
      {(['white', 'black'] as const).map((side) => {
        const face = side === 'white' ? white : black
        const left = face.seconds !== null && base ? Math.min(1, Math.max(0, face.seconds / base)) : null
        const low = face.flagged || (left !== null && left < LOW_CLOCK)
        return (
          <div key={side} className={`clock-half ${side}`}>
            <div className="clock-info">{face.info}</div>
            <div className={`clock-face ${side === toMove ? 'running' : ''} ${low ? 'low' : ''} ${face.flagged ? 'flagged' : ''}`}>
              <span className="clock-time num">{face.seconds === null ? '–:––' : formatClock(face.flagged ? 0 : face.seconds)}</span>
              <span className="clock-flag" aria-hidden />
              {left !== null && (
                <span className="clock-left" role="img" aria-label={`${Math.round(left * 100)}% of the starting time left`}>
                  <span style={{ width: `${(face.flagged ? 0 : left) * 100}%` }} />
                </span>
              )}
            </div>
            <div className="clock-spent num">{face.flagged ? 'flag fell' : face.spent !== null ? `last move ${formatSpent(face.spent)}` : ''}</div>
          </div>
        )
      })}
    </div>
  )
}

function formatSpent(s: number): string {
  return s < 10 ? `${s.toFixed(1)}s` : s < 60 ? `${Math.round(s)}s` : formatClock(s)
}
