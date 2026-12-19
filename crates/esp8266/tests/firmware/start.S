/* Entry from the (simulated) boot ROM: VECBASE stays at the ROM, whose
   dispatcher calls handlers attached with ets_isr_attach. */
    .section .entry, "ax"
    .literal_position
    .global _start
_start:
    movi    a1, _stack_top
    movi    a0, 0
    call0   main
1:  waiti   0
    j       1b
