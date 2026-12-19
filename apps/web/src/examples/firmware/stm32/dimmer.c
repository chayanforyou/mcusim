/* dimmer.c: STM32F103 "Blue Pill". ADC1 reads the potentiometer on PA1
 * (12 bits, 0-3.3 V as 0-4095) and TIM3 puts out PWM with that duty on
 * PA6 (channel 1): 8 MHz / 4096 = 1953 Hz, high for CCR1 of every 4096
 * counts. */
#include "stm32f1.h"

int main(void) {
    RCC_APB2ENR |= 1u << 2 | 1u << 9; /* GPIOA, ADC1 */
    RCC_APB1ENR |= 1u << 1;           /* TIM3 */
    RCC_CFGR |= 0u << 14;             /* ADC clock PCLK2 / 2 = 4 MHz (at most 14) */
    /* PA1 analog input (mode 0), PA6 alternate-function push-pull, 2 MHz. */
    CRL(GPIOA) = (CRL(GPIOA) & ~(0xFu << 4 | 0xFu << 24)) | 0xAu << 24;
    TIM3_PSC = 0;
    TIM3_ARR = 4095;
    TIM3_CCMR1 = 0x68; /* channel 1: PWM mode 1, compare preload */
    TIM3_CCER = 1;     /* CC1E: drive the pin */
    TIM3_EGR = 1;      /* load the registers */
    TIM3_CR1 = 0x81;   /* auto-reload preload, counter on */
    ADC1_SMPR2 = 7u << 3; /* channel 1: 239.5 cycles of sampling */
    ADC1_SQR3 = 1;        /* the one conversion is channel 1 */
    ADC1_CR2 = 1;         /* ADON: wake up */
    for (volatile int k = 0; k < 10; k++) { /* tSTAB, 1 us */
    }
    ADC1_CR2 = 1u << 20 | 7u << 17 | 1; /* EXTTRIG with EXTSEL = SWSTART, ADON */
    for (;;) {
        ADC1_CR2 |= 1u << 22; /* SWSTART */
        while (!(ADC1_SR & 2)) { /* EOC */
        }
        TIM3_CCR1 = ADC1_DR; /* reading DR clears EOC */
    }
}
