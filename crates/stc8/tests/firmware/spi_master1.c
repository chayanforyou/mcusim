/* Master, mode 1, with SS as a plain output on P3.0. */
#include "stc8g.h"
#include <stdint.h>
__sbit __at(0xB0) P30;
static uint8_t swap(uint8_t v) {
  uint8_t n;
  P30 = 0;
  SPDAT = v;
  while (!(SPSTAT & 0x80));
  SPSTAT = 0xC0;
  P30 = 1;
  for (n = 0; n < 100; n++);
  return SPDAT;
}
void main(void) {
  volatile uint16_t n;
  uint8_t a, b;
  serial_begin();
  P3M1 = P3M0 = P5M1 = P5M0 = 0;
  SPCTL = 0xD5;
  for (n = 0; n < 500; n++);
  a = swap(0x9C);
  b = swap(0x35);
  put(a);
  put(b);
  while (1);
}
