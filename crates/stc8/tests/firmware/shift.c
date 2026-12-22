/* UART mode 0: A5h, LSB first, on P3.0 with the clock on P3.1. */
#include "stc8g.h"
void main(void) {
  SCON = 0;
  SBUF = 0xA5;
  while (1);
}
