/* Generic layout for the core tests and STM32 parts: flash at 0x08000000,
   RAM at 0x20000000. FLASH_SIZE and RAM_SIZE are set by build.sh. */
MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = FLASH_SIZE
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = RAM_SIZE
}
ENTRY(reset_handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .vectors : { KEEP(*(.start)) KEEP(*(.vectors)) } > FLASH
  .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  _sidata = LOADADDR(.data);
  .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
