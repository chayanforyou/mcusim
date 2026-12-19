/* HUB75 32x16 panel (1/8 scan) refreshed by an Uno: R1 G1 B1 R2 G2 B2 on
 * PD2-PD7 (D2-D7), A B C on PC0-PC2 (A0-A2), CLK PB0 (D8), LAT PB1 (D9),
 * OE PB2 (D10). Picture: top half red where x == row, blue along row 0;
 * bottom half green on the right half (x >= 16). Each row pair is shown for
 * 100 us with OE low. */
#include <avr/io.h>
#include <util/delay.h>

int main(void) {
    DDRD = 0xFC;
    DDRC = 0x07;
    DDRB = 0x07;
    PORTB = _BV(PB2);
    for (;;) {
        for (uint8_t row = 0; row < 8; row++) {
            for (uint8_t x = 0; x < 32; x++) {
                uint8_t bits = (x == row ? 0x01 : 0) | (row == 0 ? 0x04 : 0) | (x >= 16 ? 0x10 : 0);
                PORTD = (uint8_t)(bits << 2);
                PORTB |= _BV(PB0);
                PORTB &= ~_BV(PB0);
            }
            PORTB |= _BV(PB2);
            PORTB |= _BV(PB1);
            PORTB &= ~_BV(PB1);
            PORTC = row;
            PORTB &= ~_BV(PB2);
            _delay_us(100);
        }
    }
}
