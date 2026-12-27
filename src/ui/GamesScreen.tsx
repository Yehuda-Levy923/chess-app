import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChessComGame } from '../chesscom/api'
import type { GameFacts, Outcome } from '../insights/facts'
import type { GameSummary } from '../review/summary'
import { moveCount, openingName } from './gameSummary'
import { HOW, myResult, opponentOf, RESULT_TEXT, SCORE_TEXT, sideOf, verdictText } from './gameText'
import { GameViewer } from './GameViewer'
import { useHistory } from './history'
import { notForBoard, onScreen } from './keys'
import { ChoiceRow, colourOptions } from './ChoiceRow'
import './GamesScreen.css'

type Props = {
  username: string
  onOpen: (game: ChessComGame) => void
}

type Filters = { text: string; result: 'all' | Outcome; time: string; side: 'all' | 'white' | 'black' }

const NO_FILTERS: Filters = { text: '', result: 'all', time: 'all', side: 'all' }

/** A line of the sheet: a game, or the month heading over the games that follow. */
type Line = { month: number } | { game: ChessComGame }

/** Lines drawn beyond each edge of the frame, so a fast scroll doesn't show a gap. */
const OVERSCAN = 8

/** Months as one number, so ten thousand games can be grouped without formatting ten thousand dates. */
const monthOf = (seconds: number) => {
  const d = new Date(seconds * 1000)
  return d.getFullYear() * 12 + d.getMonth()
}
const monthName = (month: number) => new Date(Math.floor(month / 12), month % 12, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

function saved<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? { ...fallback, ...(JSON.parse(raw) as T) } : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore
  }
}

/**
 * Every game you've played as one scoresheet: a line per game, under a strip
 * of the whole career by month that you drag along to get anywhere in it. The
 * game picked is on a board you can step through.
 */
export function GamesScreen({ username, onOpen }: Props) {
  const { games, facts, summaryById, progress, error } = useHistory()
  const [filters, setFilters] = useState<Filters>(() => saved('gamesFilters', NO_FILTERS))
  const [pickedId, setPickedId] = useState<string | null>(() => saved<{ id: string | null }>('gamesPicked', { id: null }).id)
  const [scrollTop, setScrollTop] = useState(0)
  const [frameHeight, setFrameHeight] = useState(600)
  const [lineHeight, setLineHeight] = useState(34)
  const rootRef = useRef<HTMLElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const me = username.toLowerCase()
  const filtering = filters.text.trim() !== '' || filters.result !== 'all' || filters.time !== 'all' || filters.side !== 'all'

  const factsById = useMemo(() => new Map((facts ?? []).map((f) => [f.id, f])), [facts])
  const timeClasses = useMemo(() => [...new Set((facts ?? []).map((f) => f.timeClass))].sort(), [facts])
  const list = useMemo(() => {
    if (!games) return []
    if (!filtering) return games
    return games.filter((g) => {
      const f = factsById.get(g.uuid)
      return f ? matches(f, filters) : false
    })
  }, [games, factsById, filters, filtering])

  // The sheet's lines, newest first, and where each month and each game sits in them.
  const sheet = useMemo(() => {
    const lines: Line[] = []
    const monthAt = new Map<number, number>()
    const gameAt = new Map<string, number>()
    let month = -1
    for (const game of list) {
      const m = monthOf(game.endTime)
      if (m !== month) {
        month = m
        monthAt.set(m, lines.length)
        lines.push({ month: m })
      }
      gameAt.set(game.uuid, lines.length)
      lines.push({ game })
    }
    return { lines, monthAt, gameAt }
  }, [list])

  // The career by month: every month from the first game to the last, with the games on the sheet counted by result.
  const career = useMemo(() => {
    if (!games?.length) return null
    const first = monthOf(games[games.length - 1].endTime)
    const last = monthOf(games[0].endTime)
    const months = Array.from({ length: last - first + 1 }, () => ({ won: 0, drawn: 0, lost: 0 }))
    for (const g of list) months[monthOf(g.endTime) - first][myResult(g, me)]++
    return { first, months, most: Math.max(1, ...months.map((m) => Math.max(m.won, m.lost + m.drawn))) }
  }, [games, list, me])

  const picked = (pickedId ? list.find((g) => g.uuid === pickedId) : null) ?? list[0] ?? null
  // With nothing matching, the board keeps the game it had rather than going blank.
  const previewed = picked ?? (pickedId ? games?.find((g) => g.uuid === pickedId) : null) ?? games?.[0] ?? null
  const gap = useMemo(() => calibration(games ?? [], summaryById, me), [games, summaryById, me])

  // The frame's height and the line height its stylesheet gives it (taller on a phone).
  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const measure = () => {
      setFrameHeight(frame.clientHeight)
      setLineHeight(parseFloat(getComputedStyle(frame).getPropertyValue('--line')) || 34)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [!!games])

  const pick = (g: ChessComGame) => {
    setPickedId(g.uuid)
    save('gamesPicked', { id: g.uuid })
  }

  /** Scrolls the sheet so line `index` is in view, as little as it takes. */
  const reveal = (index: number) => {
    const frame = frameRef.current
    if (!frame) return
    const top = index * lineHeight
    if (top < frame.scrollTop + lineHeight) frame.scrollTop = Math.max(0, top - lineHeight)
    else if (top + lineHeight > frame.scrollTop + frame.clientHeight) frame.scrollTop = top + lineHeight - frame.clientHeight
  }

  // Reopening the page lands on the game that was picked.
  const landed = useRef(false)
  useEffect(() => {
    if (landed.current || !picked || !frameRef.current) return
    landed.current = true
    const at = sheet.gameAt.get(picked.uuid)
    if (at !== undefined) frameRef.current.scrollTop = Math.max(0, at * lineHeight - frameRef.current.clientHeight / 3)
  }, [picked, sheet, lineHeight])

  // / to search, up and down through the sheet, Enter to open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!onScreen(rootRef.current) || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === '/' && !notForBoard(e)) searchRef.current?.focus()
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!list.length) return
        const at = picked ? list.indexOf(picked) : -1
        const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
        pick(next)
        reveal(sheet.gameAt.get(next.uuid)!)
      } else if (e.key === 'Enter' && picked && !(e.target instanceof HTMLButtonElement)) onOpen(picked)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const setFilter = (f: Partial<Filters>) => {
    const next = { ...filters, ...f }
    setFilters(next)
    save('gamesFilters', next)
    if (frameRef.current) frameRef.current.scrollTop = 0
  }

  if (error && !games) {
    return (
      <main className="games-page" ref={rootRef}>
        <h1 className="page-title">Games</h1>
        <p className="games-error">{error}</p>
      </main>
    )
  }

  const from = Math.max(0, Math.floor(scrollTop / lineHeight) - OVERSCAN)
  const to = Math.min(sheet.lines.length, Math.ceil((scrollTop + frameHeight) / lineHeight) + OVERSCAN)
  // The month at the top of the frame: where you are in the career.
  const topLine = sheet.lines[Math.min(sheet.lines.length - 1, Math.floor(scrollTop / lineHeight))]
  const monthInView = !topLine ? null : 'month' in topLine ? topLine.month : monthOf(topLine.game.endTime)
  /** The sheet's line for the nearest month at or before `month` that has games on it. */
  const monthLine = (month: number) => {
    let m = month
    while (career && m >= career.first && !sheet.monthAt.has(m)) m--
    return sheet.monthAt.get(m)
  }
  const accuracyNote = gap
    ? `This app's accuracy. Over ${gap.games.toLocaleString()} games chess.com also scored, the two are ${gap.meanAbs.toFixed(1)} points apart on average, ours ${gap.bias >= 0 ? 'higher' : 'lower'} by ${Math.abs(gap.bias).toFixed(1)}.`
    : "This app's accuracy"
  // The board beside the sheet is only there on a wide window; without it a press opens the game.
  const hasBoard = () => window.matchMedia('(min-width: 1101px)').matches

  return (
    <main className="games-page" ref={rootRef}>
      <header className="games-head">
        <h1 className="page-title">Games</h1>
        <p className="games-count dim">
          {!games ? (
            progress ? (
              <>
                Fetching month <span className="num">{progress[0]}</span> of <span className="num">{progress[1]}</span> from chess.com
              </>
            ) : (
              'Asking chess.com for your games'
            )
          ) : filtering ? (
            <>
              <span className="num">{list.length.toLocaleString()}</span> of <span className="num">{games.length.toLocaleString()}</span>
            </>
          ) : (
            <>
              <span className="num">{games.length.toLocaleString()}</span> games
            </>
          )}
        </p>
      </header>

      <div className="games-search" role="search">
        <input
          ref={searchRef}
          className="search-text"
          type="search"
          placeholder="Opponent or opening"
          title="Search (/)"
          aria-keyshortcuts="/"
          value={filters.text}
          onChange={(e) => setFilter({ text: e.target.value })}
          spellCheck={false}
          aria-label="Search by opponent or opening"
          disabled={!facts}
        />
        <ChoiceRow<Filters['result']>
          label="Result"
          value={filters.result}
          onChange={(result) => setFilter({ result })}
          disabled={!facts}
          options={[
            { id: 'all', label: 'Any result' },
            // The results as the sheet writes them: 1, ½, 0.
            ...(['won', 'drawn', 'lost'] as const).map((r) => ({ id: r, label: <span className={`score ${r}`}>{SCORE_TEXT[r]}</span>, title: RESULT_TEXT[r] })),
          ]}
        />
        <ChoiceRow
          label="Time control"
          value={filters.time}
          onChange={(time) => setFilter({ time })}
          disabled={!facts}
          options={[{ id: 'all', label: 'Any time' }, ...timeClasses.map((t) => ({ id: t, label: t[0].toUpperCase() + t.slice(1) }))]}
        />
        <ChoiceRow<Filters['side']> label="Colour" value={filters.side} onChange={(side) => setFilter({ side })} disabled={!facts} options={colourOptions('all')} />
        {filtering && (
          <button className="btn btn-quiet" type="button" onClick={() => setFilter(NO_FILTERS)}>
            Clear
          </button>
        )}
      </div>

      {!games ? (
        <div className="progress">
          <div style={{ width: progress ? `${(progress[0] / progress[1]) * 100}%` : '0%' }} />
        </div>
      ) : (
        <div className="games-body">
          <div className="games-ledger">
            {career && (
              <CareerStrip
                career={career}
                monthInView={monthInView}
                onMonth={(month) => {
                  const at = monthLine(month)
                  if (at !== undefined && frameRef.current) frameRef.current.scrollTop = at * lineHeight
                }}
                onPick={(month) => {
                  // Letting go puts that month's latest game on the board.
                  const at = monthLine(month)
                  const line = at === undefined ? undefined : sheet.lines[at + 1]
                  if (line && 'game' in line) pick(line.game)
                }}
              />
            )}
            <div className="scoresheet-head" aria-hidden>
              <span />
              <span>Opponent</span>
              <span className="scoresheet-opening">Opening</span>
              <span className="scoresheet-how">Ended</span>
              <span className="scoresheet-when">Played</span>
              <span className="r" title={accuracyNote}>
                Accuracy
              </span>
            </div>
            <div className="scoresheet-frame" ref={frameRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} tabIndex={-1}>
              {list.length === 0 ? (
                <p className="dim games-none">No games match.</p>
              ) : (
                <ol className="scoresheet-lines" style={{ height: sheet.lines.length * lineHeight }}>
                  {sheet.lines.slice(from, to).map((line, i) =>
                    'month' in line ? (
                      <li key={`m${line.month}`} className="scoresheet-month" style={{ top: (from + i) * lineHeight }}>
                        {monthName(line.month)}
                      </li>
                    ) : (
                      <GameLine
                        key={line.game.uuid}
                        game={line.game}
                        me={me}
                        facts={factsById.get(line.game.uuid)}
                        ours={summaryById.get(line.game.uuid)}
                        on={picked?.uuid === line.game.uuid}
                        top={(from + i) * lineHeight}
                        onPress={(g, again) => (again || !hasBoard() ? onOpen(g) : pick(g))}
                      />
                    ),
                  )}
                </ol>
              )}
            </div>
          </div>

          <aside className="games-preview">
            {previewed && (
              <>
                <GameViewer key={previewed.uuid} game={previewed} orientation={sideOf(previewed, me)} summary={summaryById.get(previewed.uuid)} />
                <div className="preview-text">
                  <div>
                    <p className="preview-title">
                      {verdictText(previewed, sideOf(previewed, me)) ?? RESULT_TEXT[myResult(previewed, me)]} against {opponentOf(previewed, me).username}
                    </p>
                    <p className="dim">
                      {[moveCount(previewed) ? `${moveCount(previewed)} moves` : null, summaryById.get(previewed.uuid)?.opening ?? openingName(previewed)].filter(Boolean).join(', ')}
                    </p>
                  </div>
                  <button className="btn btn-primary preview-open" onClick={() => onOpen(previewed)} title="Open (Enter)" aria-keyshortcuts="Enter">
                    {summaryById.has(previewed.uuid) ? 'Open review' : 'Review this game'}
                  </button>
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </main>
  )
}

/** "26 Nov": the day needs its month once a line is read away from its heading. */
const DAY_MONTH = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

type Career = { first: number; months: { won: number; drawn: number; lost: number }[]; most: number }

/**
 * The whole career on one line: a column per month, wins standing in boxwood
 * and losses hanging in ebony, as a game's landscape is drawn. Press or drag
 * along it and the sheet goes to that month, and letting go puts that month's
 * latest game on the board; the brass line is the month at the top of the sheet.
 */
const CareerStrip = memo(function CareerStrip({
  career,
  monthInView,
  onMonth,
  onPick,
}: {
  career: Career
  monthInView: number | null
  onMonth: (month: number) => void
  onPick: (month: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const [hover, setHover] = useState<number | null>(null)
  const n = career.months.length
  const H = 60
  const mid = H / 2
  const reach = mid - 2
  const monthAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect()
    return career.first + Math.min(n - 1, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * n)))
  }
  const pct = (month: number) => `${((month - career.first + 0.5) / n) * 100}%`
  // A label where the career starts and at each January after it.
  const years: number[] = [career.first]
  for (let m = (Math.floor(career.first / 12) + 1) * 12; m < career.first + n; m += 12) years.push(m)
  const shown = hover !== null ? career.months[hover - career.first] : null

  return (
    <div className="career">
      <div
        className="career-plot"
        ref={ref}
        role="slider"
        aria-label="Month of your career shown on the sheet"
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={monthInView === null ? 0 : monthInView - career.first}
        aria-valuetext={monthInView === null ? undefined : monthName(monthInView)}
        tabIndex={0}
        onKeyDown={(e) => {
          if (monthInView === null || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
          e.preventDefault()
          e.stopPropagation()
          onMonth(Math.max(career.first, Math.min(career.first + n - 1, monthInView + (e.key === 'ArrowRight' ? 1 : -1))))
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          onMonth(monthAt(e.clientX))
        }}
        onPointerMove={(e) => {
          const m = monthAt(e.clientX)
          setHover(m)
          if (dragging.current) onMonth(m)
        }}
        onPointerUp={(e) => {
          if (dragging.current) onPick(monthAt(e.clientX))
          dragging.current = false
          // A drag let go outside the strip has left it: its month's count goes with it.
          if (!e.currentTarget.matches(':hover')) setHover(null)
        }}
        onPointerCancel={() => {
          dragging.current = false
          setHover(null)
        }}
        onPointerLeave={() => !dragging.current && setHover(null)}
      >
        <svg viewBox={`0 0 ${n} ${H}`} preserveAspectRatio="none" aria-hidden>
          {career.months.map((m, i) => (
            <g key={i}>
              <rect x={i + 0.08} width={0.84} y={mid - (m.won / career.most) * reach} height={(m.won / career.most) * reach} fill="var(--graph-white)" />
              <rect className="career-drawn" x={i + 0.08} width={0.84} y={mid} height={((m.lost + m.drawn) / career.most) * reach} />
              <rect x={i + 0.08} width={0.84} y={mid} height={(m.lost / career.most) * reach} fill="var(--graph-black)" />
            </g>
          ))}
          {/* A rule at each January, so a year can be read off the strip itself. */}
          {years.slice(1).map((m) => (
            <line key={m} className="career-year" x1={m - career.first} x2={m - career.first} y1={0} y2={H} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        {monthInView !== null && <div className="career-now" style={{ left: pct(monthInView) }} aria-hidden />}
        {hover !== null && shown && (
          <div className="career-tip" style={{ left: `clamp(120px, ${pct(hover)}, calc(100% - 120px))` }}>
            {monthName(hover)} <span className="num">{shown.won}</span> won, <span className="num">{shown.drawn}</span> drawn, <span className="num">{shown.lost}</span> lost
          </div>
        )}
      </div>
      <div className="career-axis" aria-hidden>
        {years.map((m) => (
          <span key={m} style={{ left: `${((m - career.first) / n) * 100}%` }}>
            {Math.floor(m / 12)}
          </span>
        ))}
      </div>
    </div>
  )
})

type LineProps = {
  game: ChessComGame
  me: string
  facts?: GameFacts
  ours?: GameSummary
  on: boolean
  top: number
  /** `again` when the line was already the one picked */
  onPress: (game: ChessComGame, again: boolean) => void
}

/** One game on the sheet: result, opponent, opening, how it ended, when, accuracy. */
function GameLine({ game: g, me, facts, ours, on, top, onPress }: LineProps) {
  const side = sideOf(g, me)
  const opp = opponentOf(g, me)
  const mine = side === 'white' ? g.white : g.black
  const result = myResult(g, me)
  const how = HOW[result === 'won' ? opp.result : mine.result]
  const opening = ours?.opening ?? facts?.opening ?? openingName(g)
  const accuracy = ours?.accuracy[side === 'white' ? 'w' : 'b']
  const played = new Date(g.endTime * 1000)
  return (
    <li className={`scoresheet-line ${on ? 'on' : ''}`} style={{ top }} data-game={g.uuid}>
      <button onClick={() => onPress(g, on)} onDoubleClick={() => onPress(g, true)} aria-current={on || undefined}>
        <span className={`score ${result}`}>{SCORE_TEXT[result]}</span>
        <span className="scoresheet-opp">
          <span className="sr-only">{RESULT_TEXT[result]} as {side} against </span>
          <span className={`player-swatch ${side}`} title={`You had ${side}`} />
          <span className="scoresheet-name">{opp.username}</span> <span className="num dim">{opp.rating}</span>
        </span>
        <span className="scoresheet-opening" title={opening ?? undefined}>
          {opening}
        </span>
        <span className="scoresheet-how">{how}</span>
        <span className="scoresheet-when num" title={`${played.toLocaleString()}, ${g.timeClass}`}>
          {DAY_MONTH.format(played)}
        </span>
        <span className="scoresheet-acc num" title={g.accuracies ? `chess.com has ${g.accuracies[side].toFixed(1)}` : undefined}>
          {accuracy !== undefined ? accuracy.toFixed(1) : ''}
        </span>
      </button>
    </li>
  )
}

function matches(f: GameFacts, filters: Filters): boolean {
  // Every word has to be found, in the opponent's name or the opening's: "sicilian dragon" finds the Dragon.
  const words = filters.text.toLowerCase().split(/\s+/).filter(Boolean)
  const text = `${f.opponent} ${f.opening ?? ''}`.toLowerCase()
  return (
    (filters.result === 'all' || f.outcome === filters.result) &&
    (filters.time === 'all' || f.timeClass === filters.time) &&
    (filters.side === 'all' || f.side === filters.side) &&
    words.every((w) => text.includes(w))
  )
}

function calibration(games: ChessComGame[], reviews: Map<string, GameSummary>, me: string) {
  const diffs: number[] = []
  for (const g of games) {
    const r = reviews.get(g.uuid)
    if (!r || !g.accuracies) continue
    const side = sideOf(g, me)
    diffs.push(r.accuracy[side === 'white' ? 'w' : 'b'] - g.accuracies[side])
  }
  if (diffs.length === 0) return null
  return {
    games: diffs.length,
    meanAbs: diffs.reduce((s, d) => s + Math.abs(d), 0) / diffs.length,
    bias: diffs.reduce((s, d) => s + d, 0) / diffs.length,
  }
}
