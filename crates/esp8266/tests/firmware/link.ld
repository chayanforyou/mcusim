/* Chip test program: code and data in IRAM / DRAM, one function and its
   table in flash (.irom0.text at 0x40201010, where elf2bin.py puts the
   program's first segment). The section names are the ones elf2bin.py
   copies. ROM functions come from the SDK's eagle.rom.addr.v6.ld, given
   on the command line. */
ENTRY(_start)
MEMORY {
  iram  (rx) : ORIGIN = 0x40100000, LENGTH = 32K
  dram  (rw) : ORIGIN = 0x3FFE8000, LENGTH = 80K
  irom  (rx) : ORIGIN = 0x40201010, LENGTH = 64K
}
SECTIONS {
  .irom0.text : { LONG(0) LONG(0) /* elf2bin.py stores the CRC here */ *(.irom0.literal .irom0.text .irom0.text.* .irom.rodata) } > irom
  .text : { *(.entry) *(.literal .text .literal.* .text.*) } > iram
  .text1 : { LONG(0) } > iram
  .data : { *(.data .data.* .sdata .sdata.*) LONG(0) } > dram
  .rodata : { *(.rodata .rodata.*) } > dram
  .bss (NOLOAD) : { *(.bss .bss.* COMMON) } > dram
  _stack_top = ORIGIN(dram) + LENGTH(dram);
}
