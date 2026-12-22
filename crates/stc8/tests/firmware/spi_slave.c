/* Slave, mode 1, selected by SS: answers each byte with the last one plus
   one, from an interrupt. */
#include "stc8g.h"
void spi(void) __interrupt(9) {
  SPSTAT = 0xC0;
  SPDAT = SPDAT + 1;
}
void main(void) {
  P3M1 = P3M0 = P5M1 = P5M0 = 0;
  SPCTL = 0x44;
  SPDAT = 0x11;
  IE2 = 2;
  IE = 0x80;
  while (1);
}
