/* Drawing on an ST77xx/ILI9341 TFT through `send(is_data, byte)`, which the
 * including file provides: init (as the user's ESP32 driver: SWRESET, SLPOUT,
 * COLMOD 0x55, DISPON), three small filled rectangles, then a small yellow square
 * drawn at logical (0, 0) after MADCTL MY|MV (rotation 1: lands at the
 * memory's top-right corner). */
#ifndef TFT_DRAW_H
#define TFT_DRAW_H

#include <avr/io.h>
#include <stdint.h>

static void send(uint8_t is_data, uint8_t v);

static void command(uint8_t c, const uint8_t *args, uint8_t n) {
    send(0, c);
    for (uint8_t i = 0; i < n; i++) send(1, args[i]);
}

static void fill(uint16_t x, uint16_t y, uint16_t w, uint16_t h, uint16_t colour) {
    uint16_t x1 = x + w - 1, y1 = y + h - 1;
    uint8_t cols[4] = {x >> 8, x, x1 >> 8, x1};
    uint8_t rows[4] = {y >> 8, y, y1 >> 8, y1};
    command(0x2A, cols, 4);
    command(0x2B, rows, 4);
    send(0, 0x2C);
    for (uint32_t k = (uint32_t)w * h; k; k--) {
        send(1, colour >> 8);
        send(1, colour);
    }
}

static void spin(uint16_t n) {
    for (volatile uint16_t i = 0; i < n; i++) {
    }
}

static void draw(void) {
    const uint8_t colmod = 0x55, rot0 = 0x00, rot1 = 0xA0;
    command(0x01, 0, 0);
    spin(200);
    command(0x11, 0, 0);
    spin(200);
    command(0x3A, &colmod, 1);
    command(0x36, &rot0, 1);
    command(0x29, 0, 0);
    fill(4, 8, 12, 10, 0xF800);   /* red */
    fill(40, 8, 12, 10, 0x07E0);  /* green */
    fill(76, 8, 12, 10, 0x001F);  /* blue */
    command(0x36, &rot1, 1);
    fill(0, 0, 6, 6, 0xFFE0); /* yellow, rotated */
}

#endif
