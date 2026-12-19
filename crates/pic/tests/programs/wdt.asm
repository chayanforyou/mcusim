; SLEEP and the watchdog: count resets, sleep until the WDT wakes the
; part, save STATUS, then spin until a WDT reset. RAM survives the reset.
        org 0
        banksel OPTION_REG
        movlw b'00001000'
        movwf OPTION_REG
        banksel 0
        movf STATUS, w
        movwf 0x40
        incf 0x41, f
        sleep
        movf STATUS, w
        movwf 0x42
loop:   incf 0x44, f
        btfsc STATUS, Z
        incf 0x45, f
        goto loop
