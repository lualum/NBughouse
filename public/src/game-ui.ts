import { Color } from "@shared/chess";
import { RoomStatus } from "@shared/room";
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
let boardLayoutObserver: ResizeObserver | undefined;
let dualBoardPrimaryID: number | undefined;
let initialBoardGroup: { firstID: number; lastID: number; marker: HTMLElement } | undefined;
let scrollControls: {
    area: HTMLDivElement;
    left: HTMLButtonElement;
    right: HTMLButtonElement;
    pin: HTMLButtonElement;
    range: HTMLElement;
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
let stationaryBoardID = 0;
let pendingScrollBoardID: number | undefined;
const boardLayoutAnimations = new WeakMap<HTMLElement, Animation>();
const dualBoardSecondaryScale = 0.8;
const gallerySecondaryScale = 0.8;
const matchRatio = 8 / 10;
const scrollTolerance = 1;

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
        if (
            keyEvent.key.toLowerCase() === "h" &&
            !keyEvent.ctrlKey && !keyEvent.metaKey && !keyEvent.altKey &&
            !scrollControls.pin.classList.contains("hidden")
        ) {
            keyEvent.preventDefault();
            scrollControls.pin.click();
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
    gameScreen.inert = false;
    for (const screen of document.querySelectorAll(".screen"))
        screen.classList.add("hidden");
    gameScreen.classList.remove("hidden");

    showSidebarRoomElements();
    rebuildRoomBoardElements();
}

export function rebuildRoomBoardElements(): void {
    const boardsArea = document.querySelector("#game-area") as HTMLDivElement;
    dualBoardPrimaryID = undefined;
    pendingScrollBoardID = undefined;
    stationaryBoardID = 0;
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
    if (!maxScrollLeft) return stationaryBoardID;
    // Count each input from the requested board while the viewport catches up.
    return scrollBoardsLayout[pendingScrollBoardID ?? -1]?.snapLeft ??
        clampScrollLeft(scrollControls.area.scrollLeft);
}

function getBoardPosition(boardID: number): number {
    return maxScrollLeft ? scrollBoardsLayout[boardID].snapLeft : boardID;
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

function scrollToBoard(boardID: number): void {
    const { area } = scrollControls;
    stationaryBoardID = boardID;
    const left = scrollBoardsLayout[boardID].snapLeft;
    // Returning to the current position can cancel a scroll without firing scrollend.
    pendingScrollBoardID = Math.abs(left - area.scrollLeft) > navigationTolerance ? boardID : undefined;
    area.scrollTo({
        left,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    updateScrollButtons();
}

function scrollToNextOwnedBoard(): void {
    const ownedBoardIDs = getControlledBoardIDs();
    if (ownedBoardIDs.length === 0) return;

    const wasGridMode = gridMode;
    if (wasGridMode) setGridMode(false);

    const position = getNavigationPosition();
    const nextBoardID = ownedBoardIDs.find((boardID) =>
        !wasGridMode && scrollBoardsLayout[boardID] &&
        getBoardPosition(boardID) > position + navigationTolerance,
    ) ?? ownedBoardIDs[0];
    if (!scrollBoardsLayout[nextBoardID]) return;

    clearInitialGroupSnapPoint();
    scrollToBoard(nextBoardID);
}

function clearInitialGroupSnapPoint(): void {
    initialBoardGroup?.marker.remove();
    initialBoardGroup = undefined;
}

function getFocusedBoardCenter(boardID: number): number {
    const pitch = scrollBoardWidth * gallerySecondaryScale + scrollBoardGap;
    return scrollBoardMargin + pitch * boardID + scrollBoardWidth / 2;
}

function positionInitialGroupSnapPoint(): number {
    if (!initialBoardGroup) return 0;

    const { firstID, lastID, marker } = initialBoardGroup;
    const center = (getFocusedBoardCenter(firstID) + getFocusedBoardCenter(lastID)) / 2;
    marker.style.left = `${center}px`;
    return clampScrollLeft(center - scrollViewportWidth / 2);
}

export function focusInitialBoards(): void {
    if (gridMode) return;

    const { area } = scrollControls;
    if (scrollBoardsLayout.length === 0) return;

    pendingScrollBoardID = undefined;
    const controlledBoardIDs = getControlledBoardIDs();
    const firstBoardID = controlledBoardIDs[0] ?? 0;
    let lastBoardID = firstBoardID;
    while (controlledBoardIDs.includes(lastBoardID + 1)) lastBoardID++;

    clearInitialGroupSnapPoint();
    stationaryBoardID = firstBoardID;
    if (firstBoardID === lastBoardID || !maxScrollLeft) {
        area.scrollLeft = scrollBoardsLayout[firstBoardID].snapLeft;
    } else {
        // Include the starting group's midpoint in the native snap positions.
        const marker = document.createElement("span");
        marker.className = "initial-board-group-snap-point";
        marker.setAttribute("aria-hidden", "true");
        area.append(marker);
        initialBoardGroup = { firstID: firstBoardID, lastID: lastBoardID, marker };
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
        const lastID = matches.length - 1;
        // The two boards sharing focus always use one full board's worth of growth.
        const contentWidth = getFocusedBoardCenter(lastID) + width / 2 + paddingRight;
        maxScrollLeft = Math.max(0, Math.round(contentWidth) - scrollViewportWidth);
        navigationTolerance = Math.min(scrollTolerance, maxScrollLeft / matches.length / 2);
        const centeredLeft = (boardID: number) =>
            getFocusedBoardCenter(boardID) - scrollViewportWidth / 2;
        // On wide viewports, centered stops can overlap the edge stops.
        const spreadStops = maxScrollLeft > 0 && lastID > 1 &&
            (centeredLeft(1) <= scrollTolerance ||
                centeredLeft(lastID - 1) >= maxScrollLeft - scrollTolerance);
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
            const snapLeft = spreadStops ? maxScrollLeft * index / lastID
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
    const { area, left, right, range } = scrollControls;
    const viewportLeft = clampScrollLeft(area.scrollLeft);
    const viewportRight = viewportLeft + scrollViewportWidth;
    const scalePosition = scrollBoardsLayout.find(
        ({ snapLeft }) => Math.abs(viewportLeft - snapLeft) <= navigationTolerance,
    )?.snapLeft ?? viewportLeft;
    const position = getNavigationPosition();
    const lastID = scrollBoardsLayout.length - 1;
    const atStart = lastID < 0 || position <= navigationTolerance;
    const atEnd = position >= (maxScrollLeft || lastID) - navigationTolerance;
    if (left.disabled !== atStart) left.disabled = atStart;
    if (right.disabled !== atEnd) right.disabled = atEnd;

    let firstVisible = 0;
    let lastVisible = 0;
    let boardLeft = scrollBoardMargin;
    for (let index = 0; index < scrollBoardsLayout.length; index++) {
        const board = scrollBoardsLayout[index];
        const neighbor = scrollBoardsLayout[index + (scalePosition < board.snapLeft ? -1 : 1)];
        const distance = Math.abs(scalePosition - board.snapLeft);
        const interval = neighbor ? Math.abs(neighbor.snapLeft - board.snapLeft) : 0;
        const isFocused = maxScrollLeft ? distance === 0 : index === stationaryBoardID;
        const focus = isFocused ? 1 : maxScrollLeft && interval ? Math.max(0, 1 - distance / interval) : 0;
        const scale = gallerySecondaryScale + (1 - gallerySecondaryScale) * focus;
        if (board.scale !== scale) {
            board.scale = scale;
            board.element.style.setProperty("--gallery-scale", String(scale));
        }

        const boardRight = boardLeft + scrollBoardWidth * scale;
        if (boardLeft < viewportRight && boardRight > viewportLeft) {
            if (!firstVisible) firstVisible = index + 1;
            lastVisible = index + 1;
        }
        boardLeft = boardRight + scrollBoardGap;
    }
    let label = gridMode ? "[All]" : "_";
    if (firstVisible)
        label = firstVisible === lastVisible ? `${firstVisible}` : `${firstVisible}-${lastVisible}`;
    if (range.textContent !== label) range.textContent = label;
}

function initScrollControls(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    scrollControls = {
        area: gameArea,
        left: document.querySelector("#scrollLeft") as HTMLButtonElement,
        right: document.querySelector("#scrollRight") as HTMLButtonElement,
        pin: document.querySelector("#next-owned-board-btn") as HTMLButtonElement,
        range: document.querySelector("#boardRange") as HTMLElement,
        total: document.querySelector("#totalBoards") as HTMLElement,
    };
    scrollControls.left.onclick = () => scrollBoards(-1);
    scrollControls.right.onclick = () => scrollBoards(1);
    scrollControls.pin.onclick = scrollToNextOwnedBoard;

    gameArea.onscroll = updateScrollButtons;
    gameArea.onscrollend = () => {
        pendingScrollBoardID = undefined;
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
    pendingScrollBoardID = undefined;
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    const gridToggleButton = document.querySelector(
        "#grid-toggle-btn",
    ) as HTMLButtonElement;

    gameArea.classList.toggle("grid-mode", gridMode);
    gridToggleButton.setAttribute("aria-pressed", String(gridMode));
    if (!gridMode) resetToFlexLayout();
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
    const matches = Array.from(
        gameArea.querySelectorAll<HTMLElement>(".match-container"),
    );
    const boardCount = matches.length;
    const controlledBoardIDs = getControlledBoardIDs();
    scrollControls.pin.classList.toggle("hidden", boardCount < 3 || controlledBoardIDs.length === 0);
    if (boardCount === 0) {
        refreshScrollLayout(matches);
        return;
    }

    const useDualBoardUI =
        boardCount === 2 &&
        gs.room?.status === RoomStatus.PLAYING &&
        gs.settings.dualBoardUI;
    const primaryBoardID = useDualBoardUI
        ? dualBoardPrimaryID ?? getPrimaryBoardID(controlledBoardIDs)
        : undefined;
    const previousBounds = new Map<HTMLElement, DOMRect>();
    if (gameArea.classList.contains("dual-board-ui") !== useDualBoardUI) {
        const preservesBoardOrder =
            primaryBoardID === Number(matches[0].dataset.boardID);
        for (const element of matches) {
            if (useDualBoardUI && preservesBoardOrder)
                previousBounds.set(element, element.getBoundingClientRect());
            boardLayoutAnimations.get(element)?.cancel();
        }
    }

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

    if (!gridMode) {
        const width = Math.max(0, Math.min(availableWidth, availableHeight * visualRatio));
        for (const match of matches) setBoardSize(match, width);
        refreshScrollLayout(matches, width, columnGap, paddingLeft, paddingRight);
        return;
    }

    gameArea.classList.toggle("dual-board-ui", useDualBoardUI);
    dualBoardPrimaryID = primaryBoardID;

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
        for (const match of matches) {
            const isPrimary = Number(match.dataset.boardID) === primaryBoardID;
            match.style.order = isPrimary ? "0" : "1";
            setBoardSize(match, normalWidth * (isPrimary ? 1 : secondaryScale));
        }
    } else {
        let bestWidth = 0;
        let bestCols = 1;

        for (let cols = 1; cols <= boardCount; cols++) {
            const rows = Math.ceil(boardCount / cols);
            const width = Math.min(
                (availableWidth - columnGap * (cols - 1)) / cols,
                ((availableHeight - rowGap * (rows - 1)) * visualRatio) / rows,
            );
            if (width > bestWidth) {
                bestWidth = width;
                bestCols = cols;
            }
        }

        gameArea.style.gridTemplateColumns = `repeat(${bestCols}, auto)`;
        for (const match of matches) {
            match.style.order = "";
            setBoardSize(match, bestWidth);
        }
    }

    animateBoardLayout(previousBounds);
    refreshScrollLayout(matches);
}

function animateBoardLayout(previousBounds: Map<HTMLElement, DOMRect>): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Move each board from its previous position and size into the new layout.
    for (const [element, before] of previousBounds) {
        const after = element.getBoundingClientRect();
        if (!before.width || !before.height || !after.width || !after.height)
            continue;

        const animation = element.animate(
            [
                {
                    transformOrigin: "top left",
                    transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width}, ${before.height / after.height})`,
                },
                { transformOrigin: "top left", transform: "none" },
            ],
            { duration: 500, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
        boardLayoutAnimations.set(element, animation);
    }
}

function resetToFlexLayout(): void {
    const gameArea = document.querySelector("#game-area") as HTMLDivElement;
    const matches = gameArea.querySelectorAll(".match-container");

    gameArea.style.gridTemplateColumns = "";
    gameArea.classList.remove("dual-board-ui");
    for (const match of matches) {
        const m = match as HTMLElement;
        boardLayoutAnimations.get(m)?.cancel();
        m.style.order = "";
        m.style.width = "";
        m.style.height = "";
        m.style.removeProperty("--board-size");
        m.style.removeProperty("--square-size");
    }
}

function getControlledBoardIDs(): number[] {
    if (!gs.room || !gs.player) return [];

    return gs.room.game.matches
        .map((match, boardID) =>
            match.whitePlayer?.id === gs.player.id ||
            match.blackPlayer?.id === gs.player.id
                ? boardID
                : undefined,
        )
        .filter((boardID): boardID is number => boardID !== undefined);
}

function getPrimaryBoardID(controlledBoardIDs: number[]): number {
    return controlledBoardIDs.length === 1 ? controlledBoardIDs[0] : 0;
}

// MARK: Start/End Game UI

export function startGameUI(): void {
    clearLatestWinners();
    dualBoardPrimaryID = gs.room.game.matches.length === 2
        ? getPrimaryBoardID(getControlledBoardIDs())
        : undefined;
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
    focusInitialBoards();
}

export function endGameUI(): void {
    endSidebarGameUI();
    updateUIAllGame();
    updateBoardLayout();
}
