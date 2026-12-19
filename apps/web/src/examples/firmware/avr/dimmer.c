/* dimmer.c: a potentiometer sets an LED's brightness. The ADC reads A0
 * (0-5 V as 0-1023) and Timer1's 8-bit fast PWM on D9 (OC1A) takes the top
 * 8 bits as its duty: 16 MHz / 64 / 256 = 977 Hz, high for (OCR1A + 1) of
 * every 256 counts. */
#include "lib.h"

int main(void) {
    DDRB |= 0x02;   /* D9 (PB1) is an output */
    TCCR1A = 0x81;  /* COM1A1: clear OC1A on compare match; WGM10 ... */
    TCCR1B = 0x0B;  /* ... WGM12: 8-bit fast PWM; CS11 | CS10: clk/64 */
    for (;;) OCR1A = adc_read(0) >> 2;
}
