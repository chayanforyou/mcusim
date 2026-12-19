/* hello.c: "Hello, world!" on a 16x2 character LCD (HD44780, 4-bit bus,
 * wired as lib.h says), and on the second line the seconds since reset,
 * counted by Timer1: CTC at clk/256 with OCR1A = 62499 sets OCF1A every
 * 62500 * 256 / 16 MHz = 1 s. */
#include "lib.h"

int main(void) {
    OCR1A = 62499;
    TCCR1B = 0x0C; /* WGM12 (CTC) | CS12 (clk/256) */
    lcd_init();
    lcd_print(F("Hello, world!"));
    for (uint16_t s = 0;; s++) {
        char buf[10];
        char *end = dec(buf, s, 1);
        end[0] = ' ', end[1] = 's', end[2] = 0;
        lcd_goto(0, 1);
        lcd_print(F("Uptime "));
        lcd_text(buf);
        while (!(TIFR1 & 0x02)) { /* OCF1A: a second has passed */
        }
        TIFR1 = 0x02; /* cleared by writing 1 */
    }
}
