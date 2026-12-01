import type { ReviewedGame } from '../insights/engineStats'
import type { GameFacts } from '../insights/facts'
import { endgameResults, highlights } from '../insights/highlights'
import { shortDate } from './gameText'
import { RATING_GAP_BUCKETS } from '../insights/stats'
import { byTitle, type Titles } from '../insights/titles'
import type { Drill } from './GamesDrawer'
import { PerfRows } from './PerfRows'
import { ConvertDefend } from './technique'

type Props = {
  games: GameFacts[]
  reviewed: ReviewedGame[]
  /** chess.com's titled players; null until they are read */
  titles: Titles | null
  titlesFailed: boolean
  onDrill: (d: Drill) => void
}

const ENDING: Record<string, string> = {
  checkmated: 'Checkmate',
  resigned: 'Resignation',
  timeout: 'On time',
  abandoned: 'Abandoned',
  agreed: 'Agreement',
  repetition: 'Repetition',
  stalemate: 'Stalemate',
  insufficient: 'Insufficient material',
  '50move': '50-move rule',
  timevsinsufficient: 'Time vs insufficient material',
}

const DECISIVE = ['checkmated', 'resigned', 'timeout', 'abandoned']

/** How games finish, and how you do against stronger players, as each colour and by when the game was decided. */
export function InsightsResults({ games, reviewed, titles, titlesFailed, onDrill }: Props) {
  const titled = titles ? byTitle(games, titles) : []
  const decisive = DECISIVE.map((how) => ({
    how,
    won: games.filter((g) => g.outcome === 'won' && g.how === how),
    lost: games.filter((g) => g.outcome === 'lost' && g.how === how),
  })).filter((r) => r.won.length + r.lost.length > 0)
  const draws = Object.keys(ENDING)
    .filter((how) => !DECISIVE.includes(how))
    .map((how) => ({ how, games: games.filter((g) => g.outcome === 'drawn' && g.how === how) }))
    .filter((d) => d.games.length > 0)
    .sort((a, b) => b.games.length - a.games.length)
  const max = Math.max(1, ...decisive.flatMap((r) => [r.won.length, r.lost.length]))

  return (
    <div className="insights-grid">
      <div className="insights-col wide">
        <h2>Converting and defending</h2>
        <ConvertDefend reviewed={reviewed} facts={games} onDrill={onDrill} />
      </div>
      <div className="insights-col">
        <h2>Highlights</h2>
        <Highlights games={games} />
      </div>
      <div className="insights-col">
        {/* Better means 60% or more winning chances where the endgame began, worse 40% or less: our cut-offs. */}
        <h2>Endgames, by where you stood when they began</h2>
        {reviewed.length === 0 ? (
          <p className="dim">This needs reviewed games; none in this filter yet.</p>
        ) : (
          <EndgameRows reviewed={reviewed} onDrill={onDrill} />
        )}
      </div>
      <div className="insights-col">
        <h2>How your games end</h2>
        <div className="endings" role="table" aria-label="Wins and losses by how the game ended">
          <div className="endings-head" role="row">
            <span role="columnheader">Lost</span>
            <span />
            <span role="columnheader">Won</span>
          </div>
          {decisive.map((r) => (
            <div key={r.how} className="endings-row" role="row">
              <button
                className="endings-side lost"
                onClick={() => onDrill({ title: `Lost: ${ENDING[r.how].toLowerCase()}`, games: r.lost })}
                aria-label={`${r.lost.length} lost by ${ENDING[r.how]}`}
              >
                <span className="num">{r.lost.length.toLocaleString()}</span>
                <span className="endings-bar" style={{ width: `${(r.lost.length / max) * 100}%` }} />
              </button>
              <span className="endings-label">{ENDING[r.how]}</span>
              <button
                className="endings-side won"
                onClick={() => onDrill({ title: `Won: ${ENDING[r.how].toLowerCase()}`, games: r.won })}
                aria-label={`${r.won.length} won by ${ENDING[r.how]}`}
              >
                <span className="endings-bar" style={{ width: `${(r.won.length / max) * 100}%` }} />
                <span className="num">{r.won.length.toLocaleString()}</span>
              </button>
            </div>
          ))}
        </div>
        {draws.length > 0 && (
          <p className="endings-draws">
            Draws:{' '}
            {draws.map((d, i) => (
              <span key={d.how}>
                {i > 0 && ', '}
                <button className="link-button" onClick={() => onDrill({ title: `Drawn: ${ENDING[d.how].toLowerCase()}`, games: d.games })}>
                  {ENDING[d.how].toLowerCase()} <span className="num">{d.games.length.toLocaleString()}</span>
                </button>
              </span>
            ))}
          </p>
        )}

        <h2>Where the game was decided</h2>
        <PerfRows
          onDrill={onDrill}
          drillTitle={(g) => `Games that ended in the ${g.label.toLowerCase()}`}
          groups={(['opening', 'middlegame', 'endgame'] as const).map((p) => ({
            key: p,
            label: p[0].toUpperCase() + p.slice(1),
            facts: games.filter((g) => g.endPhase === p),
          }))}
        />
      </div>

      <div className="insights-col">
        <h2>Against stronger and weaker opponents</h2>
        <PerfRows
          onDrill={onDrill}
          drillTitle={(g) => `Opponents ${g.label}`}
          groups={RATING_GAP_BUCKETS.map((b) => ({
            key: b.label,
            label: b.label === 'within 20' ? 'Within 20' : `${b.label[0].toUpperCase()}${b.label.slice(1)}`,
            facts: games.filter((g) => {
              const gap = g.oppRatingBefore - g.myRatingBefore
              return gap >= b.lo && gap < b.hi
            }),
          }))}
        />

        {/* The title each opponent holds today, which may be newer than the game. */}
        <h2>Against titled players</h2>
        {!titles ? (
          <p className="dim">{titlesFailed ? 'chess.com’s lists of titled players couldn’t be read.' : 'Reading chess.com’s lists of titled players'}</p>
        ) : titled.length === 0 ? (
          <p className="dim">None in this filter.</p>
        ) : (
          <PerfRows onDrill={onDrill} drillTitle={(g) => `Against ${g.label}s`} groups={titled.map((t) => ({ key: t.title, label: t.title, facts: t.games }))} />
        )}

        <h2>By colour</h2>
        <PerfRows
          onDrill={onDrill}
          drillTitle={(g) => `Games as ${g.label}`}
          groups={[
            { key: 'white', label: 'White', facts: games.filter((g) => g.side === 'white') },
            { key: 'black', label: 'Black', facts: games.filter((g) => g.side === 'black') },
          ]}
        />

        {/* Games that ended before move 20 are left out: they often never castled only because they were over. */}
        <h2>Castling, in games past move 20</h2>
        <PerfRows
          onDrill={onDrill}
          drillTitle={(g) => `${g.label}, games past move 20`}
          groups={[
            { key: 'short', label: 'Castled short', facts: games.filter((g) => g.sans.length >= 40 && g.castled?.side === 'short') },
            { key: 'long', label: 'Castled long', facts: games.filter((g) => g.sans.length >= 40 && g.castled?.side === 'long') },
            { key: 'none', label: 'Never castled', facts: games.filter((g) => g.sans.length >= 40 && !g.castled) },
          ]}
        />
      </div>
    </div>
  )
}

function Highlights({ games }: { games: GameFacts[] }) {
  const h = highlights(games)
  const rating = (n: number | null) => (n === null ? '–' : n.toLocaleString())
  return (
    <dl className="highlights num">
      {h.highest && (
        <div>
          <dt>Highest rating</dt>
          <dd>
            {h.highest.rating.toLocaleString()} <span className="dim">{shortDate(h.highest.time, true)}</span>
          </dd>
        </div>
      )}
      {h.bestWin && (
        <div>
          <dt>Best win</dt>
          <dd>
            {h.bestWin.opponent} <span className="dim">{h.bestWin.rating.toLocaleString()}</span>
          </dd>
        </div>
      )}
      <div>
        <dt>Longest winning streak</dt>
        <dd>{h.bestStreak.toLocaleString()}</dd>
      </div>
      <div>
        <dt>Average opponent</dt>
        <dd>{rating(h.opponents.all)}</dd>
      </div>
      <div>
        <dt>In your wins, draws, losses</dt>
        <dd>
          {rating(h.opponents.won)}, {rating(h.opponents.drawn)}, {rating(h.opponents.lost)}
        </dd>
      </div>
    </dl>
  )
}

function EndgameRows({ reviewed, onDrill }: { reviewed: ReviewedGame[]; onDrill: (d: Drill) => void }) {
  const rows = endgameResults(reviewed)
  return (
    <PerfRows
      onDrill={onDrill}
      drillTitle={(g) => `Endgames from a ${g.label.toLowerCase()} position`}
      groups={[
        { key: 'better', label: 'Better', facts: rows.better.games },
        { key: 'equal', label: 'Equal', facts: rows.equal.games },
        { key: 'worse', label: 'Worse', facts: rows.worse.games },
      ]}
    />
  )
}
