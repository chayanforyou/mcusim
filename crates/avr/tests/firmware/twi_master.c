/* TWI master at 400 kHz (TWBR 12): writes 0x11 0x22 to slave 0x42, then
 * reads two bytes back and prints the status codes and data. */
#include "common.h"
#include <util/twi.h>

static uint8_t wait(void) {
    while (!(TWCR & _BV(TWINT))) {
    }
    return TW_STATUS;
}

static uint8_t start(void) {
    TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN);
    return wait();
}

static uint8_t send(uint8_t v) {
    TWDR = v;
    TWCR = _BV(TWINT) | _BV(TWEN);
    return wait();
}

static uint8_t recv(uint8_t ack, uint8_t *v) {
    TWCR = _BV(TWINT) | _BV(TWEN) | (ack ? _BV(TWEA) : 0);
    uint8_t s = wait();
    *v = TWDR;
    return s;
}

int main(void) {
    uart_init();
    TWBR = 12;
    for (volatile uint16_t i = 0; i < 2000; i++) {
    }
    printf("w %02x", start());
    printf(" %02x", send(0x42 << 1));
    printf(" %02x", send(0x11));
    printf(" %02x\n", send(0x22));
    uint8_t a, b;
    printf("r %02x", start());
    printf(" %02x", send((0x42 << 1) | 1));
    printf(" %02x", recv(1, &a));
    printf(" %02x", recv(0, &b));
    printf(" data %02x %02x\n", a, b);
    TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN);
    while (TWCR & _BV(TWSTO)) {
    }
    printf("stop\n");
    finish();
}
