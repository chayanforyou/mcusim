/* SPI master (mode 0, clk/16): selects the slave with PB2 (SS), sends
 * 1, 2, 3, 4 and prints what came back. */
#include "common.h"

static uint8_t xfer(uint8_t v) {
    SPDR = v;
    while (!(SPSR & _BV(SPIF))) {
    }
    return SPDR;
}

int main(void) {
    uart_init();
    DDRB = _BV(PB2) | _BV(PB3) | _BV(PB5);
    PORTB = _BV(PB2);
    SPCR = _BV(SPE) | _BV(MSTR) | _BV(SPR0);
    for (volatile uint16_t i = 0; i < 2000; i++) {
    } /* let the slave start */
    PORTB &= ~_BV(PB2);
    for (uint8_t v = 1; v <= 4; v++) {
        uint8_t r = xfer(v);
        printf("got %02x\n", r);
        for (volatile uint8_t i = 0; i < 50; i++) {
        } /* time for the slave to reload */
    }
    PORTB |= _BV(PB2);
    finish();
}
