/* Small routines shared by the AVR example programs (ATmega328P at 16 MHz,
 * as on an Arduino Uno). Each program links only the ones it calls.
 *
 * Fixed wiring, by Arduino pin name:
 *   character LCD (HD44780, 4-bit): RS D8, E D9, D4-D7 on D4-D7 (RW to GND)
 *   I2C: SDA A4, SCL A5 (the module's pull-ups)
 *   SPI: MOSI D11, SCK D13, chip select D10 (the program drives it)
 *   serial: TX D1, RX D0
 */
#ifndef LIB_H
#define LIB_H

#include "regs.h"

#define F_CPU 16000000UL

/* A string literal kept in flash (read with LPM), for the *_print routines. */
#define F(s) (__extension__({ static const __flash char f_[] = s; f_; }))

/* Busy waits. delay_us takes a constant; delay_ms counts milliseconds. */
#define delay_us(us) __builtin_avr_delay_cycles((us) * (F_CPU / 1000000UL))
void delay_ms(uint16_t ms);

/* n / d and n % d without the compiler's division helpers (libgcc). */
uint16_t udiv(uint16_t n, uint16_t d, uint16_t *rem);
/* `v` in decimal into `out` (at least `width` digits, zero padded); returns the end. */
char *dec(char *out, uint16_t v, uint8_t width);

void uart_init(uint16_t ubrr);
void uart_putc(char c);
char uart_getc(void);
void uart_print(const __flash char *s);
void uart_text(const char *s);

void lcd_init(void);
void lcd_cmd(uint8_t c);
void lcd_putc(char c);
void lcd_goto(uint8_t col, uint8_t row);
void lcd_print(const __flash char *s);
void lcd_text(const char *s);

/* I2C master at 100 kHz. The transfers return 0 when every byte was acknowledged. */
void i2c_init(void);
uint8_t i2c_write(uint8_t addr, uint8_t reg, const uint8_t *buf, uint8_t n);
uint8_t i2c_read(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n);

/* SPI master, mode 0, MSB first; `rate` is SPCR's SPR1:0 (0: F_CPU / 4 ... 3: F_CPU / 128). */
void spi_init(uint8_t rate);
uint8_t spi_xfer(uint8_t b);

/* 10-bit conversion of ADC channel `ch` (A0-A5), against AVCC. */
uint16_t adc_read(uint8_t ch);

#endif
