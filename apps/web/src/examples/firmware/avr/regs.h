/* ATmega328P registers the example programs use, as data-space addresses
 * (datasheet section 30, "Register Summary"). Our own definitions: the
 * programs use no avr-libc headers. */
#ifndef REGS_H
#define REGS_H

/* Fixed-width types from the compiler's own predefined macros (no C library headers). */
typedef __UINT8_TYPE__ uint8_t;
typedef __INT8_TYPE__ int8_t;
typedef __UINT16_TYPE__ uint16_t;
typedef __INT16_TYPE__ int16_t;
typedef __UINT32_TYPE__ uint32_t;

#define REG(a) (*(volatile uint8_t *)(a))
#define REG16(a) (*(volatile uint16_t *)(a))

#define PINB REG(0x23)
#define DDRB REG(0x24)
#define PORTB REG(0x25)
#define PINC REG(0x26)
#define DDRC REG(0x27)
#define PORTC REG(0x28)
#define PIND REG(0x29)
#define DDRD REG(0x2A)
#define PORTD REG(0x2B)

#define TIFR1 REG(0x36)
#define SPCR REG(0x4C)
#define SPSR REG(0x4D)
#define SPDR REG(0x4E)

#define ADCW REG16(0x78) /* ADCL then ADCH: the compiler reads the low byte first */
#define ADCSRA REG(0x7A)
#define ADMUX REG(0x7C)
#define DIDR0 REG(0x7E)

#define TCCR1A REG(0x80)
#define TCCR1B REG(0x81)
#define TCNT1 REG16(0x84)
#define ICR1 REG16(0x86)
#define OCR1A REG16(0x88)

#define TWBR REG(0xB8)
#define TWSR REG(0xB9)
#define TWDR REG(0xBB)
#define TWCR REG(0xBC)

#define UCSR0A REG(0xC0)
#define UCSR0B REG(0xC1)
#define UBRR0 REG16(0xC4)
#define UDR0 REG(0xC6)

#endif
