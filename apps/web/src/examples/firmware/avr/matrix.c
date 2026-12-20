/* matrix.c: a clock on four MAX7219 8x8 LED matrices (32 x 8 dots). Twice
 * a second the program reads hours, minutes and seconds from a DS3231 over
 * I2C and draws "hh:mm" with a 5x7 font; the colon is lit in even seconds.
 *
 * A generic 4-in-1 module (four MAX7219 8x8 matrices, LedControl order) on
 * the SPI (DIN D11, CLK D13, LOAD/CS D10): DIN on the left, so the chip
 * nearest the Uno is the leftmost matrix. Each chip takes a 16-bit word
 * (register, value); the word sent first ends in the chip farthest from the
 * Uno, the rightmost matrix. Registers 1-8 are the matrix rows, top first,
 * bit 7 the leftmost dot. (An FC-16 module, DIN on the right, needs the
 * words in the opposite order: see `send`.) */
#include "lib.h"

#define DS3231 0x68
#define MODULES 4

/* Digits 0-9, five columns each, bit 0 the top dot. */
static const __flash uint8_t FONT[10][5] = {
    {0x3E, 0x41, 0x41, 0x41, 0x3E}, {0x00, 0x42, 0x7F, 0x40, 0x00}, {0x42, 0x61, 0x51, 0x49, 0x46},
    {0x21, 0x41, 0x45, 0x4B, 0x31}, {0x18, 0x14, 0x12, 0x7F, 0x10}, {0x27, 0x45, 0x45, 0x45, 0x39},
    {0x3C, 0x4A, 0x49, 0x49, 0x30}, {0x01, 0x71, 0x09, 0x05, 0x03}, {0x36, 0x49, 0x49, 0x49, 0x36},
    {0x06, 0x49, 0x49, 0x29, 0x1E},
};

/* Columns of the picture, left to right, bit 0 the top row. */
static uint8_t cols[8 * MODULES];

/* Send (reg, value[m]) to every chip, value[0] to the leftmost matrix: the
 * rightmost matrix's word goes first, to the far end of the chain (on an
 * FC-16 module, value[m] in order instead). */
static void send(uint8_t reg, const uint8_t *value) {
    PORTB &= ~0x04;
    for (uint8_t m = MODULES; m-- > 0;) {
        spi_xfer(reg);
        spi_xfer(value[m]);
    }
    PORTB |= 0x04; /* LOAD rising edge: every chip takes its word */
}

static void all(uint8_t reg, uint8_t v) {
    uint8_t value[MODULES] = {v, v, v, v};
    send(reg, value);
}

static void digit(uint8_t x, uint8_t d) {
    for (uint8_t k = 0; k < 5; k++) cols[x + k] = FONT[d][k];
}

int main(void) {
    PORTB |= 0x04; /* LOAD idles high */
    spi_init(0);   /* 4 MHz (the MAX7219 takes up to 10 MHz) */
    i2c_init();
    all(0x0F, 0); /* display test off */
    all(0x09, 0); /* no digit decoding: raw dots */
    all(0x0B, 7); /* scan all eight rows */
    all(0x0A, 3); /* intensity 7/32 */
    all(0x0C, 1); /* leave shutdown */
    for (;;) {
        uint8_t t[3];
        if (!i2c_read(DS3231, 0, t, 3)) {
            digit(2, t[2] >> 4 & 3); /* hours, 24-hour mode */
            digit(8, t[2] & 15);
            cols[15] = cols[16] = t[0] & 1 ? 0 : 0x36; /* colon: two 2x2 dots */
            digit(19, t[1] >> 4);
            digit(25, t[1] & 15);
            for (uint8_t r = 0; r < 8; r++) {
                uint8_t row[MODULES] = {0};
                for (uint8_t c = 0; c < 8 * MODULES; c++)
                    if (cols[c] >> r & 1) row[c >> 3] |= 0x80 >> (c & 7);
                send(r + 1, row);
            }
        }
        delay_ms(500);
    }
}
