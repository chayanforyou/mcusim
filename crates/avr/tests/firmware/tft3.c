/* ST7789 on 3-wire SPI with 9-bit frames (D/C bit first, 1 = data), bit-banged
 * as the user's ESP32 driver does it: CS PB2 (D10), SDA PB3 (D11), SCL PB5
 * (D13), RST PB1 (D9). Mode 0, MSB first. */
#include "tft_draw.h"

static void send(uint8_t is_data, uint8_t v) {
    uint16_t frame = (uint16_t)is_data << 8 | v;
    for (uint8_t b = 9; b--;) {
        if (frame >> b & 1)
            PORTB |= _BV(PB3);
        else
            PORTB &= ~_BV(PB3);
        PORTB |= _BV(PB5);
        PORTB &= ~_BV(PB5);
    }
}

int main(void) {
    DDRB = _BV(PB1) | _BV(PB2) | _BV(PB3) | _BV(PB5);
    PORTB = _BV(PB2); /* CS high, RST low */
    spin(100);
    PORTB |= _BV(PB1);
    spin(100);
    PORTB &= ~_BV(PB2);
    draw();
    PORTB |= _BV(PB2);
    for (;;) {
    }
}
