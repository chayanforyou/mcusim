; Data EEPROM: write 0x5A to address 3 (55h/AAh unlock), wait for WR to
; clear, read it back, and count loop passes while the write runs.
        org 0
        banksel EEADR
        movlw 3
        movwf EEADR
        movlw 0x5A
        banksel EEDATA
        movwf EEDATA
        banksel EECON1
        bsf EECON1, WREN
        movlw 0x55
        movwf EECON2
        movlw 0xAA
        movwf EECON2
        bsf EECON1, WR
wait:   incf 0x40, f
        btfsc STATUS, Z
        incf 0x41, f
        btfsc EECON1, WR
        goto wait
        bcf EECON1, WREN
        banksel EEADR
        movlw 3
        movwf EEADR
        banksel EEDATA
        clrf EEDATA
        banksel EECON1
        bsf EECON1, RD
        banksel EEDATA
        movf EEDATA, w
        movwf 0x42
done:   goto done
