/* ESP32 chip test: ROM printf / delay / UART RX, the CPU clock switch,
   code and data in flash, a 64-bit division in the ROM, GPIO output, a
   timer-group alarm and a GPIO edge interrupt through the interrupt
   matrix, an I2C0 transfer nobody acknowledges on GPIO18 / GPIO19, an
   SPI3 transfer on GPIO25 / 26 / 33 that reads its own MOSI back, an
   LEDC PWM channel on GPIO27, DAC1 on GPIO25 read back by ADC2 with an
   ADC1 reading of GPIO34, and UART1 routed to GPIO17 by the GPIO matrix. */

#define REG(a) (*(volatile unsigned *)(a))

#define DPORT_CPU_PER_CONF 0x3ff0003c
#define DPORT_PERIP_CLK_EN 0x3ff000c0
#define DPORT_PERIP_RST_EN 0x3ff000c4
#define GPIO 0x3ff44000
#define OUT_W1TS (GPIO + 0x08)
#define OUT_W1TC (GPIO + 0x0c)
#define ENABLE_W1TS (GPIO + 0x24)
#define STATUS_W1TC (GPIO + 0x4c)
#define PIN(n) (GPIO + 0x88 + 4 * (n))
#define FUNC_IN_SEL(s) (GPIO + 0x130 + 4 * (s))
#define FUNC_OUT_SEL(n) (GPIO + 0x530 + 4 * (n))
#define IO_MUX_GPIO5 0x3ff4906c
#define IO_MUX_GPIO17 0x3ff49050
#define IO_MUX_GPIO18 0x3ff49070
#define IO_MUX_GPIO19 0x3ff49074
#define IO_MUX_GPIO25 0x3ff49024
#define IO_MUX_GPIO26 0x3ff49028
#define IO_MUX_GPIO27 0x3ff4902c
#define IO_MUX_GPIO33 0x3ff49020
#define I2C0 0x3ff53000
#define I2C_SCL 29 /* GPIO matrix signals */
#define I2C_SDA 30
#define SPI3 0x3ff65000
#define VSPICLK 63 /* GPIO matrix signals */
#define VSPIQ 64
#define VSPID 65
#define VSPICS0 68
#define LEDC 0x3ff59000
#define LEDC_HS_SIG_OUT0 71 /* GPIO matrix signal */
#define TIMG0 0x3ff5f000
#define SENS 0x3ff48800
#define RTCIO_PAD_DAC1 0x3ff48484
#define UART1_FIFO 0x3ff50000

#define SRC_TG0_T0 14
#define SRC_GPIO 22
#define INT_TIMER 9  /* level 1, level-triggered */
#define INT_GPIO 10  /* level 1, edge-triggered */

int ets_printf(const char *fmt, ...);
void ets_delay_us(unsigned us);
unsigned ets_get_cpu_frequency(void);
void ets_update_cpu_frequency_rom(unsigned mhz);
int uart_rx_one_char(unsigned char *c);
void intr_matrix_set(int cpu, int source, int irq);

static volatile unsigned ticks, buttons;
static const char flash_msg[] __attribute__((section(".drom.rodata"))) = "from flash";

__attribute__((section(".irom.text"), noinline)) int triple(int x) { return 3 * x; }

static inline unsigned ccount(void) {
    unsigned v;
    __asm__ volatile("rsr %0, ccount" : "=r"(v));
    return v;
}

static inline unsigned pending(void) {
    unsigned v;
    __asm__ volatile("rsr %0, interrupt" : "=r"(v));
    return v;
}

static inline void set_intenable(unsigned v) {
    __asm__ volatile("wsr %0, intenable\n rsync" ::"r"(v));
}

unsigned exc_handler(unsigned cause, unsigned epc) {
    if (cause != 4) {
        ets_printf("exception %u at %x\n", cause, epc);
        for (;;) {
        }
    }
    unsigned p = pending();
    if (p & 1 << INT_TIMER) {
        REG(TIMG0 + 0xa4) = 1;
        ticks++;
        if (ticks & 1)
            REG(OUT_W1TS) = 1 << 4;
        else
            REG(OUT_W1TC) = 1 << 4;
        /* The alarm clears ALARM_EN; auto-reload restarted the count. */
        if (ticks < 4)
            REG(TIMG0) |= 1 << 10;
    }
    if (p & 1 << INT_GPIO) {
        REG(STATUS_W1TC) = 1 << 5;
        __asm__ volatile("wsr %0, intclear" ::"r"(1 << INT_GPIO));
        buttons++;
    }
    return epc;
}

int main(void) {
    ets_printf("hello esp32 %u MHz\n", ets_get_cpu_frequency());
    REG(DPORT_CPU_PER_CONF) = 2;
    ets_update_cpu_frequency_rom(240);
    unsigned c0 = ccount();
    ets_delay_us(1000);
    unsigned dc = ccount() - c0;
    ets_printf("%u MHz, delay %u\n", ets_get_cpu_frequency(), dc / 1000);
    ets_printf("%s %d\n", flash_msg, triple(14));
    volatile long long big = 123456789012LL;
    ets_printf("div %d\n", (int)(big / -1000));

    /* GPIO2: three 500 us pulses. */
    REG(ENABLE_W1TS) = 1 << 2 | 1 << 4;
    for (int k = 0; k < 3; k++) {
        REG(OUT_W1TS) = 1 << 2;
        ets_delay_us(500);
        REG(OUT_W1TC) = 1 << 2;
        ets_delay_us(500);
    }

    /* TIMG0 timer 0: 1 MHz (APB / 80), alarm every 500 us. */
    intr_matrix_set(0, SRC_TG0_T0, INT_TIMER);
    REG(TIMG0 + 0x10) = 500;
    REG(TIMG0 + 0x14) = 0;
    REG(TIMG0 + 0x18) = 0;
    REG(TIMG0 + 0x1c) = 0;
    REG(TIMG0 + 0x20) = 1;
    REG(TIMG0 + 0x98) = 1;
    REG(TIMG0) = 1u << 31 | 1 << 30 | 1 << 29 | 80 << 13 | 1 << 11 | 1 << 10;
    set_intenable(1 << INT_TIMER | 1 << INT_GPIO);
    while (ticks < 4) {
    }
    ets_printf("timer %u\n", ticks);

    /* I2C0 at 100 kHz (APB 80 MHz): SDA on GPIO18, SCL on GPIO19, open
       drain with the pull-ups. START, address 0x3c to write, a data byte
       and STOP; nobody answers, so the address gets no ACK. */
    for (int k = 0; k < 2; k++) {
        int pin = 18 + k, sig = k ? I2C_SCL : I2C_SDA;
        REG(k ? IO_MUX_GPIO19 : IO_MUX_GPIO18) = 2 << 12 | 1 << 9 | 1 << 8;
        REG(PIN(pin)) = 1 << 2;
        REG(FUNC_OUT_SEL(pin)) = sig;
        REG(FUNC_IN_SEL(sig)) = 1 << 7 | pin;
    }
    REG(I2C0 + 0x04) = 1 << 8 | 1 << 4 | 3; /* CLK_EN, master, open drain */
    REG(I2C0 + 0x00) = 399;                  /* SCL low - 1 */
    REG(I2C0 + 0x38) = 393;                  /* SCL high - 7 */
    REG(I2C0 + 0x30) = 200;                  /* SDA hold */
    REG(I2C0 + 0x34) = 200;                  /* SDA sample */
    for (int off = 0x40; off <= 0x4c; off += 4)
        REG(I2C0 + off) = 400; /* START / STOP setup and hold */
    REG(I2C0 + 0x1c) = 0x3c << 1;
    REG(I2C0 + 0x1c) = 0x5a;
    REG(I2C0 + 0x58) = 0 << 11;                 /* RSTART */
    REG(I2C0 + 0x5c) = 1 << 11 | 1 << 8 | 2;    /* WRITE 2, check ACK */
    REG(I2C0 + 0x60) = 3 << 11;                 /* STOP */
    REG(I2C0 + 0x24) = 0x1fff;
    REG(I2C0 + 0x04) |= 1 << 5; /* TRANS_START */
    while (!(REG(I2C0 + 0x20) & 1 << 7)) {
    }
    ets_printf("i2c ack_err %u\n", REG(I2C0 + 0x20) >> 10 & 1);

    /* SPI3 (VSPI) master at 2 MHz, mode 0, MSB first: SCK on GPIO25, MOSI
       on GPIO26, CS0 on GPIO33; MISO reads GPIO26 through the matrix. An
       8-bit command 0x9f, then 24 bits full duplex from W0. */
    REG(DPORT_PERIP_CLK_EN) |= 1 << 16;
    REG(DPORT_PERIP_RST_EN) |= 1 << 16;
    REG(DPORT_PERIP_RST_EN) &= ~(1u << 16);
    REG(IO_MUX_GPIO25) = 2 << 12 | 1 << 9;
    REG(IO_MUX_GPIO26) = 2 << 12 | 1 << 9;
    REG(IO_MUX_GPIO33) = 2 << 12 | 1 << 9;
    REG(FUNC_OUT_SEL(25)) = VSPICLK;
    REG(FUNC_OUT_SEL(26)) = VSPID;
    REG(FUNC_OUT_SEL(33)) = VSPICS0;
    REG(FUNC_IN_SEL(VSPIQ)) = 1 << 7 | 26;
    REG(SPI3 + 0x34) = 1 << 2 | 1 << 1;                        /* CS0 only */
    REG(SPI3 + 0x08) = 0;                                      /* MSB first */
    REG(SPI3 + 0x14) = 0;
    REG(SPI3 + 0x18) = 1 << 18 | 19 << 12 | 9 << 6 | 19;       /* 80 / 40 MHz */
    REG(SPI3 + 0x1c) = 1u << 31 | 1 << 28 | 1 << 27 | 1;      /* cmd, duplex */
    REG(SPI3 + 0x24) = 7u << 28 | 0x9f;
    REG(SPI3 + 0x28) = 23;
    REG(SPI3 + 0x2c) = 23;
    REG(SPI3 + 0x80) = 0x563412;
    REG(SPI3 + 0x38) = 0;
    REG(SPI3) = 1 << 18; /* USR */
    while (REG(SPI3) & 1 << 18) {
    }
    ets_printf("spi3 %08x done %u\n", REG(SPI3 + 0x80), REG(SPI3 + 0x38) >> 4 & 1);

    /* LEDC high-speed timer 0 from APB, 10 bits, divider 2000 / 256: 10 kHz.
       High-speed channel 0 on GPIO27: high from count 100 for 256 counts.
       DUTY_START loads the duty at the next overflow; it clears a period
       later (one fade step of 0) with DUTY_CHNG_END. */
    REG(DPORT_PERIP_CLK_EN) |= 1 << 11;
    REG(DPORT_PERIP_RST_EN) |= 1 << 11;
    REG(DPORT_PERIP_RST_EN) &= ~(1u << 11);
    REG(IO_MUX_GPIO27) = 2 << 12;
    REG(FUNC_OUT_SEL(27)) = LEDC_HS_SIG_OUT0;
    REG(LEDC + 0x140) = 1 << 25 | 2000 << 5 | 10;
    REG(LEDC + 0x00) = 1 << 2;  /* timer 0, output enabled */
    REG(LEDC + 0x04) = 100;     /* HPOINT */
    REG(LEDC + 0x08) = 256 << 4;
    REG(LEDC + 0x0c) = 1u << 31 | 1 << 30 | 1 << 20 | 1 << 10;
    while (REG(LEDC + 0x0c) & 1u << 31) {
    }
    ets_printf("ledc %u raw %x\n", REG(LEDC + 0x10) >> 4, REG(LEDC + 0x180));

    /* DAC1 on GPIO25 (over SPI3's SCK) at 128 / 256 of VDD, from its
       register (cosine generator off). Then one-shot conversions of the RTC
       controller, 12 bits, 11 dB (the reset attenuation), data inversion
       on: ADC1 channel 6 (GPIO34) and ADC2 channel 8 (GPIO25). */
    REG(SENS + 0x9c) &= ~(3u << 24);
    REG(RTCIO_PAD_DAC1) = 128 << 19 | 1 << 18 | 1 << 17 | 1 << 10;
    ets_delay_us(10);
    unsigned adc[2];
    for (int n = 0; n < 2; n++) {
        unsigned ctrl = n ? SENS + 0x90 : SENS, start = n ? SENS + 0x94 : SENS + 0x54;
        REG(ctrl) = (REG(ctrl) & ~(1u << (27 + n))) | 1 << (28 + n);
        REG(start) = 1u << 31 | 1 << (19 + (n ? 8 : 6)) | 1 << 18;
        REG(start) |= 1 << 17;
        while (!(REG(start) & 1 << 16)) {
        }
        adc[n] = REG(start) & 0xffff;
    }
    ets_printf("adc %u %u\n", adc[0], adc[1]);

    /* GPIO5: pull-up input, falling-edge interrupt to the PRO CPU. */
    REG(IO_MUX_GPIO5) = 2 << 12 | 1 << 9 | 1 << 8;
    REG(PIN(5)) = 2 << 7 | 4 << 13;
    intr_matrix_set(0, SRC_GPIO, INT_GPIO);

    /* UART1's TX on GPIO17 through the GPIO matrix, once UART0's backlog
       has gone (its bytes and UART1's share the serial log). */
    ets_delay_us(6000);
    REG(IO_MUX_GPIO17) = 2 << 12;
    REG(FUNC_OUT_SEL(17)) = 17;
    REG(UART1_FIFO) = 'U';
    ets_delay_us(200);
    ets_printf("ready\n");

    for (;;) {
        unsigned char c;
        if (uart_rx_one_char(&c) == 0)
            ets_printf("got %c\n", c);
        if (buttons) {
            buttons = 0;
            ets_printf("button\n");
        }
    }
}
