/*
 * STC8G1K08A at 11.0592 MHz: blinks P3.3 at 1 Hz from Timer 0, sends back
 * every byte received at 9600 baud, and says so when the button on P3.2
 * (INT0) is pressed.
 */
#include "stc8g.h"

#define T0_RELOAD (65536 - 11059) /* 1 ms of SYSclk */
#define T2_RELOAD (65536 - 288) /* 11059200 / 4 / 9600 */

static void send(char c) {
    SBUF = c;
    while (!TI)
        ;
    TI = 0;
}

static void print(__code const char *s) {
    while (*s)
        send(*s++);
}

void program(void) {
    uint16_t ms = 0;
    P33 = 0;
    P3M1 = 0x00; /* quasi-bidirectional (P3.2 with its pull-up) ... */
    P3M0 = 0x08; /* ... but P3.3 push-pull */
    AUXR = 0x95; /* Timers 0 and 2 from SYSclk, Timer 2 runs, UART from it */
    T2L = T2_RELOAD & 0xFF;
    T2H = T2_RELOAD >> 8;
    SCON = 0x50; /* 8 bits, receiver on */
    TL0 = T0_RELOAD & 0xFF;
    TH0 = T0_RELOAD >> 8;
    TR0 = 1;
    IT0 = 1; /* INT0 on the falling edge */
    IE0 = 0; /* the pull-up switching on was an edge too */
    print("STC8G1K08A ready\r\n");
    for (;;) {
        if (TF0) {
            TF0 = 0;
            if (++ms == 500) {
                ms = 0;
                P33 = !P33;
            }
        }
        if (RI) {
            RI = 0;
            send(SBUF);
        }
        if (IE0) {
            IE0 = 0;
            print("button\r\n");
        }
    }
}
