import assert from "node:assert/strict";
import test from "node:test";
import { Color, PieceType } from "../../shared/src/chess";
import { GameConfig } from "../../shared/src/config";
import { Game, Match, Room, Team } from "../../shared/src/room";
import { drop, gameFor, move, play } from "../helpers";

function threeBoards(variant = "default") {
    const game = gameFor(variant);
    game.matches = [new Match(180000, true), game.matches[0], new Match(180000, false)];
    const chess = game.matches[1].chess;
    chess.board[4][0] = { type: PieceType.ROOK, color: Color.WHITE };
    chess.board[4][3] = { type: PieceType.KNIGHT, color: Color.BLACK };
    return game;
}

test("Independent is the default for new and missing serialized settings", () => {
    assert.equal(new GameConfig().pocketShare, "none");
    assert.equal(GameConfig.deserialize({}).pocketShare, "none");
    for (const mode of ["none", "color", "shared"])
        assert.equal(GameConfig.deserialize({ "pocket-share": mode }).pocketShare, mode);
});

test("Independent recipients are adjacent boards without wraparound", () => {
    const game = threeBoards();
    assert.deepEqual(game.getCaptureRecipientBoards(0), [1]);
    assert.deepEqual(game.getCaptureRecipientBoards(1), [0, 2]);
    assert.deepEqual(game.getCaptureRecipientBoards(2), [1]);
});

test("None disables pockets and captures never transfer pieces", () => {
    const game = threeBoards();
    game.config.pocketShare = "disabled";
    assert.equal(game.canMove(1, move(4, 0, 4, 3)), true);
    play(game, move(4, 0, 4, 3), 1);
    for (const match of game.matches) {
        assert.equal(match.chess.whitePocket.size, 0);
        assert.equal(match.chess.blackPocket.size, 0);
    }
    assert.equal(GameConfig.deserialize({ "pocket-share": "disabled" }).pocketShare, "disabled");
});

for (const recipient of [0, 2]) {
    test(`Independent capture sends only to selected board ${recipient}, using its teammate's piece color`, () => {
        const game = threeBoards();
        const action = { ...move(4, 0, 4, 3), captureRecipient: recipient };
        play(game, action, 1);
        for (let boardID = 0; boardID < 3; boardID++) {
            for (const color of [Color.WHITE, Color.BLACK]) {
                const receives = boardID === recipient &&
                    color === (recipient === 0 ? Color.BLACK : Color.WHITE);
                assert.equal(game.matches[boardID].chess.getPocket(color).get(PieceType.KNIGHT) ?? 0,
                    receives ? 1 : 0);
            }
        }
        const restored = Game.deserialize(JSON.parse(JSON.stringify(game.serialize())));
        const color = recipient === 0 ? Color.BLACK : Color.WHITE;
        restored.matches[recipient].chess.turn = color;
        play(restored, drop(color, PieceType.KNIGHT, 4, 4), recipient);
        assert.equal(restored.matches[recipient].chess.getPocket(color).has(PieceType.KNIGHT), false);
    });
}

test("Independent captures with two recipients require a valid choice before changing state", () => {
    const game = threeBoards();
    const action = move(4, 0, 4, 3);
    const before = game.serialize();
    assert.equal(game.canMove(1, action), false);
    for (const captureRecipient of [-1, 1, 3, 0.5, NaN])
        assert.equal(game.canMove(1, { ...action, captureRecipient }), false);
    assert.deepEqual(game.serialize(), before);
    assert.equal(game.canMove(1, move(4, 0, 5, 0)), true);
});

test("Independent drops do not spend another pocket or start its cooldown", () => {
    const game = threeBoards("taijitu");
    for (const match of game.matches) match.chess.whitePocket.set(PieceType.KNIGHT, 2);
    play(game, drop(Color.WHITE, PieceType.KNIGHT, 5, 3), 1, 1000);
    assert.equal(game.matches[1].chess.whitePocket.get(PieceType.KNIGHT), 1);
    for (const boardID of [0, 2]) {
        assert.equal(game.matches[boardID].chess.whitePocket.get(PieceType.KNIGHT), 2);
        assert.equal(game.matches[boardID].chess.whitePocketCooldown, 0);
    }
});

for (const pocketShare of ["color", "shared"] as const) {
    test(`${pocketShare}: captures pool material and a drop spends it everywhere, including flipped boards`, () => {
        const game = threeBoards("taijitu");
        game.config.pocketShare = pocketShare;
        play(game, move(4, 0, 4, 3), 1, 1000);
        for (const match of game.matches) {
            for (const color of [Color.WHITE, Color.BLACK]) {
                const pooled = pocketShare === "shared" || match.getTeam(color) === Team.RED;
                assert.equal(match.chess.getPocket(color).get(PieceType.KNIGHT) ?? 0, pooled ? 1 : 0);
            }
        }
        game.matches[0].chess.board[4][0] = { type: PieceType.ROOK, color: Color.BLACK };
        game.matches[0].chess.board[4][3] = { type: PieceType.KNIGHT, color: Color.WHITE };
        play(game, move(4, 0, 4, 3), 0, 1000);
        const restored = Game.deserialize(JSON.parse(JSON.stringify(game.serialize())));
        play(restored, drop(Color.BLACK, PieceType.KNIGHT, 4, 4), 0, 2000);
        for (const match of restored.matches) {
            for (const color of [Color.WHITE, Color.BLACK]) {
                const pooled = pocketShare === "shared" || match.getTeam(color) === Team.RED;
                assert.equal(match.chess.getPocket(color).get(PieceType.KNIGHT) ?? 0, pooled ? 1 : 0);
                assert.equal(match.chess.getPocketCooldown(color), pooled ? 12000 : 0);
            }
        }
    });
}

test("Independent en passant and capture promotions require a recipient too", () => {
    const game = threeBoards();
    const chess = game.matches[1].chess;
    chess.board[3][4] = { type: PieceType.PAWN, color: Color.WHITE };
    chess.board[3][3] = { type: PieceType.PAWN, color: Color.BLACK };
    chess.enPassantTarget = { loc: "board", row: 2, col: 3 };
    const enPassant = move(3, 4, 2, 3);
    assert.equal(game.canMove(1, enPassant), false);
    play(game, { ...enPassant, captureRecipient: 2 }, 1);
    assert.equal(game.matches[2].chess.whitePocket.get(PieceType.PAWN), 1);
    chess.turn = Color.WHITE;
    chess.board[1][0] = { type: PieceType.PAWN, color: Color.WHITE };
    chess.board[0][1] = { type: PieceType.ROOK, color: Color.BLACK };
    const promotion = { ...move(1, 0, 0, 1), promotion: PieceType.KNIGHT };
    assert.equal(game.canMove(1, promotion), false);
    play(game, { ...promotion, captureRecipient: 0 }, 1);
    assert.equal(game.matches[0].chess.blackPocket.get(PieceType.ROOK), 1);
});

test("A pooled king is counted once for Koedem, regardless of how many pockets display it", () => {
    const game = threeBoards("koedem");
    game.config.pocketShare = "color";
    for (const match of game.matches) {
        match.chess.board = Array.from({ length: 8 }, () => Array(8).fill(undefined));
        const color = match.getTeam(Color.WHITE) === Team.RED ? Color.WHITE : Color.BLACK;
        match.chess.getPocket(color).set(PieceType.KING, 2);
    }
    assert.equal(game.checkKingAccumulation(), undefined);
});

test("Half Piece uses a saved positive integer factor and defaults to two", () => {
    const room = new Room("half-piece");
    assert.equal(room.game.config.halfPieceFactor, 2);
    for (const factor of [0, -1, 1.5, Infinity, NaN]) {
        assert.equal(room.updateConfig({ halfPieceFactor: factor }), false);
        assert.equal(GameConfig.deserialize({ "half-piece-factor": factor }).halfPieceFactor, 2);
    }
    assert.equal(room.updateConfig({ initialBoard: "half-piece", halfPieceFactor: 3 }), true);
    const restored = Game.deserialize(room.game.serialize());
    assert.equal(restored.config.initialBoard, "half-piece");
    assert.equal(restored.config.halfPieceFactor, 3);
});

test("Half Piece switches sharing to Everyone on enable and Independent on disable", () => {
    const room = new Room("half-piece-sharing");
    room.updateConfig({ initialBoard: "960+half-piece", pocketShare: "none" });
    assert.equal(room.game.config.pocketShare, "shared");

    room.updateConfig({ initialBoard: "960+half-piece", pocketShare: "color", halfPieceFactor: 3 });
    assert.equal(room.game.config.pocketShare, "color");

    room.updateConfig({ initialBoard: "960", pocketShare: "color" });
    assert.equal(room.game.config.pocketShare, "none");
    assert.equal(room.game.config.halfPieceFactor, 3);
});

test("independent Half Piece pockets can drop a whole piece and preserve the remainder", () => {
    let game = threeBoards("half-piece");
    game.config.halfPieceFactor = 3;
    const color = Color.WHITE;
    const type = PieceType.KNIGHT;
    const place = drop(color, type, 4, 4);
    const capture = { ...move(4, 0, 4, 3), captureRecipient: 2 };
    const initialPosition = game.matches[2].chess.getRepetitionPosition();

    for (let count = 1; count <= 4; count++) {
        const source = game.matches[1].chess;
        source.turn = Color.WHITE;
        source.board[4][0] = { type: PieceType.ROOK, color: Color.WHITE };
        source.board[4][3] = { type, color: Color.BLACK };
        play(game, capture, 1);
        game = Game.deserialize(JSON.parse(JSON.stringify(game.serialize())));

        const recipient = game.matches[2].chess;
        assert.equal(recipient.getPocket(color).get(type) ?? 0, Math.floor(count / 3));
        assert.equal(recipient.getPocketParts(color).get(type) ?? 0, count % 3);
        assert.equal(recipient.isLegal(place, false, game.getMoveRules()), count >= 3);
        assert.notEqual(recipient.getRepetitionPosition(), initialPosition);
        assert.equal(game.matches[0].chess.getPocketParts(Color.BLACK).has(type), false);
    }

    const recipient = game.matches[2].chess;
    assert.equal(recipient.clone().getPocketParts(color).get(type), 1);
    play(game, place, 2);
    assert.equal(recipient.getPocket(color).has(type), false);
    assert.equal(recipient.getPocketParts(color).get(type), 1);
});

test("Half Piece uses the existing team pool for both capture fractions and drops", () => {
    const game = threeBoards("half-piece");
    game.config.pocketShare = "color";
    const type = PieceType.KNIGHT;
    for (let count = 1; count <= 3; count++) {
        const source = game.matches[1].chess;
        source.turn = Color.WHITE;
        source.board[4][0] = { type: PieceType.ROOK, color: Color.WHITE };
        source.board[4][3] = { type, color: Color.BLACK };
        play(game, move(4, 0, 4, 3), 1);
    }
    play(game, drop(Color.WHITE, type, 4, 4), 2);

    for (const match of game.matches) {
        for (const color of [Color.WHITE, Color.BLACK]) {
            assert.equal(match.chess.getPocket(color).has(type), false);
            assert.equal(match.chess.getPocketParts(color).get(type) ?? 0,
                match.getTeam(color) === Team.RED ? 1 : 0);
        }
    }
});

test("Koedem kings stay whole when Half Piece is enabled", () => {
    const game = threeBoards("koedem+half-piece");
    const source = game.matches[1].chess;
    source.board[0][7] = undefined;
    source.board[4][3] = { type: PieceType.KING, color: Color.BLACK };
    play(game, { ...move(4, 0, 4, 3), captureRecipient: 2 }, 1);

    const recipient = game.matches[2].chess;
    assert.equal(recipient.getPocket(Color.WHITE).get(PieceType.KING), 1);
    assert.equal(recipient.getPocketParts(Color.WHITE).has(PieceType.KING), false);
});
