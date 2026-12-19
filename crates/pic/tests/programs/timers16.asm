; TMR1 (1:2), TMR2 (1:4, PR2 = 0x30, postscaler 1:3) and CCP1 PWM (duty
; 0x55:2), polled: the loop copies the counters and flags to RAM.
        org 0
        bsf STATUS, RP0
        movlw 0x30
        movwf PR2
        bcf TRISC, 2
        bcf STATUS, RP0
        movlw 0x55
        movwf CCPR1L
        movlw b'00101100'
        movwf CCP1CON
        movlw b'00010101'
        movwf T2CON
        movlw b'00010001'
        movwf T1CON
        movlw 0xF0
        movwf TMR1H
loop:   movf TMR1L, w
        movwf 0x20
        movf TMR1H, w
        movwf 0x21
        movf TMR2, w
        movwf 0x22
        movf PIR1, w
        movwf 0x23
        btfss PIR1, TMR2IF
        goto loop
        bcf PIR1, TMR2IF
        incf 0x24, f
        movf 0x24, w
        andlw 0x3F
        addlw 0x20
        movwf CCPR1L
        goto loop
