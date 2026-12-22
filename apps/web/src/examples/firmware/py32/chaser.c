/* chaser.c: PY32F002AL15S (SOP-8) on its 8 MHz reset clock (HSI). Four
 * LEDs on PA1, PA2, PA3 and PA4 light one at a time, back and forth, 100 ms
 * each; SysTick counts the 1 ms ticks. */
#include "py32f002a.h"

/* LED order: PA1, PA2, PA3, PA4, then back. */
static const uint8_t STEPS[] = {1, 2, 3, 4, 3, 2};

int main(void) {
    RCC_IOPENR |= 1u << 0; /* GPIOA */
    /* PA1–PA4 outputs (MODER 01 each). */
    MODER(GPIOA) = (MODER(GPIOA) & ~(0xFFu << 2)) | 0x55u << 2;
    SYST_RVR = 8000 - 1; /* 1 ms */
    SYST_CSR = 5;        /* processor clock, counter on */
    uint32_t ms = 0, k = 0;
    ODR(GPIOA) = (ODR(GPIOA) & ~(15u << 1)) | 1u << STEPS[0];
    for (;;) {
        if (!(SYST_CSR & 1u << 16)) /* COUNTFLAG */
            continue;
        if (++ms < 100)
            continue;
        ms = 0;
        if (++k == sizeof STEPS)
            k = 0;
        ODR(GPIOA) = (ODR(GPIOA) & ~(15u << 1)) | 1u << STEPS[k];
    }
}
