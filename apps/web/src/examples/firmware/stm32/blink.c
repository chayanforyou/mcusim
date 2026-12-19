/* blink.c: STM32F103 "Blue Pill". The on-board LED on PC13 (lit when the
 * pin is low) blinks at 1 Hz; while the push button on PB12 (to ground,
 * internal pull-up) is held it blinks at 5 Hz. SysTick wraps every 100 ms
 * (800 000 cycles at 8 MHz) and the program counts the wraps. */
#include "stm32f1.h"

int main(void) {
    RCC_APB2ENR |= 1u << 3 | 1u << 4;                    /* GPIOB, GPIOC clocks */
    CRH(GPIOC) = (CRH(GPIOC) & ~(0xFu << 20)) | 0x2u << 20; /* PC13: push-pull output, 2 MHz */
    CRH(GPIOB) = (CRH(GPIOB) & ~(0xFu << 16)) | 0x8u << 16; /* PB12: input with pull-up/down ... */
    BSRR(GPIOB) = 1u << 12;                               /* ... up */
    SYST_RVR = HCLK / 10 - 1;
    SYST_CVR = 0;
    SYST_CSR = 5; /* count processor clocks, no interrupt, on */
    uint32_t ticks = 0;
    for (;;) {
        while (!(SYST_CSR & 1u << 16)) {
        }
        uint32_t half = IDR(GPIOB) & 1u << 12 ? 5 : 1; /* tenths of a second per half period */
        if (++ticks >= half) {
            ticks = 0;
            ODR(GPIOC) ^= 1u << 13;
        }
    }
}
