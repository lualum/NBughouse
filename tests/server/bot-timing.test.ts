import assert from "node:assert/strict";
import test from "node:test";
import { configureBotRoom, submitBotRoomMove, updateBotRoomSettings, validBotOptions } from "../../shared/src/bots";
import { Chess, Color, PieceType } from "../../shared/src/chess";
import { Player } from "../../shared/src/player";
import { Room, RoomStatus } from "../../shared/src/room";
import { BotScheduler } from "../../public/src/bot-scheduler";

function room() {
    const room = new Room("BOTS", "host");
    configureBotRoom(room, { boards: 3, level: 5, speed: 5 }, new Player("host"));
    room.tryStartRoom(1000);
    // Give each seat its own player so changing one bot never changes another seat.
    for (const [board, match] of room.game.matches.entries()) {
        for (const color of [Color.WHITE, Color.BLACK]) {
            const player = new Player(`timing:${board}:${color}`);
            player.isBot = board !== 0 || color !== Color.WHITE;
            match.setPlayer(player, color);
        }
    }
    return room;
}
function empty() {
    const chess = new Chess();
    chess.board = chess.board.map(row => row.map(() => undefined));
    chess.whiteCastleShort = chess.whiteCastleLong = chess.blackCastleShort = chess.blackCastleLong = false;
    return chess;
}
function scheduler() {
    const scheduler = new BotScheduler(() => .5);
    // Controlled model output for scheduling/authority tests, independent of fitted weights.
    scheduler.setTimingModel({ sample: (_features, _speed, _random, elapsed, deadline) => ({
        mode: "thinking", seconds: Math.max(0, Math.min(3 - elapsed, (deadline - elapsed) / 2)),
    }) });
    return scheduler;
}

test("speed is independent, validated, serialized, and backward compatible", () => {
    const r = room();
    r.status = RoomStatus.LOBBY;
    assert.equal(updateBotRoomSettings(r, {}, 5, 9), true);
    assert.equal(r.botLevel, 5);
    assert.equal(Room.deserialize(r.serialize()).botSpeed, 9);
    const old = r.serialize(); delete old.botSpeed;
    assert.equal(Room.deserialize(old).botSpeed, 5);
    for (const speed of [0, 10, 1.5, NaN, "5", null])
        assert.equal(validBotOptions({ boards: 2, level: 5, speed }), false);
    assert.equal(updateBotRoomSettings(r, { timeBase: 60 }, 5, 10), false);
    assert.equal(r.game.config.timeBase, 180);
});

test("every level plays a visible mate in one at the model's sampled time", () => {
    for (let level = 1; level <= 9; level++) {
        const r = room(); r.botLevel = level;
        const chess = empty();
        chess.board[2][5] = { type: PieceType.KING, color: Color.WHITE };
        chess.board[0][7] = { type: PieceType.KING, color: Color.BLACK };
        chess.board[2][6] = { type: PieceType.QUEEN, color: Color.WHITE };
        r.game.matches[0].chess = chess;
        r.game.matches[0].whitePlayer!.isBot = true;
        for (const m of r.game.matches.slice(1)) m.whitePlayer!.isBot = false;
        const s = scheduler();
        assert.deepEqual(s.next(r, 1000), { kind: "wait", until: 4000 });
        const action = s.next(r, 4000);
        assert.equal(action.kind, "move"); if (action.kind !== "move") return;
        const after = chess.clone(); after.doMove(action.move);
        assert.ok(after.isCheckmate());
    }
});

test("independent turns keep model timing through other board moves and pocket changes", () => {
    const r = room(), s = scheduler();
    const first = s.next(r, 1000);
    assert.equal(first.kind, "search"); if (first.kind !== "search") return;
    s.accept(r, first, "e2e4");
    const second = s.next(r, 1100);
    assert.equal(second.kind, "search"); if (second.kind !== "search") return;
    s.accept(r, second, "e2e4");
    assert.deepEqual(s.next(r, 1200), { kind: "wait", until: 4000 });
    r.revision++;
    r.game.matches[first.board].chess.whitePocket.set(PieceType.KNIGHT, 1);
    const refresh = s.next(r, 2000);
    assert.equal(refresh.kind, "search"); if (refresh.kind !== "search") return;
    assert.equal(refresh.board, first.board);
    s.accept(r, refresh, "e2e4");
    assert.equal(s.next(r, 4000).kind, "move");
    s.moved(first.board);
    s.accept(r, first, "e2e4"); // A stale search cannot resurrect a completed turn.
    assert.equal(s.next(r, 4000).kind, "move");
    s.clear();
    s.accept(r, refresh, "e2e4");
    assert.equal(s.next(r, 4000).kind, "search");
});

test("middle-board bot captures select one recipient and pass move validation", () => {
    const r = room(), chess = empty();
    chess.board[7][4] = { type: PieceType.KING, color: Color.WHITE };
    chess.board[0][4] = { type: PieceType.KING, color: Color.BLACK };
    chess.board[4][0] = { type: PieceType.ROOK, color: Color.WHITE };
    chess.board[4][3] = { type: PieceType.KNIGHT, color: Color.BLACK };
    r.game.matches[1].chess = chess;
    r.game.matches[2].whitePlayer!.isBot = false;
    const s = scheduler(), search = s.next(r, 1000);
    assert.equal(search.kind, "search"); if (search.kind !== "search") return;
    assert.equal(search.board, 1);
    s.accept(r, search, "a4d4");
    const action = s.next(r, 4000);
    assert.equal(action.kind, "move"); if (action.kind !== "move") return;
    assert.equal(action.move.captureRecipient, 0);
    assert.ok(submitBotRoomMove(r, "host", action.board, Color.WHITE, action.move, 4000, r.revision)?.moved);
    assert.equal(r.game.matches[0].chess.blackPocket.get(PieceType.KNIGHT), 1);
    assert.equal(r.game.matches[2].chess.whitePocket.get(PieceType.KNIGHT) ?? 0, 0);
});

test("corrected clocks resample the model rather than clamp; game end cancels plans", () => {
    const r = room(), s = scheduler();
    for (let n = 0; n < 2; n++) {
        const a = s.next(r, 1000);
        if (a.kind === "search") s.accept(r, a, "e2e4");
    }
    for (const m of r.game.matches) { m.whiteTime = 100; m.lastMoveTime = 2000; }
    assert.deepEqual(s.next(r, 2000), { kind: "wait", until: 2050 });
    assert.equal(s.next(r, 2050).kind, "move");
    r.endRoom();
    assert.deepEqual(s.next(r, 2050), { kind: "wait", until: Infinity });
});

test("a missing model or failed prediction cannot fall back to a heuristic delay", () => {
    const r = room(), s = new BotScheduler();
    assert.throws(() => s.next(r, 1000), /timing model is not loaded/);
    s.setTimingModel({ sample: () => undefined });
    assert.throws(() => s.next(r, 1000), /could not sample/);
    s.setTimingModel({ sample: () => ({ mode: "thinking", seconds: NaN }) });
    assert.throws(() => s.next(r, 1000), /could not sample/);
    s.setTimingModel({ sample: () => ({ mode: "thinking", seconds: 180 }) });
    assert.throws(() => s.next(r, 1000), /could not sample/);
});
