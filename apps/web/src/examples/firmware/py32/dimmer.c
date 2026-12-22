/* dimmer.c: PY32F002A on its 8 MHz reset clock (HSI). The ADC reads the
 * potentiometer on PA6 (channel 6, 12 bits, 0-VCC as 0-4095) and TIM1 puts
 * out PWM with that duty on PA3 (channel 1, AF13): 8 MHz / 4096 = 1953 Hz,
 * high for CCR1 of every 4096 counts. */
#include "py32f002a.h"

int main(void) {
    RCC_IOPENR |= 1u << 0;              /* GPIOA */
    RCC_APBENR2 |= 1u << 11 | 1u << 20; /* TIM1, ADC */
    /* PA6 stays analog (its reset mode); PA3 alternate function 13. */
    MODER(GPIOA) = (MODER(GPIOA) & ~(3u << 6)) | 2u << 6;
    AFRL(GPIOA) = (AFRL(GPIOA) & ~(15u << 12)) | 13u << 12;
    TIM1_PSC = 0;
    TIM1_ARR = 4095;
    TIM1_CCMR1 = 0x68;    /* channel 1: PWM mode 1, compare preload */
    TIM1_CCER = 1;        /* CC1E: drive the pin */
    TIM1_BDTR = 1u << 15; /* MOE: main output on */
    TIM1_EGR = 1;         /* load the registers */
    TIM1_CR1 = 0x81;      /* auto-reload preload, counter on */
    ADC_CR = 1u << 31;    /* calibrate (the ADC is off) */
    while (ADC_CR & 1u << 31) {
    }
    ADC_CR = 1;           /* ADEN */
    ADC_SMPR = 7;         /* 239.5 ADC clocks of sampling */
    ADC_CHSELR = 1u << 6; /* the one conversion is channel 6 */
    for (;;) {
        ADC_CR = 1 | 1u << 2; /* ADSTART */
        while (!(ADC_ISR & 1u << 2)) { /* EOC */
        }
        TIM1_CCR1 = ADC_DR; /* reading DR clears EOC */
    }
}
