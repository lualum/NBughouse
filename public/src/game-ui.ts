import { Color } from "@shared/chess";
import { RoomStatus } from "@shared/room";
import { getControlledBoardIDs, getPlayingBoardOrder } from "./board-order";
import {
    clearInitialGroupSnapPoint,
    clearPendingBoardNavigationScroll,
    focusInitialBoards,
    getBoardNavigationScale,
    hasBoardGalleryScroll,
    initBoardNavigation,
    isBoardNavigationAvailable,
    refreshBoardNavigationLayout,
    resetBoardNavigation,
    scrollBoards,
    scrollToNextOwnedBoard,
    setBoardNavigationLayout,
    setBoardNavigationPinHidden,
    setFollowMode,
    toggleFollowMode,
    updateBoardNavigationVisibility,
} from "./board-navigation";
import {
    areAnimationsDisabledByLowTime,
    clearLatestWinners,
    createMatchElements,
    setVisualFlipped,
    toggleVisualFlipped,
    updateUIAllGame,
} from "./match-ui";
import {
    endSidebarGameUI,
    showSidebarRoomElements,
    startSidebarGameUI,
} from "./sidebar-ui";
import { gs } from "./session";

export { updateBoardPin } from "./board-navigation";

let gridMode = false;
let boardLayoutObserver: ResizeObserver | undefined;
let layoutMatches: HTMLElement[] = [];
let layoutRoomStatus: RoomStatus | undefined;
const boardLayoutAnimations = new WeakMap<HTMLElement, Animation>();
const dualBoardSecondaryScale = 0.8;
const matchRatio = 8 / 10;

export function initGameControls(): void {
    initBoardNavigation({
        isGridMode: () => gridMode,
        setGridMode: enabled => setGridMode(enabled),
    });
    initBoardLayoutObserver();

    document
        .querySelector("#grid-toggle-btn")
        ?.addEventListener("click", toggleGridMode);
    document.addEventListener("keydown", (event: Event) => {
        if (document.querySelector<HTMLElement>("#game")?.inert) return;
        const keyEvent = event as KeyboardEvent;
        const target = keyEvent.target as HTMLElement;
        if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

        if (keyEvent.key === "x") {
            toggleVisualFlipped();
            updateUIAllGame();
        }
        if (keyEvent.key === "g" || keyEvent.key === "G") toggleGridMode();
        const key = keyEvent.key.toLowerCase();
        if (
            (key === "h" || key === "f") &&
            !keyEvent.ctrlKey && !keyEvent.metaKey && !keyEvent.altKey &&
            isBoardNavigationAvailable()
        ) {
            keyEvent.preventDefault();
            if (key === "h") scrollToNextOwnedBoard();
            else if (!keyEvent.repeat) toggleFollowMode();
        }

        if (
            keyEvent.key === "ArrowLeft" ||
            keyEvent.key === "a" ||
            keyEvent.key === "A"
        ) {
            keyEvent.preventDefault();
            scrollBoards(-1);
        } else if (
            keyEvent.key === "ArrowRight" ||
            keyEvent.key === "d" ||
            keyEvent.key === "D"
        ) {
            keyEvent.preventDefault();
            scrollBoards(1);
        }
    });
}

export function showRoomElements(): void {
    const gameScreen = document.querySelector("#game") as HTMLDivElement;
    if (gameScreen.inert) setFollowMode(false);
    gameScreen.inert = false;
    for (const screen of document.querySelectorAll(".screen"))
        screen.classList.add("hidden");
    gameScreen.classList.remove("hidden");

    showSidebarRoomElements();
    rebuildRoomBoardElements();
}

export function rebuildRoomBoardElements(): void {
    const boardsArea = document.querySelector("#game-area") as HTMLDivElement;
    layoutMatches = [];
    layoutRoomStatus = undefined;
    resetBoardNavigation();
    for (const container of boardsArea.querySelectorAll(".game-container"))
        container.remove();
    const matches = Array.from(boardsArea.querySelectorAll(".match-container"));
    for (let index = gs.room.game.matches.length; index < matches.length; index++)
        matches[index].remove();
    for (let index = matches.length; index < gs.room.game.matches.length; index++)
        createMatchElements(index);

    updateBoardNavigationVisibility(getTotalBoards());
    setGridMode(shouldForceGridMode(), true);
}

// MARK: Grid Mode UI

function getTotalBoards(): number {
    return gs.room?.game.matches.length ||
        document.querySelectorAll("#game-area .match-container").length || 1;
}

export function toggleGridMode(): void {
    if (shouldForceGridMode()) {
        setGridMode(true);
        return;
    }

    setGridMode(!gridMode);
}

function shouldForceGridMode(): boolean {
    return getTotalBoards() <= 2;
}

function setGridMode(enabled: boolean, forceLayout = false): void {
    if (!enabled && shouldForceGridMode()) enabled = true;
    if (gridMode === enabled && !forceLayout) return;

    gridMode = enabled;
    clearPendingBoardNavigationScroll();
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    const gridToggleButton = document.querySelector(
        "#grid-toggle-btn",
    ) as HTMLButtonElement;

    gameArea.classList.toggle("grid-mode", gridMode);
    gridToggleButton.setAttribute("aria-pressed", String(gridMode));
    for (const match of layoutMatches) boardLayoutAnimations.get(match)?.cancel();
    gameArea.style.gridTemplateColumns = "";
    updateBoardLayout();
}

function initBoardLayoutObserver(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;

    boardLayoutObserver?.disconnect();
    boardLayoutObserver = new ResizeObserver(() => updateBoardLayout());
    boardLayoutObserver.observe(gameArea);
}

function readPixelValue(value: string): number {
    const pixels = Number.parseFloat(value);
    return Number.isFinite(pixels) ? pixels : 0;
}

function setBoardSize(board: HTMLElement, width: number): void {
    board.style.width = `${width}px`;
    board.style.height = `${width / matchRatio}px`;
    board.style.setProperty("--board-size", `${width}px`);
    board.style.setProperty("--square-size", `${width / 8}px`);
}

export function updateBoardLayout(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    const matchesByID = Array.from(
        gameArea.querySelectorAll<HTMLElement>(".match-container"),
    );
    const boardCount = matchesByID.length;
    const roomMatches = gs.room?.game.matches ?? [];
    const playerID = gs.player?.id;
    const controlledBoardIDs = getControlledBoardIDs(roomMatches, playerID);
    const hidePin = boardCount < 3 || controlledBoardIDs.length === 0;
    setBoardNavigationPinHidden(hidePin);
    if (boardCount === 0) {
        setBoardNavigationLayout([], gs.room?.status);
        refreshBoardNavigationLayout([], 0, 0, 0, 0, gridMode, getTotalBoards());
        return;
    }

    const status = gs.room?.status;
    const playing = status === RoomStatus.PLAYING;
    const finished = gs.room?.hasFinishedGame;
    const useDualBoardUI = boardCount === 2;

    const style = getComputedStyle(gameArea);
    const paddingLeft = readPixelValue(style.paddingLeft);
    const paddingRight = readPixelValue(style.paddingRight);
    const availableWidth = gameArea.clientWidth - paddingLeft - paddingRight;
    const availableHeight =
        gameArea.clientHeight -
        readPixelValue(style.paddingTop) -
        readPixelValue(style.paddingBottom);
    const columnGap = readPixelValue(style.columnGap);
    const rowGap = readPixelValue(style.rowGap);
    const plaqueHeightBoardRatio = readPixelValue(
        style.getPropertyValue("--plaque-height-board-ratio"),
    );

    // The match itself is 8 squares wide by 10 high. The two
    // externally positioned player plaques are also part of its visual height.
    const visualRatio = 8 / (10 + plaqueHeightBoardRatio * 16);

    let columnCount = boardCount;
    let gridWidth = 0;
    if (gridMode && !useDualBoardUI) {
        columnCount = 1;
        for (let columns = 1; columns <= boardCount; columns++) {
            const rows = Math.ceil(boardCount / columns);
            const width = Math.min(
                (availableWidth - columnGap * (columns - 1)) / columns,
                ((availableHeight - rowGap * (rows - 1)) * visualRatio) / rows,
            );
            if (width > gridWidth) {
                gridWidth = width;
                columnCount = columns;
            }
        }
    }

    let matches = matchesByID;
    if (finished && layoutMatches.length === boardCount) {
        // Keep each finished position where the player last saw it.
        matches = layoutMatches;
    } else if (playing || finished) {
        matches = getPlayingBoardOrder(roomMatches, controlledBoardIDs, playerID, columnCount)
            .map((id) => matchesByID[id]);
    }
    const statusChanged = layoutRoomStatus !== status;
    const orderChanged = matches.some((match, index) => match !== layoutMatches[index]);
    const startingPlay = statusChanged && playing && layoutRoomStatus !== undefined;
    const shouldFocus = layoutMatches.length === 0 || startingPlay || (playing && orderChanged);
    const layoutChanged = statusChanged || orderChanged ||
        gameArea.classList.contains("dual-board-ui") !== useDualBoardUI;
    const previousBounds = layoutChanged && layoutMatches.length === boardCount &&
        (gridMode || !hasBoardGalleryScroll()) &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
        !areAnimationsDisabledByLowTime()
        ? layoutMatches.map((match) => match.getBoundingClientRect())
        : [];
    if (layoutChanged)
        for (const match of layoutMatches) boardLayoutAnimations.get(match)?.cancel();

    layoutMatches = matches;
    layoutRoomStatus = status;
    setBoardNavigationLayout(layoutMatches, layoutRoomStatus);
    gameArea.classList.toggle("dual-board-ui", useDualBoardUI);
    for (const [index, match] of matches.entries()) match.style.order = String(index);
    gameArea.style.gridTemplateColumns = gridMode
        ? `repeat(${columnCount}, max-content)`
        : "";

    if (!gridMode) {
        const width = Math.max(0, Math.min(availableWidth, availableHeight * visualRatio));
        for (const match of matches) setBoardSize(match, width);
        refreshBoardNavigationLayout(matches, width, columnGap, paddingLeft, paddingRight,
            gridMode, getTotalBoards());
        if (shouldFocus) focusInitialBoards(controlledBoardIDs, startingPlay, gridMode);
        if (!hasBoardGalleryScroll()) animateBoardLayout(matches, previousBounds);
        return;
    }

    if (useDualBoardUI) {
        // Only emphasize a board when this player controls exactly one of
        // them. Spectators control neither board, so both boards should get
        // the same amount of space.
        const secondaryScale = gs.settings.dualBoardUI && controlledBoardIDs.length === 1
            ? dualBoardSecondaryScale
            : 1;
        const normalWidth = Math.max(
            0,
            Math.min(
                (availableWidth - columnGap) / (1 + secondaryScale),
                availableHeight * visualRatio,
            ),
        );

        setBoardSize(matches[0], normalWidth);
        setBoardSize(matches[1], normalWidth * secondaryScale);
    } else {
        for (const match of matches) setBoardSize(match, gridWidth);
    }

    if (startingPlay) clearInitialGroupSnapPoint();
    animateBoardLayout(matches, previousBounds);
    refreshBoardNavigationLayout(matches, 0, 0, 0, 0, gridMode, getTotalBoards());
}

function animateBoardLayout(matches: HTMLElement[], previousBounds: DOMRect[]): void {
    if (areAnimationsDisabledByLowTime()) return;

    // Use the old bounds of each display slot so board identities can swap immediately.
    for (const [index, before] of previousBounds.entries()) {
        const element = matches[index];
        const after = element.getBoundingClientRect();
        if (!before.width || !before.height || !after.width || !after.height)
            continue;

        const scale = before.width / after.width;
        const zoom = gridMode ? 1 : getBoardNavigationScale(index);
        const left = (before.left - after.left) / zoom;
        const top = (before.top - after.top) / zoom;
        if (Math.abs(before.width - after.width) < 0.5 && Math.abs(left) < 0.5 && Math.abs(top) < 0.5)
            continue;

        const animation = element.animate(
            [
                {
                    transformOrigin: "top left",
                    transform: `translate(${left}px, ${top}px) scale(${scale})`,
                },
                { transformOrigin: "top left", transform: "none" },
            ],
            { duration: 500, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
        boardLayoutAnimations.set(element, animation);
    }
}

// MARK: Start/End Game UI

export function startGameUI(): void {
    clearLatestWinners();
    startSidebarGameUI();
    setFollowMode(gs.settings.autoFollow);

    let topBottomDelta = 0;
    for (const match of gs.room.game.matches) {
        const playerIsTop =
            match.getPlayer(match.flipped ? Color.WHITE : Color.BLACK)?.id ===
            gs.player.id;
        const playerIsBottom =
            match.getPlayer(match.flipped ? Color.BLACK : Color.WHITE)?.id ===
            gs.player.id;
        topBottomDelta += (playerIsTop ? 1 : 0) - (playerIsBottom ? 1 : 0);
    }

    setVisualFlipped(topBottomDelta > 0);
    updateUIAllGame();
    updateBoardLayout();
}

export function endGameUI(): void {
    endSidebarGameUI();
    updateUIAllGame();
    updateBoardLayout();
}
