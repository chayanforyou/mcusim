/* ESP8266 chip test: ROM functions (printf, delays, libgcc integer and
   float helpers, memory and string functions, SPI flash), code running from
   flash, GPIO outputs (GPIO2, GPIO16), FRC1 timer interrupts toggling
   GPIO4, a GPIO5 edge interrupt, an HSPI byte, UART0 receive interrupts
   (upper-case echo) and the switch to 160 MHz. */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define UART0_FIFO REG(0x60000000)
#define UART0_INT_ST REG(0x60000008)
#define UART0_INT_ENA REG(0x6000000c)
#define UART0_INT_CLR REG(0x60000010)
#define UART0_CLKDIV REG(0x60000014)
#define UART0_STATUS REG(0x6000001c)
#define UART0_CONF1 REG(0x60000024)
#define GPIO_OUT_W1TS REG(0x60000304)
#define GPIO_OUT_W1TC REG(0x60000308)
#define GPIO_EN_W1TS REG(0x60000310)
#define GPIO_STATUS REG(0x6000031c)
#define GPIO_STATUS_W1TC REG(0x60000324)
#define GPIO_PIN(n) REG(0x60000328 + 4 * (n))
#define FRC1_LOAD REG(0x60000600)
#define FRC1_CTRL REG(0x60000608)
#define FRC1_INT REG(0x6000060c)
#define RTC_GPIO_OUT REG(0x60000768)
#define RTC_GPIO_EN REG(0x60000774)
#define MUX_GPIO2 REG(0x60000838)
#define MUX_GPIO4 REG(0x6000083c)
#define MUX_GPIO5 REG(0x60000840)
#define SPI1CMD REG(0x60000100)
#define SPI1CLK REG(0x60000118)
#define SPI1U REG(0x6000011c)
#define SPI1U1 REG(0x60000120)
#define SPI1P REG(0x6000012c)
#define SPI1W0 REG(0x60000140)
#define MUX(off) REG(0x60000800 + (off))
#define DPORT_EDGE_INT REG(0x3ff00004)
#define DPORT_CPU2X REG(0x3ff00014)

int ets_printf(const char *fmt, ...);
void ets_delay_us(uint32_t us);
uint32_t ets_get_cpu_frequency(void);
void ets_update_cpu_frequency(uint32_t mhz);
void ets_isr_attach(int n, void (*f)(void *), void *arg);
void ets_isr_unmask(uint32_t mask);
int uart_tx_one_char(uint8_t c);
int SPIRead(uint32_t off, void *dst, uint32_t n);
int SPIWrite(uint32_t off, const void *src, uint32_t n);
int SPIEraseSector(uint32_t sector);
void *memcpy(void *d, const void *s, unsigned n);
int memcmp(const void *a, const void *b, unsigned n);
unsigned strlen(const char *s);

#define IROM __attribute__((section(".irom0.text")))

static const uint32_t table[4] __attribute__((section(".irom.rodata"), aligned(4))) = {0x11223344, 0x55667788, 0x99aabbcc, 0xddeeff00};

IROM __attribute__((noinline)) uint32_t from_flash(uint32_t x) {
    return x * 3 + table[x & 3];
}

static volatile int frc1_count, gpio_count;

static void frc1_isr(void *arg) {
    (void)arg;
    FRC1_INT = 1;
    if (frc1_count & 1)
        GPIO_OUT_W1TC = 1 << 4;
    else
        GPIO_OUT_W1TS = 1 << 4;
    if (++frc1_count == 4)
        FRC1_CTRL = 0;
}

static void gpio_isr(void *arg) {
    (void)arg;
    uint32_t s = GPIO_STATUS;
    GPIO_STATUS_W1TC = s;
    if (s & 1 << 5)
        gpio_count++;
}

static void uart_isr(void *arg) {
    (void)arg;
    while (UART0_STATUS & 0xff) {
        uint8_t c = UART0_FIFO;
        uart_tx_one_char(c >= 'a' && c <= 'z' ? c - 32 : c);
    }
    UART0_INT_CLR = 0x1ff;
}

static void toggle2(void) {
    GPIO_OUT_W1TS = 1 << 2;
    ets_delay_us(1000);
    GPIO_OUT_W1TC = 1 << 2;
    ets_delay_us(1000);
}

int main(void) {
    UART0_CLKDIV = 80000000 / 115200;
    ets_printf("boot %d\n", ets_get_cpu_frequency());

    volatile int a = -100, b = 7;
    volatile unsigned u = 1000000, v = 3;
    volatile uint64_t big = 0x123456789ull, d = 1000;
    ets_printf("div %d %d %u %u\n", a / b, a % b, u / v, (unsigned)(big / d));
    volatile float f = 1.5f, g = 2.25f;
    volatile double x = 10.0, y = 4.0;
    ets_printf("float %d %d %d\n", (int)(f * g * 100), (int)((f - g) * 100), (int)(x / y * 1000));

    char buf[16];
    const char *msg = "hello";
    memcpy(buf, msg, strlen(msg) + 1);
    ets_printf("mem %s %d %-4s|%04x\n", buf, memcmp(buf, "help", 4) > 0, "ab", 0xbe);

    uint32_t w;
    SPIRead((uint32_t)&table[2] - 0x40200000, &w, 4);
    ets_printf("flash %x %x %x\n", from_flash(5), table[1], w);
    uint32_t out[2] = {0x12345678, 0xcafef00d}, in[2];
    SPIEraseSector(0x100);
    SPIWrite(0x100000, out, 8);
    SPIRead(0x100000, in, 8);
    ets_printf("spi %x %x\n", in[0], in[1]);

    /* HSPI as Arduino's SPI.begin() sets it: GPIO12-15 function 2, mode 0,
       1 MHz (80 MHz / 10 / 8), 8-bit duplex, hardware CS on GPIO15. */
    MUX(0x04) = MUX(0x08) = MUX(0x0c) = MUX(0x10) = 2 << 4;
    SPI1CLK = 9 << 18 | 7 << 12 | 3 << 6 | 7;
    SPI1U = 1 << 27 | 1 << 0 | 1 << 5 | 1 << 4;
    SPI1U1 = 7 << 17 | 7 << 8;
    SPI1P = 6; /* CS0 enabled */
    SPI1W0 = 0xa5;
    SPI1CMD |= 1 << 18;
    while (SPI1CMD & 1 << 18)
        ;
    ets_printf("hspi %x\n", SPI1W0 & 0xff);

    MUX_GPIO2 = 0;
    MUX_GPIO4 = 0;
    GPIO_EN_W1TS = 1 << 2 | 1 << 4;
    ets_printf("gpio\n");
    toggle2();
    toggle2();

    ets_isr_attach(9, frc1_isr, 0);
    DPORT_EDGE_INT |= 1 << 1;
    FRC1_LOAD = 80 * 500;
    FRC1_CTRL = 1 << 7 | 1 << 6;
    ets_isr_unmask(1 << 9);
    while (frc1_count < 4)
        ;
    ets_printf("frc1 %d\n", frc1_count);

    DPORT_CPU2X |= 1;
    ets_update_cpu_frequency(160);
    ets_printf("cpu %d\n", ets_get_cpu_frequency());
    toggle2();
    RTC_GPIO_EN = 1;
    RTC_GPIO_OUT = 1;

    MUX_GPIO5 = 1 << 7; /* GPIO function, pull-up */
    GPIO_PIN(5) = 1 << 7; /* rising edge */
    ets_isr_attach(4, gpio_isr, 0);
    ets_isr_attach(5, uart_isr, 0);
    UART0_CONF1 = 1; /* RX full threshold: one byte */
    UART0_INT_ENA = 1;
    ets_isr_unmask(1 << 4 | 1 << 5);
    ets_printf("ready\n");
    int seen = 0;
    for (;;) {
        __asm__ volatile("waiti 0");
        if (gpio_count != seen) {
            seen = gpio_count;
            ets_printf("gpio %d\n", seen);
        }
    }
}
