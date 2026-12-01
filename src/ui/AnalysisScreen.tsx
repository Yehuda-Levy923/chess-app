import { Chess } from 'chess.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getBook } from '../openings'
import { bookDepth } from '../openings/book'
import { winPercent } from '../review/accuracy'
import { terminalScore } from '../review/buildReview'
import { getEngine } from '../stockfish/shared'
import type { Score } from '../review/types'
import { themeColor } from './appearance'
import { isPromotion, moveLabel, outcome, parseInput, START_FEN, toPgn } from './boardLine'
import { EngineLines } from './EngineLines'
import { EvalBar } from './EvalBar'
import { GameBoard } from './GameBoard'
import { IconFirst, IconFlip, IconLast, IconNext, IconPrev } from './icons'
import { notForBoard, onScreen, useBoardKeys } from './keys'
import { checkSquare, PromotionPicker, useClickMove } from './LineMoves'
import { useLiveAnalysis, type Live } from './liveAnalysis'
import { localReviewGame, type LocalGame } from './localGame'
import { emptyTree, lineThrough, pathThrough, treeBack, treeDelete, treeEnd, treeFen, treeForward, treeFromLine, treePlay, treePlayUci, type MoveTree } from './moveTree'
import { usePageVisible } from './pageVisible'
import { playMove } from './sound'
import { markFor, TreeMoves } from './TreeMoves'
import './PlayScreen.css'

type Props = {
  /** A game or position sent over from elsewhere in the app */
  seed: { pgn: string; key: number } | null
  onPlayFrom: (fen: string) => void
  /** Opens a review of the whole line, on the move shown */
  onReview: (game: LocalGame, ply: number) => void
}

type Saved = {
  tree: MoveTree
  flipped: boolean
  /** The boards Ctrl+Z goes back to, oldest first */
  past?: MoveTree[]
  /** What the engine made of the positions it has looked at, by FEN */
  scores?: Record<string, Score>
}

/** A score is kept once the search has gone this deep: shallower ones change too much to mark a move by. */
const SCORE_DEPTH = 12
/** The longest the pass over the game spends on one position. */
const PASS_MS = 900
/** How many undo steps are kept across a reload. */
const SAVED_UNDO = 12

// The board as it was left: its moves, side lines, which way up it was, what
// the engine said and the edits that can still be undone.
function saved(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem('analysisBoard') ?? 'null') as Saved | null
    if (s && Array.isArray(s.tree?.nodes) && Array.isArray(s.tree.roots)) return s
  } catch {
    // An unreadable save just means an empty board.
  }
  return { tree: emptyTree(), flipped: false }
}

/**
 * A free board: move either side, paste a FEN or PGN, read Stockfish's lines.
 * A different move at an earlier point starts a side line. The arrow keys
 * walk the line; Ctrl+Z undoes the last change to the moves themselves (a new
 * move, a deleted line, a paste, a reset).
 */
export function AnalysisScreen({ seed, onPlayFrom, onReview }: Props) {
  const [initial] = useState(saved)
  const [tree, setTree] = useState<MoveTree>(initial.tree)
  const [past, setPast] = useState<MoveTree[]>(initial.past ?? [])
  const [flipped, setFlipped] = useState(initial.flipped)
  const [scores, setScores] = useState(() => new Map<string, Score>(Object.entries(initial.scores ?? {})))
  const [engineOn, setEngineOn] = useState(true)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  const [pending, setPending] = useState<{ from: string; to: string } | null>(null)
  const memo = useMemo(() => new Map<string, Live>(), [])
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    try {
      // The scores worth keeping are those of the board and of the boards Ctrl+Z goes back to:
      // a game brought back by undo keeps the marks it had, rather than being searched again.
      const undoable = past.slice(-SAVED_UNDO)
      const fens = new Set([tree, ...undoable].flatMap((t) => [t.start, ...t.nodes.map((n) => n.fen)]))
      const kept = [...fens].flatMap((f) => (scores.has(f) ? [[f, scores.get(f)!] as const] : []))
      localStorage.setItem('analysisBoard', JSON.stringify({ tree, flipped, past: undoable, scores: Object.fromEntries(kept) } satisfies Saved))
    } catch {
      // Not saved; the board still works.
    }
  }, [tree, flipped, past, scores])

  /** Changes the moves themselves; stepping through them doesn't count, so undo only takes back edits. */
  const edit = (next: MoveTree) => {
    setPast((p) => [...p.slice(-80), tree])
    setTree(next)
  }
  const undo = () => {
    if (!past.length) return
    setTree(past[past.length - 1])
    setPast(past.slice(0, -1))
  }

  const say = (text: string, error = false) => {
    setMessage({ text, error })
    if (!error) setTimeout(() => setMessage((m) => (m?.text === text ? null : m)), 1800)
  }

  /** Puts a pasted FEN or PGN on the board, at its last move. */
  const load = (text: string, atStart = false) => {
    const r = parseInput(text)
    if ('error' in r) return say(r.error, true)
    setMessage(null)
    edit(treeFromLine({ ...r.line, ply: atStart ? 0 : r.line.moves.length }))
  }

  useEffect(() => {
    if (seed) load(seed.pgn, true)
    // Only a new seed loads; the board it replaces is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed])

  const fen = treeFen(tree)
  const line = useMemo(() => lineThrough(tree), [tree])

  // Read through a ref so the listeners aren't rebound on every render.
  const latest = useRef({ undo, load })
  latest.current = { undo, load }
  useEffect(() => {
    const typing = (e: Event) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
    const onKey = (e: KeyboardEvent) => {
      if (!onScreen(rootRef.current) || typing(e)) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        latest.current.undo()
      } else if (!notForBoard(e) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFlipped((f) => !f)
      }
    }
    // Ctrl+V anywhere on the page puts the copied game or position on the board.
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text')
      if (!text || !onScreen(rootRef.current) || typing(e)) return
      e.preventDefault()
      latest.current.load(text)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
    }
  }, [])

  // Build the opening book while nothing is happening, so the first move dropped doesn't wait for it.
  useEffect(() => {
    const idle = requestIdleCallback(() => getBook())
    return () => cancelIdleCallback(idle)
  }, [])

  useBoardKeys(rootRef, {
    back: () => setTree(treeBack),
    forward: () => setTree(treeForward),
    first: () => setTree((t) => ({ ...t, at: -1 })),
    last: () => setTree(treeEnd),
  })

  // Off while another page or a review is showing: a live search left running
  // here would hold the one engine for up to fifteen seconds.
  const visible = usePageVisible()
  // The one engine does two jobs here. The position on the board comes first, to the depth a score is
  // kept at. Then every other position of the game is searched to that same depth, so a pasted game
  // gets its whole landscape and its marks without each move being stood on. Only then is the position
  // on the board searched deeper. The lines it already has stay up meanwhile.
  const failed = useRef(new Set<string>())
  const [, retried] = useState(0)
  // Worked out on every render: a position that failed leaves the list through a ref, which no memo would see.
  const unscored = [tree.start, ...tree.nodes.map((n) => n.fen)].filter((f) => !scores.has(f) && !failed.current.has(f))
  const passing = engineOn && visible && scores.has(fen) && unscored.length > 0
  const searching = useLiveAnalysis(fen, engineOn && visible && !passing, memo)
  const live = searching ?? (passing ? (memo.get(fen) ?? null) : null)
  const best = live?.lines[0]
  // What the engine makes of the position, kept once the search is deep enough to go by, and not
  // changed after that: a mark once given to a move stays.
  const found = searching && searching.fen === fen ? (searching.over ?? ((searching.depth ?? 0) >= SCORE_DEPTH ? searching.lines[0]?.score : undefined)) : undefined
  useEffect(() => {
    if (!found) return
    setScores((s) => (s.has(fen) ? s : new Map(s).set(fen, found)))
  }, [fen, found])
  const nextFen = passing ? unscored[0] : undefined
  useEffect(() => {
    if (!nextFen) return
    const abort = new AbortController()
    const over = terminalScore(nextFen)
    const search = over ? Promise.resolve(over) : getEngine().analyse(nextFen, SCORE_DEPTH, PASS_MS, 0, abort.signal).then((a) => a.lines[0]?.score)
    search
      .then((score) => {
        if (abort.signal.aborted) return
        if (score) setScores((s) => (s.has(nextFen) ? s : new Map(s).set(nextFen, score)))
        else {
          failed.current.add(nextFen)
          retried((n) => n + 1)
        }
      })
      .catch((e) => {
        // Stopped because the board moved on: it is picked up again. Anything else is left out, so the pass can end.
        if (abort.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) return
        failed.current.add(nextFen)
        retried((n) => n + 1)
      })
    return () => abort.abort()
  }, [nextFen])
  const position = useMemo(() => {
    const chess = new Chess(fen)
    return { inCheck: chess.inCheck(), turn: chess.turn() }
  }, [fen])

  const opening = useMemo(() => {
    const sans = line.moves.slice(0, line.ply).map((m) => m.san)
    if (!sans.length || line.start !== START_FEN) return null
    const { byPly } = bookDepth(getBook(), sans)
    for (let i = Math.min(byPly.length, sans.length) - 1; i >= 0; i--) if (byPly[i]) return byPly[i]
    return null
  }, [line])

  const doMove = (from: string, to: string, promotion?: string) => {
    const next = treePlay(tree, { from, to, promotion })
    if (!next) return false
    playMove(next.nodes[next.at].san)
    // Stepping onto a move that is already there isn't an edit.
    if (next.nodes.length === tree.nodes.length) setTree(next)
    else edit(next)
    return true
  }

  const tryMove = (from: string, to: string) => {
    if (isPromotion(fen, from, to)) {
      if (!treePlay(tree, { from, to, promotion: 'q' })) return false
      setPending({ from, to })
      return false
    }
    return doMove(from, to)
  }
  const onDrop = ({ sourceSquare, targetSquare }: { sourceSquare: string; targetSquare: string | null }) => !!targetSquare && tryMove(sourceSquare, targetSquare)
  const click = useClickMove(fen, true, tryMove)

  const copy = async (what: 'FEN' | 'PGN') => {
    try {
      await navigator.clipboard.writeText(what === 'FEN' ? fen : toPgn(line))
      say(`${what} copied`)
    } catch {
      say(`The browser wouldn't let the ${what} be copied.`, true)
    }
  }

  const paste = async () => {
    try {
      load(await navigator.clipboard.readText())
    } catch {
      say('Press Ctrl+V to paste a FEN or PGN.', true)
    }
  }

  const orientation = flipped ? 'black' : 'white'
  const empty = tree.nodes.length === 0 && tree.start === START_FEN

  /** Reviews every move of the line on the board, with the side at the bottom of the board as yours. */
  const review = () => {
    const end = line.moves.length ? line.moves[line.moves.length - 1].fen : line.start
    const over = outcome(end, [line.start, ...line.moves.map((m) => m.fen)])
    const result = !over ? '*' : over.winner === 'white' ? '1-0' : over.winner === 'black' ? '0-1' : '1/2-1/2'
    const pgn = toPgn(line, { White: 'White', Black: 'Black', Result: result })
    onReview({ game: localReviewGame(pgn, 'White', 'Black'), me: orientation, searched: new Map() }, line.ply)
  }
  const shownMove = tree.at >= 0 ? tree.nodes[tree.at].uci : null
  const lastMove = shownMove ? ([shownMove.slice(0, 2), shownMove.slice(2, 4)] as [string, string]) : null
  const atEnd = line.ply === line.moves.length
  const scoreAt = (f: string) => scores.get(f) ?? null
  const path = useMemo(() => pathThrough(tree), [tree])
  // The annotator's mark on each move of the line, for the landscape.
  const lineMarks = path.map((id, i) => {
    const node = tree.nodes[id]
    return markFor(scoreAt(node.parent < 0 ? tree.start : tree.nodes[node.parent].fen), scoreAt(node.fen), moveLabel(tree.start, i).white)
  })

  return (
    <div className="analysis" ref={rootRef}>
      <div className="board-col">
        <div className="board-row">
          {/* Always in the layout, so turning the engine on or off never shifts the board. */}
          <div className="analysis-evalslot">
            {engineOn && (best || live?.over) ? <EvalBar score={best?.score ?? live!.over!} orientation={orientation} /> : <div className="evalbar evalbar-off" aria-hidden />}
          </div>
          <div className="analysis-board">
            <GameBoard
              fen={fen}
              orientation={orientation}
              lastMove={lastMove}
              check={checkSquare(fen, position.inCheck)}
              arrows={engineOn && best?.pv[0] ? [{ startSquare: best.pv[0].slice(0, 2), endSquare: best.pv[0].slice(2, 4), color: themeColor('--best-arrow') }] : []}
              allowDragging
              onPieceDrop={onDrop}
              selected={click.selected}
              targets={click.targets}
              onSquareClick={click.onSquareClick}
            />
            {pending && (
              <PromotionPicker
                color={position.turn}
                onPick={(p) => {
                  doMove(pending.from, pending.to, p)
                  setPending(null)
                }}
                onCancel={() => setPending(null)}
              />
            )}
          </div>
        </div>
        <div className="analysis-nav">
          <button className="btn btn-icon" onClick={() => setTree({ ...tree, at: -1 })} disabled={tree.at < 0} aria-label="Start" title="Start (Home)" aria-keyshortcuts="Home">
            <IconFirst />
          </button>
          <button className="btn nav-step" onClick={() => setTree(treeBack(tree))} disabled={tree.at < 0} aria-label="Back a move" title="Back (←)" aria-keyshortcuts="ArrowLeft">
            <IconPrev size={18} />
          </button>
          <button className="btn nav-step" onClick={() => setTree(treeForward(tree))} disabled={atEnd} aria-label="Forward a move" title="Forward (→)" aria-keyshortcuts="ArrowRight">
            <IconNext size={18} />
          </button>
          <button className="btn btn-icon" onClick={() => setTree(treeEnd(tree))} disabled={atEnd} aria-label="End" title="End (End)" aria-keyshortcuts="End">
            <IconLast />
          </button>
          <button className="btn btn-icon btn-quiet" onClick={() => setFlipped((f) => !f)} aria-label="Flip board" title="Flip board (F)" aria-keyshortcuts="F">
            <IconFlip />
          </button>
          <button className="btn btn-quiet" onClick={undo} disabled={!past.length} title="Undo the last change to the moves (Ctrl+Z)" aria-keyshortcuts="Control+Z">
            Undo
          </button>
        </div>
      </div>

      <aside className="panel analysis-panel">
        <div className="panel-head analysis-head">
          {/* The page is named in the sidebar; the panel is headed by what is on the board. */}
          <h1 className="analysis-title" title={opening ? `${opening.eco} ${opening.name}` : undefined}>
            {opening ? opening.name : 'Analysis'}
          </h1>
        </div>
        <EngineLines
          live={live}
          enabled={engineOn}
          onToggle={setEngineOn}
          onPlayLine={(ucis) => {
            let t: MoveTree | null = tree
            for (const u of ucis) t = t && treePlayUci(t, u)
            if (t) edit(t)
          }}
        />
        <LineStrip
          start={tree.start}
          fens={path.map((i) => tree.nodes[i].fen)}
          marks={lineMarks}
          firstMove={moveLabel(tree.start, 0)}
          ply={line.ply}
          scoreAt={scoreAt}
          onPly={(p) => setTree({ ...tree, at: p === 0 ? -1 : path[p - 1] })}
        />
        <div className="analysis-moves">
          {tree.nodes.length ? <TreeMoves tree={tree} onAt={(at) => setTree({ ...tree, at })} scoreAt={scoreAt} /> : empty && <p className="analysis-empty dim">No moves yet</p>}
        </div>
        <div className="analysis-tools">
          <div className="analysis-row">
            <button className="btn btn-primary wide" onClick={review} disabled={!line.moves.length}>
              Review this game
            </button>
            <button className="btn wide" onClick={() => onPlayFrom(fen)}>
              Play from here
            </button>
            <button className="btn btn-quiet" onClick={paste} title="Paste a FEN or PGN (Ctrl+V)" aria-keyshortcuts="Control+V">
              Paste
            </button>
            <button className="btn btn-quiet" onClick={() => copy('FEN')}>
              Copy FEN
            </button>
            <button className="btn btn-quiet" onClick={() => copy('PGN')} disabled={!line.moves.length}>
              Copy PGN
            </button>
            <button className="btn btn-quiet wide" onClick={() => edit(treeDelete(tree))} disabled={tree.at < 0}>
              Delete from here
            </button>
            <button className="btn btn-quiet wide" onClick={() => edit(emptyTree())} disabled={empty}>
              New board
            </button>
          </div>
          <p className={`analysis-message ${message?.error ? 'error' : ''}`} aria-live="polite">
            {message?.text ?? ''}
          </p>
        </div>
      </aside>
    </div>
  )
}

type StripProps = {
  start: string
  /** The position after each move of the line on the board */
  fens: string[]
  /** The mark each of those moves earned, '' for none */
  marks: string[]
  /** The number and colour of the line's first move */
  firstMove: { no: number; white: boolean }
  ply: number
  scoreAt: (fen: string) => Score | null
  onPly: (ply: number) => void
}

/**
 * The line on the board as the game's landscape: White's share of the winning
 * chances at each position the engine has looked at, nothing where it hasn't
 * yet, and the mark each slip earned standing on the move that made it. Press
 * or drag along it to go to a move.
 */
function LineStrip({ start, fens, marks, firstMove, ply, scoreAt, onPly }: StripProps) {
  const n = fens.length
  const shares = [start, ...fens].map((f) => {
    const s = scoreAt(f)
    return s ? winPercent(s) : null
  })
  const x = (i: number) => (n ? (i / n) * 100 : 50)
  // One piece of ground per run of positions that have a score; a lone one is as wide as its move.
  const ground: string[] = []
  for (let a = 0; a <= n; a++) {
    if (shares[a] === null) continue
    let b = a
    while (b < n && shares[b + 1] !== null) b++
    const from = a === b ? Math.max(0, x(a - 0.5)) : x(a)
    const to = a === b ? Math.min(100, x(a + 0.5)) : x(b)
    const top = a === b ? `L${from},${100 - shares[a]!} L${to},${100 - shares[a]!}` : Array.from({ length: b - a + 1 }, (_, k) => `L${x(a + k)},${100 - shares[a + k]!}`).join(' ')
    ground.push(`M${from},100 ${top} L${to},100 Z`)
    a = b
  }
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    onPly(Math.max(0, Math.min(n, Math.round(((e.clientX - box.left) / box.width) * n))))
  }
  // A move number under the landscape every five moves, as on the review's.
  const lead = firstMove.white ? 0 : 1
  const lastNo = firstMove.no + Math.floor((n - 1 + lead) / 2)
  const ticks: number[] = []
  for (let no = Math.ceil(firstMove.no / 5) * 5 || 5; no <= lastNo; no += 5) ticks.push(no)
  return (
    <div className="lineland">
    <div
      className={`linestrip ${n ? '' : 'empty'}`}
      role="slider"
      tabIndex={-1}
      aria-label="The line on the board"
      aria-valuemin={0}
      aria-valuemax={n}
      aria-valuenow={ply}
      onPointerDown={(e) => {
        if (!n) return
        e.currentTarget.setPointerCapture(e.pointerId)
        pick(e)
      }}
      onPointerMove={(e) => n > 0 && e.buttons === 1 && pick(e)}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {ground.map((d, i) => (
          <path key={i} className="linestrip-white" d={d} />
        ))}
        <line className="linestrip-level" x1="0" x2="100" y1="50" y2="50" vectorEffect="non-scaling-stroke" />
      </svg>
      {marks.map(
        (mark, i) =>
          mark &&
          shares[i + 1] !== null && (
            <span key={i} className={`linestrip-mark ${MARK_NAME[mark]}`} style={{ left: `clamp(11px, ${x(i + 1)}%, calc(100% - 11px))`, top: `clamp(9px, ${100 - shares[i + 1]!}%, calc(100% - 9px))` }}>
              {mark}
            </span>
          ),
      )}
      {n > 0 && <span className="linestrip-now" style={{ left: `${x(ply)}%` }} />}
    </div>
      <div className="lineland-axis num" aria-hidden>
        {ticks.map((no) => (
          <span key={no} style={{ left: `${x((no - firstMove.no) * 2 + 1 - lead)}%` }}>
            {no}
          </span>
        ))}
      </div>
    </div>
  )
}

const MARK_NAME: Record<string, string> = { '?!': 'doubtful', '?': 'mistake', '??': 'blunder' }
