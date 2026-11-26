import { Chess } from 'chess.js'
import { memo, startTransition, useCallback, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Chessboard, defaultArrowOptions, type Arrow, type ChessboardOptions, type PieceDropHandlerArgs, type PieceRenderObject } from 'react-chessboard'
import type { Label } from '../review/types'
import { boardById, PIECE_CODES, pieceSetById, useAppearance, type PieceSetDef } from './appearance'
import { Badge } from './Badge'
import { usePageVisible } from './pageVisible'
import './GameBoard.css'

type Props = {
  fen: string
  orientation?: 'white' | 'black'
  arrows?: Arrow[]
  /** Squares tinted as the last move */
  lastMove?: [string, string] | null
  /** Classification mark pinned to a square, the way chess.com shows the move just played */
  mark?: { square: string; label: Label } | null
  check?: string | null
  /** A square ringed as a hint, e.g. the piece to move in a puzzle */
  hint?: string | null
  allowDragging?: boolean
  onPieceDrop?: (args: PieceDropHandlerArgs) => boolean
  /** Small boards (thumbnails, previews) skip coordinates and animation */
  small?: boolean
  /** Click-to-move: the picked-up piece's square, and where it can go */
  selected?: string | null
  targets?: string[]
  onSquareClick?: (square: string) => void
}

const pieceCache = new Map<string, PieceRenderObject>()

function piecesFor(set: PieceSetDef): PieceRenderObject {
  const hit = pieceCache.get(set.id)
  if (hit) return hit
  const pieces: PieceRenderObject = {}
  for (const code of PIECE_CODES) {
    pieces[code] = (props) => (
      <img
        src={set.src(code)}
        alt=""
        draggable={false}
        crossOrigin={set.crossOrigin ? 'anonymous' : undefined}
        style={{ width: '100%', height: '100%', display: 'block', ...props?.svgStyle }}
      />
    )
  }
  pieceCache.set(set.id, pieces)
  return pieces
}

const NO_ARROWS: Arrow[] = []

type Landed = { from: string; fen: string; move: [string, string]; check: string | null }

/** The position after dropping a piece from `from` to `to`, or null if that isn't a legal move. */
function land(fen: string, from: string, to: string): Landed | null {
  try {
    const chess = new Chess(fen)
    chess.move({ from, to, promotion: 'q' })
    const turn = chess.turn()
    const king = chess.inCheck() ? chess.board().flat().find((p) => p?.type === 'k' && p.color === turn)?.square ?? null : null
    return { from: fen, fen: chess.fen(), move: [from, to], check: king }
  } catch {
    return null
  }
}
const COORD: CSSProperties = { fontSize: 'max(10px, 2cqw)', fontWeight: 600 }

/**
 * Memoised, with its callbacks held in refs: the review re-renders once a
 * frame while the engine streams, and the board should only redraw when what
 * it shows changes, so a piece mid-slide never loses a frame.
 */
export const GameBoard = memo(function GameBoard({ fen: givenFen, orientation = 'white', arrows: givenArrows = NO_ARROWS, lastMove: givenLastMove, mark: givenMark, check: givenCheck, hint, allowDragging = false, onPieceDrop, small = false, selected, targets, onSquareClick }: Props) {
  // A dropped piece lands in the drop's own frame. The screen's update arrives as a transition
  // (below), a frame or more later, so until the position it passes in changes, the board shows
  // the position after the move itself; otherwise the old board would flash for a frame.
  const [landed, setLanded] = useState<Landed | null>(null)
  if (landed && landed.from !== givenFen) setLanded(null)
  const shown = landed?.from === givenFen ? landed : null
  const fen = shown?.fen ?? givenFen
  const arrows = shown ? NO_ARROWS : givenArrows
  const lastMove = shown?.move ?? givenLastMove
  const mark = shown ? null : givenMark
  const check = shown ? shown.check : givenCheck
  const fenNow = useRef(givenFen)
  fenNow.current = givenFen

  const { appearance } = useAppearance()
  const board = boardById(appearance.board)
  const pieces = useMemo(() => piecesFor(pieceSetById(appearance.pieces)), [appearance.pieces])

  const drop = useRef(onPieceDrop)
  drop.current = onPieceDrop
  const click = useRef(onSquareClick)
  click.current = onSquareClick
  // The screen's own update after a drop (move list, engine, opening name) renders as a transition,
  // so the board paints the piece on its new square first instead of waiting for all of it.
  const onDrop = useCallback((args: PieceDropHandlerArgs) => {
    let accepted = false
    startTransition(() => {
      accepted = drop.current?.(args) ?? false
    })
    if (accepted && args.targetSquare) setLanded(land(fenNow.current, args.sourceSquare, args.targetSquare))
    return accepted
  }, [])
  const onClick = useCallback(({ square }: { square: string }) => click.current?.(square), [])
  const clickable = !!onSquareClick

  // Keys for what's drawn, so a new array with the same contents doesn't count as a change.
  const lastKey = lastMove?.join() ?? ''
  const targetKey = targets?.join() ?? ''
  const arrowKey = arrows.map((a) => a.startSquare + a.endSquare + a.color).join()
  const markLabel = mark?.label
  const markSquare = mark?.square
  // Keyed on arrowKey, not the array's identity.
  const shownArrows = useMemo(() => arrows, [arrowKey])

  const squareStyles = useMemo(() => {
    const styles: Record<string, CSSProperties> = {}
    if (lastKey) for (const sq of lastKey.split(',')) styles[sq] = { background: 'var(--last-move)' }
    if (hint) styles[hint] = { ...styles[hint], boxShadow: 'inset 0 0 0 4px var(--hint, rgb(232 116 46 / 0.9))' }
    if (check) styles[check] = { ...styles[check], boxShadow: 'inset 0 0 0 3px var(--check)', background: 'var(--check-fill)' }
    if (selected) styles[selected] = { ...styles[selected], background: 'var(--last-move)' }
    return styles
  }, [lastKey, hint, check, selected])

  const visible = usePageVisible()

  const showCoords = appearance.coordinates && !small

  const options = useMemo((): ChessboardOptions => {
    const targetSet = new Set(targetKey ? targetKey.split(',') : [])
    return {
      position: fen,
      boardOrientation: orientation,
      pieces,
      arrows: shownArrows,
      squareStyles,
      allowDragging,
      // Only the side to move can be picked up.
      canDragPiece: ({ piece }) => piece.pieceType[0] === fen.split(' ')[1],
      allowDrawingArrows: !small,
      onPieceDrop: onDrop,
      onSquareClick: clickable ? onClick : undefined,
      showNotation: showCoords,
      showAnimations: !small,
      animationDurationInMs: 160,
      lightSquareStyle: { backgroundColor: board.image ? 'transparent' : board.light },
      darkSquareStyle: { backgroundColor: board.image ? 'transparent' : board.dark },
      lightSquareNotationStyle: { ...COORD, color: board.dark },
      darkSquareNotationStyle: { ...COORD, color: board.light },
      dropSquareStyle: { boxShadow: 'inset 0 0 0 3px rgb(255 255 255 / 0.55)' },
      arrowOptions: { ...defaultArrowOptions, opacity: 0.8, arrowStartOffset: 0.28 },
      squareRenderer: ({ square, children }) => (
        <div style={{ width: '100%', height: '100%', ...squareStyles[square] }}>
          {children}
          {targetSet.has(square) && <span className="gameboard-target" aria-hidden />}
          {markLabel && markSquare === square && (
            <span className={`gameboard-mark ${markLabel === 'brilliant' || markLabel === 'great' ? 'celebrate' : ''}`}>
              <Badge label={markLabel} size={28} />
            </span>
          )}
        </div>
      ),
      }
  }, [fen, orientation, pieces, shownArrows, squareStyles, allowDragging, small, onDrop, clickable, onClick, showCoords, board, targetKey, markLabel, markSquare])

  return (
    <div className={`gameboard ${small ? 'small' : ''}`} style={{ background: board.dark }}>
      {board.image && <img className="gameboard-image" src={board.image} alt="" draggable={false} crossOrigin={board.crossOrigin ? 'anonymous' : undefined} />}
      {visible && <Chessboard options={options} />}
    </div>
  )
})
