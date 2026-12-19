/* RTC (DS1307 / DS3231 at 0x68) over TWI at 100 kHz (TWBR 72). The clock
 * starts at 2026-12-31 23:59:59.97 (the test's START): read it, wait 50 ms,
 * read it again (the year rolls over), set 2025-06-15 12:34:56 (day 1) and
 * read it back, then print register 0x11 (DS3231: temperature, DS1307: RAM). */
#include "common.h"
#include <util/delay.h>
#include <util/twi.h>

static void wait(void) {
    while (!(TWCR & _BV(TWINT))) {
    }
}

static void start(void) {
    TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN);
    wait();
}

static void stop(void) {
    TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN);
    while (TWCR & _BV(TWSTO)) {
    }
}

static void send(uint8_t v) {
    TWDR = v;
    TWCR = _BV(TWINT) | _BV(TWEN);
    wait();
}

static uint8_t recv(uint8_t ack) {
    TWCR = _BV(TWINT) | _BV(TWEN) | (ack ? _BV(TWEA) : 0);
    wait();
    return TWDR;
}

static void read_regs(uint8_t from, uint8_t *out, uint8_t n) {
    start();
    send(0xD0);
    send(from);
    start();
    send(0xD1);
    for (uint8_t i = 0; i < n; i++) out[i] = recv(i + 1 < n);
    stop();
}

static void show(void) {
    uint8_t r[7];
    read_regs(0, r, 7);
    printf("%02x:%02x:%02x %x %02x/%02x/%02x\n", r[2], r[1], r[0], r[3], r[4], r[5] & 0x1f, r[6]);
}

int main(void) {
    uart_init();
    TWBR = 72;
    show();
    _delay_ms(50);
    show();
    static const uint8_t set[] = {0x56, 0x34, 0x12, 0x01, 0x15, 0x06, 0x25};
    start();
    send(0xD0);
    send(0x00);
    for (uint8_t i = 0; i < sizeof set; i++) send(set[i]);
    stop();
    show();
    uint8_t temp;
    read_regs(0x11, &temp, 1);
    printf("r11 %02x\n", temp);
    finish();
}
