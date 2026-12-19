/* ESP32 test programs: vectors and code in IRAM at 0x40080000, data and
   stack in DRAM at 0x3FFB0000. */
ENTRY(_start)
MEMORY {
  iram (rx) : ORIGIN = 0x40080000, LENGTH = 64K
  dram (rw) : ORIGIN = 0x3FFB0000, LENGTH = 80K
}
SECTIONS {
  .text : {
    *(.vectors)
    *(.literal .text .literal.* .text.*)
  } > iram
  .data : {
    *(.rodata .rodata.* .data .data.* .sdata .sdata.*)
    *(.bss .bss.* COMMON)
  } > dram
  _stack_top = ORIGIN(dram) + LENGTH(dram);
}
