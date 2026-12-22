/* Linker script of the CH32V003 example programs (16 KB flash, seen at
   address 0, where the chip starts, and 2 KB RAM at 0x20000000). Code and
   constants only: a program with RAM data fails to link. */
MEMORY {
  FLASH (rx) : ORIGIN = 0, LENGTH = 16K
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 2K
}
ENTRY(start)
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.start)) *(.text*) *(.rodata* .srodata*) } > FLASH
  /DISCARD/ : { *(.comment) *(.riscv.attributes) }
}
ASSERT(SIZEOF(.text) > 0, "no code")
