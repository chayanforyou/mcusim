/* Serial echo at 500 kbaud: prints "ready" (unless PD2 is held low; it has
 * its pull-up on), then sends back every received byte in upper case
 * (receive interrupt). */
#include "common.h"
#include <ctype.h>

ISR(USART_RX_vect) {
    char c = UDR0;
    uart_put((char)toupper((unsigned char)c), NULL);
}

int main(void) {
    uart_init();
    UCSR0B |= _BV(RXCIE0);
    PORTD |= _BV(PD2);
    __builtin_avr_delay_cycles(16);
    if (PIND & _BV(PD2)) {
        printf("ready\n");
    }
    sei();
    for (;;) {
    }
}
