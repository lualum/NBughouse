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
): number[] {
    const order = matches.map((_, boardID) => boardID);
    if (controlledBoardIDs.length === 0) return order;

    if (matches.length === 2 && controlledBoardIDs.length === 2) {
        return matches[0].whitePlayer?.id === playerID ? order : order.reverse();
    }

    const first = controlledBoardIDs[0];
    const last = controlledBoardIDs[controlledBoardIDs.length - 1];
    const distanceFromRight = order.length - 1 - last;
    const reverse = distanceFromRight < first;
    if (reverse) order.reverse();

    // Wrap the leading boards around to keep the first controlled board on the left.
    const start = reverse ? distanceFromRight : first;
    return [...order.slice(start), ...order.slice(0, start)];
}
