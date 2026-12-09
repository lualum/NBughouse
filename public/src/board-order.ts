import type { Match } from "@shared/room";

type BoardSeats = Pick<Match, "whitePlayer" | "blackPlayer">;

export function getControlledBoardIDs(matches: readonly BoardSeats[], playerID?: string): number[] {
    return matches.flatMap((match, boardID) =>
        playerID !== undefined && (match.whitePlayer?.id === playerID || match.blackPlayer?.id === playerID)
            ? [boardID]
            : [],
    );
}

export function getPlayingBoardOrder(
    matches: readonly BoardSeats[],
    controlledBoardIDs: readonly number[],
    playerID?: string,
    columnCount = matches.length,
): number[] {
    const order = matches.map((_, boardID) => boardID);
    if (controlledBoardIDs.length === 0) return order;

    if (matches.length === 2) {
        const first = controlledBoardIDs.length === 2
            ? (matches[0].whitePlayer?.id === playerID ? 0 : 1)
            : controlledBoardIDs[0];
        return first === 0 ? order : order.reverse();
    }

    const lastIndex = order.length - 1;
    const leftwardShift = controlledBoardIDs.reduce((sum, boardID) => {
        const column = boardID % columnCount;
        const reversedColumn = (lastIndex - boardID) % columnCount;
        return sum + column - reversedColumn;
    }, 0);
    return leftwardShift > 0 ? order.reverse() : order;
}
