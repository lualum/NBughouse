import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Color, PieceType } from "../../shared/src/chess";
import { Player } from "../../shared/src/player";
import { Room, RoomStatus, Team } from "../../shared/src/room";
import { setupHandlers } from "../../server/src/handlers";
import { type GameSocket, io } from "../../server/src/state";

type Event = { name: string; args: unknown[] };

function setupSimulRoom(opponentCount = 2) {
    const exhibitor = new Player("host", "Host");
    const opponents = Array.from(
        { length: opponentCount },
        (_, index) => new Player(
            ["first", "second", "third"][index] ?? `opponent-${index}`,
            ["First", "Second", "Third"][index] ?? `Opponent ${index + 1}`,
        ),
    );
    const room = new Room("SIMU", exhibitor.id);
    for (const player of [exhibitor, ...opponents]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: exhibitor.id,
    });
    assert.equal(room.tryStartRoom(1000), true);
    return {
        room,
        exhibitor,
        first: opponents[0],
        second: opponents[1],
        third: opponents[2],
    };
}

function setupSocket(room: Room, player: Player, broadcasts: Event[]) {
    const handlers = new Map<string, (...args: any[]) => void>();
    const received: Event[] = [];
    const socket = {
        id: player.id,
        room,
        player,
        on: (name: string, handler: (...args: any[]) => void) =>
            handlers.set(name, handler),
        emit: (name: string, ...args: unknown[]) =>
            received.push({ name, args }),
        to: () => ({
            emit: (name: string, ...args: unknown[]) =>
                broadcasts.push({ name, args }),
        }),
        join: () => {},
        leave: () => {},
    };
    setupHandlers(socket as unknown as GameSocket);
    return {
        received,
        trigger: (name: string, ...args: unknown[]) => {
            const handler = handlers.get(name);
            assert.ok(handler, `Missing handler for ${name}`);
            handler(...args);
        },
    };
}

function captureRoomBroadcasts(
    t: TestContext,
    broadcasts: Event[],
): void {
    t.mock.method(io, "to", () => ({
        emit: (name: string, ...args: unknown[]) =>
            broadcasts.push({ name, args }),
    }));
}

test("simul resignation ends only the selected board", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, exhibitor, first } = setupSimulRoom();
    const socket = setupSocket(room, exhibitor, broadcasts);

    socket.trigger("resign-room");
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(room.game.matches[0].result, undefined);
    assert.equal(room.game.matches[1].result, undefined);

    socket.trigger("resign-simul-board", 0);

    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(room.game.matches[0].result, Team.BLUE);
    assert.equal(room.game.matches[1].result, undefined);
    assert.equal(exhibitor.total, 1);
    assert.equal(exhibitor.wins, 0);
    assert.equal(first.total, 1);
    assert.equal(first.wins, 1);
    assert.equal(broadcasts.some(({ name }) => name === "ended-room"), false);
});

test("draw offers are board-scoped and require the other player to accept", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, exhibitor, first } = setupSimulRoom();
    const exhibitorSocket = setupSocket(room, exhibitor, broadcasts);
    const firstSocket = setupSocket(room, first, broadcasts);

    exhibitorSocket.trigger("offer-simul-draw", 0);
    assert.equal(room.game.matches[0].drawOfferBy, exhibitor.id);
    assert.equal(room.game.matches[1].drawOfferBy, undefined);

    exhibitorSocket.trigger("accept-simul-draw", 0);
    assert.equal(room.game.matches[0].result, undefined);

    firstSocket.trigger("accept-simul-draw", 0);
    assert.equal(room.game.matches[0].result, "draw");
    assert.equal(room.game.matches[0].drawOfferBy, undefined);
    assert.equal(room.game.matches[1].result, undefined);
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(broadcasts.some(({ name }) => name === "ended-room"), false);
});

test("a single simul board loss does not end the round", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, exhibitor } = setupSimulRoom(3);
    const exhibitorSocket = setupSocket(room, exhibitor, broadcasts);

    exhibitorSocket.trigger("resign-simul-board", 0);

    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(room.hasFinishedGame, false);
    assert.equal(room.game.matches[0].result, Team.BLUE);
    assert.equal(room.game.matches[1].result, undefined);
    assert.equal(room.game.matches[2].result, undefined);
    assert.equal(room.getSimulRoundScore().completed, 1);
    assert.equal(broadcasts.some(({ name }) => name === "ended-room"), false);
});

test("a simul majority result does not end the round while boards remain", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, first, second, third } = setupSimulRoom(3);
    const firstSocket = setupSocket(room, first, broadcasts);
    const secondSocket = setupSocket(room, second, broadcasts);
    const thirdSocket = setupSocket(room, third, broadcasts);

    firstSocket.trigger("resign-simul-board", 0);
    secondSocket.trigger("resign-simul-board", 1);

    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(room.game.matches[0].result, Team.RED);
    assert.equal(room.game.matches[1].result, Team.RED);
    assert.equal(room.game.matches[2].result, undefined);
    assert.deepEqual(room.getSimulRoundScore(), {
        exhibitor: 2,
        takers: 0,
        completed: 2,
        total: 3,
    });
    assert.equal(broadcasts.some(({ name }) => name === "ended-room"), false);

    thirdSocket.trigger("resign-simul-board", 2);
    assert.equal(room.status, RoomStatus.LOBBY);
    assert.equal(room.getSimulRoundScore().completed, 3);
    assert.equal(
        broadcasts.filter(({ name }) => name === "ended-room").length,
        1,
    );
});

test("simul checkmate uses normal chess rules and finishes only that board", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, exhibitor } = setupSimulRoom(2);
    const socket = setupSocket(room, exhibitor, broadcasts);
    const match = room.game.matches[0];
    const color = match.getPlayer(Color.WHITE)?.id === exhibitor.id
        ? Color.WHITE
        : Color.BLACK;
    const enemy = color === Color.WHITE ? Color.BLACK : Color.WHITE;
    const chess = match.chess;
    chess.board = Array.from({ length: 8 }, () => Array(8).fill(undefined));
    chess.turn = color;
    const homeRow = color === Color.WHITE ? 7 : 0;
    const enemyHomeRow = enemy === Color.WHITE ? 7 : 0;
    const pawnRow = enemyHomeRow === 0 ? 1 : 6;
    chess.board[enemyHomeRow][7] = { type: PieceType.KING, color: enemy };
    chess.board[pawnRow][5] = { type: PieceType.PAWN, color: enemy };
    chess.board[pawnRow][6] = { type: PieceType.PAWN, color: enemy };
    chess.board[pawnRow][7] = { type: PieceType.PAWN, color: enemy };
    chess.board[homeRow][0] = { type: PieceType.KING, color };
    const rookFrom = homeRow === 7 ? 6 : 1;
    chess.board[rookFrom][0] = { type: PieceType.ROOK, color };
    chess.whiteCastleShort = chess.whiteCastleLong = false;
    chess.blackCastleShort = chess.blackCastleLong = false;

    socket.trigger("move-board", 0, color, {
        from: { loc: "board", row: rookFrom, col: 0 },
        to: { loc: "board", row: enemyHomeRow, col: 0 },
    });

    assert.equal(match.result, Team.RED);
    assert.match(match.resultReason ?? "", /Checkmate/);
    assert.equal(room.game.matches[1].result, undefined);
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(broadcasts.some(({ name }) => name === "ended-room"), false);
});

test("the final simul result logs the round score after every board is complete", (t) => {
    const broadcasts: Event[] = [];
    captureRoomBroadcasts(t, broadcasts);
    const { room, exhibitor, first } = setupSimulRoom();
    const exhibitorSocket = setupSocket(room, exhibitor, broadcasts);
    const firstSocket = setupSocket(room, first, broadcasts);

    exhibitorSocket.trigger("offer-simul-draw", 0);
    firstSocket.trigger("accept-simul-draw", 0);
    assert.equal(room.status, RoomStatus.PLAYING);

    exhibitorSocket.trigger("resign-simul-board", 1);

    assert.equal(room.status, RoomStatus.LOBBY);
    assert.equal(room.hasFinishedGame, true);
    assert.equal(room.game.matches[0].result, "draw");
    assert.equal(room.game.matches[1].result, Team.BLUE);
    assert.match(
        room.chat.messages.at(-1)?.message ?? "",
        /Simul round complete\. Host 0.5–1.5 Takers\./,
    );
    assert.equal(
        broadcasts.filter(({ name }) => name === "ended-room").length,
        1,
    );
});
