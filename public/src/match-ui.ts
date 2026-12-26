import { Color } from "@shared/chess";
import { isHumanBotSeat } from "@shared/bots";
import { isKungFuInitialBoard } from "@shared/config";
import {
    getPlayerDisplayName,
    type Player,
    PlayerStatus,
} from "@shared/player";
import type { Match } from "@shared/room";
import { RoomStatus, Team } from "@shared/room";
import {
    createBoardElement,
    createPocketElement,
    updateUIChess,
} from "./chess-ui";
import { playSound } from "./sound-ui";
import { gs } from "./session";
import { getAssetPath } from "./app-paths";
import { createIcon } from "./icons";

export let visualFlipped: boolean = false;
let intervalID: number;
let latestWinningPlayerIds = new Set<string>();
let lowTimeWarnings = new Set<string>();
const lowTimeWarningThreshold = 30_000;

export function rememberLatestWinners(team: Team): void {
    latestWinningPlayerIds = new Set();

    for (const match of gs.room.game.matches) {
        const player = match.getPlayerTeam(team);
        if (player) latestWinningPlayerIds.add(player.id);
    }
}

export function clearLatestWinners(): void {
    latestWinningPlayerIds = new Set();
}

export function resetLowTimeWarnings(): void {
    lowTimeWarnings = new Set();
}

export function isLatestWinner(playerID: string): boolean {
    return latestWinningPlayerIds.has(playerID);
}

// Visual Flip Control
export function setVisualFlipped(flipped: boolean): void {
    visualFlipped = flipped;
}

export function toggleVisualFlipped(): void {
    visualFlipped = !visualFlipped;
}

export function getMatchInstance(boardID: number): Match {
    return gs.room.game.matches[boardID];
}

export function getBoardFlipState(boardID: number): boolean {
    const match = gs.room.game.matches[boardID];
    const matchFlipped = match.flipped || false;
    // XOR: if both are flipped or both are not flipped, result is false (not flipped)
    // if one is flipped and the other is not, result is true (flipped)
    return matchFlipped !== visualFlipped;
}

function formatTime(time: number): string {
    const milliseconds = Math.max(time, 0);
    const totalSeconds = milliseconds / 1000;

    if (totalSeconds < 30) {
        // Show deciseconds (tenths of a second) for times under 30 seconds
        const seconds = Math.floor(totalSeconds);
        const deciseconds = Math.floor((totalSeconds % 1) * 10);
        return `${seconds}.${deciseconds}`;
    }

    // Standard MM:SS format for 30 seconds and above
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds) % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function formatTimeDifference(time: number): string {
    const sign = time > 0 ? "+" : time < 0 ? "-" : "";
    return `${sign}${formatTime(Math.abs(time))}`;
}

export function areClientClocksEnabled(): boolean {
    return !isKungFuInitialBoard(gs.room.game.config.initialBoard);
}

export function areAnimationsDisabledByLowTime(): boolean {
    if (
        !gs.room ||
        !gs.settings.disableAnimationsOnLowTime ||
        gs.room.status !== RoomStatus.PLAYING ||
        !areClientClocksEnabled()
    )
        return false;

    return gs.room.game.matches.some((match) =>
        [Color.WHITE, Color.BLACK].some(
            (color) => getDisplayedTime(match, color) < 60_000,
        ),
    );
}

function createPocketRowElements(
    boardID: number,
    side: "top" | "bottom",
): HTMLDivElement {
    const row = document.createElement("div");
    row.className = `pocket-row pocket-row-${side}`;

    const { info, name } = createPlayerSlotElements(boardID, side);

    const pocket = createPocketElement(boardID, side);
    const pocketArea = document.createElement("div");
    pocketArea.className = "pocket-area";

    pocketArea.append(pocket);
    row.append(pocketArea, info, name);

    return row;
}

function createPlayerSlotElements(
    boardID: number,
    side: "top" | "bottom",
): { info: HTMLDivElement; name: HTMLDivElement } {
    const info = document.createElement("div");
    info.className = "player-info";
    info.id = `${side}-info-${boardID}`;
    info.dataset.boardId = boardID.toString();

    const timeDifference = document.createElement("div");
    timeDifference.className = "player-time-difference";
    const time = document.createElement("div");
    time.className = "player-time-display";
    time.append(createClockValue());
    info.append(timeDifference, time);

    const name = document.createElement("div");
    name.className = "player-name-plaque";
    name.id = `${side}-name-${boardID}`;
    name.hidden = true;
    const badges = document.createElement("span");
    badges.className = "player-plaque-badges";
    const nameText = document.createElement("span");
    nameText.className = "player-plaque-name";
    const lock = createIcon("lock");
    lock.classList.add("player-plaque-badge");
    lock.removeAttribute("aria-hidden");
    lock.setAttribute("role", "img");
    lock.setAttribute("aria-label", "Locked seat");
    lock.hidden = true;
    name.append(badges, nameText, lock);
    return { info, name };
}

function createSimulPlayerElements(
    boardID: number,
    side: "top" | "bottom",
): [HTMLDivElement, HTMLDivElement] {
    const clock = document.createElement("div");
    clock.className = "player-time-display simul-clock";
    clock.id = `${side}-simul-clock-${boardID}`;
    clock.append(createClockValue());

    const name = document.createElement("div");
    name.className = "player-name-plaque simul-player-name";
    name.id = `${side}-simul-name-${boardID}`;
    name.hidden = true;
    const nameText = document.createElement("span");
    nameText.className = "player-plaque-name";
    name.append(nameText);

    return side === "top" ? [name, clock] : [clock, name];
}

function createSimulActions(boardID: number): HTMLDivElement {
    const actions = document.createElement("div");
    actions.className = "simul-board-actions";

    const resignButton = document.createElement("button");
    resignButton.className = "simul-board-resign-btn";
    resignButton.type = "button";
    resignButton.setAttribute("aria-label", `Resign from board ${boardID + 1}`);
    resignButton.title = `Resign from board ${boardID + 1}`;
    resignButton.append(createIcon("flag-triangle-left"));
    resignButton.addEventListener("click", () =>
        gs.game.send("resign-simul-board", boardID),
    );

    const drawButton = document.createElement("button");
    drawButton.className = "simul-board-draw-btn";
    drawButton.type = "button";
    drawButton.setAttribute("aria-label", `Offer draw on board ${boardID + 1}`);
    drawButton.title = `Offer draw on board ${boardID + 1}`;
    const drawSymbol = document.createElement("span");
    drawSymbol.className = "simul-draw-symbol";
    drawSymbol.textContent = "½";
    drawSymbol.setAttribute("aria-hidden", "true");
    drawButton.append(drawSymbol);
    drawButton.addEventListener("click", () => {
        const match = gs.room.game.matches[boardID];
        if (match.drawOfferBy && match.drawOfferBy !== gs.player.id)
            gs.game.send("accept-simul-draw", boardID);
        else if (!match.drawOfferBy)
            gs.game.send("offer-simul-draw", boardID);
    });

    actions.append(resignButton, drawButton);
    return actions;
}

function createSimulBoardPanel(boardID: number): HTMLDivElement {
    const panel = document.createElement("div");
    panel.className = "simul-board-panel";
    panel.append(
        ...createSimulPlayerElements(boardID, "top"),
        createSimulActions(boardID),
        ...createSimulPlayerElements(boardID, "bottom"),
    );
    return panel;
}

function ensureSimulBoardPanel(boardID: number): void {
    if (!gs.room.game.config.simultaneousExhibition) return;
    const boardContainer = Array.from(
        document.querySelectorAll<HTMLElement>("#game-area .match-container"),
    ).find((container) => Number(container.dataset.boardID) === boardID);
    if (!boardContainer || boardContainer.dataset.simulPanelVersion === "4") return;

    boardContainer.classList.add("simul-match-container");
    boardContainer.querySelector(".simul-board-panel")?.remove();
    boardContainer.append(createSimulBoardPanel(boardID));
    boardContainer.dataset.simulMode = "true";
    boardContainer.dataset.simulPanelVersion = "4";
}

function createClockValue(): HTMLSpanElement {
    const value = document.createElement("span");
    value.className = "clock-value";
    return value;
}

// Match Element Creation
export function createMatchElements(boardID: number): void {
    const boardsArea = document.querySelector("#game-area");
    if (!boardsArea) return;

    const boardContainer = document.createElement("div");
    boardContainer.className = "match-container";
    boardContainer.dataset.boardID = boardID.toString();

    const simul = gs.room.game.config.simultaneousExhibition;
    boardContainer.dataset.simulMode = String(simul);
    if (simul) {
        boardContainer.dataset.simulPanelVersion = "4";
        boardContainer.classList.add("simul-match-container");
        boardContainer.append(
            createBoardElement(boardID),
            createSimulBoardPanel(boardID),
        );
    } else {
        boardContainer.append(createPocketRowElements(boardID, "top"));
        boardContainer.append(createBoardElement(boardID));
        boardContainer.append(createPocketRowElements(boardID, "bottom"));
    }

    if (!simul) {
        for (const side of ["top", "bottom"] as const) {
            const dropZone = document.createElement("div");
            dropZone.className = `player-seat-drop-zone player-seat-drop-zone-${side}`;
            dropZone.setAttribute("aria-hidden", "true");
            boardContainer.append(dropZone);
        }
    }

    boardsArea.append(boardContainer);
}

// UI Update Functions - Players
export function updateUIAllPlayers(): void {
    for (let index = 0; index < gs.room.game.matches.length; index++)
        updateUIPlayers(index);
}

export function updateUIPlayers(boardID: number): void {
    ensureSimulBoardPanel(boardID);
    const matchInstance = getMatchInstance(boardID);
    const isFlipped = getBoardFlipState(boardID);
    const { topPlayer, bottomPlayer, topColor, bottomColor } =
        getPlayerPositions(matchInstance, isFlipped);

    if (gs.room.game.config.simultaneousExhibition) {
        updateSimulPlayerName(
            boardID,
            "top",
            topPlayer ?? getSimulLobbyPlayer(boardID, topColor),
        );
        updateSimulPlayerName(
            boardID,
            "bottom",
            bottomPlayer ?? getSimulLobbyPlayer(boardID, bottomColor),
        );
    } else {
        updateUIPlayerSlot(boardID, "top", topPlayer, topColor);
        updateUIPlayerSlot(boardID, "bottom", bottomPlayer, bottomColor);
    }

    const boardContainer = Array.from(
        document.querySelectorAll<HTMLElement>("#game-area .match-container"),
    ).find((container) => Number(container.dataset.boardID) === boardID);
    const actions = boardContainer?.querySelector<HTMLElement>(
        ".simul-board-actions",
    );
    if (!actions) return;
    const isSimulPlayer = [Color.WHITE, Color.BLACK].some(
        (color) => matchInstance.getPlayer(color)?.id === gs.player.id,
    ) || [Color.WHITE, Color.BLACK].some(
        (color) => getSimulLobbyPlayer(boardID, color)?.id === gs.player.id,
    );
    const canAct = gs.room.status === RoomStatus.PLAYING &&
        matchInstance.result === undefined;
    const canControlBoard = canAct && isSimulPlayer;
    const notOwnSuffix = isSimulPlayer ? "" : " (not your board)";
    actions.hidden = false;
    actions.classList.toggle("not-own-board", !isSimulPlayer);

    const resignButton = actions.querySelector<HTMLButtonElement>(
        ".simul-board-resign-btn",
    );
    if (resignButton) {
        resignButton.disabled = !canControlBoard;
        const label = `Resign from board ${boardID + 1}${notOwnSuffix}`;
        resignButton.setAttribute("aria-label", label);
        resignButton.title = label;
    }

    const drawButton = actions.querySelector<HTMLButtonElement>(
        ".simul-board-draw-btn",
    );
    if (drawButton) {
        const offeredByOther = Boolean(
            matchInstance.drawOfferBy && matchInstance.drawOfferBy !== gs.player.id,
        );
        drawButton.disabled = !canControlBoard || Boolean(
            matchInstance.drawOfferBy && !offeredByOther,
        );
        drawButton.classList.toggle(
            "draw-offered",
            Boolean(matchInstance.drawOfferBy),
        );
        const label = offeredByOther ? "Accept draw" : "Offer draw";
        const description = `${label} on board ${boardID + 1}${notOwnSuffix}`;
        drawButton.setAttribute("aria-label", description);
        drawButton.title = description;
    }
}

function getSimulLobbyPlayer(boardID: number, color: Color): Player | undefined {
    if (
        !gs.room.game.config.simultaneousExhibition ||
        gs.room.status !== RoomStatus.LOBBY
    )
        return undefined;

    const exhibitorID = gs.room.game.config.exhibitorID ?? gs.room.hostID;
    const exhibitor = exhibitorID ? gs.room.players.get(exhibitorID) : undefined;
    if (gs.room.game.matches[boardID]?.getTeam(color) === Team.RED)
        return exhibitor;

    return [...gs.room.players.values()].filter(
        (player) =>
            player.id !== exhibitorID &&
            !player.isBot &&
            player.status === PlayerStatus.CONNECTED,
    )[boardID];
}

function updateSimulPlayerName(
    boardID: number,
    side: "top" | "bottom",
    player: Player | undefined,
): void {
    const name = document.querySelector<HTMLElement>(
        `#${side}-simul-name-${boardID}`,
    );
    if (!name) return;
    name.hidden = !player;
    const nameText = name.querySelector<HTMLElement>(".player-plaque-name");
    if (nameText)
        nameText.textContent = player ? getPlayerDisplayName(player) : "";
}

function getPlayerPositions(matchInstance: Match, isFlipped: boolean) {
    return {
        topPlayer: isFlipped
            ? matchInstance.whitePlayer
            : matchInstance.blackPlayer,
        bottomPlayer: isFlipped
            ? matchInstance.blackPlayer
            : matchInstance.whitePlayer,
        topColor: isFlipped ? Color.WHITE : Color.BLACK,
        bottomColor: isFlipped ? Color.BLACK : Color.WHITE,
    };
}

function updateUIPlayerSlot(
    boardID: number,
    side: "top" | "bottom",
    player: Player | undefined,
    color: Color,
): void {
    const humanSeat = gs.room.kind !== "bot" || isHumanBotSeat(gs.room, boardID, color);
    const inLobby = gs.room.status === RoomStatus.LOBBY;
    const assigned = getMatchInstance(boardID).isPlayerAssigned(color);
    const ownSeat = player?.id === gs.player.id;

    const dropZone = document.querySelector(`.board[data-id="${boardID}"]`)
        ?.closest(".match-container")
        ?.querySelector<HTMLElement>(`.player-seat-drop-zone-${side}`);
    if (dropZone) {
        dropZone.classList.remove("player-seat-drop-target");
        dropZone.ondragover = null;
        dropZone.ondragleave = null;
        dropZone.ondrop = null;
    }

    const canHostAssign =
        gs.room.hostID === gs.player.id &&
        inLobby &&
        humanSeat &&
        !gs.room.game.config.simultaneousExhibition;
    if (canHostAssign && dropZone) {
        const canDropPlayer = (playerID: string | undefined): boolean => {
            const candidate = playerID ? gs.room.getPlayer(playerID) : undefined;
            return candidate !== undefined && !candidate.isBot && candidate.status !== PlayerStatus.DISCONNECTED &&
                gs.room.canAssignPlayerToTeam(candidate.id, getMatchInstance(boardID).getTeam(color));
        };
        dropZone.ondragover = (event) => {
            const valid = event.dataTransfer?.types.includes("application/x-player-id") === true &&
                canDropPlayer(document.body.dataset.assigningPlayer);
            dropZone.classList.toggle("player-seat-drop-target", valid);
            if (valid) event.preventDefault();
        };
        dropZone.ondragleave = () =>
            dropZone.classList.remove("player-seat-drop-target");
        dropZone.ondrop = (event) => {
            event.preventDefault();
            dropZone.classList.remove("player-seat-drop-target");
            const playerID = event.dataTransfer?.getData(
                "application/x-player-id",
            );
            delete document.body.dataset.assigningPlayer;
            if (playerID && canDropPlayer(playerID))
                gs.game.send("assign-player-board", playerID, boardID, color);
        };
    }

    const leaveSeat = () => gs.game.send("leave-board", boardID, color, player?.id);
    const canClearAssignment = assigned && inLobby && (ownSeat || canHostAssign);
    updatePlayerName(boardID, side, player, assigned, canClearAssignment ? leaveSeat : undefined);
}

function updatePlayerName(
    boardID: number,
    side: "top" | "bottom",
    player: Player | undefined,
    assigned: boolean,
    clearAssignment: (() => void) | undefined,
): void {
    const name = document.querySelector(`#${side}-name-${boardID}`) as
        | HTMLElement
        | null;
    if (!name) return;

    name.hidden = !player;
    name.classList.toggle("clearable-player-seat", Boolean(clearAssignment));
    name.onclick = clearAssignment ?? null;
    name.onkeydown = null;
    name.removeAttribute("role");
    name.removeAttribute("tabindex");
    name.removeAttribute("aria-label");
    name.removeAttribute("title");
    if (clearAssignment && player) {
        const label = `Clear seat assignment for ${getPlayerDisplayName(player)}`;
        name.setAttribute("role", "button");
        name.setAttribute("tabindex", "0");
        name.setAttribute("aria-label", label);
        name.title = label;
        name.onkeydown = (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                clearAssignment();
            }
        };
    }
    const nameText = name.querySelector(".player-plaque-name");
    const badges = name.querySelector(".player-plaque-badges");
    const lock = name.querySelector<HTMLElement>(".ui-icon-lock");
    if (!nameText || !badges || !lock) return;

    nameText.textContent = player ? getPlayerDisplayName(player) : "";
    badges.replaceChildren();
    lock.hidden = !assigned || gs.room.game.config.simultaneousExhibition;

    if (player && isLatestWinner(player.id)) {
        const crown = document.createElement("img");
        crown.className = "player-plaque-badge player-plaque-crown";
        crown.src = getAssetPath("img/crown.svg");
        crown.alt = "Winner";
        crown.title = "Winner";
        badges.append(crown);
    }

    if (player?.status === PlayerStatus.DISCONNECTED) {
        const disconnected = document.createElement("span");
        disconnected.className =
            "player-plaque-badge player-plaque-disconnected";
        disconnected.setAttribute("role", "img");
        disconnected.setAttribute("aria-label", "Disconnected");
        disconnected.title = "Disconnected";
        disconnected.style.setProperty(
            "--player-plaque-disconnected-icon",
            `url("${getAssetPath("img/disconnected.svg")}")`,
        );
        badges.append(disconnected);
    }
}

// UI Update Functions - Time
export function updateUITime(): void {
    for (let index = 0; index < gs.room.game.matches.length; index++) {
        ensureSimulBoardPanel(index);
        const matchInstance = getMatchInstance(index);

        const isFlipped = getBoardFlipState(index);
        const whiteTime = getDisplayedTime(matchInstance, Color.WHITE);
        const blackTime = getDisplayedTime(matchInstance, Color.BLACK);
        const simul = gs.room.game.config.simultaneousExhibition;

        const updateClock = simul ? updateSimulClock : updateTimeDisplay;
        updateClock(
            index,
            "top",
            isFlipped ? whiteTime : blackTime,
            isFlipped ? Color.WHITE : Color.BLACK,
        );
        updateClock(
            index,
            "bottom",
            isFlipped ? blackTime : whiteTime,
            isFlipped ? Color.BLACK : Color.WHITE,
        );
    }
}

function getDisplayedTime(match: Match, color: Color): number {
    const team = match.getTeam(color);
    if (!isSharedClockForTeam(team))
        return color === Color.WHITE ? match.whiteTime : match.blackTime;
    return gs.room.game.getTeamTime(team);
}

function isSharedClockForTeam(team: Team): boolean {
    const config = gs.room.game.config;
    if (!config.simultaneousExhibition) return config.timeShared;
    return team === Team.RED
        ? config.exhibitorTimeShared
        : config.participantTimeShared;
}

function updateTimeDisplay(
    boardID: number,
    position: "top" | "bottom",
    time: number,
    color: Color,
): void {
    const playerInfo = document.querySelector<HTMLElement>(
        `#${position}-info-${boardID}`,
    );
    if (!playerInfo) return;

    const timeDisplay = playerInfo.querySelector<HTMLElement>(
        ".player-time-display",
    );
    const timeValue = timeDisplay?.querySelector<HTMLElement>(".clock-value");
    const timeDifference = playerInfo.querySelector<HTMLElement>(
        ".player-time-difference",
    );
    if (!timeDisplay || !timeValue || !timeDifference) return;
    const clocksEnabled = areClientClocksEnabled();

    timeDisplay.hidden = !clocksEnabled;
    timeDifference.hidden = !clocksEnabled;

    if (!clocksEnabled) {
        timeValue.textContent = "";
        timeDifference.textContent = "";
        timeDisplay.classList.remove(
            "white-clock",
            "black-clock",
            "active-clock",
        );
        playerInfo.classList.remove("active-player");
        return;
    }

    timeDifference.textContent = formatTeamTimeDifference(boardID, color, time);
    const playing =
        gs.room.status === RoomStatus.PLAYING &&
        getMatchInstance(boardID).result === undefined &&
        color === getMatchInstance(boardID).chess.turn;
    updateClockDisplay(timeDisplay, timeValue, time, color, playing);
    playerInfo.classList.toggle("active-player", playing);
}

function updateSimulClock(
    boardID: number,
    side: "top" | "bottom",
    time: number,
    color: Color,
): void {
    const clock = document.querySelector<HTMLElement>(
        `#${side}-simul-clock-${boardID}`,
    );
    const value = clock?.querySelector<HTMLElement>(".clock-value");
    if (!clock || !value) return;

    const clocksEnabled = areClientClocksEnabled();
    clock.hidden = !clocksEnabled;
    if (!clocksEnabled) {
        value.textContent = "";
        clock.classList.remove("white-clock", "black-clock", "active-clock");
        return;
    }

    updateClockDisplay(
        clock,
        value,
        time,
        color,
        gs.room.status === RoomStatus.PLAYING &&
            getMatchInstance(boardID).result === undefined &&
            color === getMatchInstance(boardID).chess.turn,
    );
}

function updateClockDisplay(
    clock: HTMLElement,
    value: HTMLElement,
    time: number,
    color: Color,
    playing: boolean,
): void {
    value.textContent = formatTime(time);
    clock.classList.toggle("white-clock", color === Color.WHITE);
    clock.classList.toggle("black-clock", color === Color.BLACK);
    clock.classList.toggle("active-clock", playing);
}

function formatTeamTimeDifference(
    boardID: number,
    color: Color,
    time: number,
): string {
    const otherTeamMinimum = getOtherTeamMinimumTime(boardID, color);
    return otherTeamMinimum === undefined
        ? ""
        : formatTimeDifference(time - otherTeamMinimum);
}

function getOtherTeamMinimumTime(
    boardID: number,
    color: Color,
): number | undefined {
    const match = getMatchInstance(boardID);
    const otherTeam = match.getTeam(color) === Team.RED ? Team.BLUE : Team.RED;

    if (isSharedClockForTeam(otherTeam))
        return gs.room.game.getTeamTime(otherTeam);

    let minimum: number | undefined;

    for (let index = 0; index < gs.room.game.matches.length; index++) {
        if (index === boardID) continue;

        const candidate = getTeamTime(gs.room.game.matches[index], otherTeam);
        if (minimum === undefined || candidate < minimum) minimum = candidate;
    }

    return minimum;
}

function getTeamTime(match: Match, team: Team): number {
    const color =
        (team === Team.BLUE) === match.flipped ? Color.WHITE : Color.BLACK;
    return color === Color.WHITE ? match.whiteTime : match.blackTime;
}

export function updateTimeLeft(currentTime: number = Date.now()): void {
    if (!areClientClocksEnabled()) return;

    for (let index = 0; index < gs.room.game.matches.length; index++) {
        const matchInstance = getMatchInstance(index);
        const previousWhiteTime = matchInstance.whiteTime;
        const previousBlackTime = matchInstance.blackTime;
        matchInstance.updateTime(currentTime);
        maybePlayLowTimeWarning(
            index,
            Color.WHITE,
            previousWhiteTime,
            matchInstance.whiteTime,
        );
        maybePlayLowTimeWarning(
            index,
            Color.BLACK,
            previousBlackTime,
            matchInstance.blackTime,
        );
    }
}

function maybePlayLowTimeWarning(
    boardID: number,
    color: Color,
    previousTime: number,
    currentTime: number,
): void {
    const match = getMatchInstance(boardID);
    if (match.chess.turn !== color) return;
    if (match.getPlayer(color)?.id !== gs.player.id) return;
    if (previousTime < lowTimeWarningThreshold) return;
    if (currentTime >= lowTimeWarningThreshold) return;

    const key = `${boardID}:${color}`;
    if (lowTimeWarnings.has(key)) return;

    lowTimeWarnings.add(key);
    playSound("lowTime");
}

export function startTimeUpdates(): void {
    stopTimeUpdates();
    if (!areClientClocksEnabled()) return;

    intervalID = globalThis.setInterval(() => {
        updateTimeLeft();
        updateUITime();
    }, 100); // Update every 100ms for smooth display
}

export function stopTimeUpdates(): void {
    clearInterval(intervalID);
}

// Global Update Functions
export function updateUIAllBoards(): void {
    for (let index = 0; index < gs.room.game.matches.length; index++)
        updateUIChess(index);
}

export function updateUIAllGame(): void {
    updateUIAllBoards();
    updateUIAllPlayers();
    updateUITime();
}
