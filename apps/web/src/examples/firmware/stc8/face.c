/*
 * STC8G1K08A at 11.0592 MHz: an EMO-like robot face on a 128 x 64 SSD1306
 * OLED module on I2C (address 0x3C; SCL on P3.2 and SDA on P3.3, both open
 * drain with the module's pull-ups). The button on P5.5, to ground with the
 * port pull-up on, steps through the moods: looking around, happy, angry,
 * sad, talking, surprised and sleepy.
 *
 * Nothing is a bitmap: each column of an eye or the mouth is one lit span,
 * worked out from a few numbers (`Face`). A mood sets where these should
 * go, and every frame moves them a step closer, so one look melts into the
 * next. Only a part that changed is sent.
 */
#include "stc8g.h"

#define SCL P32
#define SDA P33
#define BUTTON P55
#define INT3 0x20 /* its falling edge: enable in INTCLKO, flag in AUXINTIF */

#define T0_RELOAD (65536 - 11059) /* 1 ms of SYSclk */
#define OLED_WRITE 0x78 /* address 0x3C, write */
#define COMMANDS 0x00 /* control byte: commands follow */
#define DATA 0x40 /* control byte: display data follows */

/* Upright on the module, vertical addressing (a column at a time, top to
 * bottom), charge pump on, display on. */
static __code const uint8_t INIT[] = {
    0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20, 0x01, 0xA1,
    0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF,
};

enum { LOOK, HAPPY, ANGRY, SAD, TALK, SURPRISED, SLEEPY, MOODS };

/* What the face looks like, in dots. */
enum {
    X, /* the whole face to the right (8: middle) */
    Y, /* and down (3: middle) */
    HEIGHT, /* of the eyes */
    INNER, /* upper lid over the eyes' inner ends ... */
    OUTER, /* ... and over the outer ends */
    CHEEK, /* pushes the eyes up from below, in an arch */
    CURVE, /* mouth: 8 is straight, more smiles, less is sad */
    OPEN, /* mouth: how far open */
    WIDE, /* mouth: half its width, up to 12 */
    PARTS
};

static __code const uint8_t MOOD[MOODS][PARTS] = {
    {8, 3, 36, 0, 0, 0, 15, 0, 11}, /* looking around */
    {8, 3, 34, 0, 0, 24, 16, 4, 12}, /* happy */
    {8, 3, 32, 17, 0, 0, 3, 0, 10}, /* angry */
    {8, 5, 32, 0, 17, 0, 1, 0, 10}, /* sad */
    {8, 3, 36, 0, 0, 0, 11, 0, 10}, /* talking */
    {8, 3, 44, 0, 0, 0, 8, 8, 5}, /* surprised */
    {8, 5, 34, 26, 26, 0, 9, 0, 6}, /* sleepy */
};
/* The most each moves in a frame. The window sent for a part is 4 dots
 * wider on both sides, so a step of X must not be longer. */
static __code const uint8_t STEP[PARTS] = {4, 1, 16, 5, 5, 6, 3, 4, 2};

/* Where it looks, one after the other: X and Y. */
static __code const uint8_t GAZE[8][2] = {{8, 3}, {0, 3}, {0, 1}, {8, 3}, {16, 3}, {16, 5}, {8, 1}, {8, 3}};
/* How far the mouth opens from one syllable to the next. */
static __code const uint8_t SPEECH[8] = {8, 2, 6, 0, 8, 4, 7, 0};

/* By the distance from the nearer end: rounded corners and the cheeks' arch
 * of the 28 dot wide eyes, and the bend of the 24 dot wide mouth. */
static __code const uint8_t CORNER[14] = {7, 5, 3, 2, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0};
static __code const uint8_t ARCH[14] = {15, 13, 11, 9, 8, 6, 5, 4, 3, 2, 1, 1, 0, 0};
static __code const uint8_t BEND[12] = {16, 13, 11, 9, 7, 5, 4, 2, 1, 1, 0, 0};

static uint8_t now[PARTS], goal[PARTS];

static void sleep_ms(uint8_t ms) {
    while (ms--) {
        TL0 = T0_RELOAD & 0xFF;
        TH0 = T0_RELOAD >> 8;
        TF0 = 0;
        while (!TF0)
            ;
    }
}

/* About 1.5 us: the bus's shortest low time is 1.3 us, its high time 0.6 us. */
static void wait(void) {
    __asm
    nop
    nop
    nop
    nop
    nop
    nop
    nop
    nop
    nop
    nop
    __endasm;
}

static void start(void) {
    SDA = 1;
    SCL = 1;
    wait();
    SDA = 0;
    wait();
    SCL = 0;
}

static void stop(void) {
    SDA = 0;
    wait();
    SCL = 1;
    wait();
    SDA = 1;
    wait();
}

/* One byte, most significant bit first, then the display's acknowledge
 * clock (not checked: the display only listens). */
static void put(uint8_t b) {
    uint8_t k;
    for (k = 0; k < 8; k++) {
        SDA = b & 0x80 ? 1 : 0;
        b <<= 1;
        wait();
        SCL = 1;
        wait();
        SCL = 0;
    }
    SDA = 1;
    wait();
    SCL = 1;
    wait();
    SCL = 0;
}

static void begin(uint8_t control) {
    start();
    put(OLED_WRITE);
    put(control);
}

/* The rectangle that following data fills: columns and pages. */
static void window(uint8_t col, uint8_t cols, uint8_t page, uint8_t pages) {
    begin(COMMANDS);
    put(0x21);
    put(col);
    put(col + cols - 1);
    put(0x22);
    put(page);
    put(page + pages - 1);
    stop();
}

static void clear(void) {
    uint16_t n = 128 * 8;
    window(0, 128, 0, 8);
    begin(DATA);
    while (n--)
        put(0);
    stop();
}

/* One column of a window, lit from row `top` to just above row `bottom`. */
static void column(uint8_t top, uint8_t bottom, uint8_t page, uint8_t pages) {
    uint8_t row = page * 8;
    while (pages--) {
        uint8_t dots = 0xFF;
        if (top >= row + 8 || bottom <= row)
            dots = 0;
        else {
            if (top > row)
                dots <<= top - row;
            if (bottom < row + 8)
                dots &= 0xFF >> (row + 8 - bottom);
        }
        put(dots);
        row += 8;
    }
}

/* An eye whose left end is at column `at`; `left`: the one on the left, with
 * its inner end on the right. */
static void eye(uint8_t at, uint8_t left) {
    uint8_t half = now[HEIGHT] / 2, k;
    window(at - 4, 36, 1, 6);
    begin(DATA);
    for (k = 0; k < 36; k++) {
        uint8_t top = 0, bottom = 0;
        if (k >= 4 && k < 32) {
            uint8_t i = k - 4, end = i < 14 ? i : 27 - i;
            uint8_t in = left ? i : 27 - i, out = 27 - in;
            uint8_t corner = CORNER[end];
            if (corner >= half)
                corner = half - 1;
            top = 27 + now[Y] - half + corner;
            bottom = 27 + now[Y] + half - corner;
            top += (uint16_t)(now[INNER] * in + now[OUTER] * out) >> 5;
            if (now[CHEEK] > ARCH[end])
                bottom -= now[CHEEK] - ARCH[end];
        }
        column(top, bottom, 1, 6);
    }
    stop();
}

static void mouth(void) {
    uint8_t from = 12 - now[WIDE], k;
    window(40 + now[X], 32, 5, 3);
    begin(DATA);
    for (k = 0; k < 32; k++) {
        uint8_t top = 0, bottom = 0;
        if (k >= 4 && k < 28) {
            uint8_t i = k - 4, end = i < 12 ? i : 23 - i;
            if (end >= from) {
                uint8_t bend = BEND[end], round = end - from;
                round = round == 0 ? 1 : 0;
                if (now[OPEN] > 3 && end - from < 3)
                    round = 3 - (end - from);
                top = 44 + now[Y];
                if (now[CURVE] >= 8)
                    top -= (uint8_t)((now[CURVE] - 8) * bend) >> 4;
                else
                    top += (uint8_t)((8 - now[CURVE]) * bend) >> 4;
                bottom = top + 4 + now[OPEN] - round;
                top += round;
            }
        }
        column(top, bottom, 5, 3);
    }
    stop();
}

/* Where the parts should be in frame `t` of a mood. */
static void aim(uint8_t mood, uint8_t t) {
    uint8_t k;
    for (k = 0; k < PARTS; k++)
        goal[k] = MOOD[mood][k];
    switch (mood) {
    case LOOK:
        k = t >> 4 & 7;
        goal[X] = GAZE[k][0];
        goal[Y] = GAZE[k][1];
        break;
    case HAPPY: /* bounces */
        goal[Y] = t & 8 ? 1 : 4;
        break;
    case ANGRY: /* trembles now and then */
        if ((t & 31) < 6)
            goal[X] = t & 1 ? 6 : 10;
        break;
    case SAD: /* looks slowly from side to side */
        goal[X] = t & 32 ? 5 : 11;
        break;
    case TALK:
        goal[OPEN] = SPEECH[t >> 1 & 7];
        if (t & 32)
            goal[X] = 11;
        break;
    case SLEEPY: /* the lids fall and rise again */
        if (t & 32)
            goal[INNER] = goal[OUTER] = 32;
        break;
    }
    /* A blink of two frames, if no lid or cheek is on the eyes. */
    if (!(goal[INNER] | goal[OUTER] | goal[CHEEK]) && (t & 63) >= 40 && (t & 63) < 42)
        goal[HEIGHT] = 4;
}

/* Move every part a step towards its goal, and draw those that changed. */
static void step(void) {
    uint8_t k, eyes = 0, lips = 0;
    for (k = 0; k < PARTS; k++) {
        uint8_t is = now[k], to = goal[k], most = STEP[k];
        if (is == to)
            continue;
        if (is < to)
            now[k] = to - is > most ? is + most : to;
        else
            now[k] = is - to > most ? is - most : to;
        if (k <= CHEEK)
            eyes = 1;
        if (k <= Y || k >= CURVE)
            lips = 1;
    }
    if (eyes) {
        eye(6 + now[X], 1);
        eye(78 + now[X], 0);
    }
    if (lips)
        mouth();
}

void program(void) {
    uint8_t k, mood = LOOK, t = 0, held = 0;
    P3M1 = 0x0C; /* P3.2 and P3.3 open drain */
    P3M0 = 0x0C;
    SCL = 1;
    SDA = 1;
    P5M1 = 0x20; /* P5.5 an input ... */
    P5M0 = 0x00;
    P_SW2 = 0x80;
    P5PU = 0x20; /* ... with the port pull-up */
    P_SW2 = 0x00;
    AUXR = 0x80; /* Timer 0 from SYSclk */
    TR0 = 1;
    sleep_ms(80); /* the display's supply settles */
    begin(COMMANDS);
    for (k = 0; k < sizeof INIT; k++)
        put(INIT[k]);
    stop();
    clear();
    /* It wakes up: the eyes open from a line, the mouth from a dot. */
    for (k = 0; k < PARTS; k++)
        now[k] = MOOD[LOOK][k];
    now[HEIGHT] = 4;
    now[WIDE] = 1;
    /* No interrupt runs (EA stays 0): only the flag is used. The pull-up
     * switching on was no falling edge, but start clean. */
    INTCLKO = INT3;
    AUXINTIF &= ~INT3;
    for (;;) {
        /* The flag keeps a press shorter than a frame. Edges while the
         * button was down a frame ago are its bouncing. */
        if (AUXINTIF & INT3 && !held) {
            mood = (mood + 1) % MOODS;
            t = 0;
        }
        AUXINTIF &= ~INT3;
        held = !BUTTON;
        aim(mood, t++);
        step();
        sleep_ms(40);
    }
}
