import { useState } from 'react'
import type { GameFacts } from '../insights/facts'
import { clockTargets, type ClockTargets } from '../insights/clockTargets'
import { clockUse } from '../insights/stats'
import { BarChart } from './charts'
import { ChessClock } from './ChessClock'
import { derived } from './derived'
import type { Drill } from './GamesDrawer'
import { PerfRows } from './PerfRows'
import { clockAdvice, secs } from './technique'

type Props = {
  /** Games of one time control; clocks of different lengths don't average into anything */
  games: GameFacts[]
  timeClass: string
  onDrill: (d: Drill) => void
}

const LOWEST = [
  { key: 'half', label: 'Never under half', lo: 0.5, hi: Infinity },
  { key: '25', label: 'Lowest 25–50%', lo: 0.25, hi: 0.5 },
  { key: '10', label: 'Lowest 10–25%', lo: 0.1, hi: 0.25 },
  { key: '5', label: 'Lowest 5–10%', lo: 0.05, hi: 0.1 },
  { key: '0', label: 'Under 5%', lo: -Infinity, hi: 0.05 },
]

/** How low your clock got and what that did to your results. */
export function InsightsClock({ games, timeClass, onDrill }: Props) {
  // The move the two clock faces are read at; until one is pointed at, the move the advice is about.
  const [pointed, setPointed] = useState<number | null>(null)
  const { timed, c, targets } = derived(games, `clock:${timeClass}`, () => {
    const timed = games.filter((g) => g.clock && g.clock.base > 0 && g.clock.lowest !== null)
    return { timed, c: clockUse(timed), targets: clockTargets(timed).find((t) => t.timeClass === timeClass) ?? null }
  })
  if (timed.length === 0) return <p className="dim">These games have no clock data.</p>

  const flagged = timed.filter((g) => g.outcome === 'lost' && g.how === 'timeout')
  const flaggedThem = timed.filter((g) => g.outcome === 'won' && g.how === 'timeout')
  const cap = timeClass[0].toUpperCase() + timeClass.slice(1)
  const advice = targets ? clockAdvice(targets) : null
  // Only a move both lines reach can be put on the two faces.
  const readable = targets?.checkpoints.filter((c) => c.medianLeftWon !== null && c.medianLeftFlagged !== null) ?? []
  const shown = readable.find((c) => c.move === pointed) ?? readable.find((c) => c.move === advice?.move) ?? null

  return (
    <div className="insights-grid">
      <div className="insights-col">
        <h2>{cap}: your result by how low your clock got</h2>
        <PerfRows
          onDrill={onDrill}
          drillTitle={(g) => `${cap}, clock ${g.label.toLowerCase()}`}
          groups={LOWEST.map((b) => ({
            key: b.key,
            label: b.label,
            facts: timed.filter((g) => g.clock!.lowest! >= b.lo && g.clock!.lowest! < b.hi),
          }))}
        />
        <p className="clock-flags">
          You ran out of time in{' '}
          <button className="link-button" onClick={() => onDrill({ title: `${cap}, lost on time`, games: flagged })}>
            <span className="num">{flagged.length.toLocaleString()}</span> games
          </button>{' '}
          and flagged your opponent in{' '}
          <button className="link-button" onClick={() => onDrill({ title: `${cap}, won on time`, games: flaggedThem })}>
            <span className="num">{flaggedThem.length.toLocaleString()}</span>
          </button>
          .
        </p>
      </div>
      <div className="insights-col">
        {targets && (
          <>
            <h2>
              {cap} {targets.base >= 60 ? targets.base / 60 : `${targets.base}s`}+{targets.increment}: seconds left, wins against time losses
            </h2>
            {advice && shown && (
              <>
                {/* The two clocks side by side: at the move where they differ most, or the one pointed at on the chart. */}
                <ChessClock
                  base={targets.base}
                  toMove="white"
                  white={{ seconds: shown.medianLeftWon!, spent: null, flagged: false, info: `After move ${shown.move}, in games you won` }}
                  black={{ seconds: shown.medianLeftFlagged!, spent: null, flagged: false, info: 'In games you lost on time' }}
                />
                <p className="technique-lead">
                  Reach move {advice.move} with about {secs(advice.won)} left.
                </p>
              </>
            )}
            <ClockRundown targets={targets} target={advice?.move ?? null} at={shown?.move ?? null} canPoint={readable.map((c) => c.move)} onPoint={setPointed} />
          </>
        )}
        <h2>{cap}: time spent per move, as a share of the starting clock</h2>
        <BarChart
          format={(v) => `${(v * 100).toFixed(1)}%`}
          bars={c.spentByMove.map((b) => ({ key: b.label, label: `Moves ${b.label}`, value: b.share ?? 0, tip: <span className="dim">average per move</span> }))}
        />
      </div>
    </div>
  )
}

/**
 * Your clock running down over a game: the median seconds left after moves
 * 20, 30 and 40, in the games you won and in the ones you lost on time. The
 * brass ring is the reading to aim for. Pointing at a move, or pressing it,
 * sets the two clock faces above to that move.
 */
function ClockRundown({
  targets,
  target,
  at,
  canPoint,
  onPoint,
}: {
  targets: ClockTargets
  target: number | null
  at: number | null
  canPoint: number[]
  onPoint: (move: number) => void
}) {
  const W = 520
  const H = 210
  const left = 34
  const right = 56
  const top = 14
  const bottom = 30
  const lastMove = targets.checkpoints[targets.checkpoints.length - 1].move
  const x = (move: number) => left + (move / lastMove) * (W - left - right)
  const y = (seconds: number) => top + (1 - Math.min(1, seconds / targets.base)) * (H - top - bottom)
  const run = (pick: (c: ClockTargets['checkpoints'][number]) => number | null) => [
    { move: 0, seconds: targets.base, games: null as number | null },
    ...targets.checkpoints.flatMap((c) => {
      const seconds = pick(c)
      return seconds === null ? [] : [{ move: c.move, seconds, games: pick === won ? c.wonGames : c.flaggedGames }]
    }),
  ]
  const wins = run(won)
  const losses = run(flagged)
  if (wins.length < 2 && losses.length < 2) return null
  const path = (points: { move: number; seconds: number }[]) => points.map((p, i) => `${i ? 'L' : 'M'}${x(p.move).toFixed(1)},${y(p.seconds).toFixed(1)}`).join('')
  const end = (points: typeof wins) => points[points.length - 1]
  // The two lines end close together, so their names keep a line's height apart.
  const lossesNameY = y(end(losses).seconds) + 4
  const winsNameY = losses.length > 1 ? Math.min(y(end(wins).seconds) + 4, lossesNameY - 15) : y(end(wins).seconds) + 4

  return (
    <svg className="rundown" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Median seconds left on your clock after moves ${targets.checkpoints.map((c) => c.move).join(', ')}, in wins and in time losses`}>
      <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} className="rundown-axis" />
      <line x1={left} x2={left} y1={y(targets.base)} y2={y(0)} className="rundown-axis" />
      <text x={left - 6} y={y(targets.base) + 4} textAnchor="end" className="rundown-tick">
        {targets.base}s
      </text>
      <text x={left - 6} y={y(0) + 4} textAnchor="end" className="rundown-tick">
        0
      </text>
      {targets.checkpoints.map((c) => (
        <g key={c.move}>
          <line x1={x(c.move)} x2={x(c.move)} y1={y(targets.base)} y2={y(0)} className={`rundown-grid ${c.move === at ? 'on' : ''}`} />
          <text x={x(c.move)} y={H - 10} textAnchor="middle" className={`rundown-tick ${c.move === at ? 'on' : ''}`}>
            move {c.move}
          </text>
        </g>
      ))}
      <path d={path(losses)} className="rundown-line flagged" />
      <path d={path(wins)} className="rundown-line won" />
      {losses.slice(1).map((p) => (
        <g key={p.move}>
          <circle cx={x(p.move)} cy={y(p.seconds)} r={4} className="rundown-dot flagged" />
          <text x={x(p.move)} y={y(p.seconds) + 16} textAnchor="middle" className="rundown-value flagged">
            <title>{`${p.games?.toLocaleString()} games lost on time that lasted this long`}</title>
            {secs(p.seconds)}
          </text>
        </g>
      ))}
      {wins.slice(1).map((p) => (
        <g key={p.move}>
          {p.move === target && <circle cx={x(p.move)} cy={y(p.seconds)} r={9} className="rundown-target" />}
          <circle cx={x(p.move)} cy={y(p.seconds)} r={4} className="rundown-dot won" />
          <text x={x(p.move)} y={y(p.seconds) - 10} textAnchor="middle" className="rundown-value won">
            <title>{`${p.games?.toLocaleString()} games won that lasted this long`}</title>
            {secs(p.seconds)}
          </text>
        </g>
      ))}
      {/* Over everything else, a column per move to point at. */}
      {canPoint.map((move) => (
        <rect
          key={move}
          className="rundown-hit"
          x={x(move) - 36}
          width={72}
          y={top}
          height={H - top}
          role="button"
          tabIndex={0}
          aria-label={`Show the clocks after move ${move}`}
          aria-pressed={move === at}
          onPointerEnter={() => onPoint(move)}
          onClick={() => onPoint(move)}
          onFocus={() => onPoint(move)}
        />
      ))}
      {wins.length > 1 && (
        <text x={x(end(wins).move) + 18} y={winsNameY} className="rundown-name won">
          wins
        </text>
      )}
      {losses.length > 1 && (
        <text x={x(end(losses).move) + 18} y={lossesNameY} className="rundown-name flagged">
          flagged
        </text>
      )}
    </svg>
  )
}

const won = (c: ClockTargets['checkpoints'][number]) => c.medianLeftWon
const flagged = (c: ClockTargets['checkpoints'][number]) => c.medianLeftFlagged
