import { Chat } from "./chat";
import type { Move, MoveResult, MoveRules, SerializedChess } from "./chess";
import { Chess, Color, invertColor, PieceType } from "./chess";
import {
    GameConfig,
    hasInitialBoardVariant,
    isHalfPieceFactor,
    isKungFuInitialBoard,
    normalizeInitialBoard,
} from "./config";
import { Player, PlayerStatus } from "./player";

const defaultTime = 180_000; // 3 minutes in milliseconds
const minMatches = 1;
const maxMatches = 8;
const minTimeBase = 30;
const maxTimeBase = 3600;
const minTimeBonus = 0;
const maxTimeBonus = 3600;
const minCooldown = 0;
const maxCooldown = 3600;

export enum RoomStatus {
    LOBBY = "lobby",
    PLAYING = "playing",
}

// Red: White unflipped & Black flipped
// Blue: White flipped & Black unflipped
export enum Team {
    RED = "red",
    BLUE = "blue",
}

export type MatchResult = Team | "draw";

export interface SerializedMatch {
    chess: SerializedChess;
    whitePlayer: Player | undefined;
    blackPlayer: Player | undefined;
    whitePlayerAssigned?: boolean;
    blackPlayerAssigned?: boolean;
    whiteTime: number;
    blackTime: number;
    queued: { moves: Move[]; color: Color };
    lastMoveTime: number | undefined;
    whiteMoved?: boolean;
    blackMoved?: boolean;
    flipped: boolean;
    result?: MatchResult;
    resultReason?: string;
    drawOfferBy?: string;
}

export interface SerializedGame {
    config: Record<string, unknown>;
    matches: SerializedMatch[];
}

export interface SerializedRoom {
    kind?: "human" | "bot";
    botLevel?: number;
    botSpeed?: number;
    revision?: number;
    code: string;
    hostID: string | undefined;
    status: RoomStatus;
    hasFinishedGame?: boolean;
    game: SerializedGame;
    chat: string;
    players: Record<string, Player>;
    bannedPlayerIDs?: string[];
}

export class Room {
    kind: "human" | "bot" = "human";
    botLevel = 5;
    botSpeed = 5;
    revision = 0;
    code: string;
    hostID: string | undefined;
    players: Map<string, Player>;
    bannedPlayerIDs: Set<string>;
    status: RoomStatus;
    hasFinishedGame = false;
    game: Game;
    chat: Chat;
    startedAt: number | undefined;

    constructor(code: string, hostID?: string) {
        this.code = code;
        this.hostID = hostID;
        this.players = new Map();
        this.bannedPlayerIDs = new Set();
        this.status = RoomStatus.LOBBY;
        this.game = new Game();
        this.chat = new Chat();
        this.startedAt = undefined;
        this.rebuildMatches();
    }

    serialize(): SerializedRoom {
        const serializedPlayers: Record<string, Player> = {};
        for (const [id, player] of this.players.entries())
            serializedPlayers[id] = player;

        return {
            kind: this.kind,
            botLevel: this.botLevel,
            botSpeed: this.botSpeed,
            revision: this.revision,
            code: this.code,
            hostID: this.hostID,
            status: this.status,
            hasFinishedGame: this.hasFinishedGame,
            game: this.game.serialize(),
            chat: this.chat.serialize(),
            players: serializedPlayers,
            bannedPlayerIDs: [...this.bannedPlayerIDs],
        };
    }

    static deserialize(data: SerializedRoom): Room {
        const room = new Room(data.code);
        room.kind = data.kind ?? "human";
        room.botLevel = data.botLevel ?? 5;
        room.botSpeed = data.botSpeed ?? 5;
        room.revision = data.revision ?? 0;
        room.hostID = data.hostID;
        room.status = data.status;
        room.hasFinishedGame = data.hasFinishedGame === true;
        room.chat = Chat.deserialize(data.chat);
        room.bannedPlayerIDs = new Set(data.bannedPlayerIDs ?? []);

        for (const [id, playerData] of Object.entries(data.players)) {
            const player = new Player(
                playerData.id,
                playerData.name,
                playerData.status,
            );
            player.wins = playerData.wins;
            player.isBot = playerData.isBot ?? false;
            player.total = playerData.total;
            room.players.set(id, player);
        }

        room.setGame(data.game);

        return room;
    }

    setGame(data: SerializedGame): void {
        this.game = Game.deserialize(data);

        for (const match of this.game.matches)
            for (const color of [Color.WHITE, Color.BLACK]) {
                const seat = match.getPlayer(color);
                const player = seat && this.players.get(seat.id);
                if (player) match.setPlayer(player, color, match.isPlayerAssigned(color));
                else if (!this.hasFinishedGame) match.removePlayer(color);
            }
    }

    addPlayer(player: Player): void {
        if (!this.hostID) this.hostID = player.id;
        this.players.set(player.id, player);
        this.syncSimulMatchCount();

        if (this.hasFinishedGame)
            for (const match of this.game.matches)
                for (const color of [Color.WHITE, Color.BLACK])
                    if (match.getPlayer(color)?.id === player.id)
                        match.setPlayer(player, color, match.isPlayerAssigned(color));
    }

    removePlayer(id: string, reassignHost = true): void {
        this.players.delete(id);
        this.removePlayerFromBoards(id);

        if (this.hostID === id)
            this.hostID = reassignHost
                ? this.nextConnectedPlayerID()
                : undefined;
        this.syncSimulMatchCount();
    }

    removePlayerFromBoards(id: string): void {
        for (const match of this.game.matches) {
            if (match.whitePlayer?.id === id) match.removePlayer(Color.WHITE);
            if (match.blackPlayer?.id === id) match.removePlayer(Color.BLACK);
        }
    }

    transferHost(id: string): boolean {
        const player = this.players.get(id);
        if (!player || player.isBot || player.status === PlayerStatus.DISCONNECTED)
            return false;

        this.hostID = id;
        return true;
    }

    reassignHost(): void {
        this.hostID = this.nextConnectedPlayerID();
    }

    private nextConnectedPlayerID(): string | undefined {
        for (const player of this.players.values())
            if (!player.isBot && player.status !== PlayerStatus.DISCONNECTED) return player.id;

        return undefined;
    }

    getPlayer(id: string): Player | undefined {
        return this.players.get(id);
    }

    canAssignPlayerToTeam(playerID: string, team: Team): boolean {
        return !this.game.matches.some((match) => {
            const opposingColor = match.getTeam(Color.WHITE) === team ? Color.BLACK : Color.WHITE;
            return match.getPlayer(opposingColor)?.id === playerID && match.isPlayerAssigned(opposingColor);
        });
    }

    tryStartRoom(currentTime: number = Date.now()): boolean {
        if (this.status !== RoomStatus.LOBBY) return false;
        this.syncSimulMatchCount(true);
        if (this.kind === "bot" && !this.game.matches.some(match =>
            [match.whitePlayer, match.blackPlayer].some(player =>
                player && !player.isBot && player.status === PlayerStatus.CONNECTED))) return false;

        if (this.game.config.simultaneousExhibition) {
            if (!this.assignSimultaneousExhibitionPlayers()) return false;
        } else {
            const assignPlayers =
                this.hasFinishedGame || this.game.config.playerAssignment === "random"
                    ? randomizeMatchPlayers
                    : fillEmptyMatchPlayers;
            if (this.kind !== "bot" && !assignPlayers(this.game.matches, this.connectedPlayers()))
                return false;
        }

        for (const match of this.game.matches)
            if (!match.whitePlayer || !match.blackPlayer) return false;
        if (this.kind === "bot" && this.game.matches.some(match =>
            match.getPlayerTeam(Team.RED)?.isBot || !match.getPlayerTeam(Team.BLUE)?.isBot))
            return false;

        this.status = RoomStatus.PLAYING;
        this.hasFinishedGame = false;
        this.revision = 0;
        this.startedAt = currentTime;

        const waitForFirstMoves = this.game.config.simultaneousExhibition;
        for (const match of this.game.matches) {
            match.whiteTime = this.getStartingTime(match, Color.WHITE);
            match.blackTime = this.getStartingTime(match, Color.BLACK);
            match.lastMoveTime = currentTime;
            match.whiteMoved = !waitForFirstMoves;
            match.blackMoved = !waitForFirstMoves;
            match.queued = { moves: [], color: Color.WHITE };
            match.result = undefined;
            match.resultReason = undefined;
            match.drawOfferBy = undefined;
            resetMatchChess(match, this.game.config.initialBoard);
        }

        return true;
    }

    finishSimulMatch(
        boardID: number,
        winner: Team | undefined,
        finishedAt: number,
        reason?: string,
    ): boolean {
        if (
            !this.game.config.simultaneousExhibition ||
            this.status !== RoomStatus.PLAYING
        )
            return false;

        const match = this.game.matches[boardID];
        if (!match || match.result !== undefined) return false;

        match.updateTime(finishedAt);
        match.lastMoveTime = undefined;
        match.queued = { moves: [], color: Color.WHITE };
        match.drawOfferBy = undefined;
        match.result = winner ?? "draw";
        match.resultReason = reason;

        for (const team of [Team.RED, Team.BLUE]) {
            const player = match.getPlayerTeam(team);
            if (!player) continue;
            const scoredPlayer = this.players.get(player.id) ?? player;
            scoredPlayer.total++;
            if (winner === team) scoredPlayer.wins++;
            else if (winner === undefined) scoredPlayer.wins += 0.5;
        }

        return this.game.matches.every((game) => game.result !== undefined);
    }

    getSimulRoundScore(): {
        exhibitor: number;
        takers: number;
        completed: number;
        total: number;
    } {
        let exhibitor = 0;
        let takers = 0;
        let completed = 0;
        for (const match of this.game.matches) {
            if (match.result === undefined) continue;
            completed++;
            if (match.result === Team.RED) exhibitor++;
            else if (match.result === Team.BLUE) takers++;
            else {
                exhibitor += 0.5;
                takers += 0.5;
            }
        }
        return {
            exhibitor,
            takers,
            completed,
            total: this.game.matches.length,
        };
    }

    private connectedPlayers(): Player[] {
        return [...this.players.values()].filter(
            (player) => player.status === PlayerStatus.CONNECTED,
        );
    }

    private getStartingTime(match: Match, color: Color): number {
        const config = this.game.config;
        if (!config.simultaneousExhibition) return config.timeBase * 1000;

        const exhibitor = match.getTeam(color) === Team.RED;
        const shared = exhibitor
            ? config.exhibitorTimeShared
            : config.participantTimeShared;
        const base = exhibitor
            ? config.exhibitorTimeBase
            : config.participantTimeBase;
        return (base * 1000) / (shared ? config.matchNum : 1);
    }

    syncSimulMatchCount(force = false): boolean {
        if (
            this.status !== RoomStatus.LOBBY ||
            (this.hasFinishedGame && !force) ||
            !this.game.config.simultaneousExhibition
        )
            return false;

        const players = this.connectedPlayers().filter((player) => !player.isBot);
        const exhibitor = players.find(
            (player) => player.id === this.game.config.exhibitorID,
        ) ?? players.find((player) => player.id === this.hostID) ?? players[0];
        const exhibitorID = exhibitor?.id;
        const matchNum = Math.max(1, players.length - (exhibitor ? 1 : 0));
        let changed = false;

        if (this.game.config.exhibitorID !== exhibitorID) {
            this.game.config.exhibitorID = exhibitorID;
            changed = true;
        }
        if (this.game.config.matchNum !== matchNum) {
            this.game.config.matchNum = matchNum;
            this.rebuildMatches();
            changed = true;
        }
        return changed;
    }

    private assignSimultaneousExhibitionPlayers(): boolean {
        const players = this.connectedPlayers().filter((player) => !player.isBot);
        const exhibitor = players.find(
            (player) => player.id === this.game.config.exhibitorID,
        );
        const opponents = players.filter((player) => player !== exhibitor);
        if (!exhibitor || opponents.length === 0 || opponents.length !== this.game.matches.length)
            return false;

        // Alternate colors across boards as usual, but reroll which color the
        // exhibitor gets on the first board at the start of every round.
        const startFlipped = Math.random() < 0.5;
        for (const [index, match] of this.game.matches.entries()) {
            match.flipped = startFlipped
                ? index % 2 === 0
                : index % 2 === 1;
            match.removePlayer(Color.WHITE);
            match.removePlayer(Color.BLACK);
            setMatchPlayerTeam(match, Team.RED, exhibitor, true);
            setMatchPlayerTeam(match, Team.BLUE, opponents[index], true);
        }
        return true;
    }

    endRoom(winner?: Team, finishedAt?: number, reason?: string) {
        if (finishedAt !== undefined && !isKungFuInitialBoard(this.game.config.initialBoard))
            this.game.updateTime(finishedAt);

        this.status = RoomStatus.LOBBY;
        this.hasFinishedGame = true;
        this.startedAt = undefined;

        for (const match of this.game.matches) {
            if (match.result === undefined) {
                match.result = winner ?? "draw";
                match.resultReason = reason;
            }
        }

        if (!this.game.config.simultaneousExhibition) {
            const playersOnTeam = winner
                ? this.game.matches.map((match) => match.getPlayerTeam(winner))
                : [];
            for (const player of this.players.values()) {
                if (winner && playersOnTeam.includes(player)) player.wins++;
                else if (!winner) player.wins += 0.5;
                player.total++;
            }
        }

        // Drop disconnected players from the lobby roster while retaining their finished-board tags.
        for (const [id, player] of this.players)
            if (player.status === PlayerStatus.DISCONNECTED)
                this.players.delete(id);

        const host = this.hostID ? this.players.get(this.hostID) : undefined;
        if (!host || host.status === PlayerStatus.DISCONNECTED)
            this.reassignHost();

        for (const match of this.game.matches) {
            match.lastMoveTime = undefined;
            match.queued = { moves: [], color: Color.WHITE };
        }

        if (reason !== undefined) {
            return this.chat.push("server", winner
                ? `Team ${winner} won! ${reason}`
                : `Game ended. ${reason}`);
        }
    }

    updateConfig(config: Partial<GameConfig>): boolean {
        let changed = false;
        let matchNumChanged = false;
        let timeBaseChanged = false;
        let initialBoardChanged = false;
        let halfPieceFactorChanged = false;
        let simulChanged = false;
        const hadHalfPiece = hasInitialBoardVariant(this.game.config.initialBoard, "half-piece");

        if (
            typeof config.matchNum === "number" &&
            !this.game.config.simultaneousExhibition &&
            config.simultaneousExhibition !== true
        ) {
            const matchNum = clampInteger(
                config.matchNum,
                minMatches,
                maxMatches,
            );
            if (this.game.config.matchNum !== matchNum) {
                this.game.config.matchNum = matchNum;
                this.game.config.regularMatchNum = matchNum;
                changed = true;
                matchNumChanged = true;
            }
        }

        if (typeof config.timeBase === "number") {
            const timeBase = clampInteger(
                config.timeBase,
                minTimeBase,
                maxTimeBase,
            );
            if (this.game.config.timeBase !== timeBase) {
                this.game.config.timeBase = timeBase;
                changed = true;
                timeBaseChanged = true;
            }
        }

        for (const [setting, value] of [
            ["exhibitorTimeBase", config.exhibitorTimeBase],
            ["participantTimeBase", config.participantTimeBase],
        ] as const) {
            if (typeof value !== "number") continue;
            const timeBase = clampInteger(value, minTimeBase, maxTimeBase);
            if (this.game.config[setting] !== timeBase) {
                this.game.config[setting] = timeBase;
                changed = true;
                timeBaseChanged = true;
            }
        }

        if (typeof config.timeBonus === "number") {
            const timeBonus = clampInteger(
                config.timeBonus,
                minTimeBonus,
                maxTimeBonus,
            );
            if (this.game.config.timeBonus !== timeBonus) {
                this.game.config.timeBonus = timeBonus;
                changed = true;
            }
        }

        if (
            (config.timeType === "increment" || config.timeType === "delay") &&
            this.game.config.timeType !== config.timeType
        ) {
            this.game.config.timeType = config.timeType;
            changed = true;
        }

        if (
            typeof config.timeShared === "boolean" &&
            this.game.config.timeShared !== config.timeShared
        ) {
            this.game.config.timeShared = config.timeShared;
            changed = true;
        }

        for (const [setting, value] of [
            ["exhibitorTimeShared", config.exhibitorTimeShared],
            ["participantTimeShared", config.participantTimeShared],
        ] as const) {
            if (typeof value === "boolean" && this.game.config[setting] !== value) {
                this.game.config[setting] = value;
                changed = true;
                timeBaseChanged = true;
            }
        }

        if (typeof config.simultaneousExhibition === "boolean") {
            if (
                config.simultaneousExhibition &&
                !this.game.config.simultaneousExhibition
            )
                this.game.config.regularMatchNum = this.game.config.matchNum;
            if (
                !config.simultaneousExhibition &&
                this.game.config.simultaneousExhibition
            ) {
                this.game.config.matchNum = this.game.config.regularMatchNum;
                matchNumChanged = true;
            }
            if (
                this.game.config.simultaneousExhibition !==
                config.simultaneousExhibition
            ) {
                this.game.config.simultaneousExhibition =
                    config.simultaneousExhibition;
                changed = true;
                timeBaseChanged = true;
                simulChanged = true;
            }
        }

        if (typeof config.exhibitorID === "string") {
            const exhibitor = this.players.get(config.exhibitorID);
            if (
                exhibitor &&
                !exhibitor.isBot &&
                exhibitor.status === PlayerStatus.CONNECTED &&
                this.game.config.exhibitorID !== exhibitor.id
            ) {
                this.game.config.exhibitorID = exhibitor.id;
                changed = true;
            }
        }
        if (
            !this.game.config.simultaneousExhibition &&
            this.game.config.exhibitorID !== undefined
        ) {
            this.game.config.exhibitorID = undefined;
            changed = true;
        }

        if (
            typeof config.initialBoard === "string" &&
            config.initialBoard.trim().length > 0 &&
            this.game.config.initialBoard !== config.initialBoard.trim()
        ) {
            this.game.config.initialBoard = normalizeInitialBoard(config.initialBoard.trim());
            changed = true;
            initialBoardChanged = true;
        }

        if (this.game.config.simultaneousExhibition) {
            const initialBoard = this.game.config.initialBoard
                .split("+")
                .filter((variant) =>
                    variant !== "accolade" &&
                    variant !== "half-piece" &&
                    variant !== "koedem",
                )
                .join("+") || "default";
            if (initialBoard !== this.game.config.initialBoard) {
                this.game.config.initialBoard = initialBoard;
                changed = true;
                initialBoardChanged = true;
            }
        }

        if (
            (config.playerAssignment === "manual" ||
                config.playerAssignment === "random") &&
            this.game.config.playerAssignment !== config.playerAssignment
        ) {
            this.game.config.playerAssignment = config.playerAssignment;
            changed = true;
        }

        const hasHalfPiece = hasInitialBoardVariant(this.game.config.initialBoard, "half-piece");
        let pocketShare = config.pocketShare;
        if (hasHalfPiece !== hadHalfPiece) pocketShare = hasHalfPiece ? "shared" : "none";
        if (this.game.config.simultaneousExhibition) pocketShare = "disabled";
        if ((pocketShare === "color" || pocketShare === "shared" || pocketShare === "none" || pocketShare === "disabled") &&
            this.game.config.pocketShare !== pocketShare) {
            this.game.config.pocketShare = pocketShare;
            changed = true;
        }

        if (
            (config.dropAggression === "no-check" ||
                config.dropAggression === "no-mate" ||
                config.dropAggression === "mate") &&
            this.game.config.dropAggression !== config.dropAggression
        ) {
            this.game.config.dropAggression = config.dropAggression;
            changed = true;
        }

        if (
            (config.promotionType === "upgrade" ||
                config.promotionType === "steal") &&
            this.game.config.promotionType !== config.promotionType
        ) {
            this.game.config.promotionType = config.promotionType;
            changed = true;
        }

        if (
            typeof config.pawnDropRanks === "string" &&
            isValidPawnDropRanks(config.pawnDropRanks) &&
            this.game.config.pawnDropRanks !== config.pawnDropRanks
        ) {
            this.game.config.pawnDropRanks = config.pawnDropRanks;
            changed = true;
        }

        if (typeof config.pieceCooldown === "number") {
            const pieceCooldown = clampInteger(
                config.pieceCooldown,
                minCooldown,
                maxCooldown,
            );
            if (this.game.config.pieceCooldown !== pieceCooldown) {
                this.game.config.pieceCooldown = pieceCooldown;
                changed = true;
            }
        }

        if (typeof config.pocketCooldown === "number") {
            const pocketCooldown = clampInteger(
                config.pocketCooldown,
                minCooldown,
                maxCooldown,
            );
            if (this.game.config.pocketCooldown !== pocketCooldown) {
                this.game.config.pocketCooldown = pocketCooldown;
                changed = true;
            }
        }

        if (isHalfPieceFactor(config.halfPieceFactor) &&
            this.game.config.halfPieceFactor !== config.halfPieceFactor) {
            this.game.config.halfPieceFactor = config.halfPieceFactor;
            halfPieceFactorChanged = true;
            changed = true;
        }

        if (this.game.config.simultaneousExhibition) {
            const players = this.connectedPlayers().filter((player) => !player.isBot);
            const exhibitor = players.find(
                (player) => player.id === this.game.config.exhibitorID,
            ) ?? players.find((player) => player.id === this.hostID) ?? players[0];
            const exhibitorID = exhibitor?.id;
            const matchNum = Math.max(1, players.length - (exhibitor ? 1 : 0));
            if (this.game.config.exhibitorID !== exhibitorID) {
                this.game.config.exhibitorID = exhibitorID;
                changed = true;
            }
            if (this.game.config.matchNum !== matchNum) {
                this.game.config.matchNum = matchNum;
                changed = true;
                matchNumChanged = true;
            }
        }

        if (!changed) return false;

        if (matchNumChanged) this.rebuildMatches();
        if (initialBoardChanged || (halfPieceFactorChanged && hasHalfPiece))
            this.resetLobbyMatches();
        else if (!matchNumChanged && timeBaseChanged) this.updateLobbyMatchTimes();
        if (simulChanged && this.status === RoomStatus.LOBBY)
            for (const match of this.game.matches) {
                match.removePlayer(Color.WHITE);
                match.removePlayer(Color.BLACK);
            }

        return true;
    }

    private rebuildMatches(): void {
        const oldMatches = this.game.matches;
        const matches: Match[] = [];

        for (let index = 0; index < this.game.config.matchNum; index++) {
            const existing = oldMatches[index];
            const match = existing ?? new Match(0, index % 2 === 1);

            if (!existing) {
                match.lastMoveTime = Date.now();
                resetMatchChess(match, this.game.config.initialBoard);
                match.queued = { moves: [], color: Color.WHITE };
                match.flipped = index % 2 === 1;
            }

            match.whiteTime = this.getStartingTime(match, Color.WHITE);
            match.blackTime = this.getStartingTime(match, Color.BLACK);
            matches.push(match);
        }

        this.game.matches = matches;
    }

    private updateLobbyMatchTimes(): void {
        for (const match of this.game.matches) {
            match.whiteTime = this.getStartingTime(match, Color.WHITE);
            match.blackTime = this.getStartingTime(match, Color.BLACK);
            match.lastMoveTime = Date.now();
        }
    }

    private resetLobbyMatches(): void {
        for (const match of this.game.matches) {
            match.whiteTime = this.getStartingTime(match, Color.WHITE);
            match.blackTime = this.getStartingTime(match, Color.BLACK);
            match.lastMoveTime = Date.now();
            match.queued = { moves: [], color: Color.WHITE };
            resetMatchChess(match, this.game.config.initialBoard);
        }
    }
}

export class Game {
    config: GameConfig;
    matches: Match[];

    constructor() {
        this.config = new GameConfig();
        this.matches = [];
    }

    serialize(): SerializedGame {
        return {
            config: this.config.serialize(),
            matches: this.matches.map((match) => match.serialize()),
        };
    }

    static deserialize(data: SerializedGame): Game {
        const state = new Game();
        state.config = GameConfig.deserialize(data.config ?? {});
        state.matches = data.matches.map((matchData) =>
            Match.deserialize(matchData),
        );
        return state;
    }

    getFinalChess(matchIndex: number): Chess {
        const chess = this.matches[matchIndex].chess.clone();
        const rules = this.getMoveRules();
        for (const move of this.matches[matchIndex].queued.moves)
            chess.doMove(
                move,
                true,
                rules,
                0,
                rules.turnless ? Infinity : 0,
                rules.turnless ? Infinity : 0,
            );

        return chess;
    }

    doMove(
        matchIndex: number,
        move: Move,
        currentTime: number = Date.now(),
    ): void {
        const match = this.matches[matchIndex];
        const moverColor = move.from.loc === "pocket"
            ? move.from.color
            : match.chess.getPiece(move.from)?.color;
        const rules = this.getMoveRules();
        for (const board of this.matches) board.chess.recordRepetition(rules);
        const result = match.chess.doMove(
            move,
            false,
            this.getMoveRules(),
            currentTime,
            this.getPieceCooldownMs(),
            this.getPocketCooldownMs(),
        );
        this.moveResultEffects(matchIndex, move, result, currentTime);
        if (moverColor !== undefined) match.recordMove(moverColor, currentTime);
        // Captures and shared drops can also change another board's pockets.
        for (const board of this.matches) board.chess.recordRepetition(rules);
    }

    checkThreefoldRepetition(): number | undefined {
        const rules = this.getMoveRules();
        const index = this.matches.findIndex(match => match.chess.isThreefoldRepetition(rules));
        return index < 0 ? undefined : index;
    }

    canMove(
        matchIndex: number,
        move: Move,
        currentTime: number = Date.now(),
    ): boolean {
        if (this.config.pocketShare === "none") {
            const targets = this.getCaptureRecipientBoards(matchIndex);
            if (move.captureRecipient !== undefined &&
                !targets.includes(move.captureRecipient)) return false;
            if (targets.length > 1 && move.captureRecipient === undefined &&
                this.getCapturedPiece(matchIndex, move)) return false;
        }
        if (!hasInitialBoardVariant(this.config.initialBoard, "taijitu"))
            return true;

        const match = this.matches[matchIndex];
        return match.chess.canMoveFrom(move.from, currentTime);
    }

    getCaptureRecipientBoards(matchIndex: number): number[] {
        return [matchIndex - 1, matchIndex + 1].filter(
            index => index >= 0 && index < this.matches.length,
        );
    }

    getCapturedPiece(matchIndex: number, move: Move, premove = false): MoveResult["captured"] {
        const captured = this.matches[matchIndex].chess.clone().doMove(
            move, premove, this.getMoveRules(),
        ).captured;
        // Capturing the duck variant's king ends the game without a transfer.
        return this.getMoveRules().duck && captured?.type === PieceType.KING
            ? undefined : captured;
    }

    private getTeamPocketColor(matchIndex: number, team: Team): Color {
        return this.matches[matchIndex].getTeam(Color.WHITE) === team
            ? Color.WHITE : Color.BLACK;
    }

    getMoveRules(): MoveRules {
        const duck = hasInitialBoardVariant(this.config.initialBoard, "duck");
        const koedem = hasInitialBoardVariant(
            this.config.initialBoard,
            "koedem",
        );
        const taijitu = hasInitialBoardVariant(
            this.config.initialBoard,
            "taijitu",
        );
        return {
            duck,
            allowKingCapture: koedem || taijitu || duck,
            forcePocketKingDrop: koedem,
            accolade: hasInitialBoardVariant(
                this.config.initialBoard,
                "accolade",
            ),
            dropAggression: this.config.dropAggression,
            ...(this.config.pocketShare === "disabled" ||
                this.config.simultaneousExhibition
                ? { pocketDrops: false }
                : {}),
            turnless: taijitu,
        };
    }

    checkCapturedKing(matchIndex: number, move: Move): Team | undefined {
        if (!hasInitialBoardVariant(this.config.initialBoard, "taijitu") &&
            !hasInitialBoardVariant(this.config.initialBoard, "duck"))
            return undefined;
        if (move.to.loc !== "board") return undefined;

        const target = this.matches[matchIndex].chess.getPiece(move.to);
        if (target?.type !== PieceType.KING) return undefined;
        return this.matches[matchIndex].getTeam(invertColor(target.color));
    }

    private moveResultEffects(
        matchID: number,
        move: Move,
        result: MoveResult,
        currentTime: number,
    ): void {
        if (move.from.loc === "pocket" && move.from.type === PieceType.DUCK) return;
        if (result.captured) {
            if (this.getMoveRules().duck && result.captured.type === PieceType.KING) return;
            if (!this.config.simultaneousExhibition && this.config.pocketShare !== "disabled") {
                const team = this.matches[matchID].getTeam(invertColor(result.captured.color));
                const recipients = this.config.pocketShare === "none"
                    ? [move.captureRecipient ?? this.getCaptureRecipientBoards(matchID)[0]]
                    : this.matches.map((_, index) => index);
                // Koedem needs all the original kings to remain in play for its win condition.
                const koedemKing = result.captured.type === PieceType.KING &&
                    hasInitialBoardVariant(this.config.initialBoard, "koedem");
                const factor = !koedemKing && hasInitialBoardVariant(this.config.initialBoard, "half-piece")
                    ? this.config.halfPieceFactor : 1;
                for (const index of recipients) {
                    if (index === undefined) continue;
                    const colors = this.config.pocketShare === "shared"
                        ? [Color.WHITE, Color.BLACK]
                        : [this.getTeamPocketColor(index, team)];
                    for (const color of colors)
                        this.matches[index].chess.addToPocket({ ...result.captured, color }, factor);
                }
            }
        }

        if (!this.config.simultaneousExhibition && move.from.loc === "pocket" && this.config.pocketShare !== "none") {
            const team = this.matches[matchID].getTeam(move.from.color);
            for (let index = 0; index < this.matches.length; index++) {
                const colors = this.config.pocketShare === "shared"
                    ? [Color.WHITE, Color.BLACK]
                    : [this.getTeamPocketColor(index, team)];
                for (const color of colors) {
                    if (index === matchID && color === move.from.color) continue;
                    this.matches[index].chess.removeFromPocket(move.from.type, color);
                    this.matches[index].chess.setPocketCooldown(
                        color, currentTime + this.getPocketCooldownMs(),
                    );
                }
            }
        }
    }

    private getPieceCooldownMs(): number {
        return hasInitialBoardVariant(this.config.initialBoard, "taijitu")
            ? this.config.pieceCooldown * 1000
            : 0;
    }

    private getPocketCooldownMs(): number {
        return hasInitialBoardVariant(this.config.initialBoard, "taijitu")
            ? this.config.pocketCooldown * 1000
            : 0;
    }

    updateTime(currentTime: number = Date.now()): void {
        for (const match of this.matches) match.updateTime(currentTime);
    }

    getTeamTime(team: Team): number {
        let total = 0;

        for (const match of this.matches) {
            if (match.result !== undefined) continue;
            const color =
                (team === Team.BLUE) === match.flipped
                    ? Color.WHITE
                    : Color.BLACK;
            total += color === Color.WHITE ? match.whiteTime : match.blackTime;
        }

        return total;
    }

    checkTimeout(): {
        team: Team;
        player: Player;
        boardID: number;
        matchIndex: number;
    } | undefined {
        if (this.config.simultaneousExhibition) {
            const teamTimes = [Team.RED, Team.BLUE].flatMap((team) => {
                const shared = team === Team.RED
                    ? this.config.exhibitorTimeShared
                    : this.config.participantTimeShared;
                const side = this.getLowestTimeSide(team);
                if (!side) return [];
                return [{
                    team,
                    time: shared ? this.getTeamTime(team) : side.time,
                    player: side.player,
                    boardID: side.boardID,
                }];
            });
            const expired = teamTimes
                .filter(({ time }) => time <= 0)
                .sort((a, b) => a.time - b.time)[0];
            return expired
                ? {
                    team: expired.team,
                    player: expired.player,
                    boardID: expired.boardID,
                    matchIndex: expired.boardID,
                }
                : undefined;
        }

        if (this.config.timeShared) {
            const blueTime = this.getTeamTime(Team.BLUE);
            const redTime = this.getTeamTime(Team.RED);

            if (blueTime > 0 && redTime > 0) return;

            const team = blueTime <= redTime ? Team.BLUE : Team.RED;
            const side = this.getLowestTimeSide(team);
            return side
                ? {
                    team,
                    player: side.player,
                    boardID: side.boardID,
                    matchIndex: side.boardID,
                }
                : undefined;
        }

        let minTime = Infinity;
        let minSide: Team | undefined;
        let minPlayer: Player | undefined;
        let minBoardID: number | undefined;

        for (const [boardID, match] of this.matches.entries()) {
            if (match.result !== undefined) continue;
            if (match.whiteTime < minTime) {
                minTime = match.whiteTime;
                minSide = match.getTeam(Color.WHITE);
                minPlayer = match.whitePlayer;
                minBoardID = boardID;
            }

            if (match.blackTime < minTime) {
                minTime = match.blackTime;
                minSide = match.getTeam(Color.BLACK);
                minPlayer = match.blackPlayer;
                minBoardID = boardID;
            }
        }

        return minTime > 0 || !minSide || !minPlayer || minBoardID === undefined
            ? undefined
            : {
                team: minSide,
                player: minPlayer,
                boardID: minBoardID,
                matchIndex: minBoardID,
            };
    }

    checkKingAccumulation(): Team | undefined {
        if (!hasInitialBoardVariant(this.config.initialBoard, "koedem"))
            return undefined;

        const kingCounts = new Map<Team, number>([
            [Team.BLUE, 0],
            [Team.RED, 0],
        ]);
        const countedPocketTeams = new Set<Team>();

        for (const match of this.matches) {
            for (const row of match.chess.board) {
                for (const piece of row) {
                    if (piece?.type !== PieceType.KING) continue;
                    const team = match.getTeam(piece.color);
                    kingCounts.set(team, (kingCounts.get(team) ?? 0) + 1);
                }
            }

            for (const color of [Color.WHITE, Color.BLACK]) {
                const pocketKings =
                    match.chess.getPocket(color).get(PieceType.KING) ?? 0;
                if (pocketKings <= 0) continue;
                const team = match.getTeam(color);
                if (this.config.pocketShare !== "none") {
                    if (countedPocketTeams.has(team)) continue;
                    countedPocketTeams.add(team);
                }
                kingCounts.set(team, (kingCounts.get(team) ?? 0) + pocketKings);
            }
        }

        if ((kingCounts.get(Team.BLUE) ?? 0) >= 4) return Team.BLUE;
        if ((kingCounts.get(Team.RED) ?? 0) >= 4) return Team.RED;
        return undefined;
    }

    private getLowestTimeSide(team: Team): {
        time: number;
        player: Player;
        boardID: number;
    } | undefined {
        let lowestTime = Infinity;
        let lowest: { time: number; player: Player; boardID: number } | undefined;

        for (const [boardID, match] of this.matches.entries()) {
            if (match.result !== undefined) continue;
            const color =
                (team === Team.BLUE) === match.flipped
                    ? Color.WHITE
                    : Color.BLACK;
            const time =
                color === Color.WHITE ? match.whiteTime : match.blackTime;
            const player = match.getPlayer(color);

            if (player && time < lowestTime) {
                lowestTime = time;
                lowest = { time, player, boardID };
            }
        }

        return lowest;
    }
}

function clampInteger(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, Math.round(value)));
}

function isValidPawnDropRanks(value: string): boolean {
    const match = value.match(/^([1-7])-([1-7])$/);
    if (!match) return false;

    return Number(match[1]) <= Number(match[2]);
}

function resetMatchChess(
    match: Match,
    initialBoard: GameConfig["initialBoard"],
): void {
    if (
        initialBoard === "random" ||
        hasInitialBoardVariant(initialBoard, "960")
    ) {
        match.chess.resetRandom();
        return;
    }

    match.chess.reset();
}

/**
 * Randomly assigns available players to teams, trimming overfull rooms to the
 * available board seats. Without manual assignments, each player's boards form
 * one contiguous run of board indexes.
 */
export function randomizeMatchPlayers(
    matches: Match[],
    availablePlayers: Player[],
    random: () => number = Math.random,
): boolean {
    const playersByID = new Map<string, Player>();
    for (const player of availablePlayers)
        if (player.status === PlayerStatus.CONNECTED) playersByID.set(player.id, player);

    for (const match of matches) {
        if (
            match.whitePlayer &&
            match.whitePlayer.status === PlayerStatus.CONNECTED
        )
            playersByID.set(match.whitePlayer.id, match.whitePlayer);
        if (
            match.blackPlayer &&
            match.blackPlayer.status === PlayerStatus.CONNECTED
        )
            playersByID.set(match.blackPlayer.id, match.blackPlayer);
    }

    const players = [...playersByID.values()];
    const result = randomizeUnassignedSeats(matches, players, random);
    if (result !== undefined) return result;

    if (players.length < 2 || matches.length === 0) return false;

    for (const match of matches) {
        match.removePlayer(Color.WHITE);
        match.removePlayer(Color.BLACK);
    }

    const seatedPlayers = shuffle(players, random).slice(0, matches.length * 2);

    // A team cannot contain more players than it has board positions. Keeping
    // the team sizes as close as possible also minimizes assignment imbalance.
    const smallerTeamSize = Math.floor(seatedPlayers.length / 2);
    const redCount =
        smallerTeamSize +
        (seatedPlayers.length % 2 === 1 && random() < 0.5 ? 1 : 0);
    const redPlayers = seatedPlayers.slice(0, redCount);
    const bluePlayers = seatedPlayers.slice(redCount);

    assignTeamBoards(matches, Team.RED, redPlayers, random);
    assignTeamBoards(matches, Team.BLUE, bluePlayers, random);
    return true;
}

function randomizeUnassignedSeats(
    matches: Match[],
    players: Player[],
    random: () => number,
): boolean | undefined {
    const availableIDs = new Set(players.map((player) => player.id));
    const assignedTeams = new Map<string, Team>();
    const teams = [];
    for (const team of [Team.RED, Team.BLUE]) {
        const open: { match: Match; color: Color }[] = [];
        const counts = new Map<Player, number>();
        for (const match of matches) {
            const color = match.getTeam(Color.WHITE) === team ? Color.WHITE : Color.BLACK;
            const player = match.getPlayer(color);
            if (player && availableIDs.has(player.id) && match.isPlayerAssigned(color)) {
                const assignedTeam = assignedTeams.get(player.id);
                if (assignedTeam && assignedTeam !== team) return false;
                assignedTeams.set(player.id, team);
                counts.set(player, (counts.get(player) ?? 0) + 1);
            } else {
                open.push({ match, color });
            }
        }
        teams.push({ open, counts, newPlayers: 0 });
    }
    if (assignedTeams.size === 0) return undefined;

    // Reserve a spot for each new player on the smaller team when there is room.
    shuffle(teams, random);
    for (const player of shuffle([...players], random)) {
        if (assignedTeams.has(player.id)) continue;
        const team = teams
            .filter(({ open, newPlayers }) => newPlayers < open.length)
            .sort((a, b) => a.counts.size - b.counts.size)[0];
        if (!team) break;
        team.counts.set(player, 0);
        team.newPlayers++;
    }
    if (teams.some(({ counts }) => counts.size === 0)) return false;

    // Leave the displayed seats intact when the locked assignments prevent a start.
    for (const { open } of teams)
        for (const { match, color } of open) match.removePlayer(color);

    // Players with fewer boards get first claim on the remaining spots.
    for (const { open, counts } of teams) {
        const candidates = shuffle([...counts.keys()], random);
        for (const { match, color } of open) {
            const player = candidates.reduce((least, candidate) =>
                counts.get(candidate)! < counts.get(least)! ? candidate : least,
            );
            match.setPlayer(player, color);
            counts.set(player, counts.get(player)! + 1);
        }
    }
    return true;
}

/**
 * Keeps manually selected seats and randomly fills the remaining seats with
 * connected players. A player may occupy several seats, but never both teams.
 */
export function fillEmptyMatchPlayers(
    matches: Match[],
    availablePlayers: Player[],
    random: () => number = Math.random,
): boolean {
    const connectedByID = new Map(
        availablePlayers
            .filter((player) => player.status === PlayerStatus.CONNECTED)
            .map((player) => [player.id, player]),
    );
    const result = randomizeUnassignedSeats(matches, [...connectedByID.values()], random);
    if (result !== undefined) return result;

    const teamByPlayerID = new Map<string, Team>();

    for (const match of matches) {
        for (const team of [Team.RED, Team.BLUE]) {
            const player = match.getPlayerTeam(team);
            if (!player) continue;
            if (!connectedByID.has(player.id)) {
                setMatchPlayerTeam(match, team, undefined);
                continue;
            }

            const existingTeam = teamByPlayerID.get(player.id);
            if (existingTeam && existingTeam !== team) return false;
            teamByPlayerID.set(player.id, team);
        }
    }

    for (const team of [Team.RED, Team.BLUE]) {
        const candidates = shuffle(
            [...connectedByID.values()].filter(
                (player) => teamByPlayerID.get(player.id) !== oppositeTeam(team),
            ),
            random,
        );
        if (candidates.length === 0) return false;

        let candidateIndex = 0;
        for (const match of matches) {
            if (match.getPlayerTeam(team)) continue;
            const player = candidates[candidateIndex++ % candidates.length];
            teamByPlayerID.set(player.id, team);
            setMatchPlayerTeam(match, team, player);
        }
    }

    return matches.every((match) => match.whitePlayer && match.blackPlayer);
}

function oppositeTeam(team: Team): Team {
    return team === Team.RED ? Team.BLUE : Team.RED;
}

function assignTeamBoards(
    matches: Match[],
    team: Team,
    players: Player[],
    random: () => number,
): void {
    const orderedPlayers = shuffle(players, random);
    const minimumBoards = Math.floor(matches.length / orderedPlayers.length);
    let extraBoards = matches.length % orderedPlayers.length;
    let boardIndex = 0;

    for (const player of orderedPlayers) {
        const boardCount = minimumBoards + (extraBoards-- > 0 ? 1 : 0);
        for (let offset = 0; offset < boardCount; offset++)
            setMatchPlayerTeam(matches[boardIndex++], team, player);
    }
}

function setMatchPlayerTeam(
    match: Match,
    team: Team,
    player: Player | undefined,
    assigned = false,
): void {
    const color = (team === Team.BLUE) === match.flipped ? Color.WHITE : Color.BLACK;
    if (player) match.setPlayer(player, color, assigned);
    else match.removePlayer(color);
}

function shuffle<T>(items: T[], random: () => number): T[] {
    for (let index = items.length - 1; index > 0; index--) {
        const target = Math.floor(random() * (index + 1));
        [items[index], items[target]] = [items[target], items[index]];
    }
    return items;
}

export class Match {
    private static readonly premoveRefundLimitMs = 200;
    chess: Chess;
    whitePlayer: Player | undefined;
    blackPlayer: Player | undefined;
    private whitePlayerAssigned = false;
    private blackPlayerAssigned = false;
    whiteTime: number;
    blackTime: number;
    queued: { moves: Move[]; color: Color };
    lastMoveTime: number | undefined;
    whiteMoved: boolean;
    blackMoved: boolean;
    flipped: boolean; // normal has bottom as white
    result: MatchResult | undefined;
    resultReason: string | undefined;
    drawOfferBy: string | undefined;

    constructor(time: number = 0, flipped: boolean = false) {
        this.chess = new Chess();
        this.whitePlayer = undefined;
        this.blackPlayer = undefined;
        this.whiteTime = time;
        this.blackTime = time;
        this.queued = { moves: [], color: Color.WHITE };
        this.lastMoveTime = Date.now();
        this.whiteMoved = true;
        this.blackMoved = true;
        this.flipped = flipped;
        this.result = undefined;
        this.resultReason = undefined;
        this.drawOfferBy = undefined;
    }

    serialize(): SerializedMatch {
        return {
            chess: this.chess.serialize(),
            whitePlayer: this.whitePlayer,
            blackPlayer: this.blackPlayer,
            whitePlayerAssigned: this.isPlayerAssigned(Color.WHITE),
            blackPlayerAssigned: this.isPlayerAssigned(Color.BLACK),
            whiteTime: this.whiteTime,
            blackTime: this.blackTime,
            queued: this.queued,
            lastMoveTime: this.lastMoveTime,
            whiteMoved: this.whiteMoved,
            blackMoved: this.blackMoved,
            flipped: this.flipped,
            result: this.result,
            resultReason: this.resultReason,
            drawOfferBy: this.drawOfferBy,
        };
    }

    static deserialize(data: SerializedMatch): Match {
        const match = new Match();
        match.chess = Chess.deserialize(data.chess);
        match.whitePlayer = data.whitePlayer;
        match.blackPlayer = data.blackPlayer;
        match.whitePlayerAssigned = data.whitePlayerAssigned === true;
        match.blackPlayerAssigned = data.blackPlayerAssigned === true;
        match.whiteTime = data.whiteTime;
        match.blackTime = data.blackTime;
        match.queued = data.queued;
        match.lastMoveTime = data.lastMoveTime;
        match.whiteMoved = data.whiteMoved !== false;
        match.blackMoved = data.blackMoved !== false;
        match.flipped = data.flipped;
        match.result = data.result;
        match.resultReason = data.resultReason;
        match.drawOfferBy = data.drawOfferBy;
        return match;
    }

    getPlayer(color: Color): Player | undefined {
        return color ? this.whitePlayer : this.blackPlayer;
    }

    getTeam(color: Color): Team {
        return (color === Color.WHITE) === this.flipped ? Team.BLUE : Team.RED;
    }

    getPlayerTeam(team: Team): Player | undefined {
        return (team === Team.BLUE) === this.flipped
            ? this.whitePlayer
            : this.blackPlayer;
    }

    isPlayerAssigned(color: Color): boolean {
        return color === Color.WHITE
            ? Boolean(this.whitePlayer && this.whitePlayerAssigned)
            : Boolean(this.blackPlayer && this.blackPlayerAssigned);
    }

    setPlayer(player: Player, color: Color, assigned = false): void {
        if (color === Color.WHITE) {
            this.whitePlayer = player;
            this.whitePlayerAssigned = assigned;
        } else {
            this.blackPlayer = player;
            this.blackPlayerAssigned = assigned;
        }
    }

    removePlayer(color: Color): void {
        if (color === Color.WHITE) {
            this.whitePlayer = undefined;
            this.whitePlayerAssigned = false;
        } else {
            this.blackPlayer = undefined;
            this.blackPlayerAssigned = false;
        }
    }

    hasBothPlayersMoved(): boolean {
        return this.whiteMoved && this.blackMoved;
    }

    recordMove(color: Color, currentTime: number = Date.now()): void {
        const hadBothMoved = this.hasBothPlayersMoved();
        if (color === Color.WHITE) this.whiteMoved = true;
        else this.blackMoved = true;
        if (!hadBothMoved && this.hasBothPlayersMoved())
            this.lastMoveTime = currentTime;
    }

    updateTime(currentTime: number = Date.now(), premove = false): void {
        if (!this.lastMoveTime) return;

        if (this.hasBothPlayersMoved()) {
            const elapsed = currentTime - this.lastMoveTime;
            const charged = premove
                ? Math.max(0, elapsed - Match.premoveRefundLimitMs)
                : elapsed;
            if (this.chess.turn) this.whiteTime -= charged;
            else this.blackTime -= charged;
        }

        this.lastMoveTime = currentTime;
    }
}
