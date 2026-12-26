import { Color } from "@shared/chess";
import {
    getPlayerDisplayName,
    type Player,
    PlayerStatus,
} from "@shared/player";
import { RoomStatus, Team } from "@shared/room";
import { getAssetPath, getRoomPath } from "./app-paths";
import { isLatestWinner } from "./match-ui";
import {
    initRoomSettingsUI,
    setMoreRoomSettingsOpen,
    updateRoomSettingsUI,
} from "./room-settings-ui";
import { gs } from "./session";

let pingIntervalID: number;
let pingStartTime = 0;
let pingInitialized = false;

export function initSidebarControls(): void {
    initSidebarTabs();
    initRoomSettingsUI();

    document
        .querySelector("#game-room-code")
        ?.addEventListener("click", copyRoomLink);
    document
        .querySelector("#resign-btn")
        ?.addEventListener("click", handleResign);
}

function initSidebarTabs(): void {
    const sidebarTabs = document.querySelector("#sidebar-tabs");
    const playersTabButton = document.querySelector("#players-tab-btn");
    const settingsTabButton = document.querySelector("#settings-tab-btn");
    const playersPanel = document.querySelector("#players-tab-panel");
    const settingsPanel = document.querySelector("#settings-tab-panel");

    playersTabButton?.addEventListener("click", () => {
        resetSidebarUI();
    });

    settingsTabButton?.addEventListener("click", () => {
        sidebarTabs?.classList.add("settings-active");
        settingsTabButton.classList.add("active");
        playersTabButton?.classList.remove("active");
        settingsPanel?.classList.remove("hidden");
        playersPanel?.classList.add("hidden");
        setMoreRoomSettingsOpen(false);
        updateRoomSettingsUI();
    });
}

// MARK: Resign Functionality

function handleResign(): void {
    gs.game.send("resign-room");
}

function updateActionButtons(): void {
    const actionRow = document.querySelector<HTMLElement>("#game-action-row");
    if (!actionRow) return;
    const showActions =
        gs.room?.status === RoomStatus.PLAYING &&
        !gs.room.game.config.simultaneousExhibition &&
        isPlayerInGame();
    actionRow.style.display = showActions ? "flex" : "none";
}

function updateSimulRoundScore(): void {
    const scoreDisplay = document.querySelector<HTMLElement>("#simul-score");
    if (!scoreDisplay) return;

    const simul = gs.room.game.config.simultaneousExhibition;
    scoreDisplay.hidden = !simul;
    if (!simul) return;

    const score = gs.room.getSimulRoundScore();
    scoreDisplay.replaceChildren();

    const scores = document.createElement("div");
    scores.className = "simul-score-sides";
    for (const [teamClass, points, side] of [
        ["simul-score-exhibitor", score.exhibitor, "Master"],
        ["simul-score-takers", score.takers, "Takers"],
    ] as const) {
        const box = document.createElement("div");
        box.className = `simul-score-side ${teamClass}`;
        const label = document.createElement("span");
        label.className = "simul-score-label";
        label.textContent = side;
        const value = document.createElement("span");
        value.className = "simul-score-value";
        value.textContent = formatRoundPoints(points);
        box.append(label, value);
        box.setAttribute("aria-label", `${side}: ${formatRoundPoints(points)}`);
        scores.append(box);
    }
    scoreDisplay.append(scores);
}

function formatRoundPoints(points: number): string {
    return points % 1 === 0
        ? points.toString()
        : points.toFixed(1);
}

function isPlayerInGame(): boolean {
    // Check if current player is playing in any match
    for (const match of gs.room.game.matches) {
        if (
            gs.room.game.config.simultaneousExhibition &&
            gs.room.status === RoomStatus.PLAYING &&
            match.result !== undefined
        )
            continue;
        const whitePlayer = match.getPlayer(Color.WHITE);
        const blackPlayer = match.getPlayer(Color.BLACK);

        if (
            whitePlayer?.id === gs.player.id ||
            blackPlayer?.id === gs.player.id
        )
            return true;
    }
    return false;
}

// MARK: Ping Indicator

function initPingIndicator(): void {
    if (!pingInitialized) {
        pingInitialized = true;
        gs.game.on("pong", () => {
            const pingTime = Date.now() - pingStartTime;
            updatePingDisplay(pingTime);
        });
    }

    startPingUpdates();
}

function updatePingDisplay(ping: number): void {
    if (!document.querySelector("#menu")?.classList.contains("hidden")) return;
    const pingIndicator = document.querySelector("#ping-indicator") as HTMLElement;
    const pingLabel = `Ping: ${Math.round(ping)} ms`;
    pingIndicator.title = pingLabel;
    pingIndicator.setAttribute("aria-label", pingLabel);
    const color = ping < 100 ? "var(--green)" : ping < 150 ? "var(--yellow)" : "var(--red)";
    pingIndicator.style.setProperty("--ping-color", color);
}

function sendPing(): void {
    if (gs.game.local) {
        const indicator = document.querySelector<HTMLElement>("#ping-indicator");
        if (indicator) {
            indicator.title = "Local game · no network delay";
            indicator.setAttribute("aria-label", indicator.title);
            indicator.style.setProperty("--ping-color", "var(--green)");
        }
        return;
    }
    pingStartTime = Date.now();
    gs.game.send("ping");
}

export function startPingUpdates(): void {
    stopPingUpdates();
    sendPing();
    pingIntervalID = globalThis.setInterval(() => {
        sendPing();
    }, 5000);
}

export function stopPingUpdates(): void {
    clearInterval(pingIntervalID);
    const pingIndicator = document.querySelector<HTMLElement>("#ping-indicator");
    if (pingIndicator) {
        pingIndicator.style.removeProperty("--ping-color");
        pingIndicator.title = "Connection";
        pingIndicator.setAttribute("aria-label", "Connection");
    }
}

export function showSidebarRoomElements(): void {
    const gameRoomCode = document.querySelector("#game-room-code") as HTMLButtonElement;
    gameRoomCode.textContent = gs.room.code || "";
    gameRoomCode.disabled = gs.game.local;
    gameRoomCode.setAttribute("aria-label", gs.game.local ? "Local bot game" : "Copy room link");

    resetSidebarUI();
    updateRoomSettingsUI();
    initPingIndicator();
    resetGameButtons();
}

function copyRoomLink(): void {
    if (gs.game.local) return;
    if (!gs.room?.code) return;

    const roomURL = new URL(
        getRoomPath(gs.room.code),
        globalThis.location.origin,
    ).href;

    if (globalThis.navigator.clipboard) {
        void globalThis.navigator.clipboard.writeText(roomURL);
        return;
    }

    const input = document.createElement("input");
    input.value = roomURL;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    document.execCommand("copy");
    input.remove();
}

export function resetSidebarUI(): void {
    const sidebarTabs = document.querySelector("#sidebar-tabs");
    const playersTabButton = document.querySelector("#players-tab-btn");
    const settingsTabButton = document.querySelector("#settings-tab-btn");
    const playersPanel = document.querySelector("#players-tab-panel");
    const settingsPanel = document.querySelector("#settings-tab-panel");

    sidebarTabs?.classList.remove("settings-active");
    playersTabButton?.classList.add("active");
    settingsTabButton?.classList.remove("active");
    playersPanel?.classList.remove("hidden");
    settingsPanel?.classList.add("hidden");
    setMoreRoomSettingsOpen(false);
}

export function updateStartButton(): void {
    const readyButton = document.querySelector(
        "#ready-btn",
    ) as HTMLButtonElement;
    const spectatorButton = document.querySelector(
        "#spectator-btn",
    ) as HTMLButtonElement;
    const spectatorButtonIcon = document.querySelector(
        "#spectator-btn-icon",
    ) as HTMLImageElement;

    const isPlaying = gs.room?.status === RoomStatus.PLAYING;
    const isCurrentPlayerPlaying = isPlayerInGame();
    const isHost =
        gs.room?.status === RoomStatus.LOBBY && gs.room.hostID === gs.player.id;
    const isLobby = gs.room?.status === RoomStatus.LOBBY;
    const isSpectating =
        gs.room?.getPlayer(gs.player.id)?.status === PlayerStatus.SPECTATING;
    const playerCount = [...(gs.room?.players.values() ?? [])].filter(
        (player) => !player.isBot && player.status === PlayerStatus.CONNECTED,
    ).length;
    const isWaitingForPlayers = gs.room?.kind !== "bot" && playerCount <= 1;
    const botNeedsHuman = gs.room?.kind === "bot" && !gs.room.game.matches.some(match =>
        [match.whitePlayer, match.blackPlayer].some(player =>
            player && !player.isBot && player.status === PlayerStatus.CONNECTED));

    if (isPlaying) {
        readyButton.textContent = "Waiting for next round...";
        readyButton.disabled = true;
        readyButton.classList.add("waiting");
    } else if (isHost && (isWaitingForPlayers || botNeedsHuman)) {
        readyButton.textContent = botNeedsHuman ? "Choose a computer seat" : "Waiting for people...";
        readyButton.disabled = true;
        readyButton.classList.add("waiting");
    } else if (isHost) {
        readyButton.textContent = "Start";
        readyButton.disabled = false;
        readyButton.classList.remove("waiting");
    } else {
        readyButton.textContent = "Waiting for start...";
        readyButton.disabled = true;
        readyButton.classList.add("waiting");
    }

    spectatorButton.hidden = !isLobby && !(isPlaying && !isCurrentPlayerPlaying);
    if (gs.game.local) spectatorButton.hidden = true;
    const spectatorLabel = isPlaying
        ? isSpectating
            ? "Play next round"
            : "Spectate next round"
        : isSpectating
          ? "Return to game"
          : "Spectate";
    spectatorButton.setAttribute("aria-label", spectatorLabel);
    spectatorButton.title = spectatorLabel;
    spectatorButton.classList.toggle("is-spectating", isSpectating);
    spectatorButtonIcon.src = getAssetPath(
        isSpectating ? "img/pawn.svg" : "img/eye.svg",
    );

    updateRoomSettingsUI();
}

function resetGameButtons(): void {
    const lobbyActionRow = document.querySelector(
        "#lobby-action-row",
    ) as HTMLElement;

    lobbyActionRow.style.display = "flex";
    const actionRow = document.querySelector<HTMLElement>("#game-action-row");
    if (actionRow) actionRow.style.display = "none";
    updateStartButton();
}

export function updateUIPlayerList(): void {
    updateSimulRoundScore();
    const playerList = document.querySelector("#player-list");
    if (playerList) {
        const previousPlayerTops = new Map(
            [...playerList.querySelectorAll<HTMLElement>(".player-item")].map(
                (playerItem) => [
                    playerItem.dataset.playerId,
                    playerItem.getBoundingClientRect().top,
                ],
            ),
        );
        playerList.innerHTML = "";
        const playersByScore = [...gs.room.players].filter(([, player]) => !player.isBot).sort(
            ([, playerA], [, playerB]) =>
                comparePlayersByScore(playerA, playerB),
        );
        for (const [id, player] of playersByScore) {
            const playerDiv = document.createElement("div");
            const nameDiv = document.createElement("div");
            const statsDiv = document.createElement("div");
            const scoreText = document.createElement("span");
            const isDisplayedAsSpectator = isPlayerDisplayedAsInactive(
                id,
                player,
            );
            const isTrueSpectator = isPlayerDisplayedAsSpectator(id, player);
            const statusClasses = [
                player.status === PlayerStatus.DISCONNECTED
                    ? "status-disconnected"
                    : "",
                isDisplayedAsSpectator ? "status-spectating" : "",
            ].filter(Boolean);

            const isCurrentPlayer = id === gs.player.id;

            const relationshipClass = gs.room.game.config.simultaneousExhibition
                ? id === (gs.room.game.config.exhibitorID ?? gs.room.hostID)
                    ? "simul-master"
                    : "simul-taker"
                : isCurrentPlayer
                  ? "own"
                  : getPlayerRelationshipClass(id);
            playerDiv.className =
                `player-item ${statusClasses.join(" ")} ${relationshipClass}`.trim();
            playerDiv.dataset.playerId = id;
            const canHostAssign =
                gs.room.hostID === gs.player.id &&
                gs.room.status === RoomStatus.LOBBY &&
                !gs.room.game.config.simultaneousExhibition &&
                player.status !== PlayerStatus.DISCONNECTED;
            playerDiv.draggable = canHostAssign;
            if (canHostAssign) {
                playerDiv.classList.add("assignable-player");
                playerDiv.addEventListener("dragstart", (event) => {
                    event.dataTransfer?.setData("application/x-player-id", id);
                    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
                    document.body.dataset.assigningPlayer = id;
                });
                playerDiv.addEventListener("dragend", () => {
                    delete document.body.dataset.assigningPlayer;
                    for (const target of document.querySelectorAll(
                        ".player-seat-drop-target",
                    ))
                        target.classList.remove("player-seat-drop-target");
                });
            }
            nameDiv.className = "player-name";
            nameDiv.textContent = getPlayerDisplayName(player);
            if (id === gs.room.hostID) {
                const hostBadge = document.createElement("span");
                hostBadge.className = "host-badge";
                hostBadge.textContent = " (Host)";
                nameDiv.append(hostBadge);
            }
            if (
                gs.room.game.config.simultaneousExhibition &&
                gs.room.game.config.exhibitorID !== gs.room.hostID &&
                id === gs.room.game.config.exhibitorID
            ) {
                const masterBadge = document.createElement("span");
                masterBadge.className = "host-badge";
                masterBadge.textContent = " (Master)";
                nameDiv.append(masterBadge);
            }
            if (isCurrentPlayer)
                nameDiv.style.fontWeight = "var(--font-weight-bold)";
            statsDiv.className = "player-stats";
            if (isLatestWinner(id)) {
                const crown = document.createElement("img");
                crown.className = "winner-crown";
                crown.src = getAssetPath("img/crown.svg");
                crown.alt = "Winner";
                statsDiv.append(crown);
            }
            scoreText.textContent = `${formatRoundPoints(player.wins)}/${player.total}`;
            statsDiv.append(scoreText);

            if (isTrueSpectator) {
                const spectatingIcon = document.createElement("img");
                spectatingIcon.className = "spectating-icon";
                spectatingIcon.src = getAssetPath("img/eye.svg");
                spectatingIcon.alt = "";
                spectatingIcon.setAttribute("aria-hidden", "true");
                playerDiv.append(spectatingIcon);
            }
            if (player.status === PlayerStatus.DISCONNECTED) {
                const disconnectedIcon = document.createElement("span");
                disconnectedIcon.className = "disconnected-icon";
                disconnectedIcon.setAttribute("aria-hidden", "true");
                playerDiv.append(disconnectedIcon);
            }
            playerDiv.append(nameDiv);
            playerDiv.append(statsDiv);
            playerList.append(playerDiv);
        }

        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            for (const playerItem of playerList.querySelectorAll<HTMLElement>(
                ".player-item",
            )) {
                const previousTop = previousPlayerTops.get(
                    playerItem.dataset.playerId,
                );
                if (previousTop === undefined) continue;

                const offset = previousTop - playerItem.getBoundingClientRect().top;
                if (Math.abs(offset) < 1) continue;

                playerItem.animate(
                    [
                        { transform: `translateY(${offset}px)` },
                        { transform: "translateY(0)" },
                    ],
                    { duration: 250, easing: "ease-out" },
                );
            }
        }
    }
    updateStartButton();
    updateActionButtons();
}

function comparePlayersByScore(
    playerA: Pick<Player, "wins" | "total">,
    playerB: Pick<Player, "wins" | "total">,
): number {
    const winRateA = playerA.total > 0 ? playerA.wins / playerA.total : 0;
    const winRateB = playerB.total > 0 ? playerB.wins / playerB.total : 0;

    return winRateB - winRateA || playerB.total - playerA.total;
}

export function getPlayerRelationshipClass(playerID: string): string {
    if (playerID === "server") return "";
    if (isPlayerDisplayedAsInactive(playerID)) return "";
    if (playerID === gs.player.id) return "own";
    if (gs.room.hasFinishedGame) return "";

    const ownTeam = getPlayerTeam(gs.player.id);
    const playerTeam = getPlayerTeam(playerID);
    if (!ownTeam || !playerTeam) return "";

    return ownTeam === playerTeam ? "teammate" : "opponent";
}

function isPlayerDisplayedAsInactive(
    playerID: string,
    player = gs.room.players.get(playerID),
): boolean {
    if (!player) return false;
    return (
        isPlayerDisplayedAsSpectator(playerID, player) ||
        (gs.room.status === RoomStatus.PLAYING && !getPlayerTeam(playerID))
    );
}

function isPlayerDisplayedAsSpectator(
    playerID: string,
    player = gs.room.players.get(playerID),
): boolean {
    if (!player || player.status !== PlayerStatus.SPECTATING) return false;
    return !getPlayerTeam(playerID);
}

export function getPlayerTeam(playerID: string): Team | undefined {
    for (const match of gs.room.game.matches) {
        if (match.getPlayerTeam(Team.BLUE)?.id === playerID) return Team.BLUE;
        if (match.getPlayerTeam(Team.RED)?.id === playerID) return Team.RED;
    }
}

export function startSidebarGameUI(): void {
    const lobbyActionRow = document.querySelector(
        "#lobby-action-row",
    ) as HTMLElement;
    lobbyActionRow.style.display = isPlayerInGame() ? "none" : "flex";
    updateActionButtons();
    updateStartButton();
}

export function endSidebarGameUI(): void {
    const lobbyActionRow = document.querySelector(
        "#lobby-action-row",
    ) as HTMLElement;
    lobbyActionRow.style.display = "flex";
    const actionRow = document.querySelector<HTMLElement>("#game-action-row");
    if (actionRow) actionRow.style.display = "none";
    updateStartButton();
    updateUIPlayerList();
    updateRoomSettingsUI();
}
