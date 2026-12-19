/* ESP32 (LX6, windowed ABI) test start: vectors at VECBASE 0x40080000,
   the window overflow / underflow handlers (the windowed ABI's stack
   layout: a frame's a0-a3 below its callee's stack pointer, a4-a11 at the
   top of its own frame), a user exception handler that calls
   exc_handler(cause, epc) in C, and a level-3 interrupt (CCOMPARE1). */
    .section .vectors, "ax"
    .global _vectors
_vectors:
    .org 0x00            /* WindowOverflow4 */
    s32e    a0, a5, -16
    s32e    a1, a5, -12
    s32e    a2, a5, -8
    s32e    a3, a5, -4
    rfwo
    .org 0x40            /* WindowUnderflow4 */
    l32e    a0, a5, -16
    l32e    a1, a5, -12
    l32e    a2, a5, -8
    l32e    a3, a5, -4
    rfwu
    .org 0x80            /* WindowOverflow8 */
    s32e    a0, a9, -16
    l32e    a0, a1, -12
    s32e    a1, a9, -12
    s32e    a2, a9, -8
    s32e    a3, a9, -4
    s32e    a4, a0, -32
    s32e    a5, a0, -28
    s32e    a6, a0, -24
    s32e    a7, a0, -20
    rfwo
    .org 0xc0            /* WindowUnderflow8 */
    l32e    a1, a9, -12
    l32e    a0, a9, -16
    l32e    a7, a1, -12
    l32e    a2, a9, -8
    l32e    a4, a7, -32
    l32e    a3, a9, -4
    l32e    a5, a7, -28
    l32e    a6, a7, -24
    l32e    a7, a7, -20
    rfwu
    .org 0x100           /* WindowOverflow12 */
    s32e    a0, a13, -16
    l32e    a0, a1, -12
    s32e    a1, a13, -12
    s32e    a2, a13, -8
    s32e    a3, a13, -4
    s32e    a4, a0, -48
    s32e    a5, a0, -44
    s32e    a6, a0, -40
    s32e    a7, a0, -36
    s32e    a8, a0, -32
    s32e    a9, a0, -28
    s32e    a10, a0, -24
    s32e    a11, a0, -20
    rfwo
    .org 0x140           /* WindowUnderflow12 */
    l32e    a1, a13, -12
    l32e    a0, a13, -16
    l32e    a11, a1, -12
    l32e    a2, a13, -8
    l32e    a4, a11, -48
    l32e    a8, a11, -32
    l32e    a3, a13, -4
    l32e    a5, a11, -44
    l32e    a6, a11, -40
    l32e    a7, a11, -36
    l32e    a9, a11, -28
    l32e    a10, a11, -24
    l32e    a11, a11, -20
    rfwu
    .org 0x1c0           /* Level 3: CCOMPARE1 */
    wsr     a0, excsave3
    j       level3
    .org 0x300           /* KernelExceptionVector */
    break   1, 2
    .org 0x340           /* UserExceptionVector */
    wsr     a0, excsave1
    j       user_exc
    .org 0x3c0           /* DoubleExceptionVector */
    break   1, 1

    .text
    .align  4
    .literal_position
    .global _start
_start:
    movi    a0, 0
    wsr     a0, windowbase
    rsync
    movi    a0, 1
    wsr     a0, windowstart
    /* A dummy caller for this frame: when it is spilled, its extra
       registers go 32 bytes below the "caller's" stack pointer, which the
       base save area just below a1 holds. */
    movi    a1, _stack_top - 32
    movi    a2, _stack_top
    addi    a3, a1, -12
    s32i    a2, a3, 0
    /* PS: user mode, window overflow enabled, EXCM clear. */
    movi    a0, 0x40020
    wsr     a0, ps
    rsync
    call8   main
    break   1, 0
1:  j       1b

/* Level-3 interrupt: count it and push CCOMPARE1 away (clearing it). */
level3:
    movi    a0, l3save
    s32i    a2, a0, 0
    s32i    a3, a0, 4
    movi    a2, level3_irqs
    l32i    a3, a2, 0
    addi    a3, a3, 1
    s32i    a3, a2, 0
    rsr     a3, ccount
    addi    a3, a3, -1
    wsr     a3, ccompare1
    l32i    a2, a0, 0
    l32i    a3, a0, 4
    rsr     a0, excsave3
    rfi     3

/* User exceptions and level-1 interrupts. The interrupted frame's
   registers go to a static area (its a1 stays, so its callers can still be
   spilled), then exc_handler runs as a CALL4 callee with EXCM clear and
   level-1 interrupts masked; it returns the PC to resume at. */
user_exc:
    movi    a0, excframe
    s32i    a1, a0, 4
    s32i    a2, a0, 8
    s32i    a3, a0, 12
    s32i    a4, a0, 16
    s32i    a5, a0, 20
    s32i    a6, a0, 24
    s32i    a7, a0, 28
    s32i    a8, a0, 32
    s32i    a9, a0, 36
    s32i    a10, a0, 40
    s32i    a11, a0, 44
    s32i    a12, a0, 48
    s32i    a13, a0, 52
    s32i    a14, a0, 56
    s32i    a15, a0, 60
    rsr     a2, excsave1
    s32i    a2, a0, 0
    rsr     a2, sar
    s32i    a2, a0, 64
    rsr     a2, ps
    s32i    a2, a0, 68
    rsr     a6, exccause
    rsr     a7, epc1
    movi    a2, 0x40021     /* UM, WOE, INTLEVEL 1 */
    wsr     a2, ps
    rsync
    call4   exc_handler
    movi    a0, excframe
    l32i    a2, a0, 68
    wsr     a2, ps
    rsync
    wsr     a6, epc1
    l32i    a2, a0, 64
    wsr     a2, sar
    l32i    a1, a0, 4
    l32i    a2, a0, 8
    l32i    a3, a0, 12
    l32i    a4, a0, 16
    l32i    a5, a0, 20
    l32i    a6, a0, 24
    l32i    a7, a0, 28
    l32i    a8, a0, 32
    l32i    a9, a0, 36
    l32i    a10, a0, 40
    l32i    a11, a0, 44
    l32i    a12, a0, 48
    l32i    a13, a0, 52
    l32i    a14, a0, 56
    l32i    a15, a0, 60
    l32i    a0, a0, 0
    rfe

    .data
    .align  4
excframe: .space 72
l3save:   .space 8
