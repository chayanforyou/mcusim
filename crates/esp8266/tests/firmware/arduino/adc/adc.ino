// analogRead(A0): the TOUT pin through the SDK's system_adc_read. Run by
// tests/adc.rs, which sets the pin voltage between readings.
void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.printf("adc %d\n", analogRead(A0));
  delay(10);
}
