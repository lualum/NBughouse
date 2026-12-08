import { sanitizeChatMessage } from "@shared/chat";
import { Color, type Move } from "@shared/chess";
import { Player, sanitizePlayerName, type PlayerStatus } from "@shared/player";
import {
    Room,
    RoomStatus,
    type SerializedGame,
    type SerializedRoom,
    type Team,
} from "@shared/room";
import {
    endGameUI,
    rebuildRoomBoardElements,
    refreshDualBoardLayout,
    showRoomElements,
    startGameUI,
} from "./game-ui";
import {
    updateUIAllChat,
    updateUIPushChat,
    getPlayerPlaqueAppearance,
} from "./chat-ui";
import {
    updateStartButton,
    updateUIPlayerList,
} from "./sidebar-ui";
import { updateRoomSettingsUI } from "./room-settings-ui";
import { showError, showMenuScreen } from "./menu-ui";
import {
    clearLastMoves,
    clearMoveQueue,
    movesEqual,
    refreshMoveQueues,
    rejectQueuedMove,
    rememberLastMove,
} from "./chess-ui";
import {
    areClientClocksEnabled,
    startTimeUpdates,
    stopTimeUpdates,
    rememberLatestWinners,
    resetLowTimeWarnings,
    updateUIAllBoards,
    updateUIAllPlayers,
    updateUIPlayers,
    updateUITime,
} from "./match-ui";
import { gs } from "./session";
import { playSound } from "./sound-ui";
import { updateURL } from "./url";
import { botTimingTracker } from "./bot-timing-state";

export function initGameSocket(): void {
    gs.game.on("joined-room", (raw: SerializedRoom) => {
        const room = Room.deserialize(raw);

        clearLastMoves();
        gs.room = room;
        resetLowTimeWarnings();

        showRoomElements();
        updateUIPlayerList();
        updateUIAllChat();
        updateUIAllBoards();
        updateUIAllPlayers();
        updateUITime();

        if (room.status === RoomStatus.PLAYING) {
            startGameUI();
            startTimeUpdates();
        } else {
            endGameUI();
            stopTimeUpdates();
        }

        if (!gs.game.local) updateURL(room.code);
        else if (globalThis.history.state?.bughouseView !== "game")
            globalThis.history.pushState({ bughouseView: "game" }, "", globalThis.location.pathname);
    });

    gs.game.on("bot-room-updated", (raw: SerializedRoom) => {
        gs.room = Room.deserialize(raw);
        rebuildRoomBoardElements();
        updateRoomSettingsUI();
        updateUIPlayerList();
        updateUIAllPlayers();
        updateUIAllBoards();
        updateUITime();
        refreshDualBoardLayout();
    });

    gs.game.on("room-host-updated", (hostID: string | undefined) => {
        const hostChanged = gs.room.hostID !== hostID;
        gs.room.hostID = hostID;
        if (hostChanged) updateUIAllPlayers();
        updateUIPlayerList();
        updateRoomSettingsUI();
        updateStartButton();
    });

    gs.game.on("banned-from-room", (roomCode: string) => {
        showMenuScreen();
        showError("menu-error", `You were banned from room ${roomCode}`);
    });

    gs.game.on("p-joined-room", (id: string, name: string) => {
        if (id === gs.player.id) return;

        gs.room.addPlayer(new Player(id, sanitizePlayerName(name)));
        updateUIPlayerList();
    });

    gs.game.on("p-left-room", (id: string) => {
        gs.room.removePlayer(id);
        updateUIPlayerList();
    });

    gs.game.on("p-set-name", (id: string, name: string) => {
        const player = gs.room.getPlayer(id);
        if (!player) return;

        const sanitizedName = sanitizePlayerName(name);
        player.name = sanitizedName;
        if (id === gs.player.id) gs.player.name = sanitizedName;
        updateUIPlayerList();
        updateUIAllPlayers();
        updateUIAllChat();
    });

    gs.game.on(
        "p-joined-board",
        (id: string, boardID: number, color: Color) => {
            const player = gs.room.getPlayer(id);

            if (!player) return;

            gs.room.game.matches[boardID].setPlayer(player, color, true);
            updateUIPlayers(boardID);
            updateUIPlayerList();
            updateUIAllChat();
            refreshDualBoardLayout();
        },
    );

    gs.game.on("p-left-board", (boardID: number, color: Color) => {
        gs.room.game.matches[boardID].removePlayer(color);
        refreshMoveQueues();
        updateUIPlayers(boardID);
        updateUIPlayerList();
        updateUIAllChat();
        refreshDualBoardLayout();
    });

    gs.game.on("p-set-status", (id: string, status: PlayerStatus) => {
        const player = gs.room.getPlayer(id);

        if (!player) return;

        player.status = status;
        updateUIPlayerList();
        updateUIAllPlayers();
        updateStartButton();
        refreshDualBoardLayout();
    });

    gs.game.on("room-settings-updated", (raw: SerializedGame) => {
        gs.room.setGame(raw);
        const renderedBoardCount = document.querySelectorAll(
            "#game-area .match-container",
        ).length;
        if (renderedBoardCount !== gs.room.game.matches.length)
            rebuildRoomBoardElements();
        updateUIAllBoards();
        updateUIAllPlayers();
        updateUITime();
        updateUIPlayerList();
        updateUIAllChat();
        updateRoomSettingsUI();
        refreshDualBoardLayout();
    });

    gs.game.on("started-room", (raw: SerializedGame, timeStarted: number) => {
        gs.room.status = RoomStatus.PLAYING;
        gs.room.revision = 0;
        gs.room.setGame(raw);
        for (const match of gs.room.game.matches) match.lastMoveTime = timeStarted;
        clearLastMoves();
        resetLowTimeWarnings();
        playSound("newChallenge");
        startGameUI();
        updateUIPlayerList();
        updateUIAllChat();
        startTimeUpdates();
    });

    gs.game.on("move-board-rejected", rejectQueuedMove);

    gs.game.on(
        "p-moved-board",
        (boardID: number, move: Move, newTime: number) => {
            const currentMatch = gs.room.game.matches[boardID];
            const rules = gs.room.game.getMoveRules();

            if (areClientClocksEnabled()) currentMatch.updateTime(newTime);

            const queuedMove = currentMatch.queued.moves[0];
            if (queuedMove && (rules.turnless || rules.duck ||
                currentMatch.queued.color === currentMatch.chess.turn)) {
                if (movesEqual(queuedMove, move)) currentMatch.queued.moves.shift();
                else if (!rules.turnless && !rules.duck) clearMoveQueue(boardID);
            }

            rememberLastMove(boardID, move);
            gs.room.game.doMove(boardID, move, newTime);
            gs.room.revision++;
            if (gs.room.kind === "bot") botTimingTracker.moved(gs.room,boardID,move,Date.now());

            if (rules.turnless || rules.duck) {
                for (const match of gs.room.game.matches) {
                    const next = match.queued.moves[0];
                    if (next && !match.chess.isLegal(next, false, rules))
                        match.queued.moves.length = 0;
                }
            }

            if (areClientClocksEnabled()) currentMatch.updateTime(Date.now());
            refreshMoveQueues();
            updateUITime();
            updateUIAllBoards();
        },
    );

    gs.game.on(
        "ended-room",
        (team: Team | undefined, reason: string, time: number) => {
            if (areClientClocksEnabled())
                for (const match of gs.room.game.matches)
                    match.updateTime(time);

            playEndRoomSound(team);
            if (team) rememberLatestWinners(team);
            gs.room.endRoom(team);
            clearLastMoves();
            resetLowTimeWarnings();
            endGameUI();
            stopTimeUpdates();
            updateUITime();
            updateUIPlayerList();
            updateUIPushChat({
                id: "server",
                message: team
                    ? `Team ${team} won! ${reason}`
                    : `Game ended. ${reason}`,
            });
        },
    );

    gs.game.on(
        "p-sent-chat",
        (id: string, message: string, isAllChat = false) => {
            const plaque = getPlayerPlaqueAppearance(id);
            const chatMessage = gs.room.chat.push(
                id,
                sanitizeChatMessage(message),
                plaque.color,
                plaque.opacity,
                plaque.badges,
                isAllChat,
            );
            updateUIPushChat(chatMessage);
        },
    );
}

function playEndRoomSound(team: Team | undefined): void {
    if (!team) {
        playSound("draw");
        return;
    }

    const localTeam = getLocalPlayerTeam();
    if (!localTeam) return;

    playSound(localTeam === team ? "victory" : "defeat");
}

function getLocalPlayerTeam(): Team | undefined {
    for (const match of gs.room.game.matches) {
        if (match.whitePlayer?.id === gs.player.id)
            return match.getTeam(Color.WHITE);
        if (match.blackPlayer?.id === gs.player.id)
            return match.getTeam(Color.BLACK);
    }
    return undefined;
}
