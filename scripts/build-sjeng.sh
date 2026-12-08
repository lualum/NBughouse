#!/bin/sh
set -eu
cd "$(dirname "$0")/../public/assets/engine/sjeng"
"${EMCC:-emcc}" -O3 -std=gnu99 -Wno-deprecated-non-prototype -Wno-parentheses -Wno-unused-value \
    bridge.c src/attacks.c src/crazy.c src/epd.c src/learn.c src/partner.c src/seval.c \
    src/ttable.c src/book.c src/ecache.c src/eval.c src/moves.c src/search.c \
    src/utils.c src/proof.c src/neval.c src/rcfile.c src/leval.c src/draw.c src/see.c src/segtb.c \
    -sMODULARIZE=1 -sEXPORT_NAME=createSjeng -sENVIRONMENT=worker,node \
    -sEXPORTED_RUNTIME_METHODS=cwrap -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 \
    -sSTACK_SIZE=8388608 -o sjeng.js
