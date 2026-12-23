export const config = {
    clientPort: 3000,
    serverPort: 8000,
};

export type TimeType = "increment" | "delay";
export type InitialBoard = "default" | "random" | string;
export type PlayerAssignment = "manual" | "random";
export type PocketShare = "color" | "shared" | "none" | "disabled";
export type DropAggression = "no-check" | "no-mate" | "mate";
export type PromotionType = "upgrade" | "steal";

export const kungFuGameLimitSeconds = 60 * 60;
export const defaultHalfPieceFactor = 2;

export function isHalfPieceFactor(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function hasInitialBoardVariant(
    initialBoard: InitialBoard,
    variant: string,
): boolean {
    return initialBoard.split("+").includes(variant);
}

export function isKungFuInitialBoard(initialBoard: InitialBoard): boolean {
    return hasInitialBoardVariant(initialBoard, "taijitu");
}

/** Duck's alternating turns and king-capture win cannot combine with these modes. */
export function normalizeInitialBoard(initialBoard: InitialBoard): InitialBoard {
    if (!hasInitialBoardVariant(initialBoard, "duck")) return initialBoard;
    return initialBoard.split("+").filter((variant) =>
        variant !== "koedem" && variant !== "taijitu",
    ).join("+");
}

export class GameConfig {
    /** Number of boards */
    matchNum: number;
    /** Last non-simul board count, restored when exhibition mode is disabled. */
    regularMatchNum: number;
    /** Initial amount of time in seconds */
    timeBase: number;
    /** Amount of increment/delay in seconds */
    timeBonus: number;
    /** Type of time handling */
    timeType: TimeType;
    /** Whether time is shared across the team */
    timeShared: boolean;
    /** Starting board configuration */
    initialBoard: InitialBoard;
    /** Whether occupied players keep their seats or receive balanced random seats */
    playerAssignment: PlayerAssignment;
    /** Pocket sharing rules */
    pocketShare: PocketShare;
    /** Whether pocket drops can check or checkmate */
    dropAggression: DropAggression;
    /** Promotion capture behavior */
    promotionType: PromotionType;
    /** Allowed pawn drop ranks in min-max format */
    pawnDropRanks: string;
    /** Piece movement cooldown in seconds */
    pieceCooldown: number;
    /** Pocket drop cooldown in seconds */
    pocketCooldown: number;
    /** Captures of the same type needed to earn a whole pocket piece. */
    halfPieceFactor: number;
    /** Whether the room is playing a simultaneous exhibition. */
    simultaneousExhibition: boolean;
    /** Player assigned to every board as the exhibitor. */
    exhibitorID: string | undefined;
    /** Initial amount of time for the exhibitor in exhibition mode. */
    exhibitorTimeBase: number;
    /** Initial amount of time for each participant in exhibition mode. */
    participantTimeBase: number;
    /** Whether the exhibitor shares one clock across exhibition boards. */
    exhibitorTimeShared: boolean;
    /** Whether participants share one clock across exhibition boards. */
    participantTimeShared: boolean;

    constructor(
        matchNumber: number = 2,
        timeBase: number = 180, // 3 minutes
        timeBonus: number = 0, // +0
        timeType: TimeType = "increment",
        timeShared: boolean = false,
        initialBoard: InitialBoard = "default",
        playerAssignment: PlayerAssignment = "random",
        pocketShare: PocketShare = "none",
        dropAggression: DropAggression = "mate",
        promotionType: PromotionType = "upgrade",
        pawnDropRanks: string = "2-7",
        pieceCooldown: number = 10,
        pocketCooldown: number = 10,
        halfPieceFactor: number = defaultHalfPieceFactor,
        simultaneousExhibition = false,
        exhibitorID?: string,
        regularMatchNum: number = matchNumber,
        exhibitorTimeBase: number = timeBase,
        participantTimeBase: number = timeBase,
        exhibitorTimeShared: boolean = timeShared,
        participantTimeShared: boolean = timeShared,
    ) {
        this.matchNum = matchNumber;
        this.regularMatchNum = regularMatchNum;
        this.timeBase = timeBase;
        this.timeBonus = timeBonus;
        this.timeType = timeType;
        this.timeShared = timeShared;
        this.initialBoard = normalizeInitialBoard(initialBoard);
        this.playerAssignment = playerAssignment;
        this.pocketShare = pocketShare;
        this.dropAggression = dropAggression;
        this.promotionType = promotionType;
        this.pawnDropRanks = pawnDropRanks;
        this.pieceCooldown = pieceCooldown;
        this.pocketCooldown = pocketCooldown;
        this.halfPieceFactor = isHalfPieceFactor(halfPieceFactor)
            ? halfPieceFactor : defaultHalfPieceFactor;
        this.simultaneousExhibition = simultaneousExhibition;
        this.exhibitorID = exhibitorID;
        this.exhibitorTimeBase = exhibitorTimeBase;
        this.participantTimeBase = participantTimeBase;
        this.exhibitorTimeShared = exhibitorTimeShared;
        this.participantTimeShared = participantTimeShared;
    }

    serialize(): Record<string, unknown> {
        return {
            "match-num": this.matchNum,
            "regular-match-num": this.regularMatchNum,
            "time-base": this.timeBase,
            "time-bonus": this.timeBonus,
            "time-type": this.timeType,
            "time-shared": this.timeShared,
            "initial-board": this.initialBoard,
            "player-assignment": this.playerAssignment,
            "pocket-share": this.pocketShare,
            "drop-aggression": this.dropAggression,
            "promotion-type": this.promotionType,
            "pawn-drop-ranks": this.pawnDropRanks,
            "piece-cooldown": this.pieceCooldown,
            "pocket-cooldown": this.pocketCooldown,
            "half-piece-factor": this.halfPieceFactor,
            "simultaneous-exhibition": this.simultaneousExhibition,
            "exhibitor-id": this.exhibitorID,
            "exhibitor-time-base": this.exhibitorTimeBase,
            "participant-time-base": this.participantTimeBase,
            "exhibitor-time-shared": this.exhibitorTimeShared,
            "participant-time-shared": this.participantTimeShared,
        };
    }

    static deserialize(data: Record<string, unknown>): GameConfig {
        const initialBoard =
            typeof data["initial-board"] === "string" &&
            data["initial-board"].trim()
                ? data["initial-board"]
                : "default";
        const playerAssignment =
            data["player-assignment"] === "manual" ? "manual" : "random";
        const timeType = data["time-type"] === "delay" ? "delay" : "increment";
        const pocketShare =
            data["pocket-share"] === "shared" || data["pocket-share"] === "color" ||
            data["pocket-share"] === "disabled"
                ? data["pocket-share"]
                : "none";
        const dropAggression =
            data["drop-aggression"] === "no-check" ||
            data["drop-aggression"] === "no-mate"
                ? data["drop-aggression"]
                : "mate";
        const promotionType =
            data["promotion-type"] === "steal" ? "steal" : "upgrade";
        const halfPieceFactor = data["half-piece-factor"];

        return new GameConfig(
            (data["match-num"] ?? 2) as number,
            (data["time-base"] ?? 180) as number,
            (data["time-bonus"] ?? 0) as number,
            timeType,
            (data["time-shared"] ?? false) as boolean,
            initialBoard,
            playerAssignment,
            pocketShare,
            dropAggression,
            promotionType,
            typeof data["pawn-drop-ranks"] === "string"
                ? data["pawn-drop-ranks"]
                : "2-7",
            (data["piece-cooldown"] ?? 10) as number,
            (data["pocket-cooldown"] ?? 10) as number,
            isHalfPieceFactor(halfPieceFactor) ? halfPieceFactor : defaultHalfPieceFactor,
            data["simultaneous-exhibition"] === true,
            typeof data["exhibitor-id"] === "string" ? data["exhibitor-id"] : undefined,
            typeof data["regular-match-num"] === "number"
                ? data["regular-match-num"]
                : ((data["match-num"] ?? 2) as number),
            typeof data["exhibitor-time-base"] === "number"
                ? data["exhibitor-time-base"]
                : ((data["time-base"] ?? 180) as number),
            typeof data["participant-time-base"] === "number"
                ? data["participant-time-base"]
                : ((data["time-base"] ?? 180) as number),
            typeof data["exhibitor-time-shared"] === "boolean"
                ? data["exhibitor-time-shared"]
                : ((data["time-shared"] ?? false) as boolean),
            typeof data["participant-time-shared"] === "boolean"
                ? data["participant-time-shared"]
                : ((data["time-shared"] ?? false) as boolean),
        );
    }
}
