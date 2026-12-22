/* I2C master of the STM8S003F3P6 at 16 MHz, 100 kHz, by the event sequence
   of RM0016 21.4.2: write the register number, restart, read three bytes
   from address 0x68, then call an address nobody has. */
#include "stm8s003.h"

#define I2C_CR1 R(0x5210)
#define I2C_CR2 R(0x5211)
#define I2C_FREQR R(0x5212)
#define I2C_DR R(0x5216)
#define I2C_SR1 R(0x5217)
#define I2C_SR2 R(0x5218)
#define I2C_SR3 R(0x5219)
#define I2C_CCRL R(0x521B)
#define I2C_CCRH R(0x521C)
#define I2C_TRISER R(0x521D)

static void put(char c) {
  while (!(UART1_SR & 0x80)) {}
  UART1_DR = c;
}
static void hex(uint8_t v) {
  put("0123456789ABCDEF"[v >> 4]);
  put("0123456789ABCDEF"[v & 15]);
}

/* START and the address byte; 0 if nobody answers. */
static uint8_t call(uint8_t a) {
  I2C_CR2 |= 1;
  while (!(I2C_SR1 & 1)) {}
  I2C_DR = a;
  for (;;) {
    if (I2C_SR1 & 2) return 1;
    if (I2C_SR2 & 4) {
      I2C_SR2 = 0;
      I2C_CR2 |= 2;
      return 0;
    }
  }
}

void main(void) {
  uint8_t k, got[3];
  CLK_CKDIVR = 0;
  UART1_BRR2 = 0x0B;
  UART1_BRR1 = 0x08;
  UART1_CR2 = 0x08;
  I2C_FREQR = 16;
  I2C_CCRL = 80;
  I2C_CCRH = 0;
  I2C_TRISER = 17;
  I2C_CR1 = 1;

  if (!call(0xD0)) put('?');
  (void)I2C_SR3;
  I2C_DR = 0;
  while (!(I2C_SR1 & 4)) {}
  I2C_CR2 |= 4;
  call(0xD1);
  (void)I2C_SR3;
  for (k = 0; k < 3; k++) {
    if (k == 2) I2C_CR2 = 2; /* no ACK for the last byte, then STOP */
    while (!(I2C_SR1 & 0x40)) {}
    got[k] = I2C_DR;
  }
  while (I2C_CR2 & 2) {}
  for (k = 0; k < 3; k++) hex(got[k]);
  put(call(0xA0) ? '!' : '-');
  put('\n');
  for (;;) {}
}
