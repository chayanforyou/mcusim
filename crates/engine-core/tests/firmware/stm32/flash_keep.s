@ flash_keep.s: STM32F103 at reset (HSI). PA0 goes high if the halfword at
@ 0x08001000 is 0x1234; otherwise the program writes 0x1234 there (FPEC:
@ unlock, PG, halfword write, wait for BSY) and leaves PA0 low.
@ Build: clang -target thumbv7m-none-eabi -c flash_keep.s, then the .text
@ section as raw bytes at 0x08000000 (flash_keep.bin).
.syntax unified
.thumb
.text
.word 0x20005000
.word 0x08000009
reset:
  ldr r0, =0x40021018
  movs r1, #4
  str r1, [r0]
  ldr r0, =0x40010800
  ldr r1, =0x44444442
  str r1, [r0]
  ldr r3, =0x4001080C
  ldr r4, =0x08001000
  ldrh r2, [r4]
  ldr r5, =0x1234
  cmp r2, r5
  bne write
  movs r1, #1
  str r1, [r3]
hang:
  b hang
write:
  ldr r0, =0x40022000
  ldr r1, =0x45670123
  str r1, [r0, #4]
  ldr r1, =0xCDEF89AB
  str r1, [r0, #4]
  movs r1, #1
  str r1, [r0, #0x10]
  strh r5, [r4]
wait:
  ldr r1, [r0, #0xC]
  lsls r1, r1, #31
  bmi wait
  movs r1, #0
  str r1, [r0, #0x10]
  b hang
.ltorg
