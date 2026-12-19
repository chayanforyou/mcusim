/* CPU self-test: integer and float arithmetic, a CRC, sorting, an
 * interrupt count and cycle counts measured with Timer 1. Its output is
 * compared with simavr's (selftest.expected). */
#include "common.h"
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <util/crc16.h>

static volatile uint16_t ticks;

ISR(TIMER0_OVF_vect) { ticks++; }

static int cmp(const void *a, const void *b) {
    return *(const int16_t *)a - *(const int16_t *)b;
}

int main(void) {
    uart_init();
    printf("selftest\n");

    volatile uint32_t a = 123456789UL, b = 98765UL;
    printf("mul %lu\n", a * b);
    printf("div %lu %lu\n", a / b, a % b);
    volatile int32_t s = -123456;
    printf("sdiv %ld %ld\n", s / 77, s % 77);
    volatile int16_t h = -300;
    printf("i16 %d %d\n", h * 7, h >> 3);
    volatile uint8_t m = 200;
    printf("u8 %u %u\n", (uint8_t)(m + 100), (uint8_t)(m * 3));

    volatile float x = 2.0f;
    printf("sqrt %.6f\n", (double)sqrtf(x));
    printf("sin %.5f\n", (double)sinf(1.0f + x));
    printf("exp %.4f\n", (double)expf(x));

    /* Cycle count of a CRC over 256 bytes (Timer 1 at clk/1). */
    TCCR1B = _BV(CS10);
    TCNT1 = 0;
    uint16_t crc = 0xFFFF;
    for (uint16_t i = 0; i < 256; i++) {
        crc = _crc16_update(crc, (uint8_t)i);
    }
    uint16_t cycles = TCNT1;
    printf("crc %04x cycles %u\n", crc, cycles);

    int16_t v[24];
    srand(7);
    for (uint8_t i = 0; i < 24; i++) {
        v[i] = (int16_t)(rand() % 2000) - 1000;
    }
    qsort(v, 24, sizeof v[0], cmp);
    printf("sorted %d %d %d\n", v[0], v[12], v[23]);

    /* Timer 0 overflows (clk/8: every 2048 cycles) during a busy wait. */
    TCCR0B = _BV(CS01);
    TIMSK0 = _BV(TOIE0);
    sei();
    TCNT1 = 0;
    while (TCNT1 < 40000) {
    }
    cli();
    printf("ovf %u\n", ticks);

    /* EEPROM round trip. */
    while (EECR & _BV(EEPE)) {
    }
    EEAR = 17;
    EEDR = 0x5A;
    EECR |= _BV(EEMPE);
    EECR |= _BV(EEPE);
    while (EECR & _BV(EEPE)) {
    }
    EEAR = 17;
    EECR |= _BV(EERE);
    printf("eeprom %02x\n", EEDR);

    printf("done\n");
    finish();
}
