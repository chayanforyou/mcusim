/* Module 0 captures both edges on P3.2 at SYSclk/12 and reports the last
   time between edges. */
#include "stc8g.h"
void main(void) {
  uint16_t last = 0, now;
  serial_begin();
  P3M1 = P3M0 = 0;
  CCAPM0 = 0x30;
  CCON = 0x40;
  while (1) {
    while (!(CCON & 1));
    CCON &= ~1;
    now = CCAP0H << 8 | CCAP0L;
    put((now - last) >> 8);
    put(now - last);
    last = now;
  }
}
