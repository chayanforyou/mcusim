/* start.S: entry of the ESP8266 example programs (the simulated boot ROM
   jumps to the ELF entry point): set the stack at the top of DRAM and call
   main. */
    .section .entry, "ax"
    .literal_position
    .global _start
_start:
    movi    a1, _stack_top
    movi    a0, 0
    call0   main
1:  waiti   0
    j       1b
