/* ST7920 128x64 in serial mode, bit-banged: CS PB2 (D10), SID PB3 (D11),
 * SCLK PB5 (D13), RST PB1 (D9). Graphics mode; a full-width line on row 10
 * (top half, words 0-7) and a 16x8 block at rows 40-47, columns 16-31
 * (bottom half: GDRAM rows 8-15, word 9). */
#include <avr/io.h>
#include <util/delay.h>

static void out(uint8_t v) {
    for (uint8_t b = 8; b--;) {
        if (v >> b & 1)
            PORTB |= _BV(PB3);
        else
            PORTB &= ~_BV(PB3);
        PORTB |= _BV(PB5);
        PORTB &= ~_BV(PB5);
    }
}

static void send(uint8_t rs, uint8_t v) {
    out(rs ? 0xFA : 0xF8);
    out(v & 0xF0);
    out(v << 4);
    _delay_us(80);
}

static void word_at(uint8_t row, uint8_t col, uint16_t w) {
    send(0, 0x80 | row);
    send(0, 0x80 | col);
    send(1, w >> 8);
    send(1, w);
}

int main(void) {
    DDRB = _BV(PB1) | _BV(PB2) | _BV(PB3) | _BV(PB5);
    _delay_ms(1);
    PORTB |= _BV(PB1) | _BV(PB2);
    _delay_ms(1);
    send(0, 0x30);
    send(0, 0x0C);
    send(0, 0x34);
    send(0, 0x36);
    for (uint8_t c = 0; c < 8; c++) word_at(10, c, 0xFFFF);
    for (uint8_t r = 8; r < 16; r++) word_at(r, 9, 0xFFFF);
    for (;;) {
    }
}
