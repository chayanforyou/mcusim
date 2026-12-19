/* ST7735 on 4-wire SPI with the hardware SPI (mode 0, clk/2): CS PB2 (D10),
 * MOSI PB3 (D11), SCK PB5 (D13), DC PB0 (D8), RST PB1 (D9). */
#include "tft_draw.h"

static void send(uint8_t is_data, uint8_t v) {
    if (is_data)
        PORTB |= _BV(PB0);
    else
        PORTB &= ~_BV(PB0);
    SPDR = v;
    while (!(SPSR & _BV(SPIF))) {
    }
}

int main(void) {
    DDRB = _BV(PB0) | _BV(PB1) | _BV(PB2) | _BV(PB3) | _BV(PB5);
    PORTB = _BV(PB2);
    SPCR = _BV(SPE) | _BV(MSTR);
    SPSR = _BV(SPI2X);
    spin(100);
    PORTB |= _BV(PB1);
    spin(100);
    PORTB &= ~_BV(PB2);
    draw();
    PORTB |= _BV(PB2);
    for (;;) {
    }
}
