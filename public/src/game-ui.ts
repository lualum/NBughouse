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
        if (
            target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable
        ) return;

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
    let matches = Array.from(boardsArea.querySelectorAll<HTMLElement>(".match-container"));
    const simulMode = String(Boolean(gs.room.game.config.simultaneousExhibition));
    if (matches.some((match) =>
        match.dataset.simulMode !== simulMode ||
        (simulMode === "true" && match.dataset.simulPanelVersion !== "4")
    )) {
        for (const match of matches) match.remove();
        matches = [];
    }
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
    cancelBoardLayoutAnimations();
    updateBoardLayout();
}

function initBoardLayoutObserver(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;

    boardLayoutObserver?.disconnect();
    boardLayoutObserver = new ResizeObserver(() => {
        cancelBoardLayoutAnimations();
        updateBoardLayout();
    });
    boardLayoutObserver.observe(gameArea, { box: "border-box" });
}

function cancelBoardLayoutAnimations(): void {
    for (const match of layoutMatches) boardLayoutAnimations.get(match)?.cancel();
}

function readPixelValue(value: string): number {
    const pixels = Number.parseFloat(value);
    return Number.isFinite(pixels) ? pixels : 0;
}

function setBoardSize(
    board: HTMLElement,
    width: number,
    boardRatio = matchRatio,
    matchWidthRatio = 1,
): void {
    board.style.width = `${width / matchWidthRatio}px`;
    board.style.height = `${width / boardRatio}px`;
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
    const simultaneousExhibition = Boolean(
        gs.room?.game.config.simultaneousExhibition,
    );

    const style = getComputedStyle(gameArea);
    const paddingLeft = readPixelValue(style.paddingLeft);
    const paddingRight = readPixelValue(style.paddingRight);
    const paddingTop = readPixelValue(style.paddingTop);
    const paddingBottom = readPixelValue(style.paddingBottom);
    const borderLeft = readPixelValue(style.borderLeftWidth);
    const borderRight = readPixelValue(style.borderRightWidth);
    const borderTop = readPixelValue(style.borderTopWidth);
    const borderBottom = readPixelValue(style.borderBottomWidth);
    const areaBounds = gameArea.getBoundingClientRect();
    const availableWidth =
        areaBounds.width - paddingLeft - paddingRight - borderLeft - borderRight;
    const availableHeight =
        areaBounds.height - paddingTop - paddingBottom - borderTop - borderBottom;
    const columnGap = readPixelValue(style.columnGap);
    const rowGap = readPixelValue(style.rowGap);
    const plaqueHeightBoardRatio = readPixelValue(
        style.getPropertyValue("--plaque-height-board-ratio"),
    );
    const pocketHeightBoardRatio = readPixelValue(
        style.getPropertyValue("--pocket-height-board-ratio"),
    ) || 1;

    // Include both pocket rows and any external player plaques in the fit.
    const matchWidthRatio = simultaneousExhibition ? 8 / 10 : 1;
    const boardRatio = simultaneousExhibition
        ? 1
        : 8 / (8 + pocketHeightBoardRatio * 2);
    const visualRatio = simultaneousExhibition
        ? 1
        : 8 / (8 + pocketHeightBoardRatio * 2 + plaqueHeightBoardRatio * 16);

    let columnCount = boardCount;
    let rowCount = 1;
    let gridWidth = 0;
    if (gridMode && !useDualBoardUI) {
        columnCount = 1;
        rowCount = boardCount;
        for (let rows = 1; rows <= boardCount; rows++) {
            const columns = Math.ceil(boardCount / rows);
            const width = Math.min(
                ((availableWidth - columnGap * (columns - 1)) * matchWidthRatio) /
                    columns,
                ((availableHeight - rowGap * (rows - 1)) * visualRatio) / rows,
            );
            if (width > gridWidth) {
                gridWidth = width;
                columnCount = columns;
                rowCount = rows;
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
    cancelBoardLayoutAnimations();

    layoutMatches = matches;
    layoutRoomStatus = status;
    setBoardNavigationLayout(layoutMatches, layoutRoomStatus);
    gameArea.classList.toggle("dual-board-ui", useDualBoardUI);
    for (const [index, match] of matches.entries()) match.style.order = String(index);

    if (gridMode) {
        if (useDualBoardUI) {
            columnCount = 2;
            rowCount = 1;
        }
        gameArea.style.gridTemplateColumns = `repeat(${columnCount}, max-content)`;
        gameArea.style.gridTemplateRows = `repeat(${rowCount}, max-content)`;
        let boardIndex = 0;
        for (let row = 0; row < rowCount; row++) {
            const boardsInRow = Math.floor(boardCount / rowCount) +
                (row < boardCount % rowCount ? 1 : 0);
            const rowStart = boardIndex;
            for (let column = 0; column < boardsInRow; column++) {
                const match = matches[boardIndex++];
                if (!match) continue;
                match.style.gridRow = String(row + 1);
                match.style.gridColumn = String(column + 1);
            }
            // Distribute boards as evenly as possible across rows and center
            // the shorter rows within the widest row.
            const offset = Math.floor((columnCount - boardsInRow) / 2);
            for (let index = rowStart; index < boardIndex; index++) {
                const match = matches[index];
                if (match) match.style.gridColumn = String(offset + index - rowStart + 1);
            }
        }
    } else {
        gameArea.style.gridTemplateColumns = "";
        gameArea.style.gridTemplateRows = "";
        for (const match of matches) {
            match.style.gridRow = "";
            match.style.gridColumn = "";
        }
    }

    if (!gridMode) {
        const width = Math.max(
            0,
            Math.min(availableWidth * matchWidthRatio, availableHeight * visualRatio),
        );
        for (const match of matches)
            setBoardSize(match, width, boardRatio, matchWidthRatio);
        refreshBoardNavigationLayout(
            matches,
            width / matchWidthRatio,
            columnGap,
            paddingLeft,
            paddingRight,
            gridMode,
            getTotalBoards(),
        );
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
                ((availableWidth - columnGap) * matchWidthRatio) /
                    (1 + secondaryScale),
                availableHeight * visualRatio,
            ),
        );

        setBoardSize(matches[0], normalWidth, boardRatio, matchWidthRatio);
        setBoardSize(
            matches[1],
            normalWidth * secondaryScale,
            boardRatio,
            matchWidthRatio,
        );
    } else {
        for (const match of matches)
            setBoardSize(match, gridWidth, boardRatio, matchWidthRatio);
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
