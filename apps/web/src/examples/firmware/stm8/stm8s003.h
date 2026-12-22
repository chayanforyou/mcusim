/* STM8S003F3 registers the example program uses (datasheet DS7147, chapter
 * 6), our own definitions: no vendor headers. The chip runs at 2 MHz, its
 * 16 MHz internal oscillator divided by 8, as after reset. */
#ifndef STM8S003_H
#define STM8S003_H

#define REG(a) (*(volatile unsigned char *)(a))

#define PD_DDR REG(0x5011)
#define PD_CR1 REG(0x5012)

#define TIM2_CR1 REG(0x5300)
#define TIM2_SR1 REG(0x5304)
#define TIM2_EGR REG(0x5306)
#define TIM2_CCMR2 REG(0x5308)
#define TIM2_CCER1 REG(0x530A)
#define TIM2_PSCR REG(0x530E) /* divides by 2^PSCR */
#define TIM2_ARRH REG(0x530F)
#define TIM2_ARRL REG(0x5310)
#define TIM2_CCR2H REG(0x5313)
#define TIM2_CCR2L REG(0x5314)

#define ADC_CSR REG(0x5400) /* bit 7: EOC, end of conversion; bits 3:0: channel */
#define ADC_CR1 REG(0x5401) /* bit 0: ADON */
#define ADC_CR2 REG(0x5402) /* bit 3: right alignment */
#define ADC_DRH REG(0x5404)
#define ADC_DRL REG(0x5405)

#endif
