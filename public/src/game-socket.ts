import { sanitizeChatMessage } from "@shared/chat";
import type { Color, Move } from "@shared/chess";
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
    showRoomElements,
    startGameUI,
    updateBoardLayout,
    updateBoardPin,
} from "./game-ui";
import {
    updateUIAllChat,
    updateUIPushChat,
    getPlayerPlaqueAppearance,
} from "./chat-ui";
import { updateStartButton, updateUIPlayerList } from "./sidebar-ui";
import { updateRoomSettingsUI } from "./room-settings-ui";
import { showError, showMenuScreen } from "./menu-ui";
import {
    clearBoardInteractions,
    clearLastMoves,
    clearMoveQueue,
    hasQueuedPremove,
    movesEqual,
    playAcceptedPremoveSound,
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
import {
    getTurnBoardIDs,
    isBoardFocused,
    scrollToNextOwnedBoardIfFollowing,
} from "./board-navigation";

function roomBoardElementsNeedRebuild(): boolean {
    const matches = Array.from(
        document.querySelectorAll<HTMLElement>("#game-area .match-container"),
    );
    const simulMode = String(Boolean(gs.room.game.config.simultaneousExhibition));
    return matches.length !== gs.room.game.matches.length || matches.some((match) =>
        match.dataset.simulMode !== simulMode ||
        (simulMode === "true" && match.dataset.simulPanelVersion !== "4")
    );
}

export function initGameSocket(): void {
    gs.game.on("joined-room", (raw: SerializedRoom) => {
        const room = Room.deserialize(raw);

        if (!(room.hasFinishedGame && gs.room?.hasFinishedGame && gs.room.code === room.code))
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
        updateBoardLayout();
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
        const simulLobby =
            gs.room.status === RoomStatus.LOBBY &&
            gs.room.game.config.simultaneousExhibition;
        if (simulLobby) {
            rebuildRoomBoardElements();
            updateUIAllPlayers();
            updateUITime();
            updateBoardLayout();
        } else if (gs.room.hasFinishedGame) {
            updateUIAllPlayers();
        }
        updateUIPlayerList();
        updateBoardPin();
    });

    gs.game.on("p-left-room", (id: string) => {
        gs.room.removePlayer(id);
        const simulLobby =
            gs.room.status === RoomStatus.LOBBY &&
            gs.room.game.config.simultaneousExhibition;
        if (simulLobby) {
            rebuildRoomBoardElements();
            updateUIAllPlayers();
            updateBoardLayout();
        }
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
            updateBoardLayout();
        },
    );

    gs.game.on("p-left-board", (boardID: number, color: Color) => {
        gs.room.game.matches[boardID].removePlayer(color);
        refreshMoveQueues();
        updateUIPlayers(boardID);
        updateUIPlayerList();
        updateUIAllChat();
        updateBoardLayout();
    });

    gs.game.on("p-set-status", (id: string, status: PlayerStatus) => {
        const player = gs.room.getPlayer(id);

        if (!player) return;

        player.status = status;
        updateUIPlayerList();
        updateUIAllPlayers();
        updateStartButton();
        updateBoardLayout();
    });

    gs.game.on("room-settings-updated", (raw: SerializedGame) => {
        gs.room.setGame(raw);
        if (roomBoardElementsNeedRebuild()) rebuildRoomBoardElements();
        updateUIAllBoards();
        updateUIAllPlayers();
        updateUITime();
        updateUIPlayerList();
        updateUIAllChat();
        updateRoomSettingsUI();
        updateBoardLayout();
    });

    gs.game.on("started-room", (raw: SerializedGame, timeStarted: number) => {
        gs.room.status = RoomStatus.PLAYING;
        gs.room.hasFinishedGame = false;
        gs.room.revision = 0;
        gs.room.setGame(raw);
        if (roomBoardElementsNeedRebuild()) rebuildRoomBoardElements();
        for (const match of gs.room.game.matches) match.lastMoveTime = timeStarted;
        clearLastMoves();
        resetLowTimeWarnings();
        playSound("newChallenge");
        playSound("genericNotify");
        startGameUI();
        updateUIPlayerList();
        updateUIAllChat();
        startTimeUpdates();
    });

    gs.game.on("move-board-rejected", rejectQueuedMove);

    gs.game.on(
        "p-moved-board",
        (boardID: number, move: Move, newTime: number, premove = false) => {
            const currentMatch = gs.room.game.matches[boardID];
            const rules = gs.room.game.getMoveRules();
            const moverColor = currentMatch.chess.getPiece(move.from)?.color;
            const isOwnMove = moverColor !== undefined &&
                currentMatch.getPlayer(moverColor)?.id === gs.player.id;
            const hadTurnBeforeMove = getTurnBoardIDs().length > 0;
            if (areClientClocksEnabled()) currentMatch.updateTime(newTime, premove);

            const queuedMove = currentMatch.queued.moves[0];
            const acceptedPremove = queuedMove !== undefined &&
                hasQueuedPremove(boardID) && movesEqual(queuedMove, move);
            if (queuedMove && (rules.turnless || rules.duck ||
                currentMatch.queued.color === currentMatch.chess.turn)) {
                if (movesEqual(queuedMove, move)) currentMatch.queued.moves.shift();
                else if (!rules.turnless && !rules.duck) clearMoveQueue(boardID);
            }

            rememberLastMove(boardID, move);
            if (acceptedPremove) playAcceptedPremoveSound(boardID, move);
            gs.room.game.doMove(boardID, move, newTime);
            currentMatch.drawOfferBy = undefined;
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
            updateUIPlayers(boardID);
            updateUIAllBoards();
            // A duck move only completes the turn after the duck is placed.
            const completedTurn = !currentMatch.chess.duckPending;
            updateBoardPin();
            const shouldFollowOwnMove = isOwnMove && isBoardFocused(boardID);
            const shouldFollowNewTurn = !isOwnMove && !hadTurnBeforeMove;
            if (completedTurn && (shouldFollowOwnMove || shouldFollowNewTurn))
                requestAnimationFrame(() => scrollToNextOwnedBoardIfFollowing());
        },
    );

    gs.game.on(
        "simul-draw-offered",
        (boardID: number, playerID: string) => {
            const match = gs.room.game.matches[boardID];
            if (!match || match.result !== undefined) return;
            match.drawOfferBy = playerID;
            updateUIAllPlayers();
        },
    );

    gs.game.on(
        "simul-match-ended",
        (
            boardID: number,
            team: Team | undefined,
            reason: string,
            time: number,
        ) => {
            gs.room.finishSimulMatch(boardID, team, time, reason);
            playSound("genericNotify");
            updateUIAllBoards();
            updateUIPlayerList();
            updateUIAllPlayers();
            updateUITime();
        },
    );

    gs.game.on(
        "ended-room",
        (team: Team | undefined, reason: string, time: number) => {
            const completedSimulRound =
                gs.room.game.config.simultaneousExhibition &&
                gs.room.game.matches.every(match => match.result !== undefined);
            if (!completedSimulRound) playSound("genericNotify");
            if (team) rememberLatestWinners(team);
            const resultMessage = gs.room.endRoom(team, time, reason);
            updateRoomSettingsUI();
            updateUIAllBoards();
            clearBoardInteractions();
            resetLowTimeWarnings();
            endGameUI();
            stopTimeUpdates();
            if (resultMessage) updateUIPushChat(resultMessage);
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
