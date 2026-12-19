/* range.c: an HC-SR04 ultrasonic range finder (TRIG D2, ECHO D3) shown on
 * the LCD. Every 100 ms: a 10 us TRIG pulse, then Timer1 (clk/64, 4 us per
 * count) times the ECHO pulse. Sound takes 58.3 us per cm there and back,
 * 14.575 counts, so cm = 8 * counts / 116.6 (rounded, without 32-bit maths). */
#include "lib.h"

/* Wait while ECHO (PD3) is `level`; 0 if it took longer than 40 ms. */
static uint8_t wait_echo(uint8_t level) {
    TCNT1 = 0;
    while (((PIND & 0x08) != 0) == level)
        if (TCNT1 > 10000) return 0;
    return 1;
}

int main(void) {
    DDRD |= 0x04; /* TRIG (PD2) is an output */
    TCCR1B = 0x03; /* Timer1 normal mode, clk/64 */
    lcd_init();
    lcd_print(F("Distance"));
    for (;;) {
        PORTD |= 0x04;
        delay_us(10);
        PORTD &= ~0x04;
        char buf[16];
        uint16_t ticks;
        if (wait_echo(0) && wait_echo(1) && (ticks = TCNT1) < 5900) {
            char *p = dec(buf, udiv(ticks * 8 + 58, 117, 0), 1);
            p[0] = ' ', p[1] = 'c', p[2] = 'm', p[3] = ' ', p[4] = ' ', p[5] = 0;
        } else {
            buf[0] = '-', buf[1] = '-', buf[2] = '-', buf[3] = ' ', buf[4] = ' ', buf[5] = 0;
        }
        lcd_goto(0, 1);
        lcd_text(buf);
        delay_ms(100);
    }
}
