; start.S: reset code for the C example programs (ATmega328P). It is linked
; first, at address 0, in place of the toolchain's crt files: the programs
; use no interrupts, so there is no vector table. It sets up what C expects
; (r1 = 0, SREG clear, the stack at the top of RAM, .data copied from flash,
; .bss cleared) and calls main.

        .section .vectors,"ax",@progbits
        .global __vectors
__vectors:
        clr r1
        out 0x3F, r1            ; SREG
        ldi r28, 0xFF           ; RAMEND = 0x08FF
        ldi r29, 0x08
        out 0x3E, r29           ; SPH
        out 0x3D, r28           ; SPL
        ; .data: copy its initial values from flash (Z) to RAM (X).
        ldi r26, lo8(__data_start)
        ldi r27, hi8(__data_start)
        ldi r30, lo8(__data_load_start)
        ldi r31, hi8(__data_load_start)
        rjmp 2f
1:      lpm r0, Z+
        st X+, r0
2:      ldi r18, hi8(__data_end)
        cpi r26, lo8(__data_end)
        cpc r27, r18
        brne 1b
        ; .bss: clear it.
        ldi r26, lo8(__bss_start)
        ldi r27, hi8(__bss_start)
        rjmp 4f
3:      st X+, r1
4:      ldi r18, hi8(__bss_end)
        cpi r26, lo8(__bss_end)
        cpc r27, r18
        brne 3b
        rcall main
5:      rjmp 5b

; GCC asks for these when a program has .data or .bss; the code above does
; that work, so they are empty.
        .global __do_copy_data
        .global __do_clear_bss
        .set __do_copy_data, 0
        .set __do_clear_bss, 0
