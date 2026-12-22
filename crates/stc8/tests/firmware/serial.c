/* Echo each byte plus one, from the receive interrupt. */
#include "stc8g.h"
void serial(void) __interrupt(4) {
  if (TI) TI = 0;
  if (RI) {
    RI = 0;
    SBUF = SBUF + 1;
  }
}
void main(void) {
  serial_begin();
  IE = 0x90;
  while (1);
}
