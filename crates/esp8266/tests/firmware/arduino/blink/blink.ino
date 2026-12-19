// A plain Arduino sketch for the NodeMCU, run on the chip model by
// tests/arduino.rs: it boots through the real NONOS SDK and Arduino core.
void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println("hello from arduino");
}

int n = 0;

void loop() {
  digitalWrite(LED_BUILTIN, LOW);
  delay(100);
  digitalWrite(LED_BUILTIN, HIGH);
  delay(100);
  Serial.print("tick ");
  Serial.println(n++);
  if (Serial.available()) {
    Serial.print("got ");
    Serial.println((char)Serial.read());
  }
}
