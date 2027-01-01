import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Chess } from "../../shared/src/chess";
import { botFen, botLegalMoves } from "../../shared/src/bot-position";

test("browser worker resolves Fairy-Stockfish beneath a deployment base path", () => {
    const chess = new Chess();
    const moves = [...botLegalMoves(chess, {}).keys()];
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-engine-worker.cjs", import.meta.url))],
        { input: JSON.stringify({ fen: botFen(chess), depth: 3, moves, milliseconds: 100 }),
            encoding: "utf8", timeout: 15000 });
    const result = JSON.parse(output.trim()) as { line: string; requests: string[]; mainScriptUrl: string };
    assert.ok(moves.includes(result.line.split(" ")[1]));
    assert.deepEqual(result.requests, ["https://example.test/project/assets/engine/fairy-stockfish/stockfish.wasm"]);
    assert.equal(result.mainScriptUrl, "https://example.test/project/assets/engine/fairy-stockfish/stockfish.js");
});

test("browser worker uses the single-thread fallback without cross-origin isolation", () => {
    const chess = new Chess();
    const moves = [...botLegalMoves(chess, {}).keys()];
    const output = execFileSync(process.execPath,
        [fileURLToPath(new URL("fixtures/check-engine-worker.cjs", import.meta.url))],
        { input: JSON.stringify({ fen: botFen(chess), depth: 3, moves, milliseconds: 100,
            crossOriginIsolated: false }), encoding: "utf8", timeout: 15000 });
    const result = JSON.parse(output.trim()) as { line: string; requests: string[] };
    assert.ok(moves.includes(result.line.split(" ")[1]));
    assert.deepEqual(result.requests, ["https://example.test/project/assets/engine/sjeng/sjeng.wasm"]);
});

test("runtime engine assets include the worker, WASM, model, and licenses", () => {
    for (const asset of [
        "public/assets/engine/fairy-stockfish/stockfish.js",
        "public/assets/engine/fairy-stockfish/stockfish.worker.js",
        "public/assets/engine/fairy-stockfish/stockfish.wasm",
        "public/assets/engine/fairy-stockfish/AUTHORS",
        "public/assets/engine/fairy-stockfish/COPYING.txt",
        "public/assets/engine/timing-model.json",
    ]) assert.ok(existsSync(asset), `${asset} is present`);
});
