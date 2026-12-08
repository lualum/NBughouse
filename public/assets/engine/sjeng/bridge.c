/* Browser bridge for Sjeng Free 11.2. GPL-2.0-or-later, like Sjeng. */
#define main sjeng_cli_main
#include "src/sjeng.c"
#undef main
#include <emscripten.h>

static const char *root_moves;
static double deadline;
static char best_move[8];

/* No filesystem opening books or persistent learning in the browser build. */
uint32_t bookpos[400], booktomove[400], bookidx;
move_s choose_binary_book_move(void) { return dummy; }

int sjeng_interrupted(void) {
    return emscripten_get_now() >= deadline;
}

int sjeng_root_allowed(move_s move) {
    char coordinate[8];
    const char *cursor = root_moves;
    comp_to_coord(move, coordinate);
    if (coordinate[1] == '@') coordinate[0] = toupper(coordinate[0]);
    size_t length = strlen(coordinate);
    while (*cursor) {
        const char *end = strchr(cursor, ' ');
        if (!end) end = cursor + strlen(cursor);
        if ((size_t)(end - cursor) == length && !strncmp(cursor, coordinate, length)) return 1;
        cursor = *end ? end + 1 : end;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE void sjeng_init(void) {
    read_rcfile();
    initialize_zobrist();
    Variant = Bughouse;
    memcpy(material, zh_material, sizeof(zh_material));
    init_game();
    initialize_hash();
    clear_tt();
    reset_ecache();
    xb_mode = 2;
    post = FALSE;
    is_pondering = is_analyzing = allow_pondering = FALSE;
    SEGTB = FALSE;
    moves_to_tc = 40;
    min_per_game = 5;
    time_left = opp_time = 30000;
    my_rating = opp_rating = 2000;
    tradefreely = 1;
}

/* Accept the app's pocket FEN without changing its timing-model snapshots. */
EMSCRIPTEN_KEEPALIVE const char *sjeng_search(const char *fen, int depth, const char *legal, int milliseconds) {
    char position[512], holdings[512] = "holding [";
    int promoted_squares[64], promoted_count = 0;
    int rank = 7, file = 0, previous = 0;
    size_t out = 0, hand = strlen(holdings);
    const char *cursor = fen;
    if (depth < 1 || depth > 9 || !*legal || strlen(fen) >= sizeof(position) - 1) return "";
    init_game();
    memset(is_promoted, 0, sizeof(is_promoted));
    while (*cursor && *cursor != '[' && *cursor != ' ') {
        char ch = *cursor++;
        if (ch == '~') { promoted_squares[promoted_count++] = previous; continue; }
        position[out++] = ch;
        if (ch == '/') { rank--; file = 0; }
        else if (isdigit(ch)) file += ch - '0';
        else { previous = 26 + rank * 12 + file; file++; }
    }
    const char *pocket = cursor;
    if (*cursor == '[') { while (*cursor && *cursor != ']') cursor++; if (*cursor) cursor++; }
    strcpy(position + out, cursor);
    setup_epd_line(position);
    for (int i = 0; i < promoted_count; i++) is_promoted[squares[promoted_squares[i]]] = 1;
    comp_color = white_to_move;
    for (int color = 0; color < 2; color++) {
        if (*pocket == '[') for (const char *p = pocket + 1; *p && *p != ']'; p++)
            if ((color == WHITE && isupper(*p)) || (color == BLACK && islower(*p))) holdings[hand++] = *p;
        holdings[hand++] = ']';
        if (color == WHITE) { holdings[hand++] = ' '; holdings[hand++] = '['; }
    }
    holdings[hand] = 0;
    userealholdings = 1;
    ProcessHoldings(holdings);
    strcpy(realholdings, holdings);
    initialize_hash();
    clear_tt();
    reset_ecache();
    memset(hash_history, 0, sizeof(hash_history));
    move_number = 0;
    root_to_move = ToMove;
    result = no_result;
    must_sit = FALSE;
    must_go = 1;
    partnerdead = go_fast = FALSE;
    time_cushion = inc = 0;
    maxdepth = depth; /* Sjeng's native sd control, with no custom skill weakening. */
    fixed_time = (milliseconds + 9) / 10;
    if (fixed_time < 1) fixed_time = 1;
    root_moves = legal;
    deadline = emscripten_get_now() + milliseconds;
    move_s best = think();
    if (!best.target || !sjeng_root_allowed(best)) return "";
    comp_to_coord(best, best_move);
    if (best_move[1] == '@') best_move[0] = toupper(best_move[0]);
    return best_move;
}
