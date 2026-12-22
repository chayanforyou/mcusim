/* Reports why it starts (WDT_CONTR, PCON.POF), sleeps on the wake-up timer
   for about 10 ms, sleeps until INT0, then lets the watchdog bite. */
#include "stc8g.h"
static volatile uint8_t hits;
void int0(void) __interrupt(0) { hits++; }
void main(void) {
  uint8_t why = WDT_CONTR & 0x80 | PCON & 0x10;
  serial_begin();
  put(why);
  if (why & 0x80) {
    IAP_CONTR = 0x20;
  }
  if (!(why & 0x10)) while (1);
  PCON &= ~0x10;
  WKTCL = 19;
  WKTCH = 0x80;
  PCON |= 2;
  __asm__("nop");
  put(1);
  WKTCH = 0;
  IT0 = 1;
  IE = 0x81;
  PCON |= 2;
  __asm__("nop");
  put(hits + 1);
  WDT_CONTR = 0x20; /* 2^1: 32.8 ms */
  while (1);
}
