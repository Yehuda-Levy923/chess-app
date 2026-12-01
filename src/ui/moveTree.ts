import { emptyLine, play, START_FEN, type Line, type LineMove } from './boardLine'

// The analysis board's moves: a tree, so trying another move at an earlier
// point adds a side line instead of throwing the rest of the game away. Pure
// and immutable, like boardLine, so undo is just the tree as it was before.

export type TreeNode = LineMove & {
  /** Index of the move this one follows; -1 for a first move, played from the start position */
  parent: number
  /** Moves tried from the position after this one; the first is the main continuation */
  children: number[]
}

export type MoveTree = {
  start: string
  nodes: TreeNode[]
  /** First moves from the start position */
  roots: number[]
  /** The move on the board, or -1 for the start position */
  at: number
}

export const emptyTree = (start = START_FEN): MoveTree => ({ start, nodes: [], roots: [], at: -1 })

export const treeFen = (tree: MoveTree, at = tree.at): string => (at < 0 ? tree.start : tree.nodes[at].fen)

const continuations = (tree: MoveTree, at: number): number[] => (at < 0 ? tree.roots : tree.nodes[at].children)

/** The moves from the start position to `at`, in order. */
export function pathTo(tree: MoveTree, at = tree.at): number[] {
  const path: number[] = []
  for (let i = at; i >= 0; i = tree.nodes[i].parent) path.unshift(i)
  return path
}

/** The moves of the line that runs through the move on the board: up to it, then the main continuation to its end. */
export function pathThrough(tree: MoveTree): number[] {
  const path = pathTo(tree)
  for (let next = continuations(tree, tree.at)[0]; next !== undefined; next = tree.nodes[next].children[0]) path.push(next)
  return path
}

/** That line as a line of moves, on the move the board is on. */
export function lineThrough(tree: MoveTree): Line {
  const path = pathThrough(tree)
  return { start: tree.start, moves: path.map((i) => ({ san: tree.nodes[i].san, uci: tree.nodes[i].uci, fen: tree.nodes[i].fen })), ply: path.indexOf(tree.at) + 1 }
}

/** A line as a tree with no side lines, on the line's own move. */
export function treeFromLine(line: Line): MoveTree {
  const nodes = line.moves.map((m, i) => ({ ...m, parent: i - 1, children: i + 1 < line.moves.length ? [i + 1] : [] }))
  return { start: line.start, nodes, roots: nodes.length ? [0] : [], at: line.ply - 1 }
}

/**
 * Plays a move from the position on the board. A move already tried from here
 * is stepped onto; a new one becomes a side line, or the continuation if there
 * was none. Returns null when the move is illegal.
 */
export function treePlay(tree: MoveTree, move: { from: string; to: string; promotion?: string }): MoveTree | null {
  const made = play(emptyLine(treeFen(tree)), move)?.moves[0]
  if (!made) return null
  const known = continuations(tree, tree.at).find((i) => tree.nodes[i].uci === made.uci)
  if (known !== undefined) return { ...tree, at: known }
  const added = tree.nodes.length
  const nodes = tree.nodes.map((n, i) => (i === tree.at ? { ...n, children: [...n.children, added] } : n))
  nodes.push({ ...made, parent: tree.at, children: [] })
  return { ...tree, nodes, roots: tree.at < 0 ? [...tree.roots, added] : tree.roots, at: added }
}

export const treePlayUci = (tree: MoveTree, uci: string) => treePlay(tree, { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })

export const treeBack = (tree: MoveTree): MoveTree => (tree.at < 0 ? tree : { ...tree, at: tree.nodes[tree.at].parent })

export function treeForward(tree: MoveTree): MoveTree {
  const next = continuations(tree, tree.at)[0]
  return next === undefined ? tree : { ...tree, at: next }
}

export function treeEnd(tree: MoveTree): MoveTree {
  let at = tree.at
  for (let next = continuations(tree, at)[0]; next !== undefined; next = tree.nodes[next].children[0]) at = next
  return { ...tree, at }
}

/** Removes the move on the board and everything played after it, and steps back to the move before. */
export function treeDelete(tree: MoveTree): MoveTree {
  if (tree.at < 0) return tree
  const gone = new Set<number>()
  const mark = (i: number) => {
    gone.add(i)
    tree.nodes[i].children.forEach(mark)
  }
  mark(tree.at)
  // The kept moves close ranks, so every index has to be rewritten.
  const moved = new Map<number, number>()
  tree.nodes.forEach((_, i) => !gone.has(i) && moved.set(i, moved.size))
  const keep = (list: number[]) => list.filter((i) => !gone.has(i)).map((i) => moved.get(i)!)
  const parent = tree.nodes[tree.at].parent
  return {
    start: tree.start,
    nodes: tree.nodes.filter((_, i) => !gone.has(i)).map((n) => ({ ...n, parent: n.parent < 0 ? -1 : moved.get(n.parent)!, children: keep(n.children) })),
    roots: keep(tree.roots),
    at: parent < 0 ? -1 : moved.get(parent)!,
  }
}
