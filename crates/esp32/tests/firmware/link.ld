/* ESP32 chip test program: vectors, code and data in internal RAM, a
   function in flash (IROM) and a string in flash (DROM). ROM entry points
   from the ESP-IDF ROM linker scripts (interface facts). */
ENTRY(_start)
MEMORY {
  iram (rx) : ORIGIN = 0x40080000, LENGTH = 64K
  dram (rw) : ORIGIN = 0x3FFB0000, LENGTH = 64K
  irom (rx) : ORIGIN = 0x400D0020, LENGTH = 64K - 0x20
  drom (r)  : ORIGIN = 0x3F400020, LENGTH = 64K - 0x20
}
SECTIONS {
  .text : {
    *(.vectors)
    *(.literal .text .literal.* .text.*)
  } > iram
  .data : {
    *(.rodata .rodata.* .data .data.* .sdata .sdata.*)
  } > dram
  .bss (NOLOAD) : {
    *(.bss .bss.* COMMON)
  } > dram
  .flash.text : { *(.irom.text) } > irom
  .flash.rodata : { *(.drom.rodata) } > drom
  _stack_top = ORIGIN(dram) + LENGTH(dram);
}
PROVIDE(ets_printf = 0x40007d54);
PROVIDE(ets_delay_us = 0x40008534);
PROVIDE(ets_get_cpu_frequency = 0x4000855c);
PROVIDE(ets_update_cpu_frequency_rom = 0x40008550);
PROVIDE(uart_rx_one_char = 0x400092d0);
PROVIDE(intr_matrix_set = 0x4000681c);
PROVIDE(memcpy = 0x4000c2c8);
PROVIDE(strlen = 0x400014c0);
PROVIDE(__divdi3 = 0x4000ca84);
