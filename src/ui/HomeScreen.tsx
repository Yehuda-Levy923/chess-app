import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChessComGame } from '../chesscom/api'
import type { GameFacts } from '../insights/facts'
import { Sparkline } from './charts'
import { usePageVisible } from './pageVisible'
import type { GameSummary } from '../review/summary'
import { notForBoard } from './keys'
import { findings } from './findings'
import { flare } from './fire'
import { moveCount, openingName } from './gameSummary'
import { clockSeries, clocksFromPgn, formatClock, LOW_CLOCK, parseTimeControl } from './gameInfo'
import { myResult, opponentOf, RESULT_TEXT, shortDate, SCORE_TEXT, sideOf, verdictText } from './gameText'
import { GameViewer } from './GameViewer'
import { GamesDrawer, type Drill } from './GamesDrawer'
import { useHistory } from './history'
import { CloudStatus } from './CloudStatus'
import { useCloud } from './cloud'
import { loadProgress, loadSolved, practicePool } from './practice'
import type { PracticeFocus } from './PracticeScreen'
import type { View } from './Sidebar'
import { loadVisit, saveVisit, visitNow, type Seen } from './visit'
import './HomeScreen.css'

type Props = {
  username: string
  onUsername: (u: string) => void
  onOpen: (game: ChessComGame, ply?: number) => void
  onView: (v: View) => void
  onPractice: (focus: PracticeFocus | null) => void
  /** Engine depth for reviews started from here */
  depth: number
}

const DAY = 86400
const pct = (x: number) => `${Math.round(x * 100)}%`
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)}`

/** Where you stand today, your latest game, and the one thing most worth working on. */
export function HomeScreen({ username, onUsername, onOpen, onView, onPractice, depth }: Props) {
  const { games, facts, summaries, summariesLoaded, summaryById, byUuid, progress, error, retry } = useHistory()
  // The game on the board is the one you last put there.
  const [boardId, setBoardId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('homeBoard')
    } catch {
      return null
    }
  })
  const showGame = (id: string) => {
    setBoardId(id)
    try {
      localStorage.setItem('homeBoard', id)
    } catch {
      // ignore
    }
  }
  const [drill, setDrill] = useState<Drill | null>(null)
  const me = username.toLowerCase()
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

  const rating = useMemo(() => (facts ? ratingNow(facts) : null), [facts])

  // What the latest game and the rating were when you were last here.
  const [seen, setSeen] = useState<Seen | null>(null)
  useEffect(() => {
    if (!facts?.length) return
    const visit = visitNow(loadVisit(), { latest: facts[0].endTime, rating: rating?.now ?? null }, Date.now())
    saveVisit(visit)
    setSeen(visit.base)
  }, [facts, rating])

  // Findings over the last year, so an old habit you've since dropped doesn't top the page.
  const top = useMemo(() => {
    if (!facts?.length) return null
    const since = facts[0].endTime - 365 * DAY
    const year = facts.filter((f) => f.endTime >= since)
    const { weaknesses } = findings(year, {}, facts)
    const f = weaknesses[0]
    return f ? { f, games: year.filter((g) => f.ids.has(g.id)) } : null
  }, [facts])

  const factsById = useMemo(() => new Map((facts ?? []).map((f) => [f.id, f])), [facts])
  const pool = useMemo(() => practicePool(summaries, (id) => factsById.get(id) ?? null), [summaries, factsById])
  // Positions still to solve, by the game they came from.
  const toSolve = useMemo(() => {
    const solved = loadSolved()
    const byGame = new Map<string, number>()
    for (const p of pool) if (!solved.has(p.id)) byGame.set(p.gameId, (byGame.get(p.gameId) ?? 0) + 1)
    return byGame
  }, [pool])
  const unsolved = useMemo(() => [...toSolve.values()].reduce((sum, n) => sum + n, 0), [toSolve])
  // Your current run of wins; three or more and the fire flares when you open Home.
  const winRun = useMemo(() => {
    let n = 0
    for (const g of games ?? []) {
      if (myResult(g, me) !== 'won') break
      n++
    }
    return n
  }, [games, me])
  const visible = usePageVisible()
  const cloud = useCloud()
  const flaredFor = useRef<string | null>(null)
  useEffect(() => {
    const latest = games?.[0]?.uuid ?? null
    if (!visible || winRun < 3 || flaredFor.current === latest) return
    flaredFor.current = latest
    flare()
  }, [visible, winRun, games])

  const topPractice = useMemo(() => (top ? pool.filter((p) => top.f.ids.has(p.gameId)).length : 0), [top, pool])

  // Up and down walk the latest games, Enter opens the one on the board.
  const keys = useRef({ step: (_by: number) => {}, open: () => {} })
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (notForBoard(e) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.sheet, .drawer')) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') keys.current.step(e.key === 'ArrowDown' ? 1 : -1)
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) keys.current.open()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])

  if (!username) return <Welcome onUsername={onUsername} />

  if (error && !games) {
    return (
      <main className="home">
        <h1 className="page-title">{today}</h1>
        <p className="home-error">
          {error} <TryAgain retry={retry} />
        </p>
      </main>
    )
  }

  if (!games || !facts) {
    return (
      <main className="home">
        <h1 className="page-title">{today}</h1>
        <div className="home-loading">
          <p className="dim">
            {games ? (
              <>
                Reading <span className="num">{games.length.toLocaleString()}</span> games
              </>
            ) : progress ? (
              <>
                Fetching month <span className="num">{progress[0]}</span> of <span className="num">{progress[1]}</span> from chess.com
              </>
            ) : (
              'Asking chess.com for your games'
            )}
          </p>
          <div className="progress">
            <div style={{ width: progress ? `${(progress[0] / progress[1]) * 100}%` : '0%' }} />
          </div>
        </div>
      </main>
    )
  }

  const board = (boardId && byUuid.get(boardId)) || games[0] || null
  const recent = games.slice(0, RECENT)
  const boardSide = board ? sideOf(board, me) : 'white'
  const boardSummary = board ? summaryById.get(board.uuid) : undefined
  const scramble = board ? clockScramble(board, boardSide) : null
  const gamesSince = seen ? facts.filter((f) => f.endTime > seen.latest).length : 0
  const ratingSince = seen?.rating != null && rating ? rating.now - seen.rating : 0
  const practice = loadProgress()
  keys.current = {
    step: (by) => {
      const at = recent.findIndex((g) => g.uuid === board?.uuid)
      const next = recent[Math.max(0, Math.min(recent.length - 1, at + by))]
      if (!next) return
      showGame(next.uuid)
      // Focus goes with it, so Enter opens the game walked to, not a line pressed earlier.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`.home-game[data-game="${next.uuid}"] .home-game-main`)?.focus())
    },
    open: () => board && onOpen(board),
  }

  return (
    <main className="home">
      <header className="home-head">
        <div className="home-lead">
          {/* The page opens on what is costing the most, as a figure, with today under it. */}
          <h1 className="page-title">
            {top ? (
              <>
                You score <span className="num">{pct(top.f.actual)}</span> in {lowerFirst(top.f.title)}. Your ratings say <span className="num">{pct(top.f.expected)}</span>.
              </>
            ) : (
              today
            )}
          </h1>
          <p className="home-today">
            {top && today}
            {gamesSince > 0 && (
              <>
                {top && '. '}
                <span className="num">{gamesSince}</span> {gamesSince === 1 ? 'game' : 'games'}
                {ratingSince !== 0 && (
                  <>
                    {' '}
                    and <span className="num">{signed(ratingSince)}</span>
                  </>
                )}{' '}
                since your last visit
              </>
            )}
          </p>
          {error && (
            <p className="home-today">
              {error} These are the games saved from last time. <TryAgain retry={retry} />
            </p>
          )}
        </div>
        {rating && (
          <div className="home-rating">
            <span className="home-rating-class">{cap(rating.timeClass)}</span>
            <span className="home-rating-value num">{rating.now.toLocaleString()}</span>
            {rating.month !== 0 && (
              <span className="home-rating-change num">
                {signed(rating.month)} <span className="dim">this month</span>
              </span>
            )}
            {rating.series.length > 2 && <Sparkline values={rating.series} label={`${rating.timeClass} rating over your last ${rating.series.length} games`} width={140} height={32} />}
          </div>
        )}
      </header>

      <div className="home-grid">
        <section className="home-board">
          {board && <GameViewer key={board.uuid} game={board} orientation={boardSide} summary={boardSummary} />}
        </section>

        <div className="home-side">
          {/* What the game on the board was, beside it rather than under it, so the board has the height. */}
          {board && (
            <section className="home-block">
              <div className="home-board-text">
                <div>
                  <p className="home-board-title">
                    {verdictText(board, boardSide) ?? RESULT_TEXT[myResult(board, me)]} against {opponentOf(board, me).username} <span className="num dim">{opponentOf(board, me).rating}</span>
                  </p>
                  {scramble && (
                    <p className="home-scramble">
                      Your clock was under 5% from move <span className="num">{scramble.move}</span>, down to <span className="num">{formatClock(scramble.lowest)}</span>
                    </p>
                  )}
                  <p className="dim">
                    {[board === games[0] ? 'Latest game' : shortDate(board.endTime, true), moveCount(board) ? `${moveCount(board)} moves` : null, boardSummary?.opening ?? openingName(board)].filter(Boolean).join(', ')}
                  </p>
                </div>
                <button className="btn btn-primary home-open" onClick={() => onOpen(board)}>
                  {summaryById.has(board.uuid) ? 'Open review' : 'Review it'}
                </button>
              </div>
            </section>
          )}
          {/* What the headline's gap has cost, and the ways into it, on one line. */}
          {top && (
            <section className="home-block home-row">
              <p className="home-prose">
                About <span className="num">{Math.round(top.f.cost).toLocaleString()}</span> wins' worth of points over <span className="num">{top.f.games.toLocaleString()}</span> games
                {top.f.confidence === 'possible' ? ', though it could still be chance' : ''}.
              </p>
              <div className="home-links">
                <button className="link-button" onClick={() => setDrill({ title: top.f.title, games: top.games })}>
                  The games
                </button>
                {topPractice >= 3 && top.f.kind !== 'clock' && (
                  <button className="link-button" onClick={() => onPractice({ title: top.f.title, ids: top.f.ids })}>
                    Practise them
                  </button>
                )}
                <button className="link-button" onClick={() => onView('insights')}>
                  All findings
                </button>
              </div>
            </section>
          )}

          <section className="home-block home-row">
            {!summariesLoaded ? (
              <p className="dim">Reading your reviews…</p>
            ) : pool.length ? (
              <>
                {/* Only what there is something to say about: no row of noughts. */}
                <p className="home-prose">
                  <span className="num">{unsolved.toLocaleString()}</span> of your own mistakes to solve
                  {practice.again.length > 0 && (
                    <>
                      , <span className="num">{practice.again.length}</span> waiting to come back
                    </>
                  )}
                  {practice.streak > 1 && (
                    <>
                      , <span className="num">{practice.streak}</span> right in a row
                    </>
                  )}
                  .
                </p>
                <button className="btn" onClick={() => onPractice(null)}>
                  {practice.played ? 'Carry on practising' : 'Start practising'}
                </button>
              </>
            ) : (
              <p className="dim">Review a few games and their mistakes turn up here as positions to solve.</p>
            )}
          </section>

          {/* The latest games as lines of a scoresheet. Each carries its own landscape, with a red rule where your clock fell under 5%. */}
          <section className="home-block home-sheet">
            <div className="home-sheet-head">
              <span />
              <span>
                Latest games
                {winRun >= 3 && (
                  <span className="home-run">
                    <span className="num">{winRun}</span> wins in a row
                  </span>
                )}
              </span>
              <span>How it went</span>
              <span>Played</span>
              <span className="r">To solve</span>
              <span className="r">Accuracy</span>
            </div>
            <ol className="home-games">
              {recent.map((g) => {
                const summary = summaryById.get(g.uuid)
                const side = sideOf(g, me)
                return (
                  <GameLine
                    key={g.uuid}
                    game={g}
                    me={me}
                    on={board?.uuid === g.uuid}
                    onShow={() => showGame(g.uuid)}
                    onOpen={() => onOpen(g)}
                    accuracy={summary?.accuracy[side === 'white' ? 'w' : 'b'] ?? null}
                    landscape={summary?.winPercent ?? null}
                    lowAt={summary ? lowClockAt(summary, g, side) : null}
                    toSolve={toSolve.get(g.uuid) ?? 0}
                    onSolve={() => onPractice({ title: `your game against ${opponentOf(g, me).username}`, ids: new Set([g.uuid]) })}
                  />
                )
              })}
            </ol>
            <div className="home-sheet-foot">
              {(cloud?.active || cloud?.imported || (cloud?.available && (cloud.syncing || cloud.error || cloud.unreviewed > 0))) ? <CloudStatus depth={depth} /> : <span />}
              <button className="link-button" onClick={() => onView('games')}>
                All {games.length.toLocaleString()} games
              </button>
            </div>
          </section>
        </div>
      </div>

      {drill && <GamesDrawer {...drill} lookup={(id) => byUuid.get(id)} onOpen={onOpen} onClose={() => setDrill(null)} />}
    </main>
  )
}

/** Asks chess.com again, after it couldn't be reached. */
function TryAgain({ retry }: { retry: () => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const ask = async () => {
    setAsking(true)
    await retry()
    setAsking(false)
  }
  return (
    <button className="link-button" disabled={asking} onClick={ask}>
      {asking ? 'Asking chess.com' : 'Try again'}
    </button>
  )
}

/** How many of the latest games Home lists: as many as fit beside the board without scrolling. */
const RECENT = 8

type LineProps = {
  game: ChessComGame
  me: string
  on: boolean
  onShow: () => void
  onOpen: () => void
  accuracy: number | null
  /** White's win percent through the game, when it has been reviewed */
  landscape: number[] | null
  /** How far through the game (0 to 1) your clock first fell under the low-clock line */
  lowAt: number | null
  /** Positions from this game still to solve */
  toSolve: number
  onSolve: () => void
}

/** How far through the game (0 to 1) your clock first fell under the low-clock line, or null if it never did. */
function lowClockAt(summary: GameSummary, g: ChessComGame, side: 'white' | 'black'): number | null {
  const base = parseTimeControl(g.timeControl)?.base
  const clock = summary.clock ?? []
  if (!base || !clock.length) return null
  const first = (summary.firstColor === 'w') === (side === 'white') ? 0 : 1
  for (let i = first; i < clock.length; i += 2) {
    const left = clock[i]
    if (left !== null && left / base < LOW_CLOCK) return (i + 1) / clock.length
  }
  return null
}

/**
 * A game's landscape in its line of the sheet: White's share of the winning
 * chances from the first move to the last, with a red rule at the move your
 * clock fell under 5%. An empty plot is a game not reviewed yet.
 */
function MiniLandscape({ wins, lowAt }: { wins: number[] | null; lowAt: number | null }) {
  const n = wins ? wins.length - 1 : 0
  return (
    <svg className={`mini-land ${wins ? '' : 'none'}`} viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={wins ? `How the game went${lowAt !== null ? ', with your clock under 5% from the red rule' : ''}` : 'Not reviewed yet'}>
      <title>{!wins ? 'Not reviewed yet' : lowAt !== null ? 'Your clock was under 5% from the red rule' : 'White’s winning chances through the game'}</title>
      {wins && n > 0 && <path d={`M0,100 ${wins.map((w, i) => `L${(i / n) * 100},${100 - w}`).join(' ')} L100,100 Z`} />}
      <line className="level" x1="0" x2="100" y1="50" y2="50" vectorEffect="non-scaling-stroke" />
      {lowAt !== null && <line className="low" x1={lowAt * 100} x2={lowAt * 100} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

/** A game in a short list: pressing it puts it on the board, pressing it again opens it. */
function GameLine({ game: g, me, on, onShow, onOpen, accuracy, landscape, lowAt, toSolve, onSolve }: LineProps) {
  const res = myResult(g, me)
  const opp = opponentOf(g, me)
  return (
    <li className={`home-game ${on ? 'on' : ''}`} data-game={g.uuid}>
      <button className="home-game-main" onClick={on ? onOpen : onShow} onDoubleClick={onOpen} title={on ? 'Open this game' : undefined}>
        <span className={`score ${res}`} title={RESULT_TEXT[res]}>
          {SCORE_TEXT[res]}
        </span>
        <span className="sr-only">{RESULT_TEXT[res]} </span>
        <span className="home-game-opp">
          {opp.username} <span className="num dim">{opp.rating}</span>
        </span>
        <MiniLandscape wins={landscape} lowAt={lowAt} />
        <span className="dim home-game-when" title={g.timeClass}>
          {shortDate(g.endTime, true)}
        </span>
      </button>
      {toSolve > 0 ? (
        <button className="home-game-solve num" onClick={onSolve} title={`Practise the ${toSolve} ${toSolve === 1 ? 'position' : 'positions'} from this game`}>
          {toSolve}
        </button>
      ) : (
        <span className="home-game-solve" />
      )}
      <span className="num home-game-acc">{accuracy != null ? accuracy.toFixed(1) : ''}</span>
    </li>
  )
}

/** The rating in the time control you've played most in the last 90 days, and how it moved this month. */
function ratingNow(facts: GameFacts[]) {
  if (!facts.length) return null
  const since = facts[0].endTime - 90 * DAY
  const counts = new Map<string, number>()
  for (const f of facts) if (f.endTime >= since) counts.set(f.timeClass, (counts.get(f.timeClass) ?? 0) + 1)
  const timeClass = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? facts[0].timeClass
  const mine = facts.filter((f) => f.timeClass === timeClass && f.rated)
  if (!mine.length) return null
  const now = mine[0].myRating
  const monthStart = new Date()
  monthStart.setDate(1)
  monthStart.setHours(0, 0, 0, 0)
  const thisMonth = mine.filter((f) => f.endTime * 1000 >= monthStart.getTime())
  const month = thisMonth.length ? now - thisMonth[thisMonth.length - 1].myRatingBefore : 0
  return { timeClass, now, month, series: mine.slice(0, 60).map((f) => f.myRating).reverse() }
}

function Welcome({ onUsername }: { onUsername: (u: string) => void }) {
  const [draft, setDraft] = useState('')
  return (
    <main className="home welcome">
      <h1 className="welcome-title">Your chess.com games, reviewed by Stockfish on this computer.</h1>
      <p className="dim welcome-text">A grade for every move, the lines you missed, what's costing you rating points, and positions from your own mistakes to practise. Nothing is uploaded.</p>
      <form
        className="welcome-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (draft.trim()) onUsername(draft.trim())
        }}
      >
        <label>
          <span>chess.com username</span>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} autoFocus />
        </label>
        <button className="btn btn-primary" type="submit" disabled={!draft.trim()}>
          Load my games
        </button>
      </form>
    </main>
  )
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/** Where in a game your clock first fell under the low-clock line, and how low it went; null if it never did. */
function clockScramble(g: ChessComGame, side: 'white' | 'black'): { move: number; lowest: number } | null {
  const base = parseTimeControl(g.timeControl)?.base
  const clocks = clocksFromPgn(g.pgn)
  if (!base || !clocks.length) return null
  const mine = clockSeries(clocks, base)[side]
  const from = mine.findIndex((s) => s / base < LOW_CLOCK)
  return from < 0 ? null : { move: Math.ceil(from / 2), lowest: Math.min(...mine) }
}
