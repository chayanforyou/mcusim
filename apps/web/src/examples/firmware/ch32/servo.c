/* servo.c: CH32V003 on its 24 MHz internal oscillator. The ADC reads the
 * potentiometer on PA2 (channel 0, 10 bits, 0-VDD as 0-1023) and TIM1 sends
 * a servo a pulse every 20 ms on PC4 (channel 4): 0.54 ms (0 degrees) at one
 * end of the knob, 2.4 ms (180 degrees) at the other. */
#include "ch32v003.h"

int main(void) {
    RCC_CFGR0 = 0; /* HCLK = HSI */
    RCC_APB2PCENR = 1u << 2 | 1u << 4 | 1u << 9 | 1u << 11; /* PA, PC, ADC, TIM1 */
    GPIOA_CFGLR &= ~(15u << 8);                             /* PA2 analog */
    GPIOC_CFGLR = (GPIOC_CFGLR & ~(15u << 16)) | 11u << 16; /* PC4 to its timer */
    TIM1_PSC = 24 - 1; /* counts microseconds */
    TIM1_ATRLR = 20000 - 1;
    TIM1_CH4CVR = 1500;
    TIM1_CHCTLR2 = 0x6800; /* channel 4: PWM mode 1, compare preload */
    TIM1_CCER = 1u << 12;  /* CC4E: drive the pin */
    TIM1_BDTR = 1u << 15;  /* MOE: main output on */
    TIM1_SWEVGR = 1;       /* load the registers */
    TIM1_CTLR1 = 0x81;     /* auto-reload preload, counter on */
    ADC_CTLR2 = 1;         /* ADON */
    ADC_CTLR2 = 1 | 1u << 2; /* calibrate */
    while (ADC_CTLR2 & 1u << 2) {
    }
    ADC_SAMPTR2 = 7; /* channel 0: 241 clocks of sampling */
    ADC_RSQR3 = 0;   /* the one conversion is channel 0 */
    for (;;) {
        /* Once per pulse. */
        while (!(TIM1_INTFR & 1)) { /* UIF: a period ended */
        }
        TIM1_INTFR = 0;
        ADC_CTLR2 = 1 | 7u << 17 | 1u << 20 | 1u << 22; /* SWSTART */
        while (!(ADC_STATR & 1u << 1)) {                /* EOC */
        }
        uint32_t v = ADC_RDATAR; /* reading it clears EOC */
        /* 540 + 1.8125 v: this core has no multiplication. */
        TIM1_CH4CVR = 540 + v + (v >> 1) + (v >> 2) + (v >> 4);
    }
}
