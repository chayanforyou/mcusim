/* tft.c: eight colour bars on a 128 x 160 ST7735 TFT over the hardware SPI
 * at 4 MHz (SDA D11, SCK D13; CS D10, A0/DC D9: low for a command byte, RESET D8).
 * After a hardware reset the program wakes the panel, selects 16-bit
 * colour (RGB565) and draws a band of eight colour bars, each 16 x 40
 * pixels, across the middle of the screen: white, yellow, cyan, green,
 * magenta, red, blue, black. A band rather than full-height bars keeps the
 * drawing (51 kbit) short. */
#include "lib.h"

static const __flash uint16_t BARS[8] = {0xFFFF, 0xFFE0, 0x07FF, 0x07E0, 0xF81F, 0xF800, 0x001F, 0x0000};

static void cmd(uint8_t c) {
    PORTB &= ~0x02; /* DC low: command */
    spi_xfer(c);
    PORTB |= 0x02; /* parameters and pixels are data */
}

/* Address window: columns x0..x1, rows y0..y1, then RAMWR. */
static void window(uint8_t x0, uint8_t x1, uint8_t y0, uint8_t y1) {
    cmd(0x2A);
    spi_xfer(0), spi_xfer(x0), spi_xfer(0), spi_xfer(x1);
    cmd(0x2B);
    spi_xfer(0), spi_xfer(y0), spi_xfer(0), spi_xfer(y1);
    cmd(0x2C);
}

int main(void) {
    DDRB |= 0x07;  /* RESET PB0, DC PB1, CS PB2 */
    PORTB = 0x06;  /* in reset, CS and DC high */
    spi_init(0); /* fosc / 4 */
    delay_ms(10);
    PORTB |= 0x01; /* out of reset */
    delay_ms(120);
    PORTB &= ~0x04; /* select the display for good */
    cmd(0x11);      /* SLPOUT */
    delay_ms(120);
    cmd(0x3A);      /* COLMOD: */
    spi_xfer(0x05); /* 16 bits per pixel */
    cmd(0x36);      /* MADCTL: */
    spi_xfer(0x00); /* top-left origin, RGB */
    cmd(0x29);      /* DISPON */
    for (uint8_t b = 0; b < 8; b++) {
        window(16 * b, 16 * b + 15, 60, 99);
        uint16_t c = BARS[b];
        for (uint16_t n = 16 * 40; n; n--) {
            spi_xfer(c >> 8);
            spi_xfer(c);
        }
    }
    for (;;) {
    }
}
