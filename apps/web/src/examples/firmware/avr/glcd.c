/* glcd.c: line drawing on a 128 x 64 graphic LCD (ST7920, serial mode).
 * The picture is drawn into a 1 KB frame buffer, one bit per dot: a border,
 * both diagonals (Bresenham's line algorithm) and a circle of radius 20 in
 * the middle (the midpoint circle algorithm), then copied to the display.
 *
 * Serial link on the hardware SPI at 1 MHz (the ST7920's serial clock is
 * slow): CS (RS) D10 high while sending, SID (R/W) D11, SCLK (E) D13; PSB
 * tied low selects serial mode. Each byte goes as a sync
 * byte (0xF8 instruction, 0xFA data) and then its two nibbles, each in the
 * top half of a byte. */
#include "lib.h"

static uint8_t fb[64][16]; /* rows, then bytes left to right, bit 7 leftmost */

static void dot(int16_t x, int16_t y) {
    if (x >= 0 && x < 128 && y >= 0 && y < 64) fb[y][x >> 3] |= 0x80 >> (x & 7);
}

static int16_t absv(int16_t v) {
    return v < 0 ? -v : v;
}

static void line(int16_t x0, int16_t y0, int16_t x1, int16_t y1) {
    int16_t dx = absv(x1 - x0), dy = -absv(y1 - y0);
    int8_t sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    int16_t err = dx + dy;
    for (;;) {
        dot(x0, y0);
        if (x0 == x1 && y0 == y1) return;
        int16_t e2 = 2 * err;
        if (e2 >= dy) err += dy, x0 += sx;
        if (e2 <= dx) err += dx, y0 += sy;
    }
}

static void circle(int16_t cx, int16_t cy, int16_t r) {
    int16_t x = r, y = 0, err = 1 - r;
    while (x >= y) {
        /* One point in each of the eight octants. */
        dot(cx + x, cy + y), dot(cx + y, cy + x), dot(cx - y, cy + x), dot(cx - x, cy + y);
        dot(cx - x, cy - y), dot(cx - y, cy - x), dot(cx + y, cy - x), dot(cx + x, cy - y);
        y++;
        if (err < 0) {
            err += 2 * y + 1;
        } else {
            x--;
            err += 2 * (y - x) + 1;
        }
    }
}

static void send(uint8_t sync, uint8_t b) {
    PORTB |= 0x04;
    spi_xfer(sync);
    spi_xfer(b & 0xF0);
    spi_xfer(b << 4);
    PORTB &= ~0x04;
    delay_us(80); /* longest instruction time (72 us) */
}

#define CMD(c) send(0xF8, c)

int main(void) {
    DDRB |= 0x04;
    spi_init(1); /* fosc / 16 */
    delay_ms(50); /* power-on */
    CMD(0x30);    /* basic instruction set */
    CMD(0x0C);    /* display on */
    CMD(0x34);    /* extended set ... */
    CMD(0x36);    /* ... graphics display on */
    line(0, 0, 127, 0), line(127, 0, 127, 63), line(127, 63, 0, 63), line(0, 63, 0, 0);
    line(0, 0, 127, 63), line(0, 63, 127, 0);
    circle(64, 32, 20);
    /* GDRAM: rows 0-31 of the top half are words 0-7, the bottom half words 8-15. */
    for (uint8_t y = 0; y < 64; y++) {
        CMD(0x80 | (y & 31)); /* vertical address, */
        CMD(0x80 | (y < 32 ? 0 : 8)); /* then horizontal */
        for (uint8_t k = 0; k < 16; k++) send(0xFA, fb[y][k]);
    }
    for (;;) {
    }
}
