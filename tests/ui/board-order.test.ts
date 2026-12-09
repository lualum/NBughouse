import assert from "node:assert/strict";
import test from "node:test";
import { getControlledBoardIDs, getPlayingBoardOrder } from "../../public/src/board-order";
import { Player } from "../../shared/src/player";

const player = new Player("player", "Player");
const white = { whitePlayer: player, blackPlayer: undefined };
const black = { whitePlayer: undefined, blackPlayer: player };
const other = { whitePlayer: undefined, blackPlayer: undefined };

function playingOrder(matches: (typeof white | typeof black | typeof other)[]) {
    return getPlayingBoardOrder(matches, getControlledBoardIDs(matches, player.id), player.id);
}

test("two-board play puts the controlled board first and prefers White when both are controlled", () => {
    assert.deepEqual(playingOrder([other, other]), [0, 1]);
    assert.deepEqual(playingOrder([other, black]), [1, 0]);
    assert.deepEqual(playingOrder([black, white]), [1, 0]);
    assert.deepEqual(playingOrder([white, black]), [0, 1]);
});

test("larger games start with the nearest controlled board and preserve index order with wraparound", () => {
    assert.deepEqual(playingOrder([other, black, white, other, other]), [1, 2, 3, 4, 0]);
    assert.deepEqual(playingOrder([other, other, black, white, other]), [3, 2, 1, 0, 4]);
    assert.deepEqual(playingOrder([other, white, other]), [1, 2, 0]);
    assert.deepEqual(playingOrder([other, other, other, black]), [3, 2, 1, 0]);
});
