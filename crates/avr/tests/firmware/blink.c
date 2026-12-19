/* PB5 (Arduino D13) toggled by the Timer 1 compare A interrupt at 1 kHz
 * (CTC, OCR1A 1999, clk/8): a 500 Hz square wave. PD6 (OC0A) carries
 * fast PWM from Timer 0, 25 % duty (OCR0A 63) at 16 MHz / 64 / 256. */
#include <avr/interrupt.h>
#include <avr/io.h>

ISR(TIMER1_COMPA_vect) { PINB = _BV(PB5); }

int main(void) {
    DDRB = _BV(PB5);
    DDRD = _BV(PD6);
    OCR1A = 1999;
    TCCR1B = _BV(WGM12) | _BV(CS11);
    TIMSK1 = _BV(OCIE1A);
    OCR0A = 63;
    TCCR0A = _BV(COM0A1) | _BV(WGM01) | _BV(WGM00);
    TCCR0B = _BV(CS01) | _BV(CS00);
    sei();
    for (;;) {
    }
}
