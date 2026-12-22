/* toggle.c: Nucleo-F446RE. Each press of the button on D2 (PA10, to
 * ground, internal pull-up) turns two LEDs over: the board's green LD2 on
 * D13 (PA5) and one on D3 (PB3). The button is read every 5 ms; a press
 * counts when four readings in a row say so, which skips its bounces. */
#include "stm32f4.h"

static void mode(uint32_t port, int pin, uint32_t m) {
    MODER(port) = (MODER(port) & ~(3u << (2 * pin))) | m << (2 * pin);
}

int main(void) {
    RCC_AHB1ENR |= 3; /* GPIOA, GPIOB clocks */
    mode(GPIOA, 5, 1);
    mode(GPIOB, 3, 1); /* a debug pin until now */
    PUPDR(GPIOA) |= 1u << 20; /* PA10 */
    SYST_RVR = HCLK / 200 - 1;
    SYST_CVR = 0;
    SYST_CSR = 5; /* count processor clocks, no interrupt, on */
    uint32_t readings = 0;
    for (;;) {
        while (!(SYST_CSR & 1u << 16)) {
        }
        readings = readings << 1 | (~IDR(GPIOA) >> 10 & 1);
        if ((readings & 0x1F) == 0x0F) { /* up, then four times down */
            ODR(GPIOA) ^= 1u << 5;
            ODR(GPIOB) ^= 1u << 3;
        }
    }
}
