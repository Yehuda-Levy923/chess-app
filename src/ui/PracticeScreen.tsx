import { Chess } from 'chess.js'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Arrow } from 'react-chessboard'
import type { ChessComGame } from '../chesscom/api'
import { loadReview } from '../review/cache'
import { formatScoreFor } from '../review/format'
import { phaseStarts } from '../review/phases'
import type { Label, Review } from '../review/types'
import { themeColor } from './appearance'
import { EvalGraph } from './EvalGraph'
import { GameBoard } from './GameBoard'
import { clocksFromPgn, parseTimeControl } from './gameInfo'
import { opponentOf, shortDate } from './gameText'
import { useHistory } from './history'
import { useBoardKeys, notForBoard, onScreen } from './keys'
import { LABEL_TEXT } from './labels'
import { useClickMove } from './LineMoves'
import { San } from './notation'
import { loadProgress, loadSolved, practiceOrder, practicePool, REPEAT_AFTER, saveProgress, saveSolved, withResult, type Progress, type Puzzle } from './practice'
import { judge, type Attempt } from './RetryPanel'
import { flare, sparksFrom } from './fire'
import { playCue, playMove } from './sound'
import './PracticeScreen.css'

export type PracticeFocus = { title: string; ids: Set<string> }

type Props = {
  username: string
  focus: PracticeFocus | null
  onClearFocus: () => void
  onOpen: (game: ChessComGame, ply?: number) => void
}

/** What is on the board: a position from the main order, or a missed one come round again. */
type Queue = { order: Puzzle[]; cursor: number; repeat: string | null }

/** Positions from your own games where you went wrong, to find the move you missed. */
export function PracticeScreen({ username, focus, onClearFocus, onOpen }: Props) {
  const { facts, summaries, summariesLoaded, byUuid } = useHistory()
  const rootRef = useRef<HTMLElement>(null)

  const pool = useMemo(() => {
    if (!facts) return []
    const byId = new Map(facts.map((f) => [f.id, f]))
    return practicePool(summaries, (id) => byId.get(id) ?? null, focus?.ids)
  }, [facts, summaries, focus])
  // Ordered once per pool, so solving one doesn't reshuffle the queue under you.
  const order = useMemo(() => practiceOrder(pool, loadSolved()), [pool])
  const byId = useMemo(() => new Map(pool.map((p) => [p.id, p])), [pool])

  const [progress, setProgress] = useState<Progress>(loadProgress)
  // A visit carries on where the last one stopped. Positions still waiting to be got right come back
  // after a couple of others, never first: the one missed a minute ago would be the same puzzle twice.
  const opening = (): Queue => ({
    order,
    cursor: focus ? 0 : Math.max(0, order.findIndex((p) => p.id === progress.next)),
    repeat: null,
  })
  const [queue, setQueue] = useState<Queue>(opening)
  if (queue.order !== order) setQueue(opening())
  const sinceRepeat = useRef(REPEAT_AFTER - 2)
  // Positions of the main order passed this visit, and where that count stood when each one was missed,
  // so a miss comes back after REPEAT_AFTER others rather than counting itself as the first of them.
  const passed = useRef(0)
  const missedAt = useRef(new Map<string, number>())

  const puzzle = (queue.repeat ? byId.get(queue.repeat) : null) ?? order[queue.cursor] ?? null

  const update = (p: Progress) => {
    setProgress(p)
    saveProgress(p)
  }

  const next = () => {
    if (!order.length) return
    // The main order moves on only when its own position was the one on the board.
    const cursor = queue.repeat ? queue.cursor : (queue.cursor + 1) % order.length
    if (!queue.repeat) {
      sinceRepeat.current++
      passed.current++
    }
    const rested = (id: string) => passed.current - (missedAt.current.get(id) ?? -Infinity) > REPEAT_AFTER
    const due = sinceRepeat.current >= REPEAT_AFTER ? progress.again.find((id) => byId.has(id) && id !== puzzle?.id && rested(id)) : undefined
    if (due) sinceRepeat.current = 0
    setQueue({ order, cursor, repeat: due ?? null })
    if (!focus) update({ ...progress, next: order[cursor].id })
  }

  if (!facts || !summariesLoaded) {
    return (
      <main className="practice" ref={rootRef}>
        <h1 className="page-title">Practice</h1>
        <p className="dim practice-lead">{facts ? 'Reading your reviews…' : 'Reading your games…'}</p>
      </main>
    )
  }

  const waiting = progress.again.filter((id) => byId.has(id)).length
  // The other positions of this game already tried: got right first time, or missed and waiting.
  const solvedBefore = loadSolved()
  const stamps = pool.flatMap((p) => {
    if (!puzzle || p.gameId !== puzzle.gameId || p.id === puzzle.id) return []
    const score = solvedBefore.has(p.id) ? (1 as const) : progress.again.includes(p.id) ? (0 as const) : null
    return score === null ? [] : [{ ply: p.index, score }]
  })
  // As many of the latest results as the line has room for beside the count.
  const shownForm = progress.form.slice(-8)
  const tally = (
    <div className="practice-tally-block">
      {/* The run of results as a crosstable scores it: 1 for a position solved first try, 0 for one that wasn't. */}
      <div className="practice-form" role="img" aria-label={`Latest results: ${progress.form.map((f) => (f ? 'solved' : 'missed')).join(', ') || 'none yet'}`}>
        {shownForm.map((won, i) => (
          // Keyed by its place in the whole run, so only a new result arrives.
          <span key={progress.played - shownForm.length + i} className={`score ${won ? 'won' : ''} ${i === shownForm.length - 1 ? 'latest' : ''}`}>
            {won ? 1 : 0}
          </span>
        ))}
      </div>
      {/* One line that is always there, so nothing under the game moves when a run ends. */}
      <p className="practice-run">
        <span className="num">{progress.streak}</span> in a row, best <span className="num">{progress.best}</span>
        {waiting > 0 && (
          <>
            , <span className="num">{waiting}</span> to come back
          </>
        )}
      </p>
    </div>
  )

  return (
    <main className="practice" ref={rootRef}>
      {/* With a position up, its prompt is the page's heading. */}
      {!puzzle && (
        <header className="practice-head">
          <h1 className="page-title">Practice</h1>
        </header>
      )}

      {focus && (
        <p className="practice-focus">
          Only games from <strong>{focus.title}</strong>
          <button className="btn btn-quiet" onClick={onClearFocus}>
            Practise everything
          </button>
        </p>
      )}

      {!puzzle ? (
        <div className="practice-empty">
          <p>{summaries.length ? 'None of your reviewed games here have a mistake or blunder to practise.' : 'Practice positions come from reviewed games, and none are reviewed yet.'}</p>
          <p className="dim">Open any game from Games to review it.</p>
        </div>
      ) : (
        <PuzzleView
          key={puzzle.id}
          puzzle={puzzle}
          repeat={queue.repeat === puzzle.id}
          game={byUuid.get(puzzle.gameId) ?? null}
          me={username.toLowerCase()}
          rootRef={rootRef}
          tally={tally}
          stamps={stamps}
          onResult={(firstTry) => {
            const after = withResult(progress, puzzle.id, firstTry)
            // Streaks of 3, 5, 10 and every 10 after set the fire going.
            if (after.streak === 3 || after.streak === 5 || (after.streak > 0 && after.streak % 10 === 0)) flare()
            update(after)
            // A repeat doesn't move the main order on, so it is counted as if it had.
            if (!firstTry) missedAt.current.set(puzzle.id, passed.current - (queue.repeat === puzzle.id ? 1 : 0))
            if (firstTry) {
              const solved = loadSolved()
              solved.add(puzzle.id)
              saveSolved(solved)
            }
          }}
          onNext={next}
          onOpen={onOpen}
        />
      )}
    </main>
  )
}

type ViewProps = {
  puzzle: Puzzle
  /** A position missed before, come round again */
  repeat: boolean
  game: ChessComGame | null
  me: string
  rootRef: RefObject<HTMLElement | null>
  /** The run of results and the counts, shown at the foot of the panel */
  tally: ReactNode
  /** Results already on this game's other positions, written on its landscape */
  stamps: { ply: number; score: 0 | 1 }[]
  /** Once per puzzle: whether it was solved on the first try without help */
  onResult: (firstTry: boolean) => void
  onNext: () => void
  onOpen: (game: ChessComGame, ply?: number) => void
}

function PuzzleView({ puzzle, repeat, game, me, rootRef, tally, stamps, onResult, onNext, onOpen }: ViewProps) {
  const [review, setReview] = useState<Review | null | 'missing'>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [tried, setTried] = useState<{ fen: string; from: string; to: string } | null>(null)
  const [wrongs, setWrongs] = useState(0)
  const [hinted, setHinted] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [solved, setSolved] = useState(false)
  // Which position of the game is on the board; the puzzle is at puzzle.index.
  const [view, setView] = useState(puzzle.index)
  const reported = useRef(false)

  useEffect(() => {
    let live = true
    loadReview(puzzle.gameId, puzzle.depth).then((r) => live && setReview(r ?? 'missing'))
    return () => {
      live = false
    }
  }, [puzzle.gameId, puzzle.depth])

  const report = (firstTry: boolean) => {
    if (reported.current) return
    reported.current = true
    onResult(firstTry)
  }

  const r = review && review !== 'missing' ? review : null
  const target = r?.moves[puzzle.index] ?? null
  const done = solved || revealed
  const n = r?.moves.length ?? 0
  // Before it's answered you can look back at how the position came about, not ahead at what happened.
  const maxView = done ? n : puzzle.index
  const look = (v: number) => setView(Math.max(0, Math.min(maxView, v)))
  const atPuzzle = view === puzzle.index
  const answering = atPuzzle && !done && attempt?.state !== 'thinking'

  const reveal = () => {
    if (done) return
    setRevealed(true)
    setView(puzzle.index)
    setTried(null)
    report(false)
  }

  const tryMove = (from: string, to: string) => {
    if (!target || !answering) return false
    const chess = new Chess(target.fenBefore)
    let move
    try {
      move = chess.move({ from, to, promotion: 'q' })
    } catch {
      return false
    }
    playMove(move.san)
    const fen = chess.fen()
    setTried({ fen, from, to })
    setAttempt({ state: 'thinking', san: move.san })
    judge(target, from, to).then((a) => {
      setAttempt(a)
      if (a?.state === 'right') {
        playCue('right')
        setTimeout(() => sparksFrom(rootRef.current?.querySelector('.gameboard-mark') ?? null, 40), 60)
        setSolved(true)
        report(wrongs === 0 && !hinted)
      } else {
        playCue('wrong')
        setWrongs((w) => w + 1)
        // Let the wrong move sit long enough to read, then put the position back.
        setTimeout(() => setTried((t) => (t?.fen === fen ? null : t)), 900)
      }
    })
    return true
  }

  useBoardKeys(rootRef, {
    back: () => look(view - 1),
    forward: () => {
      if (view < maxView && r) playMove(r.moves[view].san)
      look(view + 1)
    },
    first: () => look(0),
    last: () => look(maxView),
  })

  // Space or Enter for the next puzzle once this one is done, H for a hint, S to show the answer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (notForBoard(e) || !onScreen(rootRef.current) || e.target instanceof HTMLButtonElement) return
      if ((e.key === ' ' || e.key === 'Enter') && done) onNext()
      else if (e.key === 'h' && !done) setHinted(true)
      else if (e.key === 's' && !done) reveal()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // The board: the puzzle (with your try on it), or another position of the game.
  const puzzleFen = tried?.fen ?? target?.fenBefore ?? null
  const fen = !r || !target ? null : atPuzzle ? puzzleFen! : view === n ? r.moves[n - 1].fenAfter : r.moves[view].fenBefore
  const click = useClickMove(fen ?? '', answering && !tried, tryMove)
  const clocks = useMemo(() => (game ? clocksFromPgn(game.pgn) : []), [game])
  const phases = useMemo(() => (r ? phaseStarts(r) : undefined), [r])

  if (review === null) return <div className="puzzle-loading" />
  if (!r || !target || !target.bestUci || !fen) {
    return (
      <div className="practice-empty">
        <p>This position's review couldn't be read.</p>
        <button className="btn" onClick={onNext}>
          Next position
        </button>
      </div>
    )
  }

  let lastMove: [string, string] | null
  let mark: { square: string; label: Label } | null = null
  const arrows: Arrow[] = []
  if (atPuzzle) {
    const prev = r.moves[puzzle.index - 1]
    lastMove = tried ? [tried.from, tried.to] : prev ? [prev.uci.slice(0, 2), prev.uci.slice(2, 4)] : null
    if (tried && (attempt?.state === 'right' || attempt?.state === 'wrong')) mark = { square: tried.to, label: attempt.state === 'right' ? 'best' : 'mistake' }
    // What you played in the game stays on the board as the move not to make.
    if (!tried) arrows.push({ startSquare: target.uci.slice(0, 2), endSquare: target.uci.slice(2, 4), color: themeColor('--tone-blunder') })
    if (revealed) arrows.push({ startSquare: target.bestUci.slice(0, 2), endSquare: target.bestUci.slice(2, 4), color: themeColor('--best-arrow') })
  } else {
    const m = r.moves[view - 1]
    lastMove = m ? [m.uci.slice(0, 2), m.uci.slice(2, 4)] : null
    if (m) mark = { square: m.uci.slice(2, 4), label: m.label }
  }
  const hintSquare = hinted && !done && atPuzzle && !tried ? target.bestUci.slice(0, 2) : null

  const side = target.color === 'w' ? 'White' : 'Black'
  const opp = game ? opponentOf(game, me) : null
  const mine = (s: Parameters<typeof formatScoreFor>[0]) => formatScoreFor(s, target.color)
  const away = view - puzzle.index
  // Counted the way a player counts: a move is one turn of each side, not one of the two.
  const awayMoves = Math.ceil(Math.abs(away) / 2)

  return (
    <div className="puzzle">
      <header className="puzzle-head">
        <h1 className="puzzle-prompt">{done ? (!solved ? 'The answer' : hinted ? 'Solved with the hint' : wrongs > 0 ? 'Solved, not first try' : 'Solved') : `${side} to move`}</h1>
        <p className="puzzle-context">
          {repeat && <span className="puzzle-repeat">Again. </span>}
          Move {puzzle.moveNumber}
          {opp && game ? (
            <>
              {' '}
              against {opp.username}, {shortDate(game.endTime, true)}
            </>
          ) : null}
          . You played{' '}
          <strong>
            <San san={target.san} />
          </strong>
          , {LABEL_TEXT[target.label].phrase}
          {target.scoreBest && (
            <>
              {' '}
              that took you from <span className="num">{mine(target.scoreBest)}</span> to <span className="num">{mine(target.scoreAfter)}</span>
            </>
          )}
          .
        </p>
      </header>

      <div className="puzzle-board">
        <GameBoard
          fen={fen}
          orientation={puzzle.side}
          lastMove={lastMove}
          mark={mark}
          arrows={arrows}
          hint={hintSquare}
          allowDragging={answering}
          onPieceDrop={({ sourceSquare, targetSquare }) => !!targetSquare && tryMove(sourceSquare, targetSquare)}
          selected={click.selected}
          targets={click.targets}
          onSquareClick={click.onSquareClick}
        />
      </div>

      <section className="puzzle-panel">
        <div className="puzzle-status" aria-live="polite">
          {!atPuzzle && (
            <p className="dim num">
              {awayMoves} {awayMoves === 1 ? 'move' : 'moves'} {away < 0 ? 'before' : 'after'} the position
            </p>
          )}
          {atPuzzle && attempt?.state === 'thinking' && <p className="dim">Checking {attempt.san}</p>}
          {atPuzzle && attempt?.state === 'right' && (
            <p className="right">
              <San san={attempt.san} /> holds it at <span className="num">{mine(attempt.score)}</span>
              {target.bestSan && target.bestSan !== attempt.san ? (
                <>
                  , as good as the engine's <San san={target.bestSan} />
                </>
              ) : null}
              .
            </p>
          )}
          {atPuzzle && attempt?.state === 'wrong' && !revealed && (
            <p>
              <San san={attempt.san} /> leaves you at <span className="num">{mine(attempt.score)}</span>. Try again.
            </p>
          )}
          {atPuzzle && revealed && target.bestSan && (
            <p>
              The engine plays{' '}
              <strong>
                <San san={target.bestSan} />
              </strong>
              {target.scoreBest ? (
                <>
                  , <span className="num">{mine(target.scoreBest)}</span>
                </>
              ) : null}
              .
            </p>
          )}
        </div>

        <div className="puzzle-actions">
          {done ? (
            <button className="btn btn-primary puzzle-next" onClick={onNext} title="Next position (Space or Enter)" aria-keyshortcuts="Space Enter">
              Next position
            </button>
          ) : (
            <>
              <button className="btn" onClick={() => setHinted(true)} disabled={hinted} title="Hint: mark the piece to move (H)" aria-keyshortcuts="H">
                Hint
              </button>
              <button className="btn" onClick={reveal} title="Show the answer (S)" aria-keyshortcuts="S">
                Show answer
              </button>
              <button className="btn btn-quiet" onClick={onNext}>
                Skip
              </button>
            </>
          )}
          {game && (
            <button className="btn btn-quiet" onClick={() => onOpen(game, puzzle.ply)}>
              Open the game
            </button>
          )}
        </div>
        {/* The game the position came from, with the position pinned on it. Before the answer it scrubs back only. */}
        <EvalGraph
          review={r}
          ply={view}
          onPly={look}
          phases={phases}
          clocks={clocks}
          base={game ? (parseTimeControl(game.timeControl)?.base ?? null) : null}
          pin={puzzle.index}
          stamps={stamps}
        />
        {tally}
      </section>
    </div>
  )
}
