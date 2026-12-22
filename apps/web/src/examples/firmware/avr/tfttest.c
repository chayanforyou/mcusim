/* tfttest.c: a display test on a 240 x 320 ILI9341 TFT (the 14-pin module)
 * over the hardware SPI at 8 MHz: SDI D11, SCK D13; CS D10, DC D9 (low for
 * a command byte), RESET D8. It shows, over and over, half a second each:
 *   1. the whole screen red, green, blue, white and black;
 *   2. eight colour columns;
 *   3. a grid of 6 x 8 cells, each of its own colour;
 *   4. lines: a mesh, then fans from two corners;
 *   5. squares: outlines one inside the other, then filled ones. */
#include "lib.h"

#define WIDTH 240
#define HEIGHT 320

#define RED 0xF800
#define GREEN 0x07E0
#define BLUE 0x001F
#define WHITE 0xFFFF
#define BLACK 0x0000
#define YELLOW 0xFFE0
#define CYAN 0x07FF
#define MAGENTA 0xF81F

static const __flash uint16_t SCREENS[5] = {RED, GREEN, BLUE, WHITE, BLACK};
static const __flash uint16_t COLOURS[8] = {WHITE, YELLOW, CYAN, GREEN, MAGENTA, RED, BLUE, BLACK};

static void cmd(uint8_t c) {
    PORTB &= ~0x02; /* DC low: command */
    spi_xfer(c);
    PORTB |= 0x02; /* parameters and pixels are data */
}

static void data16(uint16_t v) {
    spi_xfer(v >> 8);
    spi_xfer(v);
}

/* A filled rectangle: the address window, then its pixels. */
static void fill(uint16_t x, uint16_t y, uint16_t w, uint16_t h, uint16_t colour) {
    cmd(0x2A); /* CASET */
    data16(x), data16(x + w - 1);
    cmd(0x2B); /* PASET */
    data16(y), data16(y + h - 1);
    cmd(0x2C); /* RAMWR */
    for (; h; h--)
        for (uint16_t n = w; n; n--) data16(colour);
}

static void clear(void) {
    fill(0, 0, WIDTH, HEIGHT, BLACK);
}

static int16_t absv(int16_t v) {
    return v < 0 ? -v : v;
}

/* Bresenham's line, dot by dot. */
static void line(int16_t x0, int16_t y0, int16_t x1, int16_t y1, uint16_t colour) {
    int16_t dx = absv(x1 - x0), dy = -absv(y1 - y0);
    int8_t sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    int16_t err = dx + dy;
    for (;;) {
        fill(x0, y0, 1, 1, colour);
        if (x0 == x1 && y0 == y1) return;
        int16_t e2 = 2 * err;
        if (e2 >= dy) err += dy, x0 += sx;
        if (e2 <= dx) err += dx, y0 += sy;
    }
}

/* The outline of a square, two dots thick. */
static void outline(uint16_t x, uint16_t y, uint16_t side, uint16_t colour) {
    fill(x, y, side, 2, colour);
    fill(x, y + side - 2, side, 2, colour);
    fill(x, y, 2, side, colour);
    fill(x + side - 2, y, 2, side, colour);
}

static void hold(void) {
    delay_ms(500);
}

static void screens(void) {
    for (uint8_t k = 0; k < 5; k++) {
        fill(0, 0, WIDTH, HEIGHT, SCREENS[k]);
        hold();
    }
}

static void columns(void) {
    for (uint8_t k = 0; k < 8; k++) fill(30 * k, 0, 30, HEIGHT, COLOURS[k]);
    hold();
}

/* More red to the right, more green downwards, blue the other way round. */
static void grid(void) {
    for (uint8_t row = 0; row < 8; row++)
        for (uint8_t col = 0; col < 6; col++) {
            uint16_t red = 6 * col, green = 9 * row, blue = 31 - 6 * col;
            fill(40 * col, 40 * row, 40, 40, red << 11 | green << 5 | blue);
        }
    hold();
}

static void lines(void) {
    clear();
    for (uint16_t x = 0; x < WIDTH; x += 20) fill(x, 0, 1, HEIGHT, CYAN);
    for (uint16_t y = 0; y < HEIGHT; y += 20) fill(0, y, WIDTH, 1, YELLOW);
    hold();
    clear();
    for (uint16_t y = 0; y < HEIGHT; y += 40) {
        line(0, 0, WIDTH - 1, y, GREEN);
        line(WIDTH - 1, HEIGHT - 1, 0, y, MAGENTA);
    }
    hold();
}

static void squares(void) {
    clear();
    for (uint8_t k = 0; k < 7; k++) outline(15 * k, 40 + 15 * k, WIDTH - 30 * k, COLOURS[k]);
    hold();
    clear();
    for (uint8_t k = 0; k < 7; k++) fill(25 * k, 20 + 35 * k, 70, 70, COLOURS[k]);
    hold();
}

int main(void) {
    DDRB |= 0x07;  /* RESET PB0, DC PB1, CS PB2 */
    PORTB = 0x06;  /* in reset, CS and DC high */
    spi_init(0);
    SPSR = 0x01;   /* SPI2X: fosc / 2 */
    delay_ms(10);
    PORTB |= 0x01; /* out of reset */
    delay_ms(120);
    PORTB &= ~0x04; /* select the display for good */
    cmd(0x11);      /* SLPOUT */
    delay_ms(120);
    cmd(0x3A);      /* COLMOD: */
    spi_xfer(0x55); /* 16 bits per pixel */
    cmd(0x36);      /* MADCTL: */
    spi_xfer(0x08); /* BGR, the order of these panels' colour stripes */
    cmd(0x29);      /* DISPON */
    for (;;) {
        screens();
        columns();
        grid();
        lines();
        squares();
    }
}
