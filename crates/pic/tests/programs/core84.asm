; Core test (PIC16F): banks, FSR/INDF, call/retlw table, arithmetic and
; flags, rotates, skips, and the TMR0 interrupt with a 1:4 prescaler.
SAVEW   equ 0x40
SAVES   equ 0x41
COUNT   equ 0x42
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
        movwf 0x43
fill:   movf 0x43, w
        movwf INDF
        incf FSR, f
        decfsz 0x43, f
        goto fill
        movlw 3
        call table
        movwf 0x44
        movlw 0x5A
        addlw 0xA7
        movwf 0x45
        movlw 0x33
        sublw 0x20
        movwf 0x46
        rlf 0x45, f
        rrf 0x46, f
        comf 0x44, f
        xorwf 0x44, w
        andlw 0x0F
        iorlw 0x80
        movwf 0x47
        movlw 0x99
        movwf TMR0
        bsf INTCON, T0IE
        bsf INTCON, GIE
loop:   incf 0x48, f
        btfsc STATUS, Z
        incf 0x49, f
        movf TMR0, w
        movwf 0x4A
        goto loop
table:  addwf PCL, f
        retlw 10
        retlw 20
        retlw 30
        retlw 40
