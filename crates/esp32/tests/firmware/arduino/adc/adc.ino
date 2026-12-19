// The SAR ADCs and DAC1 through the Arduino core (ESP-IDF's adc_oneshot and
// dac_oneshot drivers, line-fitting calibration). Run by
// tests/arduino_adc.rs and engine-core's tests/esp32.rs, which supply the
// voltages: GPIO34 (ADC1 channel 6), GPIO4 (ADC2 channel 0), and GPIO32
// (ADC1 channel 4) wired to DAC1 on GPIO25.
const int A1PIN = 34, A2PIN = 4, BACK = 32, DAC = 25;

void setup() {
  Serial.begin(115200);
  Serial.println("start");
  // Defaults: 12 bits, 11 dB.
  Serial.printf("a1 %u %ld\n", analogRead(A1PIN), (long)analogReadMilliVolts(A1PIN));
  Serial.printf("a2 %u %ld\n", analogRead(A2PIN), (long)analogReadMilliVolts(A2PIN));
  // Raw only: the calibration keeps the global attenuation (11 dB).
  analogSetPinAttenuation(A1PIN, ADC_0db);
  Serial.printf("0db %u\n", analogRead(A1PIN));
  // 10 bits in hardware; every channel goes back to the global 11 dB.
  analogReadResolution(10);
  Serial.printf("10bit %u %u\n", analogRead(A1PIN), analogRead(A2PIN));
  analogReadResolution(12);
  const int codes[] = {0, 64, 128, 200, 255};
  for (int v : codes) {
    dacWrite(DAC, v);
    delay(1);
    Serial.printf("dac %d %u %ld\n", v, analogRead(BACK), (long)analogReadMilliVolts(BACK));
  }
  Serial.println("loop");
}

// Four readings of GPIO34, 10 ms apart.
void loop() {
  static int n = 0;
  if (n < 4) {
    n++;
    Serial.printf("a1 %u %ld\n", analogRead(A1PIN), (long)analogReadMilliVolts(A1PIN));
    delay(10);
  }
}
