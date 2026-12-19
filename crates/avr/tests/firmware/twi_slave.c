/* TWI slave at address 0x42: stores written bytes and sends back their
 * bitwise complements when read. Prints each status it handles. */
#include "common.h"
#include <util/twi.h>

int main(void) {
    uart_init();
    TWAR = 0x42 << 1;
    TWCR = _BV(TWEA) | _BV(TWEN);
    uint8_t buf[2] = {0, 0}, n = 0, done = 0;
    while (!done) {
        while (!(TWCR & _BV(TWINT))) {
        }
        uint8_t s = TW_STATUS;
        printf("%02x ", s);
        switch (s) {
        case TW_SR_SLA_ACK:
            n = 0;
            break;
        case TW_SR_DATA_ACK:
            buf[n++ & 1] = TWDR;
            break;
        case TW_ST_SLA_ACK:
        case TW_ST_DATA_ACK:
            TWDR = (uint8_t)~buf[n++ & 1];
            break;
        case TW_ST_DATA_NACK:
            done = 1;
            break;
        }
        TWCR = _BV(TWINT) | _BV(TWEA) | _BV(TWEN);
    }
    printf("\nslave %02x %02x\n", buf[0], buf[1]);
    finish();
}
