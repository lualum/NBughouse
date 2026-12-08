import type { Game } from "@shared/room";

export function getQueuedMoveAction(
    game: Game,
    boardID: number,
    playerID: string,
): "wait" | "discard" | "choose-recipient" | "send" {
    const match = game.matches[boardID];
    const { chess, queued } = match;
    const move = queued.moves[0];
    if (!move) return "wait";
    if (match.getPlayer(queued.color)?.id !== playerID ||
        chess.getPiece(move.from)?.color !== queued.color)
        return "discard";

    const premove = chess.turn !== queued.color;
    if (!chess.isLegal(move, premove, game.getMoveRules())) return "discard";
    if (premove) return "wait";

    if (game.config.pocketShare === "none" &&
        move.captureRecipient === undefined &&
        game.getCaptureRecipientBoards(boardID).length > 1 &&
        game.getCapturedPiece(boardID, move))
        return "choose-recipient";

    return game.canMove(boardID, move) ? "send" : "discard";
}
