/* clock.c: a clock on the LCD from a DS1307 real-time clock. Five times a
 * second the program reads the time registers 0x00-0x06 (BCD: seconds,
 * minutes, hours, weekday 1-7 from Sunday, date, month, year) over I2C and
 * shows "hh:mm:ss" and "Wed 18/12/2026". */
#include "lib.h"

#define DS1307 0x68

static const __flash char DAYS[] = "SunMonTueWedThuFriSat";

/* Append BCD byte `b` as two digits. */
static char *bcd(char *p, uint8_t b) {
    *p++ = '0' + (b >> 4);
    *p++ = '0' + (b & 15);
    return p;
}

int main(void) {
    i2c_init();
    lcd_init();
    for (;;) {
        uint8_t t[7];
        char buf[17], *p = buf;
        if (i2c_read(DS1307, 0, t, 7)) {
            lcd_goto(0, 0);
            lcd_print(F("no clock"));
        } else {
            *p++ = ' ', *p++ = ' ', *p++ = ' ', *p++ = ' ';
            p = bcd(p, t[2] & 0x3F); /* 24-hour mode */
            *p++ = ':';
            p = bcd(p, t[1]);
            *p++ = ':';
            p = bcd(p, t[0] & 0x7F); /* bit 7: clock halt */
            *p = 0;
            lcd_goto(0, 0);
            lcd_text(buf);
            p = buf;
            uint8_t d = t[3] - 1;
            if (d > 6) d = 0;
            const __flash char *day = DAYS + 3 * d;
            *p++ = ' ', *p++ = day[0], *p++ = day[1], *p++ = day[2], *p++ = ' ';
            p = bcd(p, t[4]);
            *p++ = '/';
            p = bcd(p, t[5] & 0x1F);
            *p++ = '/', *p++ = '2', *p++ = '0';
            p = bcd(p, t[6]);
            *p = 0;
            lcd_goto(0, 1);
            lcd_text(buf);
        }
        delay_ms(200);
    }
}
