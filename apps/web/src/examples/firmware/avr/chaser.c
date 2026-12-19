/* chaser.c: eight LEDs on a 74HC595 shift register, one lit at a time,
 * running back and forth every 100 ms. The SPI shifts each pattern into
 * the 595 (MOSI D11 to SER, SCK D13 to SRCLK); a pulse on D10 (RCLK)
 * copies it to the outputs at once. */
#include "lib.h"

static void show(uint8_t leds) {
    spi_xfer(leds);  /* QH first: bit 7 ends on QH, bit 0 on QA */
    PORTB |= 0x04;   /* RCLK rising edge latches the outputs */
    PORTB &= ~0x04;
}

int main(void) {
    spi_init(0); /* F_CPU / 4 = 4 MHz */
    for (;;) {
        for (uint8_t k = 0; k < 7; k++) {
            show(1 << k); /* QA towards QH */
            delay_ms(100);
        }
        for (uint8_t k = 7; k > 0; k--) {
            show(1 << k); /* and back */
            delay_ms(100);
        }
    }
}
