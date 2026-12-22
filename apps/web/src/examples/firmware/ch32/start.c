/* start.c: start-up code of the CH32V003 example programs, which use no
 * interrupts and no initialised data: set the stack pointer, run main. */
int main(void);

__attribute__((naked, section(".start"), used)) void start(void) {
    __asm__("la sp, _estack\n call main\n 1: j 1b");
}
