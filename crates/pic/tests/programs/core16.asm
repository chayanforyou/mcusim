; Core test (PIC16F): banks, FSR/INDF, call/retlw table, arithmetic and
; flags, rotates, skips, and the TMR0 interrupt with a 1:4 prescaler.
SAVEW   equ 0x70
SAVES   equ 0x71
COUNT   equ 0x72
        org 0
        goto start
        org 4
        movwf SAVEW
        swapf STATUS, w
        movwf SAVES
        incf COUNT, f
        bcf INTCON, T0IF
        swapf SAVES, w
        movwf STATUS
        swapf SAVEW, f
        swapf SAVEW, w
        retfie
start:  bsf STATUS, RP0
        movlw b'00000001'
        movwf OPTION_REG
        bcf STATUS, RP0
        clrf COUNT
        movlw 0x20
        movwf FSR
        movlw 0x10
        movwf 0x73
fill:   movf 0x73, w
        movwf INDF
        incf FSR, f
        decfsz 0x73, f
        goto fill
        movlw 3
        call table
        movwf 0x74
        movlw 0x5A
        addlw 0xA7
        movwf 0x75
        movlw 0x33
        sublw 0x20
        movwf 0x76
        rlf 0x75, f
        rrf 0x76, f
        comf 0x74, f
        xorwf 0x74, w
        andlw 0x0F
        iorlw 0x80
        movwf 0x77
        movlw 0x99
        movwf TMR0
        bsf INTCON, T0IE
        bsf INTCON, GIE
loop:   incf 0x78, f
        btfsc STATUS, Z
        incf 0x79, f
        movf TMR0, w
        movwf 0x7A
        goto loop
table:  addwf PCL, f
        retlw 10
        retlw 20
        retlw 30
        retlw 40
