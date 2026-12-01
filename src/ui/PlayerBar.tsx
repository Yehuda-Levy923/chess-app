import type { PieceSymbol } from 'chess.js'
import type { ReactNode } from 'react'
import { pieceSetById, useAppearance, type PieceCode } from './appearance'
import type { captures } from './gameInfo'

type Props = {
  side: 'white' | 'black'
  name: ReactNode
  rating?: number
  /** What `captures` worked out for the position on the board */
  taken: ReturnType<typeof captures>
}

/** A player's strip beside the board: their colour, name, the pieces they have taken and their material lead. */
export function PlayerBar({ side, name, rating, taken }: Props) {
  const { appearance } = useAppearance()
  const pieceSet = pieceSetById(appearance.pieces)
  const mine = side === 'white' ? taken.byWhite : taken.byBlack
  const lead = side === 'white' ? taken.lead : -taken.lead
  const color = side === 'white' ? 'b' : 'w'
  return (
    <div className="player">
      <span className={`player-swatch ${side}`} aria-hidden />
      <span className="player-name">{name}</span>
      {!!rating && <span className="num dim">{rating}</span>}
      <span className="player-captures" aria-label={`Captured: ${mine.join(' ') || 'nothing'}`}>
        {groupCaptures(mine).map((group, gi) => (
          <span key={gi} className="capture-group">
            {group.map((t, i) => (
              <img key={i} src={pieceSet.src(`${color}${t.toUpperCase()}` as PieceCode)} alt="" crossOrigin={pieceSet.crossOrigin ? 'anonymous' : undefined} />
            ))}
          </span>
        ))}
        {lead > 0 && <span className="player-lead num">+{lead}</span>}
      </span>
    </div>
  )
}

/** Runs of the same piece type, so captured pawns stack together. */
function groupCaptures(pieces: PieceSymbol[]): PieceSymbol[][] {
  const groups: PieceSymbol[][] = []
  for (const p of pieces) {
    const last = groups[groups.length - 1]
    if (last && last[0] === p) last.push(p)
    else groups.push([p])
  }
  return groups
}
