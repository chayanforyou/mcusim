; Interrupt entry timing (PIC16): TMR0 overflows every 64 cycles (1:2
; prescaler from 0xE0) while the main loop runs 1- and 2-cycle
; instructions: nop, goto, call/return, taken and untaken skips.
        org 0
        goto start
        org 4
        incf 0x7F, f
        movlw 0xE0
        movwf TMR0
        bcf INTCON, T0IF
        retfie
start:  bsf STATUS, RP0
        movlw b'00000000'
        movwf OPTION_REG
        bcf STATUS, RP0
        clrf 0x7F
        movlw 0xE0
        movwf TMR0
        movlw b'10100000'
        movwf INTCON
loop:   nop
        goto l2
l2:     call sub
        incf 0x70, f
        btfss 0x70, 0
        nop
        btfsc 0x70, 0
        goto l3
        nop
l3:     decfsz 0x71, f
        nop
        movf 0x70, w
        goto loop
sub:    nop
        return
