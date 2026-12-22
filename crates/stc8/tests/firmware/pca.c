/* Module 0: 8-bit PWM, high for 64 of 256 clocks, on P3.2. Module 1: high
   speed output on P3.3, a toggle each 1000 clocks. Module 2: 10-bit PWM,
   high for 256 of 1024 clocks, on P5.4. */
#include "stc8g.h"
static uint16_t next = 1000;
void pca(void) __interrupt(7) {
  CCON &= ~2;
  next += 1000;
  CCAP1L = next;
  CCAP1H = next >> 8;
}
void main(void) {
  P3M1 = P5M1 = 0;
  P3M0 = 0x0C;
  P5M0 = 0x10;
  CMOD = 0x08; /* SYSclk */
  CCAPM0 = 0x42;
  CCAP0L = 0xC0; /* the low byte first: it stops the comparator */
  CCAP0H = 0xC0;
  CCAP1L = 0xE8;
  CCAP1H = 0x03;
  CCAPM1 = 0x4D;
  PCA_PWM2 = 0xFC; /* 10 bits, compare 768 */
  CCAPM2 = 0x42;
  CCAP2L = 0;
  CCAP2H = 0;
  CCON = 0x40;
  IE = 0x80;
  while (1);
}
