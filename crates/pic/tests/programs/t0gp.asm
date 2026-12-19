; 12F/16F without TMR2: TMR0 interrupt (1:2), TMR1 (1:1) polled, GPIO /
; PORTA outputs toggled in the ISR, inputs read back.
        org 0
        goto start
        org 4
        movwf 0x40
        incf 0x41, f
        movf 0x41, w
        movwf PORT
        bcf INTCON, T0IF
        movf 0x40, w
        retfie
start:  banksel OPTION_REG
        clrf OPTION_REG
        clrf TRIS
        banksel PORT
        movlw b'00000001'
        movwf T1CON
        movlw b'10100000'
        movwf INTCON
loop:   movf TMR1L, w
        movwf 0x42
        movf TMR1H, w
        movwf 0x43
        movf PORT, w
        movwf 0x44
        movf PIR1, w
        movwf 0x45
        goto loop
