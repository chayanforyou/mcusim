/* Timer 0: 1T, 10 kHz clock output on P5.5. Timer 1: 12T, 8-bit reload,
   an interrupt each 100 us that toggles P3.2. */
#include "stc8g.h"
void tick(void) __interrupt(3) { P32 = !P32; }
void main(void) {
  P3M1 = P3M0 = P5M1 = P5M0 = 0;
  TMOD = 0x20;
  AUXR = 0x80;
  TL0 = (65536 - 1200) & 0xFF;
  TH0 = (65536 - 1200) >> 8;
  TL1 = TH1 = 256 - 200;
  INTCLKO = 1;
  TCON = 0x50;
  IE = 0x88;
  while (1);
}
