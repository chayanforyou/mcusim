/*
 * STC8G1K08A at 11.0592 MHz: the 10-bit ADC reads the potentiometer on
 * P5.4 (ADC4), and its top 8 bits set the duty of the 8-bit PWM on P3.3
 * (CCP1): SYSclk / 12 / 256 = 3.6 kHz.
 */
#include "stc8g.h"

#define ADC_ON 0x80
#define ADC_START 0x40
#define ADC_DONE 0x20

void program(void) {
    /* After reset every pin but P3.0 and P3.1 is a high-impedance input. */
    P3M1 = 0x00;
    P3M0 = 0x08; /* P3.3 push-pull */
    ADCCFG = 0x0F; /* slowest conversion, result left-aligned */
    CMOD = 0x00; /* PCA from SYSclk / 12 */
    CCAPM1 = 0x42; /* 8-bit PWM */
    CCON = 0x40; /* run */
    for (;;) {
        ADC_CONTR = ADC_ON | ADC_START | 4;
        while (!(ADC_CONTR & ADC_DONE))
            ;
        /* The output is high while the counter is at or above CCAP1. */
        CCAP1H = ~ADC_RES;
    }
}
