/* dimmer.c: STM8S003F3P6. The ADC reads the potentiometer on PD6 (AIN6, 10
 * bits, 0-VDD as 0-1023) and TIM2 dims the LED on PD3 (channel 2): 1024
 * steps of 1 us, which makes 977 Hz, High for as many steps as the ADC says. */
#include "stm8s003.h"

/* SDCC's start-up code asks this whether it may skip setting variables. */
unsigned char __sdcc_external_startup(void) { return 0; }

void main(void) {
    unsigned char low;
    PD_DDR = PD_CR1 = 1 << 3; /* push-pull output */
    TIM2_PSCR = 1;            /* 2 MHz / 2 */
    TIM2_ARRH = 1023 >> 8;
    TIM2_ARRL = 1023 & 255;
    TIM2_CCMR2 = 0x68; /* PWM mode 1, compare preload */
    TIM2_CCER1 = 1 << 4;
    TIM2_EGR = 1; /* load the registers */
    TIM2_CR1 = 0x81;
    ADC_CSR = 6;
    ADC_CR2 = 1 << 3;
    ADC_CR1 = 1; /* wake up */
    for (;;) {
        /* Once per period. */
        TIM2_SR1 = 0;
        while (!(TIM2_SR1 & 1)) {
        }
        ADC_CR1 = 1; /* convert */
        while (!(ADC_CSR & 0x80)) {
        }
        ADC_CSR = 6; /* EOC off */
        /* Right-aligned: the low half is read first. */
        low = ADC_DRL;
        TIM2_CCR2H = ADC_DRH;
        TIM2_CCR2L = low;
    }
}
