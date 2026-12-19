/* Linker script of the ESP8266 example programs: code (with its literals)
   in IRAM, constants and variables in DRAM; the boot ROM copies both from
   the ELF file. Nothing runs from flash. */
ENTRY(_start)
MEMORY {
  iram (rx) : ORIGIN = 0x40100000, LENGTH = 32K
  dram (rw) : ORIGIN = 0x3FFE8000, LENGTH = 80K
}
SECTIONS {
  .text : { *(.entry) *(.literal .text .literal.* .text.*) } > iram
  .data : { *(.rodata .rodata.* .data .data.*) } > dram
  /DISCARD/ : { *(.comment .xtensa.info .xt.*) }
  _stack_top = ORIGIN(dram) + LENGTH(dram);
}
ASSERT(SIZEOF(.text) > 0, "no code")
