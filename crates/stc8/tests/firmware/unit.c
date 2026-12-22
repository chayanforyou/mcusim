/* The 16-bit multiply/divide unit, the second data pointer and interrupt
   priorities. */
#include "stc8g.h"
#define MD(n) XREG(0xFCF3 - (n))
#define MD5 XREG(0xFCF4)
#define MD4 XREG(0xFCF5)
#define ARCON XREG(0xFCF6)
#define OPCON XREG(0xFCF7)
static uint8_t order[4], n;
void low(void) __interrupt(1) {
  order[n++] = 1;
  TCON |= 0x80; /* a request of higher priority */
  __asm__("nop");
  order[n++] = 2;
}
void high(void) __interrupt(3) { order[n++] = 3; }
static void run(uint8_t mode, uint32_t a, uint16_t b) {
  MD(3) = a >> 24;
  MD(2) = a >> 16;
  MD(1) = a >> 8;
  MD(0) = a;
  MD5 = b >> 8;
  MD4 = b;
  ARCON = mode;
  OPCON = 1;
  while (OPCON & 1);
  put(MD(3));
  put(MD(2));
  put(MD(1));
  put(MD(0));
  put(MD5);
  put(MD4);
}
static void two_pointers(void) __naked {
  __asm
    mov 0xE3,#0x00
    mov dptr,#0x0100
    mov 0xE3,#0x01
    mov dptr,#0x0200
    mov a,#0x5A
    movx @dptr,a
    mov 0xE3,#0x38   ; TSL, AU1, AU0
    mov a,#0xC3
    movx @dptr,a     ; to 0100h, then DPTR1
    movx a,@dptr     ; from 0200h, then DPTR0
    mov r7,a
    mov a,0x82       ; DPL is now 01h
    mov 0xE3,#0x00
    mov dpl,a
    ret
  __endasm;
}
void main(void) {
  serial_begin();
  P_SW2 = 0x80;
  run(0x80, 0x1234, 0x5678);
  run(0xC0, 1000000, 7);
  run(0x60, 0x00012345, 0);
  put(ARCON);
  run(0x29, 0x00012345, 0);
  two_pointers();
  __asm
    push dpl
    mov dpl,r7
    lcall _put
    pop dpl
    lcall _put
  __endasm;
  put(XREG(0x100));
  IP = 8; /* timer 1 first */
  IE = 0x8A;
  TCON |= 0x20;
  __asm__("nop");
  put(order[0]);
  put(order[1]);
  put(order[2]);
  while (1);
}
