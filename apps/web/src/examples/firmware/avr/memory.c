/* memory.c: a line of text kept in an I2C memory. The DS1307 clock chip
 * has 56 bytes of RAM at registers 0x08-0x3F, addressed like a small I2C
 * EEPROM (a register pointer that counts up). At reset the program prints
 * what the memory holds; each line typed on the terminal (9600 baud, ended
 * by CR, LF or both) is written there, read back and printed. */
#include "lib.h"

#define DS1307 0x68
#define RAM 0x08
#define SIZE 56

/* Read the stored text (up to its 0 byte) and print it. */
static void show(void) {
    uint8_t buf[SIZE];
    uart_print(F("Memory: "));
    if (i2c_read(DS1307, RAM, buf, SIZE)) {
        uart_print(F("no answer\r\n"));
        return;
    }
    buf[SIZE - 1] = 0;
    uart_text((const char *)buf);
    uart_print(F("\r\n"));
}

int main(void) {
    uart_init(103); /* 9600 baud */
    i2c_init();
    show();
    for (;;) {
        uint8_t line[SIZE], n = 0;
        char c;
        while ((c = uart_getc()) != '\r' && c != '\n')
            if (n < SIZE - 1) line[n++] = c;
        if (!n) continue; /* the LF of a CR LF */
        line[n] = 0;
        /* Write the text and its 0 in one transfer: the pointer moves on by itself. */
        i2c_write(DS1307, RAM, line, n + 1);
        show();
    }
}
