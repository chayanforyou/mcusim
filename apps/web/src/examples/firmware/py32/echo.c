/* echo.c: PY32F002A on its 8 MHz reset clock (HSI). SysTick counts 1 ms
 * ticks and the LED on PB1 toggles every 500 ms; USART1 (PA2 TX, PA3 RX,
 * AF1) sends back every byte received at 9600 baud; EXTI0 catches the
 * falling edge of the button on PA0 (pull-up) and the program says so. */
#include "py32f002a.h"

static void send(char c) {
    while (!(USART1_SR & 1u << 7)) { /* TXE */
    }
    USART1_DR = (uint8_t)c;
}

static void print(const char *s) {
    while (*s)
        send(*s++);
}

int main(void) {
    RCC_IOPENR |= 1u << 0 | 1u << 1; /* GPIOA, GPIOB */
    RCC_APBENR2 |= 1u << 14;         /* USART1 */
    /* PB1 output; PA0 input with pull-up; PA2, PA3 alternate function 1. */
    MODER(GPIOB) = (MODER(GPIOB) & ~(3u << 2)) | 1u << 2;
    PUPDR(GPIOA) = (PUPDR(GPIOA) & ~3u) | 1u;
    MODER(GPIOA) = (MODER(GPIOA) & ~(3u | 15u << 4)) | 10u << 4;
    AFRL(GPIOA) = (AFRL(GPIOA) & ~(0xFFu << 8)) | 0x11u << 8;
    USART1_BRR = 833;                          /* 8 MHz / 9600 */
    USART1_CR1 = 1u << 13 | 1u << 3 | 1u << 2; /* UE, TE, RE */
    EXTI_FTSR = 1;                             /* line 0 (PA0): falling edge */
    EXTI_PR = 1;
    SYST_RVR = 8000 - 1; /* 1 ms */
    SYST_CSR = 5;        /* processor clock, counter on */
    print("PY32F002A ready\r\n");
    uint32_t ms = 0;
    for (;;) {
        if (SYST_CSR & 1u << 16) { /* COUNTFLAG */
            if (++ms == 500) {
                ms = 0;
                ODR(GPIOB) ^= 1u << 1;
            }
        }
        if (USART1_SR & 1u << 5) /* RXNE */
            send((char)USART1_DR);
        if (EXTI_PR & 1) {
            EXTI_PR = 1;
            print("button\r\n");
        }
    }
}
