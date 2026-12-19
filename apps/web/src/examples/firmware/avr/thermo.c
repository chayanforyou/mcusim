/* thermo.c: an I2C thermometer. The DS3231 clock chip measures its own
 * temperature in steps of 0.25 degC: register 0x11 holds the whole degrees
 * (two's complement), bits 7-6 of 0x12 the quarters. Every half second the
 * program reads both and shows the value on the LCD, e.g. "23.75 C". */
#include "lib.h"

#define DS3231 0x68

int main(void) {
    i2c_init();
    lcd_init();
    lcd_print(F("Temperature"));
    for (;;) {
        uint8_t t[2];
        char buf[12], *p = buf;
        if (i2c_read(DS3231, 0x11, t, 2)) {
            lcd_goto(0, 1);
            lcd_print(F("no sensor  "));
        } else {
            /* Quarter degrees as one signed number: whole * 4 + quarters. */
            int16_t q = (int16_t)(int8_t)t[0] * 4 + (t[1] >> 6);
            if (q < 0) {
                *p++ = '-';
                q = -q;
            }
            p = dec(p, q >> 2, 1);
            *p++ = '.';
            p = dec(p, (q & 3) * 25, 2);
            *p++ = 0xDF; /* degree sign in the HD44780's character ROM */
            *p++ = 'C';
            *p++ = ' ';
            *p++ = ' ';
            *p = 0;
            lcd_goto(0, 1);
            lcd_text(buf);
        }
        delay_ms(500);
    }
}
