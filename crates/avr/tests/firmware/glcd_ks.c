/* KS0108 128x64 on an 8-bit bus: DB0-DB7 = PORTD (D0-D7), D/I PB0 (D8),
 * R/W PB1 (D9, held low), E PB2 (D10), CS1 PB3 (D11), CS2 PB4 (D12), RST
 * PB5 (D13); chip selects active high. Turns both halves on, fills page 0
 * of the left half's first 8 columns and sets the bottom-right pixel. */
#include <avr/io.h>
#include <util/delay.h>

static void put(uint8_t di, uint8_t v, uint8_t cs) {
    PORTB = (PORTB & ~(_BV(PB0) | _BV(PB3) | _BV(PB4))) | (di ? _BV(PB0) : 0) | cs;
    PORTD = v;
    _delay_us(1);
    PORTB |= _BV(PB2);
    _delay_us(1);
    PORTB &= ~_BV(PB2);
    _delay_us(5);
}

int main(void) {
    DDRD = 0xFF;
    DDRB = 0x3F;
    PORTB = 0;
    _delay_ms(1);
    PORTB |= _BV(PB5);
    _delay_ms(1);
    const uint8_t left = _BV(PB3), right = _BV(PB4);
    put(0, 0x3F, left | right);
    put(0, 0xC0, left | right);
    put(0, 0xB8, left);
    put(0, 0x40, left);
    for (uint8_t i = 0; i < 8; i++) put(1, 0xFF, left);
    put(0, 0xBF, right);
    put(0, 0x40 | 63, right);
    put(1, 0x80, right);
    for (;;) {
    }
}
