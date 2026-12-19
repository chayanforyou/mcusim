/* Shared helpers for the test firmware: a polled USART at 500 kbaud (U2X,
 * UBRR 3 at 16 MHz: 320 cycles per byte) wired to stdout, and a way to end the program that
 * simavr recognises (sleep with interrupts off). */
#ifndef COMMON_H
#define COMMON_H

#include <avr/interrupt.h>
#include <avr/io.h>
#include <avr/sleep.h>
#include <stdio.h>

static int uart_put(char c, FILE *f) {
    (void)f;
    while (!(UCSR0A & _BV(UDRE0))) {
    }
    UDR0 = c;
    return 0;
}

static FILE uart_out = FDEV_SETUP_STREAM(uart_put, NULL, _FDEV_SETUP_WRITE);

static void uart_init(void) {
    UBRR0 = 3;
    UCSR0A = _BV(U2X0);
    UCSR0B = _BV(TXEN0) | _BV(RXEN0);
    stdout = &uart_out;
}

/* Wait for the last byte to leave, then stop. */
__attribute__((unused)) static void finish(void) {
    while (!(UCSR0A & _BV(TXC0))) {
    }
    cli();
    sleep_enable();
    sleep_cpu();
    for (;;) {
    }
}

#endif
