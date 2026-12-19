/* Reads ADC0 (AVCC reference, clk/128) and prints the code, eight times. */
#include "common.h"

int main(void) {
    uart_init();
    ADMUX = _BV(REFS0);
    ADCSRA = _BV(ADEN) | _BV(ADPS2) | _BV(ADPS1) | _BV(ADPS0);
    for (uint8_t i = 0; i < 8; i++) {
        ADCSRA |= _BV(ADSC);
        while (ADCSRA & _BV(ADSC)) {
        }
        printf("adc %u\n", ADC);
    }
    finish();
}
