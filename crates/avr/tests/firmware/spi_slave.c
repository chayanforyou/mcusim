/* SPI slave (mode 0): answers each byte with (previous byte received) *
 * 16 + 0x0A, starting with 0xA5, and prints what it received. */
#include "common.h"

int main(void) {
    uart_init();
    DDRB = _BV(PB4);
    SPCR = _BV(SPE);
    SPDR = 0xA5;
    for (uint8_t n = 0; n < 4; n++) {
        while (!(SPSR & _BV(SPIF))) {
        }
        uint8_t v = SPDR;
        SPDR = (uint8_t)(v * 16 + 0x0A);
        printf("rx %02x\n", v);
    }
    finish();
}
