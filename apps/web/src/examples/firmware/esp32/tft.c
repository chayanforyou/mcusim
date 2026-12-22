/* tft.c: a display test on the bare 14-pin 240 x 320 ST7789 panel of a
 * feature phone, on 3-wire SPI: every byte goes out as 9 bits, first whether
 * it is data (1) or a command (0). ESP32 DevKit, SPI3 at 40 MHz: SCK 18,
 * SDA 23, CS 19, RESET 21. It shows, over and over, half a second each:
 *   1. the whole screen red, green, blue, white and black;
 *   2. eight colour columns;
 *   3. a grid of 6 x 8 cells, each of its own colour;
 *   4. lines: a mesh, then fans from two corners;
 *   5. squares: outlines one inside the other, then filled ones.
 * Registers: ESP32 Technical Reference Manual (SPI, GPIO, IO_MUX, DPORT). */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))

#define DPORT_PERIP_CLK_EN REG(0x3FF000C0)
#define DPORT_PERIP_RST_EN REG(0x3FF000C4)
#define DPORT_SPI3 (1 << 16)

#define GPIO_OUT_W1TS REG(0x3FF44008)
#define GPIO_OUT_W1TC REG(0x3FF4400C)
#define GPIO_ENABLE_W1TS REG(0x3FF44024)
#define GPIO_FUNC_OUT_SEL(n) REG(0x3FF44530 + 4 * (n))
#define IO_MUX_GPIO18 REG(0x3FF49070)
#define IO_MUX_GPIO19 REG(0x3FF49074)
#define IO_MUX_GPIO21 REG(0x3FF4907C)
#define IO_MUX_GPIO23 REG(0x3FF4908C)
#define MUX_GPIO (2 << 12 | 2 << 10) /* function 2 (GPIO), 20 mA */
#define SIG_VSPICLK 63 /* GPIO matrix output signals */
#define SIG_VSPID 65

#define SPI3_CMD REG(0x3FF65000)
#define SPI3_CTRL REG(0x3FF65008)
#define SPI3_CLOCK REG(0x3FF65018)
#define SPI3_USER REG(0x3FF6501C)
#define SPI3_MOSI_DLEN REG(0x3FF65028)
#define SPI3_PIN REG(0x3FF65034)
#define SPI3_W(n) REG(0x3FF65080 + 4 * (n))

#define SCK 18
#define SDA 23
#define CS 19
#define RESET 21

#define WIDTH 240
#define HEIGHT 320

#define RED 0xF800
#define GREEN 0x07E0
#define BLUE 0x001F
#define WHITE 0xFFFF
#define BLACK 0x0000
#define YELLOW 0xFFE0
#define CYAN 0x07FF
#define MAGENTA 0xF81F

static const uint16_t SCREENS[5] = {RED, GREEN, BLUE, WHITE, BLACK};
static const uint16_t COLOURS[8] = {WHITE, YELLOW, CYAN, GREEN, MAGENTA, RED, BLUE, BLACK};

void ets_delay_us(uint32_t us); /* in the ROM */

static void delay_ms(uint32_t ms) {
    ets_delay_us(1000 * ms);
}

/* ---- 9-bit frames, packed into the SPI controller's 64-byte buffer */

#define PIXELS_PER_LOAD 28 /* 56 frames: 504 of the 512 bits */

static uint32_t words[16];
static uint32_t used; /* bits */

static void frame(uint32_t bits) {
    for (uint32_t mask = 0x100; mask; mask >>= 1, used++) {
        /* Bytes go out low byte of a word first, each from its top bit. */
        uint32_t bit = 1u << ((used & 24) + 7 - (used & 7));
        if (bits & mask) words[used >> 5] |= bit;
        else words[used >> 5] &= ~bit;
    }
}

#define COMMAND(c) frame(c)
#define DATA(d) frame(0x100 | (d))

static void wait(void) {
    while (SPI3_CMD & 1 << 18) { /* USR: still sending */
    }
}

/* Send the first `bits` bits of the buffer. */
static void go(uint32_t bits) {
    SPI3_MOSI_DLEN = bits - 1;
    SPI3_CMD = 1 << 18;
}

/* Send the frames packed since the last call. */
static void send(void) {
    wait();
    for (uint32_t k = 0; 32 * k < used; k++) SPI3_W(k) = words[k];
    go(used);
    used = 0;
}

static void data16(uint32_t v) {
    DATA(v >> 8 & 0xFF);
    DATA(v & 0xFF);
}

/* ---- drawing */

/* A filled rectangle: the address window, then its pixels. */
static void fill(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t colour) {
    COMMAND(0x2A); /* CASET */
    data16(x), data16(x + w - 1);
    COMMAND(0x2B); /* RASET */
    data16(y), data16(y + h - 1);
    COMMAND(0x2C); /* RAMWR */
    uint32_t pixels = w * h;
    if (pixels == 1) {
        data16(colour);
        send();
        return;
    }
    send();
    /* One colour: fill the buffer once and send it as often as it takes. */
    uint32_t load = pixels < PIXELS_PER_LOAD ? pixels : PIXELS_PER_LOAD;
    for (uint32_t k = 0; k < load; k++) data16(colour);
    send();
    for (pixels -= load; pixels; pixels -= load) {
        if (pixels < load) load = pixels;
        wait();
        go(18 * load);
    }
}

static void clear(void) {
    fill(0, 0, WIDTH, HEIGHT, BLACK);
}

static int32_t absv(int32_t v) {
    return v < 0 ? -v : v;
}

/* Bresenham's line, dot by dot. */
static void line(int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint32_t colour) {
    int32_t dx = absv(x1 - x0), dy = -absv(y1 - y0);
    int32_t sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    int32_t err = dx + dy;
    for (;;) {
        fill(x0, y0, 1, 1, colour);
        if (x0 == x1 && y0 == y1) return;
        int32_t e2 = 2 * err;
        if (e2 >= dy) err += dy, x0 += sx;
        if (e2 <= dx) err += dx, y0 += sy;
    }
}

/* The outline of a square, two dots thick. */
static void outline(uint32_t x, uint32_t y, uint32_t side, uint32_t colour) {
    fill(x, y, side, 2, colour);
    fill(x, y + side - 2, side, 2, colour);
    fill(x, y, 2, side, colour);
    fill(x + side - 2, y, 2, side, colour);
}

/* ---- the pictures */

static void hold(void) {
    delay_ms(500);
}

static void screens(void) {
    for (uint32_t k = 0; k < 5; k++) {
        fill(0, 0, WIDTH, HEIGHT, SCREENS[k]);
        hold();
    }
}

static void columns(void) {
    for (uint32_t k = 0; k < 8; k++) fill(30 * k, 0, 30, HEIGHT, COLOURS[k]);
    hold();
}

/* More red to the right, more green downwards, blue the other way round. */
static void grid(void) {
    for (uint32_t row = 0; row < 8; row++)
        for (uint32_t col = 0; col < 6; col++) {
            uint32_t red = 6 * col, green = 9 * row, blue = 31 - 6 * col;
            fill(40 * col, 40 * row, 40, 40, red << 11 | green << 5 | blue);
        }
    hold();
}

static void lines(void) {
    clear();
    for (uint32_t x = 0; x < WIDTH; x += 20) fill(x, 0, 1, HEIGHT, CYAN);
    for (uint32_t y = 0; y < HEIGHT; y += 20) fill(0, y, WIDTH, 1, YELLOW);
    hold();
    clear();
    for (uint32_t y = 0; y < HEIGHT; y += 40) {
        line(0, 0, WIDTH - 1, y, GREEN);
        line(WIDTH - 1, HEIGHT - 1, 0, y, MAGENTA);
    }
    hold();
}

static void squares(void) {
    clear();
    for (uint32_t k = 0; k < 7; k++) outline(15 * k, 40 + 15 * k, WIDTH - 30 * k, COLOURS[k]);
    hold();
    clear();
    for (uint32_t k = 0; k < 7; k++) fill(25 * k, 20 + 35 * k, 70, 70, COLOURS[k]);
    hold();
}

int main(void) {
    GPIO_OUT_W1TS = 1 << CS;
    GPIO_OUT_W1TC = 1 << RESET;
    IO_MUX_GPIO18 = IO_MUX_GPIO19 = IO_MUX_GPIO21 = IO_MUX_GPIO23 = MUX_GPIO;
    GPIO_ENABLE_W1TS = 1 << SCK | 1 << SDA | 1 << CS | 1 << RESET;
    GPIO_FUNC_OUT_SEL(SCK) = SIG_VSPICLK;
    GPIO_FUNC_OUT_SEL(SDA) = SIG_VSPID;

    DPORT_PERIP_CLK_EN |= DPORT_SPI3;
    DPORT_PERIP_RST_EN |= DPORT_SPI3;
    DPORT_PERIP_RST_EN &= ~DPORT_SPI3;
    SPI3_CTRL = 0;               /* most significant bit first */
    SPI3_PIN = 7;                /* mode 0; CS is an ordinary pin */
    SPI3_CLOCK = 1 << 12 | 1;    /* 80 MHz / 2 */
    SPI3_USER = 1 << 27;         /* data out only */

    delay_ms(10);
    GPIO_OUT_W1TS = 1 << RESET;
    delay_ms(120);
    GPIO_OUT_W1TC = 1 << CS; /* select the display for good */
    COMMAND(0x11), send();   /* SLPOUT */
    delay_ms(120);
    COMMAND(0x3A), DATA(0x55), send(); /* COLMOD: 16 bits per pixel */
    COMMAND(0x36), DATA(0x00), send(); /* MADCTL: top-left origin, RGB */
    COMMAND(0x29), send();             /* DISPON */
    for (;;) {
        screens();
        columns();
        grid();
        lines();
        squares();
    }
}
