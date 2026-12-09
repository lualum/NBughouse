import { Color } from "@shared/chess";
import { RoomStatus } from "@shared/room";
import { getControlledBoardIDs, getPlayingBoardOrder } from "./board-order";
import {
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

let gridMode = false;
let followMode = false;
let previousTurnBoardIDs: number[] = [];
let pinClickTimeout: number | undefined;
let boardLayoutObserver: ResizeObserver | undefined;
let layoutMatches: HTMLElement[] = [];
let layoutRoomStatus: RoomStatus | undefined;
let initialBoardGroup: { firstIndex: number; lastIndex: number; marker: HTMLElement } | undefined;
let scrollControls: {
    area: HTMLDivElement;
    left: HTMLButtonElement;
    right: HTMLButtonElement;
    pin: HTMLButtonElement;
    focusedBoard: HTMLElement;
    total: HTMLElement;
};
let scrollBoardsLayout: {
    element: HTMLElement;
    marker: HTMLElement;
    snapLeft: number;
    scale: number;
}[] = [];
let scrollBoardWidth = 0;
let scrollBoardGap = 0;
let scrollBoardMargin = 0;
let scrollViewportWidth = 0;
let maxScrollLeft = 0;
let navigationTolerance = 0;
let stationaryBoardIndex = 0;
let pendingScrollBoardIndex: number | undefined;
const boardLayoutAnimations = new WeakMap<HTMLElement, Animation>();
const dualBoardSecondaryScale = 0.8;
const gallerySecondaryScale = 0.8;
const matchRatio = 8 / 10;
const scrollTolerance = 1;
const pinDoubleClickDelay = 300;

export function initGameControls(): void {
    initScrollControls();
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
            !scrollControls.pin.classList.contains("hidden")
        ) {
            keyEvent.preventDefault();
            if (key === "h") scrollToNextOwnedBoard();
            else if (!keyEvent.repeat) setFollowMode(!followMode);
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
    previousTurnBoardIDs = [];
    pendingScrollBoardIndex = undefined;
    stationaryBoardIndex = 0;
    clearInitialGroupSnapPoint();
    for (const container of boardsArea.querySelectorAll(".game-container"))
        container.remove();
    const matches = Array.from(boardsArea.querySelectorAll(".match-container"));
    for (let index = gs.room.game.matches.length; index < matches.length; index++)
        matches[index].remove();
    for (let index = matches.length; index < gs.room.game.matches.length; index++)
        createMatchElements(index);

    updateBoardNavigationVisibility();
    setGridMode(shouldForceGridMode(), true);
}

// MARK: Scrolling UI

function getTotalBoards(): number {
    return gs.room?.game.matches.length ||
        document.querySelectorAll("#game-area .match-container").length || 1;
}

function updateBoardNavigationVisibility(): void {
    const controls = document.querySelector(".scroll-controls") as HTMLElement;
    controls?.classList.toggle("hidden", getTotalBoards() < 3);
}

function clampScrollLeft(left: number): number {
    return Math.max(0, Math.min(left, maxScrollLeft));
}

function getNavigationPosition(): number {
    if (!maxScrollLeft) return stationaryBoardIndex;
    // Count each input from the requested board while the viewport catches up.
    return scrollBoardsLayout[pendingScrollBoardIndex ?? -1]?.snapLeft ??
        clampScrollLeft(scrollControls.area.scrollLeft);
}

function getBoardPosition(index: number): number {
    return maxScrollLeft ? scrollBoardsLayout[index].snapLeft : index;
}

function scrollBoards(direction: number): void {
    if (gridMode) return;

    const position = getNavigationPosition();
    const start = direction < 0 ? scrollBoardsLayout.length - 1 : 0;
    for (let index = start; index >= 0 && index < scrollBoardsLayout.length; index += direction) {
        if ((getBoardPosition(index) - position) * direction <= navigationTolerance) continue;
        scrollToBoard(index);
        break;
    }
}

function scrollToBoard(index: number): void {
    const { area } = scrollControls;
    stationaryBoardIndex = index;
    const left = scrollBoardsLayout[index].snapLeft;
    // Returning to the current position can cancel a scroll without firing scrollend.
    pendingScrollBoardIndex = Math.abs(left - area.scrollLeft) > navigationTolerance ? index : undefined;
    area.scrollTo({
        left,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    updateScrollButtons();
}

function scrollToNextOwnedBoard(): void {
    if (scrollControls.pin.classList.contains("hidden")) return;
    const turnBoardIDs = getTurnBoardIDs();
    const boardIDs = turnBoardIDs.length ? turnBoardIDs :
        getControlledBoardIDs(gs.room?.game.matches ?? [], gs.player?.id);
    scrollToNextBoard(boardIDs);
}

function scrollToNextBoard(boardIDs: number[], afterIndex?: number): void {
    const indices = getBoardIndices(layoutMatches, boardIDs);
    if (indices.length === 0) return;

    const wasGridMode = gridMode;
    if (wasGridMode) setGridMode(false);

    const position = getNavigationPosition();
    const nextIndex = indices.find((index) => afterIndex !== undefined
        ? index > afterIndex
        : !wasGridMode && getBoardPosition(index) > position + navigationTolerance,
    ) ?? indices[0];

    clearInitialGroupSnapPoint();
    scrollToBoard(nextIndex);
}

function getTurnBoardIDs(): number[] {
    if (gs.room?.status !== RoomStatus.PLAYING || !gs.player) return [];

    const { game } = gs.room;
    const playerID = gs.player.id;
    if (game.getMoveRules().turnless) return getControlledBoardIDs(game.matches, playerID);
    return game.matches.flatMap((match, boardID) =>
        match.getPlayer(match.chess.turn)?.id === playerID ? [boardID] : [],
    );
}

function setFollowMode(enabled: boolean): void {
    window.clearTimeout(pinClickTimeout);
    if (enabled && gs.room?.game.getMoveRules().turnless) return;
    followMode = enabled;
    scrollControls.pin.setAttribute("aria-pressed", String(enabled));
    updateBoardPin();
}

export function updateBoardPin(completedMoveBoardID?: number): void {
    const turnBoardIDs = getTurnBoardIDs();
    const hadTurnBefore = previousTurnBoardIDs.length > 0;
    const newlyAvailableBoardIDs = turnBoardIDs.filter((boardID) => !previousTurnBoardIDs.includes(boardID));
    previousTurnBoardIDs = turnBoardIDs;
    const { pin } = scrollControls;
    const canFollowTurns = gs.room?.status === RoomStatus.PLAYING && !gs.room.game.getMoveRules().turnless;
    if (!canFollowTurns && followMode) {
        followMode = false;
        pin.setAttribute("aria-pressed", "false");
    }
    const hasTurn = turnBoardIDs.length > 0;
    pin.classList.toggle("has-turn", hasTurn);
    const jump = hasTurn ? "Jump to a board where it’s your turn [H]" : "Jump to your board [H]";
    pin.title = followMode ? `Follow mode on. Click or press F to turn off. ${jump}`
        : canFollowTurns ? `${jump}. Double-click or press F to follow your turns.` : jump;

    if (!followMode || !canFollowTurns || pin.classList.contains("hidden")) return;
    if (completedMoveBoardID !== undefined) {
        const movedIndex = layoutMatches.findIndex((match) => Number(match.dataset.boardID) === completedMoveBoardID);
        scrollToNextBoard(turnBoardIDs.filter((boardID) => boardID !== completedMoveBoardID), movedIndex);
    } else if (!hadTurnBefore && newlyAvailableBoardIDs.length > 0) {
        scrollToNextBoard(newlyAvailableBoardIDs);
    }
}

function clearInitialGroupSnapPoint(): void {
    initialBoardGroup?.marker.remove();
    initialBoardGroup = undefined;
}

function getFocusedBoardCenter(index: number): number {
    const pitch = scrollBoardWidth * gallerySecondaryScale + scrollBoardGap;
    return scrollBoardMargin + pitch * index + scrollBoardWidth / 2;
}

function positionInitialGroupSnapPoint(): number {
    if (!initialBoardGroup) return 0;

    const { firstIndex, lastIndex, marker } = initialBoardGroup;
    const center = (getFocusedBoardCenter(firstIndex) + getFocusedBoardCenter(lastIndex)) / 2;
    marker.style.left = `${center}px`;
    return clampScrollLeft(center - scrollViewportWidth / 2);
}

function getBoardIndices(matches: HTMLElement[], boardIDs: number[]): number[] {
    return matches.flatMap((match, index) =>
        boardIDs.includes(Number(match.dataset.boardID)) ? [index] : [],
    );
}

function focusInitialBoards(controlledBoardIDs: number[], slide: boolean): void {
    if (gridMode) return;

    const { area } = scrollControls;
    if (scrollBoardsLayout.length === 0) return;

    pendingScrollBoardIndex = undefined;
    const controlledIndices = getBoardIndices(layoutMatches, controlledBoardIDs);
    const firstIndex = controlledIndices[0] ?? 0;
    let lastIndex = firstIndex;
    if (layoutRoomStatus !== RoomStatus.PLAYING) {
        while (controlledIndices.includes(lastIndex + 1)) lastIndex++;
    }

    if (slide && maxScrollLeft) {
        const target = scrollBoardsLayout[firstIndex].snapLeft;
        // Keep the current snap point available while the gallery leaves it.
        if (Math.abs(target - area.scrollLeft) <= navigationTolerance) clearInitialGroupSnapPoint();
        scrollToBoard(firstIndex);
        return;
    }

    clearInitialGroupSnapPoint();
    stationaryBoardIndex = firstIndex;
    if (firstIndex === lastIndex || !maxScrollLeft) {
        area.scrollLeft = scrollBoardsLayout[firstIndex].snapLeft;
    } else {
        // Include the starting group's midpoint in the native snap positions.
        const marker = document.createElement("span");
        marker.className = "initial-board-group-snap-point";
        marker.setAttribute("aria-hidden", "true");
        area.append(marker);
        initialBoardGroup = { firstIndex, lastIndex, marker };
        area.scrollLeft = positionInitialGroupSnapPoint();
    }

    updateScrollButtons();
}

function refreshScrollLayout(
    matches: HTMLElement[],
    width = 0,
    gap = 0,
    paddingLeft = 0,
    paddingRight = 0,
): void {
    const { area, total } = scrollControls;
    if (gridMode || matches.length === 0) {
        for (const { element, marker } of scrollBoardsLayout) {
            element.style.removeProperty("--gallery-scale");
            marker.remove();
        }
        scrollBoardsLayout = [];
        scrollViewportWidth = 0;
        maxScrollLeft = 0;
        navigationTolerance = 0;
    } else {
        scrollBoardWidth = width;
        scrollBoardGap = gap;
        scrollBoardMargin = paddingLeft;
        scrollViewportWidth = area.clientWidth;
        const lastIndex = matches.length - 1;
        // The two boards sharing focus always use one full board's worth of growth.
        const contentWidth = getFocusedBoardCenter(lastIndex) + width / 2 + paddingRight;
        maxScrollLeft = Math.max(0, Math.round(contentWidth) - scrollViewportWidth);
        navigationTolerance = Math.min(scrollTolerance, maxScrollLeft / matches.length / 2);
        const centeredLeft = (index: number) =>
            getFocusedBoardCenter(index) - scrollViewportWidth / 2;
        // On wide viewports, centered stops can overlap the edge stops.
        const spreadStops = maxScrollLeft > 0 && lastIndex > 1 &&
            (centeredLeft(1) <= scrollTolerance ||
                centeredLeft(lastIndex - 1) >= maxScrollLeft - scrollTolerance);
        for (const { marker } of scrollBoardsLayout.slice(matches.length)) marker.remove();
        // Snap to fixed positions even while resizing the boards changes their edges.
        scrollBoardsLayout = matches.map((element, index) => {
            let marker = scrollBoardsLayout[index]?.marker;
            if (!marker) {
                marker = document.createElement("span");
                marker.className = "gallery-board-snap-point";
                marker.setAttribute("aria-hidden", "true");
                area.append(marker);
            }
            const snapLeft = spreadStops ? maxScrollLeft * index / lastIndex
                : clampScrollLeft(centeredLeft(index));
            marker.style.left = `${snapLeft}px`;
            return { element, marker, snapLeft, scale: 0 };
        });
        positionInitialGroupSnapPoint();
    }
    const count = getTotalBoards().toString();
    if (total.textContent !== count) total.textContent = count;
    updateScrollButtons();
}

function updateScrollButtons(): void {
    const { area, left, right, focusedBoard } = scrollControls;
    const viewportLeft = clampScrollLeft(area.scrollLeft);
    const scalePosition = scrollBoardsLayout.find(
        ({ snapLeft }) => Math.abs(viewportLeft - snapLeft) <= navigationTolerance,
    )?.snapLeft ?? viewportLeft;
    const position = getNavigationPosition();
    const lastIndex = scrollBoardsLayout.length - 1;
    const atStart = lastIndex < 0 || position <= navigationTolerance;
    const atEnd = position >= (maxScrollLeft || lastIndex) - navigationTolerance;
    if (left.disabled !== atStart) left.disabled = atStart;
    if (right.disabled !== atEnd) right.disabled = atEnd;

    let focusedIndex = 0;
    let highestFocus = 0;
    for (let index = 0; index < scrollBoardsLayout.length; index++) {
        const board = scrollBoardsLayout[index];
        const neighbor = scrollBoardsLayout[index + (scalePosition < board.snapLeft ? -1 : 1)];
        const distance = Math.abs(scalePosition - board.snapLeft);
        const interval = neighbor ? Math.abs(neighbor.snapLeft - board.snapLeft) : 0;
        const isFocused = maxScrollLeft ? distance === 0 : index === stationaryBoardIndex;
        const focus = isFocused ? 1 : maxScrollLeft && interval ? Math.max(0, 1 - distance / interval) : 0;
        if (focus > highestFocus) {
            focusedIndex = index;
            highestFocus = focus;
        }
        const scale = gallerySecondaryScale + (1 - gallerySecondaryScale) * focus;
        if (board.scale !== scale) {
            board.scale = scale;
            board.element.style.setProperty("--gallery-scale", String(scale));
        }
    }
    let label = gridMode ? "[All]" : "_";
    if (lastIndex >= 0) label = String(focusedIndex + 1);
    if (focusedBoard.textContent !== label) focusedBoard.textContent = label;
}

function initScrollControls(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    scrollControls = {
        area: gameArea,
        left: document.querySelector("#scrollLeft") as HTMLButtonElement,
        right: document.querySelector("#scrollRight") as HTMLButtonElement,
        pin: document.querySelector("#next-owned-board-btn") as HTMLButtonElement,
        focusedBoard: document.querySelector("#focusedBoard") as HTMLElement,
        total: document.querySelector("#totalBoards") as HTMLElement,
    };
    scrollControls.left.onclick = () => scrollBoards(-1);
    scrollControls.right.onclick = () => scrollBoards(1);
    const activatePin = () => {
        if (followMode) setFollowMode(false);
        else scrollToNextOwnedBoard();
    };
    scrollControls.pin.onclick = (event) => {
        if (event.detail === 0) activatePin();
        else if (event.detail === 1) {
            // Give a double-click time to enable follow mode without jumping first.
            window.clearTimeout(pinClickTimeout);
            pinClickTimeout = window.setTimeout(activatePin, pinDoubleClickDelay);
        }
    };
    scrollControls.pin.ondblclick = () => setFollowMode(true);

    gameArea.onscroll = updateScrollButtons;
    gameArea.onscrollend = () => {
        pendingScrollBoardIndex = undefined;
        updateScrollButtons();
        if (gridMode || !initialBoardGroup) return;

        const markerLeft = positionInitialGroupSnapPoint();
        if (Math.abs(markerLeft - gameArea.scrollLeft) > scrollTolerance) clearInitialGroupSnapPoint();
    };

    refreshScrollLayout([]);
}

// MARK: Grid Mode UI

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
    if (gridMode === enabled && !forceLayout) return;

    gridMode = enabled;
    pendingScrollBoardIndex = undefined;
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    const gridToggleButton = document.querySelector(
        "#grid-toggle-btn",
    ) as HTMLButtonElement;

    gameArea.classList.toggle("grid-mode", gridMode);
    gridToggleButton.setAttribute("aria-pressed", String(gridMode));
    for (const match of layoutMatches) boardLayoutAnimations.get(match)?.cancel();
    if (!gridMode) gameArea.style.gridTemplateColumns = "";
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
    scrollControls.pin.classList.toggle("hidden", hidePin);
    if (hidePin && followMode) setFollowMode(false);
    else updateBoardPin();
    if (boardCount === 0) {
        refreshScrollLayout([]);
        return;
    }

    const status = gs.room?.status;
    const playing = status === RoomStatus.PLAYING;
    const finished = gs.room?.hasFinishedGame;
    const useDualBoardUI = boardCount === 2 && playing && gs.settings.dualBoardUI;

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
        (gridMode || !maxScrollLeft) &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? layoutMatches.map((match) => match.getBoundingClientRect())
        : [];
    if (layoutChanged)
        for (const match of layoutMatches) boardLayoutAnimations.get(match)?.cancel();

    layoutMatches = matches;
    layoutRoomStatus = status;
    gameArea.classList.toggle("dual-board-ui", useDualBoardUI);
    for (const [index, match] of matches.entries()) match.style.order = String(index);

    if (!gridMode) {
        const width = Math.max(0, Math.min(availableWidth, availableHeight * visualRatio));
        for (const match of matches) setBoardSize(match, width);
        refreshScrollLayout(matches, width, columnGap, paddingLeft, paddingRight);
        if (shouldFocus) focusInitialBoards(controlledBoardIDs, startingPlay);
        if (!maxScrollLeft) animateBoardLayout(matches, previousBounds);
        return;
    }

    if (useDualBoardUI) {
        // Only emphasize a board when this player controls exactly one of
        // them. Spectators control neither board, so both boards should get
        // the same amount of space.
        const secondaryScale = controlledBoardIDs.length === 1 ? dualBoardSecondaryScale : 1;
        const normalWidth = Math.max(
            0,
            Math.min(
                (availableWidth - columnGap) / (1 + secondaryScale),
                availableHeight * visualRatio,
            ),
        );

        gameArea.style.gridTemplateColumns = "auto auto";
        setBoardSize(matches[0], normalWidth);
        setBoardSize(matches[1], normalWidth * secondaryScale);
    } else {
        gameArea.style.gridTemplateColumns = `repeat(${columnCount}, auto)`;
        for (const match of matches) setBoardSize(match, gridWidth);
    }

    if (startingPlay) clearInitialGroupSnapPoint();
    animateBoardLayout(matches, previousBounds);
    refreshScrollLayout(matches);
}

function animateBoardLayout(matches: HTMLElement[], previousBounds: DOMRect[]): void {
    // Use the old bounds of each display slot so board identities can swap immediately.
    for (const [index, before] of previousBounds.entries()) {
        const element = matches[index];
        const after = element.getBoundingClientRect();
        if (!before.width || !before.height || !after.width || !after.height)
            continue;

        const scale = before.width / after.width;
        const zoom = gridMode ? 1 : scrollBoardsLayout[index].scale;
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
