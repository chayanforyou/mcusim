/* Vectors (VECBASE 0x40100000, as on the ESP8266), reset and the exception
   trampoline: registers saved on the stack, exc_handler(cause, epc) in C. */
    .section .vectors, "ax"
    .global _vectors
_vectors:
    .org 0x30            /* KernelExceptionVector */
    wsr     a0, excsave1
    j       common
    .org 0x50            /* UserExceptionVector */
    wsr     a0, excsave1
    j       common
    .org 0x70            /* DoubleExceptionVector */
    break   1, 1
    .org 0x80
    .literal_position
    .global _start
_start:
    movi    a2, 0           /* PS after reset has EXCM set: clear it */
    wsr     a2, ps
    rsync
    movi    a1, _stack_top
    movi    a0, 0
    call0   main
    break   1, 0
1:  j       1b

common:
    addi    a1, a1, -80
    s32i    a2, a1, 8
    s32i    a3, a1, 12
    s32i    a4, a1, 16
    s32i    a5, a1, 20
    s32i    a6, a1, 24
    s32i    a7, a1, 28
    s32i    a8, a1, 32
    s32i    a9, a1, 36
    s32i    a10, a1, 40
    s32i    a11, a1, 44
    s32i    a12, a1, 48
    s32i    a13, a1, 52
    s32i    a14, a1, 56
    s32i    a15, a1, 60
    rsr     a0, excsave1
    s32i    a0, a1, 0
    rsr     a0, sar
    s32i    a0, a1, 4
    rsr     a2, exccause
    rsr     a3, epc1
    call0   exc_handler
    wsr     a2, epc1
    l32i    a0, a1, 4
    wsr     a0, sar
    l32i    a0, a1, 0
    l32i    a2, a1, 8
    l32i    a3, a1, 12
    l32i    a4, a1, 16
    l32i    a5, a1, 20
    l32i    a6, a1, 24
    l32i    a7, a1, 28
    l32i    a8, a1, 32
    l32i    a9, a1, 36
    l32i    a10, a1, 40
    l32i    a11, a1, 44
    l32i    a12, a1, 48
    l32i    a13, a1, 52
    l32i    a14, a1, 56
    l32i    a15, a1, 60
    addi    a1, a1, 80
    rfe
