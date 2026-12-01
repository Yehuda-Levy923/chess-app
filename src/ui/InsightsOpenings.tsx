import { useEffect, useMemo, useState } from 'react'
import type { GameFacts, Side } from '../insights/facts'
import { openingFigures } from '../insights/highlights'
import type { GameSummary } from '../review/summary'
import { derived } from './derived'
import type { Drill } from './GamesDrawer'
import { openingRows, typicalLine } from './openingLines'
import { OpeningTree } from './OpeningTree'
import { ChoiceRow } from './ChoiceRow'

type Props = {
  games: GameFacts[]
  /** The screen's colour filter; with "either colour" this tab picks one itself */
  filterSide: Side | null
  onDrill: (d: Drill) => void
  /** Open on this opening family, e.g. when arriving from the Engine tab */
  focus?: string | null
  /** Engine summaries by game id, for the tree's win chances and accuracy */
  summaries?: Map<string, GameSummary>
}

type Sort = 'games' | 'cost'

type Saved = { side?: Side; sort?: Sort; path?: string[]; selected?: string | null }

function saved(): Saved {
  try {
    return JSON.parse(localStorage.getItem('insightsOpenings') ?? '{}') as Saved
  } catch {
    return {}
  }
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`

/** Your openings for one colour on the left; picking one opens the move tree at its usual line. */
export function InsightsOpenings({ games, filterSide, onDrill, focus = null, summaries }: Props) {
  const busier: Side = games.filter((g) => g.side === 'white').length >= games.length / 2 ? 'white' : 'black'
  // Arriving with a focus: the colour you play it with more, and its usual line already open.
  const focusSide = (): Side => {
    const as = (s: Side) => games.filter((g) => g.family === focus && g.side === s).length
    return as('white') >= as('black') ? 'white' : 'black'
  }
  // Where the tree was left, unless this visit came for one opening.
  const was = useMemo(() => (focus ? {} : saved()), [focus])
  const [localSide, setLocalSide] = useState<Side>(() => (focus ? focusSide() : (was.side ?? busier)))
  const side = filterSide ?? localSide
  const [sort, setSort] = useState<Sort>(was.sort ?? 'games')
  // A saved line belongs to the colour it was walked with.
  const resumes = !was.side || was.side === side
  const [path, setPath] = useState<string[]>(() => (focus ? typicalLine(games.filter((g) => g.family === focus && g.side === (filterSide ?? focusSide()))) : resumes ? (was.path ?? []) : []))
  const [selected, setSelected] = useState<string | null>(focus ?? (resumes ? (was.selected ?? null) : null))
  useEffect(() => {
    try {
      localStorage.setItem('insightsOpenings', JSON.stringify({ side, sort, path, selected }))
    } catch {
      // ignore
    }
  }, [side, sort, path, selected])
  useEffect(() => {
    if (focus) document.querySelector('.opening-row.on')?.scrollIntoView({ block: 'nearest' })
  }, [focus])

  const mine = derived(games, `side:${side}`, () => games.filter((g) => g.side === side))
  const rows = useMemo(() => {
    const list = [...derived(mine, 'rows', () => openingRows(mine, side))]
    return sort === 'games' ? list.sort((a, b) => b.games - a.games) : list.sort((a, b) => b.cost - a.cost)
  }, [mine, side, sort])
  const maxGames = Math.max(1, ...rows.map((r) => r.games))
  // chess.com's opening Mastery: how long you stay in known theory, in full moves.
  const bookMoves = (list: { bookPlies: number }[]) => (list.length ? list.reduce((s, g) => s + g.bookPlies, 0) / list.length / 2 : null)
  const bookAll = bookMoves(mine)
  // From the engine reviews: what the opening costs you before the middlegame begins.
  // Kept with the filtered games, which the screen rebuilds whenever the summaries change.
  const figures = derived(mine, 'figures', () =>
    openingFigures(
      mine.flatMap((f) => {
        const summary = summaries?.get(f.id)
        return summary ? [{ facts: f, summary }] : []
      }),
    ),
  )
  const selectedRow = selected ? rows.find((x) => x.family === selected) : undefined
  const bookSelected = selectedRow ? bookMoves(selectedRow.facts) : null

  const pickSide = (s: Side) => {
    setLocalSide(s)
    setPath([])
    setSelected(null)
  }

  return (
    <div className="openings">
      <div className="openings-list">
        <div className="openings-head">
          {!filterSide && (
            <div className="tree-side" role="group" aria-label="Colour">
              {(['white', 'black'] as Side[]).map((s) => (
                <button key={s} className={side === s ? 'on' : ''} aria-pressed={side === s} onClick={() => pickSide(s)}>
                  As {s === 'white' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
          )}
          <div className="openings-sort">
            <ChoiceRow<Sort>
              label="Sort by"
              value={sort}
              onChange={setSort}
              options={[
                { id: 'games', label: 'Most played' },
                { id: 'cost', label: 'Most points lost' },
              ]}
            />
          </div>
        </div>

        {figures && (
          <dl className="highlights num opening-figures">
            <div>
              <dt>Mistakes per game in the opening</dt>
              <dd>{figures.mistakes.toFixed(1)}</dd>
            </div>
            <div>
              <dt>Opening accuracy</dt>
              <dd>{figures.accuracy === null ? '–' : `${figures.accuracy.toFixed(1)}%`}</dd>
            </div>
            <div>
              <dt>Reviewed games</dt>
              <dd>{figures.games.toLocaleString()}</dd>
            </div>
          </dl>
        )}

        <ol className="opening-rows">
          {rows.map((r) => {
            const delta = (r.actual - r.expected) * 100
            const strong = Math.abs(r.z) >= 2
            return (
              <li key={r.family}>
                <button
                  className={`opening-row ${selected === r.family ? 'on' : ''}`}
                  onClick={() => {
                    setSelected(r.family)
                    setPath(typicalLine(r.facts))
                  }}
                >
                  <span className="opening-name" title={r.family}>
                    {r.family}
                  </span>
                  <span className="opening-games num">{r.games.toLocaleString()}</span>
                  <span className="opening-share" aria-hidden>
                    <span style={{ width: `${(r.games / maxGames) * 100}%` }} />
                  </span>
                  <span className="opening-score num">{pct(r.actual)}</span>
                  <span className={`opening-delta num ${strong ? 'strong' : ''}`} title={`${pct(r.expected)} expected from the ratings`}>
                    {signed(delta)}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
        {bookAll !== null && (
          <p className="openings-mastery">
            You stay in book for <span className="num">{bookAll.toFixed(1)}</span> moves on average as {side === 'white' ? 'White' : 'Black'}
            {selectedRow && bookSelected !== null ? (
              <>
                , <span className="num">{bookSelected.toFixed(1)}</span> in the {selectedRow.family}
              </>
            ) : null}
            .
          </p>
        )}
        <p className="dim note">
          Last column: points per 100 games above or below what the ratings predicted; bold when it's unlikely to be chance. Families with fewer than 10 games are
          left out.
        </p>
        {selected && (
          <button
            className="btn btn-quiet"
            onClick={() => {
              const r = rows.find((x) => x.family === selected)
              if (r) onDrill({ title: `${r.family} as ${side === 'white' ? 'White' : 'Black'}`, games: r.facts })
            }}
          >
            All {selected} games
          </button>
        )}
      </div>

      <OpeningTree games={mine} side={side} path={path} onPath={setPath} onDrill={onDrill} summaries={summaries} />
    </div>
  )
}
