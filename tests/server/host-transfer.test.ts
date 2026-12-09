import assert from "node:assert/strict";
import test from "node:test";
import { Color } from "../../shared/src/chess";
import { Player, PlayerStatus } from "../../shared/src/player";
import { Room, RoomStatus, Team } from "../../shared/src/room";
import { setupHandlers } from "../../server/src/handlers";
import { type GameSocket, io, rooms } from "../../server/src/state";

type Event = { name: string; args: unknown[] };

function socketFor(room: Room, player: Player, broadcasts: Event[]) {
    const handlers = new Map<string, (...args: any[]) => void>();
    const received: Event[] = [];
    const socket = {
        id: player.id,
        room: room as Room | undefined,
        player,
        on: (name: string, handler: (...args: any[]) => void) => handlers.set(name, handler),
        emit: (name: string, ...args: unknown[]) => received.push({ name, args }),
        to: () => ({ emit: (name: string, ...args: unknown[]) => broadcasts.push({ name, args }) }),
        join: () => {},
        leave: () => {},
    };
    setupHandlers(socket as unknown as GameSocket);
    return { socket, received, trigger: (name: string, ...args: unknown[]) => handlers.get(name)!(...args) };
}

for (const status of [RoomStatus.LOBBY, RoomStatus.PLAYING]) {
    for (const departure of ["leave-room", "disconnect"]) {
        for (const seated of status === RoomStatus.PLAYING ? [false, true] : [false]) {
            test(`${departure} transfers host and broadcasts it in ${status}, seated=${seated}`, (t) => {
                const broadcasts: Event[] = [];
                t.mock.method(io, "to", () => ({
                    emit: (name: string, ...args: unknown[]) => broadcasts.push({ name, args }),
                }));
                const room = new Room("TEST");
                const host = new Player("host", "Host");
                const disconnected = new Player("offline", "Offline", PlayerStatus.DISCONNECTED);
                const next = new Player("next", "Next", PlayerStatus.SPECTATING);
                room.addPlayer(host);
                room.addPlayer(disconnected);
                room.addPlayer(next);
                room.status = status;
                if (seated) room.game.matches[0].setPlayer(host, Color.WHITE);
                const client = Room.deserialize(room.serialize());
                const connection = socketFor(room, host, broadcasts);

                connection.trigger(departure);

                assert.equal(room.hostID, next.id);
                assert.equal(connection.socket.room, undefined);
                const updates = broadcasts.filter((event) => event.name === "room-host-updated");
                assert.deepEqual(updates, [{ name: "room-host-updated", args: [next.id] }]);
                // Replay the membership and host events in wire order on a remaining client.
                for (const event of broadcasts) {
                    if (event.name === "p-left-room") client.removePlayer(event.args[0] as string);
                    if (event.name === "room-host-updated") client.hostID = event.args[0] as string;
                }
                assert.equal(client.hostID, next.id);
                if (seated) {
                    assert.equal(host.status, PlayerStatus.DISCONNECTED);
                    assert.equal(room.game.matches[0].whitePlayer, host);
                }
                assert.ok(broadcasts.some((event) => event.name === "p-sent-chat" && event.args[1] === "Next is now the host."));
            });
        }
    }
}

test("a returning seated host does not take host back from the successor", (t) => {
    t.mock.method(io, "to", () => ({ emit: () => {} }));
    const room = new Room("TEST");
    t.after(() => rooms.delete(room.code));
    rooms.set(room.code, room);
    const host = new Player("host", "Host");
    const next = new Player("next", "Next");
    room.addPlayer(host);
    room.addPlayer(next);
    room.status = RoomStatus.PLAYING;
    room.game.matches[0].setPlayer(host, Color.WHITE);
    const connection = socketFor(room, host, []);
    connection.trigger("disconnect");
    connection.trigger("join-room", room.code);
    assert.equal(room.hostID, next.id);
    assert.equal(host.status, PlayerStatus.CONNECTED);
    assert.equal((connection.received.find((event) => event.name === "joined-room")!.args[0] as { hostID: string }).hostID, next.id);
});

test("the first returning player becomes host after everyone disconnects", (t) => {
    const broadcasts: Event[] = [];
    t.mock.method(io, "to", () => ({
        emit: (name: string, ...args: unknown[]) => broadcasts.push({ name, args }),
    }));
    const room = new Room("TEST");
    t.after(() => rooms.delete(room.code));
    rooms.set(room.code, room);
    const host = new Player("host", "Host");
    room.addPlayer(host);
    room.status = RoomStatus.PLAYING;
    room.game.matches[0].setPlayer(host, Color.WHITE);
    const connection = socketFor(room, host, broadcasts);
    connection.trigger("disconnect");
    assert.equal(room.hostID, undefined);
    broadcasts.length = 0;
    connection.trigger("join-room", room.code);
    assert.equal(room.hostID, host.id);
    assert.ok(broadcasts.some((event) => event.name === "room-host-updated" && event.args[0] === host.id));
});

test("manual seat assignments survive game starts and can be cleared by the host", (t) => {
    const broadcasts: Event[] = [];
    t.mock.method(io, "to", () => ({
        emit: (name: string, ...args: unknown[]) => broadcasts.push({ name, args }),
    }));
    t.mock.method(Math, "random", () => 0);
    const room = new Room("TEST");
    const host = new Player("host");
    const friend = new Player("friend");
    const other = new Player("other");
    for (const player of [host, friend, other, new Player("fourth")])
        room.addPlayer(player);
    room.updateConfig({ matchNum: 2 });
    const [first, second] = room.game.matches;
    const hostConnection = socketFor(room, host, broadcasts);
    const otherConnection = socketFor(room, other, broadcasts);

    // A player can be assigned across teams from an automatic seat.
    first.setPlayer(friend, Color.BLACK);
    hostConnection.trigger("assign-player-board", friend.id, 1, Color.BLACK);
    assert.equal(first.blackPlayer, undefined);
    assert.equal(second.blackPlayer, friend);
    assert.equal(second.isPlayerAssigned(Color.BLACK), true);
    assert.equal(Room.deserialize(room.serialize()).game.matches[1].isPlayerAssigned(Color.BLACK), true);

    otherConnection.trigger("leave-board", 1, Color.BLACK, friend.id);
    assert.equal(second.blackPlayer, friend);
    hostConnection.trigger("start-room");
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(second.blackPlayer, friend);
    assert.equal(new Set(room.game.matches.flatMap(match =>
        [match.whitePlayer?.id, match.blackPlayer?.id],
    )).size, 4);
    assert.equal(first.isPlayerAssigned(Color.WHITE), false);
    assert.equal(first.isPlayerAssigned(Color.BLACK), false);

    room.endRoom();
    hostConnection.trigger("start-room");
    assert.equal(second.blackPlayer, friend);
    room.endRoom();
    hostConnection.trigger("leave-board", 1, Color.BLACK, friend.id);
    assert.equal(second.blackPlayer, undefined);
    assert.equal(second.isPlayerAssigned(Color.BLACK), false);
    assert.deepEqual(broadcasts.at(-1), { name: "p-left-board", args: [1, Color.BLACK] });
    hostConnection.trigger("start-room");
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(second.isPlayerAssigned(Color.BLACK), false);
});

test("manual mode fills the opposing team when only one side has assigned seats", () => {
    const room = new Room("TEST");
    const host = new Player("host");
    const friend = new Player("friend");
    room.addPlayer(host);
    room.addPlayer(friend);
    room.updateConfig({ matchNum: 3, playerAssignment: "manual" });
    room.game.matches[0].setPlayer(host, Color.WHITE, true);
    room.game.matches[1].setPlayer(friend, Color.BLACK);

    assert.equal(room.tryStartRoom(), true);
    assert.deepEqual(room.game.matches.map(match => [match.whitePlayer?.id, match.blackPlayer?.id]), [
        [host.id, friend.id],
        [friend.id, host.id],
        [host.id, friend.id],
    ]);
});

test("finished positions and unlocked tags stay visible until a valid rematch starts", (t) => {
    const broadcasts: Event[] = [];
    t.mock.method(io, "to", () => ({
        emit: (name: string, ...args: unknown[]) => broadcasts.push({ name, args }),
    }));
    const room = new Room("TEST");
    const host = new Player("host");
    const friend = new Player("friend");
    for (const player of [host, friend]) room.addPlayer(player);
    room.updateConfig({ matchNum: 2, playerAssignment: "manual" });
    const [first] = room.game.matches;
    first.setPlayer(host, Color.WHITE);
    first.setPlayer(friend, Color.BLACK);
    const hostConnection = socketFor(room, host, broadcasts);
    const move = { from: { loc: "board" as const, row: 6, col: 4 }, to: { loc: "board" as const, row: 4, col: 4 } };

    assert.equal(room.tryStartRoom(1_000), true);
    room.game.updateTime(1_100);
    room.game.doMove(0, move, 1_100);
    const finishedPosition = first.chess.serialize();
    room.endRoom(Team.RED, 1_200);
    assert.deepEqual(first.chess.serialize(), finishedPosition);
    assert.equal(first.blackTime, 179_900);
    assert.equal(first.lastMoveTime, undefined);

    hostConnection.trigger("assign-player-board", host.id, 0, Color.BLACK);
    assert.equal(first.whitePlayer, host);
    assert.equal(first.blackPlayer, host);
    assert.equal(first.isPlayerAssigned(Color.BLACK), true);
    assert.equal(broadcasts.some(event => event.name === "p-left-board"), false);

    const replica = Room.deserialize(room.serialize());
    assert.equal(replica.hasFinishedGame, true);
    assert.deepEqual(replica.game.matches[0].chess.serialize(), finishedPosition);
    assert.equal(replica.game.matches[0].whitePlayer?.id, host.id);

    hostConnection.trigger("assign-player-board", host.id, 0, Color.WHITE);
    assert.equal(first.isPlayerAssigned(Color.WHITE), false);
    friend.status = PlayerStatus.SPECTATING;
    assert.equal(room.tryStartRoom(2_000), false);
    assert.equal(first.whitePlayer, host);
    assert.deepEqual(first.chess.serialize(), finishedPosition);

    friend.status = PlayerStatus.CONNECTED;
    assert.equal(room.tryStartRoom(3_000), true);
    assert.equal(first.blackPlayer, host);
    assert.equal(first.isPlayerAssigned(Color.BLACK), true);
    assert.equal(room.hasFinishedGame, false);
    assert.notDeepEqual(first.chess.serialize(), finishedPosition);
    for (const match of room.game.matches) {
        assert.equal(match.getPlayerTeam(Team.BLUE), host);
        assert.equal(match.getPlayerTeam(Team.RED), friend);
    }
});
