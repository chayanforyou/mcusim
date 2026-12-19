/* Test programs: code in IRAM at 0x40100000, data and stack in DRAM. */
ENTRY(_start)
MEMORY {
  iram (rx) : ORIGIN = 0x40100000, LENGTH = 32K
  dram (rw) : ORIGIN = 0x3FFE8000, LENGTH = 80K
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
