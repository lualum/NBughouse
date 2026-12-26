import { setBoardSize } from "./board-layout-utils";

export const gridGapSquareRatio = 0.235;

export interface GridBoardLayoutOptions {
    boardCount: number;
    availableWidth: number;
    availableHeight: number;
    matchWidthRatio: number;
    visualRatio: number;
}

export interface GridBoardShape {
    columnCount: number;
    rowCount: number;
    boardWidth: number;
}

export function calculateGridBoardShape(
    options: GridBoardLayoutOptions,
): GridBoardShape {
    const { boardCount, availableWidth, availableHeight, matchWidthRatio, visualRatio } = options;
    if (boardCount === 2) {
        const boardWidth = Math.max(
            0,
            Math.min(
                availableWidth /
                    (2 / matchWidthRatio + (gridGapSquareRatio / 8)),
                availableHeight * visualRatio,
            ),
        );
        return { columnCount: 2, rowCount: 1, boardWidth };
    }

    let columnCount = 1;
    let rowCount = Math.max(1, boardCount);
    let boardWidth = 0;
    const gapRatio = gridGapSquareRatio / 8;
    for (let rows = 1; rows <= boardCount; rows++) {
        const columns = Math.ceil(boardCount / rows);
        const width = Math.min(
            availableWidth /
                (columns / matchWidthRatio + gapRatio * (columns - 1)),
            availableHeight /
                (rows / visualRatio + gapRatio * (rows - 1)),
        );
        if (width > boardWidth) {
            boardWidth = width;
            columnCount = columns;
            rowCount = rows;
        }
    }
    return { columnCount, rowCount, boardWidth };
}

export function layoutGridBoards(
    gameArea: HTMLElement,
    matches: HTMLElement[],
    shape: GridBoardShape,
    boardRatio: number,
    matchWidthRatio: number,
): void {
    const boardCount = matches.length;
    gameArea.style.gridTemplateColumns = `repeat(${shape.columnCount}, max-content)`;
    gameArea.style.gridTemplateRows = `repeat(${shape.rowCount}, max-content)`;

    let boardIndex = 0;
    for (let row = 0; row < shape.rowCount; row++) {
        const boardsInRow = Math.floor(boardCount / shape.rowCount) +
            (row < boardCount % shape.rowCount ? 1 : 0);
        const rowStart = boardIndex;
        for (let column = 0; column < boardsInRow; column++) {
            const match = matches[boardIndex++];
            if (!match) continue;
            match.style.gridRow = String(row + 1);
            match.style.gridColumn = String(column + 1);
        }
        // Distribute boards evenly across rows and center shorter rows.
        const offset = Math.floor((shape.columnCount - boardsInRow) / 2);
        for (let index = rowStart; index < boardIndex; index++) {
            const match = matches[index];
            if (match) match.style.gridColumn = String(offset + index - rowStart + 1);
        }
    }

    gameArea.style.gap = `${shape.boardWidth * gridGapSquareRatio / 8}px`;
    for (const match of matches)
        setBoardSize(match, shape.boardWidth, boardRatio, matchWidthRatio);
}
