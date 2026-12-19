/* Stand-in for the Arduino core's eboot loader in the test .bin (the
   simulator enters the program directly), so no core binary is copied
   into the image. elf2bin.py copies its .text and .rodata. */
    .text
    .global _start
_start:
    j       _start
    .section .rodata
    .word   0
