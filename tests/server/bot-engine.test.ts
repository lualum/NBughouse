import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Chess, Color, PieceType } from "../../shared/src/chess";
import { BOT_DEPTHS } from "../../shared/src/bots";
import { botFen, botLegalMoves } from "../../shared/src/bot-position";

test("browser worker loads Sjeng beneath a deployment base path without shared memory", () => {
    const chess = new Chess();
    const moves = [...botLegalMoves(chess, {}).keys()];
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-sjeng-worker.cjs", import.meta.url))],
        { input: JSON.stringify({ fen: botFen(chess), depth: 3, moves, milliseconds: 100 }),
            encoding: "utf8", timeout: 15000 });
    const result = JSON.parse(output.trim()) as { line: string; requests: string[] };
    assert.ok(moves.includes(result.line.split(" ")[1]));
    assert.deepEqual(result.requests, ["https://example.test/project/assets/engine/sjeng/sjeng.wasm"]);
});

test("vendored WASM engine returns an app-legal bughouse move at all nine levels", () => {
    const cases = BOT_DEPTHS.map((depth, index) => {
        const chess = new Chess();
        if (index % 2) {
            chess.doMove({ from: { loc: "board", row: 6, col: 4 }, to: { loc: "board", row: 4, col: 4 } });
            chess.blackPocket.set(PieceType.KNIGHT, 1);
        } else chess.whitePocket.set(PieceType.PAWN, 1);
        return { depth, fen: botFen(chess), moves: [...botLegalMoves(chess, {}).keys()] };
    });
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-engine.cjs", import.meta.url))],
        { input: JSON.stringify(cases), encoding: "utf8", timeout: 20000 });
    const results = JSON.parse(output.trim().split("\n").at(-1)!) as string[];
    assert.equal(results.length, 9);
    results.forEach((move, index) => assert.ok(cases[index].moves.includes(move), `Level ${index + 1}: ${move}`));
    assert.equal(Color.WHITE, 1);
});

test("lower levels take a free queen", () => {
    const cases = BOT_DEPTHS.slice(0, 6).map((depth, index) => {
        const chess = new Chess();
        chess.board = chess.board.map(row => row.map(() => undefined));
        chess.whiteCastleShort = chess.whiteCastleLong = chess.blackCastleShort = chess.blackCastleLong = false;
        chess.board[0][7] = { type: PieceType.KING, color: Color.BLACK };
        chess.board[7][7] = { type: PieceType.KING, color: Color.WHITE };
        chess.board[7][3] = { type: PieceType.ROOK, color: Color.WHITE };
        chess.board[4][3] = { type: PieceType.QUEEN, color: Color.BLACK };
        return { depth, fen: botFen(chess), moves: [...botLegalMoves(chess, {}).keys()],
            movetime: 120 + (index + 1) * 20, expected: "d1d4" };
    });
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-engine.cjs", import.meta.url))],
        { input: JSON.stringify(cases), encoding: "utf8", timeout: 20000 });
    const results = JSON.parse(output.trim().split("\n").at(-1)!) as string[];
    results.forEach((move, index) => assert.equal(move, cases[index].expected,
        `Level ${index + 1}: ${cases[index].fen}`));
});

test("Sjeng restores pockets and special moves when switching board snapshots", () => {
    const whiteDrop = new Chess();
    whiteDrop.whitePocket.set(PieceType.PAWN, 1);
    const blackDrop = new Chess();
    blackDrop.doMove({ from: { loc: "board", row: 6, col: 4 }, to: { loc: "board", row: 4, col: 4 } });
    blackDrop.blackPocket.set(PieceType.BISHOP, 1);
    const sparse = () => {
        const chess = new Chess();
        chess.board = chess.board.map(row => row.map(() => undefined));
        chess.whiteCastleShort = chess.whiteCastleLong = chess.blackCastleShort = chess.blackCastleLong = false;
        chess.board[0][7] = { type: PieceType.KING, color: Color.BLACK };
        chess.board[7][4] = { type: PieceType.KING, color: Color.WHITE };
        return chess;
    };
    const castle = sparse();
    castle.board[7][7] = { type: PieceType.ROOK, color: Color.WHITE };
    castle.whiteCastleShort = true;
    const promotion = sparse();
    promotion.board[1][0] = { type: PieceType.PAWN, color: Color.WHITE };
    const promoted = sparse();
    promoted.board[3][0] = { type: PieceType.PROMOTED_QUEEN, color: Color.WHITE };
    const enPassant = new Chess();
    for (const uci of ["e2e4", "a7a6", "e4e5", "d7d5"])
        enPassant.doMove(botLegalMoves(enPassant, {}).get(uci)!);
    const positions = [
        [whiteDrop, "P@e4"], [blackDrop, "B@c5"], [castle, "e1g1"],
        [promotion, "a7a8n"], [promoted, "a5a6"], [enPassant, "e5d6"],
        [whiteDrop, "P@e4"],
    ] as const;
    const cases = positions.map(([chess, move]) => {
        assert.ok(botLegalMoves(chess, {}).has(move), move);
        return { fen: botFen(chess), depth: 3, moves: [move] };
    });
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-engine.cjs", import.meta.url))],
        { input: JSON.stringify(cases), encoding: "utf8", timeout: 20000 });
    const results = JSON.parse(output.trim()) as string[];
    assert.deepEqual(results, positions.map(([, move]) => move));
});
