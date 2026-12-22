/* Master, mode 0 at SYSclk/4 then mode 3 at SYSclk/16: sends 9Ch and 35h and reports what
   came back. */
#include "stc8g.h"
static uint8_t swap(uint8_t v) {
  SPDAT = v;
  while (!(SPSTAT & 0x80));
  SPSTAT = 0xC0;
  return SPDAT;
}
void main(void) {
  uint8_t a, b;
  serial_begin();
  P3M1 = P3M0 = P5M1 = P5M0 = 0;
  SPCTL = 0xD0;
  a = swap(0x9C);
  SPCTL = 0xDE;
  b = swap(0x35);
  put(a);
  put(b);
  while (1);
}
