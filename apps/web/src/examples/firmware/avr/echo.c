/* echo.c: serial echo on an Arduino Uno. The USART runs at 9600 baud
 * (8N1); the program greets, then sends back every byte it receives, a
 * line end after a carriage return. */
#include "lib.h"

int main(void) {
    uart_init(103); /* 16 MHz / (16 * (103 + 1)) = 9615 baud, 0.2 % fast */
    uart_print(F("Echo ready\r\n"));
    for (;;) {
        char c = uart_getc();
        uart_putc(c);
        if (c == '\r') uart_putc('\n');
    }
}
