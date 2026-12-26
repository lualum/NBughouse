export function readPixelValue(value: string): number {
    const pixels = Number.parseFloat(value);
    return Number.isFinite(pixels) ? pixels : 0;
}

export function setBoardSize(
    board: HTMLElement,
    width: number,
    boardRatio: number,
    matchWidthRatio: number,
): void {
    board.style.width = `${width / matchWidthRatio}px`;
    board.style.height = `${width / boardRatio}px`;
    board.style.setProperty("--board-size", `${width}px`);
    board.style.setProperty("--square-size", `${width / 8}px`);
}
