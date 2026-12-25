import assert from "node:assert/strict";
import test from "node:test";
import { Color } from "../../shared/src/chess";
import { Player, PlayerStatus } from "../../shared/src/player";
import { Room, RoomStatus, Team } from "../../shared/src/room";

test("simul rooms use one board per active opponent and assign the exhibitor to each", () => {
    const host = new Player("host", "Host");
    const opponents = [
        new Player("one", "One"),
        new Player("two", "Two"),
        new Player("three", "Three"),
    ];
    const room = new Room("SIML", host.id);
    for (const player of [host, ...opponents]) room.addPlayer(player);

    room.updateConfig({
        matchNum: 4,
        initialBoard: "taijitu+accolade+half-piece+koedem",
    });
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: opponents[0].id,
    });

    assert.equal(room.game.config.matchNum, opponents.length);
    assert.equal(room.game.config.regularMatchNum, 4);
    assert.equal(room.game.config.initialBoard, "taijitu");
    assert.equal(room.game.config.pocketShare, "disabled");
    assert.equal(room.game.getMoveRules().turnless, true);
    assert.equal(room.game.getMoveRules().accolade, false);

    assert.equal(room.tryStartRoom(1000), true);
    const assignedOpponents = new Set<string>();
    for (const match of room.game.matches) {
        assert.equal(match.getPlayerTeam(Team.RED)?.id, opponents[0].id);
        const opponent = match.getPlayerTeam(Team.BLUE);
        assert.ok(opponent);
        assignedOpponents.add(opponent.id);
        assert.equal(match.isPlayerAssigned(Color.WHITE), true);
        assert.equal(match.isPlayerAssigned(Color.BLACK), true);
    }
    assert.deepEqual(
        assignedOpponents,
        new Set([host.id, opponents[1].id, opponents[2].id]),
    );

    const restored = Room.deserialize(room.serialize());
    assert.equal(restored.game.config.simultaneousExhibition, true);
    assert.equal(restored.game.config.exhibitorID, opponents[0].id);
});

test("simul starting colors alternate across boards and randomize each round", (t) => {
    let roll = 0.25;
    t.mock.method(Math, "random", () => roll);
    const host = new Player("host", "Host");
    const opponents = [
        new Player("one", "One"),
        new Player("two", "Two"),
        new Player("three", "Three"),
    ];
    const room = new Room("RAND", host.id);
    for (const player of [host, ...opponents]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: host.id,
    });

    const expectAlternatingColors = (exhibitorColors: Color[]) => {
        assert.equal(room.status, RoomStatus.PLAYING);
        const colors = room.game.matches.map((match, index) => {
            if (index > 0)
                assert.notEqual(
                    match.flipped,
                    room.game.matches[index - 1].flipped,
                );
            return match.getTeam(Color.WHITE) === Team.RED
                ? Color.WHITE
                : Color.BLACK;
        });
        assert.deepEqual(colors, exhibitorColors);
    };

    assert.equal(room.tryStartRoom(1000), true);
    expectAlternatingColors([Color.BLACK, Color.WHITE, Color.BLACK]);

    room.endRoom(undefined, 2000);
    roll = 0.75;
    assert.equal(room.tryStartRoom(3000), true);
    expectAlternatingColors([Color.WHITE, Color.BLACK, Color.WHITE]);

    room.endRoom(undefined, 4000);
    assert.equal(room.tryStartRoom(5000), true);
    expectAlternatingColors([Color.WHITE, Color.BLACK, Color.WHITE]);
});

test("simul board count follows connected non-spectating opponents and restores regular count", () => {
    const host = new Player("host", "Host");
    const first = new Player("first", "First");
    const second = new Player("second", "Second");
    const room = new Room("SIML", host.id);
    for (const player of [host, first, second]) room.addPlayer(player);
    room.updateConfig({ matchNum: 5 });
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: host.id,
    });

    assert.equal(room.game.config.matchNum, 2);
    const third = new Player("third", "Third");
    room.addPlayer(third);
    assert.equal(room.game.config.matchNum, 3);

    second.status = PlayerStatus.SPECTATING;
    room.syncSimulMatchCount();
    assert.equal(room.game.config.matchNum, 2);

    room.updateConfig({ simultaneousExhibition: false });
    assert.equal(room.game.config.matchNum, 5);
    assert.equal(room.game.config.exhibitorID, undefined);
});

test("simul clocks use separate role times and share only enabled role clocks", () => {
    const host = new Player("host", "Host");
    const opponents = [new Player("one", "One"), new Player("two", "Two")];
    const room = new Room("SIMT", host.id);
    for (const player of [host, ...opponents]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: host.id,
        exhibitorTimeBase: 120,
        participantTimeBase: 75,
        exhibitorTimeShared: true,
        participantTimeShared: false,
    });

    assert.equal(room.tryStartRoom(1000), true);
    for (const match of room.game.matches) {
        assert.equal(match.getPlayerTeam(Team.RED)?.id, host.id);
        const redColor = match.getTeam(Color.WHITE) === Team.RED
            ? Color.WHITE
            : Color.BLACK;
        const blueColor = redColor === Color.WHITE ? Color.BLACK : Color.WHITE;
        assert.equal(redColor === Color.WHITE ? match.whiteTime : match.blackTime, 60_000);
        assert.equal(blueColor === Color.WHITE ? match.whiteTime : match.blackTime, 75_000);
    }

    const restored = Room.deserialize(room.serialize());
    assert.equal(restored.game.config.exhibitorTimeBase, 120);
    assert.equal(restored.game.config.participantTimeBase, 75);
    assert.equal(restored.game.config.exhibitorTimeShared, true);
    assert.equal(restored.game.config.participantTimeShared, false);

    const [first, second] = room.game.matches;
    const firstRedColor = first.getTeam(Color.WHITE) === Team.RED
        ? Color.WHITE
        : Color.BLACK;
    const secondRedColor = second.getTeam(Color.WHITE) === Team.RED
        ? Color.WHITE
        : Color.BLACK;
    if (firstRedColor === Color.WHITE) first.whiteTime = -1;
    else first.blackTime = -1;
    if (secondRedColor === Color.WHITE) second.whiteTime = 100_000;
    else second.blackTime = 100_000;
    assert.equal(room.game.checkTimeout(), undefined);

    if (secondRedColor === Color.WHITE) second.whiteTime = -100_000;
    else second.blackTime = -100_000;
    assert.equal(room.game.checkTimeout()?.team, Team.RED);
});

test("simul timeout identifies only the board whose clock expired", () => {
    const host = new Player("host", "Host");
    const opponents = [
        new Player("one", "One"),
        new Player("two", "Two"),
        new Player("three", "Three"),
    ];
    const room = new Room("TIME", host.id);
    for (const player of [host, ...opponents]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: host.id,
    });
    assert.equal(room.tryStartRoom(1000), true);

    const matches = room.game.matches;
    for (const [index, match] of matches.entries()) {
        const redColor = match.getTeam(Color.WHITE) === Team.RED
            ? Color.WHITE
            : Color.BLACK;
        if (redColor === Color.WHITE) match.whiteTime = index === 2 ? -1 : 60_000;
        else match.blackTime = index === 2 ? -1 : 60_000;
    }

    const timeout = room.game.checkTimeout();
    assert.equal(timeout?.team, Team.RED);
    assert.equal(timeout?.player.id, host.id);
    assert.equal(timeout?.boardID, 2);
    assert.equal(room.finishSimulMatch(timeout!.boardID, Team.BLUE, 2000), false);
    assert.equal(matches[2].result, Team.BLUE);
    assert.equal(matches[0].result, undefined);
    assert.equal(matches[1].result, undefined);
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(room.game.checkTimeout(), undefined);
});

test("simul board clocks wait until both players have moved", () => {
    const host = new Player("host", "Host");
    const opponents = [new Player("one", "One"), new Player("two", "Two")];
    const room = new Room("WAIT", host.id);
    for (const player of [host, ...opponents]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: host.id,
        exhibitorTimeBase: 120,
        participantTimeBase: 75,
    });
    assert.equal(room.tryStartRoom(1000), true);

    const [first, second] = room.game.matches;
    const firstWhiteTime = first.whiteTime;
    const firstBlackTime = first.blackTime;
    const secondWhiteTime = second.whiteTime;
    const secondBlackTime = second.blackTime;

    room.game.updateTime(6000);
    assert.equal(first.whiteTime, firstWhiteTime);
    assert.equal(first.blackTime, firstBlackTime);

    const whiteMove = {
        from: { loc: "board" as const, row: 6, col: 4 },
        to: { loc: "board" as const, row: 4, col: 4 },
    };
    const blackMove = {
        from: { loc: "board" as const, row: 1, col: 4 },
        to: { loc: "board" as const, row: 3, col: 4 },
    };
    room.game.doMove(0, whiteMove, 7000);
    room.game.updateTime(12000);
    assert.equal(first.whiteTime, firstWhiteTime);
    assert.equal(first.blackTime, firstBlackTime);

    const restored = Room.deserialize(room.serialize());
    restored.game.updateTime(12500);
    assert.equal(restored.game.matches[0].whiteTime, firstWhiteTime);
    assert.equal(restored.game.matches[0].blackTime, firstBlackTime);

    room.game.doMove(0, blackMove, 13000);
    room.game.updateTime(14500);
    assert.equal(first.whiteTime, firstWhiteTime - 1500);
    assert.equal(first.blackTime, firstBlackTime);
    assert.equal(second.whiteTime, secondWhiteTime);
    assert.equal(second.blackTime, secondBlackTime);
});

test("simul results are scored per board without ending the entire round", () => {
    const exhibitor = new Player("host", "Host");
    const first = new Player("one", "One");
    const second = new Player("two", "Two");
    const room = new Room("SCORE", exhibitor.id);
    for (const player of [exhibitor, first, second]) room.addPlayer(player);
    room.updateConfig({
        simultaneousExhibition: true,
        exhibitorID: exhibitor.id,
    });
    assert.equal(room.tryStartRoom(1000), true);

    assert.equal(room.finishSimulMatch(0, Team.BLUE, 2000), false);
    assert.equal(room.status, RoomStatus.PLAYING);
    assert.equal(exhibitor.wins, 0);
    assert.equal(exhibitor.total, 1);
    assert.equal(first.wins, 1);
    assert.equal(first.total, 1);
    assert.equal(second.total, 0);
    assert.deepEqual(room.getSimulRoundScore(), {
        exhibitor: 0,
        takers: 1,
        completed: 1,
        total: 2,
    });

    room.game.matches[1].drawOfferBy = second.id;
    assert.equal(room.finishSimulMatch(1, undefined, 3000), true);
    assert.equal(room.game.matches[1].drawOfferBy, undefined);
    assert.deepEqual(room.getSimulRoundScore(), {
        exhibitor: 0.5,
        takers: 1.5,
        completed: 2,
        total: 2,
    });

    const restored = Room.deserialize(room.serialize());
    assert.equal(restored.game.matches[0].result, Team.BLUE);
    assert.equal(restored.game.matches[1].result, "draw");
    assert.equal(restored.getSimulRoundScore().completed, 2);

    room.endRoom(undefined, 4000);
    assert.equal(room.tryStartRoom(5000), true);
    assert.equal(room.getSimulRoundScore().completed, 0);
    assert.ok(room.game.matches.every((match) => match.result === undefined));
});
