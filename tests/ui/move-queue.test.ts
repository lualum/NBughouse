import assert from "node:assert/strict";
import test from "node:test";
import { getQueuedMoveAction } from "../../public/src/move-queue";
import { Color, PieceType } from "../../shared/src/chess";
import { Player } from "../../shared/src/player";
import { Match } from "../../shared/src/room";
import { drop, gameFor, move, play } from "../helpers";

function threeBoards() {
    const game = gameFor("default");
    const middle = game.matches[0];
    middle.flipped = true;
    game.matches = [new Match(), middle, new Match()];
    middle.setPlayer(new Player("mover"), Color.WHITE);
    middle.setPlayer(new Player("opponent"), Color.BLACK);
    middle.chess.turn = Color.BLACK;
    return { game, middle };
}

for (const recipient of [0, 2]) {
    test(`A middle-board premove routes a newly available capture to teammate board ${recipient}`, () => {
        const { game, middle } = threeBoards();
        middle.chess.board[4][0] = { color: Color.WHITE, type: PieceType.ROOK };
        middle.chess.board[2][3] = { color: Color.BLACK, type: PieceType.KNIGHT };
        const queued = move(4, 0, 4, 4);
        middle.queued.moves.push(queued, move(4, 4, 5, 4));
        const action = () => getQueuedMoveAction(game, 1, "mover");

        assert.equal(action(), "wait");
        play(game, move(2, 3, 4, 4), 1);
        assert.equal(action(), "choose-recipient");
        assert.equal(getQueuedMoveAction(game, 1, "opponent"), "discard");
        queued.captureRecipient = recipient;
        assert.equal(action(), "send");
        play(game, queued, 1);
        middle.queued.moves.shift();

        assert.equal(game.matches[recipient].chess.blackPocket.get(PieceType.KNIGHT), 1);
        assert.equal(game.matches[2 - recipient].chess.blackPocket.has(PieceType.KNIGHT), false);
        assert.equal(action(), "wait");
    });
}

test("A queued move plays without a recipient if its target has moved away", () => {
    const { game, middle } = threeBoards();
    middle.chess.board[4][0] = { color: Color.WHITE, type: PieceType.ROOK };
    middle.chess.board[4][4] = { color: Color.BLACK, type: PieceType.KNIGHT };
    middle.queued.moves.push(move(4, 0, 4, 4));
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "wait");
    play(game, move(4, 4, 2, 3), 1);
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "send");
});

test("A recipient chosen before the turn is retained for the queued capture", () => {
    const { game, middle } = threeBoards();
    middle.chess.board[4][0] = { color: Color.WHITE, type: PieceType.ROOK };
    middle.chess.board[4][4] = { color: Color.BLACK, type: PieceType.KNIGHT };
    const queued = { ...move(4, 0, 4, 4), captureRecipient: 0 };
    middle.queued.moves.push(queued);
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "wait");
    play(game, move(0, 7, 0, 6), 1);
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "send");
    play(game, queued, 1);
    assert.equal(game.matches[0].chess.blackPocket.get(PieceType.KNIGHT), 1);
    assert.equal(game.matches[2].chess.blackPocket.has(PieceType.KNIGHT), false);
});

test("A queued capture is discarded if the opponent pins its source", () => {
    const { game, middle } = threeBoards();
    middle.chess.board[6][7] = { color: Color.WHITE, type: PieceType.ROOK };
    middle.chess.board[6][4] = { color: Color.BLACK, type: PieceType.KNIGHT };
    middle.chess.board[2][3] = { color: Color.BLACK, type: PieceType.ROOK };
    middle.queued.moves.push(move(6, 7, 6, 4));
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "wait");
    play(game, move(2, 3, 2, 7), 1);
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "discard");
});

test("A queued drop is discarded when another board spends its shared piece", () => {
    const { game, middle } = threeBoards();
    game.config.pocketShare = "shared";
    middle.chess.whitePocket.set(PieceType.KNIGHT, 1);
    game.matches[0].chess.whitePocket.set(PieceType.KNIGHT, 1);
    middle.queued.moves.push(drop(Color.WHITE, PieceType.KNIGHT, 4, 4));
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "wait");
    play(game, drop(Color.WHITE, PieceType.KNIGHT, 4, 4), 0);
    assert.equal(getQueuedMoveAction(game, 1, "mover"), "discard");
});
