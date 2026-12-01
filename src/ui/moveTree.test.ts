import { describe, expect, it } from 'vitest'
import { emptyTree, lineThrough, pathTo, treeBack, treeDelete, treeEnd, treeFromLine, treePlayUci, type MoveTree } from './moveTree'

const playAll = (tree: MoveTree, ucis: string[]) => ucis.reduce((t, u) => treePlayUci(t, u)!, tree)
const sans = (tree: MoveTree, path = pathTo(tree)) => path.map((i) => tree.nodes[i].san)

describe('move tree', () => {
  it('keeps the game when another move is tried earlier', () => {
    const game = playAll(emptyTree(), ['e2e4', 'e7e5', 'g1f3', 'b8c6'])
    const tried = treePlayUci(treeBack(treeBack(game)), 'f2f4')!
    expect(sans(tried)).toEqual(['e4', 'e5', 'f4'])
    // The game is still the main continuation after 1...e5.
    expect(sans(tried, pathTo(treeEnd(treeBack(tried))))).toEqual(['e4', 'e5', 'Nf3', 'Nc6'])
  })

  it('steps onto a move that was already tried instead of adding it twice', () => {
    const game = playAll(emptyTree(), ['e2e4', 'e7e5'])
    const again = playAll({ ...game, at: -1 }, ['e2e4', 'e7e5'])
    expect(again.nodes).toHaveLength(2)
    expect(again.at).toBe(game.at)
  })

  it('rejects an illegal move', () => {
    expect(treePlayUci(emptyTree(), 'e2e5')).toBeNull()
  })

  it('reads the line through the side line being looked at', () => {
    const game = playAll(emptyTree(), ['e2e4', 'e7e5', 'g1f3'])
    const side = playAll(treeBack(game), ['f2f4', 'e5f4'])
    const line = lineThrough(treeBack(side))
    expect(line.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'f4', 'exf4'])
    expect(line.ply).toBe(3)
  })

  it('round-trips a plain line', () => {
    const line = lineThrough(playAll(emptyTree(), ['d2d4', 'd7d5', 'c2c4']))
    expect(lineThrough(treeFromLine(line))).toEqual(line)
  })

  it('deletes a side line and leaves the game intact', () => {
    const game = playAll(emptyTree(), ['e2e4', 'e7e5', 'g1f3'])
    const side = playAll(treeBack(game), ['f2f4', 'e5f4'])
    const cut = treeDelete(treeBack(side))
    expect(sans(cut)).toEqual(['e4', 'e5'])
    expect(sans(cut, pathTo(treeEnd(cut)))).toEqual(['e4', 'e5', 'Nf3'])
    expect(cut.nodes).toHaveLength(3)
  })
})
