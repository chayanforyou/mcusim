/* Shared routines of the AVR example programs (see lib.h). */
#include "lib.h"

void delay_ms(uint16_t ms) {
    while (ms--) delay_us(999); /* plus the loop's few cycles */
}

uint16_t udiv(uint16_t n, uint16_t d, uint16_t *rem) {
    /* Shift-and-subtract long division, one quotient bit per step. */
    uint16_t q = 0, r = 0;
    for (uint8_t k = 16; k--;) {
        r = (r << 1) | (n >> 15);
        n <<= 1;
        q <<= 1;
        if (r >= d) {
            r -= d;
            q |= 1;
        }
    }
    if (rem) *rem = r;
    return q;
}

char *dec(char *out, uint16_t v, uint8_t width) {
    static const __flash uint16_t pow10[] = {10000, 1000, 100, 10, 1};
    uint8_t started = 0;
    for (uint8_t k = 0; k < 5; k++) {
        char d = '0';
        while (v >= pow10[k]) {
            v -= pow10[k];
            d++;
        }
        if (d != '0' || started || 5 - k <= width || k == 4) {
            *out++ = d;
            started = 1;
        }
    }
    *out = 0;
    return out;
}

/* ---- serial (USART0, 8N1) */

void uart_init(uint16_t ubrr) {
    UBRR0 = ubrr;
    UCSR0B = 0x18; /* RXEN0 | TXEN0; UCSR0C resets to 8N1 */
}

void uart_putc(char c) {
    while (!(UCSR0A & 0x20)) { /* UDRE0: the buffer is free */
    }
    UDR0 = c;
}

char uart_getc(void) {
    while (!(UCSR0A & 0x80)) { /* RXC0: a byte has arrived */
    }
    return UDR0;
}

void uart_print(const __flash char *s) {
    while (*s) uart_putc(*s++);
}

void uart_text(const char *s) {
    while (*s) uart_putc(*s++);
}

/* ---- HD44780 character LCD, 4-bit bus: RS PB0, E PB1, D4-D7 PD4-PD7 */

static void lcd_nibble(uint8_t n) {
    PORTD = (PORTD & 0x0F) | (n << 4);
    PORTB |= 0x02; /* E high for at least 450 ns, data taken on its falling edge */
    delay_us(1);
    PORTB &= ~0x02;
    delay_us(50); /* longer than any write except clear and home */
}

static void lcd_byte(uint8_t b, uint8_t rs) {
    if (rs) PORTB |= 0x01;
    else PORTB &= ~0x01;
    lcd_nibble(b >> 4);
    lcd_nibble(b & 0x0F);
}

void lcd_cmd(uint8_t c) {
    lcd_byte(c, 0);
    if (c < 4) delay_ms(2); /* clear and home take 1.52 ms */
}

void lcd_putc(char c) {
    lcd_byte(c, 1);
}

void lcd_init(void) {
    DDRB |= 0x03;
    DDRD |= 0xF0;
    delay_ms(40); /* power-on time */
    /* Datasheet "initialization by instruction": 8-bit mode three times, then 4-bit. */
    lcd_nibble(0x3);
    delay_ms(5);
    lcd_nibble(0x3);
    delay_us(100);
    lcd_nibble(0x3);
    lcd_nibble(0x2);
    lcd_cmd(0x28); /* 4-bit, two lines, 5x8 dots */
    lcd_cmd(0x0C); /* display on, no cursor */
    lcd_cmd(0x06); /* move right after each character */
    lcd_cmd(0x01); /* clear */
}

void lcd_goto(uint8_t col, uint8_t row) {
    lcd_cmd(0x80 | (row ? 0x40 : 0) | col);
}

void lcd_print(const __flash char *s) {
    while (*s) lcd_putc(*s++);
}

void lcd_text(const char *s) {
    while (*s) lcd_putc(*s++);
}

/* ---- I2C (TWI) master */

void i2c_init(void) {
    TWSR = 0;
    TWBR = 72; /* SCL = 16 MHz / (16 + 2 * 72) = 100 kHz */
}

/* Start TWI operation `cr` (TWINT | TWEN plus its own bits), wait, return the status. */
static uint8_t twi(uint8_t cr) {
    TWCR = cr;
    while (!(TWCR & 0x80)) {
    }
    return TWSR & 0xF8;
}

#define TW_GO 0x84    /* TWINT | TWEN */
#define TW_START 0xA4 /* | TWSTA */
#define TW_STOP 0x94  /* | TWSTO */
#define TW_ACK 0xC4   /* | TWEA */

/* START, then the address byte; 0 when acknowledged. */
static uint8_t i2c_begin(uint8_t sla) {
    twi(TW_START);
    TWDR = sla;
    uint8_t s = twi(TW_GO);
    return s != 0x18 && s != 0x40; /* SLA+W or SLA+R acknowledged */
}

static uint8_t i2c_send(uint8_t b) {
    TWDR = b;
    return twi(TW_GO) != 0x28; /* data acknowledged */
}

static uint8_t i2c_end(uint8_t err) {
    TWCR = TW_STOP;
    return err;
}

uint8_t i2c_write(uint8_t addr, uint8_t reg, const uint8_t *buf, uint8_t n) {
    if (i2c_begin(addr << 1) || i2c_send(reg)) return i2c_end(1);
    while (n--)
        if (i2c_send(*buf++)) return i2c_end(1);
    return i2c_end(0);
}

uint8_t i2c_read(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n) {
    if (i2c_begin(addr << 1) || i2c_send(reg) || i2c_begin(addr << 1 | 1)) return i2c_end(1);
    while (n--) {
        twi(n ? TW_ACK : TW_GO); /* acknowledge all but the last byte */
        *buf++ = TWDR;
    }
    return i2c_end(0);
}

/* ---- SPI master */

void spi_init(uint8_t rate) {
    DDRB |= 0x2C;        /* MOSI PB3, SCK PB5, SS PB2 (an output keeps master mode) */
    SPCR = 0x50 | rate;  /* SPE | MSTR, mode 0 */
}

uint8_t spi_xfer(uint8_t b) {
    SPDR = b;
    while (!(SPSR & 0x80)) { /* SPIF */
    }
    return SPDR;
}

/* ---- ADC */

uint16_t adc_read(uint8_t ch) {
    ADMUX = 0x40 | ch;   /* AVCC reference, right adjusted */
    ADCSRA = 0xC7;       /* ADEN | ADSC, clk/128 = 125 kHz */
    while (ADCSRA & 0x40) { /* ADSC clears when done */
    }
    return ADCW;
}
