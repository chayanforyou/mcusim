/* HC-SR04 and DHT22 read by an Uno, results printed on the UART.
 * HC-SR04: TRIG D9 (PB1), ECHO D8 (PB0); the echo is timed with Timer1
 * (prescaler 8: 0.5 us ticks) and printed in cm (us / 58, truncated).
 * DHT22: DATA D2 (PD2, the module's pull-up): 1.2 ms start pulse, then the
 * 40 bits, each 1 if its high time exceeds 40 us. Prints the raw tenths. */
#include "common.h"
#include <util/delay.h>

static uint16_t ticks(void) { return TCNT1; }

static void ranger(void) {
    PORTB |= _BV(PB1);
    _delay_us(12);
    PORTB &= ~_BV(PB1);
    while (!(PINB & _BV(PB0))) {
    }
    TCNT1 = 0;
    while (PINB & _BV(PB0)) {
    }
    uint16_t us = ticks() / 2;
    printf("cm %u\n", us / 58); /* truncated, as NewPing does */
}

/* Ticks until PD2 leaves `level` (0 on timeout). */
static uint16_t hold(uint8_t level) {
    TCNT1 = 0;
    while (!!(PIND & _BV(PD2)) == level) {
        if (ticks() > 400) return 0;
    }
    return ticks();
}

static void dht22(void) {
    uint8_t b[5] = {0};
    DDRD |= _BV(PD2);
    _delay_us(1200);
    DDRD &= ~_BV(PD2);
    if (!hold(1) || !hold(0) || !hold(1)) {
        printf("dht no answer\n");
        return;
    }
    for (uint8_t i = 0; i < 40; i++) {
        if (!hold(0)) {
            printf("dht lost bit %u\n", i);
            return;
        }
        uint16_t high = hold(1);
        b[i / 8] = (uint8_t)(b[i / 8] << 1 | (high > 80));
    }
    uint8_t sum = (uint8_t)(b[0] + b[1] + b[2] + b[3]);
    int16_t t = (int16_t)(((b[2] & 0x7F) << 8) | b[3]);
    if (b[2] & 0x80) t = -t;
    printf("T %d H %u %s\n", t, (unsigned)(b[0] << 8 | b[1]), sum == b[4] ? "ok" : "bad");
}

int main(void) {
    uart_init();
    DDRB = _BV(PB1);
    TCCR1B = _BV(CS11);
    _delay_ms(1);
    ranger();
    dht22();
    for (;;) {
    }
}
