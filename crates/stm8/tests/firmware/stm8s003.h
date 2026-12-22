/* Registers of the STM8S003F3 used here (ST datasheet DS7147, chapter 6). */
#include <stdint.h>

#define R(a) (*(volatile uint8_t *)(a))
#define R16(a) (*(volatile uint16_t *)(a))

/* Port x (A = 0 ...): ODR, IDR, DDR, CR1, CR2. */
#define PA 0x5000
#define PB 0x5005
#define PC 0x500A
#define PD 0x500F
#define ODR(p) R(p)
#define IDR(p) R((p) + 1)
#define DDR(p) R((p) + 2)
#define CR1(p) R((p) + 3)
#define CR2(p) R((p) + 4)

#define FLASH_CR1 R(0x505A)
#define FLASH_CR2 R(0x505B)
#define FLASH_NCR2 R(0x505C)
#define FLASH_IAPSR R(0x505F)
#define FLASH_PUKR R(0x5062)
#define FLASH_DUKR R(0x5064)
#define EXTI_CR1 R(0x50A0)
#define RST_SR R(0x50B3)
#define CLK_ECKR R(0x50C1)
#define CLK_CMSR R(0x50C3)
#define CLK_SWR R(0x50C4)
#define CLK_SWCR R(0x50C5)
#define CLK_CKDIVR R(0x50C6)
#define WWDG_CR R(0x50D1)
#define IWDG_KR R(0x50E0)
#define IWDG_PR R(0x50E1)
#define IWDG_RLR R(0x50E2)
#define AWU_CSR R(0x50F0)
#define AWU_APR R(0x50F1)
#define AWU_TBR R(0x50F2)
#define BEEP_CSR R(0x50F3)

#define SPI_CR1 R(0x5200)
#define SPI_CR2 R(0x5201)
#define SPI_SR R(0x5203)
#define SPI_DR R(0x5204)
#define UART1_SR R(0x5230)
#define UART1_DR R(0x5231)
#define UART1_BRR1 R(0x5232)
#define UART1_BRR2 R(0x5233)
#define UART1_CR2 R(0x5235)

#define TIM1_CR1 R(0x5250)
#define TIM1_IER R(0x5254)
#define TIM1_SR1 R(0x5255)
#define TIM1_EGR R(0x5257)
#define TIM1_CCMR3 R(0x525A)
#define TIM1_CCER1 R(0x525C)
#define TIM1_CCER2 R(0x525D)
#define TIM1_CNTRH R(0x525E)
#define TIM1_CNTRL R(0x525F)
#define TIM1_PSCRH R(0x5260)
#define TIM1_PSCRL R(0x5261)
#define TIM1_ARRH R(0x5262)
#define TIM1_ARRL R(0x5263)
#define TIM1_CCR3H R(0x5269)
#define TIM1_CCR3L R(0x526A)
#define TIM1_BKR R(0x526D)
#define TIM2_CR1 R(0x5300)
#define TIM2_CCMR1 R(0x5307)
#define TIM2_CCER1 R(0x530A)
#define TIM2_PSCR R(0x530E)
#define TIM2_ARRH R(0x530F)
#define TIM2_ARRL R(0x5310)
#define TIM2_CCR1H R(0x5311)
#define TIM2_CCR1L R(0x5312)
#define TIM4_CR1 R(0x5340)
#define TIM4_IER R(0x5343)
#define TIM4_SR R(0x5344)
#define TIM4_PSCR R(0x5347)
#define TIM4_ARR R(0x5348)

#define ADC_DB(n) R16(0x53E0 + 2 * (n))
#define ADC_CSR R(0x5400)
#define ADC_CR1 R(0x5401)
#define ADC_CR2 R(0x5402)
#define ADC_DRH R(0x5404)
#define ADC_DRL R(0x5405)
#define ITC_SPR(n) R(0x7F6F + (n)) /* 1 to 8 */

/* Interrupt numbers. */
enum { AWU_IRQ = 1, EXTIA_IRQ = 3, EXTIC_IRQ = 5, EXTID_IRQ = 6, UART1_RX_IRQ = 18, TIM4_IRQ = 23 };

#define sim() __asm__("sim")
#define rim() __asm__("rim")
#define wfi() __asm__("wfi")
#define halt() __asm__("halt")
