import { RoomStatus } from "@shared/room";
import { getControlledBoardIDs } from "./board-order";
import { gs } from "./session";
import { getBoardNavigationAnimationDuration } from "./chess-ui";

interface NavigationActions {
    isGridMode(): boolean;
    setGridMode(enabled: boolean): void;
}

interface ScrollBoardLayout {
    element: HTMLElement;
    marker: HTMLElement;
    snapLeft: number;
    scale: number;
}

let actions: NavigationActions;
let followMode = false;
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
let scrollBoardsLayout: ScrollBoardLayout[] = [];
let scrollBoardWidth = 0;
let scrollBoardGap = 0;
let scrollBoardMargin = 0;
let scrollBoardTrailingMargin = 0;
let scrollViewportWidth = 0;
let maxScrollLeft = 0;
let navigationTolerance = 0;
let stationaryBoardIndex = 0;
let targetFocusedBoardIndex: number | undefined;
let targetScrollLeft: number | undefined;
let pendingScrollBoardIndex: number | undefined;
const gallerySecondaryScale = 0.8;
const scrollTolerance = 1;

export function initBoardNavigation(navigationActions: NavigationActions): void {
    actions = navigationActions;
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
    scrollControls.pin.onclick = (event) => {
        if (followMode) setFollowMode(false);
        else if (event.detail >= 2) setFollowMode(true);
        else scrollToNextOwnedBoard();
    };
    scrollControls.pin.ondblclick = () => setFollowMode(true);

    gameArea.onscroll = updateScrollButtons;
    gameArea.onscrollend = handleScrollEnd;
    refreshBoardNavigationLayout([], 0, 0, 0, 0, false, 1);
}

export function resetBoardNavigation(): void {
    layoutMatches = [];
    layoutRoomStatus = undefined;
    pendingScrollBoardIndex = undefined;
    targetFocusedBoardIndex = undefined;
    targetScrollLeft = undefined;
    stationaryBoardIndex = 0;
    clearInitialGroupSnapPoint();
}

export function setBoardNavigationLayout(matches: HTMLElement[], status: RoomStatus | undefined): void {
    layoutMatches = matches;
    layoutRoomStatus = status;
}

export function updateBoardNavigationVisibility(totalBoards: number): void {
    const controls = document.querySelector(".scroll-controls") as HTMLElement | null;
    controls?.classList.toggle("hidden", totalBoards < 3);
}

export function isBoardNavigationAvailable(): boolean {
    return !scrollControls.pin.classList.contains("hidden");
}

export function setBoardNavigationPinHidden(hidden: boolean): void {
    scrollControls.pin.classList.toggle("hidden", hidden);
    if (hidden && followMode) setFollowMode(false);
    else updateBoardPin();
}

export function clearInitialGroupSnapPoint(): void {
    initialBoardGroup?.marker.remove();
    initialBoardGroup = undefined;
}

export function clearPendingBoardNavigationScroll(): void {
    pendingScrollBoardIndex = undefined;
    targetFocusedBoardIndex = undefined;
    targetScrollLeft = undefined;
}

export function getBoardNavigationScale(index: number): number {
    return scrollBoardsLayout[index]?.scale ?? 1;
}

export function hasBoardGalleryScroll(): boolean {
    return maxScrollLeft > 0;
}

export function refreshBoardNavigationLayout(
    matches: HTMLElement[],
    width: number,
    gap: number,
    paddingLeft: number,
    paddingRight: number,
    gridMode: boolean,
    totalBoards: number,
): void {
    if (gridMode || matches.length === 0) {
        for (const { element, marker } of scrollBoardsLayout) {
            element.style.removeProperty("--gallery-scale");
            marker.remove();
        }
        scrollBoardsLayout = [];
        scrollViewportWidth = 0;
        maxScrollLeft = 0;
        navigationTolerance = 0;
        scrollBoardMargin = 0;
        scrollBoardTrailingMargin = 0;
        scrollControls.area.style.removeProperty("padding-left");
        scrollControls.area.style.removeProperty("padding-right");
    } else {
        const { area } = scrollControls;
        scrollBoardWidth = width;
        scrollBoardGap = gap;
        scrollViewportWidth = area.clientWidth;
        scrollBoardMargin = Math.max(paddingLeft, (scrollViewportWidth - width) / 2);
        scrollBoardTrailingMargin = Math.max(paddingRight, (scrollViewportWidth - width) / 2);
        area.style.paddingLeft = `${scrollBoardMargin}px`;
        area.style.paddingRight = `${scrollBoardTrailingMargin}px`;
        const lastIndex = matches.length - 1;
        const contentWidth = getFocusedBoardCenter(lastIndex) + width / 2 + scrollBoardTrailingMargin;
        maxScrollLeft = Math.max(0, Math.round(contentWidth) - scrollViewportWidth);
        navigationTolerance = Math.min(scrollTolerance, maxScrollLeft / matches.length / 2);
        const centeredLeft = (index: number) =>
            getFocusedBoardCenter(index) - scrollViewportWidth / 2;
        const spreadStops = maxScrollLeft > 0 && lastIndex > 1 &&
            (centeredLeft(1) <= scrollTolerance ||
                centeredLeft(lastIndex - 1) >= maxScrollLeft - scrollTolerance);
        for (const { marker } of scrollBoardsLayout.slice(matches.length)) marker.remove();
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
    const count = totalBoards.toString();
    if (scrollControls.total.textContent !== count) scrollControls.total.textContent = count;
    updateScrollButtons();
}

export function focusInitialBoards(
    controlledBoardIDs: number[],
    slide: boolean,
    gridMode: boolean,
): void {
    if (gridMode || scrollBoardsLayout.length === 0) return;

    const { area } = scrollControls;
    pendingScrollBoardIndex = undefined;
    const controlledIndices = getDisplayIndices(controlledBoardIDs);
    const firstIndex = controlledIndices[0] ?? 0;
    let lastIndex = firstIndex;
    if (layoutRoomStatus !== RoomStatus.PLAYING) {
        while (controlledIndices.includes(lastIndex + 1)) lastIndex++;
    }

    if (slide && maxScrollLeft) {
        const target = scrollBoardsLayout[firstIndex].snapLeft;
        if (Math.abs(target - area.scrollLeft) <= navigationTolerance) clearInitialGroupSnapPoint();
        scrollToBoard(firstIndex);
        return;
    }

    clearInitialGroupSnapPoint();
    stationaryBoardIndex = firstIndex;
    if (firstIndex === lastIndex || !maxScrollLeft) {
        area.scrollLeft = scrollBoardsLayout[firstIndex].snapLeft;
    } else {
        const marker = document.createElement("span");
        marker.className = "initial-board-group-snap-point";
        marker.setAttribute("aria-hidden", "true");
        area.append(marker);
        initialBoardGroup = { firstIndex, lastIndex, marker };
        area.scrollLeft = positionInitialGroupSnapPoint();
    }
    targetFocusedBoardIndex = getVisualFocusedBoardIndex();
    targetScrollLeft = area.scrollLeft;
    updateScrollButtons();
}

export function updateBoardPin(
): void {
    const turnBoardIDs = getTurnBoardIDs();
    const { pin } = scrollControls;
    const canFollowTurns = gs.room?.status === RoomStatus.PLAYING && !gs.room.game.getMoveRules().turnless;
    if (!canFollowTurns && followMode) {
        followMode = false;
        pin.setAttribute("aria-pressed", "false");
    }
    const hasTurn = turnBoardIDs.length > 0;
    pin.classList.toggle("has-turn", hasTurn);
    const jump = hasTurn ? "Jump to a board where it’s your turn [H]" : "Jump to your board [H]";
    pin.title = followMode ? `Following your turns. Click or press F to turn off. ${jump}`
        : canFollowTurns ? `${jump}. Double-click or press F to follow your turns.` : jump;
}

export function scrollBoards(direction: number): void {
    if (actions.isGridMode()) return;
    const position = getTargetNavigationPosition();
    const start = direction < 0 ? scrollBoardsLayout.length - 1 : 0;
    for (let index = start; index >= 0 && index < scrollBoardsLayout.length; index += direction) {
        if ((getBoardPosition(index) - position) * direction <= navigationTolerance) continue;
        scrollToBoard(index);
        break;
    }
}

export function scrollToNextOwnedBoard(requireCurrentTurn = false): number | undefined {
    if (scrollControls.pin.classList.contains("hidden")) return;
    const turnBoardIDs = getTurnBoardIDs();
    const boardIDs = requireCurrentTurn
        ? turnBoardIDs
        : turnBoardIDs.length ? turnBoardIDs
            : getControlledBoardIDs(gs.room?.game.matches ?? [], gs.player?.id);
    if (boardIDs.length === 0 ||
        (requireCurrentTurn && boardIDs.some(boardID => isBoardFocused(boardID))))
        return;
    return scrollToNextBoard(boardIDs);
}

export function scrollToNextOwnedBoardIfFollowing(): void {
    if (!followMode) return;
    const boardID = scrollToNextOwnedBoard(true);
    console.log("Following to board:", boardID);
}

export function isBoardFocused(boardID: number): boolean {
    if (actions.isGridMode()) return false;
    const boardIndex = layoutMatches.findIndex(
        match => Number(match.dataset.boardID) === boardID,
    );
    if (boardIndex < 0) return false;
    return boardIndex === getVisualFocusedBoardIndex();
}

export function toggleFollowMode(): void {
    if (followMode) setFollowMode(false);
    else {
        scrollToNextOwnedBoard(true);
        setFollowMode(true);
    }
}

export function setFollowMode(enabled: boolean): void {
    if (enabled && gs.room?.game.getMoveRules().turnless) return;
    followMode = enabled;
    scrollControls.pin.setAttribute("aria-pressed", String(enabled));
    updateBoardPin();
}

function handleScrollEnd(): void {
    const { area } = scrollControls;
    pendingScrollBoardIndex = undefined;
    area.classList.remove("programmatic-scroll");
    updateScrollButtons();

    if (actions.isGridMode() || !initialBoardGroup) return;
    const markerLeft = positionInitialGroupSnapPoint();
    if (Math.abs(markerLeft - area.scrollLeft) > scrollTolerance) clearInitialGroupSnapPoint();
}

function scrollToBoard(index: number): void {
    const { area } = scrollControls;
    const currentTarget = scrollBoardsLayout[index];
    if (!currentTarget) return;
    targetFocusedBoardIndex = index;
    const left = currentTarget.snapLeft;
    targetScrollLeft = left;
    stationaryBoardIndex = index;
    if (pendingScrollBoardIndex === undefined &&
        Math.abs(left - area.scrollLeft) <= navigationTolerance) {
        updateScrollButtons();
        return;
    }
    pendingScrollBoardIndex = Math.abs(left - area.scrollLeft) > navigationTolerance ? index : undefined;
    area.classList.add("programmatic-scroll");
    const duration = getBoardNavigationAnimationDuration();
    if (duration === 0) area.scrollTo({ left, behavior: "instant" });
    else area.scrollTo({ left, behavior: "smooth" });
    updateScrollButtons();
}

function scrollToNextBoard(boardIDs: number[]): number | undefined {
    const indices = getDisplayIndices(boardIDs);
    if (indices.length === 0) return;
    const wasGridMode = actions.isGridMode();
    if (wasGridMode) actions.setGridMode(false);
    const targetIndex = getTargetFocusedBoardIndex();
    const nextIndex = indices.find(index => !wasGridMode && index > targetIndex) ?? indices[0];
    clearInitialGroupSnapPoint();
    scrollToBoard(nextIndex);
    return Number(layoutMatches[nextIndex]?.dataset.boardID);
}

export function getTurnBoardIDs(): number[] {
    if (gs.room?.status !== RoomStatus.PLAYING || !gs.player) return [];
    const { game } = gs.room;
    const playerID = gs.player.id;
    if (game.getMoveRules().turnless) return getControlledBoardIDs(game.matches, playerID);
    return game.matches.flatMap((match, boardID) =>
        match.getPlayer(match.chess.turn)?.id === playerID ? [boardID] : [],
    );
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

function getDisplayIndices(boardIDs: number[]): number[] {
    return layoutMatches.flatMap((match, index) =>
        boardIDs.includes(Number(match.dataset.boardID)) ? [index] : [],
    );
}

function updateScrollButtons(): void {
    const { area, left, right, focusedBoard } = scrollControls;
    if (!area.classList.contains("programmatic-scroll")) {
        targetFocusedBoardIndex = getVisualFocusedBoardIndex();
        targetScrollLeft = area.scrollLeft;
    }
    const viewportLeft = clampScrollLeft(area.scrollLeft);
    const scalePosition = scrollBoardsLayout.find(
        ({ snapLeft }) => Math.abs(viewportLeft - snapLeft) <= navigationTolerance,
    )?.snapLeft ?? viewportLeft;
    const position = getTargetNavigationPosition();
    const lastIndex = scrollBoardsLayout.length - 1;
    const atStart = lastIndex < 0 || position <= navigationTolerance;
    const atEnd = position >= (maxScrollLeft || lastIndex) - navigationTolerance;
    if (left.disabled !== atStart) left.disabled = atStart;
    if (right.disabled !== atEnd) right.disabled = atEnd;
    let visualFocusedIndex = 0;
    let highestFocus = 0;
    for (let index = 0; index < scrollBoardsLayout.length; index++) {
        const board = scrollBoardsLayout[index];
        const neighbor = scrollBoardsLayout[index + (scalePosition < board.snapLeft ? -1 : 1)];
        const distance = Math.abs(scalePosition - board.snapLeft);
        const interval = neighbor ? Math.abs(neighbor.snapLeft - board.snapLeft) : 0;
        const isFocused = maxScrollLeft ? distance === 0 : index === stationaryBoardIndex;
        const focus = isFocused ? 1 : maxScrollLeft && interval ? Math.max(0, 1 - distance / interval) : 0;
        if (focus > highestFocus) {
            visualFocusedIndex = index;
            highestFocus = focus;
        }
        const scale = gallerySecondaryScale + (1 - gallerySecondaryScale) * focus;
        if (board.scale !== scale) {
            board.scale = scale;
            board.element.style.setProperty("--gallery-scale", String(scale));
        }
    }
    let label = actions.isGridMode() ? "[All]" : "_";
    if (lastIndex >= 0) label = String(visualFocusedIndex + 1);
    if (focusedBoard.textContent !== label) focusedBoard.textContent = label;
}

function getVisualFocusedBoardIndex(): number {
    if (!maxScrollLeft || scrollBoardsLayout.length === 0) return stationaryBoardIndex;
    const livePosition = clampScrollLeft(scrollControls.area.scrollLeft);
    return scrollBoardsLayout.reduce((closest, board, index) =>
        Math.abs(board.snapLeft - livePosition) <
            Math.abs(scrollBoardsLayout[closest].snapLeft - livePosition) ? index : closest,
    0);
}

function getTargetFocusedBoardIndex(): number {
    return targetFocusedBoardIndex ?? pendingScrollBoardIndex ?? getVisualFocusedBoardIndex();
}

function getTargetNavigationPosition(): number {
    if (!maxScrollLeft) return getTargetFocusedBoardIndex();
    return targetScrollLeft ?? clampScrollLeft(scrollControls.area.scrollLeft);
}

function getBoardPosition(index: number): number {
    return maxScrollLeft ? scrollBoardsLayout[index].snapLeft : index;
}

function clampScrollLeft(left: number): number {
    return Math.max(0, Math.min(left, maxScrollLeft));
}
