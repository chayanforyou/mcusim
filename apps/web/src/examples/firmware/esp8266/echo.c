/* echo.c: NodeMCU (ESP8266 at 80 MHz). The blue LED on GPIO2 (lit when the
 * pin is low) blinks at 1 Hz, timed by the CPU's cycle counter CCOUNT; at
 * the same time UART0 (115200 baud, TX GPIO1, RX GPIO3) greets and then
 * sends back every byte it receives, a line end after a carriage return.
 * Registers: ESP8266 Technical Reference (UART, GPIO, IO_MUX). */
typedef __UINT32_TYPE__ uint32_t;
typedef __INT32_TYPE__ int32_t;

#define REG(a) (*(volatile uint32_t *)(a))
#define UART0_FIFO REG(0x60000000)
#define UART0_CLKDIV REG(0x60000014)
#define UART0_STATUS REG(0x6000001C) /* bits 7-0: bytes received, 23-16: bytes to send */
#define GPIO_OUT_W1TS REG(0x60000304)
#define GPIO_OUT_W1TC REG(0x60000308)
#define GPIO_EN_W1TS REG(0x60000310)
#define MUX_GPIO2 REG(0x60000838)

#define CPU_HZ 80000000u

static uint32_t ccount(void) {
    uint32_t c;
    __asm__ volatile("rsr %0, ccount" : "=a"(c));
    return c;
}

static void putc(char c) {
    while ((UART0_STATUS >> 16 & 0xFF) >= 126) { /* the 128-byte TX FIFO is full */
    }
    UART0_FIFO = c;
}

int main(void) {
    UART0_CLKDIV = CPU_HZ / 115200;
    MUX_GPIO2 = 0;         /* function 0: GPIO2 */
    GPIO_OUT_W1TS = 1 << 2; /* high: the LED starts off */
    GPIO_EN_W1TS = 1 << 2;
    for (const char *s = "ESP8266 echo\r\n"; *s; s++) putc(*s);
    uint32_t next = ccount() + CPU_HZ / 2, led = 0;
    for (;;) {
        if ((int32_t)(ccount() - next) >= 0) { /* half a second gone (wraps every 54 s) */
            next += CPU_HZ / 2;
            led = !led;
            if (led) GPIO_OUT_W1TC = 1 << 2; /* low: LED on */
            else GPIO_OUT_W1TS = 1 << 2;
        }
        if (UART0_STATUS & 0xFF) {
            char c = UART0_FIFO;
            putc(c);
            if (c == '\r') putc('\n');
        }
    }
}
