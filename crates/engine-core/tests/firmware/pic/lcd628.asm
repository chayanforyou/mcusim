; HD44780 in 4-bit mode on a PIC16F628A at 4 MHz: RB0 = RS, RB1 = E,
; RB4-RB7 = D4-D7, RW low. Writes "Hi" and CGRAM character 0 on line 2.
D1      equ 0x70
D2      equ 0x71
TMP     equ 0x72
        org 0
        banksel TRISB
        clrf TRISB
        banksel PORTB
        clrf PORTB
        movlw 20
        call ms
        movlw 0x30
        call nib
        movlw 5
        call ms
        movlw 0x30
        call nib
        movlw 1
        call ms
        movlw 0x30
        call nib
        movlw 0x20
        call nib
        movlw 0x28
        call cmd
        movlw 0x0C
        call cmd
        movlw 0x06
        call cmd
        movlw 0x01
        call cmd
        movlw 2
        call ms
        movlw 0x48
        call chr
        movlw 0x69
        call chr
        movlw 0x40
        call cmd
        movlw 0x1F
        call chr
        movlw 0xC0
        call cmd
        movlw 0
        call chr
done:   goto done
; W -> instruction, RS = 0
cmd:    movwf TMP
        bcf PORTB, 0
        goto byte
; W -> data, RS = 1
chr:    movwf TMP
        bsf PORTB, 0
byte:   movf TMP, w
        call nib
        swapf TMP, w
        call nib
        movlw 1
        goto ms
; high nibble of W on RB7:4, then pulse E
nib:    andlw 0xF0
        movwf D1
        movf PORTB, w
        andlw 0x0F
        iorwf D1, w
        movwf PORTB
        bsf PORTB, 1
        nop
        bcf PORTB, 1
        return
; W milliseconds at 4 MHz
ms:     movwf D2
ms1:    movlw 249
        movwf D1
ms2:    nop
        decfsz D1, f
        goto ms2
        decfsz D2, f
        goto ms1
        return
        org 0x2007
        dw 0x3F38
