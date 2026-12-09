import assert from "node:assert/strict";
import test from "node:test";
import { getControlledBoardIDs, getPlayingBoardOrder } from "../../public/src/board-order";
import { Player } from "../../shared/src/player";

const player = new Player("player", "Player");
const white = { whitePlayer: player, blackPlayer: undefined };
const black = { whitePlayer: undefined, blackPlayer: player };
const other = { whitePlayer: undefined, blackPlayer: undefined };

function playingOrder(matches: (typeof white | typeof black | typeof other)[], columnCount?: number) {
    return getPlayingBoardOrder(matches, getControlledBoardIDs(matches, player.id), player.id, columnCount);
}

test("two-board play puts the controlled board first and prefers White when both are controlled", () => {
    assert.deepEqual(playingOrder([other, other]), [0, 1]);
    assert.deepEqual(playingOrder([other, black]), [1, 0]);
    assert.deepEqual(playingOrder([black, white]), [1, 0]);
    assert.deepEqual(playingOrder([white, black]), [0, 1]);
});

test("three-board play reverses when controlled boards average to the right", () => {
    assert.deepEqual(playingOrder([other, other, black]), [2, 1, 0]);
    assert.deepEqual(playingOrder([other, white, black]), [2, 1, 0]);
    assert.deepEqual(playingOrder([white, black, other]), [0, 1, 2]);
});

test("larger games weigh every controlled board when choosing the direction", () => {
    assert.deepEqual(playingOrder([white, other, other, black, white]), [4, 3, 2, 1, 0]);
    assert.deepEqual(playingOrder([white, black, other, other, white]), [0, 1, 2, 3, 4]);
    assert.deepEqual(playingOrder([other, other, black, other]), [3, 2, 1, 0]);
});

test("a centered average or no controlled boards keeps the original order", () => {
    assert.deepEqual(playingOrder([other, white, other]), [0, 1, 2]);
    assert.deepEqual(playingOrder([white, other, black]), [0, 1, 2]);
    assert.deepEqual(playingOrder([other, other, other]), [0, 1, 2]);
});

test("wrapped grids use the actual columns of the controlled boards", () => {
    assert.deepEqual(playingOrder([other, other, black], 2), [0, 1, 2]);
    assert.deepEqual(playingOrder([other, black, other, other], 2), [3, 2, 1, 0]);
    assert.deepEqual(playingOrder([other, other, black, other], 2), [0, 1, 2, 3]);
});
