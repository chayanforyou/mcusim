/* Linker script of the PY32 example programs (PY32F002A: 20 KB flash at
   0x08000000, 3 KB RAM at 0x20000000). Code and constants only: a program
   with RAM data fails to link. */
MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 20K
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 3K
}
ENTRY(reset_handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
  /DISCARD/ : { *(.ARM.exidx*) *(.comment) }
}
ASSERT(SIZEOF(.text) > 0, "no code")
