import { useEffect, useRef, type ReactNode } from 'react'
import { winPercentFor } from '../review/accuracy'
import { formatScore } from '../review/format'
import type { Score } from '../review/types'
import { moveLabel } from './boardLine'
import { scrollToCurrent } from './MoveList'
import type { MoveTree, TreeNode } from './moveTree'
import { San } from './notation'

type Props = {
  tree: MoveTree
  onAt: (at: number) => void
  /** The engine's score for a position it has searched, or null */
  scoreAt: (fen: string) => Score | null
}

/**
 * The mark an annotator would put on a move, from the winning chances it gave
 * up: 5 points of a hundred is doubtful, 10 a mistake, 15 a blunder.
 */
export function markFor(before: Score | null, after: Score | null, white: boolean): '' | '?!' | '?' | '??' {
  if (!before || !after) return ''
  const color = white ? 'w' : 'b'
  const lost = winPercentFor(before, color) - winPercentFor(after, color)
  return lost >= 15 ? '??' : lost >= 10 ? '?' : lost >= 5 ? '?!' : ''
}

const MARK_CLASS = { '?!': 'doubtful', '?': 'mistake', '??': 'blunder' }

/**
 * The moves as an annotated game is printed: the main line running on, each
 * side line set in under the move it replaces. A move the engine has looked
 * at carries the mark it earned, with the score that earned it. The move on the
 * board gets no score of its own here (the bar beside the board has it), so
 * stepping through the game never re-wraps the lines.
 */
export function TreeMoves({ tree, onAt, scoreAt }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Measured on the next frame, when layout is already done, rather than forcing it mid-update.
    const frame = requestAnimationFrame(() => scrollToCurrent(ref.current))
    return () => cancelAnimationFrame(frame)
  }, [tree.at])

  /** The line starting with move `first`, which is ply `index` of the game, with the side lines that leave it. */
  const run = (first: number, index: number, main: boolean): ReactNode[] => {
    const out: ReactNode[] = []
    let numbered = false
    let id: number | undefined = first
    for (let i = index; id !== undefined; i++) {
      const node: TreeNode = tree.nodes[id]
      const { no, white } = moveLabel(tree.start, i)
      const score = scoreAt(node.fen)
      const mark = markFor(scoreAt(node.parent < 0 ? tree.start : tree.nodes[node.parent].fen), score, white)
      const at = id
      out.push(
        <button key={id} className={`move movetree-move ${id === tree.at ? 'current' : ''}`} onClick={() => onAt(at)}>
          {(white || !numbered) && (
            <span className="move-no num">
              {no}
              {white ? '.' : '...'}
            </span>
          )}
          <span className="move-san">
            <San san={node.san} />
            {mark && <span className={`movetree-mark ${MARK_CLASS[mark]}`}>{mark}</span>}
          </span>
          {score && mark && <span className="movetree-score num">{formatScore(score)}</span>}
        </button>,
      )
      numbered = true
      const siblings: number[] = node.parent < 0 ? tree.roots : tree.nodes[node.parent].children
      if (siblings[0] === id && siblings.length > 1) {
        for (const other of siblings.slice(1)) {
          out.push(
            <span key={`side${other}`} className={`movetree-side ${main ? 'block' : ''}`}>
              {run(other, i, false)}
            </span>,
          )
        }
        // After a side line the game picks up with its move number, as in print.
        numbered = false
      }
      id = node.children[0]
    }
    return out
  }

  return (
    <div className="movetree" ref={ref}>
      {tree.roots.length > 0 && run(tree.roots[0], 0, true)}
    </div>
  )
}
