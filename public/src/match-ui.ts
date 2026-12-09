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

function createPocketRowElements(
    boardID: number,
    side: "top" | "bottom",
): HTMLDivElement {
    const row = document.createElement("div");
    row.className = `pocket-row pocket-row-${side}`;

    const info = document.createElement("div");
    info.className = "player-info";
    info.id = `${side}-info-${boardID}`;
    info.dataset.boardId = boardID.toString();

    const timeDifference = document.createElement("div");
    timeDifference.className = "player-time-difference";

    const time = document.createElement("div");
    time.className = "player-time-display";
    time.append(createClockValue());

    info.append(timeDifference);
    info.append(time);

    const pocket = createPocketElement(boardID, side);
    const pocketArea = document.createElement("div");
    pocketArea.className = "pocket-area";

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

    pocketArea.append(pocket);
    row.append(pocketArea, info, name);

    return row;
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

    const topRow = createPocketRowElements(boardID, "top");
    boardContainer.append(topRow);

    const board = createBoardElement(boardID);
    boardContainer.append(board);

    const bottomRow = createPocketRowElements(boardID, "bottom");
    boardContainer.append(bottomRow);

    for (const side of ["top", "bottom"] as const) {
        const dropZone = document.createElement("div");
        dropZone.className = `player-seat-drop-zone player-seat-drop-zone-${side}`;
        dropZone.setAttribute("aria-hidden", "true");
        boardContainer.append(dropZone);
    }

    boardsArea.append(boardContainer);
}

// UI Update Functions - Players
export function updateUIAllPlayers(): void {
    for (let index = 0; index < gs.room.game.matches.length; index++)
        updateUIPlayers(index);
}

export function updateUIPlayers(boardID: number): void {
    const matchInstance = getMatchInstance(boardID);
    const isFlipped = getBoardFlipState(boardID);
    const { topPlayer, bottomPlayer, topColor, bottomColor } =
        getPlayerPositions(matchInstance, isFlipped);

    updateUIPlayerSlot(boardID, "top", topPlayer, topColor);
    updateUIPlayerSlot(boardID, "bottom", bottomPlayer, bottomColor);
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
    const playerInfo = document.querySelector(
        `#${side}-info-${boardID}`,
    ) as HTMLElement;
    const humanSeat = gs.room.kind !== "bot" || isHumanBotSeat(gs.room, boardID, color);
    const inLobby = gs.room.status === RoomStatus.LOBBY;
    const assigned = getMatchInstance(boardID).isPlayerAssigned(color);
    const ownSeat = player?.id === gs.player.id;

    playerInfo.classList.toggle(
        "open-player-seat",
        humanSeat && (!player || player.isBot) && inLobby,
    );
    playerInfo.dataset.color = String(color);
    playerInfo.classList.toggle(
        "own-player-seat",
        ownSeat && gs.room.kind !== "bot" && inLobby,
    );

    playerInfo.onclick = null;
    playerInfo.removeAttribute("aria-label");
    playerInfo.onkeydown = null;
    playerInfo.removeAttribute("role");
    playerInfo.removeAttribute("tabindex");
    const dropZone = playerInfo
        .closest(".match-container")
        ?.querySelector<HTMLElement>(`.player-seat-drop-zone-${side}`);
    if (dropZone) {
        dropZone.classList.remove("player-seat-drop-target");
        dropZone.ondragover = null;
        dropZone.ondragleave = null;
        dropZone.ondrop = null;
    }

    const canHostAssign =
        gs.room.hostID === gs.player.id && inLobby && humanSeat;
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
    if (ownSeat && gs.room.kind !== "bot" && inLobby) {
        playerInfo.onclick = leaveSeat;
    }
    if (playerInfo.onclick && !canClearAssignment) {
        playerInfo.onkeydown = (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                leaveSeat();
            }
        };
        playerInfo.setAttribute("role", "button");
        playerInfo.setAttribute("tabindex", "0");
    }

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
    lock.hidden = !assigned;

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
        const matchInstance = getMatchInstance(index);

        const isFlipped = getBoardFlipState(index);
        const whiteTime = getDisplayedTime(matchInstance, Color.WHITE);
        const blackTime = getDisplayedTime(matchInstance, Color.BLACK);

        updateTimeDisplay(
            index,
            "top",
            isFlipped ? whiteTime : blackTime,
            isFlipped ? Color.WHITE : Color.BLACK,
        );
        updateTimeDisplay(
            index,
            "bottom",
            isFlipped ? blackTime : whiteTime,
            isFlipped ? Color.BLACK : Color.WHITE,
        );
    }
}

function getDisplayedTime(match: Match, color: Color): number {
    if (!gs.room.game.config.timeShared)
        return color === Color.WHITE ? match.whiteTime : match.blackTime;

    return gs.room.game.getTeamTime(match.getTeam(color));
}

function updateTimeDisplay(
    boardID: number,
    position: "top" | "bottom",
    time: number,
    color: Color,
): void {
    const playerInfo = document.querySelector(
        `#${position}-info-${boardID}`,
    ) as HTMLElement;

    const timeDisplay = playerInfo.querySelector(
        ".player-time-display",
    ) as HTMLElement;
    const timeValue = timeDisplay.querySelector(".clock-value") as HTMLElement;
    const timeDifference = playerInfo.querySelector(
        ".player-time-difference",
    ) as HTMLElement;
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

    timeValue.textContent = formatTime(time);
    timeDifference.textContent = formatTeamTimeDifference(boardID, color, time);
    timeDisplay.classList.toggle("white-clock", color === Color.WHITE);
    timeDisplay.classList.toggle("black-clock", color === Color.BLACK);

    const playing =
        gs.room.status === RoomStatus.PLAYING &&
        color === getMatchInstance(boardID).chess.turn;
    timeDisplay.classList.toggle("active-clock", playing);
    playerInfo.classList.toggle("active-player", playing);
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

    if (gs.room.game.config.timeShared)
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
