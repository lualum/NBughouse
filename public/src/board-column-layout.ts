import { readPixelValue, setBoardSize } from "./board-layout-utils";

export interface ColumnBoardLayoutOptions {
    availableWidth: number;
    availableHeight: number;
    matchWidthRatio: number;
    boardRatio: number;
    visualRatio: number;
}

export interface ColumnBoardLayoutResult {
    boardWidth: number;
    columnGap: number;
}

export function layoutColumnBoards(
    gameArea: HTMLElement,
    matches: HTMLElement[],
    options: ColumnBoardLayoutOptions,
): ColumnBoardLayoutResult {
    gameArea.style.gridTemplateColumns = "";
    gameArea.style.gridTemplateRows = "";
    for (const match of matches) {
        match.style.gridRow = "";
        match.style.gridColumn = "";
    }

    gameArea.style.removeProperty("gap");
    const columnGap = readPixelValue(getComputedStyle(gameArea).columnGap);
    const boardWidth = Math.max(
        0,
        Math.min(
            options.availableWidth * options.matchWidthRatio,
            options.availableHeight * options.visualRatio,
        ),
    );
    for (const match of matches)
        setBoardSize(match, boardWidth, options.boardRatio, options.matchWidthRatio);

    return { boardWidth, columnGap };
}
