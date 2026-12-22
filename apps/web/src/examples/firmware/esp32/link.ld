/* Linker script of the ESP32 example programs: code (with its literals) in
   IRAM, constants and variables in DRAM; the program is loaded from the ELF
   file as the ROM loader would. ROM entry points are from ESP-IDF's ROM
   linker scripts (interface facts). */
ENTRY(_start)
MEMORY {
  iram (rx) : ORIGIN = 0x40080000, LENGTH = 64K
  dram (rw) : ORIGIN = 0x3FFB0000, LENGTH = 64K
}
SECTIONS {
  .text : { *(.vectors) *(.literal .text .literal.* .text.*) } > iram
  .data : { *(.rodata .rodata.* .data .data.*) } > dram
  .bss (NOLOAD) : { *(.bss .bss.* COMMON) } > dram
  /DISCARD/ : { *(.comment .xtensa.info .xt.*) }
  _stack_top = ORIGIN(dram) + LENGTH(dram);
}
PROVIDE(ets_delay_us = 0x40008534);
